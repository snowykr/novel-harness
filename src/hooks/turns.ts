/**
 * 작가 입력 턴 기록(`.nh/turns/turns.jsonl`, 추가만). UserPromptSubmit 훅이 남기고,
 * 쓰기 도구(nh_answer·nh_confirm·nh_reflect)가 `hook-turn` 승인 증거로 대조한다(question-loop.md §6, `turnEvidence`).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appendLine } from '../core/fsx.js';
import { sha256 } from '../core/hash.js';
import type { UserEvidence } from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';

export const TURNS_FILE = NH_PATHS.turnsLog;

export interface TurnRecord {
  /** 호스트 턴 id(Codex `turn_id`) 또는 `t-<sha 앞 8자>`. */
  turnRef: string;
  sessionId: string;
  /** 기록 시각(ISO). */
  at: string;
  /** NFC 정규화한 입력 원문의 sha256. */
  sha256: string;
  /** NFC 정규화한 입력 원문. */
  text: string;
  host: string;
  /**
   * 질문 창 답(Codex 앱 `request_user_input_async`의 `<send_user_message_question_reply>` 블록)을 풀어 낸 것.
   * 빈 답(건너뜀)은 뺀다. 블록이 없거나 하나도 풀리지 않으면 없다.
   */
  answers?: QuestionReplyAnswer[];
}

export interface QuestionReplyAnswer {
  /** 창에 보인 질문(모델이 쓴 문장, 작가 발화 아님). */
  question: string;
  /** 작가가 고른 선택지 또는 직접 쓴 답(NFC·앞뒤 공백 제거). */
  answer: string;
}

const REPLY_BLOCK = /<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>/g;
/** 닫히지 않은 답 블록: 열린 태그부터 끝까지. */
const UNCLOSED_REPLY = /<send_user_message_question_reply>[\s\S]*$/;

/**
 * 질문 창 답 블록을 푼다. `rest`는 답 블록을 모두 뺀 나머지 원문이다(블록 안 질문 문장은 모델이 쓴 것이라 작가 발화 대조에서 뺀다).
 * 풀리지 않는(깨진·닫히지 않은) 블록은 질문과 답을 가를 수 없어 `rest`에서도 빼고 답도 만들지 않는다.
 * 원문은 턴 기록 `text`에 그대로 남는다. 예외는 내지 않는다(훅은 fail-open).
 */
export function parseQuestionReplies(text: string): { answers: QuestionReplyAnswer[]; rest: string } {
  const answers: QuestionReplyAnswer[] = [];
  const closed = text.replace(REPLY_BLOCK, (_block, body: string) => {
    let items: unknown;
    try {
      items = JSON.parse(body.trim());
    } catch {
      return '';
    }
    if (!Array.isArray(items)) return '';
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      const { question, answer } = it as { question?: unknown; answer?: unknown };
      if (typeof answer !== 'string') continue;
      const a = answer.normalize('NFC').trim();
      if (!a) continue;
      answers.push({ question: typeof question === 'string' ? question.normalize('NFC').trim() : '', answer: a });
    }
    return '';
  });
  return { answers, rest: closed.replace(UNCLOSED_REPLY, '') };
}

export interface TurnInput {
  prompt: string;
  turnId?: string;
  sessionId?: string;
  host?: string;
  at?: Date;
}

function makeRecord(input: TurnInput): TurnRecord {
  const text = input.prompt.normalize('NFC');
  const digest = sha256(text);
  const { answers } = parseQuestionReplies(text);
  return {
    turnRef: input.turnId && input.turnId.trim() ? input.turnId : `t-${digest.slice(0, 8)}`,
    sessionId: input.sessionId ?? '',
    at: (input.at ?? new Date()).toISOString(),
    sha256: digest,
    text,
    host: input.host ?? 'codex',
    ...(answers.length ? { answers } : {}),
  };
}

export async function recordTurn(ws: Workspace, input: TurnInput): Promise<TurnRecord> {
  const rec = makeRecord(input);
  await appendLine(ws.abs(TURNS_FILE), JSON.stringify(rec));
  return rec;
}

function parseTurns(raw: string): TurnRecord[] {
  const out: TurnRecord[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as Partial<TurnRecord>;
      if (typeof v.text === 'string' && typeof v.sha256 === 'string' && typeof v.at === 'string' && typeof v.turnRef === 'string') {
        const answers = Array.isArray(v.answers)
          ? v.answers.filter((a): a is QuestionReplyAnswer => !!a && typeof a.answer === 'string' && typeof a.question === 'string')
          : [];
        out.push({
          turnRef: v.turnRef, sessionId: v.sessionId ?? '', at: v.at, sha256: v.sha256, text: v.text, host: v.host ?? '',
          ...(answers.length ? { answers } : {}),
        });
      }
    } catch {
      // 중단된 쓰기로 깨진 줄은 무시한다.
    }
  }
  return out;
}

