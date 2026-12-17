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

/** 앱 번들 Codex CLI(앱과 같은 버전) → PATH의 codex 순서. `--codex`나 NH_CODEX로 지정할 수 있다. */
export async function findCodex(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.NH_CODEX) candidates.push(process.env.NH_CODEX);
  if (process.platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
    candidates.push(path.join(os.homedir(), 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'));
  }
  for (const c of candidates) if (await isExecutable(c)) return c;
  const onPath = await which('codex');
  if (onPath) return onPath;
  throw new Error('Codex CLI를 찾지 못했어요. Codex(ChatGPT) 앱을 설치하거나 --codex <경로>로 알려 주세요.');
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
    execFile(file, argv, { encoding: 'utf8', env: process.env, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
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
