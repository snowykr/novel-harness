/**
 * 회상 장면 배치(relative-order-gate §4(d)): 작가가 ‘회상’으로 정한 장면(사실 `회상` 또는 회상 질문 답)은
 * 서술 순서가 아니라 작중 순서로 놓는다.
 * - 회상 장면을 앞서 서술된 사건 뒤로 잇는 제약(서술 흐름으로 이어 붙인 제약)은 뺀다.
 *   회상 장면 문단 안에서 나온 제약(“그 전날” 등 장면 스스로 밝힌 순서)은 남긴다.
 * - 회상에 나오는 인물이 죽는 사건이 있으면 회상은 그 사망보다 앞이다(작중 순서 기준).
 * 검사(OrderGate)와 렌더러(뷰 모델)가 같은 계획을 쓴다.
 */
import type { EventObs, FactObs, Locator, ObservationStatus, OrderConstraintObs } from '../core/types.js';

export interface FlashbackAnswer {
  status: string;
  choice?: number;
}

export interface FlashbackPlanInput {
  events: EventObs[];
  constraints: OrderConstraintObs[];
  facts: FactObs[];
  /** 이름·별칭·id → 엔티티 id. */
  resolve(name: string): string | undefined;
  /** 사건 근거 위치에 대한 회상 질문의 상태와 답. */
  answer(target: Locator): FlashbackAnswer | undefined;
}

export interface FlashbackAnchor {
  key: string;
  /** 회상 사건(먼저). */
  a: string;
  /** 사망 사건(나중). */
  b: string;
  fact: FactObs;
  source: Locator;
  status: ObservationStatus;
  label: string;
}

export interface FlashbackPlan {
  /** 회상으로 정해진 사건 id. */
  events: Set<string>;
  /** 서술 흐름으로 이어 붙여 뺀 순서 제약 id. */
  dropped: Set<string>;
  /** 작중 순서를 정하는 추가 제약(회상 → 등장인물 사망). */
  anchors: FlashbackAnchor[];
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

function manuscriptLoc(e: EventObs): Locator | undefined {
  return e.evidence.find((l) => l.chapter !== undefined);
}

function narrativePos(e: EventObs): [number, number, number] | undefined {
  const l = manuscriptLoc(e);
  if (l) return [l.chapter!, e.scene ?? l.scene ?? 1, l.paragraph ?? 0];
  if (e.chapter !== undefined) return [e.chapter, e.scene ?? 1, 0];
  return undefined;
}

function narratedBefore(x: EventObs, y: EventObs): boolean {
  const px = narrativePos(x);
  const py = narrativePos(y);
  if (!px || !py) return false;
  return px[0] - py[0] < 0 || (px[0] === py[0] && (px[1] - py[1] < 0 || (px[1] === py[1] && px[2] < py[2])));
}

/** 회상 질문 선택지: 1 회상, 2 꿈·환영, 3 현재. */
const FLASHBACK_CHOICES = new Set([1, 2]);
const PRESENT_CHOICE = 3;
/** ‘회상’ 사실 값이 회상이 아니라고 말하는지(“아님”, “현재” 등). */
const NOT_FLASHBACK_RE = /아니|아님|현재|없음/;

/**
 * 회상 질문 답의 뜻. 선택지 번호로 고른 답만 인정한다(글로만 적힌 답은 되물을 대상이라 'unclear').
 * 아직 답하지 않은 질문(열림·보류·기각)은 'pending', 질문이 없으면 undefined.
 */
export function flashbackAnswerState(a: FlashbackAnswer | undefined): 'flashback' | 'present' | 'pending' | 'unclear' | undefined {
  if (!a) return undefined;
  if (a.status !== 'answered') return 'pending';
  if (a.choice !== undefined && FLASHBACK_CHOICES.has(a.choice)) return 'flashback';
  if (a.choice === PRESENT_CHOICE) return 'present';
  return 'unclear';
}

/** 확정된 ‘회상’ 사실의 뜻. 후보 사실은 작가가 정한 것이 아니라 보지 않는다. */
export function flashbackFactState(e: EventObs, facts: FactObs[], eventRef: (ref: string) => string | undefined): 'flashback' | 'present' | undefined {
  let out: 'flashback' | 'present' | undefined;
  for (const f of facts) {
    if (f.status !== 'confirmed' || f.predicate.trim() !== '회상' || eventRef(f.subject) !== e.id) continue;
    if (NOT_FLASHBACK_RE.test(f.value)) out ??= 'present';
    else return 'flashback';
  }
  return out;
}

/** 작가가 회상(또는 꿈)으로 정한 사건인지(확정 사실 또는 선택지 1·2 답). 원문 표지만으로는 배치를 바꾸지 않는다. */
export function explicitFlashback(e: EventObs, input: Pick<FlashbackPlanInput, 'facts' | 'answer'>, eventRef: (ref: string) => string | undefined): boolean {
  const fact = flashbackFactState(e, input.facts, eventRef);
  if (fact) return fact === 'flashback';
  const loc = manuscriptLoc(e);
  if (!loc) return false;
  return flashbackAnswerState(input.answer(loc)) === 'flashback';
}

export function planFlashbacks(input: FlashbackPlanInput): FlashbackPlan {
  const events = new Map(input.events.filter((e) => e.status !== 'rejected').map((e) => [e.id, e] as const));
  const byLabel = new Map<string, string>();
  for (const e of events.values()) byLabel.set(norm(e.label), e.id);
  const eventRef = (ref: string) => (events.has(ref) ? ref : byLabel.get(norm(ref)));
  const plan: FlashbackPlan = { events: new Set(), dropped: new Set(), anchors: [] };
  for (const e of events.values()) if (explicitFlashback(e, input, eventRef)) plan.events.add(e.id);
  if (plan.events.size === 0) return plan;

  for (const c of input.constraints) {
    if (c.status === 'rejected') continue;
    // 회상 사건 F를 다른 사건 X 뒤로 놓는 제약
    const pair = c.relation === 'before' ? [c.a, c.b] : c.relation === 'after' ? [c.b, c.a] : null;
    if (!pair) continue;
    const [xId, fId] = pair as [string, string];
    const f = events.get(fId);
    const x = events.get(xId);
    if (!f || !x || !plan.events.has(fId) || plan.events.has(xId)) continue;
    if (!narratedBefore(x, f)) continue;
    const own = f.evidence.some((l) => l.doc === c.source.doc && l.paragraph !== undefined && l.paragraph === c.source.paragraph);
    if (own) continue;
    plan.dropped.add(c.id);
  }

  for (const fact of input.facts) {
    if (fact.status === 'rejected' || fact.predicate.trim() !== '상태' || !/사망|죽음|전사|숨졌|죽었/.test(fact.value) || !fact.validFrom) continue;
    const death = eventRef(fact.validFrom);
    const source = fact.evidence[0];
    if (!death || !source) continue;
    const who = input.resolve(fact.subject) ?? norm(fact.subject);
    for (const fId of plan.events) {
      if (fId === death) continue;
      const f = events.get(fId)!;
      if (!f.participants.some((p) => (input.resolve(p) ?? norm(p)) === who)) continue;
      plan.anchors.push({
        key: `flashback:${fId}:${fact.id}`,
        a: fId,
        b: death,
        fact,
        source,
        status: fact.status,
        label: `회상: ${events.get(death)!.label} 전`,
      });
    }
  }
  return plan;
}
