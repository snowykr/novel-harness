/**
 * timeline.* 13개 검사(relative-order-gate §4.1). 계산은 src/order/의 OrderGate가 하고, 여기서는 셀·지적·질문으로 옮긴다.
 * 모르는 순서는 보고하지 않는다. approx 충돌은 넓혀 보고 질문(gap), recheck가 끼면 skipped(recheck-pending).
 */
import { josa } from '../core/josa.js';
import type { CoverageUnit, EventObs, Locator, Observation } from '../core/types.js';
import { manuscriptLoc, type ConflictInfo, type OrderGate, type Verdict } from '../order/gate.js';
import type { CheckContext } from './context.js';
import { flashbackCandidates, flashbackQuestion, flashStateKey, flashUndecided } from './flashback.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, dedupeLocators, na, obsDeps, pairId, skipped } from './util.js';

export interface Mapped {
  findings: FindingDraft[];
  questions: QuestionDraft[];
  recheck: boolean;
  /** 판정에 쓴 작가 답(간격 질문). 셀 의존값에 넣어 답이 바뀌면 범위 밖 셀도 다시 보게 한다. */
  answers: string[];
}

export const empty = (): Mapped => ({ findings: [], questions: [], recheck: false, answers: [] });

export function merge(into: Mapped, m: Mapped): void {
  into.findings.push(...m.findings);
  into.questions.push(...m.questions);
  into.recheck ||= m.recheck;
  into.answers.push(...m.answers);
}

/** 간격 질문의 선택지. 번호(1부터)가 답의 뜻이다. */
export const GAP_OPTIONS = ['표현 그대로예요(설정이나 원고를 고칠게요)', '대략이라 더 길 수 있어요', '설정 쪽이 틀렸어요'] as const;
/** ① 표현 그대로: 넓혀 보지 않고 충돌로 본다. */
const GAP_LITERAL = 1;
/** ② 대략이라 더 길 수 있음, ③ 설정이 틀림(설정집 반영으로 고침): 작가가 정했으니 다시 묻거나 지적하지 않는다. */
const GAP_SETTLED = new Set([2, 3]);

/**
 * 순서 판정 하나 → 지적/질문. `at`은 질문을 붙일 원고 위치(뒤 사건).
 * `involved`는 순서 증명 밖에서 판정에 쓴 관찰(파괴 사실·사건 등). 둘의 상태를 합쳤 recheck면 미판정, 미확정이 끼면 의심.
 * `lead`는 흐름 설명 앞에 붙일 문장.
 */
