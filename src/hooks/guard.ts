/**
 * PreToolUse 쓰기 가드: 에이전트가 셸·패치로 작가 문서(원고/·설정집/·줄거리/)나 `.nh/`를 직접 쓰려 하면 찾아낸다.
 * 셸 명령은 완전히 해석할 수 없으므로 "쓰기 동사 + 보호 경로" 휴리스틱이다. 최종 방어는 core의 해시 대조다.
 * POSIX 셸(bash·zsh)과 Windows 셸(PowerShell·cmd)을 각각의 따옴표·이스케이프 규칙으로 읽는다.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverWorkspaceRoot } from '../core/workspace.js';

export const PROTECTED_DIRS = ['원고', '설정집', '줄거리', '.nh'] as const;
export type ProtectedDir = (typeof PROTECTED_DIRS)[number];

export interface GuardHit {
  dir: ProtectedDir;
  /** 작품 폴더 기준 '/' 상대경로(알 수 있을 때). */
  rel: string;
}

/** 셸 문법. `posix`는 bash·zsh, `windows`는 PowerShell·cmd(백슬래시는 경로 구분자, 이스케이프는 백틱). */
export type ShellDialect = 'posix' | 'windows';

function firstProtected(rel: string): ProtectedDir | null {
  const seg = (rel.normalize('NFC').split('/')[0] ?? '').toLowerCase();
  return (PROTECTED_DIRS as readonly string[]).includes(seg) ? (seg as ProtectedDir) : null;
}

