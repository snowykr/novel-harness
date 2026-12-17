/**
 * 판(모델 판단) 검사의 영수증. structure-and-review-axes §3.2: 판 셀은 인용 대조를 통과한 판단 영수증이 있어야 checked.
 * 영수증이 없거나 셀 입력이 바뀌었으면 skipped(needs-model-judgment). 조용히 통과시키지 않는다.
 */
import { z } from 'zod';
import { NhError } from '../core/errors.js';
import { readJsonOr, withLock, writeJson } from '../core/fsx.js';
import { stableHash } from '../core/hash.js';
import { makeLocator, verifyQuote } from '../core/locator.js';
import { loadRegistry, readSource } from '../core/sources.js';
import {
  CoverageUnitSchema,
  EvidenceInputSchema,
  LocatorSchema,
  QuestionKindSchema,
  type CoverageUnit,
  type Locator,
} from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';
import { CHECK_BY_ID } from './catalog.js';
import type { CheckContext } from './context.js';
import type { CellOutcome, CheckSpec } from './types.js';
import { checked, na, skipped } from './util.js';

export const JUDGMENTS_PATH = `${NH_PATHS.receipts}/judgments.json`;

export const JudgmentSchema = z.object({
  checkId: z.string(),
  checkVersion: z.string(),
  unit: CoverageUnitSchema,
  /** 판단 당시 셀 입력 지문. 지금 입력과 다르면 영수증을 쓰지 않는다. */
  depsHash: z.string(),
  verdict: z.enum(['pass', 'finding', 'question']),
  severity: z.enum(['오류', '주의', '참고']).optional(),
  title: z.string().optional(),
  why: z.string().optional(),
  evidence: z.array(LocatorSchema).min(1),
  question: z.object({ text: z.string().min(1), options: z.array(z.string()).default([]), kind: QuestionKindSchema.optional() }).optional(),
  submittedBy: z.string(),
  ts: z.string(),
});
export type Judgment = z.infer<typeof JudgmentSchema>;

const JudgmentFileSchema = z.object({ version: z.literal(1), judgments: z.array(JudgmentSchema) });

export async function loadJudgments(ws: Workspace): Promise<Judgment[]> {
  const raw = await readJsonOr<unknown>(ws.abs(JUDGMENTS_PATH), null);
  if (raw === null) return [];
  const parsed = JudgmentFileSchema.safeParse(raw);
  return parsed.success ? parsed.data.judgments : [];
}

export interface JudgmentUnit {
  unit: CoverageUnit;
  /** 셀 입력(원문 version·관찰 지문). */
  deps: unknown;
  /** 적용 조건 함수가 거짓이면 조건 코드. */
  notApplicable?: string;
  /** 입력이 없거나 앞 단계가 막혀 판단할 수 없으면 skipped 사유. */
  skip?: string;
}

/** 판 검사 id → 단위 목록 함수(제출 시 셀 입력 지문을 다시 계산한다). */
export const JUDGMENT_UNITS = new Map<string, (ctx: CheckContext) => JudgmentUnit[]>();

function sameUnit(a: CoverageUnit, b: CoverageUnit): boolean {
  return a.type === b.type && a.id === b.id;
}

/** 판 검사를 만든다. 영수증이 있으면 그 판단을, 없으면 skipped(needs-model-judgment). */
export function judgmentCheck(id: string, units: (ctx: CheckContext) => JudgmentUnit[]): CheckSpec {
  JUDGMENT_UNITS.set(id, units);
  const def = CHECK_BY_ID.get(id)!;
  return {
    id,
    evaluate(ctx): CellOutcome[] {
      return units(ctx).map((u) => {
        if (u.notApplicable) return na(u.unit, u.notApplicable, u.deps);
        if (u.skip) return skipped(u.unit, u.skip, u.deps);
        const depsHash = stableHash(u.deps);
        const j = ctx.judgments.find((x) => x.checkId === id && x.checkVersion === def.version && sameUnit(x.unit, u.unit) && x.depsHash === depsHash);
        if (!j) return skipped(u.unit, 'needs-model-judgment', u.deps);
        const deps = { input: u.deps, judgment: stableHash(j) };
        if (j.verdict === 'pass') return checked(u.unit, deps, [], [], '모델 판단');
        if (j.verdict === 'finding') {
          return checked(u.unit, deps, [{
            severity: j.severity ?? def.defaultSeverity ?? '참고',
            title: j.title ?? def.title,
            why: j.why ?? '모델 판단 영수증에 따른 지적이에요.',
            evidence: j.evidence,
            ...(j.evidence[0]?.chapter ? { chapter: j.evidence[0].chapter } : {}),
          }]);
        }
        const q = j.question;
        return checked(u.unit, deps, [], [{
          kind: q?.kind ?? (def.questionKind as never) ?? 'intent',
          target: { locator: j.evidence[0]! },
          question: q?.text ?? j.title ?? def.title,
          options: q?.options ?? [],
          reason: j.why ?? `${def.title} — 모델 판단으로 작가 확인이 필요해요.`,
          raisedBy: id,
          evidence: j.evidence,
        }]);
      });
    },
  };
}

