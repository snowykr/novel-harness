/**
 * 훅 처리기(architecture-plan §9). 모두 fail-open이고, PreToolUse만 보호 경로 쓰기를 거부한다.
 * Codex는 `mcp_tool` 훅(nh_hook 도구)으로, 다른 호스트는 `nh hook <event>` 명령으로 같은 처리기를 부른다.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { exists, readJsonOr, writeJson, withLock } from '../core/fsx.js';
import { sha256 } from '../core/hash.js';
import { checkpoint } from '../core/history/index.js';
import { workspaceStatus } from '../core/status.js';
import { AUTHOR_DIRS, NH_PATHS, discoverWorkspaceRoot, openWorkspace, type Workspace } from '../core/workspace.js';
import { denyReason, detectProtectedWrite } from './guard.js';
import { recordTurn } from './turns.js';
import type { HookContext, HookHandler } from './index.js';

const TAG = '[novel-harness]';

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

async function findWorkspace(cwd: string): Promise<Workspace | null> {
  const root = await discoverWorkspaceRoot(cwd);
  return root ? openWorkspace(root) : null;
}

function rulesLine(root: string): string {
  return (
    `규칙: 원고/는 절대 고치지 않아요. 설정집/·줄거리/·.nh/는 직접 쓰지 말고 nh_* 도구로만 바꿔요. ` +
    `건너뛴 검사를 통과라고 말하지 않아요. nh 도구를 부를 때 workspace="${root}"를 넘기세요.`
  );
}

function context(event: string, text: string): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

// ───────────────────────── SessionStart ─────────────────────────

export const sessionStart: HookHandler = async (_input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  if (!ws) {
    const looksLikeWork = (await Promise.all(['원고', '설정집', '줄거리'].map((d) => exists(path.join(ctx.cwd, d))))).some(Boolean);
    if (!looksLikeWork) return {};
    return context(
      'SessionStart',
      `${TAG} 이 폴더(${ctx.cwd})에 원고·설정집 폴더가 있지만 아직 작품으로 등록되지 않았어요. 작가가 원하면 novel-start 스킬로 등록을 안내하세요.`,
    );
  }
  const st = await workspaceStatus(ws);
  const lines = [`${TAG} 작품 폴더: ${ws.root}`, ...st.summary.slice(0, 6), rulesLine(ws.root)];
  return context('SessionStart', lines.join('\n'));
};

// ───────────────────────── UserPromptSubmit ─────────────────────────

/** 인용(따옴표·인용 블록) 속 단어는 트리거에서 뺀다(원고 인용 오탐 방지). */
export function stripQuoted(prompt: string): string {
  return prompt
    .normalize('NFC')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n')
    .replace(/“[^”]*”|‘[^’]*’|"[^"]*"|「[^」]*」|『[^』]*』|```[\s\S]*?```/g, ' ');
}

const READONLY_TRIGGER = /(검수|검토|점검|관계도|인물\s*관계|타임라인|연표|시간\s*순서|흐름|구조도|복선|리포트|보고서|그림으로|시각화|대시보드|한눈에)/u;

export function isReadOnlyTrigger(prompt: string): boolean {
  return READONLY_TRIGGER.test(stripQuoted(prompt));
}

export const userPromptSubmit: HookHandler = async (input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  if (!ws) return {};
  const prompt = str(input.prompt) ?? '';
  if (prompt.trim()) {
    const turnId = str(input.turn_id);
    const sessionId = str(input.session_id);
    await recordTurn(ws, {
      prompt,
      ...(turnId ? { turnId } : {}),
      ...(sessionId ? { sessionId } : {}),
      host: str(input.host) ?? 'codex',
    });
  }
  if (!isReadOnlyTrigger(prompt)) return {};
  return context(
    'UserPromptSubmit',
    `${TAG} 이번 요청은 읽기 전용 검수·보기예요. 원고/·설정집/·줄거리/·.nh/ 파일을 고치지 마세요. ` +
      `결과는 nh_check·nh_view·nh_render 같은 nh 도구로 만들고, 실행하지 못한 검사는 '검사하지 않음'으로 보고하세요. ` +
      `workspace="${ws.root}"`,
  );
};

// ───────────────────────── PreToolUse ─────────────────────────

export const preToolUse: HookHandler = async (input, ctx) => {
  const toolName = str(input.tool_name) ?? '';
  const hit = await detectProtectedWrite({ toolName, toolInput: input.tool_input, cwd: ctx.cwd });
  if (!hit) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: denyReason(hit),
    },
  };
};

// ───────────────────────── Stop ─────────────────────────

/** 마지막 체크포인트 때 작가 폴더 파일들의 sha256(`.nh/cache/`, gitignore 대상). */
export const CHECKPOINT_STATE = `${NH_PATHS.cache}/checkpoint.json`;

interface CheckpointState {
  files: Record<string, string>;
  at?: string;
}

async function walkFiles(root: string, rel: string, out: string[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const child = `${rel}/${e.name.normalize('NFC')}`;
    if (e.isDirectory()) await walkFiles(root, child, out);
    else if (e.isFile()) out.push(child);
  }
}

/** 작가 폴더(설정집·줄거리·원고·아이디어)의 지금 파일 sha256. */
export async function authorManifest(ws: Workspace): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const d of AUTHOR_DIRS) await walkFiles(ws.root, d, files);
  const out: Record<string, string> = {};
  for (const rel of files.sort()) {
    try {
      out[rel] = sha256(await fs.readFile(ws.abs(rel)));
    } catch {
      // 읽는 사이 사라진 파일은 다음 체크포인트에서 처리한다.
    }
  }
  return out;
}

export function changedPaths(before: Record<string, string>, now: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...keys].filter((k) => before[k] !== now[k]).sort();
}

export const stop: HookHandler = async (_input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  if (!ws || ws.config.mode === 'gdocs') return {};
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const prev = await readJsonOr<CheckpointState>(ws.abs(CHECKPOINT_STATE), { files: {} });
    const now = await authorManifest(ws);
    const changed = changedPaths(prev.files, now);
    if (changed.length === 0) return {};
    const first = Object.keys(prev.files).length === 0;
    const title = first ? `작품 파일 기록 시작(${changed.length}개)` : `작업 중 바뀐 파일 보존(${changed.length}개)`;
    const res = await checkpoint(ws, title, changed);
    if (!res.preserved) {
      return { systemMessage: `${TAG} 바뀐 파일 ${changed.length}개를 이력에 남기지 못했어요(미보존). ${res.error ?? ''}`.trim() };
    }
    await writeJson(ws.abs(CHECKPOINT_STATE), { files: now, at: new Date().toISOString() } satisfies CheckpointState);
    return {};
  });
};

export const DEFAULT_HANDLERS: Record<string, HookHandler> = {
  'session-start': sessionStart,
  'user-prompt-submit': userPromptSubmit,
  'pre-tool-use': preToolUse,
  stop,
};

export type { HookContext };
