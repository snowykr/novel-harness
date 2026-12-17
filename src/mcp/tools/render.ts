import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';
import {
  RENDER_PATHS,
  exportReader,
  fence,
  fileLink,
  flowMermaid,
  focusChapters,
  focusTimeline,
  graphMermaid,
  promiseGanttMermaid,
  renderAll,
  tensionMermaid,
  timelineMermaid,
  worldMermaid,
  writeVisualize,
  VISUALIZE_VIEWS,
  viewModelAt,
  type MermaidResult,
} from '../../render/index.js';

const VIEW_KINDS = ['graph', 'timeline', 'flow', 'promises', 'world'] as const;

/** 렌더링 도구: 모두 작가 문서를 읽기만 하고 `검수/` 아래에만 쓴다. */
export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_render',
    {
      title: '검수판 만들기 / Render dashboard',
      description:
        '작품 전체판(검수/한눈에.html: 개요·설정 연결·타임라인·스토리 흐름·복선·세계 설정·검수 리포트), 작가용 리포트(검수/리포트.md), Mermaid 원본(검수/그림/*.mmd)을 다시 만든다. ' +
        '작가 문서와 원고는 고치지 않고 검수/ 폴더에만 쓴다. 결과의 link를 그대로 보여 주면 작가가 눌러 연다(#graph 같은 탭 주소도 가능). ' +
        '/ Regenerates the offline dashboard, author report and .mmd figures under 검수/ only. Returns absolute paths, a markdown link and a Korean summary.',
      inputSchema: { workspace: workspaceArg },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ workspace }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const r = await renderAll(ws);
      const tabs = Object.fromEntries(['overview', 'graph', 'timeline', 'flow', 'promises', 'world', 'report'].map((t) => [t, fileLink(r.dashboard, t)]));
      return okResult(`${r.summary}\n${r.link}`, {
        dashboard: r.dashboard,
        report: r.report,
        figures: r.figures,
        link: r.link,
        tabs,
        summary: r.summary,
      });
    }),
  );

  server.registerTool(
    'nh_view',
    {
      title: '채팅용 그림 / Chat view (Mermaid)',
      description:
        '채팅에 넣을 작은 그림(Mermaid)과 그림이 안 보일 때 쓸 표를 돌려준다. kind: graph(중심 인물 1단계, 12노드·15연결 이내), timeline(작중 상대 순서 flowchart LR), flow(아크·화 흐름 + 긴장도), promises(복선 gantt, 가로축=화 번호), world(세계 설정 mindmap). ' +
        'focus는 중심 인물·설정 이름(graph: 그 중심 1단계, timeline: 그가 나오는 사건, flow: 그가 나오는 화). ' +
        'upto는 n화까지 독자에게 드러난 것만(모든 kind, 독자용 내보내기와 같은 공개 범위: 그 화까지 원고에 나온 이름·관계·사건, 계획·검수 자료 제외). 파일을 쓰지 않는 읽기 전용. ' +
        '/ Returns small Mermaid diagrams plus markdown table fallback. upto applies the reader projection to every kind; focus applies to graph, timeline and flow. Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        kind: z.enum(VIEW_KINDS).describe('graph | timeline | flow | promises | world'),
        focus: z.string().min(1).optional().describe('중심 엔티티 이름 또는 별칭(graph·timeline·flow) / Focus entity'),
        upto: z.number().int().positive().optional().describe('n화까지 공개된 것만(모든 kind) / Only what is revealed through chapter n'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, kind, focus, upto }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const vm = await viewModelAt(ws, upto);
      // n화까지 보기에는 작품 전체판(뒤 화 포함) 링크를 달지 않는다.
      const full = upto ? undefined : `[전체판](${fileLink(ws.abs(RENDER_PATHS.dashboard), kind)})`;
      const link = full ? { dashboardLink: full } : {};
      const results: MermaidResult[] = [];
      switch (kind) {
        case 'graph':
          results.push(graphMermaid(vm, { ...(focus ? { focus } : {}), ...link }));
          break;
        case 'timeline': {
          const { tl } = focusTimeline(vm, focus);
          results.push(timelineMermaid(vm, { maxNodes: 12, tl, ...link }));
          break;
        }
        case 'flow': {
          const f = focusChapters(vm, focus).vm;
          results.push(flowMermaid(f), tensionMermaid(f));
          break;
        }
        case 'promises':
          results.push(promiseGanttMermaid(vm));
          break;
        case 'world':
          results.push(worldMermaid(vm));
          break;
      }
      const text = results.map((r) => `${fence(r.code)}\n${r.caption}\n\n${r.table}`).join('\n\n');
      return okResult(text, {
        kind,
        mermaid: results.map((r) => r.code),
        captions: results.map((r) => r.caption),
        tables: results.map((r) => r.table),
        omitted: results[0]?.omitted ?? null,
        dashboardHint: upto
          ? `${upto}화까지 보기예요. 작품 전체판 링크는 보여 주지 말고, 파일이 필요하면 nh_export_reader(uptoChapter=${upto})로 만든 링크를 보여 주세요.`
          : '전체판이 아직 없으면 nh_render로 만든 뒤 링크를 보여 주세요.',
      });
    }),
  );

  server.registerTool(
    'nh_export_reader',
    {
      title: '독자용 보기 내보내기 / Export reader view',
      description:
        'uptoChapter 화까지 공개된 내용만 담은 독자용 HTML(검수/독자용-N화까지.html)을 만든다. 그 뒤 화의 인용·요약·관계 변화·복선 계획과 검수 자료(지적·질문·범위)는 직렬화 전에 모두 뺀다. ' +
        '작가 문서는 고치지 않는다. / Writes a spoiler-safe reader HTML cut to chapter uptoChapter before serialization; writes only under 검수/.',
      inputSchema: {
        workspace: workspaceArg,
        uptoChapter: z.number().int().positive().describe('공개 범위 마지막 화 / Last revealed chapter'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ workspace, uptoChapter }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const r = await exportReader(ws, uptoChapter);
      return okResult(`${r.summary}\n${r.link}`, r);
    }),
  );

  server.registerTool(
    'nh_visualize',
    {
      title: '앱 안 그림 조각 / Codex app $visualize fragment',
      description:
        'Codex 앱 대화 안에 띄울 그림 조각(HTML, 1MB 미만, 외부 요청 없음, 인라인 SVG)을 검수/visualize/에 쓴다. view: graph | timeline | flow | promises | world. wide=true면 넓은 화면(1024px). ' +
        '돌려받은 line(`visualize{"path":"/abs/...html"}`)을 최종 응답에 한 줄로 그대로 넣어야 그림이 보인다. 파일 경로나 링크는 따로 알리지 않는다. ' +
        '/ Writes an inline-SVG HTML fragment for the Codex app visualize surface and returns the exact `visualize{...}` line to print on its own line in the final reply.',
      inputSchema: {
        workspace: workspaceArg,
        view: z.enum(VISUALIZE_VIEWS),
        focus: z.string().min(1).optional().describe('중심 엔티티(graph·timeline·flow) / Focus entity'),
        upto: z.number().int().positive().optional().describe('n화까지 공개된 것만(모든 view) / Only what is revealed through chapter n'),
        wide: z.boolean().optional().describe('넓은 화면(1024px) / Wide mode'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ workspace, view, focus, upto, wide }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const r = await writeVisualize(ws, view, { ...(focus ? { focus } : {}), ...(upto ? { upto } : {}), ...(wide ? { wide } : {}) });
      return okResult(`최종 응답에 아래 한 줄을 그대로 넣어 주세요.\n${r.line}`, r);
    }),
  );
}
