import { describe, expect, it } from 'vitest';
import { sha256 } from '../src/core/hash.js';
import type { EventObs, FactObs, KnowledgeObs, Locator, ObservationStatus, OrderConstraintObs } from '../src/core/types.js';
import { findOrderCycles } from '../src/order/cycle.js';
import { expressionRange, hasFlashbackMarker, OrderGate, type AnswerInfo, type SettingValue } from '../src/order/gate.js';
import { gapToRange, MINUTES, normalizeExpression } from '../src/order/gap.js';
import { Network } from '../src/order/stn.js';

// ───────────── 작은 작품을 손으로 만든다 ─────────────

let charPos = 0;
function loc(chapter: number, paragraph: number, quote: string, doc = `원고/${chapter}화.md`): Locator {
  const start = charPos;
  charPos += quote.length + 2;
  return { doc, version: 'v1', chapter, paragraph, scene: 1, charStart: start, charEnd: start + quote.length, quote, normSha: sha256(quote) };
}

const base = (status: ObservationStatus = 'confirmed') => ({ status, extractedBy: 'test', extractedAt: '2026-01-01T00:00:00Z' });

function ev(id: string, chapter: number, paragraph: number, quote: string, participants: string[], place?: string, status?: ObservationStatus): EventObs {
  return { ...base(status), id, axis: 'event', label: id, participants, ...(place ? { place } : {}), chapter, evidence: [loc(chapter, paragraph, quote)] };
}

function oc(id: string, a: string, b: string, relation: OrderConstraintObs['relation'], source: Locator, extra: Partial<OrderConstraintObs> = {}, status?: ObservationStatus): OrderConstraintObs {
  return { ...base(status), id, axis: 'orderConstraint', a, b, relation, source, evidence: [source], ...extra };
}

function fact(id: string, subject: string, predicate: string, value: string, extra: Partial<FactObs> = {}, status?: ObservationStatus): FactObs {
  return { ...base(status), id, axis: 'fact', subject, predicate, value, kind: '사실', evidence: [loc(0 + 1, 99, `${subject} ${predicate} ${value}`, '설정집/설정.md')], ...extra };
}

interface World {
  events: EventObs[];
  constraints?: OrderConstraintObs[];
  facts?: FactObs[];
  knowledge?: KnowledgeObs[];
  widening?: SettingValue;
  texts?: Record<string, string>;
  answers?: Record<string, AnswerInfo>;
}

const PEOPLE = ['세아', '도윤', '하준', '리안'];
const PLACES = ['항구', '요새', '성'];

function gate(w: World): OrderGate {
  return new OrderGate({
    events: w.events,
    constraints: w.constraints ?? [],
    facts: w.facts ?? [],
    knowledge: w.knowledge ?? [],
    resolve: (n) => (PEOPLE.includes(n) || PLACES.includes(n) ? n : undefined),
    entityType: (id) => (PEOPLE.includes(id) ? 'character' : PLACES.includes(id) ? 'place' : undefined),
    eventText: (e) => w.texts?.[e.id] ?? e.evidence.map((l) => l.quote).join('\n'),
    approxWidening: w.widening ?? { status: 'missing' },
    answer: (_kind, l) => w.answers?.[l.quote],
  });
}

// ───────────── 시간 표현 ─────────────

describe('시간 표현 정규화', () => {
  it('“다음 날 새벽”은 대략 3~12시간, “말로 닷새”는 최소 4.5일', () => {
    const n = normalizeExpression('다음 날 새벽');
    expect(n).toEqual({ kind: 'gap', gap: { min: 3, max: 12, unit: '시간', approx: true } });
    const r = expressionRange('말로 닷새')!;
    expect(r.lo).toBe(4.5 * MINUTES.일);
    expect(r.approx).toBe(false);
  });

  it('모델이 낸 정확 수사는 ±0.5 단위로 넓히고 달·년은 ±10%', () => {
    expect(gapToRange({ min: 3, max: 3, unit: '일', approx: false }, { fromModel: true })).toEqual({ lo: 2.5 * MINUTES.일, hi: 3.5 * MINUTES.일, approx: false });
    const y = gapToRange({ min: 2, max: 2, unit: '년', approx: false });
    expect(y.lo).toBeCloseTo(2 * MINUTES.년 * 0.9);
    expect(y.hi).toBeCloseTo(2 * MINUTES.년 * 1.1);
  });
});

// ───────────── STN ─────────────

