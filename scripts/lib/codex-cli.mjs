// install-local.mjs / uninstall-local.mjs 공용: Codex CLI 찾기·실행, CODEX_HOME, config.toml 백업.
import { execFile } from 'node:child_process';
import { copyFile, readFile, access, constants } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MARKETPLACE = 'novel-harness';
export const PLUGIN_ID = 'novel-harness@novel-harness';

export function parseFlags(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq !== -1) flags.set(a.slice(2, eq), a.slice(eq + 1));
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags.set(a.slice(2), argv[++i]);
    else flags.set(a.slice(2), true);
  }
  return flags;
}

async function isExecutable(p) {
  try {
    await access(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function which(name) {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFile(cmd, [name], { encoding: 'utf8' }, (err, stdout) => {
      if (err) return resolve(null);
      const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      resolve(first ?? null);
    });
  });
}

function compareVersions(a, b) {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * `Get-AppxPackage -Name OpenAI.Codex`가 낸 `<버전>|<설치 위치>` 줄들 → 앱 번들 codex.exe 경로(높은 버전 먼저).
 * Windows Codex 앱은 MSIX 패키지라 codex.exe가 PATH에 없다.
 */
export function appxCodexCandidates(stdout) {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const bar = line.indexOf('|');
      return bar === -1 ? null : { version: line.slice(0, bar).trim(), location: line.slice(bar + 1).trim() };
    })
    .filter((p) => p && p.version && p.location)
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((p) => path.win32.join(p.location, 'app', 'resources', 'codex.exe'));
}

function appxCodex() {
  return new Promise((resolve) => {
    const script = "Get-AppxPackage -Name OpenAI.Codex | ForEach-Object { [string]$_.Version + '|' + $_.InstallLocation }";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      resolve(err ? [] : appxCodexCandidates(stdout));
    });
  });
}

/**
 * `--codex` → NH_CODEX → 앱 번들 Codex CLI(앱과 같은 버전: macOS ChatGPT.app, Windows OpenAI.Codex 패키지) → PATH의 codex 순서.
 * 직접 지정한 경로가 없으면 다른 곳을 찾지 않고 멈춘다.
 */
export async function findCodex(explicit) {
  for (const given of [explicit, process.env.NH_CODEX]) {
    if (!given) continue;
    if (await isExecutable(given)) return given;
    throw new Error(`지정한 Codex CLI(${given})를 찾지 못했어요. 경로를 다시 확인해 주세요.`);
  }
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
    candidates.push(path.join(os.homedir(), 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'));
  }
  if (process.platform === 'win32') candidates.push(...(await appxCodex()));
  for (const c of candidates) if (await isExecutable(c)) return c;
  const onPath = await which('codex');
  if (onPath) return onPath;
  throw new Error('Codex CLI를 찾지 못했어요. Codex(ChatGPT) 앱을 설치하거나 --codex <경로>로 알려 주세요.');
}

/** 설치·제거가 쓰는 하위 명령과, 결과를 JSON으로 읽어야 하는 명령(`--json` 필요). */
export const REQUIRED_PLUGIN_COMMANDS = [
  { sub: ['plugin', 'marketplace', 'add'], json: false },
  { sub: ['plugin', 'marketplace', 'list'], json: true },
  { sub: ['plugin', 'marketplace', 'remove'], json: false },
  { sub: ['plugin', 'add'], json: true },
  { sub: ['plugin', 'list'], json: true },
  { sub: ['plugin', 'remove'], json: false },
];

/** `codex <sub> --help` 결과로 그 하위 명령을 쓸 수 있는지 본다. */
export function helpSupports(req, { code, stdout }) {
  if (code !== 0) return false;
  if (!stdout.includes(`Usage: codex ${req.sub.join(' ')}`)) return false;
  return !req.json || /(^|\s)--json\b/m.test(stdout);
}

/** 설정을 바꾸기 전에 이 Codex CLI가 플러그인 명령을 지원하는지 확인한다. 모자라면 한국어로 멈춘다. */
export async function assertPluginCommands(codex, version) {
  const missing = [];
  for (const req of REQUIRED_PLUGIN_COMMANDS) {
    const res = await runCodex(codex, [...req.sub, '--help'], { allowFail: true });
    if (!helpSupports(req, res)) missing.push(`codex ${req.sub.join(' ')}${req.json ? ' --json' : ''}`);
  }
  if (missing.length > 0) {
    throw new Error(
      `이 Codex CLI(${version || codex})는 플러그인 설치 명령을 지원하지 않아요(없는 명령: ${missing.join(', ')}). Codex 앱을 최신으로 업데이트하거나 --codex <새 버전 경로>로 알려 주세요.`,
    );
  }
}

/** 두 폴더가 같은 곳인지. Windows는 대소문자와 `\\?\` 접두를 무시한다. */
export function samePath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  if (platform !== 'win32') return path.posix.resolve(a) === path.posix.resolve(b);
  const norm = (p) => path.win32.resolve(p.replace(/^\\\\\?\\/, '')).toLowerCase();
  return norm(a) === norm(b);
}

export function codexHome() {
  return process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(os.homedir(), '.codex');
}

/** codex 실행. Windows의 .cmd 래퍼는 셸 없이 cmd.exe /d /s /c 로 부른다. */
export function runCodex(codex, args, { allowFail = false } = {}) {
  let file = codex;
  let argv = args;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(codex)) {
    file = process.env.ComSpec ?? 'cmd.exe';
    argv = ['/d', '/s', '/c', codex, ...args];
  }
  return new Promise((resolve, reject) => {
    execFile(file, argv, { encoding: 'utf8', env: process.env, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      if (code !== 0 && !allowFail) {
        reject(new Error(`codex ${args.join(' ')} 실패(${code}): ${(stderr || stdout).trim()}`));
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}

export async function runCodexJson(codex, args) {
  const { stdout } = await runCodex(codex, [...args, '--json']);
  return JSON.parse(stdout);
}

/** config.toml을 config.toml.nh-backup-<ts>로 복사한다. 없으면 null. */
export async function backupConfig(home) {
  const cfg = path.join(home, 'config.toml');
  try {
    await access(cfg, constants.F_OK);
  } catch {
    return null;
  }
  const ts = new Date().toISOString().replace(/[-:.]/g, '');
  const dest = `${cfg}.nh-backup-${ts}`;
  await copyFile(cfg, dest);
  return dest;
}

/** 백업에 있던 줄(빈 줄·주석 제외) 가운데 지금 config.toml에서 사라진 줄. 다른 설정을 덮어쓰지 않았는지 확인용. */
export async function missingLines(backupPath, home) {
  if (!backupPath) return [];
  const before = (await readFile(backupPath, 'utf8')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  let after = '';
  try {
    after = await readFile(path.join(home, 'config.toml'), 'utf8');
  } catch {
    return before;
  }
  const now = new Set(after.split(/\r?\n/).map((l) => l.trim()));
  return before.filter((l) => !now.has(l));
}

export function log(line) {
  process.stdout.write(`${line}\n`);
}
