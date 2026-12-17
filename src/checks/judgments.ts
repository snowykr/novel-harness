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
  type EvidenceInput,
  type Locator,
} from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';
import { CHECK_BY_ID } from './catalog.js';
import type { CheckContext } from './context.js';
import type { CellOutcome, CheckSpec } from './types.js';
import { checked, na, skipped } from './util.js';

export const JUDGMENTS_PATH = NH_PATHS.judgments;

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
  /** 한 칸에 지적이 여럿일 때(예: 맞춤법 오류 후보마다 하나). 항목마다 인용 대조를 통과한 근거가 있다. */
  items: z.array(z.object({
    evidence: z.array(LocatorSchema).min(1),
    title: z.string().optional(),
    why: z.string().min(1),
    suggestion: z.string().optional(),
    severity: z.enum(['주의', '참고']).optional(),
  })).optional(),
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

/** 칸의 지금 입력에 맞는 판단 영수증(검사 버전·단위·입력 지문이 모두 같아야 함). 없으면 판단 대기. */
export function currentReceipt(ctx: CheckContext, checkId: string, u: JudgmentUnit): Judgment | undefined {
  const def = CHECK_BY_ID.get(checkId)!;
  const depsHash = stableHash(u.deps);
  return ctx.judgments.find((x) => x.checkId === checkId && x.checkVersion === def.version && sameUnit(x.unit, u.unit) && x.depsHash === depsHash);
}

/**
 * 판단 지적의 등급 상한. 모델 판단은 확정 근거끼리의 충돌(오류)이 아니므로 `주의`를 넘지 않는다
 * (structure-and-review-axes §2.1 등급 정의).
 */
export const JUDGMENT_SEVERITY_CAP = '주의' as const;

export function capJudgmentSeverity(s: '오류' | '주의' | '참고'): '주의' | '참고' {
  return s === '참고' ? '참고' : JUDGMENT_SEVERITY_CAP;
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
        const j = currentReceipt(ctx, id, u);
        if (!j) return skipped(u.unit, 'needs-model-judgment', u.deps);
        const deps = { input: u.deps, judgment: stableHash(j) };
        if (j.verdict === 'pass') return checked(u.unit, deps, [], [], '모델 판단');
        if (j.verdict === 'finding') {
          const base = def.defaultSeverity ?? '참고';
          const list = j.items?.length
            ? j.items.map((it) => ({ severity: it.severity ?? j.severity ?? base, title: it.title ?? j.title ?? def.title, why: it.why, evidence: it.evidence, suggestion: it.suggestion }))
            : [{ severity: j.severity ?? base, title: j.title ?? def.title, why: j.why ?? 'AI가 원문을 읽고 판단한 지적이에요.', evidence: j.evidence, suggestion: undefined }];
          return checked(u.unit, deps, list.map((f) => ({
            severity: capJudgmentSeverity(f.severity),
            title: f.title,
            why: f.why,
            evidence: f.evidence,
            ...(f.suggestion ? { fixOptions: [`‘${f.suggestion}’(으)로 고치기`] } : {}),
            ...(f.evidence[0]?.chapter ? { chapter: f.evidence[0].chapter } : {}),
          })));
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

/** 지적 한 건(판단 영수증 안). 근거 인용이 없으면 지적도 없다. */
export const JudgmentFindingInputSchema = z.object({
  evidence: z.array(EvidenceInputSchema).min(1),
  title: z.string().optional(),
  why: z.string().min(1),
  suggestion: z.string().optional(),
  severity: z.enum(['주의', '참고']).optional(),
});

export const JudgmentSubmitSchema = z.object({
  checkId: z.string(),
  unit: CoverageUnitSchema,
  verdict: z.enum(['pass', 'finding', 'question']),
  evidence: z.array(EvidenceInputSchema).min(1),
  severity: z.enum(['주의', '참고']).optional(),
  title: z.string().optional(),
  why: z.string().optional(),
  findings: z.array(JudgmentFindingInputSchema).optional(),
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
  if (input.verdict === 'finding' && !input.why && !input.findings?.length) throw new NhError('why-missing', '지적이면 왜 문제인지(why)를 적어 주세요.');
  if (input.verdict !== 'finding' && input.findings?.length) throw new NhError('findings-unexpected', '지적 항목(findings)은 판단이 지적(finding)일 때만 낼 수 있어요.');
  if (input.verdict === 'question' && !input.question) throw new NhError('question-missing', '질문이면 질문 문장(question.text)을 적어 주세요.');
  const reg = await loadRegistry(ws);
  const failures: { doc: string; quote: string; reason: string; closest?: string }[] = [];
  const verifyAll = async (list: EvidenceInput[]): Promise<Locator[]> => {
    const out: Locator[] = [];
    for (const ev of list) {
      try {
        const src = await readSource(ws, ev.doc, reg);
        const v = verifyQuote(src.text, ev.quote, ev.paragraph !== undefined ? { paragraph: ev.paragraph } : undefined);
        if (!v.ok) {
          failures.push({ doc: ev.doc, quote: ev.quote, reason: v.message, ...(v.closest ? { closest: v.closest } : {}) });
          continue;
        }
        out.push(makeLocator({ doc: src.meta.id, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v }));
      } catch (err) {
        failures.push({ doc: ev.doc, quote: ev.quote, reason: (err as Error).message });
      }
    }
    return out;
  };
  const evidence = await verifyAll(input.evidence);
  const items: NonNullable<Judgment['items']> = [];
  for (const f of input.findings ?? []) {
    items.push({
      evidence: await verifyAll(f.evidence),
      why: f.why,
      ...(f.title ? { title: f.title } : {}),
      ...(f.suggestion ? { suggestion: f.suggestion } : {}),
      ...(f.severity ? { severity: f.severity } : {}),
    });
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
    ...(items.length ? { items } : {}),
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
