import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildIndex } from '../../core/index-build.js';
import { chunkParagraphs } from '../../core/locator.js';
import { putGdocsDoc, readSource, scanSources } from '../../core/sources.js';
import { NhError } from '../../core/errors.js';
import { SOURCE_KINDS } from '../../core/types.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_scan',
    {
      title: '문서 읽기 / Scan sources',
      description:
        '설정집/ 줄거리/ 원고/ 아이디어/ 폴더를 읽어 문서 목록을 갱신하고 새로 생기거나 바뀐 문서를 알려 준다. 원고는 바꾸지 않는다. ' +
        '/ Scan local author folders, update the source registry and report added/changed/removed docs.',
      inputSchema: { workspace: workspaceArg },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    guarded(async ({ workspace }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const report = await scanSources(ws);
      const idx = await buildIndex(ws);
      const parts = [`문서 ${report.total}개를 읽었어요.`];
      if (report.added.length) parts.push(`새 문서 ${report.added.length}개`);
      if (report.changed.length) parts.push(`바뀐 문서 ${report.changed.length}개`);
      if (report.removed.length) parts.push(`없어진 문서 ${report.removed.length}개`);
      if (report.unreadable.length) parts.push(`열 수 없는 문서 ${report.unreadable.length}개`);
      return okResult(parts.join(' · '), { ...report, indexHash: idx.indexHash, counts: idx.counts });
    }),
  );

  server.registerTool(
    'nh_source_put',
    {
      title: 'Google 문서 넘기기 / Submit Google Doc text',
      description:
        'Google 문서 모드: Drive 플러그인으로 읽은 문서 본문과 revisionId를 등록한다. core는 원격에 접근하지 않는다. ' +
        '/ gdocs mode: register document text read by the Drive plugin (fileId, tabId?, revisionId, title, kind, text, chapterNo?).',
      inputSchema: {
        workspace: workspaceArg,
        fileId: z.string().min(1),
        tabId: z.string().optional(),
        revisionId: z.string().min(1),
        title: z.string().min(1),
        kind: z.enum(SOURCE_KINDS).describe('설정집|줄거리|원고|아이디어|기타'),
        text: z.string(),
        chapterNo: z.number().int().positive().optional(),
      },
    },
    guarded(async ({ workspace, ...input }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await putGdocsDoc(ws, {
        fileId: input.fileId,
        revisionId: input.revisionId,
        title: input.title,
        kind: input.kind,
        text: input.text,
        ...(input.tabId ? { tabId: input.tabId } : {}),
        ...(input.chapterNo ? { chapterNo: input.chapterNo } : {}),
      });
      const label = { added: '등록했어요', changed: '새 판본으로 바꿨어요', unchanged: '바뀐 내용이 없어요' }[res.status];
      return okResult(`‘${input.title}’ ${label}.`, { status: res.status, doc: res.meta });
    }),
  );

  server.registerTool(
    'nh_source_get',
    {
      title: '문서 본문 보기 / Get source text',
      description:
        '등록된 문서의 본문을 문단 번호([n])와 함께 조각으로 돌려준다. 추출할 때 인용은 이 본문에서 글자 그대로 복사한다. ' +
        '/ Return a document chunk with paragraph numbers for extraction. Quote text verbatim from this output (without the [n] prefix).',
      inputSchema: {
        workspace: workspaceArg,
        doc: z.string().min(1).describe('문서 id(예: 원고/1화.md 또는 gdocs:<fileId>) / Doc id'),
        fromParagraph: z.number().int().positive().optional().describe('시작 문단(기본 1) / Start paragraph'),
        toParagraph: z.number().int().positive().optional().describe('끝 문단(포함, 맡은 구간의 끝) / Last paragraph (inclusive), e.g. the unit range end'),
        maxChars: z.number().int().min(500).max(50_000).optional().describe('최대 글자 수(기본 6000) / Max chars'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, doc, fromParagraph, toParagraph, maxChars }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const src = await readSource(ws, doc);
      const expected = src.meta.gdocs ? src.meta.gdocs.revisionId : src.meta.normSha;
      if (src.version !== expected) {
        throw new NhError('doc-changed', `${src.meta.id}이(가) 읽은 뒤 바뀌었어요. 먼저 문서 읽기(nh_scan)를 다시 해 주세요.`);
      }
      const chunk = chunkParagraphs(src.text, fromParagraph ?? 1, maxChars ?? 6000, toParagraph);
      const head = `${src.meta.id} · ${chunk.fromParagraph}~${chunk.toParagraph}/${chunk.totalParagraphs}문단` +
        (chunk.nextParagraph ? ` · 다음: fromParagraph=${chunk.nextParagraph}` : toParagraph !== undefined && chunk.toParagraph < chunk.totalParagraphs ? ' · 맡은 구간 끝' : ' · 끝');
      return {
        content: [
          { type: 'text', text: `${head}\n\n${chunk.text}` },
          {
            type: 'text',
            text: JSON.stringify({
              doc: src.meta.id,
              kind: src.meta.kind,
              version: src.version,
              chapterNo: src.meta.chapterNo ?? null,
              fromParagraph: chunk.fromParagraph,
              toParagraph: chunk.toParagraph,
              totalParagraphs: chunk.totalParagraphs,
              nextParagraph: chunk.nextParagraph,
            }),
          },
        ],
      };
    }),
  );
}
