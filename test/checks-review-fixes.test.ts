/**
 * 출시 전 검토에서 나온 순서·검사 결함의 회귀 테스트.
 * 같은 때 두 곳(엄격 분리), 후보 등장·순서 증명 상태 합치기, 회상 답의 뜻, recheck가 통과로 바뀌지 않기,
 * 유효구간 겹침(같은 구간·모르는 순서), 여럿을 가리키는 이름(갈림)의 관계·호칭 비교.
 */
import { describe, expect, it } from 'vitest';
import { sha256 } from '../src/core/hash.js';
import { splitParagraphs } from '../src/core/locator.js';
import type {
  CurrentIndex,
  EntityObs,
  EventObs,
  FactObs,
  HonorificObs,
  KnowledgeObs,
  Locator,
  Observation,
  ObservationStatus,
  OrderConstraintObs,
  Question,
  QuestionsFile,
  RelationObs,
  SourceDocMeta,
  SourceRegistry,
  WorkSettings,
} from '../src/core/types.js';
import type { Workspace } from '../src/core/workspace.js';
import { CheckContext, type DocInfo } from '../src/checks/context.js';
import { ITEM_CHECKS } from '../src/checks/item.js';
import { KNOWLEDGE_CHECKS } from '../src/checks/knowledge.js';
import { RELATION_CHECKS } from '../src/checks/relation.js';
import { RULE_CHECKS } from '../src/checks/rule.js';
import { TERM_CHECKS } from '../src/checks/term.js';
import { TIMELINE_CHECKS } from '../src/checks/timeline.js';
import type { CellOutcome, CheckSpec } from '../src/checks/types.js';
import { planFlashbacks } from '../src/order/flashback.js';
import { OrderGate, type AnswerInfo } from '../src/order/gate.js';

// ───────────── 손으로 만드는 작은 작품 ─────────────

let charPos = 0;
function loc(chapter: number, paragraph: number, quote: string, doc = `원고/${chapter}화.md`): Locator {
  const start = charPos;
  charPos += quote.length + 2;
  return { doc, version: 'v1', ...(doc.startsWith('원고/') ? { chapter, scene: 1 } : {}), paragraph, charStart: start, charEnd: start + quote.length, quote, normSha: sha256(quote) };
}
const setLoc = (quote: string) => loc(1, 1, quote, '설정집/설정.md');

const base = (id: string, status: ObservationStatus = 'confirmed') => ({ id, status, extractedBy: 'test', extractedAt: '2026-01-01T00:00:00Z' });

function ent(id: string, name: string, entityType: EntityObs['entityType'], aliases: string[] = []): EntityObs {
  return { ...base(id), axis: 'entity', entityType, name, aliases, evidence: [setLoc(`${name} 설정`)] };
}
function ev(id: string, chapter: number, paragraph: number, participants: string[], place?: string, status?: ObservationStatus): EventObs {
  return { ...base(id, status), axis: 'event', label: id, participants, ...(place ? { place } : {}), chapter, evidence: [loc(chapter, paragraph, `${id} 장면`)] };
}
function oc(id: string, a: string, b: string, relation: OrderConstraintObs['relation'], extra: Partial<OrderConstraintObs> = {}, status?: ObservationStatus): OrderConstraintObs {
  const source = loc(2, 9, `${id} 순서`);
  return { ...base(id, status), axis: 'orderConstraint', a, b, relation, source, evidence: [source], ...extra };
}
function fact(id: string, subject: string, predicate: string, value: string, extra: Partial<FactObs> = {}, status?: ObservationStatus): FactObs {
  return { ...base(id, status), axis: 'fact', subject, predicate, value, kind: '사실', evidence: [setLoc(`${subject} ${predicate} ${value}`)], ...extra };
}
function rel(id: string, a: string, b: string, type: string, extra: Partial<RelationObs> = {}, status?: ObservationStatus): RelationObs {
  return { ...base(id, status), axis: 'relation', a, b, type, directed: false, symmetricRule: 'symmetric', evidence: [setLoc(`${a} ${b} ${type}`)], ...extra };
}

