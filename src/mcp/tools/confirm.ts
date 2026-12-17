import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildIndex } from '../../core/index-build.js';
import { confirmObservations } from '../../core/ledger.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_confirm',
    {
      title: '설정 확정 / Confirm settings',
      description:
        '미확정 관찰을 확정하거나 기각한다. 호스트의 도구 승인 창(approval_mode=prompt)에서 작가가 직접 승인해야 실행된다. ' +
        '근거 문서가 관찰 뒤에 바뀌었으면 확정을 거부한다. 원고는 바꾸지 않는다. ' +
        '/ Confirm or reject candidate observations. Requires host tool approval prompt; refuses if evidence docs changed.',
      inputSchema: {
        workspace: workspaceArg,
        ids: z.array(z.string().min(1)).min(1).describe('관찰 id 목록 / Observation ids'),
        op: z.enum(['confirm', 'reject']).optional().describe('confirm(기본) | reject'),
        expectedDocVersions: z.record(z.string(), z.string()).optional().describe('미리 보여 준 문서 판본 / Doc versions shown to the author'),
        note: z.string().optional(),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, ids, op, expectedDocVersions, note }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const client = server.server.getClientVersion();
      const res = await confirmObservations(ws, {
        ids,
        op: op ?? 'confirm',
        approval: {
          via: 'mcp-approval',
          evidence: { tool: 'nh_confirm', approvalMode: 'prompt', client: client ? { name: client.name, version: client.version } : null },
        },
        ...(expectedDocVersions ? { expectedDocVersions } : {}),
        ...(note ? { note } : {}),
      });
      const idx = await buildIndex(ws);
      const verb = (op ?? 'confirm') === 'confirm' ? '확정' : '기각';
      const saved = res.history.preserved ? '' : ` (미보존: ${res.history.error ?? ''})`;
      return okResult(`${ids.length}건 ${verb}했어요. 원고는 그대로예요.${saved}`, {
        decision: res.decision,
        history: res.history,
        counts: idx.counts,
      });
    }),
  );
}
