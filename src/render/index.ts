/**
 * 렌더링 진입점: 뷰 모델을 만들고 `검수/` 아래에만 쓴다(작가 문서·원고·원장은 건드리지 않음).
 * - renderAll: 검수/한눈에.html + 검수/리포트.md + 검수/그림/*.mmd
 * - exportReader: 검수/독자용-<N>화까지.html (직렬화 전에 공개 범위로 자름)
 * - writeVisualize: 검수/visualize/<view>.html ($visualize 조각)
 */
import path from 'node:path';
import { atomicWrite, ensureDir } from '../core/fsx.js';
import { NhError } from '../core/errors.js';
import { REVIEW_DIR, type Workspace } from '../core/workspace.js';
import type { ViewModel } from '../core/types.js';
import { renderDashboard } from './dashboard.js';
import { STALE_REVIEW_TEXT, reviewSummary, summaryCountsLine } from './derive.js';
import { flowMermaid, graphMermaid, promiseGanttMermaid, tensionMermaid, timelineMermaid, worldMermaid, type MermaidResult } from './mermaid.js';
import { renderReport } from './report.js';
import { buildViewModel, cutToReveal, loadRevealContext } from './view-model.js';
import { VISUALIZE_MAX_BYTES, renderVisualizeFragment, visualizeLine, type VisualizeView } from './visualize.js';
import { safeFileName } from './util.js';

export * from './view-model.js';
export * from './derive.js';
export * from './mermaid.js';
export { renderReport, reportTitle } from './report.js';
export { renderDashboard, DASHBOARD_TABS } from './dashboard.js';
export { renderVisualizeFragment, visualizeLine, VISUALIZE_VIEWS, VISUALIZE_MAX_BYTES } from './visualize.js';

export const RENDER_PATHS = {
  dashboard: `${REVIEW_DIR}/한눈에.html`,
  report: `${REVIEW_DIR}/리포트.md`,
  figures: `${REVIEW_DIR}/그림`,
  visualize: `${REVIEW_DIR}/visualize`,
} as const;

/**
 * Markdown 링크용 로컬 파일 주소(Codex 앱이 절대경로 링크를 로컬 파일로 연다).
 * 경로 조각마다 퍼센트 인코딩(공백·#·%·?·괄호 등, 한글은 그대로)하고 구분자는 '/'.
 * 윈도우 경로는 한 가지 모양 '/C:/Users/...'(앞 '/' + 드라이브, 백슬래시 없음)으로 만든다.
 */
export function fileLink(abs: string, hash?: string, sep: string = path.sep): string {
  const parts = abs.split(sep === '\\' ? /[\\/]/ : sep);
  const enc = (seg: string) => (/^[A-Za-z]:$/.test(seg) ? seg : encodePathSegment(seg));
  const joined = parts.map(enc).join('/');
  const p = /^[A-Za-z]:\//.test(joined) ? `/${joined}` : joined;
  return `${p}${hash ? `#${encodePathSegment(hash)}` : ''}`;
}

/** 경로 조각 퍼센트 인코딩. ASCII 안전 글자와 비ASCII(한글)는 그대로 두어 읽기 쉽게 한다. */
function encodePathSegment(seg: string): string {
  return seg.normalize('NFC').replace(/[^A-Za-z0-9\-._~\u0080-\uFFFF]/g, (c) =>
    [...Buffer.from(c, 'utf8')].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join(''),
  );
}

/** Markdown에서 다른 파일을 가리키는 상대 링크(같은 폴더 기준, 조각마다 인코딩). */
export function relativeLink(fromFile: string, toFile: string, hash?: string): string {
  const rel = path.relative(path.dirname(fromFile), toFile).split(path.sep).map(encodePathSegment).join('/');
  return `${rel}${hash ? `#${encodePathSegment(hash)}` : ''}`;
}

/**
 * 그림용 뷰 모델. upto가 있으면 독자용 내보내기와 같은 공개 투영(cutToReveal)을 더한다.
 * nh_view·nh_visualize·nh_export_reader가 모두 이 함수를 거친다(초점·배치·표·Mermaid는 그 뒤).
 */
export async function viewModelAt(ws: Workspace, upto?: number): Promise<ViewModel> {
  const { vm, index, registry } = await buildViewModel(ws);
  if (upto === undefined) return vm;
  if (!Number.isInteger(upto) || upto < 1) throw new NhError('bad-input', '몇 화까지 볼지 1 이상의 화 번호로 알려 주세요.');
  return cutToReveal(vm, upto, await loadRevealContext(ws, index, registry));
}

export interface MermaidFigures {
  graph: MermaidResult;
  timeline: MermaidResult;
  flow: MermaidResult;
  tension: MermaidResult;
  promises: MermaidResult;
  world: MermaidResult;
}

export const FIGURE_FILES: Record<keyof MermaidFigures, string> = {
  graph: '설정 연결.mmd',
  timeline: '작중 순서.mmd',
  flow: '스토리 흐름.mmd',
  tension: '긴장도와 분량.mmd',
  promises: '복선 지도.mmd',
  world: '세계 설정.mmd',
};

