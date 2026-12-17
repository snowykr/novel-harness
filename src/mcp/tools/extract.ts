import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DEFAULT_BUDGET_CHARS, DEFAULT_MAX_PARALLEL, MAX_PARALLEL_LIMIT, buildExtractPlan } from '../../core/extract-plan.js';
import { loadRoster } from '../../core/observe.js';
import { EntityTypeSchema } from '../../core/types.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_extract_plan',
    {
      title: '추출 작업 계획 / Extraction plan',
      description:
        '추출을 글자 수 예산으로 나눈 작업 계획을 돌려준다(문서 개수와 무관, 같은 입력이면 같은 계획). waves를 순서대로 돌리고 한 wave 안의 묶음(unit)만 동시에 돌린다: ' +
        '0단계 인물표(roster: 인물·세력·장소·용어 이름과 별칭) → 설정·줄거리 → 원고(이어진 화 범위). 묶음마다 맡은 문단 범위(ranges, nh_source_get의 fromParagraph~toParagraph), ' +
        '낼 축(axes, 다른 축은 내지 않음), 사건 id 접두어(eventIdPrefix, 예 c03 → c03-harborFire)를 준다. 원고 묶음이 끝나면 stitches(묶음 경계의 앞 화 끝·다음 화 처음)로 ' +
        '묶음 사이 순서(orderConstraint)를 잇는다. 읽기 전용. ' +
        '/ Deterministic, budget-based extraction plan: ordered waves of parallel units (roster first, then settings/plan, then consecutive manuscript chapter ranges), ' +
        'each with paragraph ranges, owned axes and an eventIdPrefix, plus stitches for cross-unit order constraints. Default docs: changed since last extraction (all if none). Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        docs: z.array(z.string().min(1)).optional().describe('읽을 문서 id(기본: 마지막 추출 뒤 바뀐 문서, 추출한 적 없으면 전부) / Doc ids (default: changed since last extraction)'),
        maxParallel: z.number().int().min(1).max(MAX_PARALLEL_LIMIT).optional().describe(`한 번에 돌릴 묶음 수(기본 ${DEFAULT_MAX_PARALLEL}, 최대 ${MAX_PARALLEL_LIMIT}) / Units per wave`),
        budgetChars: z.number().int().min(1000).max(50_000).optional().describe(`묶음 하나의 글자 수 예산(기본 ${DEFAULT_BUDGET_CHARS}) / Chars per unit`),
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
