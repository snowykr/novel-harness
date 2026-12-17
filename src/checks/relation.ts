/** relation.* 검사. 단위는 관계가 기록된 인물 쌍. */
import { josa } from '../core/josa.js';
import type { CoverageUnit, RelationObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { flashbackCandidates, flashStateKey, flashUndecided } from './flashback.js';
import { manuscriptLoc } from '../order/gate.js';
import { empty, mapVerdict, merge, outcome } from './timeline.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, identityQuestions, obsDeps, pairId, severityFor, skipped, targetOf } from './util.js';

export interface PairGroup {
  id: string;
  a: string;
  b: string;
  relations: RelationObs[];
  /** 여럿을 가리키는 이름이 끼어 누구끼리인지 아직 모르는 쌍. 비교하지 않고 누구인지 묻는다. */
  ambiguous: boolean;
}

/** 관계를 쌍(정렬한 엔티티 키)별로 모은다. */
export function relationPairs(ctx: CheckContext, filter?: (r: RelationObs) => boolean): PairGroup[] {
  const map = new Map<string, PairGroup>();
  for (const r of ctx.relations) {
    if (filter && !filter(r)) continue;
    const a = ctx.key(r.a);
    const b = ctx.key(r.b);
    const ambiguous = ctx.ambiguousIds(r.a).length > 0 || ctx.ambiguousIds(r.b).length > 0;
    // 갈림 이름의 키는 이름 그대로라 해석된 쌍(id)과 섪이지 않는다. 쌍 안에 하나라도 갈림이 있으면 비교하지 않는다
    const id = pairId(a, b);
    if (!map.has(id)) map.set(id, { id, a: [a, b].sort()[0]!, b: [a, b].sort()[1]!, relations: [], ambiguous: false });
    const g = map.get(id)!;
    g.relations.push(r);
    g.ambiguous ||= ambiguous;
  }
  return [...map.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** 갈림 이름이 끼어 비교할 수 없는 쌍: 누구인지 묻고 답을 기다린다. */
export function identityPending(ctx: CheckContext, checkId: string, p: PairGroup, deps: unknown = obsDeps(ctx, p.relations)): CellOutcome {
  const questions = identityQuestions(ctx, checkId, p.relations.map((r) => ({ names: [r.a, r.b], evidence: r.evidence })));
  return skipped(pairUnit(p.id), 'answer-pending', deps, questions);
}

const characterPair = (ctx: CheckContext) => (r: RelationObs) => ctx.entityType(ctx.key(r.a)) !== 'faction' && ctx.entityType(ctx.key(r.b)) !== 'faction';

function pairUnit(id: string): CoverageUnit {
  return { type: 'pair', id };
}

/** 배타 관계 묶음(같은 쌍이 같은 때 가질 수 없는 조합). */
const EXCLUSIVE_GROUPS: [RegExp, RegExp][] = [
  [/연인|애인|부부|약혼|배우자/, /남매|형제|자매|부모|자식|모녀|부자|모자|부녀/],
  [/적대|원수|숙적|적$/, /동맹|친구|아군|협력|우호/],
  [/주군|섬긴다|충성/, /적대|원수|배신/],
];

function isDirectedFrom(r: RelationObs, ctx: CheckContext, from: string): boolean {
  return r.directed && ctx.key(r.a) === from;
}

const symmetry: CheckSpec = {
  id: 'relation.symmetry',
  evaluate(ctx) {
    return relationPairs(ctx, characterPair(ctx)).map((p) => {
      if (p.ambiguous) return identityPending(ctx, 'relation.symmetry', p);
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (const r1 of p.relations) {
        if (!r1.directed || !r1.inverseType) continue;
        for (const r2 of p.relations) {
          if (r2 === r1 || !isDirectedFrom(r2, ctx, ctx.key(r1.b)) || ctx.key(r2.b) !== ctx.key(r1.a)) continue;
          if (norm(r2.type) === norm(r1.inverseType)) continue;
          if (r1.validFrom !== r2.validFrom || r1.validTo !== r2.validTo) continue;
          const sev = severityFor([r1, r2], '오류');
          if (!sev) {
            recheck = true;
            continue;
          }
          findings.push({
            ...sev,
            title: `${ctx.label(r1.a)}–${ctx.label(r1.b)} 관계가 양쪽에서 다르게 적혀 있어요`,
            why: `한쪽은 “${r1.type}”(반대쪽은 “${r1.inverseType}”이어야 함)인데 반대쪽 기록은 “${r2.type}”이에요.`,
            evidence: [...r1.evidence, ...r2.evidence],
            refs: [r1.id, r2.id],
            fixOptions: ['두 기록 중 맞는 쪽으로 고치기'],
          });
        }
      }
      const deps = obsDeps(ctx, p.relations);
      if (recheck && findings.length === 0) return skipped(pairUnit(p.id), 'recheck-pending', deps);
      return checked(pairUnit(p.id), deps, findings);
    });
  },
};

const symmetryUnclear: CheckSpec = {
  id: 'relation.symmetry-unclear',
  evaluate(ctx) {
    return relationPairs(ctx, characterPair(ctx)).map((p) => {
      if (p.ambiguous) return identityPending(ctx, 'relation.symmetry-unclear', p);
      const questions: QuestionDraft[] = [];
      for (const r of p.relations) {
        if (!r.directed || r.symmetricRule !== 'asymmetric' || r.inverseType) continue;
        const reverse = p.relations.some((x) => x !== r && ctx.key(x.a) === ctx.key(r.b) && ctx.key(x.b) === ctx.key(r.a));
        if (reverse) continue;
        const loc = r.evidence[0];
        questions.push({
          kind: 'relation-reading',
          target: loc ? { locator: loc } : { entity: p.id },
          question: `${ctx.label(r.a)} → ${ctx.label(r.b)}${josa(ctx.label(r.b), '은/는')} ‘${r.type}’이에요. ${ctx.label(r.b)} 쪽은요?`,
          options: ['한쪽만(짝사랑·일방)', '서로 같은 마음', '아직 정하지 않음'],
          reason: '관계의 방향·대칭이 정해지지 않아 호칭·관계 검사가 어느 쪽으로도 판정할 수 없어요.',
          raisedBy: 'relation.symmetry-unclear',
          evidence: r.evidence,
          answerForm: 'choice',
        });
      }
      return checked(pairUnit(p.id), obsDeps(ctx, p.relations), [], questions);
    });
  },
};

type Validity = { validFrom?: string | undefined; validTo?: string | undefined };

export type Overlap = 'overlap' | 'disjoint' | 'unknown';

/**
 * 두 유효구간이 겹치는지. 시작·끝이 비어 있으면 열린 끝(처음부터·계속), 적혀 있는데 사건을 못 찾으면 모르는 경계다.
 * 겹침은 ‘시작1 < 끝2’와 ‘시작2 < 끝1’이 둘 다 알려져야 하고, 한쪽 끝이 다른 쪽 시작보다 앞(같은 사건 포함)이면 겹치지 않는다.
 * 어느 쪽인지 순서로 정할 수 없으면 'unknown'(겹침으로도 따로로도 보지 않는다).
 */
export function overlapState(ctx: CheckContext, r1: Validity, r2: Validity): Overlap {
  const noValidity = (r: Validity) => !r.validFrom && !r.validTo;
  if (noValidity(r1) && noValidity(r2)) return 'overlap';
  const gate = ctx.gate();
  const q = gate.query;
  if (!q) return 'unknown';
  // undefined = 열린 끝, null = 적혀 있지만 사건을 못 찾음
  const bound = (x?: string): string | null | undefined => (x ? gate.eventRef(x) ?? null : undefined);
  const s1 = bound(r1.validFrom);
  const e1 = bound(r1.validTo);
  const s2 = bound(r2.validFrom);
  const e2 = bound(r2.validTo);
  const le = (a: string, b: string) => a === b || q.forcedBefore(a, b);
  const endsBy = (e: string | null | undefined, s: string | null | undefined) => typeof e === 'string' && typeof s === 'string' && le(e, s);
  if (endsBy(e1, s2) || endsBy(e2, s1)) return 'disjoint';
  /** s(자기 시작) < e(상대 끝)가 알려졌는가. s ≤ 상대 시작(< 상대 끝)이나 자기 끝 ≤ e(자기 시작 < 자기 끝)로도 이어진다. */
  const startsBefore = (s: string | null | undefined, e: string | null | undefined, otherStart: string | null | undefined, ownEnd: string | null | undefined): boolean => {
    if (s === undefined || e === undefined) return true;
    if (s === null || e === null) return false;
    if (q.forcedBefore(s, e)) return true;
    if (typeof otherStart === 'string' && le(s, otherStart)) return true;
    return typeof ownEnd === 'string' && le(ownEnd, e);
  };
  return startsBefore(s1, e2, s2, e1) && startsBefore(s2, e1, s1, e2) ? 'overlap' : 'unknown';
}

const exclusiveOverlap: CheckSpec = {
  id: 'relation.exclusive-overlap',
  evaluate(ctx) {
    return relationPairs(ctx, characterPair(ctx)).map((p) => {
      if (p.ambiguous) return identityPending(ctx, 'relation.exclusive-overlap', p);
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      let recheck = false;
      for (let i = 0; i < p.relations.length; i++) for (let j = i + 1; j < p.relations.length; j++) {
        const r1 = p.relations[i]!;
        const r2 = p.relations[j]!;
        const clash = EXCLUSIVE_GROUPS.some(([x, y]) => (x.test(r1.type) && y.test(r2.type)) || (y.test(r1.type) && x.test(r2.type)));
        if (!clash) continue;
        const overlap = overlapState(ctx, r1, r2);
        if (overlap === 'disjoint') continue;
        if (overlap === 'unknown') {
          // 겹치는지 순서로 정할 수 없으면 통과시키지 않고 물는다
          const loc = r2.evidence[0] ?? r1.evidence[0];
          questions.push({
            kind: 'intent',
            target: targetOf(loc, p.a),
            question: `${ctx.label(p.a)}–${ctx.label(p.b)}의 ‘${r1.type}’${josa(r1.type, '과/와')} ‘${r2.type}’${josa(r2.type, '은/는')} 서로 다른 때인가요?`,
            options: ['다른 때예요(바뀐 계기를 적을게요)', '같은 때예요(하나를 고칠게요)'],
            reason: '함께 성립할 수 없는 관계인데, 기록된 때만으로는 같은 때 겹치는지 알 수 없어요.',
            raisedBy: 'relation.exclusive-overlap',
            evidence: [...r1.evidence, ...r2.evidence].slice(0, 6),
            answerForm: 'choice',
          });
          continue;
        }
        const sev = severityFor([r1, r2], '오류');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${ctx.label(p.a)}–${ctx.label(p.b)}: ‘${r1.type}’${josa(r1.type, '과/와')} ‘${r2.type}’${josa(r2.type, '이/가')} 같은 때 겹쳐요`,
          why: '함께 성립할 수 없는 관계가 같은 구간에 기록돼 있어요.',
          evidence: [...r1.evidence, ...r2.evidence],
          refs: [r1.id, r2.id],
          fixOptions: ['관계가 바뀐 계기(사건)를 적기', '둘 중 하나를 고치기'],
        });
      }
      const deps = obsDeps(ctx, p.relations);
      if (findings.length === 0 && questions.length > 0) return skipped(pairUnit(p.id), 'missing-input', deps, questions);
      if (recheck && findings.length === 0) return skipped(pairUnit(p.id), 'recheck-pending', deps);
      return checked(pairUnit(p.id), deps, findings, questions);
    });
  },
};

/** 관계 변화 계기 검사(인물 쌍·세력 쌍 공용). */
export function changeUnsupported(ctx: CheckContext, checkId: string, groups: PairGroup[]): CellOutcome[] {
  const gate = ctx.gate();
  return groups.map((p) => {
    if (p.ambiguous) return identityPending(ctx, checkId, p);
    const findings: FindingDraft[] = [];
    const questions: QuestionDraft[] = [];
    let recheck = false;
    const types = new Set(p.relations.map((r) => norm(r.type)));
    for (const r of p.relations) {
      for (const ref of [r.validFrom, r.validTo]) {
        if (!ref || gate.eventRef(ref)) continue;
        const sev = severityFor([r], '주의');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({ ...sev, title: `${ctx.label(p.a)}–${ctx.label(p.b)} 관계 변화의 계기 장면이 없어요`, why: `계기로 적힌 사건 ‘${ref}’${josa(ref, '을/를')} 원고·사건 기록에서 찾지 못했어요.`, evidence: r.evidence, refs: [r.id] });
      }
    }
    const unanchored = p.relations.filter((r) => !r.validFrom);
    if (types.size >= 2 && unanchored.length >= 2) {
      const loc = unanchored[1]!.evidence[0];
      questions.push({
        kind: 'intent',
        target: loc ? { locator: loc } : { entity: p.id },
        question: `${ctx.label(p.a)}–${ctx.label(p.b)} 사이가 ‘${unanchored.map((r) => r.type).join('’, ‘')}’${josa(unanchored.map((r) => r.type).join('’, ‘'), '으로/로')} 달라요. 바뀐 계기가 화면 밖에서 있었던 건가요?`,
        options: ['화면 밖 계기(그대로 둠)', '계기 장면을 쓸 예정', '실수(하나로 고칠게요)'],
        reason: '관계가 바뀌었는데 언제·무엇으로 바뀌었는지 기록이 없어요.',
        raisedBy: checkId,
        evidence: unanchored.flatMap((r) => r.evidence).slice(0, 6),
        answerForm: 'choice',
      });
    }
    const deps = obsDeps(ctx, p.relations);
    if (recheck && findings.length === 0 && questions.length === 0) return skipped(pairUnit(p.id), 'recheck-pending', deps);
    return checked(pairUnit(p.id), deps, findings, questions);
  });
}

const changeUnsupportedCheck: CheckSpec = {
  id: 'relation.change-unsupported',
  evaluate: (ctx) => changeUnsupported(ctx, 'relation.change-unsupported', relationPairs(ctx, characterPair(ctx))),
};

const endedStillActive: CheckSpec = {
  id: 'relation.ended-still-active',
  evaluate(ctx) {
    const gate = ctx.gate();
    const cands = flashbackCandidates(ctx).filter((c) => c.reason === 'ended-relation');
    return relationPairs(ctx, characterPair(ctx)).map((p) => {
      const u = pairUnit(p.id);
      const mine = cands.filter((c) => c.relation && p.relations.includes(c.relation));
      const deps = { obs: obsDeps(ctx, [...p.relations, ...mine.flatMap((c) => c.related)]), states: mine.map((c) => [c.event.id, flashStateKey(c.state)]) };
      if (p.ambiguous) return identityPending(ctx, 'relation.ended-still-active', p, deps);
      if (!p.relations.some((r) => r.validTo)) return checked(u, deps);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const live = mine.filter((c) => c.state !== 'marked');
      // 회상 표지 질문(timeline.flashback-marker)의 답을 기다린다
      if (live.some((c) => flashUndecided(c.state))) return skipped(u, 'answer-pending', deps);
      const m = empty();
      for (const c of live) {
        merge(m, mapVerdict(ctx, 'relation.ended-still-active', c.verdict, {
          title: `끝난 관계인데 함께 나와요: ${ctx.label(p.a)}–${ctx.label(p.b)}`,
          lead: `‘${c.relation!.type}’ 관계가 끝난 뒤의 장면이고, 작가가 ‘현재 장면’이라고 답했어요.`,
          at: manuscriptLoc(c.event),
          evidence: c.evidence,
          refs: c.related.map((o) => o.id),
          involved: c.related,
          fixOptions: ['관계가 끝난 시점을 고치기', '장면을 회상으로 바꾸기'],
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const factionConsistency = judgmentCheck('relation.faction-consistency', (ctx) => {
  const memberships = (id: string) => ctx.facts.filter((f) => f.predicate.trim() === '소속' && ctx.resolve(f.subject) === id).map((f) => ctx.key(f.value));
  const hostile = (x: string, y: string) => ctx.relations.some((r) => /적대|원수|전쟁|적$/.test(r.type) && pairId(ctx.key(r.a), ctx.key(r.b)) === pairId(x, y));
  return relationPairs(ctx, characterPair(ctx)).map((p) => {
    const ma = memberships(p.a);
    const mb = memberships(p.b);
    const applies = ma.some((x) => mb.some((y) => x !== y && hostile(x, y)));
    const deps = { obs: obsDeps(ctx, p.relations), ma, mb };
    // 갈림 이름이 끼면 누구의 소속인지 몰라 적용 여부도 정할 수 없다(다른 관계 칸이 누구인지 묻는다)
    if (p.ambiguous) return { unit: pairUnit(p.id), deps, skip: 'answer-pending' };
    return { unit: pairUnit(p.id), deps, ...(applies ? {} : { notApplicable: 'no-hostile-factions' }) };
  });
});

export const RELATION_CHECKS: CheckSpec[] = [symmetry, symmetryUnclear, exclusiveOverlap, changeUnsupportedCheck, endedStillActive, factionConsistency];
