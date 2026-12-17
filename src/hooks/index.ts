/**
 * 훅 디스패처(`nh hook <event>`). 플러그인 레인이 이벤트별 처리기를 HOOK_HANDLERS에 채운다.
 * 계약: stdin으로 호스트 훅 JSON을 받고, stdout에 UTF-8 JSON 한 개만 쓴다(W-15). 실패하면 fail-open으로 `{}`.
 */
export interface HookContext {
  event: string;
  /** 호스트가 넘긴 작업 폴더(cwd 필드) 또는 프로세스 cwd. */
  cwd: string;
}

export type HookHandler = (input: Record<string, unknown>, ctx: HookContext) => Promise<Record<string, unknown>>;

/** 이벤트 이름(kebab-case: session-start, user-prompt-submit, pre-tool-use, subagent-stop, stop) → 처리기. */
export const HOOK_HANDLERS: Record<string, HookHandler> = {};

export const KNOWN_HOOK_EVENTS = ['session-start', 'user-prompt-submit', 'pre-tool-use', 'subagent-stop', 'stop'] as const;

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
  const handler = HOOK_HANDLERS[event];
  if (!handler) return { output: {} };
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  try {
    return { output: await handler(input, { event, cwd }) };
  } catch (err) {
    return { output: {}, error: `훅 처리 중 오류(fail-open): ${(err as Error).message}` };
  }
}