export function mapVerdict(
  ctx: Pick<CheckContext, 'answer'>,
  checkId: string,
  v: Verdict | null | undefined,
  o: { title: string; at?: Locator | undefined; evidence?: Locator[]; refs?: string[]; fixOptions?: string[]; chapter?: number | undefined; involved?: Observation[]; lead?: string; base?: '오류' | '주의' },
): Mapped {
  const m = empty();
  if (!v || v.type === 'ok') return m;
  const c: ConflictInfo = v.conflict;
  const evidence = dedupeLocators([...(o.evidence ?? []), ...c.evidence]);
  const involved = o.involved ?? [];
  if (v.type === 'recheck' || involved.some((x) => x.status === 'recheck')) {
    m.recheck = true;
    return m;
  }
  if (v.type === 'finding') {
    const base = o.base ?? '오류';
    const severity = v.severity === '오류' && involved.every((x) => x.status === 'confirmed') ? base : '의심';
    m.findings.push({
      severity,
      ...(severity === '의심' ? { baseSeverity: base } : {}),
      title: o.title,
      why: o.lead ? `${o.lead}\n${c.chain}` : c.chain,
      evidence,
      refs: [...new Set([...(o.refs ?? []), ...involved.map((x) => x.id), ...c.obsIds])],
      ...(o.fixOptions ? { fixOptions: o.fixOptions } : {}),
      ...(o.chapter !== undefined ? { chapter: o.chapter } : {}),
    });
    return m;
  }
  const at = o.at ?? evidence.find((l) => l.chapter !== undefined) ?? evidence[0];
  if (!at) return m;
  const a = ctx.answer('gap', { locator: at });
  if (a?.status === 'answered' && a.choice !== undefined && (a.choice === GAP_LITERAL || GAP_SETTLED.has(a.choice))) {
    m.answers.push(JSON.stringify([checkId, at.doc, at.paragraph ?? null, at.quote, a.choice]));
    if (a.choice !== GAP_LITERAL) return m;
    const base = o.base ?? '오류';
    const confirmed = c.constraints.every((x) => x.statuses.every((s) => s === 'confirmed')) && involved.every((x) => x.status === 'confirmed');
    const severity = confirmed ? base : '의심';
    m.findings.push({
      severity,
      ...(severity === '의심' ? { baseSeverity: base } : {}),
      title: o.title,
      why: `작가가 ‘${GAP_OPTIONS[0]}’라고 답해 넓혀 보지 않았어요.\n${o.lead ? `${o.lead}\n` : ''}${c.chain}`,
      evidence,
      refs: [...new Set([...(o.refs ?? []), ...involved.map((x) => x.id), ...c.obsIds])],
      ...(o.fixOptions ? { fixOptions: o.fixOptions } : {}),
      ...(o.chapter !== undefined ? { chapter: o.chapter } : {}),
    });
    return m;
  }
  m.questions.push({
    kind: 'gap',
    target: { locator: at },
    question: `${o.title} — 원문의 대략적인 시간 표현을 어떻게 볼까요?`,
    options: [...GAP_OPTIONS],
    reason:
      v.reason === 'widening-unconfirmed'
        ? `‘대략’ 표현이 끼어 있는데 얼마나 넓혀 볼지(대략 간격 여유) 아직 정하지 않아 오류로 단정하지 않았어요.\n${c.chain}`
        : `‘대략’ 표현을 넓혀 보면 맞을 수도 있어서 오류 대신 물어봐요.\n${c.chain}`,
    raisedBy: checkId,
    evidence: evidence.slice(0, 8),
    answerForm: 'choice',
    priority: { impact: true },
  });
  return m;
}

export function outcome(u: CoverageUnit, cellDeps: unknown, m: Mapped, extraSkip?: string): CellOutcome {
  const deps = m.answers.length ? { deps: cellDeps, answers: [...m.answers].sort() } : cellDeps;
  if (m.recheck && m.findings.length === 0 && m.questions.length === 0) return skipped(u, 'recheck-pending', deps);
  if (extraSkip && m.findings.length === 0 && m.questions.length === 0) return skipped(u, extraSkip, deps);
  return checked(u, deps, m.findings, m.questions);
}

/** 순서 계산의 바탕(제약·사건 지문). 모든 timeline 셀이 기본망에 의존한다. */
function baseDeps(ctx: CheckContext): unknown {
  return ctx.memoize('timelineBaseDeps', () => ({ order: obsDeps(ctx, ctx.orders), events: obsDeps(ctx, ctx.events), widening: ctx.setting('approxWidening') }));
}

function sceneOfEvent(gate: OrderGate, id: string): string | undefined {
  return gate.sceneOf(id);
}

function eventsInScene(gate: OrderGate, key: string): EventObs[] {
  return [...gate.events.values()].filter((e) => gate.sceneOf(e.id) === key);
}

function work(): CoverageUnit {
  return { type: 'work', id: 'work' };
}

// ───────────── 기본망 ─────────────

const orderCycle: CheckSpec = {
  id: 'timeline.order-cycle',
  evaluate(ctx) {
    const gate = ctx.gate();
    if (ctx.orders.length === 0) return [na(work(), 'no-order-constraint')];
    const m = empty();
    for (const c of gate.cycles) {
      merge(m, mapVerdict(ctx, 'timeline.order-cycle', c.verdict, {
        title: '작중 순서가 돌고 돌아요',
        refs: c.constraints.flatMap((x) => x.obsIds),
        fixOptions: ['순서 표현 하나를 고치기', '회상 장면이면 표지를 넣기'],
      }));
    }
    return [outcome(work(), baseDeps(ctx), m)];
  },
};