function docInfo(id: string, kind: SourceDocMeta['kind'], text: string, chapterNo?: number): DocInfo {
  const meta = { id, path: id, kind, axisHints: [], rawSha: 'x', normSha: 'x', length: text.length, paragraphs: 1, ...(chapterNo ? { chapterNo } : {}) } as SourceDocMeta;
  return { meta, text, version: 'v1', paragraphs: splitParagraphs(text) };
}

function makeCtx(obs: Observation[], questions: Question[] = []): CheckContext {
  const docs = new Map<string, DocInfo>();
  for (const ch of [1, 2, 3]) docs.set(`원고/${ch}화.md`, docInfo(`원고/${ch}화.md`, '원고', `${ch}화 본문이에요.`, ch));
  docs.set('설정집/설정.md', docInfo('설정집/설정.md', '설정집', '설정이에요.'));
  const registry: SourceRegistry = { version: 1, scannedAt: '', docs: [...docs.values()].map((d) => d.meta) };
  return new CheckContext(
    {} as Workspace,
    { meta: {} } as unknown as CurrentIndex,
    registry,
    docs,
    [],
    obs,
    {} as WorkSettings,
    { version: 1, questions, bundles: [] } as unknown as QuestionsFile,
    [],
  );
}

function answered(kind: Question['kind'], target: Locator, answer: { text: string; choice?: number }): Question {
  return { id: `q-${target.normSha.slice(0, 6)}`, kind, target: { locator: target }, question: '?', options: [], reason: '', raisedBy: 'test', status: 'answered', answer, reflectedTo: [], evidence: [] } as unknown as Question;
}

async function run(specs: CheckSpec[], id: string, ctx: CheckContext): Promise<CellOutcome[]> {
  return await specs.find((s) => s.id === id)!.evaluate(ctx);
}

const PEOPLE = ['세아', '도윤'];
function gate(w: { events: EventObs[]; constraints?: OrderConstraintObs[]; facts?: FactObs[]; knowledge?: KnowledgeObs[]; answers?: Record<string, AnswerInfo> }): OrderGate {
  return new OrderGate({
    events: w.events,
    constraints: w.constraints ?? [],
    facts: w.facts ?? [],
    knowledge: w.knowledge ?? [],
    resolve: (n) => (PEOPLE.includes(n) ? n : undefined),
    entityType: (id) => (PEOPLE.includes(id) ? 'character' : undefined),
    eventText: (e) => e.evidence.map((l) => l.quote).join('\n'),
    approxWidening: { status: 'missing' },
    answer: (_kind, l) => w.answers?.[l.quote],
  });
}

// ───────────── 1. 같은 때 두 곳 ─────────────

describe('같은 때 두 곳은 엄격하게 떼어 본다', () => {
  it('같은 시각으로 묶인 두 장소의 등장은 통과가 아니라 오류', () => {
    const g = gate({
      events: [ev('A', 1, 1, ['세아'], '항구'), ev('B', 1, 2, ['세아'], '요새')],
      constraints: [oc('c1', 'A', 'B', 'same-time')],
    });
    const res = g.coPresence('세아');
    expect(res.results).toHaveLength(1);
    const v = res.results[0]!.verdict;
    expect(v.type === 'finding' && v.severity).toBe('오류');
  });

  it('같은 시각이면 이동 검사는 넘기고(동시 위치가 맡음) 앞뒤가 있으면 통과', () => {
    const route = fact('f-route', '항구', '이동:요새', '말로 닷새');
    const same = gate({
      events: [ev('A', 1, 1, ['세아'], '항구'), ev('B', 1, 2, ['세아'], '요새')],
      constraints: [oc('c1', 'A', 'B', 'same-time')],
      facts: [route],
    });
    expect(same.travel(['세아']).results).toEqual([]);
    const apart = gate({
      events: [ev('A', 1, 1, ['세아'], '항구'), ev('B', 2, 1, ['세아'], '요새')],
      constraints: [oc('c1', 'A', 'B', 'before', { expression: '열흘 뒤' })],
    });
    expect(apart.coPresence('세아').results).toEqual([]);
  });
});

// ───────────── 2. 후보 등장·순서 증명의 상태 ─────────────

