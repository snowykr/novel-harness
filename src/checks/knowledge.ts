/** knowledge.* 검사(독자 공개 선행, 시점 누설[판], 사실/소문, 습득 경로, 재습득, 내보내기 누설). */
import { josa } from '../core/josa.js';
import { promises as fs } from 'node:fs';
import { ViewModelSchema, type CoverageUnit, type KnowledgeObs } from '../core/types.js';
import { REVIEW_DIR } from '../core/workspace.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { empty, mapVerdict, merge, outcome } from './timeline.js';
import { checked, na, obsDeps, severityFor, skipped } from './util.js';

const readerEarlyReveal: CheckSpec = {
  id: 'knowledge.reader-early-reveal',
  evaluate(ctx) {
    const reader = ctx.knowledge.filter((k) => k.who === 'reader' && k.revealedAt);
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      // 이 장면에서 드러나는 독자 공개 항목(같은 사실을 다룬 지식의 원고 위치 포함)
      const mine: { k: KnowledgeObs; reveal: KnowledgeObs }[] = [];
      for (const r of reader) {
        for (const k of ctx.knowledge) {
          if (norm(k.fact) !== norm(r.fact) && k.id !== r.id) continue;
          if (ctx.sceneOfLoc(k.learnedIn) === s.key) mine.push({ k, reveal: r });
        }
      }
      if (mine.length === 0) return na(u, 'no-reader-reveal');
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (const { k, reveal } of mine) {
        const at = k.learnedIn.chapter!;
        if (at >= reveal.revealedAt!.chapter) continue;
        const sev = severityFor([k, reveal], '오류');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${reveal.revealedAt!.chapter}화에 밝힐 정보가 ${at}화에 먼저 나와요`,
          why: `“${k.learnedIn.quote}”에서 ‘${reveal.fact}’${josa(reveal.fact, '이/가')} 드러나요. 독자 공개는 ${reveal.revealedAt!.chapter}화로 정해져 있어요.`,
          evidence: [k.learnedIn, ...reveal.evidence],
          refs: [k.id, reveal.id],
          chapter: at,
          fixOptions: ['이 문장을 흐리게 고치기', '공개 화를 앞당기기'],
        });
      }
      const deps = obsDeps(ctx, mine.flatMap((m) => [m.k, m.reveal]));
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const povLeak = judgmentCheck('knowledge.pov-leak', (ctx) =>
  ctx.scenes().map((s) => {
    const card = ctx.cards.find((c) => c.chapterNo === s.chapter && (c.source ?? 'plan') === 'plan');
    const pov = card?.pov;
    const noPov = pov !== undefined && typeof pov === 'object';
    return {
      unit: { type: 'scene' as const, id: s.key },
      deps: { text: s.text, pov: pov ?? null, knowledge: obsDeps(ctx, ctx.knowledge) },
      ...(noPov ? { notApplicable: 'no-pov' } : {}),
    };
  }),
);

const rumorVsFact: CheckSpec = {
  id: 'knowledge.rumor-vs-fact',
  evaluate(ctx) {
    return ctx.entities.map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const facts = ctx.facts.filter((f) => ctx.resolve(f.subject) === e.id);
      if (facts.length === 0) return na(u, 'no-facts');
      const groups = new Map<string, typeof facts>();
      for (const f of facts) {
        const k = `${norm(f.predicate)}|${norm(f.value)}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(f);
      }
      const questions: QuestionDraft[] = [];
      for (const g of groups.values()) {
        const kinds = new Set(g.map((f) => f.kind));
        if (kinds.size < 2) continue;
        const loc = g[0]!.evidence[0];
        questions.push({
          kind: 'fact-status',
          target: loc ? { locator: loc } : { entity: e.id },
          question: `‘${e.name} ${g[0]!.predicate} ${g[0]!.value}’${josa(g[0]!.value, '은/는')} 작중 사실인가요, 소문·믿음인가요?`,
          options: ['작중 사실', '전설·소문', '인물의 믿음', '아직 정하지 않음'],
          reason: `같은 내용이 ${[...kinds].join('·')}${josa([...kinds].join('·'), '으로/로')} 다르게 기록돼 있어요.`,
          raisedBy: 'knowledge.rumor-vs-fact',
          evidence: g.flatMap((f) => f.evidence).slice(0, 6),
          answerForm: 'choice',
        });
      }
      return checked(u, obsDeps(ctx, [e, ...facts]), [], questions);
    });
  },
};

