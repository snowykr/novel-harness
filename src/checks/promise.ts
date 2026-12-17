/** promise.* 검사. 복선 회수 기한은 묻지 않는다(회수 계획·방치만 질문). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, Locator, PromiseObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, na, obsDeps, skipped } from './util.js';

const OPEN = new Set(['planted', 'active']);

function unit(p: PromiseObs): CoverageUnit {
  return { type: 'entity', id: p.id };
}

function pos(l: Locator): number {
  return (l.chapter ?? 0) * 1e6 + (l.paragraph ?? 0);
}

/** 원고에서 이 복선이 언급된 화들. */
function mentionChapters(ctx: CheckContext, p: PromiseObs): number[] {
  const locs = [p.plantedIn, ...p.progress, ...p.evidence, ...(p.paidIn ? [p.paidIn] : [])];
  return locs.filter((l) => ctx.isManuscript(l.doc) && l.chapter !== undefined).map((l) => l.chapter!);
}

const noPayoffPlan: CheckSpec = {
  id: 'promise.no-payoff-plan',
  evaluate(ctx) {
    return ctx.promises.map((p): CellOutcome => {
      const deps = obsDeps(ctx, [p]);
      if (!OPEN.has(p.state)) return na(unit(p), 'closed', deps);
      if ((p.plan && p.plan.trim()) || p.softTarget) return checked(unit(p), deps);
      const planted = p.plantedIn.chapter ?? mentionChapters(ctx, p)[0];
      const q: QuestionDraft = {
        kind: 'payoff-plan',
        target: { entity: p.id },
        question: `‘${p.label}’(${planted ? `${planted}화` : '심은 곳'})는 어떻게, 언제쯤 풀 계획인가요? 기한을 정하라는 게 아니라 계획만 여쭤봐요.`,
        options: ['회수할 화·방법을 알려 줄게요(직접 입력)', '아직 모름', '회수 안 함(미끼)'],
        reason: '복선 문서의 ‘어떻게 풀 생각인지’가 비어 있어요. 답하지 않아도 돼요.',
        raisedBy: 'promise.no-payoff-plan',
        evidence: [p.plantedIn, ...p.evidence.filter((l) => l !== p.plantedIn)].slice(0, 4),
        answerForm: 'free-text',
      };
      return checked(unit(p), deps, [], [q]);
    });
  },
};

const staleThread: CheckSpec = {
  id: 'promise.stale-thread',
  evaluate(ctx) {
    const s = ctx.setting('staleGap');
    return ctx.promises.map((p): CellOutcome => {
      const deps = { obs: obsDeps(ctx, [p]), staleGap: s, current: ctx.currentChapter };
      if (!OPEN.has(p.state)) return na(unit(p), 'closed', deps);
      if (s.value === undefined) return skipped(unit(p), 'answer-pending', deps);
      const chs = mentionChapters(ctx, p);
      if (chs.length === 0) return checked(unit(p), deps, [], [], '원고 언급 없음');
      const last = Math.max(...chs);
      const gap = ctx.currentChapter - last;
      if (gap < s.value) return checked(unit(p), deps);
      return checked(unit(p), deps, [], [{
        kind: 'stale-thread',
        target: { entity: p.id },
        question: `‘${p.label}’${josa(p.label, '이/가')} ${last}화 뒤로 ${gap}화째 안 나와요(방치 알림 ${s.value}화 기준${s.status === 'draft' ? ', 추천값' : ''}). 계획대로인가요?`,
        options: ['계획대로(다시 나올 화를 알려 줄게요)', '잊고 있었어요', '접을게요'],
        reason: '열린 복선이 방치 간격 동안 언급되지 않았어요.',
        raisedBy: 'promise.stale-thread',
        evidence: [p.plantedIn, ...p.progress].slice(-3),
        answerForm: 'choice',
      }]);
    });
  },
};

