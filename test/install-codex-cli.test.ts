/**
 * 설치 스크립트 공용부(scripts/lib/codex-cli.mjs)와 Windows 런처(plugin/bin/nh.cmd) 회귀 시험.
 * - Windows Codex 앱(MSIX `OpenAI.Codex`)의 codex.exe 후보를 높은 버전부터 고른다.
 * - 플러그인 명령을 지원하지 않는 CLI면 설정을 바꾸기 전에 한국어로 멈춘다.
 * - nh.cmd는 ASCII·CRLF이고, 경로 괄호에 깨지지 않으며, 앱 패키지 Node를 PATH보다 먼저 본다.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DIST, REPO_ROOT } from './helpers.js';

interface Req {
  sub: string[];
  json: boolean;
}
interface CodexCliLib {
  appxCodexCandidates(stdout: string): string[];
  helpSupports(req: Req, res: { code: number; stdout: string }): boolean;
  samePath(a: string | undefined, b: string | undefined, platform?: string): boolean;
  findCodex(explicit?: string): Promise<string>;
  REQUIRED_PLUGIN_COMMANDS: Req[];
}

const LIB_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'codex-cli.mjs')).href;
let lib: CodexCliLib;
beforeAll(async () => {
  lib = (await import(LIB_URL)) as CodexCliLib;
});

const tmpDirs: string[] = [];
afterEach(async () => {
  for (const d of tmpDirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

describe('Windows 앱 번들 codex.exe 후보', () => {
  it('높은 버전부터, 숫자로 비교하고 깨진 줄은 버린다', () => {
    const out = [
      '26.999.10.0|C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.999.10.0_x64__2p2nqsd0c76g0',
      '',
      'garbage line',
      '26.1201.5006.0|C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\r',
      '|C:\\nowhere',
    ].join('\n');
    expect(lib.appxCodexCandidates(out)).toEqual([
      'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
      'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.999.10.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
    ]);
  });

  it('패키지가 없으면 후보도 없다', () => {
    expect(lib.appxCodexCandidates('')).toEqual([]);
  });
});

describe('플러그인 명령 지원 확인', () => {
  const add = { sub: ['plugin', 'add'], json: true };
  it('Usage 줄과 --json이 있으면 지원', () => {
    expect(lib.helpSupports(add, { code: 0, stdout: 'Usage: codex plugin add [OPTIONS] <PLUGIN>\n      --json\n' })).toBe(true);
  });
  it('하위 명령이 없거나(clap 오류) --json이 없으면 미지원', () => {
    expect(lib.helpSupports(add, { code: 2, stdout: '' })).toBe(false);
    expect(lib.helpSupports(add, { code: 0, stdout: 'Usage: codex plugin add [OPTIONS]\n' })).toBe(false);
    expect(lib.helpSupports(add, { code: 0, stdout: 'Usage: codex [OPTIONS] [PROMPT]\n      --json\n' })).toBe(false);
  });
  it('설치·제거가 JSON으로 읽는 명령은 --json을 요구한다', () => {
    const json = lib.REQUIRED_PLUGIN_COMMANDS.filter((r) => r.json).map((r) => r.sub.join(' '));
    expect(json).toEqual(['plugin marketplace list', 'plugin add', 'plugin list']);
  });
});

describe('같은 폴더 비교', () => {
  it('Windows는 대소문자와 \\\\?\\ 접두를 무시한다', () => {
    expect(lib.samePath('\\\\?\\C:\\Users\\snowy\\novel-harness', 'c:\\users\\snowy\\Novel-Harness', 'win32')).toBe(true);
    expect(lib.samePath('C:\\Users\\snowy\\a', 'C:\\Users\\snowy\\b', 'win32')).toBe(false);
  });
  it('macOS·Linux는 그대로 비교하고 빈 값은 다르다', () => {
    expect(lib.samePath('/a/b/../c', '/a/c', 'darwin')).toBe(true);
    expect(lib.samePath('/a/C', '/a/c', 'darwin')).toBe(false);
    expect(lib.samePath(undefined, '/a', 'darwin')).toBe(false);
  });
});

describe('Codex CLI 찾기', () => {
  it('직접 지정한 경로가 없으면 다른 곳을 찾지 않고 한국어로 멈춘다', async () => {
    await expect(lib.findCodex(path.join(os.tmpdir(), 'nh-no-such-codex'))).rejects.toThrow(/지정한 Codex CLI/);
  });
});

function runNode(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { encoding: 'utf8', env, cwd: REPO_ROOT }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

const FAKE_CODEX = `#!/bin/sh
case "$*" in
  "--version") echo "codex-cli 0.0.1-fake" ;;
  *" --help")
    if [ "$FAKE_OK" != 1 ]; then echo "error: unrecognized subcommand 'plugin'" >&2; exit 2; fi
    echo "Usage: codex \${*% --help} [OPTIONS]"
    echo "      --json" ;;
  *) echo "$*" >> "$FAKE_LOG"; exit 3 ;;
esac
`;

describe.skipIf(process.platform === 'win32')('install-local 사전 확인(가짜 codex)', () => {
  async function setup() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nh-install-'));
    tmpDirs.push(dir);
    const codex = path.join(dir, 'codex');
    await fs.writeFile(codex, FAKE_CODEX, { mode: 0o755 });
    const home = path.join(dir, 'home');
    await fs.mkdir(home);
    await fs.writeFile(path.join(home, 'config.toml'), 'model = "x"\n');
    return { codex, home, log: path.join(dir, 'calls.log') };
  }

  it('플러그인 명령이 없는 CLI면 설정을 건드리기 전에 멈춘다', async () => {
    const { codex, home, log } = await setup();
    const r = await runNode([path.join(REPO_ROOT, 'scripts', 'install-local.mjs'), '--codex', codex, '--skip-build'], {
      ...process.env, CODEX_HOME: home, FAKE_LOG: log, NH_CODEX: '',
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('플러그인 설치 명령을 지원하지 않아요');
    expect(r.out).toContain('codex plugin add --json');
    expect(existsSync(log)).toBe(false);
    expect(await fs.readdir(home)).toEqual(['config.toml']);
  });

  it.skipIf(!existsSync(DIST))('지원하는 CLI면 dry-run이 배포물까지 확인하고 설정은 그대로 둔다', async () => {
    const { codex, home, log } = await setup();
    const r = await runNode([path.join(REPO_ROOT, 'scripts', 'install-local.mjs'), '--codex', codex, '--skip-build', '--dry-run'], {
      ...process.env, CODEX_HOME: home, FAKE_LOG: log, FAKE_OK: '1', NH_CODEX: '',
    });
    expect(r.out).toContain('플러그인 명령 지원 확인');
    expect(r.out).toContain('(dry-run)');
    expect(r.code).toBe(0);
    expect(existsSync(log)).toBe(false);
    expect(await fs.readdir(home)).toEqual(['config.toml']);
  });
});

describe('플러그인 런처와 MCP 설정', () => {
  it('.mcp.json은 macOS·Windows 공용 ./bin/nh 하나로 띄운다(Windows는 PATHEXT로 nh.cmd)', async () => {
    const mcp = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'plugin', '.mcp.json'), 'utf8'));
    const server = mcp.mcpServers['novel-harness'];
    expect(server.command).toBe('./bin/nh');
    expect(server.args).toEqual(['mcp']);
  });

  it('nh.cmd는 ASCII·CRLF다', async () => {
    const buf = await fs.readFile(path.join(REPO_ROOT, 'plugin', 'bin', 'nh.cmd'));
    expect(buf.some((b) => b > 0x7f)).toBe(false);
    expect(buf.toString('latin1').replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('nh.cmd의 Node 버전 확인 FOR 집합에 괄호나 즉시 확장 경로가 들어가지 않는다', async () => {
    const lines = (await fs.readFile(path.join(REPO_ROOT, 'plugin', 'bin', 'nh.cmd'), 'latin1')).split('\r\n');
    const probe = lines.filter((l) => /process\.versions/.test(l));
    expect(probe).toHaveLength(1);
    const set = probe[0]!.slice(probe[0]!.indexOf(' in (') + 5, probe[0]!.lastIndexOf(') do '));
    // 집합 안의 괄호는 FOR를 일찍 끝내고("was unexpected at this time"), %경로%의 괄호도 같다.
    expect(set.slice(1, -1)).not.toMatch(/[()]/);
    expect(set).toContain('!NH_CAND!');
    expect(set).not.toContain('%NH_CAND%');
  });

  it('nh.cmd는 앱 런타임·앱 cua_node Node를 PATH의 node보다 먼저 본다', async () => {
    const text = await fs.readFile(path.join(REPO_ROOT, 'plugin', 'bin', 'nh.cmd'), 'latin1');
    const runtime = text.indexOf('OpenAI.CodexPrimaryRuntime*" 2^>nul');
    const appCua = text.indexOf('OpenAI.Codex_*" 2^>nul');
    const where = text.indexOf("'where node");
    expect(runtime).toBeGreaterThan(0);
    expect(appCua).toBeGreaterThan(runtime);
    expect(where).toBeGreaterThan(appCua);
    expect(text).toContain('\\dependencies\\node\\bin\\node.exe');
    expect(text).toContain('\\app\\resources\\cua_node\\bin\\node.exe');
  });
});