/** 실제 경로: 있는 가장 가까운 조상까지 링크·정션을 풀고 나머지를 붙인다. */
async function canonicalPath(abs: string): Promise<string> {
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = await fs.realpath(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

function relInside(root: string, abs: string): string | null {
  const rel = path.relative(root.normalize('NFC'), abs.normalize('NFC'));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/**
 * 절대경로가 어떤 작품 폴더의 보호 영역 안이면 그 정보를 돌려준다. 작품 밖이면 null.
 * 글자 그대로의 경로와 실제 경로(링크·정션을 푼 것)를 모두 실제 작품 루트와 견준다.
 */
export async function protectedTarget(absPath: string, workspaceHint?: string | null): Promise<GuardHit | null> {
  const abs = path.resolve(absPath);
  const real = await canonicalPath(abs);
  const roots = new Set<string>();
  const addRoot = async (r: string | null | undefined) => {
    if (!r) return;
    roots.add(path.resolve(r));
    roots.add(await canonicalPath(path.resolve(r)));
  };
  await addRoot(workspaceHint);
  await addRoot(await discoverWorkspaceRoot(path.dirname(abs)));
  if (real !== abs) await addRoot(await discoverWorkspaceRoot(path.dirname(real)));
  for (const root of roots) {
    for (const p of real === abs ? [abs] : [abs, real]) {
      const rel = relInside(root, p);
      if (rel === null) continue;
      const dir = firstProtected(rel);
      if (dir) return { dir, rel: [dir, ...rel.normalize('NFC').split('/').slice(1)].join('/') };
    }
  }
  return null;
}

// ───────────────────────── apply_patch ─────────────────────────

/** apply_patch 본문에서 쓰는 파일 경로들을 뽑는다. */
export function patchTargets(patch: string): string[] {
  const out: string[] = [];
  const re = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
  for (const m of patch.matchAll(re)) out.push(m[1]!.trim());
  return out;
}

// ───────────────────────── shell ─────────────────────────

export interface Segment {
  words: string[];
  /** 이 세그먼트의 출력 리다이렉트 대상(>, >>, &>, >|, PowerShell *>). */
  redirects: string[];
}

/** POSIX 큰따옴표 안에서 백슬래시가 이스케이프하는 글자. */
const DQ_ESCAPABLE = new Set(['\\', '"', '$', '`', '\n']);

/**
 * 따옴표를 존중하는 작은 셸 토크나이저. 제어 연산자(; | || && & 줄바꿈 괄호)에서 세그먼트를 나눈다.
 * posix: 따옴표 밖 `\x`는 x, 큰따옴표 안에서는 `\\ \" \$ \`` 와 줄바꿈만 이스케이프(나머지 백슬래시는 글자 그대로).
 * windows: 백슬래시는 글자 그대로(경로 구분자), 백틱이 이스케이프, 따옴표 안 `""`·`''`는 따옴표 한 글자. 중괄호도 나눈다.
 */
export function splitShell(command: string, dialect: ShellDialect = 'posix'): Segment[] {
  const win = dialect === 'windows';
  const segs: Segment[] = [];
  let cur: Segment = { words: [], redirects: [] };
  let word = '';
  let inWord = false;
  let pendingRedirect = false;
  const pushWord = () => {
    if (!inWord) return;
    if (pendingRedirect) {
      cur.redirects.push(word);
      pendingRedirect = false;
    } else cur.words.push(word);
    word = '';
    inWord = false;
  };
  const endSeg = () => {
    pushWord();
    pendingRedirect = false;
    if (cur.words.length || cur.redirects.length) segs.push(cur);
    cur = { words: [], redirects: [] };
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        const k = command.indexOf("'", j);
        if (k === -1) {
          word += command.slice(j);
          j = command.length;
          break;
        }
        word += command.slice(j, k);
        if (win && command[k + 1] === "'") {
          word += "'";
          j = k + 2;
          continue;
        }
        j = k;
        break;
      }
      inWord = true;
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < command.length) {
        const d = command[j]!;
        if (d === '"') {
          if (win && command[j + 1] === '"') {
            word += '"';
            j += 2;
            continue;
          }
          break;
        }
        if (!win && d === '\\' && j + 1 < command.length && DQ_ESCAPABLE.has(command[j + 1]!)) {
          if (command[j + 1] !== '\n') word += command[j + 1];
          j += 2;
        } else if (win && d === '`' && j + 1 < command.length) {
          word += command[j + 1];
          j += 2;
        } else word += command[j++];
      }
      inWord = true;
      i = j;
    } else if (!win && c === '\\' && i + 1 < command.length) {
      if (command[i + 1] !== '\n') {
        word += command[i + 1];
        inWord = true;
      }
      i++;
    } else if (win && c === '`' && i + 1 < command.length) {
      if (command[i + 1] !== '\n' && command[i + 1] !== '\r') {
        word += command[i + 1];
        inWord = true;
      }
      i++;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      pushWord();
    } else if (c === '\n' || c === ';' || c === '(' || c === ')' || (win && (c === '{' || c === '}'))) {
      endSeg();
    } else if (c === '|' || c === '&') {
      // `&>` / `&>>`는 리다이렉트다.
      if (c === '&' && command[i + 1] === '>') {
        pushWord();
        i += command[i + 2] === '>' ? 2 : 1;
        pendingRedirect = true;
        continue;
      }
      endSeg();
      if (command[i + 1] === c) i++;
    } else if (c === '>') {
      // 앞에 붙은 fd 번호(2>)나 PowerShell 모든 스트림(*>)은 버린다.
      if (inWord && /^(\d+|\*)$/.test(word)) {
        word = '';
        inWord = false;
      } else pushWord();
      if (command[i + 1] === '>' || command[i + 1] === '|') i++;
      if (command[i + 1] === '&') {
        // fd 복제(>&2, 2>&1): 파일 대상이 아니다.
        i++;
        while (i + 1 < command.length && /[0-9-]/.test(command[i + 1]!)) i++;
        continue;
      }
      pendingRedirect = true;
    } else if (c === '<') {
      pushWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSeg();
  return segs;
}

const WRAPPERS = new Set(['sudo', 'env', 'command', 'builtin', 'exec', 'nohup', 'time', 'xargs', 'nice']);
const WRITE_ALL_ARGS = new Set(['rm', 'rmdir', 'unlink', 'mv', 'touch', 'truncate', 'tee', 'shred', 'mkdir', 'chmod', 'chown', 'chflags', 'xattr', 'setfile']);
const WRITE_LAST_ARG = new Set(['cp', 'ln', 'install', 'rsync', 'ditto', 'scp']);
const INPLACE = new Set(['sed', 'gsed', 'perl', 'ruby']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const POWERSHELLS = new Set(['powershell', 'pwsh']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'deno', 'bun', 'osascript', 'ruby', 'perl', 'php']);
const GIT_WRITE = new Set(['checkout', 'restore', 'rm', 'mv', 'reset', 'clean', 'apply', 'stash', 'am']);
const WRITE_HINT = /(write|open\s*\([^)]*,\s*['"][wax]|unlink|rename|remove|rmSync|>|appendFile|truncate|Set-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Add-Content|Delete|Move|Copy|Replace|Create)/i;
/** 세그먼트 앞의 셸 문법 낱말(명령이 아니다). */
const LEADING_KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const CD = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl', 'push-location']);
const POPD = new Set(['popd', 'pop-location']);

// Windows(PowerShell 명령과 별칭, cmd 내장 명령). 이름은 소문자로 견준다.
/** 모든 경로 인자를 쓰기 대상으로 보는 명령. */
const WIN_WRITE_ALL = new Set([
  'set-content', 'sc', 'add-content', 'ac', 'clear-content', 'clc', 'out-file', 'tee-object', 'tee',
  'new-item', 'ni', 'md', 'mkdir', 'remove-item', 'ri', 'rm', 'rmdir', 'rd', 'del', 'erase',
  'move-item', 'mi', 'move', 'mv', 'rename-item', 'rni', 'ren', 'rename',
  'export-csv', 'export-clixml', 'set-itemproperty', 'clear-item', 'set-acl',
]);
/** 마지막(두 번째) 위치 인자 또는 -Destination이 쓰기 대상인 복사 명령. 대상이 없으면 현재 폴더로 복사한다. */
const WIN_COPY = new Set(['copy-item', 'cpi', 'copy', 'cp', 'xcopy', 'robocopy']);
/** 이름이 쓰기 대상 경로를 뜻하는 PowerShell 매개변수(앞부분 줄임 허용). */
const WIN_PATH_PARAMS = ['path', 'literalpath', 'pspath', 'lp', 'destination', 'destinationpath', 'filepath', 'outfile', 'outputpath', 'name', 'newname'];
/** 값을 받지만 경로가 아닌 매개변수(값을 위치 인자로 오해하지 않게 건너뛴다). */
const WIN_VALUE_PARAMS = new Set(['value', 'encoding', 'itemtype', 'type', 'filter', 'include', 'exclude', 'credential', 'width', 'stream', 'delimiter', 'inputobject', 'erroraction', 'warningaction', 'outvariable', 'errorvariable']);
const WIN_SINK = /^(\$null|nul|nul:|con|\/dev\/null)$/i;
const DOTNET_WRITE = /\[(System\.)?IO\.(File|Directory)\]\s*::\s*(Write|Append|Delete|Move|Copy|Create|Replace|Open)/i;
const CMDLET_HINT = /(^|[\s;|&({])(Set-Content|Add-Content|Clear-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|Tee-Object|Set-Location|Push-Location|Export-Csv)\b/i;

function mentionsProtected(text: string): boolean {
  return /(^|[\s/\\"'=:(])(원고|설정집|줄거리|\.nh)([/\\]|$|["'\s)])/iu.test(text.normalize('NFC'));
}

/** 명령 이름: 경로·확장자(.exe 등)를 떼고 소문자로. */
function commandName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase();
}

/** 문자열 명령이 PowerShell·cmd로 쓰인 것 같은지. */
export function looksLikeWindowsShell(command: string): boolean {
  if (CMDLET_HINT.test(command) || DOTNET_WRITE.test(command)) return true;
  const first = command.trimStart().split(/\s+/)[0] ?? '';
  return POWERSHELLS.has(commandName(first)) || commandName(first) === 'cmd';
}

/** 이 호스트에서 문자열 명령을 읽을 문법들. Windows 호스트는 두 문법을 모두 본다(Git Bash와 PowerShell). */
export function dialectsFor(command: string, platform: NodeJS.Platform = process.platform): ShellDialect[] {
  if (platform === 'win32') return ['windows', 'posix'];
  return looksLikeWindowsShell(command) ? ['posix', 'windows'] : ['posix'];
}

/** 쓰기 대상 후보와, 대상 폴더를 알 수 없게 된 이동(`cd "$X"` 등) 여부. */
export interface ShellTargets {
  /** 쓰기 대상 후보. 상대경로면 명령 안의 cd를 반영한 것이고, 호출자가 작업 폴더 기준으로 푼다. */
  paths: string[];
  /** 인터프리터 코드처럼 경로를 특정할 수 없지만 보호 경로를 언급하며 쓰기 낌새가 있다. */
  opaque: boolean;
  /** 명령이 옮겨 간 폴더(cd·pushd·Set-Location 대상, 알 수 있는 것만). */
  dirs: string[];
}

function decodeEncodedCommand(b64: string): string {
  try {
    return Buffer.from(b64, 'base64').toString('utf16le');
  } catch {
    return '';
  }
}

/** PowerShell·cmd 호출의 내부 스크립트(`-Command …`, `-EncodedCommand …`, `/c …`). 없으면 null. */
function windowsInnerScript(cmd: string, args: string[]): string | null {
  if (POWERSHELLS.has(cmd)) {
    const enc = args.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
    if (enc !== -1 && args[enc + 1]) return decodeEncodedCommand(args[enc + 1]!);
    const ci = args.findIndex((a) => /^-(c|command)$/i.test(a));
    if (ci !== -1) return args.slice(ci + 1).join(' ');
    // 매개변수 없이 스크립트를 넘긴 경우(pwsh "…"). 값을 받는 실행 옵션은 값과 함께 뺀다.
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (/^-(executionpolicy|ep|windowstyle|w|outputformat|of|inputformat|if|configurationname|workingdirectory|wd|file|f|settingsfile)$/i.test(a)) i++;
      else if (!a.startsWith('-')) pos.push(a);
    }
    return pos.length ? pos.join(' ') : null;
  }
  if (cmd === 'cmd') {
    const ci = args.findIndex((a) => /^\/[ck]$/i.test(a));
    return ci !== -1 ? args.slice(ci + 1).join(' ') : null;
  }
  return null;
}

/** PowerShell 매개변수 이름(`-Path`, `-Path:x`, 줄임 `-lit`)을 나눈다. */
function splitParam(word: string): { name: string; inline?: string } | null {
  const m = /^-([A-Za-z][A-Za-z0-9]*)(?::(.*))?$/.exec(word);
  if (!m) return null;
  return m[2] !== undefined ? { name: m[1]!.toLowerCase(), inline: m[2] } : { name: m[1]!.toLowerCase() };
}

function isPathParam(name: string): boolean {
  return WIN_PATH_PARAMS.some((p) => p === name || (name.length >= 2 && p.startsWith(name) && name !== 'n'));
}

/** Windows 명령의 인자에서 경로 매개변수 값과 위치 인자를 가른다. cmd 스위치(/q, /s)는 버린다. */
function windowsArgs(args: string[]): { named: Map<string, string[]>; positional: string[] } {
  const named = new Map<string, string[]>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (/^\/[A-Za-z?]{1,2}(:\S*)?$/.test(a)) continue; // cmd 스위치
    const p = splitParam(a);
    if (!p) {
      positional.push(a);
      continue;
    }
    const takesValue = isPathParam(p.name) || WIN_VALUE_PARAMS.has(p.name);
    if (!takesValue) continue; // -Force, -Recurse 같은 스위치(값을 받는 모르는 매개변수의 값은 위치 인자로 남아 보수적으로 본다)
    const value = p.inline ?? args[++i];
    if (value === undefined) continue;
    if (isPathParam(p.name)) {
      const key = WIN_PATH_PARAMS.find((n) => n === p.name || n.startsWith(p.name)) ?? p.name;
      named.set(key, [...(named.get(key) ?? []), ...value.split(',').filter(Boolean)]);
    }
  }
  return { named, positional };
}

function windowsTargets(cmd: string, args: string[]): string[] | null {
  const isWrite = WIN_WRITE_ALL.has(cmd);
  const isCopy = WIN_COPY.has(cmd);
  if (!isWrite && !isCopy) return null;
  const { named, positional } = windowsArgs(args);
  const pathVals = [...(named.get('path') ?? []), ...(named.get('literalpath') ?? []), ...(named.get('pspath') ?? []), ...(named.get('lp') ?? [])];
  const dest = [...(named.get('destination') ?? []), ...(named.get('destinationpath') ?? [])];
  if (isCopy) {
    if (dest.length) return dest;
    if (cmd === 'robocopy' || cmd === 'xcopy') return [positional[1] ?? '.'];
    const sources = pathVals.length ? pathVals : positional.slice(0, 1);
    const rest = pathVals.length ? positional : positional.slice(1);
    return rest.length ? [rest[rest.length - 1]!] : sources.length ? ['.'] : [];
  }
  const out = [...pathVals, ...dest, ...(named.get('filepath') ?? []), ...(named.get('outfile') ?? []), ...(named.get('outputpath') ?? []), ...positional];
  const names = [...(named.get('name') ?? []), ...(named.get('newname') ?? [])];
  for (const n of names) {
    out.push(n);
    for (const base of pathVals.length ? pathVals : positional.slice(0, 1)) out.push(`${base}/${n}`);
  }
  return out;
}

/** 위치 이동 명령의 대상 폴더. 알 수 없으면(변수·`-`·명령 치환·인자 없는 pushd 등) undefined. POSIX `cd`만 인자가 없으면 집 폴더. */
function cdTarget(cmd: string, args: string[], dialect: ShellDialect): string | undefined {
  let target: string | undefined;
  if (dialect === 'windows' || cmd === 'set-location' || cmd === 'sl' || cmd === 'push-location') {
    const { named, positional } = windowsArgs(args);
    target = (named.get('path') ?? named.get('literalpath') ?? named.get('lp') ?? positional)[0];
  } else target = args.find((a) => a === '-' || !a.startsWith('-'));
  if (target === undefined) return dialect === 'posix' && (cmd === 'cd' || cmd === 'chdir') ? '~' : undefined;
  if (target === '-' || /[$`%*?]/.test(target)) return undefined;
  return target;
}

function expandHome(p: string): string {
  const home = os.homedir();
  return p
    .replace(/^~(?=[/\\]|$)/, home)
    .replace(/^(\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%)(?=[/\\]|$)/i, home);
}

function joinDir(dir: string | null, p: string, dialect: ShellDialect): string {
  let q = expandHome(p);
  if (dialect === 'windows' && process.platform !== 'win32') q = q.replace(/\\/g, '/');
  if (!dir || path.isAbsolute(q) || /^[A-Za-z]:[\\/]/.test(q)) return q;
  return path.join(dir, q);
}

function scanShell(command: string, dialect: ShellDialect, depth: number, out: ShellTargets & { ambiguous: boolean }): void {
  let dir: string | null = null;
  const stack: { dir: string | null; unknown: boolean }[] = [];
  let unknownDir = false;
  const emit = (p: string) => {
    if (!p) return;
    if (dialect === 'windows' && WIN_SINK.test(p)) return;
    out.paths.push(joinDir(dir, p, dialect));
    if (unknownDir) out.ambiguous = true;
  };
  const recurse = (inner: string, innerDialect: ShellDialect) => {
    if (depth >= 3) return;
    const sub: ShellTargets & { ambiguous: boolean } = { paths: [], opaque: false, dirs: [], ambiguous: false };
    scanShell(inner, innerDialect, depth + 1, sub);
    for (const p of sub.paths) emit(p);
    for (const d of sub.dirs) out.dirs.push(joinDir(dir, d, innerDialect));
    out.opaque ||= sub.opaque;
    out.ambiguous ||= sub.ambiguous || (unknownDir && sub.paths.length > 0);
  };
  if (dialect === 'windows' && mentionsProtected(command) && DOTNET_WRITE.test(command)) out.opaque = true;

  for (const seg of splitShell(command, dialect)) {
    for (const r of seg.redirects) emit(r);
    let words = seg.words.filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || w.includes('/'));
    for (;;) {
      if (words.length && LEADING_KEYWORDS.has(words[0]!)) words = words.slice(1);
      else if (words.length && WRAPPERS.has(commandName(words[0]!))) {
        words = words.slice(1);
        while (words.length && words[0]!.startsWith('-')) words = words.slice(1);
      } else break;
    }
    if (!words.length) continue;
    const cmd = commandName(words[0]!);
    const args = words.slice(1);

    if (CD.has(cmd)) {
      const t = cdTarget(cmd, args, dialect);
      if (cmd === 'pushd' || cmd === 'push-location') stack.push({ dir, unknown: unknownDir });
      if (t === undefined) unknownDir = true;
      else {
        dir = joinDir(dir, t, dialect);
        // 절대경로로 옮기면 앞의 알 수 없던 이동은 상관없다.
        if (path.isAbsolute(expandHome(dir))) unknownDir = false;
        if (!unknownDir) out.dirs.push(dir);
      }
      continue;
    }
    if (POPD.has(cmd)) {
      const prev = stack.pop();
      if (prev) {
        dir = prev.dir;
        unknownDir = prev.unknown;
      } else unknownDir = true;
      continue;
    }

    if (dialect === 'windows') {
      const inner = windowsInnerScript(cmd, args);
      if (inner !== null) {
        recurse(inner, 'windows');
        continue;
      }
      if (cmd === 'invoke-expression' || cmd === 'iex') {
        recurse(args.filter((a) => !a.startsWith('-')).join(' '), 'windows');
        continue;
      }
      const t = windowsTargets(cmd, args);
      if (t) {
        for (const p of t) emit(p);
        continue;
      }
    } else if (POWERSHELLS.has(cmd) || cmd === 'cmd') {
      const inner = windowsInnerScript(cmd, args);
      if (inner !== null) recurse(inner, 'windows');
      continue;
    }

    const operands = args.filter((a) => !a.startsWith('-'));
    if (WRITE_ALL_ARGS.has(cmd)) for (const p of operands) emit(p);
    else if (WRITE_LAST_ARG.has(cmd)) {
      const tIdx = args.findIndex((a) => a === '-t' || a === '--target-directory');
      if (tIdx !== -1 && args[tIdx + 1]) emit(args[tIdx + 1]!);
      else if (operands.length) emit(operands[operands.length - 1]!);
    } else if (INPLACE.has(cmd) && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
      for (const p of operands) emit(p);
    } else if (cmd === 'dd') {
      for (const a of args) if (a.startsWith('of=')) emit(a.slice(3));
    } else if (cmd === 'git' && args.some((a) => GIT_WRITE.has(a))) {
      for (const p of operands.filter((a) => !GIT_WRITE.has(a))) emit(p);
    } else if (cmd === 'apply_patch' || cmd === 'applypatch') {
      for (const p of patchTargets(command)) emit(p);
    } else if (SHELLS.has(cmd)) {
      const cIdx = args.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (cIdx !== -1 && args[cIdx + 1]) recurse(args[cIdx + 1]!, 'posix');
    } else if (INTERPRETERS.has(cmd)) {
      const code = args.join(' ');
      if (mentionsProtected(code) && WRITE_HINT.test(code)) out.opaque = true;
    }
  }
}

/**
 * 셸 명령이 쓰려는(또는 지우려는) 경로 후보를 돌려준다. `dialects`를 주지 않으면 이 호스트에 맞게 고른다(`dialectsFor`).
 * 명령 안의 `cd`·`pushd`·`Set-Location`을 따라가고, 대상 폴더를 알 수 없게 된 뒤 쓰기가 있으면서 보호 폴더를 언급하면 `opaque`로 본다.
 */
export function shellWriteTargets(command: string, dialects: ShellDialect[] = dialectsFor(command)): ShellTargets {
  const acc: ShellTargets & { ambiguous: boolean } = { paths: [], opaque: false, dirs: [], ambiguous: false };
  for (const d of dialects) scanShell(command, d, 0, acc);
  const opaque = acc.opaque || (acc.ambiguous && mentionsProtected(command));
  return { paths: [...new Set(acc.paths.filter(Boolean))], opaque, dirs: [...new Set(acc.dirs)] };
}

export interface ToolCallSummary {
  toolName: string;
  toolInput: unknown;
  cwd: string;
}

interface CommandText {
  text: string;
  /** 문법이 확실할 때(배열 명령의 셸 이름으로 안 경우). */
  dialects?: ShellDialect[];
}

function commandText(input: unknown): CommandText | null {
  if (typeof input === 'string') return { text: input };
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const c = o.command ?? o.cmd ?? o.patch ?? o.input;
  if (typeof c === 'string') return { text: c };
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) {
    const arr = c as string[];
    if (!arr.length) return null;
    const head = commandName(arr[0]!);
    // ["bash","-lc","<script>"] 형태는 스크립트만 본다.
    if (arr.length >= 3 && SHELLS.has(head) && /^-[a-z]*c$/.test(arr[1]!)) return { text: arr[2]!, dialects: ['posix'] };
    if (POWERSHELLS.has(head) || head === 'cmd') {
      const inner = windowsInnerScript(head, arr.slice(1));
      if (inner !== null) return { text: inner, dialects: ['windows'] };
    }
    return { text: arr.map((a) => (/\s/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a)).join(' '), dialects: ['posix'] };
  }
  return null;
}

/** 도구가 받은 작업 폴더(Codex exec의 `workdir` 등). 상대경로면 세션 cwd 기준. */
function toolWorkdir(input: unknown, cwd: string): string {
  if (!input || typeof input !== 'object') return cwd;
  const o = input as Record<string, unknown>;
  const w = o.workdir ?? o.cwd ?? o.working_directory ?? o.workingDirectory;
  return typeof w === 'string' && w.trim() ? path.resolve(cwd, expandHome(w)) : cwd;
}

/** 도구 호출이 보호 경로를 쓰려 하면 첫 위반을 돌려준다. */
export async function detectProtectedWrite(call: ToolCallSummary): Promise<GuardHit | null> {
  const name = call.toolName;
  const cwd = toolWorkdir(call.toolInput, call.cwd);
  const workspaceRoot = await discoverWorkspaceRoot(cwd);
  const resolve = (p: string) => path.resolve(cwd, expandHome(p));
  const check = async (candidates: string[]): Promise<GuardHit | null> => {
    for (const c of candidates) {
      const hit = await protectedTarget(resolve(c), workspaceRoot);
      if (hit) return hit;
    }
    return null;
  };

  if (/^(apply_patch|Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) {
    const input = (call.toolInput ?? {}) as Record<string, unknown>;
    const filePath = input.file_path ?? input.notebook_path ?? input.path;
    if (typeof filePath === 'string') return check([filePath]);
    const text = commandText(call.toolInput);
    return text ? check(patchTargets(text.text)) : null;
  }
  if (/^(Bash|shell|exec_command|local_shell|container\.exec|unified_exec)$/.test(name)) {
    const cmd = commandText(call.toolInput);
    if (!cmd) return null;
    const { paths, opaque, dirs } = shellWriteTargets(cmd.text, cmd.dialects ?? dialectsFor(cmd.text));
    const hit = await check(paths);
    if (hit) return hit;
    if (opaque) {
      let root = workspaceRoot;
      for (const d of dirs) root ??= await discoverWorkspaceRoot(resolve(d));
      const m = root ? cmd.text.normalize('NFC').match(/(원고|설정집|줄거리|\.nh)(?=[/\\]|["'\s)]|$)/iu) : null;
      if (m) {
        const dir = m[1]!.toLowerCase() as ProtectedDir;
        return { dir, rel: dir };
      }
    }
    return null;
  }
  return null;
}

export function denyReason(hit: GuardHit): string {
  switch (hit.dir) {
    case '원고':
      return `원고(${hit.rel})는 작가만 고쳐요. 하네스는 원고를 바꾸지 않아요. 고칠 점은 검수 리포트나 제안으로 알려 주세요.`;
    case '설정집':
    case '줄거리':
      return `${hit.dir}(${hit.rel})는 직접 고치지 마세요. 설정 확정은 nh_confirm, 작가 답 반영은 nh_reflect_preview → nh_reflect 도구로만 해요(미리보기와 작가 승인이 필요해요).`;
    case '.nh':
      return `.nh/는 하네스 내부 기록이에요(${hit.rel}). 직접 고치지 말고 nh 도구(nh_observe_submit, nh_confirm, nh_restore 등)를 쓰세요.`;
  }
}
