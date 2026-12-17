import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listHistory, previewRestore, restoreOp } from '../../core/history/index.js';
import { unreflectRestored } from '../../questions/reflect.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_history',
    {
      title: '변경 이력 / History',
      description: '하네스가 남긴 변경 기록(확정, 되돌리기, 작품 등록 등)을 최근 순으로 보여 준다. 읽기 전용. / List harness history entries. Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, limit }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const entries = await listHistory(ws, limit ?? 20);
      const lines = entries.slice(0, 10).map((e) => `· ${e.ts.slice(0, 16).replace('T', ' ')} ${e.title}`);
      return okResult(entries.length ? `최근 기록 ${entries.length}건\n${lines.join('\n')}` : '아직 기록이 없어요.', { entries });
    }),
  );

  server.registerTool(
    'nh_restore_preview',
    {
      title: '되돌리기 미리보기 / Restore preview',
      description:
        '기록 하나를 되돌리면 어떤 파일이 어떻게 바뀌는지 보여 준다. 결과의 files[].currentSha를 nh_restore의 expected로 넘긴다. 읽기 전용. ' +
        '/ Preview restoring an entry; pass files[].currentSha as expected to nh_restore. Read-only.',
      inputSchema: { workspace: workspaceArg, opId: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, opId }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const p = await previewRestore(ws, opId);
      const lines = [`‘${p.title}’을(를) 되돌리면 파일 ${p.files.length}개가 바뀌어요.`, ...p.notes, ...p.blocked];
      const expected = Object.fromEntries(p.files.map((f) => [f.path, f.currentSha]));
      return okResult(lines.join('\n'), { ...p, expected });
    }),
  );

  server.registerTool(
    'nh_restore',
    {
      title: '되돌리기 / Restore',
      description:
        '미리보기한 기록의 작품 문서를 되돌린다. 작가가 승인 창에서 직접 승인해야 실행된다. 미리보기 뒤 파일이 바뀌었으면 거부한다. 확정 기록·질문함 답은 되돌리지 않고, 되돌린 문서에서 빠진 반영은 미반영으로 돌린다. ' +
        '/ Restore an entry after preview. Requires approval prompt; refuses if files changed since preview.',
      inputSchema: {
        workspace: workspaceArg,
        opId: z.string().min(1),
        expected: z.record(z.string(), z.string().nullable()).describe('nh_restore_preview의 expected / expected map from preview'),
      },
      annotations: { destructiveHint: true },
    },
    guarded(async ({ workspace, opId, expected }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await restoreOp(ws, opId, expected);
      const unreflected = await unreflectRestored(ws, res.paths);
      const msg = res.preserved ? '되돌렸어요. 되돌린 것도 기록에 남겼어요.' : `되돌렸지만 기록에 남기지 못했어요(미보존): ${res.error ?? ''}`;
      const tail = unreflected.length > 0 ? `\n작가 답 ${unreflected.length}건은 기록은 그대로 두고 '문서 미반영'으로 돌렸어요. 다시 반영할 수 있어요.` : '';
      return okResult(msg + tail, { ...res, unreflected });
    }),
  );
}
