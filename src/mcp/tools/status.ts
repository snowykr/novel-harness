import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { workspaceStatus } from '../../core/status.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_status',
    {
      title: '작품 상태 / Workspace status',
      description:
        '작품 요약: 저장 방식, 문서 수, 원고 화, 미확정·확정 수, 남은 질문, 바깥 변경, 미보존 기록, 작가 입력 기록(훅)이 꺼진 것 같은지. 요약에 훅 안내가 있으면 작가에게 그대로 전해요. 읽기 전용. ' +
        '/ Workspace summary: mode, docs, chapters, candidate/confirmed counts, open questions, external changes, unsaved, whether author-turn hooks look disabled (relay that line to the author). Read-only.',
      inputSchema: { workspace: workspaceArg },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const status = await workspaceStatus(ws, { expectHooks: true });
      return okResult(status.summary.join('\n'), status);
    }),
  );
}
