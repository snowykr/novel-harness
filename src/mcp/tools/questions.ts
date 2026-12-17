import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadQuestions } from '../../core/questions-file.js';
import { QuestionStatusSchema, type Question } from '../../core/types.js';
import { InterpretationSchema, answerQuestions, deferQuestion, dismissQuestion } from '../../questions/answer.js';
import { MODEL_CRITERIA, nextBundles } from '../../questions/bundle.js';
import { comparePriority, placeLabel, primaryLocator, shortText, STATUS_KO } from '../../questions/common.js';
import { expireQuestions } from '../../questions/raise.js';
import { ackReflection, applyReflections, previewReflections } from '../../questions/reflect.js';
import { formatSettingValue, recommendSettings, SETTING_NAMES, submitRecommendation } from '../../questions/settings.js';
import { raiseTimingQuestions, timingTableLines } from '../../questions/timing.js';
import { hooksOffNotice } from '../../core/status.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const questionRef = z.union([z.string().min(1), z.number().int().positive()]).describe('질문 id(Q-0003) 또는 질문 번호(7) / Question id or display number');

function listRow(q: Question) {
  const loc = primaryLocator(q);
  return {
    no: q.displayNo,
    id: q.id,
    status: STATUS_KO[q.status],
    kind: q.kind,
    question: q.question,
    options: q.options,
    ...(loc ? { evidence: `${placeLabel(loc)} “${shortText(loc.quote, 60)}”` } : {}),
    ...(q.recommendation ? { recommendation: q.recommendation } : {}),
    ...(q.settingRows
      ? {
          settingTable: timingTableLines(q).join('\n'),
          settings: q.settingRows.map((r) => ({
            key: r.key,
            name: SETTING_NAMES[r.key],
            recommended: r.recommendation.value,
            reason: r.recommendation.reason,
            ...(r.confirmedValue !== undefined ? { current: r.confirmedValue } : {}),
            ...(r.decided ? { decided: r.decided.value } : {}),
          })),
        }
      : {}),
    ...(q.createdAt ? { askedAt: q.createdAt } : {}),
    ...(q.resurfaceAt !== undefined ? { resurfaceAt: q.resurfaceAt } : {}),
    ...(q.answer ? { answer: q.answer.text } : {}),
    ...(q.reflection ? { reflection: q.reflection } : {}),
    ...(q.closedBy ? { closedBy: q.closedBy === 'user' ? '작가가 닫음' : '근거가 사라짐' } : {}),
  };
}

/** 작가에게 보일 문서 이름(경로 대신 이름만). */
function docName(doc: string, title?: string): string {
  return title ?? doc.split('/').at(-1)!.replace(/\.(md|markdown|txt)$/i, '');
}

/** 미리보기 줄에서 숨은 위치 표시를 뺀다. */
function stripMarker(line: string): string {
  return line.replace(/\s*<!--\s*nh:[0-9a-z]+\s*-->\s*$/, '');
}

