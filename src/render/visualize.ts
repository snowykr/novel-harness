/**
 * Codex 앱 `$visualize` 조각(HTML fragment). visualize 스킬 계약:
 * - <!doctype>/<html>/<head>/<body> 없음, 루트에 고유 id, fetch·XHR·외부 자원 없음, 1MB 미만
 * - 색은 호스트 테마 변수(--foreground, --border, --viz-series-*)로만, 너비 736(기본)/1024(wide)
 * - 최종 응답에 `visualize{"path":"/abs/...html"}` 한 줄
 * 스크립트 없이 정적 인라인 SVG + 표(그림을 못 읽는 경우 대체)로 만든다.
 */
import { withJosa } from '../core/josa.js';
import type { ViewModel } from '../core/types.js';
import {
  egoNetwork,
  focusChapters,
  focusTimeline,
  promiseRows,
  settingsGraph,
  storyFlow,
  worldTree,
} from './derive.js';
import { svgFlow, svgGraph, svgPromises, svgTimeline, svgWorld, timelinePages } from './svg.js';
import { EDGE_KIND_LABEL, ENTITY_TYPE_LABEL, STATUS_LABEL, escapeHtml as esc } from './util.js';

export const VISUALIZE_VIEWS = ['graph', 'timeline', 'flow', 'promises', 'world'] as const;
export type VisualizeView = (typeof VISUALIZE_VIEWS)[number];
export const VISUALIZE_MAX_BYTES = 1_000_000;

const VIEW_TITLE: Record<VisualizeView, string> = {
  graph: '설정 연결',
  timeline: '작중 상대 순서',
  flow: '화별 긴장도와 분량',
  promises: '복선 지도',
  world: '세계 설정 분류',
};

/** 조각 안 CSS: 루트 id로 범위를 묶고, 색은 호스트 테마 변수만 쓴다. */
function css(root: string): string {
  const r = `#${root}`;
  return `<style>
${r}{display:flex;flex-direction:column;gap:calc(var(--font-size-base,14px)*.75);color:var(--foreground)}
${r} .nh-svg{display:block;width:100%;height:auto;font-family:inherit}
${r} .nh-svg text{fill:var(--foreground);font-size:12px}
${r} .nh-empty,${r} .nh-axis,${r} .nh-esub,${r} .nh-elabel,${r} .nh-olabel,${r} .nh-colhead{fill:var(--muted-foreground)!important}
${r} .nh-arrowhead{fill:var(--muted-foreground)}
${r} .nh-stripe-a{fill:color-mix(in srgb,var(--viz-series-1) 20%,transparent)} ${r} .nh-stripe-b{fill:color-mix(in srgb,var(--viz-series-1) 45%,transparent)}
${r} .nh-grid,${r} .nh-colsep,${r} .nh-tree{stroke:var(--border);fill:none}
${r} .nh-edge line{stroke:var(--viz-series-1);stroke-width:2}
${r} .nh-edge.k-membership line{stroke:var(--viz-series-2)} ${r} .nh-edge.k-location line{stroke:var(--viz-series-3)} ${r} .nh-edge.k-ownership line{stroke:var(--viz-series-4)} ${r} .nh-edge.k-rule-applies-to line{stroke:var(--viz-series-5)}
${r} .nh-edge.s-candidate line,${r} .nh-edge.s-recheck line,${r} .nh-oedge.s-candidate path{stroke-dasharray:6 4}
${r} .nh-edge.ended line{stroke:var(--muted-foreground);opacity:.6}
${r} .nh-elabel-bg{fill:var(--background);stroke:var(--border)}
${r} .nh-shape{stroke:var(--background);stroke-width:2.5}
${r} .t-character .nh-shape{fill:var(--viz-series-1)} ${r} .t-faction .nh-shape{fill:var(--viz-series-2)} ${r} .t-place .nh-shape{fill:var(--viz-series-3)} ${r} .t-item .nh-shape{fill:var(--viz-series-4)} ${r} .t-rule .nh-shape{fill:var(--viz-series-5)}
${r} .nh-node.s-candidate .nh-shape{stroke:var(--foreground);stroke-dasharray:3 3}
${r} .nh-ini{fill:var(--background)!important;font-weight:600}
${r} .nh-nlabel{font-weight:500;paint-order:stroke;stroke:var(--background);stroke-width:4px}
${r} .nh-ring{fill:none;stroke:var(--red);stroke-width:2.5}
${r} .nh-badge circle{fill:var(--red)} ${r} .nh-badge.q circle{fill:var(--purple)} ${r} .nh-badge text{fill:var(--background)!important;font-size:10px}
${r} .nh-lane{fill:transparent;stroke:var(--border)} ${r} .nh-lanelabel{font-weight:600}
${r} .nh-same{stroke:var(--muted-foreground);stroke-dasharray:2 3}
${r} .nh-oedge path{fill:none;stroke:var(--muted-foreground);stroke-width:1.6} ${r} .nh-oedge.conflict path{stroke:var(--red);stroke-width:2.4}
${r} .nh-event rect{fill:var(--card);stroke:var(--foreground);stroke-width:1.4} ${r} .nh-event.unordered rect,${r} .nh-event.s-candidate rect{stroke-dasharray:4 3} ${r} .nh-event.cycle rect{stroke:var(--red)} ${r} .nh-event.echo rect{fill:var(--muted)} ${r} .nh-event.flashback rect{stroke-dasharray:2 2;stroke-width:2}
${r} .nh-olabel{font-size:11px;paint-order:stroke;stroke:var(--background);stroke-width:4px}
${r} .nh-etitle{font-weight:600} ${r} .nh-ebadge{fill:var(--purple)!important;font-size:10.5px}
${r} .nh-arc rect{fill:color-mix(in srgb,var(--viz-series-2) 18%,transparent)}
${r} .nh-bar{fill:color-mix(in srgb,var(--viz-series-1) 35%,transparent)} ${r} .nh-tension{fill:none;stroke:var(--viz-series-1);stroke-width:2.2} ${r} .nh-tdot{fill:var(--viz-series-1)} ${r} .nh-flow-issue{fill:var(--red)}
${r} .nh-axis.nohook{fill:var(--orange)!important;font-weight:600}
${r} .nh-pbar:not(.open){fill:var(--viz-series-1)} ${r} .nh-prow.past .nh-pbar{fill:var(--red)}
${r} .nh-pplant{fill:var(--background);stroke:var(--viz-series-1);stroke-width:2} ${r} .nh-ppay{fill:var(--green)}
${r} .nh-target{fill:color-mix(in srgb,var(--green) 18%,transparent)} ${r} .nh-rec{fill:none;stroke:var(--purple);stroke-dasharray:5 3}
${r} .nh-now{stroke:var(--primary);stroke-dasharray:4 3} ${r} .nh-pflag{fill:var(--orange)!important;font-weight:600}
${r} .nh-wl.root{font-size:14px;font-weight:600} ${r} .nh-wl.group{font-weight:600} ${r} .nh-wl.s-candidate{fill:var(--purple)}
${r} .viz-legend{display:flex;flex-wrap:wrap;gap:4px 14px}
${r} .viz-legend span{display:inline-flex;align-items:center;gap:6px}
${r} .sw{display:inline-block;width:10px;height:10px;border-radius:50%}
</style>`;
}

