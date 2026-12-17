import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { NH_VERSION } from '../version.js';
import { createToolContext, type ToolContext } from './context.js';
import { TOOL_REGISTRARS } from './tools/index.js';

export function createServer(ctx: ToolContext = createToolContext(NH_VERSION)): McpServer {
  const server = new McpServer(
    { name: 'novel-harness', version: ctx.version },
    {
      instructions:
        'novel-harness: 소설 원고를 읽고 근거를 붙여 검수하는 도구. 원고는 바꾸지 않는다. 확정(nh_confirm)·되돌리기(nh_restore)는 작가 승인이 필요하다. ' +
        '작가에게는 해요체로 말하고, 스킬·도구 이름(novel-…, nh_…)이나 ‘스킬’·‘도구’·‘플러그인’ 같은 말 대신 하는 일(설정 정리, 검수 등)로 말한다(첫 진행 안내도 마찬가지). ' +
        '/ Review-first novel harness. Never edits manuscripts; confirm/restore require author approval; never name skills or tools to the author.',
    },
  );
  for (const register of TOOL_REGISTRARS) register(server, ctx);
  return server;
}

/** stdio MCP 서버를 시작한다. stdout은 JSON-RPC 전용이고 진단은 stderr로만 쓴다(W-15). */
export async function runStdioServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
