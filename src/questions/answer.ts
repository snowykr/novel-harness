/**
 * 작가 답 기록(question-loop.md §3.4, §6).
 * 에이전트는 답을 지어낼 수 없다: 작가의 답 원문(userQuote)과 에이전트가 되읽어 준 해석 확인 문장(confirmText)을
 * 받아 결정 1건(op=answer, 작품 기준값은 op=setting)을 원장에 쓴다. 승인 증거는 작가 입력 턴 기록과 대조한 인용(hook-turn)이고,
 * 그게 없으면 도구가 요청한 승인 창(approval_mode=prompt)뿐이라 'mcp-approval'(requested-not-observed)로 남긴다.
 * 문서 반영은 reflect.ts가 따로 미리보기 → 승인으로 한다.
 */
import path from 'node:path';
import { z } from 'zod';
import { NhError } from '../core/errors.js';
import { sha256, stableHash } from '../core/hash.js';
import { harnessVersionChain, readDecisions, recordDecision, toolApproval, type Approval } from '../core/ledger.js';
import { verifyQuote } from '../core/locator.js';
import { loadQuestions } from '../core/questions-file.js';
import { currentVersion, loadRegistry, readSource } from '../core/sources.js';
import { WORK_SETTING_UNITS, WorkSettingKeySchema, type Question, type SoftTarget, type TimingRow, type WorkSettingKey } from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import { turnEvidence } from '../hooks/turns.js';
import { currentChapterOf, findQuestion, mutateQuestions, shortText } from './common.js';
import { formatSettingValue, loadWorkSettings, SETTING_NAMES } from './settings.js';

const WindowSchema = z.object({ from: z.number().int().positive(), to: z.number().int().positive() });

/** 구조화한 해석. `text`는 작가에게 되읽어 준 한국어 해석 한 줄. */
export const InterpretationSchema = z.object({
  action: z.enum(['answer', 'defer', 'dismiss']).default('answer').describe('answer(답) | defer(나중에) | dismiss(묻지 마)'),
  text: z.string().min(1).describe('작가에게 되읽어 준 해석 한 줄(한국어) / Interpretation read back to the author'),
  choice: z.number().int().positive().optional().describe('고른 선택지 번호(1부터) / Chosen option (1-based)'),
  value: z.number().optional().describe('숫자 답(작품 기준값 등) / Numeric answer'),
  window: WindowSchema.optional().describe('회수 계획 화 범위 / Payoff plan window'),
  plan: z.enum(['window', 'unknown', 'bait']).optional().describe('복선: window(화 범위) | unknown(아직 모름) | bait(미끼)'),
  useRecommendation: z.boolean().optional().describe('추천대로 / Accept the recommendation'),
  keepCurrent: z.boolean().optional().describe('작품 기준값 재확인에서 지금 값 유지 / Keep current confirmed value'),
  settings: z
    .array(z.object({
      key: WorkSettingKeySchema,
      value: z.number().optional().describe('작가가 고친 값 / Edited value'),
      keepCurrent: z.boolean().optional().describe('지금 확인값 유지 / Keep current confirmed value'),
      useRecommendation: z.boolean().optional().describe('이 줄은 추천대로 / Accept this row'),
    }))
    .optional()
    .describe("'진행 기준' 표에서 줄별 답. useRecommendation=true와 함께 주면 나머지 줄은 추천대로 / Per-row answers for the bundled work-settings question"),
  resurfaceAt: z.number().int().positive().optional().describe('나중에: 다시 물을 화 / Resurface chapter for defer'),
  label: z.string().optional().describe('반영 문장 앞머리(예: 별칭, 호칭) / Reflection label override'),
  reflect: z.object({ doc: z.string().min(1), section: z.string().optional() }).optional().describe('반영할 문서·제목(선택) / Reflection target override'),
});
export type Interpretation = z.infer<typeof InterpretationSchema>;

export interface AnswerEntry {
  questionId: string | number;
  interpretation: Interpretation;
}

export interface AnswerInput {
  entries: AnswerEntry[];
  /** 작가의 답 메시지 원문 그대로. */
  userQuote: string;
  /** 에이전트가 보여 준 해석 확인 문장('이렇게 기록할게요: … 맞나요?'). */
  confirmText: string;
  /** 작가의 확인 답(예: '맞아'). */
  confirmQuote?: string;
  client?: { name: string; version: string } | null;
  tool?: string;
}

