/** style.* 검사(문체 지표, 설명 문단, 피하고 싶은 표현, 문체 가이드[판], 맞춤법[판]). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, Locator } from '../core/types.js';
import { capSeverityForDraft } from '../questions/settings.js';
import type { CheckContext } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft } from './types.js';
import { chapterUnit, checked, locatorFor, mentionLocators, na, obsDeps, skipped } from './util.js';

const DIALOGUE_RE = /^\s*["“'‘「『]/;

function sentences(text: string): string[] {
  return (text.match(/[^.!?…\n]+[.!?…]*["”’]?/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

export interface StyleMetrics {
  avgSentence: number;
  dialogueRatio: number;
}

export function metricsOf(paragraphs: string[]): StyleMetrics | null {
  const ps = paragraphs.filter((p) => p.trim());
  if (ps.length === 0) return null;
  const ss = ps.flatMap(sentences);
  const chars = ss.reduce((a, s) => a + s.replace(/\s+/g, '').length, 0);
  return {
    avgSentence: ss.length ? chars / ss.length : 0,
    dialogueRatio: ps.filter((p) => DIALOGUE_RE.test(p)).length / ps.length,
  };
}

/** 작가가 확정한 문체 견본만 기준이 된다(후보는 모델이 고른 것이라 기준이 아니다). */
function approvedSamples(ctx: CheckContext): CheckContext['styleSamples'] {
  return ctx.styleSamples.filter((s) => s.status === 'confirmed');
}

/** 대사 비율은 문단이 이만큼 있는 견본에서만 범위를 얻는다(한 문단 견본은 0% 아니면 100%다). */
const MIN_RATIO_PARAGRAPHS = 5;

/** 승인 샘플의 인용 문단들. */
function sampleParagraphs(ctx: CheckContext): string[][] {
  return approvedSamples(ctx).map((s) => s.evidence.map((l) => {
    const d = ctx.doc(l.doc);
    const p = d?.paragraphs.find((pp) => pp.no === l.paragraph);
    return p?.text ?? l.quote;
  }));
}

const metrics: CheckSpec = {
  id: 'style.metrics',
  evaluate(ctx) {
    const paras = sampleParagraphs(ctx);
    const samples = paras.map(metricsOf).filter((m): m is StyleMetrics => m !== null);
    const ratioSamples = paras.filter((ps) => ps.filter((p) => p.trim()).length >= MIN_RATIO_PARAGRAPHS).map(metricsOf).filter((m): m is StyleMetrics => m !== null);
    const approved = approvedSamples(ctx);
    return ctx.chapters.map((ch): CellOutcome => {
      const u = chapterUnit(ch.no);
      if (ch.unreadable) return skipped(u, 'unreadable');
      if (samples.length === 0) return na(u, 'no-style-sample');
      const m = metricsOf(ch.doc.paragraphs.map((p) => p.text));
      const deps = { version: ch.doc.version, samples: obsDeps(ctx, approved) };
      if (!m) return checked(u, deps, [], [], '본문 없음');
      // 승인 샘플들의 범위(최소~최대) 밖이면 알린다. 고정 기준 없이 샘플에서 범위를 얻는다.
      const out: string[] = [];
      const range = (from: StyleMetrics[], k: keyof StyleMetrics) => [Math.min(...from.map((s) => s[k])), Math.max(...from.map((s) => s[k]))] as const;
      const [sl, sh] = range(samples, 'avgSentence');
      if (m.avgSentence < sl || m.avgSentence > sh) out.push(`평균 문장 길이 ${m.avgSentence.toFixed(0)}자(샘플 ${sl.toFixed(0)}~${sh.toFixed(0)}자)`);
      const [dl, dh] = ratioSamples.length > 1 ? range(ratioSamples, 'dialogueRatio') : [0, 1];
      if (ratioSamples.length > 1 && (m.dialogueRatio < dl || m.dialogueRatio > dh)) out.push(`대사 문단 비율 ${(m.dialogueRatio * 100).toFixed(0)}%(샘플 ${(dl * 100).toFixed(0)}~${(dh * 100).toFixed(0)}%)`);
      if (out.length === 0) return checked(u, deps);
      return checked(u, deps, [{
        severity: '참고',
        title: `${ch.no}화 문체 지표가 승인 샘플과 달라요`,
        why: out.join(', '),
        evidence: approved.flatMap((s) => s.evidence).slice(0, 2),
        chapter: ch.no,
      }]);
    });
  },
};