describe('판정에 쓴 사건·사실·순서 증명의 상태를 합친다', () => {
  it('후보 등장이 끼면 동시 위치·이동 모순은 의심', () => {
    const co = gate({
      events: [ev('A', 1, 1, ['세아'], '항구'), ev('B', 1, 2, ['세아'], '요새', 'candidate')],
      constraints: [oc('c1', 'A', 'B', 'same-time')],
    }).coPresence('세아').results[0]!.verdict;
    expect(co.type === 'finding' && co.severity).toBe('의심');
    expect(co.type === 'finding' && co.conflict.obsIds).toContain('B');

    const tr = gate({
      events: [ev('A', 1, 1, ['세아'], '항구'), ev('B', 2, 1, ['세아'], '요새', 'candidate')],
      constraints: [oc('c1', 'A', 'B', 'before', { expression: '다음 날' })],
      facts: [fact('f-route', '항구', '이동:요새', '말로 닷새')],
    }).travel(['세아']);
    expect(tr.results).toHaveLength(1);
    const v = tr.results[0]!.verdict;
    expect(v.type === 'finding' && v.severity).toBe('의심');
  });

  it('파괴된 물건 재등장: 순서 증명이 후보면 의심, recheck면 미판정', async () => {
    const mk = (orderStatus: ObservationStatus) =>
      makeCtx([
        ent('i-sword', '검', 'item'),
        ev('E1', 1, 1, ['검']),
        ev('E2', 2, 1, ['검']),
        oc('c1', 'E1', 'E2', 'before', { expression: '사흘 뒤' }, orderStatus),
        fact('f-broken', '검', '상태', '파괴', { validFrom: 'E1' }),
      ]);
    const [cand] = await run(ITEM_CHECKS, 'item.destroyed-reuse', mk('candidate'));
    expect(cand!.status).toBe('checked');
    expect(cand!.findings!.map((f) => f.severity)).toEqual(['의심']);
    const [conf] = await run(ITEM_CHECKS, 'item.destroyed-reuse', mk('confirmed'));
    expect(conf!.findings!.map((f) => f.severity)).toEqual(['오류']);
    const [re] = await run(ITEM_CHECKS, 'item.destroyed-reuse', mk('recheck'));
    expect(re!.status).toBe('skipped');
    expect(re!.reason).toBe('recheck-pending');
  });

  it('끝난 관계 뒤 함께 나옴: 순서 증명이 후보면 의심', async () => {
    const together = ev('E2', 2, 1, ['세아', '도윤']);
    const ctx = makeCtx(
      [
        ent('c-sea', '세아', 'character'),
        ent('c-do', '도윤', 'character'),
        ev('E1', 1, 1, ['세아']),
        together,
        oc('c1', 'E1', 'E2', 'before', { expression: '사흘 뒤' }, 'candidate'),
        rel('r1', '세아', '도윤', '연인', { validTo: 'E1' }),
      ],
      [answered('flashback', together.evidence[0]!, { text: '현재', choice: 3 })],
    );
    const [cell] = await run(RELATION_CHECKS, 'relation.ended-still-active', ctx);
    expect(cell!.status).toBe('checked');
    expect(cell!.findings!.map((f) => f.severity)).toEqual(['의심']);
  });
});

// ───────────── 3. 회상 답의 뜻 ─────────────

