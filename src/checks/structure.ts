/** structure.* 검사(전제·아크·화 카드·긴장도·분량·작품 기준값). */
import type { ChapterCardObs, CoverageUnit, TextOrNone } from '../core/types.js';
import { josa } from '../core/josa.js';
import type { RecommendSettingsResult } from '../questions/settings.js';
import { capSeverityForDraft } from '../questions/settings.js';
import { timingDrafts } from '../questions/timing.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { chapterUnit, checked, na, obsDeps, skipped } from './util.js';

/** 엔진이 실행 전에 계산해 넣는 기준값 추천 결과(memo 키). */
export const TIMING_MEMO_KEY = 'recommendSettings';

const isNone = (v: TextOrNone | undefined): boolean => v !== undefined && typeof v === 'object';
const textOf = (v: TextOrNone | undefined): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function planCard(ctx: CheckContext, no: number): ChapterCardObs | undefined {
  return ctx.cards.find((c) => c.chapterNo === no && c.source === 'plan');
}

function observedCard(ctx: CheckContext, no: number): ChapterCardObs | undefined {
  return ctx.cards.find((c) => c.chapterNo === no && c.source === 'observed');
}

const premiseGap: CheckSpec = {
  id: 'structure.premise-gap',
  evaluate(ctx) {
    const u: CoverageUnit = { type: 'work', id: 'work' };
    const labels = { protagonist: '주인공', desire: '바라는 것', obstacle: '막는 것', stakes: '잃을 것' } as const;
    const keys = Object.keys(labels) as (keyof typeof labels)[];
    const filled = (k: keyof typeof labels) => ctx.premises.some((p) => textOf(p[k]) !== undefined || isNone(p[k]));
    const empty = keys.filter((k) => !filled(k));
    if (empty.length === 0) return [checked(u, obsDeps(ctx, ctx.premises))];
    return [checked(u, obsDeps(ctx, ctx.premises), [{
      severity: '참고',
      title: `전제에 빈 칸이 있어요: ${empty.map((k) => labels[k]).join(', ')}`,
      why: ctx.premises.length === 0 ? '전제 문서에서 네 요소(주인공·바라는 것·막는 것·잃을 것)를 찾지 못했어요.' : `전제 문서에 ${empty.map((k) => `‘${labels[k]}’`).join(', ')}${josa(labels[empty[empty.length - 1]!], '이/가')} 적혀 있지 않아요. 일부러 비웠다면 “없음”이라고 적어 주세요.`,
      evidence: ctx.premises.flatMap((p) => p.evidence).slice(0, 3),
      refs: ctx.premises.map((p) => p.id),
    }])];
  },
};

const arcMap: CheckSpec = {
  id: 'structure.arc-map',
  evaluate(ctx) {
    return ctx.chapters.map((ch): CellOutcome => {
      const u = chapterUnit(ch.no);
      if (ctx.arcs.length === 0) return na(u, 'no-arcs');
      const card = planCard(ctx, ch.no);
      const deps = obsDeps(ctx, [...ctx.arcs, ...(card ? [card] : [])]);
      const byRange = ctx.arcs.some((a) => a.chapters && a.chapters.from <= ch.no && ch.no <= a.chapters.to);
      const cardArc = textOf(card?.arc);
      const byCard = cardArc !== undefined && ctx.arcs.some((a) => norm(a.label).includes(norm(cardArc)) || norm(cardArc).includes(norm(a.label)));
      if (byRange || byCard || isNone(card?.arc)) return checked(u, deps);
      return checked(u, deps, [{
        severity: '참고',
        title: `${ch.no}화가 어느 아크에도 속하지 않아요`,
        why: `아크 범위(${ctx.arcs.map((a) => (a.chapters ? `${a.label} ${a.chapters.from}~${a.chapters.to}화` : a.label)).join(', ')})와 화 카드 어디에도 ${ch.no}화가 없어요.`,
        evidence: ctx.arcs.flatMap((a) => a.evidence).slice(0, 2),
        refs: ctx.arcs.map((a) => a.id),
        chapter: ch.no,
      }]);
    });
  },
};

function chapterJudgmentUnits(ctx: CheckContext, part: 'all' | 'end') {
  return ctx.chapters.map((ch) => {
    const text = part === 'all' ? ch.doc.text ?? '' : ch.doc.paragraphs.slice(-3).map((p) => p.text).join('\n');
    const card = planCard(ctx, ch.no);
    return {
      unit: chapterUnit(ch.no),
      deps: { version: ch.doc.version ?? null, text, card: card ? obsDeps(ctx, [card]) : null },
      ...(ch.unreadable ? { skip: 'unreadable' } : {}),
    };
  });
}

const chapterBeats = judgmentCheck('structure.chapter-beats', (ctx) => chapterJudgmentUnits(ctx, 'all'));
const hook = judgmentCheck('structure.hook', (ctx) => chapterJudgmentUnits(ctx, 'end'));

const PLAN_FIELDS = { pov: '시점', goal: '목표', conflict: '갈등', turn: '전환', result: '결과', hook: '끝 장치' } as const;