const gapStn: CheckSpec = {
  id: 'timeline.gap-stn',
  evaluate(ctx) {
    const gate = ctx.gate();
    if (ctx.orders.length === 0) return [na(work(), 'no-order-constraint')];
    const m = empty();
    const cycleKeys = new Set(gate.cycles.flatMap((c) => c.constraints.map((x) => x.key)));
    for (const b of gate.baseConflicts) {
      // 순수 순서 순환은 order-cycle이, approx 긴장은 approx-tension이 맡는다
      if (b.verdict.type === 'question-gap') continue;
      if (b.verdict.conflict.constraints.length > 0 && b.verdict.conflict.constraints.every((x) => cycleKeys.has(x.key))) continue;
      merge(m, mapVerdict(ctx, 'timeline.gap-stn', b.verdict, { title: '사건 간격끼리 서로 맞지 않아요', fixOptions: ['시간 표현 하나를 고치기'] }));
    }
    if (gate.remainingConflicts > 0 && m.findings.length === 0 && m.questions.length === 0) return [skipped(work(), 'budget', baseDeps(ctx))];
    const cell = outcome(work(), baseDeps(ctx), m);
    if (gate.remainingConflicts > 0 && cell.status === 'checked') cell.note = `나머지 충돌 ${gate.remainingConflicts}건은 앞의 충돌을 고친 뒤 다시 봐요`;
    return [cell];
  },
};

const approxTension: CheckSpec = {
  id: 'timeline.approx-tension',
  evaluate(ctx) {
    const gate = ctx.gate();
    const out: CellOutcome[] = [];
    const seen = new Set<string>();
    for (const meta of gate.metas.values()) {
      if (meta.kind !== 'text' || !meta.approx || !meta.a || !meta.b) continue;
      const id = pairId(meta.a, meta.b);
      if (seen.has(id)) continue;
      seen.add(id);
      const u: CoverageUnit = { type: 'pair', id };
      const v = gate.approxQuestions.get([meta.a, meta.b].sort().join('|'));
      const later = gate.narrativeOrder(meta.a, meta.b) <= 0 ? meta.b : meta.a;
      const at = manuscriptLoc(gate.events.get(later)!) ?? meta.evidence[0];
      const m = mapVerdict(ctx, 'timeline.approx-tension', v, { title: `${gate.events.get(meta.a)!.label}–${gate.events.get(meta.b)!.label} 간격이 빠듯해요`, at });
      out.push(outcome(u, { base: baseDeps(ctx), meta: meta.obsIds }, m));
    }
    return out.sort((a, b) => (a.unit.id < b.unit.id ? -1 : 1));
  },
};

// ───────────── 템플릿 ─────────────