/** 기록된 턴 전부(오래된 순). 파일이 없으면 빈 배열, 깨진 줄은 건너뛴다. */
export async function readTurns(ws: Workspace): Promise<TurnRecord[]> {
  let raw: string;
  try {
    raw = await fs.readFile(ws.abs(TURNS_FILE), 'utf8');
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return [];
    throw err;
  }
  return parseTurns(raw);
}

/** 작가 발화로 대조할 글: 질문 창 답 블록(깨진 것 포함)을 모두 뺀 원문 + 풀린 답들. */
function authorWords(t: TurnRecord): string[] {
  return [parseQuestionReplies(t.text).rest, ...(t.answers ?? []).map((a) => a.answer)];
}

/**
 * 작가 발화 증거: 인용마다 그 글자가 그대로 들어 있는 가장 최근 턴(since 이후)을 찾는다.
 * 질문 창 답이 든 턴은 블록 밖 원문과 풀린 `answer`(고른 선택지·직접 쓴 답)에 대조한다. 블록 안 질문 문장은 작가 발화가 아니다.
 * 못 찾은 인용은 빠진다. 턴 기록이 없으면 빈 배열.
 */
export async function turnEvidence(ws: Workspace, quotes: string[], since?: string): Promise<UserEvidence[]> {
  const turns = (await readTurns(ws)).map((t) => ({ t, words: authorWords(t) }));
  const out: UserEvidence[] = [];
  for (const quote of quotes) {
    const q = quote.normalize('NFC').trim();
    if (!q) continue;
    const hit = [...turns].reverse().find(({ t, words }) => (!since || t.at >= since) && words.some((w) => w.includes(q)))?.t;
    if (hit) out.push({ channel: 'hook-turn', turnRef: hit.turnRef, at: hit.at, quote: q, sha256: hit.sha256 });
  }
  return out;
}

// ───────────── 등록 전 턴(보류 기록) ─────────────
// 작품 폴더(.nh)가 아직 없을 때의 입력(등록 동의 등)은 OS 임시 폴더에 폴더 실제 경로 해시별로 잠시 모아 두고
// (작가 폴더에는 아무것도 쓰지 않음), nh_init이 등록하면서 `.nh/turns/turns.jsonl`로 옮긴다.
// 내 계정만 읽을 수 있게(0700/0600) 두고, 최근 PENDING_MAX개·PENDING_TTL_MS 안의 것만 남긴다.

export const PENDING_MAX = 20;
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

async function realDir(dir: string): Promise<string> {
  try {
    return (await fs.realpath(dir)).normalize('NFC');
  } catch {
    return path.resolve(dir).normalize('NFC');
  }
}

/** 폴더의 보류 턴 파일(OS 임시 폴더, 실제 경로 sha256 앞 16자). */
export async function pendingTurnsFile(dir: string): Promise<string> {
  return path.join(os.tmpdir(), 'novel-harness-pending-turns', `${sha256(await realDir(dir)).slice(0, 16)}.jsonl`);
}

async function readPending(file: string, now: number): Promise<TurnRecord[]> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return [];
    throw err;
  }
  return parseTurns(raw).filter((t) => now - Date.parse(t.at) <= PENDING_TTL_MS);
}

/** 작품 등록 전 폴더에서 들어온 입력을 보류 기록에 더한다. */
export async function bufferPendingTurn(dir: string, input: TurnInput): Promise<TurnRecord> {
  const rec = makeRecord(input);
  const file = await pendingTurnsFile(dir);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const kept = [...(await readPending(file, Date.parse(rec.at))), rec].slice(-PENDING_MAX);
  await fs.writeFile(file, kept.map((t) => `${JSON.stringify(t)}\n`).join(''), { mode: 0o600 });
  await fs.chmod(file, 0o600);
  return rec;
}

/** 보류 기록을 작품의 `.nh/turns/turns.jsonl`로 옮기고 임시 파일을 지운다. 옮긴 턴 수를 돌려준다. */
export async function flushPendingTurns(ws: Workspace, now = new Date()): Promise<number> {
  const file = await pendingTurnsFile(ws.root);
  const pending = await readPending(file, now.getTime());
  for (const t of pending) await appendLine(ws.abs(TURNS_FILE), JSON.stringify(t));
  await fs.rm(file, { force: true });
  return pending.length;
}