const learnSourceMissing: CheckSpec = {
  id: 'knowledge.learn-source-missing',
  evaluate(ctx) {
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const ks = ctx.knowledge.filter((k) => k.who !== 'reader' && ctx.resolve(k.who) === e.id);
      if (ks.length === 0) return na(u, 'no-knowledge');
      const questions: QuestionDraft[] = [];
      for (const k of ks) {
        if (k.learnedAt || ctx.isManuscript(k.learnedIn.doc)) continue;
        questions.push({
          kind: 'intent',
          target: { locator: k.learnedIn },
          question: `${e.name}${josa(e.name, '은/는')} ‘${k.fact}’${josa(k.fact, '을/를')} 어떻게 알게 됐나요? 원고에 알게 되는 장면이 없어요.`,
          options: ['화면 밖에서 알게 됐어요(그대로 둠)', '알게 되는 장면을 쓸 예정', '원래 알던 거예요'],
          reason: '인물이 아는 사실에 습득 장면·경로가 기록돼 있지 않아요.',
          raisedBy: 'knowledge.learn-source-missing',
          evidence: [k.learnedIn],
          answerForm: 'choice',
        });
      }
      return checked(u, obsDeps(ctx, [e, ...ks]), [], questions);
    });
  },
};

const relearn: CheckSpec = {
  id: 'knowledge.relearn',
  evaluate(ctx) {
    const gate = ctx.gate();
    const results = gate.relearn();
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const learnedHere = ctx.knowledge.filter((k) => k.learnedAt && ctx.sceneOfLoc(k.learnedIn) === s.key);
      if (learnedHere.length === 0) return na(u, 'no-learning');
      const deps = obsDeps(ctx, [...learnedHere, ...ctx.facts.filter((f) => f.predicate.trim() === '앎')]);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const mine = results.filter((r) => learnedHere.includes(r.knowledge));
      const m = empty();
      for (const r of mine) {
        merge(m, mapVerdict(ctx, 'knowledge.relearn', r.verdict, {
          title: `이미 아는 것을 처음 알게 된 듯 반응해요: ${ctx.label(r.knowledge.who)}`,
          lead: `“${r.fact.evidence[0]?.quote ?? r.fact.value}”에서 이미 알았는데 “${r.knowledge.learnedIn.quote}”에서 처음 아는 것처럼 나와요.`,
          at: r.knowledge.learnedIn,
          evidence: [...r.fact.evidence, r.knowledge.learnedIn],
          refs: [r.knowledge.id, r.fact.id],
          involved: [r.knowledge, r.fact],
          base: '주의',
        }));
      }
      return outcome(u, deps, m);
    });
  },
};

const exportLeak: CheckSpec = {
  id: 'knowledge.export-leak',
  async evaluate(ctx) {
    const u: CoverageUnit = { type: 'work', id: 'work' };
    let files: string[] = [];
    try {
      files = (await fs.readdir(ctx.ws.abs(REVIEW_DIR))).filter((f) => f.endsWith('.json')).sort();
    } catch {
      files = [];
    }
    const findings: FindingDraft[] = [];
    const seen: string[] = [];
    for (const f of files) {
      let vm;
      try {
        vm = ViewModelSchema.safeParse(JSON.parse(await fs.readFile(ctx.ws.abs(`${REVIEW_DIR}/${f}`), 'utf8')));
      } catch {
        continue;
      }
      if (!vm.success || vm.data.project.revealedThrough === undefined) continue;
      const limit = vm.data.project.revealedThrough;
      seen.push(`${f}:${limit}`);
      const leaks: string[] = [];
      for (const e of vm.data.entities) if (e.firstChapter !== undefined && e.firstChapter > limit) leaks.push(`인물·대상 ‘${e.name}’(${e.firstChapter}화 첫 등장)`);
      for (const e of vm.data.events) if (e.chapter !== undefined && e.chapter > limit) leaks.push(`사건 ‘${e.title}’(${e.chapter}화)`);
      for (const c of vm.data.chapters) if (c.no > limit) leaks.push(`${c.no}화 카드`);
      for (const p of vm.data.promises) if (typeof p.payoff === 'number' && p.payoff > limit) leaks.push(`복선 회수 ‘${p.title}’(${p.payoff}화)`);
      for (const r of vm.data.relations) if (typeof r.validFrom === 'number' && r.validFrom > limit) leaks.push(`관계 ‘${r.label}’(${r.validFrom}화부터)`);
      if (leaks.length > 0) {
        findings.push({
          severity: '오류',
          title: `독자용 내보내기(${f})에 ${limit}화 뒤의 정보가 들어 있어요`,
          why: `${leaks.slice(0, 5).join(', ')}${leaks.length > 5 ? ` 외 ${leaks.length - 5}건` : ''}.`,
          evidence: [],
          fixOptions: ['독자용 내보내기를 다시 만들기'],
        });
      }
    }
    if (seen.length === 0) return [na(u, 'no-reader-export')];
    return [checked(u, { exports: seen }, findings)];
  },
};

export const KNOWLEDGE_CHECKS: CheckSpec[] = [readerEarlyReveal, povLeak, rumorVsFact, learnSourceMissing, relearn, exportLeak];