const travelTime: CheckSpec = {
  id: 'timeline.travel-time',
  evaluate(ctx) {
    const gate = ctx.gate();
    const chars = ctx.entitiesOf('character').map((e) => e.id);
    const res = ctx.memoize('travel', () => gate.travel(chars));
    const routeFacts = ctx.facts.filter((f) => /^(?:이동|경로)\s*[:：]/.test(f.predicate));
    // 같은 길의 이동 시간은 작품 전체에서 한 번만 묻는다(장면마다 같은 질문이 쌓이지 않게).
    const askedPairs = new Set<string>();
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const evs = eventsInScene(gate, s.key);
      const placed = evs.filter((e) => gate.place(e) && gate.participants(e).some((p) => chars.includes(p)));
      if (placed.length === 0) return na(u, 'no-placed-character-event');
      const deps = { base: baseDeps(ctx), events: obsDeps(ctx, placed), routes: obsDeps(ctx, routeFacts) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const ids = new Set(placed.map((e) => e.id));
      const m = empty();
      // 같은 인물의 같은 뒤 장면은 한 번만(서술상 가장 앞선 출발 장면 기준)
      const reported = new Set<string>();
      for (const r of res.results) {
        if (!ids.has(r.later)) continue;
        if (r.verdict.type !== 'ok' && r.verdict.type !== 'recheck') {
          const k = `${r.entity}|${r.later}`;
          if (reported.has(k)) continue;
          reported.add(k);
        }
        const later = gate.events.get(r.later)!;
        const earlier = gate.events.get(r.later === r.x ? r.y : r.x)!;
        merge(m, mapVerdict(ctx, 'timeline.travel-time', r.verdict, {
          title: `${ctx.label(r.entity)}${josa(ctx.label(r.entity), '이/가')} ${earlier.place}에서 ${later.place}까지 너무 빨리 이동해요`,
          at: manuscriptLoc(later),
          evidence: [...earlier.evidence, ...later.evidence],
          refs: [earlier.id, later.id, ...r.facts.map((f) => f.id)],
          fixOptions: ['두 장면 사이 시간을 늘리기', '이동 수단(더 빠른 길)을 설정에 적기', '장소를 바꾸기'],
          chapter: later.chapter ?? manuscriptLoc(later)?.chapter,
        }));
      }
      // 이동 시간 설정이 없고, 두 장면 사이 간격 상한이 알려져 있어 결과가 달라질 수 있을 때만 묻는다
      const missing = res.missing.filter((x) => ids.has(x.later) && Math.min(gate.query!.maxGap(x.x, x.y), gate.query!.maxGap(x.y, x.x)) < Infinity);
      for (const x of missing) {
        const k = pairId(x.from, x.to);
        if (askedPairs.has(k)) continue;
        askedPairs.add(k);
        const later = gate.events.get(x.later)!;
        const at = manuscriptLoc(later);
        if (!at) continue;
        m.questions.push({
          kind: 'missing-setting',
          target: { locator: at },
          question: `${x.from}에서 ${x.to}까지는 얼마나 걸리나요? (예: 말로 사흘)`,
          options: [],
          reason: `${ctx.label(x.entity)}${josa(ctx.label(x.entity), '이/가')} 두 곳을 오가는데 이동 시간 설정이 없어 이동 시간 검사를 못 했어요.`,
          raisedBy: 'timeline.travel-time',
          evidence: dedupeLocators([...gate.events.get(x.x)!.evidence, ...gate.events.get(x.y)!.evidence]).slice(0, 4),
          answerForm: 'free-text',
        });
      }
      if (missing.length > 0 && m.findings.length === 0) {
        return skipped(u, 'missing-input', deps, m.questions);
      }
      if (res.budgetHit.some((id) => ids.has(id)) && m.findings.length === 0 && m.questions.length === 0) return skipped(u, 'budget', deps);
      return outcome(u, deps, m);
    });
  },
};

const coPresence: CheckSpec = {
  id: 'timeline.co-presence',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const apps = gate.appearances(e.id);
      const deps = { base: baseDeps(ctx), events: obsDeps(ctx, apps.placed) };
      if (apps.placed.length < 2) return checked(u, deps, [], [], apps.unplaced ? `장소 미상 ${apps.unplaced}건 제외` : undefined);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const res = gate.coPresence(e.id);
      const m = empty();
      for (const r of res.results) {
        const x = gate.events.get(r.x)!;
        const y = gate.events.get(r.y)!;
        merge(m, mapVerdict(ctx, 'timeline.co-presence', r.verdict, {
          title: `${e.name}${josa(e.name, '이/가')} 같은 때 두 곳(${x.place}, ${y.place})에 있어요`,
          at: manuscriptLoc(gate.events.get(r.later)!),
          evidence: [...x.evidence, ...y.evidence],
          refs: [x.id, y.id],
          fixOptions: ['두 장면의 순서·간격을 고치기', '둘 중 한 장면의 인물을 바꾸기'],
          chapter: gate.events.get(r.later)!.chapter,
        }));
      }
      const cell = outcome(u, deps, m, res.budgetHit ? 'budget' : undefined);
      if (cell.status === 'checked' && apps.unplaced) cell.note = `장소 미상 ${apps.unplaced}건 제외`;
      return cell;
    });
  },
};