export const JudgmentSubmitSchema = z.object({
  checkId: z.string(),
  unit: CoverageUnitSchema,
  verdict: z.enum(['pass', 'finding', 'question']),
  evidence: z.array(EvidenceInputSchema).min(1),
  severity: z.enum(['오류', '주의', '참고']).optional(),
  title: z.string().optional(),
  why: z.string().optional(),
  question: z.object({ text: z.string().min(1), options: z.array(z.string()).default([]) }).optional(),
  submittedBy: z.string().min(1),
});
export type JudgmentSubmit = z.infer<typeof JudgmentSubmitSchema>;

/** 판단 영수증을 받는다. 인용은 원문과 글자 그대로 대조하고, 셀 입력 지문을 지금 기준으로 묶는다. */
export async function submitJudgment(ws: Workspace, input: JudgmentSubmit, ctx: CheckContext): Promise<Judgment> {
  const def = CHECK_BY_ID.get(input.checkId);
  const unitsFn = JUDGMENT_UNITS.get(input.checkId);
  if (!def || !unitsFn) {
    throw new NhError('not-judgment-check', `모델 판단으로 채우는 검사가 아니에요: ${input.checkId}`);
  }
  const u = unitsFn(ctx).find((x) => sameUnit(x.unit, input.unit));
  if (!u) throw new NhError('unit-not-found', `이 검사에 그런 칸이 없어요: ${input.unit.type} ${input.unit.id}`);
  if (u.notApplicable || u.skip) throw new NhError('unit-not-open', `이 칸은 지금 판단할 수 없어요(${u.notApplicable ?? u.skip}).`);
  if (input.verdict === 'finding' && !input.why) throw new NhError('why-missing', '지적이면 왜 문제인지(why)를 적어 주세요.');
  if (input.verdict === 'question' && !input.question) throw new NhError('question-missing', '질문이면 질문 문장(question.text)을 적어 주세요.');
  const reg = await loadRegistry(ws);
  const evidence: Locator[] = [];
  const failures: { doc: string; quote: string; reason: string; closest?: string }[] = [];
  for (const ev of input.evidence) {
    try {
      const src = await readSource(ws, ev.doc, reg);
      const v = verifyQuote(src.text, ev.quote, ev.paragraph !== undefined ? { paragraph: ev.paragraph } : undefined);
      if (!v.ok) {
        failures.push({ doc: ev.doc, quote: ev.quote, reason: v.message, ...(v.closest ? { closest: v.closest } : {}) });
        continue;
      }
      evidence.push(makeLocator({ doc: src.meta.id, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v }));
    } catch (err) {
      failures.push({ doc: ev.doc, quote: ev.quote, reason: (err as Error).message });
    }
  }
  if (failures.length > 0) {
    throw new NhError('quote-failed', `판단 근거 인용 ${failures.length}개가 원문과 맞지 않아요. 원문에서 글자 그대로 인용해 주세요.`, { failures });
  }
  const j: Judgment = JudgmentSchema.parse({
    checkId: def.id,
    checkVersion: def.version,
    unit: input.unit,
    depsHash: stableHash(u.deps),
    verdict: input.verdict,
    ...(input.severity ? { severity: input.severity } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.why ? { why: input.why } : {}),
    evidence,
    ...(input.question ? { question: input.question } : {}),
    submittedBy: input.submittedBy,
    ts: new Date().toISOString(),
  });
  await withLock(ws.abs(NH_PATHS.lock), async () => {
    const list = (await loadJudgments(ws)).filter((x) => !(x.checkId === j.checkId && sameUnit(x.unit, j.unit)));
    list.push(j);
    await writeJson(ws.abs(JUDGMENTS_PATH), { version: 1, judgments: list });
  });
  return j;
}
