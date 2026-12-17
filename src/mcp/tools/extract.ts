import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DEFAULT_BUDGETS, DEFAULT_MAX_PARALLEL, MAX_CHAPTERS_PER_UNIT, MAX_PARALLEL_LIMIT, buildExtractPlan } from '../../core/extract-plan.js';
import { loadRoster } from '../../core/observe.js';
import { EntityTypeSchema } from '../../core/types.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_extract_plan',
    {
      title: '추출 작업 계획 / Extraction plan',
      description:
        '추출을 일의 양에 맞춰 나눈 작업 계획을 돌려준다(문서 개수와 무관, 같은 입력이면 같은 계획). 묶음(unit) 하나 = 서브에이전트 하나: ' +
        `묶음은 종류별 예산(기본 약 ${DEFAULT_BUDGETS.manuscript}자, 원고는 ${MAX_CHAPTERS_PER_UNIT}화까지)을 넘지 않고 작은 문서는 모아 너무 작은 묶음을 만들지 않는다. ` +
        'waves를 순서대로 돌리고 한 wave 안의 묶음만 동시에 돌린다: 인물표(roster) → 설정·줄거리 → 원고. 원고는 같은 화 범위를 family flow(사건·순서·지식·복선·화 카드·관계 변화·상태 변화, 사건 id를 만듦)와 ' +
        'cast(새 이름·호칭·문체 견본·속성 사실, 사건 id를 쓰지 않음) 두 묶음이 같은 wave에서 나눠 읽는다(focus에 맡은 쪽). 묶음마다 문단 범위(ranges, nh_source_get의 fromParagraph~toParagraph), ' +
        '낼 축(axes, 다른 축은 내지 않음), 사건을 내는 묶음이면 사건 id 접두어(eventIdPrefix, 예 c03 → c03-harborFire)를 준다. 원고 wave가 끝나면 stitches(flow 묶음 경계의 앞 화 끝·다음 화 처음)를 ' +
        'group마다 서브에이전트 하나로 잇는다(orderConstraint만). summary.agents가 띄울 총수, summary.perWave가 차례별 수다. 읽기 전용. ' +
        '/ Deterministic, work-sized extraction plan: ordered waves of parallel units (one subagent each; roster, then settings/plan, then consecutive manuscript ranges split into flow and cast families), ' +
        'each with paragraph ranges, owned axes and an eventIdPrefix when it creates events, plus grouped stitches for cross-range order constraints. summary.agents / perWave give the spawn counts. Default docs: changed since last extraction (all if none). Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        docs: z.array(z.string().min(1)).optional().describe('읽을 문서 id(기본: 마지막 추출 뒤 바뀐 문서, 추출한 적 없으면 전부) / Doc ids (default: changed since last extraction)'),
        maxParallel: z.number().int().min(1).max(MAX_PARALLEL_LIMIT).optional().describe(`한 번에 돌릴 묶음 수(기본 ${DEFAULT_MAX_PARALLEL}, 최대 ${MAX_PARALLEL_LIMIT}) / Units per wave`),
        budgetChars: z.number().int().min(1000).max(50_000).optional().describe(`묶음 하나의 글자 수 예산(기본: 종류별 약 ${DEFAULT_BUDGETS.manuscript}자, 주면 모든 종류에 이 값) / Chars per unit for every kind`),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, docs, maxParallel, budgetChars }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const plan = await buildExtractPlan(ws, {
        ...(docs ? { docs } : {}),
        ...(maxParallel !== undefined ? { maxParallel } : {}),
        ...(budgetChars !== undefined ? { budgetChars } : {}),
      });
      return okResult(plan.summary.text, plan);
    }),
  );

  server.registerTool(
    'nh_roster',
    {
      title: '기준 이름 목록 / Canonical roster',
      description:
        '저장된 등장 요소(인물·세력·장소·규칙·물건·용어)의 기준 이름과 별칭을 짧게 돌려준다(상태 무관). 추출할 때 이름은 여기 기준 이름을 글자 그대로 쓴다. ' +
        '별칭으로 낸 등장 요소는 core가 기준 이름 쪽에 합친다. 읽기 전용. ' +
        '/ Compact canonical entities {name, entityType, aliases[]} (all statuses). Reuse these names verbatim when extracting. Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        entityType: EntityTypeSchema.optional().describe('character|faction|place|rule|item|term'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, entityType }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const entities = await loadRoster(ws, entityType);
      return okResult(entities.length ? `등장 요소 ${entities.length}개` : '아직 정리된 등장 요소가 없어요.', { entities });
    }),
  );
}