const ruleCooldown: CheckSpec = {
  id: 'timeline.rule-cooldown',
  evaluate(ctx) {
    const gate = ctx.gate();
    const res = gate.cooldown();
    const cdFacts = ctx.facts.filter((f) => /^(?:주기|재사용\s*간격|재사용|다시\s*쓰려면)$/.test(f.predicate.trim()));
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      if (!res.scenesWithCooldown.has(s.key)) return na(u, 'no-cooldown-rule-use');
      const deps = { base: baseDeps(ctx), cd: obsDeps(ctx, cdFacts), events: obsDeps(ctx, eventsInScene(gate, s.key)) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      for (const r of res.results) {
        if (sceneOfEvent(gate, r.later) !== s.key) continue;
        merge(m, mapVerdict(ctx, 'timeline.rule-cooldown', r.verdict, {
          title: `${ctx.label(r.user)}${josa(ctx.label(r.user), '이/가')} ${ctx.label(r.rule)}${josa(ctx.label(r.rule), '을/를')} 주기보다 빨리 다시 써요`,
          at: manuscriptLoc(gate.events.get(r.later)!),
          evidence: [...gate.events.get(r.x)!.evidence, ...gate.events.get(r.y)!.evidence],
          refs: [r.x, r.y],
          chapter: gate.events.get(r.later)!.chapter,
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const processDuration: CheckSpec = {
  id: 'timeline.process-duration',
  evaluate(ctx) {
    const gate = ctx.gate();
    const res = ctx.memoize('process', () => gate.processDuration());
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = res.filter((r) => sceneOfEvent(gate, r.endEvent) === s.key);
      if (mine.length === 0) return na(u, 'no-process-end');
      const deps = { base: baseDeps(ctx), facts: obsDeps(ctx, mine.map((r) => r.fact)) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      for (const r of mine) {
        const end = gate.events.get(r.endEvent)!;
        merge(m, mapVerdict(ctx, 'timeline.process-duration', r.verdict, {
          title: `${r.fact.subject}의 ${r.fact.predicate}보다 빨리 끝나요`,
          at: manuscriptLoc(end),
          evidence: end.evidence,
          refs: [r.fact.id, end.id],
          chapter: end.chapter,
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const ageLifespan: CheckSpec = {
  id: 'timeline.age-lifespan',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const birth = gate.birthOf(e.id);
      if (!birth) return na(u, 'no-birth-node');
      const facts = ctx.facts.filter((f) => ctx.resolve(f.subject) === e.id && /^(나이|수명)$/.test(f.predicate.trim()));
      const deps = { base: baseDeps(ctx), facts: obsDeps(ctx, [birth, ...facts]) };
      const r = gate.ageLifespan(e.id)!;
      if (r.verdict === null) return skipped(u, 'upstream-failed', deps);
      const m = mapVerdict(ctx, 'timeline.age-lifespan', r.verdict, { title: `${e.name}의 나이·수명이 사건 순서와 맞지 않아요`, refs: facts.map((f) => f.id) });
      return outcome(u, deps, m);
    });
  },
};

const causalPrereq: CheckSpec = {
  id: 'timeline.causal-prereq',
  evaluate(ctx) {
    const gate = ctx.gate();
    const res = ctx.memoize('causal', () => gate.causalPrereq());
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = res.filter((r) => sceneOfEvent(gate, r.event) === s.key);
      if (mine.length === 0) return na(u, 'no-causal-setting');
      const deps = { base: baseDeps(ctx), facts: obsDeps(ctx, mine.map((r) => r.fact)) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      let missing = false;
      for (const r of mine) {
        const ev = gate.events.get(r.event)!;
        if (!r.prereq) {
          missing = true;
          const at = manuscriptLoc(ev);
          if (at) {
            m.questions.push({
              kind: 'missing-setting',
              target: { locator: at },
              question: `‘${ev.label}’보다 먼저 있어야 하는 ‘${r.fact.value}’${josa(r.fact.value, '은/는')} 어느 장면인가요?`,
              options: [],
              reason: '선행 조건으로 적힌 사건을 원고·사건 기록에서 찾지 못해 인과 순서를 못 봤어요.',
              raisedBy: 'timeline.causal-prereq',
              evidence: dedupeLocators([...r.fact.evidence, ...ev.evidence]).slice(0, 4),
              answerForm: 'free-text',
            });
          }
          continue;
        }
        merge(m, mapVerdict(ctx, 'timeline.causal-prereq', r.verdict, {
          title: `‘${ev.label}’${josa(ev.label, '이/가')} 선행 조건 ‘${gate.events.get(r.prereq)!.label}’보다 먼저 일어나요`,
          at: manuscriptLoc(ev),
          evidence: [...ev.evidence, ...gate.events.get(r.prereq)!.evidence],
          refs: [r.fact.id, ev.id, r.prereq],
          chapter: ev.chapter,
        }));
      }
      if (missing && m.findings.length === 0) return skipped(u, 'missing-input', deps, m.questions);
      return outcome(u, deps, m);
    });
  },
};

const deathThenAct: CheckSpec = {
  id: 'timeline.death-then-act',
  evaluate(ctx) {
    const gate = ctx.gate();
    const deaths = gate.deaths();
    const cands = flashbackCandidates(ctx).filter((c) => c.reason === 'death');
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const myDeaths = deaths.filter((d) => d.entity === e.id);
      if (myDeaths.length === 0) return na(u, 'no-death');
      const mine = cands.filter((c) => c.death?.entity === e.id);
      const deps = { base: baseDeps(ctx), deaths: obsDeps(ctx, myDeaths.map((d) => d.fact)), acts: mine.map((c) => [c.event.id, flashStateKey(c.state)]) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      if (mine.some((c) => c.verdict?.type === 'recheck')) return skipped(u, 'recheck-pending', deps);
      const live = mine.filter((c) => c.state !== 'marked');
      // 회상 표지 질문(timeline.flashback-marker)의 답을 기다린다
      if (live.some((c) => flashUndecided(c.state))) return skipped(u, 'answer-pending', deps);
      const m = empty();
      for (const c of live) {
        merge(m, mapVerdict(ctx, 'timeline.death-then-act', c.verdict, {
          title: `${e.name}${josa(e.name, '이/가')} 죽은 뒤에 행동해요`,
          at: manuscriptLoc(c.event),
          evidence: c.evidence,
          refs: c.related.map((o) => o.id),
          involved: c.related,
          fixOptions: ['장면을 회상으로 바꾸기', '사망 시점을 고치기'],
          chapter: c.event.chapter ?? manuscriptLoc(c.event)?.chapter,
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const knowledgeBeforeUse: CheckSpec = {
  id: 'timeline.knowledge-before-use',
  evaluate(ctx) {
    const gate = ctx.gate();
    const res = ctx.memoize('knowledgeUse', () => gate.knowledgeUse());
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = res.filter((r) => sceneOfEvent(gate, r.use.id) === s.key);
      if (mine.length === 0) return na(u, 'no-knowledge-use');
      const deps = { base: baseDeps(ctx), obs: obsDeps(ctx, mine.flatMap((r): Observation[] => [r.knowledge, r.useFact, r.use])) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      for (const r of mine) {
        merge(m, mapVerdict(ctx, 'timeline.knowledge-before-use', r.verdict, {
          title: `${ctx.label(r.knowledge.who)}${josa(ctx.label(r.knowledge.who), '이/가')} 알기 전에 ‘${r.knowledge.fact}’${josa(r.knowledge.fact, '을/를')} 써요`,
          at: manuscriptLoc(r.use),
          evidence: [...r.useFact.evidence, ...r.use.evidence, r.knowledge.learnedIn],
          refs: [r.knowledge.id, r.useFact.id, r.use.id],
          fixOptions: ['알게 되는 장면을 앞으로 옮기기', '쓰는 장면을 뒤로 옮기기', '원래 알고 있었다는 설정을 적기'],
          chapter: r.use.chapter ?? manuscriptLoc(r.use)?.chapter,
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const flashbackMarker: CheckSpec = {
  id: 'timeline.flashback-marker',
  evaluate(ctx) {
    const gate = ctx.gate();
    const cands = flashbackCandidates(ctx);
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = cands.filter((c) => gate.sceneOf(c.event.id) === s.key);
      if (mine.length === 0) return na(u, 'no-order-reversal');
      const deps = { base: baseDeps(ctx), cands: mine.map((c) => [c.event.id, c.reason, flashStateKey(c.state)]), obs: obsDeps(ctx, mine.flatMap((c) => c.related)) };
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      if (mine.every((c) => c.verdict?.type === 'recheck')) return skipped(u, 'recheck-pending', deps);
      const questions: QuestionDraft[] = [];
      // 선택지 없이 글로만 답해 뜻이 불분명한 답: 질문함에서 다시 물어야 해서 이 칸은 통과가 아니다
      const unclear = mine.some((c) => c.state === 'unclear');
      const byEvent = new Map<string, typeof mine>();
      for (const c of mine) {
        if (c.state === 'marked' || c.state === 'present') continue;
        if (!byEvent.has(c.event.id)) byEvent.set(c.event.id, []);
        byEvent.get(c.event.id)!.push(c);
      }
      for (const list of byEvent.values()) {
        const q = flashbackQuestion(ctx, list[0]!.event, list);
        if (q) questions.push(q);
      }
      if (unclear) return skipped(u, 'answer-pending', deps, questions);
      return checked(u, deps, [], questions);
    });
  },
};

const anchorUnresolved: CheckSpec = {
  id: 'timeline.anchor-unresolved',
  evaluate(ctx) {
    const gate = ctx.gate();
    const scenes = ctx.scenes();
    const sceneFor = (i: (typeof gate.anchorIssues)[number]): string | undefined => {
      if (i.pos) return `ch:${i.pos.chapter}/s:${i.pos.scene}`;
      const ch = i.evidence.find((l) => l.chapter !== undefined)?.chapter;
      return ch !== undefined ? scenes.find((s) => s.chapter === ch)?.key : undefined;
    };
    const unplaced = gate.anchorIssues.filter((i) => !sceneFor(i) || !scenes.some((s) => s.key === sceneFor(i)));
    return scenes.map((s, idx): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      // 원고 위치가 없는 문제는 첫 장면 칸에 모은다(사라지는 문제 없게)
      const mine = [...gate.anchorIssues.filter((i) => sceneFor(i) === s.key), ...(idx === 0 ? unplaced : [])];
      if (mine.length === 0) return na(u, 'no-unresolved-anchor');
      const questions: QuestionDraft[] = [];
      for (const i of mine) {
        const at = i.evidence.find((l) => ctx.isManuscript(l.doc)) ?? i.evidence[0];
        if (!at) continue;
        questions.push({
          kind: 'order-anchor',
          target: { locator: at },
          question: `“${at.quote.slice(0, 60)}”${i.expression ? `의 ‘${i.expression}’${josa(i.expression, '은/는')}` : josa(at.quote.slice(0, 60), '은/는')} 어느 사건을 기준으로 한 시간인가요?`,
          options: [],
          reason: i.missing.length ? '기준이 되는 사건을 찾지 못해 순서 계산에서 뺐어요.' : '기준 사건이 분명하지 않은 시간 표현이에요.',
          raisedBy: 'timeline.anchor-unresolved',
          evidence: i.evidence.slice(0, 4),
          answerForm: 'free-text',
        });
      }
      return checked(u, { obs: mine.map((i) => i.obsIds), text: s.text.length }, [], questions);
    });
  },
};

export const TIMELINE_CHECKS: CheckSpec[] = [
  orderCycle,
  gapStn,
  approxTension,
  travelTime,
  coPresence,
  ruleCooldown,
  processDuration,
  ageLifespan,
  causalPrereq,
  deathThenAct,
  knowledgeBeforeUse,
  flashbackMarker,
  anchorUnresolved,
];
