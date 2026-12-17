/**
 * Stop 훅의 질문 창 대기 확인. Codex 앱의 질문 창(`request_user_input_async`)은 턴이 살아 있는 동안만 보이고,
 * 답은 같은 턴에 작가 메시지로 온다. 모델이 답을 기다리지 않고 턴을 끝내려 하면 한 번 막아 기다리게 한다.
 * 호스트 대화 기록(rollout JSONL, Stop 입력의 `transcript_path`)만 읽는다. 읽지 못하면 막지 않는다(fail-open).
 */
import { open } from 'node:fs/promises';

const ASK_TOOL = 'request_user_input_async';
const REPLY_TAG = '<send_user_message_question_reply>';
/** 현재 턴 시작이 이 안에 들어오면 충분하다. 큰 기록은 끝부분만 읽는다. */
const TAIL_BYTES = 8 * 1024 * 1024;

export const QUESTION_WAIT_REASON =
  '작가에게 띄운 질문 창의 답이 아직 오지 않았어요. 턴을 끝내면 질문 창이 사라져요. ' +
  '이미 보낸 보고를 다시 쓰지 말고, sleep을 duration_ms 43200000으로 한 번 불러 답을 기다려요(답이 오면 바로 깨요). ' +
  '답이 오면 그 답으로 이어서 진행해요.';

async function readTail(file: string): Promise<string> {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    // 중간부터 읽었으면 잘린 첫 줄은 버린다.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await fh.close();
  }
}

function userText(payload: Record<string, unknown>): string {
  const content = payload.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
    .join('');
}

/** 호스트가 붙이는 감싼 메시지(환경 정보, AGENTS.md 등)가 아니라 작가가 직접 쓴 말인가. */
function isAuthorTyped(text: string): boolean {
  const t = text.trimStart();
  return t.length > 0 && !t.startsWith('<') && !t.startsWith('# AGENTS.md');
}

export interface QuestionWaitState {
  /** 현재 턴에서 답을 받지 못한 질문 창 호출 id. */
  pending: string[];
  /** 현재 턴에 novel-harness 도구 호출이 있었는가(다른 작업 세션에는 끼어들지 않기 위해). */
  harnessTurn: boolean;
}

/** rollout JSONL 본문에서 현재 턴(마지막 `task_started` 뒤)의 질문 창 대기 상태를 구한다. */
export function questionWaitState(rollout: string): QuestionWaitState {
  let pending = new Set<string>();
  let harnessTurn = false;
  for (const line of rollout.split('\n')) {
    if (!line.trim()) continue;
    let entry: { type?: unknown; payload?: Record<string, unknown> };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    const p = entry.payload;
    if (!p || typeof p !== 'object') continue;
    if (entry.type === 'event_msg' && p.type === 'task_started') {
      pending = new Set();
      harnessTurn = false;
      continue;
    }
    if (entry.type !== 'response_item') continue;
    if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const name = typeof p.name === 'string' ? p.name : '';
      if (name === ASK_TOOL || name.endsWith(`.${ASK_TOOL}`) || name.endsWith(`__${ASK_TOOL}`)) {
        if (typeof p.call_id === 'string') pending.add(p.call_id);
      } else if (line.includes('novel_harness')) {
        harnessTurn = true;
      }
      continue;
    }
    if (p.type === 'function_call_output' && typeof p.call_id === 'string' && pending.has(p.call_id)) {
      // 창이 뜨지 않았으면(거부·오류) 기다릴 답도 없다.
      if (!line.includes('accepted') || /\\?"accepted\\?"\s*:\s*false/.test(line)) pending.delete(p.call_id);
      continue;
    }
    if (p.type === 'message' && p.role === 'user') {
      const text = userText(p);
      if (text.includes(REPLY_TAG)) {
        for (const id of [...pending]) if (text.includes(id)) pending.delete(id);
      } else if (isAuthorTyped(text)) {
        // 작가가 창 대신 채팅으로 이어 말했으면 창은 더 기다리지 않는다.
        pending.clear();
      }
    }
  }
  return { pending: [...pending], harnessTurn };
}

/**
 * Stop 입력으로 막을지 정한다. 막으면 Codex Stop 훅 형식(`decision: block`)의 이유를 돌려준다.
 * 이미 한 번 막아 이어진 턴(`stop_hook_active`)이면 다시 막지 않는다(무한 반복 방지).
 */
export async function questionWaitBlock(input: Record<string, unknown>, isWorkspace: boolean): Promise<string | null> {
  if (input.stop_hook_active === true) return null;
  const transcript = input.transcript_path;
  if (typeof transcript !== 'string' || !transcript) return null;
  let rollout: string;
  try {
    rollout = await readTail(transcript);
  } catch {
    return null;
  }
  const state = questionWaitState(rollout);
  if (state.pending.length === 0) return null;
  if (!isWorkspace && !state.harnessTurn) return null;
  return QUESTION_WAIT_REASON;
}