export function allFigures(vm: ViewModel): MermaidFigures {
  return {
    graph: graphMermaid(vm, { full: true }),
    timeline: timelineMermaid(vm),
    flow: flowMermaid(vm),
    tension: tensionMermaid(vm),
    promises: promiseGanttMermaid(vm),
    world: worldMermaid(vm),
  };
}

export interface RenderAllResult {
  vm: ViewModel;
  dashboard: string;
  report: string;
  figures: string[];
  link: string;
  summary: string;
}

/** 작가용 전체판 + 리포트 + Mermaid 원본을 쓴다. */
export async function renderAll(ws: Workspace): Promise<RenderAllResult> {
  const { vm } = await buildViewModel(ws);
  const dashboard = ws.abs(RENDER_PATHS.dashboard);
  const report = ws.abs(RENDER_PATHS.report);
  const figDir = ws.abs(RENDER_PATHS.figures);
  await ensureDir(figDir);
  const link = `[검수판 보기](${fileLink(dashboard)})`;
  await atomicWrite(dashboard, renderDashboard(vm));
  await atomicWrite(report, renderReport(vm, { dashboardLink: `[검수판 보기](${relativeLink(report, dashboard)})` }));
  const figs = allFigures(vm);
  const figures: string[] = [];
  for (const [k, file] of Object.entries(FIGURE_FILES) as [keyof MermaidFigures, string][]) {
    const abs = path.join(figDir, safeFileName(file));
    await atomicWrite(abs, `${figs[k].code}\n`);
    figures.push(abs);
  }
  const s = reviewSummary(vm);
  const counts = `인물·설정 ${vm.entities.length}개, 사건 ${vm.events.length}개, 화 ${vm.chapters.length}개, 복선 ${vm.promises.length}개`;
  const review = !s.reviewed
    ? '아직 검수 전이에요'
    : s.stale
      ? STALE_REVIEW_TEXT.replace(/\.$/, '')
      : `검수 범위 ${s.scopeLabel}, 상태 ${s.state}: ${summaryCountsLine(s)}${s.skipped ? ` · 검사하지 않은 칸 ${s.skipped}개` : ''}${s.allPass ? ' · 전부 통과' : ''}`;
  return { vm, dashboard, report, figures, link, summary: `검수판을 새로 만들었어요. ${counts}. ${review}.` };
}

export interface ExportReaderResult {
  file: string;
  link: string;
  summary: string;
  uptoChapter: number;
  counts: { entities: number; events: number; promises: number; chapters: number };
}

/** 독자용 HTML: 공개 범위(uptoChapter 화까지)로 자른 뷰 모델만 직렬화한다. */
export async function exportReader(ws: Workspace, uptoChapter: number): Promise<ExportReaderResult> {
  if (!Number.isInteger(uptoChapter) || uptoChapter < 1) throw new NhError('bad-input', '몇 화까지 공개할지 1 이상의 화 번호로 알려 주세요.');
  const cut = await viewModelAt(ws, uptoChapter);
  const file = ws.abs(`${REVIEW_DIR}/${safeFileName(`독자용-${uptoChapter}화까지.html`)}`);
  await ensureDir(path.dirname(file));
  await atomicWrite(file, renderDashboard(cut));
  return {
    file,
    link: `[독자용 보기](${fileLink(file)})`,
    uptoChapter,
    counts: { entities: cut.entities.length, events: cut.events.length, promises: cut.promises.length, chapters: cut.chapters.length },
    summary: `${uptoChapter}화까지 공개된 내용만 담은 독자용 보기를 만들었어요. 그 뒤 화의 인용·요약·계획과 검수 자료는 넣지 않았어요.`,
  };
}

export interface VisualizeResult {
  path: string;
  line: string;
  bytes: number;
  view: VisualizeView;
}

/** $visualize 조각을 쓰고, 에이전트가 최종 응답에 그대로 넣을 줄을 돌려준다. */
export async function writeVisualize(ws: Workspace, view: VisualizeView, opts: { focus?: string; upto?: number; wide?: boolean } = {}): Promise<VisualizeResult> {
  const vm = await viewModelAt(ws, opts.upto);
  const html = renderVisualizeFragment(vm, view, { ...(opts.focus ? { focus: opts.focus } : {}), ...(opts.wide ? { wide: opts.wide } : {}) });
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes >= VISUALIZE_MAX_BYTES) throw new NhError('too-large', '그림이 너무 커요(1MB 이상). 중심 인물이나 화 범위를 좁혀 주세요.');
  const name = `${view}${opts.focus ? `-${focusSlug(opts.focus)}` : ''}${opts.upto ? `-upto-${opts.upto}` : ''}${opts.wide ? '-wide' : ''}.html`;
  const file = ws.abs(`${RENDER_PATHS.visualize}/${name}`);
  await ensureDir(path.dirname(file));
  await atomicWrite(file, html);
  return { path: file, line: visualizeLine(file, opts.wide), bytes, view };
}

/** 조각 파일명은 ASCII 소문자-하이픈(visualize 계약). 한국어 이름은 코드값 해시로. */
function focusSlug(s: string): string {
  const ascii = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (ascii) return ascii.slice(0, 24);
  let h = 0;
  for (const ch of s) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return `f${h.toString(36)}`;
}