export interface AnswerOutcome {
  questionId: string;
  displayNo?: number;
  status: 'recorded' | 'deferred' | 'dismissed' | 'clarify' | 'stale' | 'error';
  message: string;
  decisionId?: string;
}

interface TimingPick {
  row: TimingRow;
  value: number;
}

/**
 * '진행 기준' 표 답 해석: 줄별 값(settings) > 지금 값 유지 > 추천대로(전체 또는 줄별). 정하지 않은 줄은 표에 남는다.
 * 값이 잘못됐거나 표에 없는 기준을 말했으면 아무것도 기록하지 않고 되묻는다.
 */
export function resolveTimingRows(q: Question, it: Interpretation): { picks: TimingPick[] } | { clarify: string } {
  const rows = (q.settingRows ?? []).filter((r) => !r.decided);
  if (rows.length === 0) return { clarify: '이미 모두 정한 진행 기준이에요.' };
  const unknown = (it.settings ?? []).filter((o) => !rows.some((r) => r.key === o.key));
  if (unknown.length > 0) return { clarify: `${unknown.map((o) => `'${SETTING_NAMES[o.key]}'`).join(', ')}은(는) 이번 표에 없어요. 표의 기준 중에서 골라 주세요.` };
  const acceptAll = it.useRecommendation === true || it.choice === 1;
  const picks: TimingPick[] = [];
  for (const row of rows) {
    const o = it.settings?.find((x) => x.key === row.key);
    let value: number | undefined;
    if (o?.value !== undefined) value = o.value;
    else if ((o?.keepCurrent || (!o && it.keepCurrent)) && row.confirmedValue !== undefined) value = row.confirmedValue;
    else if (rows.length === 1 && !o && it.value !== undefined) value = it.value;
    else if (o || acceptAll) value = row.recommendation.value;
    if (value === undefined) continue;
    const unit = WORK_SETTING_UNITS[row.key];
    if (((unit === '화' || unit === '회') && (!Number.isInteger(value) || value < 1)) || !(value > 0)) {
      return { clarify: `${SETTING_NAMES[row.key]} 값이 올바르지 않아요(${value}). 다시 여쭤볼게요.` };
    }
    picks.push({ row, value });
  }
  if (picks.length === 0) return { clarify: '어느 기준을 어떻게 할지 여쭤볼게요. 추천대로 모두 쓸지, 바꿀 줄과 값을 알려 주세요.' };
  return { picks };
}

function questionLabel(q: Question): string {
  return q.displayNo !== undefined ? `질문 ${q.displayNo}번` : '이 질문';
}

function docName(doc: string): string {
  return `'${path.posix.basename(doc).replace(/\.(md|markdown|txt)$/i, '')}'`;
}

/** 질문을 보여 준 뒤 근거가 바뀌었을 때의 안내(문서 이름만, 경로 없이). */
function staleMessage(label: string, docs: string[]): string {
  return `${label}을 보여 드린 뒤 근거 문서(${[...new Set(docs)].sort().map(docName).join(', ')})가 바뀌었거나 사라졌어요. 기록하지 않았어요. 바뀐 내용으로 질문을 다시 보여 드릴게요.`;
}

/** 해석이 질문과 맞는지 확인. 되물어야 하면 한국어 문장, 괜찮으면 null. */
function clarifyNeeded(q: Question, it: Interpretation): string | null {
  const no = q.displayNo !== undefined ? `질문 ${q.displayNo}번` : '이 질문';
  if (it.choice !== undefined && (q.options.length === 0 || it.choice > q.options.length)) {
    return q.options.length === 0
      ? `${no}은 선택지가 없는 질문이에요. 말로 다시 여쭤볼게요.`
      : `${no}은 선택지가 ${q.options.length}개예요(${q.options.join(' / ')}). 이 질문만 다시 여쭤볼게요.`;
  }
  // 회상 여부는 선택지 번호가 순서 판정을 정한다(1 회상, 2 꿈, 3 현재). 말만 있는 답은 추측하지 않고 되묻는다.
  if (q.kind === 'flashback' && q.options.length > 0 && it.choice === undefined) {
    return `${no}은 ${q.options.join(' / ')} 중에서 골라 주셔야 해요. 다시 여쭤볼게요.`;
  }
  if (q.kind === 'timing') {
    const r = resolveTimingRows(q, it);
    if ('clarify' in r) return `${no}: ${r.clarify}`;
  }
  if (q.kind === 'payoff-plan') {
    const ok = it.window || it.plan === 'unknown' || it.plan === 'bait' || (it.useRecommendation && q.recommendation?.window);
    if (!ok) return `${no}의 회수 계획을 화 범위·아직 모름·미끼 중 하나로 정해 주셔야 해요. 다시 여쭤볼게요.`;
  }
  if (it.window && it.window.from > it.window.to) return `${no}의 화 범위가 거꾸로예요(${it.window.from}~${it.window.to}화). 다시 여쭤볼게요.`;
  return null;
}