describe('회상은 선택지 1·2 답이나 확정 사실로만 정한다', () => {
  const events = [ev('X', 1, 1, ['세아']), ev('F', 2, 1, ['세아'])];
  const constraints = [oc('c-flow', 'X', 'F', 'before')];
  const plan = (answer?: AnswerInfo, facts: FactObs[] = []) =>
    planFlashbacks({ events, constraints, facts, resolve: (n) => n, answer: (l) => (l.quote === 'F 장면' ? answer : undefined) });

  it('글로만 적힌 답(‘현재 장면’)은 회상이 아니고 순서 제약도 빼지 않는다', () => {
    const p = plan({ status: 'answered', text: '현재 장면' });
    expect([...p.events]).toEqual([]);
    expect([...p.dropped]).toEqual([]);
    const g = gate({ events, constraints, answers: { 'F 장면': { status: 'answered', text: '현재 장면' } } });
    expect(g.flashbackState(g.events.get('F')!)).toBe('unclear');
  });

  it('선택지 1(회상)·2(꿈)는 회상, 3은 현재', () => {
    expect([...plan({ status: 'answered', choice: 1 }).events]).toEqual(['F']);
    expect([...plan({ status: 'answered', choice: 2 }).events]).toEqual(['F']);
    expect([...plan({ status: 'answered', choice: 3 }).events]).toEqual([]);
    const g = gate({ events, constraints, answers: { 'F 장면': { status: 'answered', choice: 3 } } });
    expect(g.flashbackState(g.events.get('F')!)).toBe('present');
  });

  it('후보 ‘회상’ 사실은 배치를 바꾸지 않고, 확정 사실만 바꾼다', () => {
    expect([...plan(undefined, [fact('f-fb', 'F', '회상', '예', {}, 'candidate')]).events]).toEqual([]);
    expect([...plan(undefined, [fact('f-fb', 'F', '회상', '예')]).events]).toEqual(['F']);
    expect([...plan(undefined, [fact('f-fb', 'F', '회상', '아님')]).events]).toEqual([]);
    const g = gate({ events, constraints, facts: [fact('f-fb', 'F', '회상', '예', {}, 'candidate')] });
    expect(g.flashbackState(g.events.get('F')!)).toBe('unmarked');
  });

  it('뜻이 불분명한 답이면 사망 뒤 행동은 판정하지 않고 답을 기다린다', async () => {
    const act = ev('E2', 2, 1, ['세아']);
    const ctx = makeCtx(
      [
        ent('c-sea', '세아', 'character'),
        ev('E1', 1, 1, ['세아']),
        act,
        oc('c1', 'E1', 'E2', 'before', { expression: '사흘 뒤' }),
        fact('f-dead', '세아', '상태', '사망', { validFrom: 'E1' }),
      ],
      [answered('flashback', act.evidence[0]!, { text: '현재 장면' })],
    );
    const [cell] = await run(TIMELINE_CHECKS, 'timeline.death-then-act', ctx);
    expect(cell!.status).toBe('skipped');
    expect(cell!.reason).toBe('answer-pending');
    const marker = (await run(TIMELINE_CHECKS, 'timeline.flashback-marker', ctx)).find((c) => c.unit.id === 'ch:2/s:1')!;
    expect(marker.status).toBe('skipped');
    expect(marker.reason).toBe('answer-pending');
  });
});

// ───────────── 4. recheck는 통과가 아니다 ─────────────

describe('recheck가 낀 칸은 통과로 끝나지 않는다', () => {
  it('독자 공개보다 먼저 드러남(recheck) → recheck-pending', async () => {
    const early = loc(1, 1, '비밀이 드러났다');
    const reader: KnowledgeObs = { ...base('k-reader'), axis: 'knowledge', who: 'reader', fact: '왕의 비밀', learnedIn: setLoc('왕의 비밀은 3화에 공개'), revealedAt: { chapter: 3 }, evidence: [setLoc('왕의 비밀은 3화에 공개')] };
    const leak: KnowledgeObs = { ...base('k-leak', 'recheck'), axis: 'knowledge', who: '세아', fact: '왕의 비밀', learnedIn: early, evidence: [early] };
    const cells = await run(KNOWLEDGE_CHECKS, 'knowledge.reader-early-reveal', makeCtx([ent('c-sea', '세아', 'character'), reader, leak]));
    const cell = cells.find((c) => c.unit.id === 'ch:1/s:1')!;
    expect(cell.status).toBe('skipped');
    expect(cell.reason).toBe('recheck-pending');
  });

  it('규칙끼리 상충(recheck) → recheck-pending', async () => {
    const ctx = makeCtx([ent('r-moon', '달의 문', 'rule'), fact('f1', '달의 문', '주기', '사흘'), fact('f2', '달의 문', '주기', '열흘', {}, 'recheck')]);
    const [cell] = await run(RULE_CHECKS, 'rule.self-contradiction', ctx);
    expect(cell!.status).toBe('skipped');
    expect(cell!.reason).toBe('recheck-pending');
  });
});

// ───────────── 5. 유효구간 겹침 ─────────────

