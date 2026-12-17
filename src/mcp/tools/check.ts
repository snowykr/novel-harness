/**
 * 검수 도구: nh_check(검사 실행), nh_findings(지적 보기), nh_coverage(커버리지 보기), nh_judgment_tasks(판단 과제), nh_judgment_submit(모델 판단 영수증).
 * 모두 작가 문서·승인 원장을 쓰지 않는다(.nh/index, .nh/receipts/judgments.json, 질문함만) → 자동 승인.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CoverageUnitSchema, EvidenceInputSchema, REVIEW_AXES, type CoverageCell, type Finding } from '../../core/types.js';
import { CHECK_BY_ID, SKIP_REASON_LABELS } from '../../checks/catalog.js';
import { buildContext } from '../../checks/context.js';
import { loadCoverage, loadFindings, parseAxis, parseChapterRange, runChecks, summarize, unitLabel } from '../../checks/engine.js';
import { JudgmentFindingInputSchema, submitJudgment } from '../../checks/judgments.js';
import { JUDGMENT_OUTPUT_SCHEMA, listJudgmentTasks } from '../../checks/judgment-tasks.js';
import { DEFAULT_MAX_PARALLEL, MAX_PARALLEL_LIMIT } from '../../core/extract-plan.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const axisArg = z.string().optional().describe(`축(영문 ${REVIEW_AXES.join('|')} 또는 한국어: 인물, 관계, 세계 규칙, 사건, 복선, 용어…) / Review axis`);
const chapterArg = z.union([z.string(), z.number().int().positive()]).optional().describe('화: 5, "5화", "7-9" / Chapter or range');

function inChapter(chapter: string | number | undefined): (n: number | undefined) => boolean {
  if (chapter === undefined) return () => true;
  const [a, b] = parseChapterRange(String(chapter));
  return (n) => n !== undefined && n >= a && n <= b;
}

function findingRow(f: Finding) {
  return {
    severity: f.severity,
    ...(f.baseSeverity ? { baseSeverity: f.baseSeverity } : {}),
    check: CHECK_BY_ID.get(f.checkId)?.title ?? f.checkId,
    checkId: f.checkId,
    title: f.title,
    why: f.why,
    ...(f.chapter !== undefined ? { chapter: f.chapter } : {}),
    evidence: f.evidence.map((l) => ({ doc: l.doc, quote: l.quote, ...(l.chapter ? { chapter: l.chapter } : {}) })),
    fixOptions: f.fixOptions,
  };
}

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_check',
    {
      title: '검수 실행 / Run consistency checks',
      description:
        '확정·후보 기록으로 일관성 검사를 돌린다(작품 전체·화·축·대상). 칸마다 확인함/못 봄(사유)/해당 없음으로 끝내고, 지적과 질문을 만든다. ' +
        '상대 순서 정합 게이트(이동 시간·회상·지식 순서)도 여기서 돈다. 작가 문서와 승인 원장은 바꾸지 않는다. ' +
        '/ Run checks over the index for the whole work, a chapter range, an axis, or one entity; writes findings/coverage and raises questions.',
      inputSchema: {
        workspace: workspaceArg,
        scope: z.enum(['whole', 'chapter', 'axis', 'entity']).default('whole').describe('범위 / Scope'),
        target: z.union([z.string(), z.number()]).optional().describe('chapter: "5"·"5화"·"7-9", axis: "관계"·"timeline", entity: 이름·별칭 / Scope target'),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    guarded(async ({ workspace, scope, target }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const run = await runChecks(ws, { scope: { mode: scope, ...(target !== undefined ? { target: String(target) } : {}) } });
      const { text, data } = summarize(run);
      return okResult(text, data);
    }),
  );

  server.registerTool(
    'nh_findings',
    {
      title: '지적 보기 / List findings',
      description: '마지막 검수의 지적을 등급·화·축·검사로 걸러 보여 준다. / List findings from the latest check run, filtered by check, severity, chapter, or axis.',
      inputSchema: {
        workspace: workspaceArg,
        checkId: z.string().optional().describe('검사 id 또는 접두어(예: timeline.) / Check id or prefix'),
        severity: z.enum(['오류', '주의', '참고', '의심']).optional().describe('등급 / Severity'),
        chapter: chapterArg,
        axis: axisArg,
        limit: z.number().int().positive().max(500).optional().describe('최대 개수(기본 50) / Max rows'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, checkId, severity, chapter, axis, limit }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const file = await loadFindings(ws);
      if (!file) return okResult('아직 검수 기록이 없어요. 먼저 검수를 돌려 주세요(nh_check).', { findings: [] });
      const ax = axis ? parseAxis(axis) : undefined;
      const ch = inChapter(chapter);
      const rows = file.findings.filter(
        (f) =>
          (!checkId || f.checkId === checkId || f.checkId.startsWith(checkId)) &&
          (!severity || f.severity === severity) &&
          ch(f.chapter) &&
          (!ax || (CHECK_BY_ID.get(f.checkId)?.axes ?? []).includes(ax)),
      );
      const max = limit ?? 50;
      return okResult(`지적 ${rows.length}건${rows.length > max ? `(앞 ${max}건만)` : ''} — 마지막 검수 ${file.state}.`, {
        state: file.state,
        ranAt: file.ts,
        total: rows.length,
        findings: rows.slice(0, max).map(findingRow),
      });
    }),
  );

  server.registerTool(
    'nh_coverage',
    {
      title: '커버리지 보기 / Coverage matrix',
      description:
        '검사×단위 칸이 어떻게 끝났는지(확인함·못 봄·해당 없음)를 검사별로 보여 준다. 못 본 칸은 사유와 해결 방법을 함께 준다. ' +
        '/ Show the coverage matrix (checked / skipped(reason) / not-applicable) per check, with skip reasons and fixes.',
      inputSchema: {
        workspace: workspaceArg,
        checkId: z.string().optional().describe('검사 id 또는 접두어 / Check id or prefix'),
        axis: axisArg,
        chapter: chapterArg,
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, checkId, axis, chapter }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const file = await loadCoverage(ws);
      if (!file) return okResult('아직 검수 기록이 없어요. 먼저 검수를 돌려 주세요(nh_check).', { checks: [] });
      const ax = axis ? parseAxis(axis) : undefined;
      const ch = inChapter(chapter);
      let cctx: Awaited<ReturnType<typeof buildContext>> | null = null;
      try {
        cctx = await buildContext(ws);
      } catch {
        cctx = null;
      }
      const chapterOf = (c: CoverageCell): number | undefined => {
        const m = c.unit.id.match(/^ch:(\d+)/);
        if (m) return Number(m[1]);
        if (c.unit.type === 'doc') return cctx?.doc(c.unit.id)?.meta.chapterNo;
        return undefined;
      };
      const cells = file.cells.filter(
        (c) =>
          (!checkId || c.checkId === checkId || c.checkId.startsWith(checkId)) &&
          (!ax || (CHECK_BY_ID.get(c.checkId)?.axes ?? []).includes(ax)) &&
          (chapter === undefined || ch(chapterOf(c))),
      );
      const byCheck = new Map<string, CoverageCell[]>();
      for (const c of cells) {
        if (!byCheck.has(c.checkId)) byCheck.set(c.checkId, []);
        byCheck.get(c.checkId)!.push(c);
      }
      const checks = [...byCheck.entries()].map(([id, cs]) => {
        const skipped = cs.filter((c) => c.status === 'skipped');
        const reasons = new Map<string, string[]>();
        for (const c of skipped) {
          const r = c.reason ?? 'unknown';
          if (!reasons.has(r)) reasons.set(r, []);
          reasons.get(r)!.push(unitLabel(cctx, c.unit));
        }
        return {
          check: CHECK_BY_ID.get(id)?.title ?? id,
          checkId: id,
          method: CHECK_BY_ID.get(id)?.method,
          checked: cs.filter((c) => c.status === 'checked').length,
          withResult: cs.filter((c) => c.result && c.result !== '통과' && !c.result.startsWith('통과 ')).map((c) => `${unitLabel(cctx, c.unit)}: ${c.result}`).slice(0, 10),
          skipped: [...reasons.entries()].map(([reason, units]) => ({
            reason,
            label: SKIP_REASON_LABELS[reason]?.label ?? reason,
            hint: SKIP_REASON_LABELS[reason]?.fix ?? '',
            count: units.length,
            examples: units.slice(0, 3),
          })),
          notApplicable: cs.filter((c) => c.status === 'not-applicable').length,
          // nh_judgment_submit에 넘길 칸 단위(에이전트용, 작가에게 보이지 않기)
          ...(skipped.some((c) => c.reason === 'needs-model-judgment')
            ? { judgmentUnits: skipped.filter((c) => c.reason === 'needs-model-judgment').slice(0, 30).map((c) => ({ unit: c.unit, label: unitLabel(cctx, c.unit) })) }
            : {}),
        };
      });
      const total = { checked: 0, skipped: 0, notApplicable: 0 };
      for (const c of cells) {
        if (c.status === 'checked') total.checked++;
        else if (c.status === 'skipped') total.skipped++;
        else total.notApplicable++;
      }
      return okResult(`커버리지 — 확인 ${total.checked}칸 · 못 본 칸 ${total.skipped} · 해당 없음 ${total.notApplicable} (마지막 검수 ${file.state}).`, {
        state: file.state,
        ranAt: file.ts,
        total,
        checks,
      });
    }),
  );

  server.registerTool(
    'nh_judgment_tasks',
    {
      title: '판단 과제 / Pending model-judgment tasks',
      description:
        'AI가 원문을 읽고 판단해야 하는 검사 칸(화의 비트·끝 장치·시점 누출·동기 변화·처음 나온 용어·맞춤법 등) 중 아직 판단하지 않은 칸을 과제로 준다. ' +
        '과제마다 검사 기준(rubric), 읽을 원문 범위(read: nh_source_get의 doc·fromParagraph), 관련 기록(context), 제출 대상(checkId·unit)이 있다. ' +
        '과제는 groups(화 범위 최대 3화·읽을 글 약 6000자, 맞춤법은 따로, 화 없는 칸은 읽을 글이 겹치는 것끼리)로 나뉘고 과제의 group이 그 묶음이다. ' +
        '묶음 하나 = 서브에이전트 하나, groups[].wave 순서로 한 차례에 maxParallel개까지(책 전체를 한 에이전트에, 칸마다 한 에이전트에 맡기지 않는다). ' +
        '호스트가 동시에 돌릴 수 있는 에이전트 수를 알려 주면(메인 포함) 메인을 뺀 수를 maxParallel로 넘긴다. 한 차례가 모두 끝난 뒤 다음 차례를 띄운다. ' +
        '판단은 nh_judgment_submit으로 내고 nh_check를 다시 돌린다. 파일을 쓰지 않는다. ' +
        '/ List pending model-judgment cells with rubric, exact source ranges to read, related records, and the submit schema, grouped into work-sized groups (one subagent per group, run in waves).',
      inputSchema: {
        workspace: workspaceArg,
        checkId: z.string().optional().describe('검사 id 또는 접두어(예: structure.) / Check id or prefix'),
        chapter: chapterArg,
        limit: z.number().int().positive().max(200).optional().describe('최대 과제 수(기본 60) / Max tasks'),
        maxParallel: z.number().int().min(1).max(MAX_PARALLEL_LIMIT).optional().describe(`한 차례에 띄울 묶음 수(기본 ${DEFAULT_MAX_PARALLEL}, 최대 ${MAX_PARALLEL_LIMIT}; 호스트 동시 실행 한도에서 메인을 뺀 수) / Groups per wave (host concurrency minus the main agent)`),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, checkId, chapter, limit, maxParallel }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const cctx = await buildContext(ws);
      const list = listJudgmentTasks(cctx, {
        ...(checkId ? { checkId } : {}),
        ...(maxParallel !== undefined ? { maxParallel } : {}),
        ...(chapter !== undefined ? { chapters: parseChapterRange(String(chapter)) } : {}),
      });
      const max = limit ?? 60;
      const text = list.total === 0
        ? 'AI 판단이 필요한 칸이 없어요.'
        : `AI 판단 대기 ${list.total}칸${list.total > max ? `(앞 ${max}칸만)` : ''} — ${list.agents}묶음 ${list.waves}차례: ${list.groups.map((g) => `${g.label} ${g.count}`).join(', ')}.`;
      return okResult(text, { total: list.total, agents: list.agents, waves: list.waves, maxParallel: list.maxParallel, groups: list.groups, output: JUDGMENT_OUTPUT_SCHEMA, tasks: list.tasks.slice(0, max) });
    }),
  );

  server.registerTool(
    'nh_judgment_submit',
    {
      title: '모델 판단 제출 / Submit model judgment',
      description:
        '판(모델 판단) 검사 칸의 판단 영수증을 낸다(nh_judgment_tasks의 과제 하나당 한 번). 근거 인용은 원문과 글자 그대로 대조하고 하나라도 틀리면 전체를 거절한다(인용 없으면 지적 없음). ' +
        '판단 지적 등급은 주의를 넘지 않는다. 한 칸에 지적이 여럿이면 findings 배열(맞춤법은 오류마다 {evidence, why, suggestion}). 칸 입력이 바뀌면 영수증은 무효가 된다. ' +
        '다음 nh_check에서 그 칸이 확인함으로 바뀐다. / Submit a verified judgment receipt for a model-judgment (판) check cell; quotes are verified verbatim.',
      inputSchema: {
        workspace: workspaceArg,
        checkId: z.string().describe('판 검사 id(예: structure.hook) / Judgment check id'),
        unit: CoverageUnitSchema.describe('칸 단위 {type, id}(nh_coverage·검사 결과의 단위) / Cell unit'),
        verdict: z.enum(['pass', 'finding', 'question']).describe('통과 / 지적 / 질문'),
        evidence: z.array(EvidenceInputSchema).min(1).describe('원문 인용(글자 그대로) / Verbatim evidence quotes'),
        severity: z.enum(['주의', '참고']).optional().describe('판단 지적 등급(주의를 넘지 않음) / Severity, capped at 주의'),
        title: z.string().optional(),
        why: z.string().optional().describe('지적 이유(지적이면 필수) / Why (required for finding)'),
        findings: z.array(JudgmentFindingInputSchema).optional().describe('한 칸에 지적이 여럿일 때 항목마다 {evidence, why, suggestion?} (맞춤법은 오류마다 하나) / Multiple findings in one cell'),
        question: z.object({ text: z.string().min(1), options: z.array(z.string()).default([]) }).optional(),
        submittedBy: z.string().min(1).describe('판단한 모델·에이전트 이름 / Judge identity'),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    guarded(async ({ workspace, ...input }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const cctx = await buildContext(ws);
      const j = await submitJudgment(ws, input, cctx);
      const def = CHECK_BY_ID.get(j.checkId)!;
      const verdictKo = { pass: '통과', finding: j.items?.length ? `지적 ${j.items.length}건` : '지적', question: '질문' }[j.verdict];
      return okResult(`판단을 받았어요: ${def.title} — ${unitLabel(cctx, j.unit)} ${verdictKo}. 다음 검수에서 반영돼요.`, {
        check: def.title,
        unit: unitLabel(cctx, j.unit),
        verdict: j.verdict,
        evidence: j.evidence.map((l) => ({ doc: l.doc, quote: l.quote })),
        ...(j.items?.length ? { findings: j.items.map((it) => ({ why: it.why, ...(it.suggestion ? { suggestion: it.suggestion } : {}), quotes: it.evidence.map((l) => l.quote) })) } : {}),
      });
    }),
  );
}