describe('STN(Bellman–Ford)', () => {
  it('간격끼리 모순이면 최소 충돌 집합과 인용 담은 한국어 흐름을 낸다(모두 확정 → 오류)', () => {
    const s1 = loc(2, 1, '그로부터 사흘 뒤');
    const s2 = loc(3, 1, '이틀 뒤');
    const s3 = loc(3, 2, '다음 날');
    const g = gate({
      events: [ev('A', 1, 1, 'A 사건', []), ev('B', 2, 1, 'B 사건', []), ev('C', 3, 1, 'C 사건', []), ev('Z', 4, 1, '무관한 사건', [])],
      constraints: [
        oc('c1', 'A', 'B', 'before', s1, { expression: '사흘 뒤' }),
        oc('c2', 'B', 'C', 'before', s2, { expression: '이틀 뒤' }),
        oc('c3', 'A', 'C', 'before', s3, { expression: '다음 날' }),
      ],
    });
    expect(g.baseConflicts).toHaveLength(1);
    const v = g.baseConflicts[0]!.verdict;
    expect(v.type).toBe('finding');
    if (v.type !== 'finding') return;
    expect(v.severity).toBe('오류');
    expect(v.conflict.constraints.map((m) => m.key).sort()).toEqual(['c1', 'c2', 'c3']);
    for (const q of ['그로부터 사흘 뒤', '이틀 뒤', '다음 날']) expect(v.conflict.chain).toContain(q);
    expect(v.conflict.chain).toContain('모자라요');
    // 하나를 덜어 내면 일관된 망이 남고, 무관한 Z는 어떤 순서도 강제되지 않는다
    expect(g.consistent).not.toBeNull();
    expect(g.query!.comparable('A', 'Z')).toBe(false);
  });

  it('후보 관찰이 끼면 의심, recheck가 끼면 판정하지 않는다', () => {
    const mk = (status: ObservationStatus) =>
      gate({
        events: [ev('A', 1, 1, 'A', []), ev('B', 2, 1, 'B', []), ev('C', 3, 1, 'C', [])],
        constraints: [
          oc('c1', 'A', 'B', 'before', loc(2, 1, '사흘 뒤'), { expression: '사흘 뒤' }),
          oc('c2', 'B', 'C', 'before', loc(3, 1, '이틀 뒤'), { expression: '이틀 뒤' }, status),
          oc('c3', 'A', 'C', 'before', loc(3, 2, '다음 날'), { expression: '다음 날' }),
        ],
      });
    const cand = mk('candidate').baseConflicts[0]!.verdict;
    expect(cand.type === 'finding' && cand.severity).toBe('의심');
    expect(mk('recheck').baseConflicts[0]!.verdict.type).toBe('recheck');
  });

  it('Network: 음의 순환이 없으면 ok, 있으면 순환 간선을 돌려준다', () => {
    const n = new Network(['A', 'B'], [{ key: 'k1', a: 'A', b: 'B', relation: 'before', lo: 60, hi: 120, approx: false }]);
    expect(n.bellmanFord().ok).toBe(true);
    const bad = n.with([{ key: 'k2', a: 'B', b: 'A', relation: 'before', lo: 0, hi: Infinity, approx: false, strict: true }]);
    const bf = bad.bellmanFord();
    expect(bf.ok).toBe(false);
    if (!bf.ok) expect(new Set(bad.cycleConstraints(bf.cycle).map((c) => c.key))).toEqual(new Set(['k1', 'k2']));
  });
});

// ───────────── approx ─────────────

describe('대략 표현(approx) 여유', () => {
  function travelWorld(widening: SettingValue, route = '말로 이틀') {
    return gate({
      events: [ev('P', 3, 1, '축제의 밤', ['세아'], '항구'), ev('Q', 4, 1, '다음 날 새벽 요새', ['세아'], '요새')],
      constraints: [oc('cq', 'P', 'Q', 'before', loc(4, 1, '다음 날 새벽, 요새에서'), { expression: '다음 날 새벽' })],
      facts: [fact('route', '항구', '이동:요새', route)],
      widening,
    });
  }

  it('여유 배수가 정해지지 않았으면 오류가 아니라 gap 질문', () => {
    const r = travelWorld({ status: 'missing' }).travel(['세아']).results;
    expect(r).toHaveLength(1);
    expect(r[0]!.verdict.type).toBe('question-gap');
    if (r[0]!.verdict.type === 'question-gap') expect(r[0]!.verdict.reason).toBe('widening-unconfirmed');
  });

  it('넓혀 보면 맞으면(여유 4배, 12시간 → 48시간 ≥ 이동 36시간) 질문으로 남긴다', () => {
    const r = travelWorld({ value: 4, status: 'confirmed' }).travel(['세아']).results;
    expect(r[0]!.verdict.type).toBe('question-gap');
    if (r[0]!.verdict.type === 'question-gap') expect(r[0]!.verdict.reason).toBe('widened-consistent');
  });

  it('넓혀도 모자라면(말로 닷새) 확정 여유에서는 오류', () => {
    const r = travelWorld({ value: 2, status: 'confirmed' }, '말로 닷새').travel(['세아']).results;
    expect(r[0]!.verdict.type).toBe('finding');
    if (r[0]!.verdict.type === 'finding') expect(r[0]!.verdict.severity).toBe('오류');
  });

  it('여유가 추천 초안뿐이면 넓혀도 모자라도 질문', () => {
    const r = travelWorld({ value: 2, status: 'draft' }, '말로 닷새').travel(['세아']).results;
    expect(r[0]!.verdict.type).toBe('question-gap');
  });
});

