/**
 * 회상 표지 후보(relative-order-gate §4(d), §5 보조 예).
 * - 서술·작중 순서 역전
 * - 사망 뒤로 강제된 같은 인물의 행동(T6)
 * - 끝난 관계(validTo) 뒤로 강제된 두 인물의 상호작용
 * 표지가 없으면 timeline.flashback-marker가 질문을 내고, death-then-act·relation.ended-still-active는 그 답을 기다린다.
 */
import { josa } from '../core/josa.js';
import type { EventObs, FactObs, Locator, Observation, RelationObs } from '../core/types.js';
import { manuscriptLoc, withEvents, type OrderGate, type Verdict } from '../order/gate.js';
import type { CheckContext } from './context.js';
import type { QuestionDraft } from './types.js';
import { dedupeLocators } from './util.js';

export type FlashState = ReturnType<OrderGate['flashbackState']>;

export interface FlashCandidate {
  event: EventObs;
  reason: 'reversal' | 'death' | 'ended-relation';
  state: FlashState;
  /** 판정에 쓴 관찰(사건·사망 사실·관계). */
  related: Observation[];
  verdict?: Exclude<Verdict, { type: 'ok' }>;
  death?: { entity: string; fact: FactObs };
  relation?: RelationObs;
  early?: EventObs;
  evidence: Locator[];
}

/** 셀 key용 상태: 물어보기 전과 답 대기는 같은 입력으로 본다(질문을 올렸다고 셀이 바뀌지 않게). */
export function flashStateKey(s: FlashState): 'marked' | 'present' | 'unclear' | 'open' {
  return s === 'pending' || s === 'unmarked' ? 'open' : s;
}

/** 회상 여부가 아직 정해지지 않아(질문 전·답 대기·뜻이 불분명한 답) 판정을 기다려야 하는지. */
export function flashUndecided(s: FlashState): boolean {
  return s === 'pending' || s === 'unmarked' || s === 'unclear';
}

export function flashbackCandidates(ctx: CheckContext): FlashCandidate[] {
  return ctx.memoize('flashbackCandidates', () => {
    const gate = ctx.gate();
    const out: FlashCandidate[] = [];
    for (const r of gate.reversals()) {
      out.push({ event: r.late, reason: 'reversal', state: r.flashback, related: [r.early, r.late], early: r.early, evidence: dedupeLocators([...r.late.evidence, ...r.early.evidence]) });
    }
    for (const d of gate.deathThenAct()) {
      out.push({
        event: d.act,
        reason: 'death',
        state: d.flashback,
        related: [d.act, d.death],
        verdict: d.verdict,
        death: { entity: d.entity, fact: d.death },
        evidence: dedupeLocators([...d.act.evidence, ...d.death.evidence]),
      });
    }
    for (const r of ctx.relations) {
      // 갈림 이름(누구인지 모름)의 관계는 relation.ended-still-active가 누구인지 먼저 묻는다
      if (!r.validTo || ctx.ambiguousIds(r.a).length > 0 || ctx.ambiguousIds(r.b).length > 0) continue;
      const end = gate.eventRef(r.validTo);
      if (!end) continue;
      const a = ctx.key(r.a);
      const b = ctx.key(r.b);
      for (const e of gate.events.values()) {
        if (e.id === end) continue;
        const parts = gate.participants(e);
        if (!parts.includes(a) || !parts.includes(b)) continue;
        const v = gate.forcedAfter(e.id, end, withEvents({
          key: `ended:${r.id}:${e.id}`,
          kind: 'setting',
          obsIds: [r.id],
          statuses: [r.status],
          approx: false,
          evidence: r.evidence,
          label: `관계 “${r.type}”${josa(r.type, '은/는')} ${gate.events.get(end)!.label}에서 끝났어요`,
        }, [e]));
        if (!v) continue;
        out.push({ event: e, reason: 'ended-relation', state: gate.flashbackState(e), related: [e, r], verdict: v, relation: r, evidence: dedupeLocators([...e.evidence, ...r.evidence]) });
      }
    }
    return out;
  });
}

/** 사건 하나에 대한 flashback 질문(같은 사건의 여러 이유를 한 질문으로). */
export function flashbackQuestion(ctx: CheckContext, event: EventObs, cands: FlashCandidate[]): QuestionDraft | undefined {
  const loc = manuscriptLoc(event);
  if (!loc) return undefined;
  const reasons = cands.map((c) => {
    if (c.reason === 'death' && c.death) return `${ctx.label(c.death.entity)}${josa(ctx.label(c.death.entity), '은/는')} 앞서 “${c.death.fact.evidence[0]?.quote ?? '사망'}”${josa(c.death.fact.evidence[0]?.quote ?? '사망', '으로/로')} 죽었는데 이 장면에 나와요`;
    if (c.reason === 'ended-relation' && c.relation) return `${ctx.label(c.relation.a)}–${ctx.label(c.relation.b)}의 ‘${c.relation.type}’ 관계가 끝난 뒤인데 함께 나와요`;
    if (c.early) return `작중으로는 ${c.early.chapter ?? c.early.evidence[0]?.chapter ?? '?'}화 장면보다 앞선 일인데 회상 표지가 없어요`;
    return '서술 순서와 작중 순서가 뒤집혀 있어요';
  });
  return {
    kind: 'flashback',
    target: { locator: loc },
    question: `${loc.chapter ?? '?'}화 “${loc.quote.slice(0, 60)}” 장면은 회상이나 꿈인가요?`,
    options: ['회상', '꿈·환영', '현재(지금 일어나는 일)'],
    reason: `${[...new Set(reasons)].join('. ')}. 회상 표지가 없어 오류로 단정하지 않고 먼저 물어봐요.`,
    raisedBy: 'timeline.flashback-marker',
    evidence: dedupeLocators(cands.flatMap((c) => c.evidence)).slice(0, 8),
    answerForm: 'choice',
  };
}
