/**
 * 훅 처리기(architecture-plan §9). 모두 fail-open이고, PreToolUse만 보호 경로 쓰기를 거부한다.
 * Codex는 `mcp_tool` 훅(nh_hook 도구)으로, 다른 호스트는 `nh hook <event>` 명령으로 같은 처리기를 부른다.
 */
import path from 'node:path';
import { NhError } from '../core/errors.js';
import { exists, writeJson } from '../core/fsx.js';
import { checkpointTurn } from '../core/history/index.js';
import { workspaceStatus } from '../core/status.js';
import { NH_PATHS, discoverWorkspaceRoot, openWorkspace, readUnsaved, type Workspace } from '../core/workspace.js';
import { denyReason, detectProtectedWrite } from './guard.js';
import { questionWaitBlock } from './question-wait.js';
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
    `건너뛴 검사를 통과라고 말하지 않아요. 작가에게는 해요체로 말하고 스킬·도구 이름(novel-*, nh_*)이나 ‘스킬’·‘도구’ 같은 말을 쓰지 않아요. nh 도구를 부를 때 workspace="${root}"를 넘기세요.`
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
  // 미보존 경고는 작가가 꼭 알아야 하는 남는 문제라 요약 자르기 전에 맨 앞에 둔다.
  const unsaved = st.unsaved.length
    ? [`이력에 남기지 못한 변경(미보존) ${st.unsaved.length}건이 있어요. 작가에게 먼저 알려 주세요.`]
    : [];
  const rest = st.summary.filter((l) => !l.startsWith('미보존 기록'));
  const lines = [`${TAG} 작품 폴더: ${ws.root}`, ...unsaved, ...rest.slice(0, 6), rulesLine(ws.root)];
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

/** Stop 기록이 예외로 멈추면 `.nh/unsaved.json`에 남겨 다음 세션에서 알린다(작품 락 없이, 원자적 쓰기). 기록도 못 하면 조용히 넘긴다. */
async function recordStopFailure(ws: Workspace, message: string): Promise<void> {
  try {
    const unsaved = await readUnsaved(ws);
    // 경로를 알 수 없어 비워 둔다. 다음에 기록이 보존되면 이 표시도 지워진다.
    unsaved.push({ ts: new Date().toISOString(), title: '턴 기록 저장', paths: [], error: message });
    await writeJson(ws.abs(NH_PATHS.unsaved), unsaved);
  } catch {
    // fail-open
  }
}

/** 작가에게 보일 짧은 이유(경로·영어 오류문을 그대로 내보이지 않는다). */
function stopFailureReason(err: unknown): string {
  const code = err instanceof NhError ? err.code : undefined;
  if (code === 'git-missing') return 'Git을 찾지 못했어요. 다음 턴에 다시 해 볼게요.';
  if (code === 'locked') return '다른 작업이 작품을 쓰고 있었어요. 다음 턴에 다시 해 볼게요.';
  return '다음 턴에 다시 해 볼게요.';
}

/**
 * Stop: 턴 기록을 남기고, 질문 창 답을 기다리지 않고 끝내려 하면 한 번 막는다(`./question-wait.ts`).
 * 기록과 대기 확인은 서로 독립이다. 한쪽이 실패해도 다른 쪽은 그대로 한다.
 */
export const stop: HookHandler = async (input, ctx) => {
  const ws = await findWorkspace(ctx.cwd);
  const out = ws ? await stopCheckpoint(ws) : {};
  let reason: string | null = null;
  try {
    reason = await questionWaitBlock(input, ws !== null);
  } catch {
    reason = null;
  }
  return reason ? { ...out, decision: 'block', reason } : out;
};

async function stopCheckpoint(ws: Workspace): Promise<Record<string, unknown>> {
  // 바뀐 작가 파일과 `.nh/` 보존 상태(관찰·질문함·턴 기록 등)를 턴마다 기록한다.
  // 기록이 예외로 멈춰도(Git 없음, 락 대기 초과 등) 턴은 막지 않고 알림만 남긴다.
  let outcome: Awaited<ReturnType<typeof checkpointTurn>>;
  try {
    outcome = await checkpointTurn(ws);
  } catch (err) {
    await recordStopFailure(ws, err instanceof Error ? err.message : String(err));
    return { systemMessage: `${TAG} 이번 턴의 변경을 이력에 남기지 못했어요(미보존). ${stopFailureReason(err)}` };
  }
  const { changed, result, state } = outcome;
  if (result && !result.preserved) {
    return { systemMessage: `${TAG} 바뀐 파일 ${changed.length}개를 이력에 남기지 못했어요(미보존). ${result.error ?? ''}`.trim() };
  }
  if (!state.preserved) {
    return { systemMessage: `${TAG} 검수 작업 기록을 이력에 남기지 못했어요(미보존). ${state.error ?? ''}`.trim() };
  }
  return {};
}

export const DEFAULT_HANDLERS: Record<string, HookHandler> = {
  'session-start': sessionStart,
  'user-prompt-submit': userPromptSubmit,
  'pre-tool-use': preToolUse,
  stop,
};

export type { HookContext };