/**
 * 작가 답을 기록한다. 항목마다 결정 1건. 되물어야 하는 항목(선택지와 안 맞는 답 등)은 그 항목만 건너뛴다.
 * defer·dismiss 해석은 질문 상태만 바꾼다(결정 없음).
 */
export async function answerQuestions(ws: Workspace, input: AnswerInput): Promise<AnswerOutcome[]> {
  if (!input.userQuote.trim()) throw new NhError('answer-evidence-missing', '작가의 답 원문(userQuote)이 없어 기록할 수 없어요.');
  if (!input.confirmText.trim()) {
    throw new NhError('answer-unconfirmed', '해석 확인 문장(confirmText)이 없어요. "이렇게 기록할게요: … 맞나요?"를 먼저 보여 주고 확인을 받아 주세요.');
  }
  if (input.entries.length === 0) throw new NhError('no-targets', '기록할 답이 없어요.');
  const [file, reg, settings, decisions] = await Promise.all([loadQuestions(ws), loadRegistry(ws), loadWorkSettings(ws), readDecisions(ws)]);
  const chain = harnessVersionChain(decisions);
  const current = currentChapterOf(reg);
  const outcomes: AnswerOutcome[] = [];
  const seen = new Set<string>();
  const updates: ((qs: Question[]) => void)[] = [];
  const now = new Date().toISOString();

  for (const entry of input.entries) {
    const q = findQuestion(file, entry.questionId);
    if (!q) {
      outcomes.push({ questionId: String(entry.questionId), status: 'error', message: `질문을 찾지 못했어요: ${entry.questionId}` });
      continue;
    }
    const base = { questionId: q.id, ...(q.displayNo !== undefined ? { displayNo: q.displayNo } : {}) };
    if (seen.has(q.id)) {
      outcomes.push({ ...base, status: 'error', message: '같은 질문에 답이 두 번 들어왔어요. 하나만 기록했어요.' });
      continue;
    }
    seen.add(q.id);
    const it = InterpretationSchema.parse(entry.interpretation);

    if (it.action === 'defer' || it.action === 'dismiss') {
      if (q.status !== 'open' && q.status !== 'deferred') {
        outcomes.push({ ...base, status: 'error', message: '이미 닫힌 질문이에요.' });
        continue;
      }
      if (it.action === 'defer') {
        let at = it.resurfaceAt;
        if (at !== undefined && at <= current) {
          outcomes.push({ ...base, status: 'clarify', message: `다시 물을 화는 지금 마지막 화(${current}화) 뒤여야 해요.` });
          continue;
        }
        const gap = settings.resurfaceGap?.value;
        if (at === undefined && gap !== undefined) at = current + gap;
        const cap = settings.deferCap?.value;
        updates.push((qs) => {
          const t = qs.find((x) => x.id === q.id)!;
          applyDefer(t, at, now);
        });
        const capped = cap !== undefined && (q.deferCount ?? 0) + 1 >= cap;
        outcomes.push({ ...base, status: 'deferred', message: deferMessage(at, capped) });
      } else {
        // "묻지 마"도 작가 말을 증거로 원장에 남긴다.
        const userEvidence = await turnEvidence(ws, [input.userQuote, ...(input.confirmQuote ? [input.confirmQuote] : [])], q.createdAt);
        try {
          await recordDismissal(ws, q, 'dismiss', toolApproval(input.tool ?? 'nh_answer', userEvidence, {
            client: input.client ?? null,
            userQuote: input.userQuote,
            confirmText: input.confirmText,
            ...(input.confirmQuote ? { confirmQuote: input.confirmQuote } : {}),
          }));
        } catch (err) {
          outcomes.push({ ...base, status: 'error', message: err instanceof Error ? err.message : String(err) });
          continue;
        }
        updates.push((qs) => {
          const t = qs.find((x) => x.id === q.id)!;
          t.status = 'dismissed';
          t.closedBy = 'user';
          t.closedAt = now;
        });
        outcomes.push({ ...base, status: 'dismissed', message: '다시 묻지 않을게요. "질문 N번 다시 물어봐"라고 하면 되살려요.' });
      }
      continue;
    }

    if (q.status === 'dismissed') {
      outcomes.push({ ...base, status: 'error', message: '닫힌 질문이에요. 먼저 다시 열어 주세요.' });
      continue;
    }
    const clarify = clarifyNeeded(q, it);
    if (clarify) {
      outcomes.push({ ...base, status: 'clarify', message: clarify });
      continue;
    }

    // 결정 근거: 작가에게 보여 준 질문 근거(위치의 판본). 그 뒤로 문서가 바뀌었거나 사라졌으면 기록하지 않고 질문을 다시 보여 달라고 한다.
    const shown = [...q.evidence, ...('locator' in q.target ? [q.target.locator] : [])];
    const docVersions: Record<string, string> = {};
    const changed = new Set<string>();
    for (const loc of shown) {
      const v = await currentVersion(ws, loc.doc, reg);
      if (v === null || (v !== loc.version && v !== chain(loc.doc, loc.version))) changed.add(loc.doc);
      else docVersions[loc.doc] = v;
    }
    if (changed.size > 0) {
      outcomes.push({ ...base, status: 'stale', message: staleMessage(questionLabel(q), [...changed]) });
      continue;
    }

    const userEvidence = await turnEvidence(ws, [input.userQuote, ...(input.confirmQuote ? [input.confirmQuote] : [])], q.createdAt);
    const interpretationHash = stableHash(it);
    const approval: Approval = toolApproval(input.tool ?? 'nh_answer', userEvidence, {
      client: input.client ?? null,
      userQuote: input.userQuote,
      userQuoteSha256: sha256(input.userQuote.normalize('NFC')),
      confirmText: input.confirmText,
      ...(input.confirmQuote ? { confirmQuote: input.confirmQuote } : {}),
      interpretationHash,
    });
    const prevDecision = q.status === 'answered' ? q.decisionId ?? undefined : undefined;
    const answer: NonNullable<Question['answer']> = { text: it.text, value: it };
    if (it.choice !== undefined) answer.choice = it.choice;

    try {
      if (q.kind === 'timing') {
        const r = resolveTimingRows(q, it);
        if ('clarify' in r) {
          outcomes.push({ ...base, status: 'clarify', message: r.clarify });
          continue;
        }
        // 기준값마다 표에 보여 준 추천 근거 인용이 지금 문서에 그대로 있어야 한다. 하나라도 바뀌었거나 사라졌으면 아무것도 기록하지 않는다.
        const versions: Record<string, string>[] = [];
        const gone: string[] = [];
        for (const p of r.picks) {
          const v: Record<string, string> = {};
          for (const b of p.row.recommendation.basis) {
            let src: { text: string; version: string } | null = null;
            try {
              src = await readSource(ws, b.doc, reg);
            } catch {
              src = null;
            }
            if (!src || !verifyQuote(src.text, b.quote).ok) gone.push(b.doc);
            else v[b.doc] = src.version;
          }
          versions.push(v);
        }
        if (gone.length > 0) {
          outcomes.push({ ...base, status: 'stale', message: staleMessage(questionLabel(q), gone) });
          continue;
        }
        const decided: { key: WorkSettingKey; value: number; decisionId: string }[] = [];
        for (const [i, p] of r.picks.entries()) {
          const key = p.row.key;
          const unit = WORK_SETTING_UNITS[key];
          const recStatus = p.row.recommendation.value === p.value ? 'confirmed' : 'edited';
          const res = await recordDecision(ws, {
            op: 'setting',
            targets: [key],
            payload: {
              questionId: q.id,
              key,
              value: p.value,
              unit,
              recommendation: { ...p.row.recommendation, status: recStatus },
              ...(p.row.confirmedValue !== undefined ? { previousValue: p.row.confirmedValue } : {}),
              interpretation: it,
            },
            docVersions: versions[i]!,
            approval,
            title: `작품 기준값 확인: ${SETTING_NAMES[key]} ${formatSettingValue(p.value, unit)}`,
          });
          decided.push({ key, value: p.value, decisionId: res.decision.id });
        }
        const remaining = (q.settingRows ?? []).filter((row) => !row.decided && !decided.some((d) => d.key === row.key)).length;
        updates.push((qs) => {
          const t = qs.find((x) => x.id === q.id)!;
          t.settingRows = (t.settingRows ?? []).map((row) => {
            const d = decided.find((x) => x.key === row.key);
            return d ? { ...row, decided: { value: d.value, decisionId: d.decisionId } } : row;
          });
          if (remaining === 0) applyAnswered(t, answer, decided.at(-1)!.decisionId, now);
        });
        const list = decided.map((d) => `${SETTING_NAMES[d.key]} ${formatSettingValue(d.value, WORK_SETTING_UNITS[d.key])}`).join(' · ');
        outcomes.push({
          ...base,
          status: 'recorded',
          decisionId: decided.at(-1)!.decisionId,
          message: `진행 기준 ${decided.length}가지를 기록했어요: ${list}.${remaining > 0 ? ` 아직 정하지 않은 ${remaining}가지는 표에 남겨 둘게요.` : ''}`,
        });
        continue;
      }

      let softTarget: SoftTarget | undefined;
      if (q.kind === 'payoff-plan' && it.plan !== 'unknown' && it.plan !== 'bait') {
        const w = it.window ?? (it.useRecommendation ? q.recommendation?.window : undefined);
        if (w) softTarget = { from: w.from, to: w.to, approx: true, source: it.useRecommendation && !it.window ? 'recommended' : 'author' };
      }
      const res = await recordDecision(ws, {
        op: 'answer',
        targets: [q.id],
        payload: {
          questionId: q.id,
          kind: q.kind,
          target: q.target,
          interpretation: it,
          ...(softTarget ? { softTarget } : {}),
          ...(it.plan === 'bait' ? { promiseState: '미끼' } : {}),
          ...(q.recommendation ? { recommendation: { ...q.recommendation, status: it.useRecommendation ? 'confirmed' : 'superseded' } } : {}),
          ...(prevDecision ? { replaces: prevDecision } : {}),
        },
        docVersions,
        approval,
        title: `작가 답변: ${shortText(q.question, 30)}`,
      });
      updates.push((qs) => {
        const t = qs.find((x) => x.id === q.id)!;
        applyAnswered(t, answer, res.decision.id, now);
        if (t.recommendation && it.useRecommendation) t.recommendation = { ...t.recommendation, status: 'confirmed' };
      });
      outcomes.push({ ...base, status: 'recorded', decisionId: res.decision.id, message: `기록했어요: ${it.text}` });
    } catch (err) {
      outcomes.push({ ...base, status: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (updates.length > 0) {
    await mutateQuestions(ws, (f) => {
      for (const u of updates) u(f.questions);
      return { save: true, result: null };
    });
  }
  return outcomes;
}

function applyAnswered(t: Question, answer: NonNullable<Question['answer']>, decisionId: string, now: string): void {
  t.status = 'answered';
  t.answer = answer;
  t.decisionId = decisionId;
  t.answeredAt = now;
  t.reflection = '미반영';
  delete t.reflectionPending;
}

function applyDefer(t: Question, at: number | undefined, now: string): void {
  t.status = 'deferred';
  t.deferCount = (t.deferCount ?? 0) + 1;
  t.deferredAt = now;
  if (at !== undefined) t.resurfaceAt = at;
  else delete t.resurfaceAt;
}

function deferMessage(at: number | undefined, capped: boolean): string {
  if (capped) return '여러 번 미루셨으니 이제 먼저 묻지 않고 질문함에만 둘게요.';
  return at !== undefined ? `${at}화쯤 다시 물을게요. 그 전에 관련 내용이 새로 나오면 바로 여쭤볼게요.` : '관련 내용이 새로 나오면 다시 여쭤볼게요.';
}

export interface DeferInput {
  questionId: string | number;
  resurfaceAt?: number;
}

/** 질문을 보류한다("나중에"). 다시 물을 화가 없으면 resurfaceGap(확인값 또는 추천 초안)으로 정한다. */
export async function deferQuestion(ws: Workspace, input: DeferInput): Promise<{ question: Question; message: string }> {
  const [reg, settings] = await Promise.all([loadRegistry(ws), loadWorkSettings(ws)]);
  const current = currentChapterOf(reg);
  if (input.resurfaceAt !== undefined && input.resurfaceAt <= current) {
    throw new NhError('bad-resurface', `다시 물을 화는 지금 마지막 화(${current}화) 뒤여야 해요.`);
  }
  return mutateQuestions(ws, (file) => {
    const q = findQuestion(file, input.questionId);
    if (!q) throw new NhError('question-not-found', `질문을 찾지 못했어요: ${input.questionId}`);
    if (q.status !== 'open' && q.status !== 'deferred') throw new NhError('question-closed', '이미 답했거나 닫힌 질문이에요.');
    const gap = settings.resurfaceGap?.value;
    const at = input.resurfaceAt ?? (gap !== undefined ? current + gap : undefined);
    applyDefer(q, at, new Date().toISOString());
    const cap = settings.deferCap?.value;
    const capped = cap !== undefined && (q.deferCount ?? 0) >= cap;
    return { save: true, result: { question: q, message: deferMessage(at, capped) } };
  });
}

/** 닫기·다시 열기를 작가 말 증거와 함께 원장에 남긴다(op=answer, 질문 상태만 바꾸는 답이라 근거 문서 판본은 없다). */
async function recordDismissal(ws: Workspace, q: Question, action: 'dismiss' | 'reopen', approval: Approval): Promise<string> {
  const res = await recordDecision(ws, {
    op: 'answer',
    targets: [q.id],
    payload: { questionId: q.id, kind: q.kind, action },
    docVersions: {},
    approval,
    title: `${action === 'dismiss' ? '질문 닫기' : '질문 다시 열기'}: ${shortText(q.question, 30)}`,
  });
  return res.decision.id;
}

export interface DismissInput {
  questionId: string | number;
  undo?: boolean;
  /** 작가가 "묻지 마"·"다시 물어봐"라고 한 말 원문 그대로. */
  userQuote: string;
  client?: { name: string; version: string } | null;
  tool?: string;
}

/**
 * 질문을 닫는다("묻지 마"). undo면 작가가 닫은 질문을 다시 연다("질문 7번 다시 물어봐").
 * 작가 말 원문(userQuote)을 턴 기록과 대조해 nh_answer와 같은 방식으로 승인 증거를 원장에 남긴 뒤 상태를 바꾼다.
 */
export async function dismissQuestion(ws: Workspace, input: DismissInput): Promise<{ question: Question; message: string; decisionId: string }> {
  if (!input.userQuote.trim()) throw new NhError('answer-evidence-missing', '작가의 말 원문(userQuote)이 없어 질문을 닫거나 다시 열 수 없어요.');
  const before = findQuestion(await loadQuestions(ws), input.questionId);
  if (!before) throw new NhError('question-not-found', `질문을 찾지 못했어요: ${input.questionId}`);
  assertDismissable(before, !!input.undo);
  const userEvidence = await turnEvidence(ws, [input.userQuote], before.createdAt);
  const decisionId = await recordDismissal(ws, before, input.undo ? 'reopen' : 'dismiss', toolApproval(input.tool ?? 'nh_question_dismiss', userEvidence, {
    client: input.client ?? null,
    userQuote: input.userQuote,
    userQuoteSha256: sha256(input.userQuote.normalize('NFC')),
  }));
  return mutateQuestions(ws, (file) => {
    const q = findQuestion(file, before.id)!;
    assertDismissable(q, !!input.undo);
    if (input.undo) {
      q.status = 'open';
      delete q.closedBy;
      delete q.closedAt;
      return { save: true, result: { question: q, decisionId, message: `질문 ${q.displayNo ?? ''}번을 다시 열었어요.` } };
    }
    q.status = 'dismissed';
    q.closedBy = 'user';
    q.closedAt = new Date().toISOString();
    return { save: true, result: { question: q, decisionId, message: '다시 묻지 않을게요. 근거가 새로 생기면 그때 한 번 여쭤볼게요.' } };
  });
}

function assertDismissable(q: Question, undo: boolean): void {
  if (undo) {
    if (q.status !== 'dismissed' || q.closedBy !== 'user') throw new NhError('question-not-dismissed', '작가가 닫은 질문만 다시 열 수 있어요.');
  } else if (q.status !== 'open' && q.status !== 'deferred') {
    throw new NhError('question-closed', '이미 답했거나 닫힌 질문이에요.');
  }
}