describe('배타 관계의 유효구간 겹침', () => {
  const people = [ent('c-sea', '세아', 'character'), ent('c-do', '도윤', 'character')];

  it('같은 구간(시작·끝이 같은 사건)의 적대와 동맹은 오류', async () => {
    const ctx = makeCtx([
      ...people,
      ev('E1', 1, 1, ['세아']),
      ev('E2', 2, 1, ['세아']),
      rel('r1', '세아', '도윤', '적대', { validFrom: 'E1', validTo: 'E2' }),
      rel('r2', '세아', '도윤', '동맹', { validFrom: 'E1', validTo: 'E2' }),
    ]);
    const [cell] = await run(RELATION_CHECKS, 'relation.exclusive-overlap', ctx);
    expect(cell!.status).toBe('checked');
    expect(cell!.findings!.map((f) => f.severity)).toEqual(['오류']);
  });

  it('한쪽이 끝나고 다른 쪽이 시작하면 겹치지 않는다', async () => {
    const ctx = makeCtx([
      ...people,
      ev('E1', 1, 1, ['세아']),
      ev('E2', 2, 1, ['세아']),
      oc('c1', 'E1', 'E2', 'before'),
      rel('r1', '세아', '도윤', '동맹', { validTo: 'E1' }),
      rel('r2', '세아', '도윤', '적대', { validFrom: 'E2' }),
    ]);
    const [cell] = await run(RELATION_CHECKS, 'relation.exclusive-overlap', ctx);
    expect(cell!.status).toBe('checked');
    expect(cell!.findings).toEqual([]);
  });

  it('겹치는지 순서로 정할 수 없으면 통과가 아니라 묻는다', async () => {
    const ctx = makeCtx([
      ...people,
      ev('E1', 1, 1, ['세아']),
      ev('E2', 2, 1, ['세아']),
      rel('r1', '세아', '도윤', '적대', { validFrom: 'E1' }),
      rel('r2', '세아', '도윤', '동맹', { validTo: 'E2' }),
    ]);
    const [cell] = await run(RELATION_CHECKS, 'relation.exclusive-overlap', ctx);
    expect(cell!.status).toBe('skipped');
    expect(cell!.reason).toBe('missing-input');
    expect(cell!.questions).toHaveLength(1);
  });
});

// ───────────── 6. 여럿을 가리키는 이름 ─────────────

describe('갈림 이름(두 인물의 별칭)은 하나로 묶어 비교하지 않는다', () => {
  const people = [ent('c-a', '강무', 'character', ['단장']), ent('c-b', '서진', 'character', ['단장']), ent('c-h', '하람', 'character')];

  it('‘단장’의 적대·동맹은 오류가 아니라 누구인지 묻고 기다린다', async () => {
    const ctx = makeCtx([...people, rel('r1', '단장', '하람', '적대'), rel('r2', '단장', '하람', '동맹')]);
    expect(ctx.ambiguousIds('단장')).toEqual(['c-a', 'c-b']);
    expect(ctx.ambiguousIds('강무')).toEqual([]);
    expect(ctx.ambiguousIds('모르는 이름')).toEqual([]);
    const [cell] = await run(RELATION_CHECKS, 'relation.exclusive-overlap', ctx);
    expect(cell!.status).toBe('skipped');
    expect(cell!.reason).toBe('answer-pending');
    expect(cell!.findings ?? []).toEqual([]);
    expect(cell!.questions!.map((q) => q.kind)).toEqual(['identity', 'identity']);
    expect(cell!.questions![0]!.options).toEqual(['강무', '서진', '직접 알려 주기']);
    expect(cell!.questions![0]!.question).not.toMatch(/c-a|c-b/);
  });

  it('호칭 비교도 누구인지 정해질 때까지 기다린다', async () => {
    const h = (id: string, term: string, l: Locator): HonorificObs => ({ ...base(id), axis: 'honorific', from: '하람', to: '단장', term, evidence: [l] });
    const ctx = makeCtx([...people, h('h1', '대장님', setLoc('하람은 단장을 대장님이라 부른다')), h('h2', '형님', loc(1, 1, '형님, 가시죠'))]);
    const [cell] = await run(TERM_CHECKS, 'term.honorific-allowed', ctx);
    expect(cell!.status).toBe('skipped');
    expect(cell!.reason).toBe('answer-pending');
    expect(cell!.questions!.every((q) => q.kind === 'identity')).toBe(true);
  });
});