function tableHtml(caption: string, head: string[], rows: (string | number)[][]): string {
  if (!rows.length) return '';
  return `<div class="table-responsive"><table class="table table-sm"><caption class="sr-only">${esc(caption)}</caption><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export interface FragmentOptions {
  focus?: string;
  wide?: boolean;
}

/**
 * 조각 HTML을 만든다. 같은 입력이면 같은 출력(루트 id는 보기·indexHash에서 만든다).
 * n화 시점 그림은 공개 투영(cutToReveal)한 뷰 모델을 주면 된다(vm.project.revealedThrough).
 */
export function renderVisualizeFragment(vm: ViewModel, view: VisualizeView, opts: FragmentOptions = {}): string {
  const upto = vm.project.revealedThrough;
  const width = opts.wide ? 1024 : 736;
  const root = `nh-viz-${view}-${(vm.project.indexHash ?? 'x').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'x'}`;
  const nameOf = (id: string) => vm.entities.find((e) => e.id === id)?.name ?? id;
  let svg = '';
  let legend = '';
  let table = '';
  let title = `${vm.project.title} · ${VIEW_TITLE[view]}`;
  switch (view) {
    case 'graph': {
      let ids: Set<string> | undefined;
      if (opts.focus) {
        const ego = egoNetwork(vm, opts.focus, { maxNodes: 24, maxEdges: 40 });
        ids = new Set(ego.nodes.map((n) => n.id));
        if (ego.center) title = `${vm.project.title} · ${ego.center.name} 중심 연결`;
      }
      const g = settingsGraph(vm, { width, height: Math.round(width * 0.66), ...(ids ? { ids } : {}) });
      if (upto) title += ` · ${upto}화까지`;
      svg = svgGraph(g, vm, upto ?? Math.max(0, ...vm.chapters.map((c) => c.no)));
      legend = (['character', 'faction', 'place', 'item', 'rule'] as const)
        .map((t, i) => `<span><i class="sw" style="background:var(--viz-series-${i + 1})"></i>${esc(ENTITY_TYPE_LABEL[t])}</span>`)
        .join('') + '<span>점선 = 미확정</span>';
      table = tableHtml('연결 목록', ['A', '연결', 'B', '종류', '상태'], g.edges.map((e) => [nameOf(e.from), e.label, nameOf(e.to), EDGE_KIND_LABEL[e.kind] ?? e.kind, STATUS_LABEL[e.status]]));
      break;
    }
    case 'timeline': {
      const { tl, center } = focusTimeline(vm, opts.focus);
      if (center) title += ` · ${withJosa(center.name, '이/가')} 나오는 사건`;
      if (upto) title += ` · ${upto}화까지`;
      // 단계가 많으면 줄여 그리지 않고 읽을 수 있는 칸 수씩 끊어 위아래로 쌓는다.
      const pages = timelinePages(tl, width);
      svg = pages.map((cols) => svgTimeline(tl, vm, { width, ...(pages.length > 1 ? { cols } : {}) })).join('\n');
      legend = (pages.length > 1 ? `<span>단계가 많아 ${pages.length}줄로 나눴어요(윗줄 끝 → 아랫줄 처음, 줄을 넘는 화살표는 표로 보기에 있어요)</span>` : '') + '<span>왼쪽 → 오른쪽 = 작중 순서(간격 비례 아님)</span><span>점선 상자 = 순서 미정</span><span style="color:var(--red)">빨간 선 = 순서 충돌</span>' + (tl.events.some((e) => e.flashback) ? '<span>‘회상’ = 서술한 화가 아니라 작중 시점에 놓음</span>' : '');
      const evName = (id: string) => {
        const ev = vm.events.find((e) => e.id === id);
        return ev ? `${ev.flashback ? '(회상) ' : ''}${ev.title}` : id;
      };
      table = tableHtml('사건 순서', ['앞', '뒤', '간격', '상태'], tl.edges.map((e) => [evName(e.from), evName(e.to), e.label, STATUS_LABEL[e.status]]));
      break;
    }
    case 'flow': {
      const focused = focusChapters(vm, opts.focus);
      if (focused.center) title += ` · ${withJosa(focused.center.name, '이/가')} 나오는 화`;
      if (upto) title += ` · ${upto}화까지`;
      const f = storyFlow(focused.vm);
      svg = svgFlow(f.chapters, focused.vm, { width });
      legend = '<span>선 = 긴장도(1~5)</span><span>막대 = 분량</span><span>⚠ = 훅 없음</span>';
      table = tableHtml('화별 흐름', ['화', '제목', '긴장도', '분량(자)'], f.chapters.map((c) => [`${c.no}화`, c.title ?? '', c.tension ?? '', c.wordCount ?? '']));
      break;
    }
    case 'promises': {
      const p = promiseRows(vm);
      svg = svgPromises(p.rows, p.lastChapter, p.maxChapter, vm, { width });
      legend = '<span>막대 = 심은 화 → 회수한 화</span><span>빗금 = 회수 전</span><span>옅은 칸 = 회수 목표</span><span>점선 칸 = 추천 구간</span>';
      table = tableHtml('복선 목록', ['복선', '심은 화', '회수', '계획'], p.rows.map((r) => [r.title, r.planted ? `${r.planted}화` : '', typeof r.payoff === 'number' ? `${r.payoff}화` : '회수 전', r.plan ?? '비어 있음']));
      break;
    }
    case 'world': {
      const t = worldTree(vm, ENTITY_TYPE_LABEL);
      svg = svgWorld(t, { width });
      table = '';
      break;
    }
  }
  // 조각에는 tabindex를 넣지 않는다(visualize 계약).
  svg = svg.replace(/ tabindex="0"/g, '').replace(/ role="button"/g, '');
  const html = `${css(root)}
<div id="${root}" class="nh-viz" aria-label="${esc(title)}">
<h2>${esc(title)}</h2>
${svg}
${legend ? `<div class="viz-legend text-small">${legend}</div>` : ''}
${table ? `<details><summary class="text-small">표로 보기</summary>${table}</details>` : ''}
</div>
`;
  return html;
}

/** 최종 응답에 그대로 넣을 한 줄. */
export function visualizeLine(absPath: string, wide?: boolean): string {
  return `visualize${JSON.stringify(wide ? { path: absPath, mode: 'wide' } : { path: absPath })}`;
}
