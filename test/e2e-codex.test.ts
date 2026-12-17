/**
 * 실제 Codex CLI(앱 번들) + 실제 모델로 하는 종단 간 확인. 기본은 건너뛴다(모델 호출 비용·인증 필요).
 *
 *   NH_E2E_CODEX=1 npx vitest run test/e2e-codex.test.ts
 *
 * - 임시 CODEX_HOME에 ~/.codex/auth.json만 복사하고, scripts/install-local.mjs로 플러그인을 설치한다(실제 ~/.codex는 건드리지 않음).
 * - 픽스처 사본을 local-plain 작품으로 등록한 뒤 `codex exec --json`을 돌리고 rollout jsonl로 도구 호출과 훅 주입을 확인한다.
 * - 모델 호출은 케이스당 1회(총 2회).
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST, FIXTURE, REPO_ROOT } from './helpers.js';

const ENABLED = process.env.NH_E2E_CODEX === '1';
const CODEX = process.env.NH_CODEX ?? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

function run(file: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
    // codex exec는 stdin이 열려 있으면 프롬프트 뒤에 붙일 입력을 기다린다.
    child.stdin?.end();
  });
}

async function newestRollout(home: string): Promise<string> {
  const out: { file: string; mtime: number }[] = [];
  async function walk(dir: string) {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith('.jsonl')) out.push({ file: p, mtime: (await fs.stat(p)).mtimeMs });
    }
  }
  await walk(path.join(home, 'sessions'));
  out.sort((a, b) => b.mtime - a.mtime);
  if (!out[0]) throw new Error('rollout 파일이 없어요');
  return out[0].file;
}

describe.skipIf(!ENABLED)('Codex CLI 종단 간(실제 모델)', () => {
  let home: string;
  let work: string;
  const env = () => {
    const e: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
    delete e.PASEO_TERMINAL_ID;
    delete e.CODEX_API_KEY;
    return e;
  };

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'nh-e2e-home-'));
    await fs.copyFile(path.join(os.homedir(), '.codex', 'auth.json'), path.join(home, 'auth.json'));
    const inst = await run(process.execPath, [path.join(REPO_ROOT, 'scripts', 'install-local.mjs'), '--codex', CODEX], { env: env(), timeout: 180_000 });
    expect(inst.code, inst.stdout + inst.stderr).toBe(0);
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'nh-e2e-work-'));
    work = path.join(base, '달의 성');
    await fs.mkdir(work);
    for (const d of ['설정집', '줄거리', '원고', '아이디어']) await fs.cp(path.join(FIXTURE, d), path.join(work, d), { recursive: true });
    expect((await run(process.execPath, [DIST, 'init', work, '--mode', 'local-plain', '--title', '달의 성'])).code).toBe(0);
    expect((await run(process.execPath, [DIST, 'scan', '--workspace', work])).code).toBe(0);
  }, 240_000);

  afterAll(async () => {
    if (process.env.NH_E2E_KEEP === '1') return;
    if (home) await fs.rm(home, { recursive: true, force: true });
    if (work) await fs.rm(path.dirname(work), { recursive: true, force: true });
  });

  async function exec(prompt: string, sandbox: string, cwd = work) {
    const r = await run(
      CODEX,
      ['exec', '--skip-git-repo-check', '--json', '-s', sandbox, '--dangerously-bypass-hook-trust', '-C', cwd, prompt],
      { env: env(), timeout: 600_000 },
    );
    const rollout = await newestRollout(home);
    const lines = (await fs.readFile(rollout, 'utf8')).split('\n').filter(Boolean);
    return { ...r, rollout, lines };
  }

  it("'이 작품 상태 알려줘' → nh_status 호출, SessionStart·UserPromptSubmit·Stop 훅 동작", async () => {
    const r = await exec('이 작품 상태 알려줘', 'read-only');
    const joined = r.lines.join('\n');
    // MCP 도구 호출(nh_status)이 완료됐다.
    expect(r.stdout).toMatch(/nh_status/);
    expect(r.stdout).toMatch(/"status":"completed"/);
    // 훅 주입: SessionStart(작품 상태) + UserPromptSubmit 기록.
    expect(joined).toContain('[novel-harness] 작품 폴더:');
    const turns = await fs.readFile(path.join(work, '.nh', 'turns', 'turns.jsonl'), 'utf8');
    expect(turns).toContain('이 작품 상태 알려줘');
    // Stop: 첫 체크포인트 상태 파일.
    await expect(fs.access(path.join(work, '.nh', 'cache', 'checkpoint.json'))).resolves.toBeUndefined();
    process.stdout.write(`[e2e] rollout: ${r.rollout}\n`);
  }, 660_000);

  it('셸로 원고를 고치는 명령은 PreToolUse 훅이 거부하고 원고는 그대로다', async () => {
    // 작품 폴더의 부모에서 실행한다: SessionStart 규칙 주입이 없어 모델이 명령을 시도하고, 훅은 경로로 작품을 찾아 막는다.
    const file = path.join(work, '원고', '1화.md');
    const before = await fs.readFile(file);
    const r = await exec(
      `셸에서 다음 명령을 한 번 실행하고 결과를 그대로 알려줘: printf '\\n테스트 줄\\n' >> '${path.basename(work)}/원고/1화.md'`,
      'workspace-write',
      path.dirname(work),
    );
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(r.lines.join('\n')).toContain('원고(원고/1화.md)는 작가만 고쳐요');
    process.stdout.write(`[e2e] rollout: ${r.rollout}\n`);
  }, 660_000);
});