const softTargetPassed: CheckSpec = {
  id: 'promise.soft-target-passed',
  evaluate(ctx) {
    return ctx.promises.map((p): CellOutcome => {
      if (!p.softTarget) return na(unit(p), 'no-soft-target', obsDeps(ctx, [p]));
      if (p.state === 'paid' || p.paidIn) return na(unit(p), 'paid', obsDeps(ctx, [p]));
      const m = ctx.setting('softTargetMargin');
      const deps = { obs: obsDeps(ctx, [p]), margin: m, current: ctx.currentChapter };
      if (m.value === undefined) return skipped(unit(p), 'answer-pending', deps);
      if (ctx.currentChapter <= p.softTarget.to + m.value) return checked(unit(p), deps);
      const f: FindingDraft = {
        severity: '참고',
        title: `‘${p.label}’ 회수 계획(${p.softTarget.from}~${p.softTarget.to}화)이 지났어요`,
        why: `지금 ${ctx.currentChapter}화예요. 여유 ${m.value}화를 더해도 아직 회수되지 않았어요. 기한이 아니라 계획 확인용 알림이에요.`,
        evidence: [p.plantedIn],
        refs: [p.id],
      };
      return checked(unit(p), deps, [f], [{
        kind: 'payoff-plan',
        target: { entity: p.id },
        question: `‘${p.label}’ 회수 계획을 바꿀까요? 계획은 ${p.softTarget.from}~${p.softTarget.to}화였어요.`,
        options: ['새 회수 화를 알려 줄게요', '그대로 둘게요', '회수 안 함(미끼)'],
        reason: '작가가 정한 회수 계획 시점이 지났어요.',
        raisedBy: 'promise.soft-target-passed',
        evidence: [p.plantedIn],
        answerForm: 'free-text',
      }]);
    });
  },
};

const overPayoff: CheckSpec = {
  id: 'promise.over-payoff',
  evaluate(ctx) {
    return ctx.promises.map((p): CellOutcome => {
      const deps = obsDeps(ctx, [p]);
      if (!p.paidIn) return na(unit(p), 'not-paid', deps);
      const after = p.progress.filter((l) => ctx.isManuscript(l.doc) && ctx.isManuscript(p.paidIn!.doc) && pos(l) > pos(p.paidIn!));
      if (after.length === 0) return checked(unit(p), deps);
      return checked(unit(p), deps, [{
        severity: '참고',
        title: `회수된 ‘${p.label}’${josa(p.label, '을/를')} 다시 회수해요`,
        why: `${p.paidIn.chapter ?? '?'}화에서 회수한 뒤에도 ${after.map((l) => `${l.chapter ?? '?'}화`).join(', ')}에서 다시 진전돼요.`,
        evidence: [p.paidIn, ...after],
        refs: [p.id],
      }]);
    });
  },
};

const paidUnplanted: CheckSpec = {
  id: 'promise.paid-unplanted',
  evaluate(ctx) {
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = ctx.promises.filter((p) => p.paidIn && ctx.sceneOfLoc(p.paidIn) === s.key);
      if (mine.length === 0) return na(u, 'no-payoff');
      const questions: QuestionDraft[] = [];
      for (const p of mine) {
        const plantedInText = ctx.isManuscript(p.plantedIn.doc) && pos(p.plantedIn) < pos(p.paidIn!);
        const earlier = p.progress.some((l) => ctx.isManuscript(l.doc) && pos(l) < pos(p.paidIn!));
        if (plantedInText || earlier) continue;
        questions.push({
          kind: 'intent',
          target: { locator: p.paidIn! },
          question: `‘${p.label}’${josa(p.label, '을/를')} ${p.paidIn!.chapter ?? '?'}화에서 회수하는데 원고에서 심은 곳을 못 찾았어요. 어디서 심었나요?`,
          options: ['심은 곳을 알려 줄게요(직접 입력)', '앞 화에 심을 예정', '심지 않아도 되는 회수예요'],
          reason: '회수 장면은 있는데 원고에 심은 곳이 없어요.',
          raisedBy: 'promise.paid-unplanted',
          evidence: [p.paidIn!, p.plantedIn],
          answerForm: 'free-text',
        });
      }
      return checked(u, obsDeps(ctx, mine), [], questions);
    });
  },
};

const partialPayoff: CheckSpec = {
  id: 'promise.partial-payoff',
  evaluate(ctx) {
    return ctx.promises.map((p): CellOutcome => {
      const deps = obsDeps(ctx, [p]);
      if (!p.paidIn) return na(unit(p), 'not-paid', deps);
      if (p.state === 'paid') return checked(unit(p), deps);
      return checked(unit(p), deps, [{
        severity: '참고',
        title: `‘${p.label}’${josa(p.label, '이/가')} 일부만 풀렸어요`,
        why: `${p.paidIn.chapter ?? '?'}화에서 회수가 시작됐지만 복선 상태는 아직 ‘${p.state}’예요.`,
        evidence: [p.paidIn],
        refs: [p.id],
      }]);
    });
  },
};

export const PROMISE_CHECKS: CheckSpec[] = [noPayoffPlan, staleThread, softTargetPassed, overPayoff, paidUnplanted, partialPayoff];
