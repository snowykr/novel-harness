import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NhError } from '../../core/errors.js';
import { initWorkspace } from '../../core/workspace.js';
import { modeLabel } from '../../core/status.js';
import { guarded, okResult, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_init',
    {
      title: '새 작품 등록 / Initialize workspace',
      description:
        '폴더를 작품으로 등록하고 설정집/ 줄거리/ 원고/ 아이디어/ 검수/ .nh/를 만든다. 원고는 바꾸지 않는다. ' +
        'mode: local-git(내 컴퓨터 + 자동 버전 기록, Git 필요) | local-plain(폴더만) | gdocs(Google 문서). ' +
        'Git이 없으면 설치 안내(needsGit)를 돌려준다. ' +
        '/ Create workspace layout in a folder. local-git requires system git; returns Korean install guidance if missing.',
      inputSchema: {
        dir: z.string().optional().describe('작품 폴더(없으면 현재 폴더) / Target folder (default cwd)'),
        mode: z.enum(['local-git', 'local-plain', 'gdocs']).describe('저장 방식 / Storage mode'),
        title: z.string().optional().describe('작품 이름 / Work title'),
        history: z.enum(['git', 'snapshot']).optional().describe('gdocs 모드의 로컬 기록 방식 / Local history for gdocs mode'),
        gdocsHomeDocId: z.string().optional().describe('gdocs 모드: 작품 홈 문서 ID / Home doc id for gdocs mode'),
      },
    },
    guarded(async (args) => {
      const dir = ctx.baseDir(args.dir);
      try {
        const res = await initWorkspace(dir, {
          mode: args.mode,
          ...(args.title ? { title: args.title } : {}),
          ...(args.history ? { history: args.history } : {}),
          ...(args.gdocsHomeDocId ? { gdocsHomeDocId: args.gdocsHomeDocId } : {}),
        });
        const cfg = res.workspace.config;
        return okResult(`《${cfg.title}》을(를) ${modeLabel(cfg.mode)} 방식으로 등록했어요. 원고는 바꾸지 않았어요.`, {
          ok: true,
          root: res.workspace.root,
          config: cfg,
          created: res.created,
          git: res.git ?? null,
          preserved: res.history.preserved,
        });
      } catch (err) {
        if (err instanceof NhError && err.code === 'git-missing') {
          return okResult(err.message, { ok: false, needsGit: true, guidance: err.message, fallbackMode: 'local-plain' });
        }
        throw err;
      }
    }),
  );
}
