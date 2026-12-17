/**
 * 훅 처리기(architecture-plan §9). 모두 fail-open이고, PreToolUse만 보호 경로 쓰기를 거부한다.
 * Codex는 `mcp_tool` 훅(nh_hook 도구)으로, 다른 호스트는 `nh hook <event>` 명령으로 같은 처리기를 부른다.
 */
import path from 'node:path';
import { exists } from '../core/fsx.js';
import { checkpointTurn } from '../core/history/index.js';
import { workspaceStatus } from '../core/status.js';
import { discoverWorkspaceRoot, openWorkspace, type Workspace } from '../core/workspace.js';
import { denyReason, detectProtectedWrite } from './guard.js';
import { bufferPendingTurn, recordTurn } from './turns.js';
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
    `건너뛴 검사를 통과라고 말하지 않아요. 작가에게 스킬·도구 이름(novel-*, nh_*)을 말하지 않아요. nh 도구를 부를 때 workspace="${root}"를 넘기세요.`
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

/** 작가가 nh 도구로 기록·반영을 함께 요청한 말("확정해줘", "반영해줘", "되돌려줘", 질문 답 등). 이때는 읽기 전용 알림을 붙이지 않는다. */
const WRITE_INTENT = /(확정|반영|되돌|복구|기록해|저장해|등록|정리해|답할게|회수할게|회상이야|일부러|맞아)/u;

export function isReadOnlyTrigger(prompt: string): boolean {
  const text = stripQuoted(prompt);
  return READONLY_TRIGGER.test(text) && !WRITE_INTENT.test(text);
}

export const userPromptSubmit: HookHandler = async (input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  const prompt = str(input.prompt) ?? '';
  if (prompt.trim()) {
    const turnId = str(input.turn_id);
    const sessionId = str(input.session_id);
    const turn = {
      prompt,
      ...(turnId ? { turnId } : {}),
      ...(sessionId ? { sessionId } : {}),
      host: str(input.host) ?? 'codex',
    };
    // 등록 전(작품 폴더 없음)이면 OS 임시 폴더에 보류했다가 nh_init이 옮긴다(등록 동의 증거).
    if (ws) await recordTurn(ws, turn);
    else await bufferPendingTurn(ctx.cwd, turn);
  }
  if (!ws) return {};
  if (!isReadOnlyTrigger(prompt)) return {};
  return context(
    'UserPromptSubmit',
    `${TAG} 이번 요청은 읽기 전용 검수·보기예요. 원고/·설정집/·줄거리/·.nh/ 파일을 직접 고치지 마세요(셸·패치 금지). ` +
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

export const stop: HookHandler = async (_input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  if (!ws) return {};
  // 바뀐 작가 파일과 `.nh/` 보존 상태(관찰·질문함·턴 기록 등)를 턴마다 기록한다.
  const { changed, result, state } = await checkpointTurn(ws);
  if (result && !result.preserved) {
    return { systemMessage: `${TAG} 바뀐 파일 ${changed.length}개를 이력에 남기지 못했어요(미보존). ${result.error ?? ''}`.trim() };
  }
  if (!state.preserved) {
    return { systemMessage: `${TAG} 검수 작업 기록을 이력에 남기지 못했어요(미보존). ${state.error ?? ''}`.trim() };
  }
  return {};
};

export const DEFAULT_HANDLERS: Record<string, HookHandler> = {
  'session-start': sessionStart,
  'user-prompt-submit': userPromptSubmit,
  'pre-tool-use': preToolUse,
  stop,
};

export type { HookContext };
