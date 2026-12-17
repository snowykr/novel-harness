/**
 * PreToolUse 쓰기 가드: 에이전트가 셸·패치로 작가 문서(원고/·설정집/·줄거리/)나 `.nh/`를 직접 쓰려 하면 찾아낸다.
 * 셸 명령은 완전히 해석할 수 없으므로 "쓰기 동사 + 보호 경로" 휴리스틱이다. 최종 방어는 core의 해시 대조다.
 */
import path from 'node:path';
import { discoverWorkspaceRoot } from '../core/workspace.js';

export const PROTECTED_DIRS = ['원고', '설정집', '줄거리', '.nh'] as const;
export type ProtectedDir = (typeof PROTECTED_DIRS)[number];

export interface GuardHit {
  dir: ProtectedDir;
  /** 작품 폴더 기준 '/' 상대경로(알 수 있을 때). */
  rel: string;
}

function firstProtected(rel: string): ProtectedDir | null {
  const seg = rel.normalize('NFC').split('/')[0];
  return (PROTECTED_DIRS as readonly string[]).includes(seg ?? '') ? (seg as ProtectedDir) : null;
}

/** 절대경로가 어떤 작품 폴더의 보호 영역 안이면 그 정보를 돌려준다. 작품 밖이면 null. */
export async function protectedTarget(absPath: string, workspaceHint?: string | null): Promise<GuardHit | null> {
  const abs = path.resolve(absPath);
  const roots: string[] = [];
  if (workspaceHint) roots.push(workspaceHint);
  const found = await discoverWorkspaceRoot(path.dirname(abs));
  if (found) roots.push(found);
  for (const root of roots) {
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const posix = rel.split(path.sep).join('/');
    const dir = firstProtected(posix);
    if (dir) return { dir, rel: posix.normalize('NFC') };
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

interface Segment {
  words: string[];
  /** 이 세그먼트의 출력 리다이렉트 대상(>, >>, &>, >|). */
  redirects: string[];
}

/** 따옴표를 존중하는 아주 작은 셸 토크나이저. 제어 연산자에서 세그먼트를 나눈다. */
export function splitShell(command: string): Segment[] {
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
      const j = command.indexOf("'", i + 1);
      const end = j === -1 ? command.length : j;
      word += command.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== '"') {
        if (command[j] === '\\' && j + 1 < command.length) {
          word += command[j + 1];
          j += 2;
        } else word += command[j++];
      }
      inWord = true;
      i = j;
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === ' ' || c === '\t') {
      pushWord();
    } else if (c === '\n' || c === ';' || c === '(' || c === ')') {
      endSeg();
    } else if (c === '|' || c === '&') {
      // `&>` / `&>>`는 리다이렉트다.
      if (c === '&' && command[i + 1] === '>') {
        pushWord();
        i += command[i + 2] === '>' ? 2 : 1;
        pendingRedirect = true;
        continue;
      }
      // `>&2`, `2>&1` 같은 fd 복제는 앞의 `>` 처리에서 걸러진다.
      endSeg();
      if (command[i + 1] === c) i++;
    } else if (c === '>') {
      // 앞에 붙은 fd 번호(2>)는 버린다.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else pushWord();
      if (command[i + 1] === '>' || command[i + 1] === '|') i++;
      if (command[i + 1] === '&') {
        // fd 복제(>&2): 파일 대상이 아니다.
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
const INTERPRETERS = new Set(['python', 'python3', 'node', 'deno', 'bun', 'osascript', 'ruby', 'perl', 'php', 'pwsh', 'powershell']);
const GIT_WRITE = new Set(['checkout', 'restore', 'rm', 'mv', 'reset', 'clean', 'apply', 'stash', 'am']);
const WRITE_HINT = /(write|open\s*\([^)]*,\s*['"][wax]|unlink|rename|remove|rmSync|>|appendFile|truncate|Set-Content|Out-File|Remove-Item|Move-Item|Copy-Item)/i;

function mentionsProtected(text: string): boolean {
  return /(^|[\s/"'=:(])(원고|설정집|줄거리|\.nh)(\/|$|["'\s)])/u.test(text.normalize('NFC'));
}

/**
 * 셸 명령이 쓰려는(또는 지우려는) 경로 후보를 돌려준다.
 * `opaque`는 인터프리터 코드처럼 경로를 특정할 수 없지만 보호 경로를 언급하며 쓰기 낌새가 있는 경우다.
 */
export function shellWriteTargets(command: string, depth = 0): { paths: string[]; opaque: boolean } {
  const paths: string[] = [];
  let opaque = false;
  for (const seg of splitShell(command)) {
    paths.push(...seg.redirects);
    let words = seg.words.filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || w.includes('/'));
    while (words.length && WRAPPERS.has(path.basename(words[0]!))) {
      words = words.slice(1);
      while (words.length && words[0]!.startsWith('-')) words = words.slice(1);
    }
    if (!words.length) continue;
    const cmd = path.basename(words[0]!);
    const args = words.slice(1);
    const operands = args.filter((a) => !a.startsWith('-'));
    if (WRITE_ALL_ARGS.has(cmd)) paths.push(...operands);
    else if (WRITE_LAST_ARG.has(cmd)) {
      const tIdx = args.findIndex((a) => a === '-t' || a === '--target-directory');
      if (tIdx !== -1 && args[tIdx + 1]) paths.push(args[tIdx + 1]!);
      else if (operands.length) paths.push(operands[operands.length - 1]!);
    } else if (INPLACE.has(cmd) && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
      paths.push(...operands);
    } else if (cmd === 'dd') {
      for (const a of args) if (a.startsWith('of=')) paths.push(a.slice(3));
    } else if (cmd === 'git' && args.some((a) => GIT_WRITE.has(a))) {
      paths.push(...operands.filter((a) => !GIT_WRITE.has(a)));
    } else if (cmd === 'apply_patch' || cmd === 'applypatch') {
      paths.push(...patchTargets(command));
    } else if (SHELLS.has(cmd)) {
      const cIdx = args.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (cIdx !== -1 && args[cIdx + 1] && depth < 3) {
        const inner = shellWriteTargets(args[cIdx + 1]!, depth + 1);
        paths.push(...inner.paths);
        opaque ||= inner.opaque;
      }
    } else if (INTERPRETERS.has(cmd)) {
      const code = args.join(' ');
      if (mentionsProtected(code) && WRITE_HINT.test(code)) opaque = true;
    }
  }
  return { paths: paths.filter(Boolean), opaque };
}

export interface ToolCallSummary {
  toolName: string;
  toolInput: unknown;
  cwd: string;
}

function commandText(input: unknown): string | null {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const c = o.command ?? o.cmd ?? o.patch ?? o.input;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) {
    const arr = c as string[];
    // ["bash","-lc","<script>"] 형태는 스크립트만 본다.
    if (arr.length >= 3 && SHELLS.has(path.basename(arr[0]!)) && /^-[a-z]*c$/.test(arr[1]!)) return arr[2]!;
    return arr.map((a) => (/\s/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a)).join(' ');
  }
  return null;
}

/** 도구 호출이 보호 경로를 쓰려 하면 첫 위반을 돌려준다. */
export async function detectProtectedWrite(call: ToolCallSummary): Promise<GuardHit | null> {
  const name = call.toolName;
  const workspaceRoot = await discoverWorkspaceRoot(call.cwd);
  const resolve = (p: string) => path.resolve(call.cwd, p.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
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
    return text ? check(patchTargets(text)) : null;
  }
  if (/^(Bash|shell|exec_command|local_shell|container\.exec|unified_exec)$/.test(name)) {
    const text = commandText(call.toolInput);
    if (!text) return null;
    const { paths, opaque } = shellWriteTargets(text);
    const hit = await check(paths);
    if (hit) return hit;
    if (opaque && workspaceRoot) {
      const m = text.normalize('NFC').match(/(원고|설정집|줄거리|\.nh)(?=\/|["'\s)]|$)/u);
      if (m) return { dir: m[1] as ProtectedDir, rel: m[1]! };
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
