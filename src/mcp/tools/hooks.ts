import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { dispatchHook } from '../../hooks/index.js';
import type { ToolContext } from '../context.js';

/**
 * Codex `mcp_tool` 훅 진입점(plugin/hooks/hooks.json). 결과 텍스트는 Codex가 command 훅 stdout처럼 해석하므로
 * 항상 JSON 한 개를 돌려준다. 오류도 fail-open(`{}`)이다. isError를 쓰지 않는 이유: 훅 실패 경고만 늘린다.
 */
export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_hook',
    {
      title: '훅 처리(내부) / Hook handler (internal)',
      description:
        'Codex 훅 전용 내부 도구예요. 에이전트가 직접 부르지 마세요. 세션 시작 상태 주입, 작가 입력 기록, 보호 폴더 쓰기 거부, 턴 끝 체크포인트와 질문 창 대기 확인을 처리해요. ' +
        '/ Internal hook entry point for Codex mcp_tool hooks; do not call directly.',
      inputSchema: {
        event: z.string().min(1).describe('훅 이벤트 / Hook event (SessionStart, UserPromptSubmit, PreToolUse, Stop)'),
        cwd: z.string().optional().describe('세션 작업 폴더 / Session cwd'),
        session_id: z.string().optional(),
        turn_id: z.string().optional(),
        prompt: z.string().optional(),
        tool_name: z.string().optional(),
        tool_input: z.unknown().optional(),
        transcript_path: z.string().nullable().optional().describe('호스트 대화 기록 경로(Stop) / Host transcript path'),
        stop_hook_active: z.boolean().optional().describe('Stop 훅으로 이어진 턴인지 / Continuation caused by a Stop hook'),
        workspace: z.string().optional().describe('작품 폴더(선택) / Optional workspace path'),
      },
    },
    async (args): Promise<CallToolResult> => {
      const input: Record<string, unknown> = { ...args };
      if (!input.cwd) input.cwd = args.workspace ?? ctx.baseDir();
      const res = await dispatchHook(args.event, input);
      if (res.error) process.stderr.write(`${res.error}\n`);
      return { content: [{ type: 'text', text: JSON.stringify(res.output) }] };
    },
  );
}