// ───────────── 순환 ─────────────

describe('순서 순환', () => {
  it('엄격 순서가 돌면 순환(SCC) 하나, 같은 때 묶음도 합쳐서 본다', () => {
    expect(findOrderCycles([{ key: 'x', from: 'A', to: 'B' }, { key: 'y', from: 'B', to: 'C' }, { key: 'z', from: 'C', to: 'A' }], [])).toHaveLength(1);
    const merged = findOrderCycles([{ key: 'y', from: 'B', to: 'C' }, { key: 'z', from: 'C', to: 'A' }], [{ key: 's', a: 'A', b: 'B' }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.sameTimeKeys).toContain('s');
    expect(findOrderCycles([{ key: 'x', from: 'A', to: 'B' }, { key: 'y', from: 'B', to: 'C' }], [])).toHaveLength(0);
  });

  it('게이트: 세 사건 순환 → 오류, 흐름 설명에 인용', () => {
    const g = gate({
      events: [ev('A', 1, 1, 'A', []), ev('B', 2, 1, 'B', []), ev('C', 3, 1, 'C', [])],
      constraints: [
        oc('c1', 'A', 'B', 'before', loc(2, 1, 'A 다음에 B')),
        oc('c2', 'B', 'C', 'before', loc(3, 1, 'B 다음에 C')),
        oc('c3', 'C', 'A', 'before', loc(3, 2, 'C 다음에 A')),
      ],
    });
    expect(g.cycles).toHaveLength(1);
    const v = g.cycles[0]!.verdict;
    expect(v.type === 'finding' && v.severity).toBe('오류');
    expect(g.cycles[0]!.chain).toContain('C 다음에 A');
  });
});

// ───────────── 생사·회상 ─────────────

describe('죽은 뒤 행동과 회상 표지', () => {
  function deathWorld(text?: string, answer?: AnswerInfo) {
    const act = ev('E5', 5, 3, '하준이 리안의 어깨를 두드렸다.', ['하준', '리안']);
    return {
      act,
      g: gate({
        events: [ev('D', 3, 9, '하준의 숨이 멎었다.', ['하준']), ev('M', 4, 1, '다음 날', []), act],
        constraints: [oc('o1', 'D', 'M', 'before', loc(4, 1, '다음 날 새벽')), oc('o2', 'M', 'E5', 'before', loc(5, 1, '어제'))],
        facts: [fact('dead', '하준', '상태', '사망', { validFrom: 'D' })],
        ...(text ? { texts: { E5: text } } : {}),
        ...(answer ? { answers: { [act.evidence[0]!.quote]: answer } } : {}),
      }),
    };
  }

  it('사망 뒤로 강제된 행동은 표지가 없으면 먼저 회상 질문 대상(unmarked)', () => {
    const r = deathWorld().g.deathThenAct();
    expect(r).toHaveLength(1);
    expect(r[0]!.flashback).toBe('unmarked');
    expect(r[0]!.verdict.type).toBe('finding');
  });

  it('회상 표지(“그때”, “기억 속”)가 있으면 판정하지 않는다', () => {
    expect(deathWorld('그때 하준이 리안의 어깨를 두드렸다.').g.deathThenAct()[0]!.flashback).toBe('marked');
    expect(hasFlashbackMarker('이십 년 전 그날')).toBe(true);
    expect(hasFlashbackMarker('하준이 리안의 어깨를 두드렸다.')).toBe(false);
  });

  it('작가가 ‘현재’라고 답하면(선택 3) present, 답 대기면 pending', () => {
    expect(deathWorld(undefined, { status: 'answered', choice: 3 }).g.deathThenAct()[0]!.flashback).toBe('present');
    expect(deathWorld(undefined, { status: 'open' }).g.deathThenAct()[0]!.flashback).toBe('pending');
  });

  it('작가가 ‘회상’이라고 답하면(선택 1) 서술 흐름 제약을 빼고 사망 앞에 놓아 판정하지 않는다', () => {
    const { g, act } = deathWorld(undefined, { status: 'answered', choice: 1 });
    expect(g.flashbackState(act)).toBe('marked');
    expect([...g.flashbacks.events]).toEqual(['E5']);
    expect([...g.flashbacks.dropped]).toEqual(['o2']);
    expect(g.flashbacks.anchors.map((a) => [a.a, a.b])).toEqual([['E5', 'D']]);
    expect(g.deathThenAct()).toEqual([]);
    expect(g.query!.forcedBefore('E5', 'D')).toBe(true);
    // 원문 표지만 있고 작가가 정하지 않았으면 배치는 그대로
    expect(deathWorld('그때 하준이 리안의 어깨를 두드렸다.').g.flashbacks.dropped.size).toBe(0);
  });

  it('서술은 먼저인데 작중으로 뒤인 사건(순서 역전)을 찾는다', () => {
    const g = gate({
      events: [ev('X', 1, 1, '현재 장면', []), ev('Y', 3, 1, '어린 시절 장면', [])],
      constraints: [oc('o', 'Y', 'X', 'before', loc(3, 1, '어린 시절'))],
    });
    const r = g.reversals();
    expect(r).toHaveLength(1);
    expect(r[0]!.late.id).toBe('Y');
    expect(r[0]!.flashback).toBe('unmarked');
  });
});

// ───────────── 지식 ─────────────

describe('알기 전에 쓰기(같은 화)', () => {
  function kWorld(withOrder: boolean) {
    const learnIn = loc(2, 23, "리안은 그제야 처음으로 암호 '물안개'를 들었다.");
    return gate({
      events: [ev('U', 2, 7, '암호를 속삭였다.', ['리안']), ev('L', 2, 23, learnIn.quote, ['리안', '하준'])],
      constraints: withOrder ? [oc('o', 'U', 'L', 'before', loc(2, 19, '서고에서 돌아온 리안에게'))] : [],
      facts: [fact('use', 'U', '사용 지식', '암호 물안개')],
      knowledge: [{ ...base(), id: 'K', axis: 'knowledge', who: '리안', fact: '암호 물안개', learnedAt: 'L', learnedIn: learnIn, evidence: [learnIn] }],
    });
  }

  it('습득보다 앞서 쓰도록 강제되면 오류', () => {
    const r = kWorld(true).knowledgeUse();
    expect(r).toHaveLength(1);
    const v = r[0]!.verdict!;
    expect(v.type === 'finding' && v.severity).toBe('오류');
    if (v.type === 'finding') expect(v.conflict.chain).toContain('앞뒤가 뒤집혀요');
  });

  it('순서를 모르면 보고하지 않는다', () => {
    expect(kWorld(false).knowledgeUse()[0]!.verdict!.type).toBe('ok');
  });
});

// ───────────── 모르는 순서·기준 미상 ─────────────

describe('모르는 순서는 비보고', () => {
  it('순서 제약이 없는 다른 장소의 두 사건은 이동·동시 위치 검사에 걸리지 않는다', () => {
    const g = gate({
      events: [ev('P', 3, 1, '항구', ['세아'], '항구'), ev('Q', 5, 1, '요새', ['세아'], '요새')],
      facts: [fact('route', '항구', '이동:요새', '말로 닷새')],
      widening: { value: 2, status: 'confirmed' },
    });
    expect(g.travel(['세아']).results).toEqual([]);
    expect(g.coPresence('세아').results).toEqual([]);
  });

  it('없는 사건을 가리키는 제약·기준 미상 사실은 기준 미상 문제로 모은다', () => {
    const g = gate({
      events: [ev('A', 1, 1, 'A', [])],
      constraints: [oc('o', 'A', 'NOPE', 'before', loc(1, 2, '그 일이 있고 사흘 뒤'), { expression: '사흘 뒤' })],
      facts: [fact('anc', 'A', '기준 미상', '그 뒤로')],
    });
    expect(g.anchorIssues).toHaveLength(2);
    expect(g.anchorIssues[0]!.missing).toEqual(['NOPE']);
  });
});
