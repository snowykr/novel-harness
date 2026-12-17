/**
 * 작가 입력 턴 기록(`.nh/turns/turns.jsonl`, 추가만). UserPromptSubmit 훅이 남기고,
 * 질문 레인(nh_answer)이 `hook-turn` 증거로 대조한다(question-loop.md §6).
 */
import fs from 'node:fs/promises';
import { appendLine } from '../core/fsx.js';
import { sha256 } from '../core/hash.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';

export const TURNS_FILE = `${NH_PATHS.turns}/turns.jsonl`;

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
}

export interface TurnInput {
  prompt: string;
  turnId?: string;
  sessionId?: string;
  host?: string;
  at?: Date;
}

export async function recordTurn(ws: Workspace, input: TurnInput): Promise<TurnRecord> {
  const text = input.prompt.normalize('NFC');
  const digest = sha256(text);
  const rec: TurnRecord = {
    turnRef: input.turnId && input.turnId.trim() ? input.turnId : `t-${digest.slice(0, 8)}`,
    sessionId: input.sessionId ?? '',
    at: (input.at ?? new Date()).toISOString(),
    sha256: digest,
    text,
    host: input.host ?? 'codex',
  };
  await appendLine(ws.abs(TURNS_FILE), JSON.stringify(rec));
  return rec;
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
  const out: TurnRecord[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as Partial<TurnRecord>;
      if (typeof v.text === 'string' && typeof v.sha256 === 'string' && typeof v.at === 'string' && typeof v.turnRef === 'string') {
        out.push({ turnRef: v.turnRef, sessionId: v.sessionId ?? '', at: v.at, sha256: v.sha256, text: v.text, host: v.host ?? '' });
      }
    } catch {
      // 중단된 쓰기로 깨진 줄은 무시한다.
    }
  }
  return out;
}
