/**
 * 훅 디스패처(`nh hook <event>`와 MCP 도구 `nh_hook`). 처리기는 `./handlers.ts`.
 * 계약: stdin으로 호스트 훅 JSON을 받고, stdout에 UTF-8 JSON 한 개만 쓴다(W-15). 실패하면 fail-open으로 `{}`.
 */
import { DEFAULT_HANDLERS } from './handlers.js';

export interface HookContext {
  event: string;
  /** 호스트가 넘긴 작업 폴더(cwd 필드) 또는 프로세스 cwd. */
  cwd: string;
}

export type HookHandler = (input: Record<string, unknown>, ctx: HookContext) => Promise<Record<string, unknown>>;

/** 이벤트 이름(kebab-case: session-start, user-prompt-submit, pre-tool-use, subagent-stop, stop) → 처리기. */
export const HOOK_HANDLERS: Record<string, HookHandler> = { ...DEFAULT_HANDLERS };

export const KNOWN_HOOK_EVENTS = ['session-start', 'user-prompt-submit', 'pre-tool-use', 'subagent-stop', 'stop'] as const;

/** `SessionStart`·`session_start`·`session-start` → `session-start`. */
export function normalizeHookEvent(event: string): string {
  return event
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

const STOP_FAILED_MESSAGE = '[novel-harness] 이번 턴의 변경을 이력에 남기지 못했을 수 있어요(미보존). 다음 턴에 다시 해 볼게요.';

/** 이미 파싱된 훅 입력으로 처리기를 실행한다. 예외는 fail-open. */
export async function dispatchHook(
  event: string,
  input: Record<string, unknown>,
): Promise<{ output: Record<string, unknown>; error?: string }> {
  const name = normalizeHookEvent(event);
  const handler = HOOK_HANDLERS[name];
  if (!handler) return { output: {} };
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  try {
    return { output: await handler(input, { event: name, cwd }) };
  } catch (err) {
    const error = `훅 처리 중 오류(fail-open): ${(err as Error).message}`;
    // Stop은 턴을 막지 않되, 기록이 남지 않았을 수 있음을 작가에게 알린다.
    if (name === 'stop') return { output: { systemMessage: STOP_FAILED_MESSAGE }, error };
    return { output: {}, error };
  }
}

export async function runHook(event: string, stdinText: string): Promise<{ output: Record<string, unknown>; error?: string }> {
  let input: Record<string, unknown> = {};
  const trimmed = stdinText.trim();
  if (trimmed) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
    } catch {
      return { output: {}, error: '훅 입력을 JSON으로 읽지 못했어요(fail-open).' };
    }
  }
  return dispatchHook(event, input);
}
