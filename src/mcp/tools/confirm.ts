import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildIndex } from '../../core/index-build.js';
import { confirmObservations, toolApproval } from '../../core/ledger.js';
import { loadObservations } from '../../core/observe.js';
import { hooksOffNotice } from '../../core/status.js';
import { turnEvidence } from '../../hooks/turns.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_confirm',
    {
      title: '설정 확정 / Confirm settings',
      description:
        '미확정 관찰을 확정하거나 기각한다. 작가가 확정·기각을 말한 메시지 원문을 userQuote로 넘기면 작가 입력 턴 기록과 대조해 승인 증거(hook-turn)로 남긴다. ' +
        '도구는 호스트 승인 창(approval_mode=prompt)을 요청하지만 창이 실제로 떴는지는 알 수 없어, 대조된 발화가 없으면 요청만 한 승인으로 기록한다. ' +
        '근거 문서가 관찰 뒤에 바뀌었으면 확정을 거부한다(재확인 항목은 옛 근거로 다시 확정할 수 없고 기각만 된다. 바뀐 내용으로 다시 추출한 새 후보를 확정한다). ' +
        'gdocs 모드는 확정 전에 근거 문서를 다시 읽어 nh_source_put으로 넘긴다. 원고는 바꾸지 않는다. ' +
        "/ Confirm or reject candidate observations with the author's verbatim words as evidence; refuses if evidence docs changed.",
      inputSchema: {
        workspace: workspaceArg,
        ids: z.array(z.string().min(1)).min(1).describe('관찰 id 목록 / Observation ids'),
        op: z.enum(['confirm', 'reject']).optional().describe('confirm(기본) | reject'),
        expectedDocVersions: z.record(z.string(), z.string()).optional().describe('미리 보여 준 문서 판본 / Doc versions shown to the author'),
        note: z.string().optional(),
        userQuote: z.string().min(1).optional().describe('작가가 확정·기각을 말한 메시지 원문 그대로(예: "1, 2번 확정해줘", 질문 창이면 그 답 글자 그대로) / Verbatim author message approving this'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    guarded(async ({ workspace, ids, op, expectedDocVersions, note, userQuote }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const client = server.server.getClientVersion();
      // 승인 발화는 대상 관찰이 생긴 뒤의 턴이어야 한다.
      const store = await loadObservations(ws);
      const since = store.observations.filter((o) => ids.includes(o.id)).map((o) => o.extractedAt).sort().at(-1);
      const userEvidence = userQuote ? await turnEvidence(ws, [userQuote], since) : [];
      const res = await confirmObservations(ws, {
        ids,
        op: op ?? 'confirm',
        approval: toolApproval('nh_confirm', userEvidence, {
          client: client ? { name: client.name, version: client.version } : null,
          ...(userQuote ? { userQuote } : {}),
        }),
        ...(expectedDocVersions ? { expectedDocVersions } : {}),
        ...(note ? { note } : {}),
      });
      const idx = await buildIndex(ws);
      const verb = (op ?? 'confirm') === 'confirm' ? '확정' : '기각';
      const saved = res.history.preserved ? '' : ` (미보존: ${res.history.error ?? ''})`;
      const hooksOff = await hooksOffNotice(ws);
      return okResult(`${ids.length}건 ${verb}했어요. 원고는 그대로예요.${saved}${hooksOff ? ` ${hooksOff}` : ''}`, {
        decision: res.decision,
        history: res.history,
        counts: idx.counts,
      });
    }),
  );
}