const expositionBlock: CheckSpec = {
  id: 'style.exposition-block',
  evaluate(ctx) {
    const s = ctx.setting('expositionChars');
    return ctx.scenes().map((sc): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: sc.key };
      const ch = ctx.chapters.find((c) => c.no === sc.chapter)!;
      if (ch.unreadable) return skipped(u, 'unreadable');
      const deps = { text: sc.text, setting: s };
      if (s.value === undefined) return skipped(u, 'answer-pending', deps);
      const findings: FindingDraft[] = [];
      let run: typeof sc.paragraphs = [];
      const flush = () => {
        const chars = run.reduce((a, p) => a + p.text.replace(/\s+/g, '').length, 0);
        if (run.length > 0 && chars > s.value!) {
          const first = run[0]!;
          const quote = first.text.match(/^[^.!?…]+[.!?…]?/)?.[0]?.trim() ?? first.text.trim();
          const loc = locatorFor(ctx, ch.docId, quote, first.no);
          findings.push({
            severity: capSeverityForDraft('참고', s.status === 'draft'),
            title: `${sc.chapter}화에 설명 문단이 길게 이어져요`,
            why: `대사 없이 ${run.length}문단, ${chars.toLocaleString('ko-KR')}자가 이어져요(기준 ${s.value}자${s.status === 'draft' ? ', 추천값' : ''}).`,
            evidence: loc ? [loc] : [],
            chapter: sc.chapter,
          });
        }
        run = [];
      };
      for (const p of sc.paragraphs) {
        if (DIALOGUE_RE.test(p.text) || /["“”]/.test(p.text)) flush();
        else run.push(p);
      }
      flush();
      return checked(u, deps, findings);
    });
  },
};

/** 피하고 싶은 표현: 사실 predicate=‘금지 표현’(또는 ‘피할 표현’), value=표현. */
const BANNED_PRED_RE = /^(?:금지\s*표현|피할\s*표현|피하고\s*싶은\s*표현|상투구)$/;

const bannedPhrase: CheckSpec = {
  id: 'style.banned-phrase',
  evaluate(ctx) {
    const banned = ctx.facts.filter((f) => BANNED_PRED_RE.test(f.predicate.trim()) && f.value.trim());
    return ctx.chapters.map((ch): CellOutcome => {
      const u = chapterUnit(ch.no);
      if (banned.length === 0) return na(u, 'no-banned-list');
      if (ch.unreadable) return skipped(u, 'unreadable');
      const findings: FindingDraft[] = [];
      for (const b of banned) {
        const hits: Locator[] = mentionLocators(ctx, ch.docId, b.value.trim()).map((m) => m.loc);
        if (hits.length === 0) continue;
        findings.push({
          severity: '참고',
          title: `피하고 싶은 표현 ‘${b.value.trim()}’${josa(b.value.trim(), '이/가')} ${ch.no}화에 ${hits.length}번 나와요`,
          why: `문체 설정에 피하고 싶은 표현으로 적혀 있어요.`,
          evidence: [...hits.slice(0, 5), ...b.evidence],
          refs: [b.id],
          chapter: ch.no,
        });
      }
      return checked(u, { version: ch.doc.version, banned: obsDeps(ctx, banned) }, findings);
    });
  },
};

const guide = judgmentCheck('style.guide', (ctx) => {
  const guides = ctx.registry.docs.filter((d) => d.kind === '설정집' && /문체/.test(d.path ?? d.title ?? d.id));
  return ctx.chapters.map((ch) => ({
    unit: chapterUnit(ch.no),
    deps: { version: ch.doc.version ?? null, guides: guides.map((g) => [g.id, ctx.doc(g.id)?.version ?? null]) },
    ...(guides.length === 0 ? { notApplicable: 'no-style-guide' } : ch.unreadable ? { skip: 'unreadable' } : {}),
  }));
});

/** 맞춤법·띄어쓰기: 외부 검사기 없이 모델이 원문을 읽고 오류 후보를 낸다(인용 대조 통과한 것만 지적). */
const spelling = judgmentCheck('style.spelling', (ctx) =>
  ctx.chapters.map((ch) => ({
    unit: chapterUnit(ch.no),
    deps: { version: ch.doc.version ?? null },
    ...(ch.unreadable ? { skip: 'unreadable' } : {}),
  })),
);

export const STYLE_CHECKS: CheckSpec[] = [metrics, expositionBlock, bannedPhrase, guide, spelling];
