import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listHistory, previewRestore, restoreOp, type RestorePreviewWithNotes } from '../../core/history/index.js';
import { withJosa } from '../../core/josa.js';
import { unreflectRestoredUnlocked } from '../../questions/reflect.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const pathsArg = z
  .array(z.string().min(1))
  .min(1)
  .optional()
  .describe('이 기록의 작품 문서 중 되돌릴 것만(nh_history의 docs, 미리보기의 opDocs). 없으면 전부. / Only these author docs of the entry; omit for all.');

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 기록 시각(UTC 또는 오프셋 포함 ISO)을 이 컴퓨터의 현지 시각 'YYYY-MM-DD HH:mm'으로. 날짜로 거를 때도 이 값을 쓴다. */
export function localStamp(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(0, 16).replace('T', ' ');
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 미리보기를 작가에게 그대로 읽어 줄 수 있는 문장으로. */
function previewText(p: RestorePreviewWithNotes): string {
  const head = p.untouched.length > 0
    ? `${withJosa(`‘${p.title}’`, '을/를')} 문서 ${p.files.length}개만 되돌려요.`
    : `${withJosa(`‘${p.title}’`, '을/를')} 되돌리면 문서 ${p.files.length}개가 바뀌어요.`;
  const lines = [head];
  for (const f of p.files) {
    const d = f.diff;
    if (!d) {
      lines.push(`· ${f.path}`);
      continue;
    }
    const parts: string[] = [];
    if (d.removedLines > 0) parts.push(`${d.removedLines}줄이 빠지고`);
    if (d.addedLines > 0) parts.push(`${d.addedLines}줄이 돌아와요`);
    const summary = f.currentSha === f.restoreToSha ? '이미 되돌릴 내용과 같아요' : parts.length > 0 ? parts.join(' ').replace(/빠지고$/, '빠져요') : '빈 줄만 바뀌어요';
    lines.push(`· ${f.path}: ${summary}.`);
    for (const s of d.removedSample) lines.push(`    빠지는 줄: “${s}”`);
    for (const s of d.addedSample) lines.push(`    돌아오는 줄: “${s}”`);
  }
  return [...lines, ...p.notes, ...p.blocked].join('\n');
}

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_history',
    {
      title: '변경 이력 / History',
      description:
        '하네스가 남긴 변경 기록(확정, 반영, 되돌리기, 작품 등록 등)을 최근 순으로 보여 준다. 각 기록의 docs는 그 기록이 바꾼 작품 문서다(일부 되돌리기의 paths 후보). at은 이 컴퓨터의 현지 시각(작가에게 보여 주고 날짜로 거를 때 쓴다). 읽기 전용. ' +
        '/ List harness history entries; entries[].docs are the author docs each entry changed; entries[].at is local wall-clock time for display and date filtering. Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, limit }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const entries = (await listHistory(ws, limit ?? 20)).map((e) => ({ ...e, at: localStamp(e.ts) }));
      const lines = entries.slice(0, 10).map((e) => {
        const docs = e.docs.length > 0 ? `\n   문서: ${e.docs.join(', ')}` : '';
        return `· ${e.at} ${e.title}${docs}`;
      });
      return okResult(entries.length ? `최근 기록 ${entries.length}건\n${lines.join('\n')}` : '아직 기록이 없어요.', { entries });
    }),
  );

  server.registerTool(
    'nh_restore_preview',
    {
      title: '되돌리기 미리보기 / Restore preview',
      description:
        '기록 하나(또는 그 기록의 문서 일부, paths)를 되돌리면 문서마다 무엇이 빠지고 돌아오는지, 그 뒤에 또 바뀐 문서(conflicts)가 있는지 보여 준다. 결과의 expected를 nh_restore에 그대로 넘긴다. 읽기 전용. ' +
        '/ Preview restoring an entry (optionally only some of its docs via paths): per-file line summary and later-change conflicts. Pass expected to nh_restore. Read-only.',
      inputSchema: { workspace: workspaceArg, opId: z.string().min(1), paths: pathsArg },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, opId, paths }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const p = await previewRestore(ws, opId, paths);
      const expected = Object.fromEntries(p.files.map((f) => [f.path, f.currentSha]));
      return okResult(previewText(p), { ...p, expected });
    }),
  );

  server.registerTool(
    'nh_restore',
    {
      title: '되돌리기 / Restore',
      description:
        '미리보기한 기록의 작품 문서를 되돌린다(paths를 주면 그 문서만, 미리보기와 같은 paths). 작가가 대화에서 미리보기 내용을 확인한 뒤에만 부른다. 미리보기 뒤 파일이 바뀌었으면 거부한다. ' +
        '그 기록 뒤에 또 바뀐 문서(conflicts)가 있으면, 그 변경도 사라진다는 걸 작가가 다시 확인했을 때만 confirmLater=true로 부른다. 확정 기록·질문함 답(.nh/)과 원고는 되돌리지 않고, 작품 등록 때의 첫 기록도 되돌리지 않는다. 되돌린 문서에서 빠진 반영만 미반영으로 돌린다. preserved=false면 되돌린 것을 기록에 남기지 못한 것이다(미보존). ' +
        '/ Restore an entry (or only `paths`) after preview and author confirmation; refuses if files changed since preview, and refuses later-changed files unless confirmLater.',
      inputSchema: {
        workspace: workspaceArg,
        opId: z.string().min(1),
        paths: pathsArg,
        expected: z.record(z.string(), z.string().nullable()).describe('nh_restore_preview의 expected / expected map from preview'),
        confirmLater: z.boolean().optional().describe('그 뒤 변경도 사라지는 걸 작가가 다시 확인함 / author re-confirmed overwriting later changes'),
      },
      annotations: { destructiveHint: true },
    },
    guarded(async ({ workspace, opId, paths, expected, confirmLater }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      // 되돌리기와 질문함 반영 상태 맞추기를 작품 락 하나 안에서 한다.
      let unreflected: string[] = [];
      const res = await restoreOp(ws, opId, expected, {
        ...(paths ? { paths } : {}),
        ...(confirmLater ? { confirmLater } : {}),
        afterRestore: async (restored) => {
          unreflected = await unreflectRestoredUnlocked(ws, restored);
        },
      });
      const which = res.paths.join(', ');
      const msg = res.preserved ? `되돌렸어요(${which}). 되돌린 것도 기록에 남겼어요.` : `되돌렸지만 기록에 남기지 못했어요(미보존): ${res.error ?? ''}`;
      const tail = unreflected.length > 0 ? `\n작가 답 ${unreflected.length}건은 기록은 그대로 두고 '문서 미반영'으로 돌렸어요. 다시 반영할 수 있어요.` : '';
      return okResult(msg + tail, { ...res, unreflected });
    }),
  );
}