const planVsObserved: CheckSpec = {
  id: 'structure.plan-vs-observed',
  evaluate(ctx) {
    return ctx.chapters.map((ch): CellOutcome => {
      const u = chapterUnit(ch.no);
      const plan = planCard(ctx, ch.no);
      const obs = observedCard(ctx, ch.no);
      if (!plan) return na(u, 'no-plan-card');
      if (!obs) return na(u, 'no-observed-card', obsDeps(ctx, [plan]));
      const deps = obsDeps(ctx, [plan, obs]);
      const diffs: string[] = [];
      for (const [k, label] of Object.entries(PLAN_FIELDS) as [keyof typeof PLAN_FIELDS, string][]) {
        const a = textOf(plan[k]);
        const b = textOf(obs[k]);
        if (a && b && norm(a) !== norm(b)) diffs.push(`${label}: 계획 “${a}” / 원고 “${b}”`);
      }
      if (diffs.length === 0) return checked(u, deps);
      const loc = obs.evidence[0];
      const q: QuestionDraft = {
        kind: 'intent',
        target: loc ? { locator: loc } : { work: true },
        question: `${ch.no}화 원고가 화 카드 계획과 달라요. 계획을 바꾼 건가요?\n${diffs.join('\n')}`,
        options: ['계획을 바꿨어요(화 카드를 고칠게요)', '원고를 계획대로 고칠게요', '그대로 둘게요'],
        reason: '화 카드 계획과 원고에서 관찰한 내용이 달라요.',
        raisedBy: 'structure.plan-vs-observed',
        evidence: [...obs.evidence, ...plan.evidence].slice(0, 4),
        answerForm: 'choice',
      };
      return checked(u, deps, [], [q]);
    });
  },
};

const tensionPlateau: CheckSpec = {
  id: 'structure.tension-plateau',
  evaluate(ctx) {
    const u: CoverageUnit = { type: 'work', id: 'work' };
    const w = ctx.setting('tensionWindow');
    const series = ctx.chapters
      .map((ch) => ({ no: ch.no, card: observedCard(ctx, ch.no)?.tension !== undefined ? observedCard(ctx, ch.no) : planCard(ctx, ch.no) }))
      .filter((x): x is { no: number; card: ChapterCardObs } => x.card?.tension !== undefined);
    const deps = { window: w, series: series.map((s) => [s.no, s.card.tension, s.card.id]) };
    if (series.length < 2) return [na(u, 'too-few-tension-values', deps)];
    if (w.value === undefined) return [skipped(u, 'answer-pending', deps)];
    const findings: FindingDraft[] = [];
    let start = 0;
    for (let i = 1; i <= series.length; i++) {
      const same = i < series.length && series[i]!.card.tension === series[start]!.card.tension && series[i]!.no === series[i - 1]!.no + 1;
      if (same) continue;
      const run = series.slice(start, i);
      if (run.length >= w.value) {
        findings.push({
          severity: capSeverityForDraft('참고', w.status === 'draft'),
          title: `긴장도가 ${run[0]!.no}~${run[run.length - 1]!.no}화 동안 ${run[0]!.card.tension}에 머물러요`,
          why: `${run.length}화 연속 같은 긴장도예요(정체 알림 ${w.value}화 기준${w.status === 'draft' ? ', 추천값' : ''}).`,
          evidence: run.flatMap((r) => r.card.evidence).slice(0, 4),
          refs: run.map((r) => r.card.id),
          chapter: run[run.length - 1]!.no,
        });
      }
      start = i;
    }
    return [checked(u, deps, findings)];
  },
};

/** 글자 수(공백 제외). */
export function charCount(text: string): number {
  return text.replace(/\s+/g, '').length;
}

const lengthVariance: CheckSpec = {
  id: 'structure.length-variance',
  evaluate(ctx) {
    const band = ctx.setting('lengthBand');
    const readable = ctx.chapters.filter((c) => !c.unreadable);
    const lens = new Map(readable.map((c) => [c.no, charCount(c.doc.text ?? '')]));
    const mean = readable.length ? [...lens.values()].reduce((a, b) => a + b, 0) / readable.length : 0;
    return ctx.chapters.map((ch): CellOutcome => {
      const u = chapterUnit(ch.no);
      if (ch.unreadable) return skipped(u, 'unreadable');
      const deps = { band, lens: [...lens.entries()] };
      if (readable.length < 2) return na(u, 'single-chapter', deps);
      if (band.value === undefined) return skipped(u, 'answer-pending', deps);
      const len = lens.get(ch.no)!;
      const pct = mean > 0 ? ((len - mean) / mean) * 100 : 0;
      if (Math.abs(pct) <= band.value) return checked(u, deps);
      return checked(u, deps, [{
        severity: capSeverityForDraft('참고', band.status === 'draft'),
        title: `${ch.no}화 분량이 평균보다 ${pct > 0 ? '많아요' : '적어요'}`,
        why: `${ch.no}화는 ${len.toLocaleString('ko-KR')}자, 평균은 ${Math.round(mean).toLocaleString('ko-KR')}자예요(${pct > 0 ? '+' : ''}${Math.round(pct)}%, 허용 ±${band.value}%${band.status === 'draft' ? ', 추천값' : ''}).`,
        evidence: [],
        chapter: ch.no,
      }]);
    });
  },
};

const timingBaseline: CheckSpec = {
  id: 'structure.timing-baseline',
  evaluate(ctx) {
    const u: CoverageUnit = { type: 'work', id: 'work' };
    const res = ctx.memoize<RecommendSettingsResult | null>(TIMING_MEMO_KEY, () => null);
    if (!res) return [skipped(u, 'upstream-failed')];
    const deps = res.settings.map((r) => [r.key, r.status, r.value ?? null, r.recommendation?.basisHash ?? null, r.reconfirm ?? false]);
    return [checked(u, deps, [], timingDrafts(res))];
  },
};

export const STRUCTURE_CHECKS: CheckSpec[] = [premiseGap, arcMap, chapterBeats, hook, planVsObserved, tensionPlateau, lengthVariance, timingBaseline];