function clientOf(server: McpServer) {
  const c = server.server.getClientVersion();
  return c ? { name: c.name, version: c.version } : null;
}

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_questions_list',
    {
      title: '질문함 보기 / List questions',
      description:
        '질문함(열림·보류·답함·닫힘)을 우선순위 순으로 보여 준다. 근거가 사라진 질문은 정리하고, 다시 물을 때가 된 보류 질문은 연다. ' +
        '/ List the question inbox in priority order (expires questions whose evidence vanished, resurfaces due deferred ones).',
      inputSchema: {
        workspace: workspaceArg,
        status: z.enum(['open', 'deferred', 'answered', 'dismissed', 'all']).optional().describe('상태 필터(기본: 열림+보류) / Status filter (default open+deferred)'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, status }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const exp = await expireQuestions(ws);
      const file = await loadQuestions(ws);
      const wanted = status === 'all' ? null : status ? [QuestionStatusSchema.parse(status)] : ['open', 'deferred'];
      const rows = file.questions.filter((q) => !wanted || wanted.includes(q.status)).sort(comparePriority).map(listRow);
      const counts = { open: 0, deferred: 0, answered: 0, dismissed: 0 };
      for (const q of file.questions) counts[q.status] += 1;
      const pendingDocs = file.questions.filter((q) => q.reflection === 'Docs에 반영 대기').length;
      const recheck = file.questions.filter((q) => q.reflection === '재확인 필요').length;
      const parts = [`열린 질문 ${counts.open}개, 보류 ${counts.deferred}개, 답함 ${counts.answered}개`];
      if (pendingDocs > 0) parts.push(`Docs에 반영 대기 ${pendingDocs}건(반영 미리보기에서 저장된 편집 계획을 다시 볼 수 있어요)`);
      if (recheck > 0) parts.push(`재확인 필요 ${recheck}건`);
      if (exp.expired.length > 0) parts.push(`근거가 사라져 닫은 질문 ${exp.expired.length}개`);
      return okResult(`${parts.join(', ')}이에요.`, { counts, questions: rows, expired: exp.expired.map((q) => q.id), resurfaced: exp.resurfaced.map((q) => q.id) });
    }),
  );

  server.registerTool(
    'nh_questions_next',
    {
      title: '이번 턴 질문 묶음 / Next question bundles',
      description:
        '이번 응답에 보여 줄 질문을 최대 3묶음(묶음당 4개)으로 정한다. 묶음 기준은 응답할 때 AI가 고른다: ' +
        'same-evidence(같은 인용) > dependency-chain(의존) > same-scene(같은 화) > same-entity(같은 대상) > same-axis(같은 축) > impact(판정 영향) · same-setting(작품 기준값). ' +
        'criterion 하나만 주면 core가 그 기준으로 묶고, bundles로 직접 짜도 된다. 가드레일(G1–G7)을 어긴 묶음은 core가 대체 묶음으로 바꾸고 이유를 남긴다. ' +
        '결과의 text(번호 붙은 한국어 질문)를 그대로 작가에게 보여 주고, numbers로 "1번", "2-1번" 답을 질문 id에 대응시킨다. ' +
        '/ Pick up to 3 bundles (≤4 questions each) for this turn. Model chooses the bundling criterion; core enforces guardrails and falls back deterministically.',
      inputSchema: {
        workspace: workspaceArg,
        criterion: z.enum(MODEL_CRITERIA).optional().describe('묶음 기준 / Bundling criterion'),
        reason: z.string().optional().describe('그 기준을 고른 이유(한국어 한 문장) / Why this criterion (Korean)'),
        bundles: z
          .array(z.object({
            questionIds: z.array(questionRef).min(1),
            criterion: z.string().min(1),
            reason: z.string().min(1).describe('공통 요소를 이름으로 말하는 한국어 한 문장'),
          }))
          .optional()
          .describe('직접 짠 묶음(선택) / Explicit bundle proposals'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, criterion, reason, bundles }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await nextBundles(ws, {
        ...(criterion ? { criterion } : {}),
        ...(reason ? { reason } : {}),
        ...(bundles ? { bundles } : {}),
      });
      return okResult(res.text, {
        numbers: res.numbers,
        bundles: res.bundles.map(({ questions, ...b }) => ({ ...b, questions: questions.map(listRow) })),
        rejected: res.rejected,
        shown: res.shown,
        inbox: res.inbox,
      });
    }),
  );

  server.registerTool(
    'nh_answer',
    {
      title: '작가 답 기록 / Record author answers',
      description:
        '작가 답을 확정 기록(decisions.jsonl)한다. 반드시 먼저 "이렇게 기록할게요: … 맞나요?"로 해석을 되읽어 주고 작가가 맞다고 한 뒤에만 부른다. ' +
        'userQuote는 작가 답 메시지 원문 그대로(질문 창 답이면 고른 선택지·직접 쓴 답 글자 그대로), confirmText는 보여 준 확인 문장. "1번 예, 2번은 9화에 회수, 3번 나중에" 같은 답은 entries 여러 개로 넣는다. ' +
        '\'진행 기준\' 표 질문은 항목 하나로: "추천대로 좋아"는 useRecommendation=true, "방치 알림만 8화로, 나머지 추천대로"는 settings=[{key:"staleGap",value:8}] + useRecommendation=true, 바꿀 줄만 말하면 settings만(나머지는 표에 남음). 기준값마다 setting 결정 1건. ' +
        '선택지와 안 맞는 항목은 기록하지 않고 되물을 문장을 돌려준다. 질문을 보여 준 뒤 근거 문서가 바뀌었거나 사라졌으면 status=stale로 기록하지 않는다(질문을 다시 보여 준다). interpretation.action은 늘 명시한다(answer|defer|dismiss). 같은 질문을 nh_question_defer·nh_question_dismiss로 따로 또 부르지 않는다. 작가 증거는 userQuote·confirmQuote를 작가 입력 턴 기록과 대조한 결과(hook-turn)다. 승인 창(approval_mode=prompt)은 요청만 할 뿐 떴는지 알 수 없다. 문서 반영은 nh_reflect_preview → nh_reflect. ' +
        '/ Record confirmed author answers (one decision each). Call only after reading the interpretation back and getting a yes.',
      inputSchema: {
        workspace: workspaceArg,
        userQuote: z.string().min(1).describe('작가 답 메시지 원문 그대로(질문 창 답이면 그 답 글자 그대로) / Verbatim author message or question-window answer'),
        confirmText: z.string().min(1).describe("보여 준 해석 확인 문장('이렇게 기록할게요: … 맞나요?') / Read-back shown to the author"),
        confirmQuote: z.string().optional().describe("작가의 확인 답 원문(예: '맞아', 질문 창이면 고른 선택지 '맞아요, 기록해 주세요') / Author's confirmation reply"),
        entries: z
          .array(z.object({ questionId: questionRef, interpretation: InterpretationSchema }))
          .min(1)
          .describe('질문별 해석 / Per-question interpretation'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, userQuote, confirmText, confirmQuote, entries }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const outcomes = await answerQuestions(ws, {
        entries,
        userQuote,
        confirmText,
        ...(confirmQuote ? { confirmQuote } : {}),
        client: clientOf(server),
        tool: 'nh_answer',
      });
      const recorded = outcomes.filter((o) => o.status === 'recorded').length;
      const clarify = outcomes.filter((o) => o.status === 'clarify');
      const parts = [`${recorded}건 기록했어요.`];
      if (clarify.length > 0) parts.push(`${clarify.length}건은 다시 여쭤봐야 해요.`);
      const stale = outcomes.filter((o) => o.status === 'stale');
      if (stale.length > 0) parts.push(`${stale.length}건은 질문을 보여 드린 뒤 근거 문서가 바뀌어 기록하지 않았어요. 바뀐 내용으로 다시 여쭤볼게요.`);
      if (recorded > 0) parts.push('문서에 적으려면 반영 미리보기를 보여 드릴게요. 원고는 바꾸지 않아요.');
      const hooksOff = await hooksOffNotice(ws);
      if (hooksOff) parts.push(hooksOff);
      return okResult(parts.join(' '), { outcomes, ...(hooksOff ? { hooksLikelyOff: true } : {}) });
    }),
  );

  server.registerTool(
    'nh_question_defer',
    {
      title: '질문 보류 / Defer a question',
      description:
        '질문을 "나중에"로 보류한다. resurfaceAt(다시 물을 화)은 작가가 확인한 값이나 추천값을 넣는다(지금 마지막 화보다 뒤). 없으면 작품 기준값(보류한 질문 다시 묻기)으로 정한다. ' +
        '관련 근거가 새로 생기면 그 전에라도 다시 연다. / Defer a question; resurfaces at resurfaceAt or on new related evidence.',
      inputSchema: {
        workspace: workspaceArg,
        questionId: questionRef,
        resurfaceAt: z.number().int().positive().optional().describe('다시 물을 화 / Chapter to ask again'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, questionId, resurfaceAt }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await deferQuestion(ws, { questionId, ...(resurfaceAt !== undefined ? { resurfaceAt } : {}) });
      return okResult(res.message, { question: listRow(res.question) });
    }),
  );

  server.registerTool(
    'nh_question_dismiss',
    {
      title: '질문 닫기 / Dismiss a question',
      description:
        '작가가 "그거 묻지 마"라고 한 질문을 닫는다. 근거가 새로 생기지 않으면 다시 묻지 않는다. undo=true면 작가가 닫은 질문을 다시 연다("질문 7번 다시 물어봐"). ' +
        'userQuote(작가 말 원문 그대로)를 작가 입력 턴 기록과 대조해 nh_answer와 같은 방식으로 원장에 승인 증거를 남긴다. 승인 창(approval_mode=prompt)은 요청일 뿐 떴는지 알 수 없다. ' +
        '/ Dismiss (or undo) a question; records the verbatim author quote as approval evidence.',
      inputSchema: {
        workspace: workspaceArg,
        questionId: questionRef,
        userQuote: z.string().min(1).describe('작가가 "묻지 마"·"다시 물어봐"라고 한 말 원문 그대로(질문 창이면 그 답 글자 그대로) / Verbatim author message'),
        undo: z.boolean().optional().describe('다시 열기 / Reopen'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, questionId, userQuote, undo }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await dismissQuestion(ws, { questionId, userQuote, client: clientOf(server), tool: 'nh_question_dismiss', ...(undo ? { undo } : {}) });
      return okResult(res.message, { question: listRow(res.question) });
    }),
  );

  server.registerTool(
    'nh_settings_recommend',
    {
      title: '검수 기준 추천 / Recommend work settings',
      description:
        '작품 흐름(아크 길이·전환점·화 카드·현재 화)으로 검수 기준값(방치 알림·회수 계획 여유·보류 재질문 간격 등)과 복선별 회수 창을 추천해 초안으로 저장한다. ' +
        '고정 기본값은 없다. 값마다 근거(reason)와 확신도(confidence)를 준다. 모델은 이 결과를 보고 다듬은 추천을 nh_recommendation_submit으로 낼 수 있다. ' +
        '확인 전 값은 참고·질문에만 쓴다. raise=true면 확인 전·재확인 기준값을 \'진행 기준\' 질문 하나(추천 표)로 질문함에 넣는다. ' +
        '/ Compute draft recommendations for work settings and payoff windows from the index (no fixed defaults).',
      inputSchema: {
        workspace: workspaceArg,
        raise: z.boolean().optional().describe('확인 질문 만들기 / Raise timing questions'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, raise }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await recommendSettings(ws);
      const raised = raise ? await raiseTimingQuestions(ws, res) : null;
      const lines = res.settings
        .filter((s) => s.value !== undefined)
        .map((s) => `${s.name}: ${formatSettingValue(s.value!, s.unit)}${s.status === 'draft' ? '(추천값, 확인 전)' : ''}`);
      const summary = lines.length > 0 ? `검수 기준을 이 작품에 맞춰 봤어요(지금 ${res.current}화). ${lines.join(' · ')}` : '추천할 근거(원고·아크)가 아직 없어요.';
      return okResult(summary, { ...res, ...(raised ? { raised: raised.raised.map((q) => q.id) } : {}) });
    }),
  );

  server.registerTool(
    'nh_recommendation_submit',
    {
      title: '추천 제출 / Submit a recommendation',
      description:
        '모델이 다듬은 추천을 초안으로 저장한다. item은 기준값 키(staleGap 등) 또는 payoffWindow(target=복선 id)·resurfaceAt(target=질문 id). ' +
        'core가 검증한다: basis 인용이 지금 원문에 있고 reason이 화 번호나 아크 이름을 가리키는지, 단위가 맞는지, 회수 창·재질문 화가 지금 마지막 화보다 뒤인지. ' +
        '실패하면 저장하지 않고 사유를 돌려준다(그때는 추천 없이 묻는다). 초안은 확인 전이라 참고·질문까지만 쓴다. ' +
        '/ Store a model-refined recommendation as a draft after deterministic validation.',
      inputSchema: {
        workspace: workspaceArg,
        item: z.string().min(1).describe('기준값 키 | payoffWindow | resurfaceAt'),
        target: z.string().optional().describe('payoffWindow: 복선 id, resurfaceAt: 질문 id'),
        value: z.number().optional(),
        window: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).optional(),
        unit: z.enum(['화', '회', '%', '자', '배']),
        reason: z.string().min(1).describe('한국어 한두 문장. 구체적인 화·아크를 말한다'),
        confidence: z.enum(['high', 'medium', 'low']),
        basis: z.array(z.object({ doc: z.string().min(1), quote: z.string().min(1) })).min(1).describe('근거 인용(원문 그대로)'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, ...input }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await submitRecommendation(ws, {
        item: input.item,
        unit: input.unit,
        reason: input.reason,
        confidence: input.confidence,
        basis: input.basis,
        ...(input.target ? { target: input.target } : {}),
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.window ? { window: input.window } : {}),
      });
      return okResult(res.accepted ? '추천을 초안으로 저장했어요(확인 전).' : `추천을 쓰지 않았어요: ${res.errors.join(' ')}`, res);
    }),
  );

  server.registerTool(
    'nh_reflect_preview',
    {
      title: '답 반영 미리보기 / Preview answer reflection',
      description:
        '기록한 답을 작가 문서(설정집/·줄거리/)에 어떻게 적을지 미리 보여 준다: 문서, 제목, 넣을 문장, 앞뒤 줄. 원고는 바꾸지 않는다. ' +
        '작가가 문장을 고치면 edits로 다시 미리보기한다. 결과의 previewHash를 nh_reflect에 넘긴다. gdocs 모드는 Google 문서 편집 계획을 보여 준다. ' +
        '/ Preview how answers will be written into author docs (never manuscripts).',
      inputSchema: {
        workspace: workspaceArg,
        questionIds: z.array(z.string().min(1)).optional().describe('질문 id 또는 번호(없으면 반영 안 된 답 전부)'),
        edits: z.array(z.object({ questionId: z.string().min(1), line: z.string().min(1) })).optional().describe('고쳐서 반영할 문장'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, questionIds, edits }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const plans = await previewReflections(ws, { ...(questionIds ? { questionIds } : {}), ...(edits ? { edits } : {}) });
      const lines: string[] = [];
      const batched = new Set<string>();
      for (const p of plans) {
        if (p.batch && p.doc) {
          if (batched.has(p.doc)) continue;
          batched.add(p.doc);
          lines.push(`[미리보기] ${docName(p.doc, p.gdocs?.title)} 문서에 한 번에 적어요`, ...p.batch.added.map((l) => `  + ${stripMarker(l)}`));
        } else if (p.line && p.doc && (p.state === 'insert' || p.state === 'replace' || p.state === 'create-doc' || p.state === 'gdocs-plan')) {
          lines.push(`[미리보기] ${docName(p.doc, p.gdocs?.title)}  + ${p.line}`);
        } else {
          lines.push(`- ${p.message}`);
        }
      }
      const summary = plans.length === 0 ? '반영할 답이 없어요.' : `${lines.join('\n')}\n원고는 바꾸지 않아요.`;
      return okResult(summary, { plans });
    }),
  );

  server.registerTool(
    'nh_reflect',
    {
      title: '답 반영 / Reflect answers into docs',
      description:
        '미리보기에서 작가가 승인한 답을 작가 문서에 적는다(반영 / 고쳐서 반영(line) / 기록만(recordOnly)). previewHash가 지금 계산과 다르면 그 항목은 쓰지 않는다. ' +
        '원래 BOM·줄바꿈을 지키고 줄 끝에 숨은 위치 표시 <!-- nh:… -->를 단다. 원고는 절대 고치지 않는다. ' +
        'gdocs 모드는 core가 쓰지 않고 편집 계획(문서, 앵커 문장, 넣을 문장, requiredRevisionId)을 돌려주며 "Docs에 반영 대기"로 둔다 → google-drive로 적용 후 nh_reflect_ack. ' +
        '이미 대기 중인 답은 저장된 계획을 다시 돌려주고(문서 판본이 계획과 같을 때), 판본이 바뀌었으면 미리보기부터 다시 한다. ' +
        '같은 문서에 여러 답을 적으면 미리보기의 묶음(batch) 그대로 한 번에 적는다. 답한 뒤 근거 문서가 바뀌었으면 status=stale로 쓰지 않는다(질문을 다시 보여 준다). ' +
        '작가가 반영을 승인한 메시지 원문을 userQuote로 넘기면 턴 기록과 대조해 승인 증거로 남긴다(승인 창은 요청일 뿐 떴는지 알 수 없다). / Write approved previews into author docs; gdocs returns an edit plan.',
      inputSchema: {
        workspace: workspaceArg,
        items: z
          .array(z.object({
            questionId: z.string().min(1),
            previewHash: z.string().optional(),
            line: z.string().optional().describe('고쳐서 반영할 문장(미리보기 때와 같아야 함)'),
            recordOnly: z.boolean().optional().describe('기록만(문서 미반영)'),
          }))
          .min(1),
        userQuote: z.string().min(1).optional().describe('작가가 반영을 승인한 메시지 원문 그대로(예: "1번 반영해", 질문 창이면 그 답 글자 그대로) — 작가 입력 턴 기록과 대조해 승인 증거로 남김 / Verbatim author approval message'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, items, userQuote }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await applyReflections(ws, items.map((i) => ({
        questionId: i.questionId,
        ...(i.previewHash ? { previewHash: i.previewHash } : {}),
        ...(i.line ? { line: i.line } : {}),
        ...(i.recordOnly ? { recordOnly: true } : {}),
      })), userQuote ? { userQuote } : {});
      const done = res.outcomes.filter((o) => o.status === 'reflected').length;
      const pending = res.outcomes.filter((o) => o.status === 'pending').length;
      const parts: string[] = [];
      if (done > 0) parts.push(`${done}건을 문서에 적었어요. 줄 끝의 <!-- --> 표시는 위치 표시예요. 지워도 괜찮아요.`);
      if (pending > 0) parts.push(`${pending}건은 Google 문서 편집 계획이에요. 적용한 뒤 알려 주세요.`);
      const other = res.outcomes.filter((o) => o.status !== 'reflected' && o.status !== 'pending');
      if (other.length > 0) parts.push(other.map((o) => o.message).join(' '));
      if (res.history && !res.history.preserved) parts.push(`(미보존: ${res.history.error ?? ''})`);
      const hooksOff = await hooksOffNotice(ws);
      if (hooksOff) parts.push(hooksOff);
      return okResult(parts.join(' ') || '반영할 것이 없었어요.', res);
    }),
  );

  server.registerTool(
    'nh_reflect_ack',
    {
      title: 'Docs 반영 완료 알림 / Acknowledge Docs reflection',
      description:
        'gdocs 모드에서 nh_reflect의 편집 계획을 google-drive로 적용하고 고친 문서를 nh_source_put으로 넘긴 뒤 새 revisionId를 알린다. ' +
        '새 승인 증거가 아니라 nh_reflect 때 받은 승인의 마무리 확인이다(작가 말을 따로 받지 않는다). ' +
        '그 판본 본문이 등록돼 있고 반영 문장이 들어 있을 때만 "반영됨"(result=verified)으로 바꾸고, 본문이 아직 없으면 cache-unavailable, 문장이 없으면 not-found로 대기를 유지한다. ' +
        '쓰기가 거절됐으면 failed=true(대기 유지). / Verify a pending Google Docs reflection against the registered revision (no new approval evidence).',
      inputSchema: {
        workspace: workspaceArg,
        questionId: z.string().min(1),
        revisionId: z.string().min(1),
        failed: z.boolean().optional(),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, questionId, revisionId, failed }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await ackReflection(ws, { questionId, revisionId, ...(failed ? { failed } : {}) });
      return okResult(res.message, { question: listRow(res.question), verified: res.verified, result: res.result });
    }),
  );
}
