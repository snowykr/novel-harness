/**
 * 서버 쪽 인라인 SVG 생성기(순수 함수). 색은 class로만 정하고, 대시보드·$visualize 조각이 각자 CSS로 칠한다.
 * 모든 텍스트는 escapeHtml을 거친다. data-* 속성은 대시보드 상호작용(시점 슬라이더, 상세 패널)에 쓴다.
 */
import type { ViewModel } from '../core/types.js';
import {
  lanesOfEvent,
  type Graph,
  type FlowChapter,
  type PromiseRow,
  type RelativeTimeline,
  type WorldTree,
} from './derive.js';
import { EDGE_KIND_LABEL, ENTITY_TYPE_LABEL, STATUS_LABEL, escapeHtml as esc } from './util.js';

const r1 = (n: number) => Math.round(n * 10) / 10;
function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
function svgOpen(w: number, h: number, label: string, cls: string): string {
  return `<svg class="nh-svg ${cls}" viewBox="0 0 ${r1(w)} ${r1(h)}" width="100%" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`;
}
/** 마커·패턴 정의. 숨은 탭의 SVG에 있는 정의는 그려지지 않으므로 그림마다 고유 id를 쓴다. */
function defs(id: string): string {
  return `<defs><marker id="nh-arrow-${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" class="nh-arrowhead"/></marker>` +
    `<pattern id="nh-stripe-${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" class="nh-stripe-a"/><rect width="4" height="8" class="nh-stripe-b"/></pattern></defs>`;
}

// ───────────────────────── 설정 연결 그래프 ─────────────────────────

/** asOf: 이 화 시점에 끝난 관계(validTo < asOf)는 회색(ended). 대시보드는 슬라이더가 다시 정한다. */
export function svgGraph(g: Graph, vm: ViewModel, asOf?: number, defsId = 'graph'): string {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const parts: string[] = [svgOpen(g.width, g.height, `${vm.project.title} 설정 연결 그래프`, 'nh-graph'), defs(defsId)];
  if (!g.nodes.length) {
    parts.push(`<text x="${g.width / 2}" y="${g.height / 2}" class="nh-empty" text-anchor="middle">아직 확인된 인물·설정이 없어요</text></svg>`);
    return parts.join('');
  }
  parts.push('<g class="nh-edges">');
  for (const e of g.edges) {
    const a = byId.get(e.from)!;
    const b = byId.get(e.to)!;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    // 노드 반지름만큼 줄여 화살표가 보이게 한다.
    const ax = a.x + (dx / d) * 18;
    const ay = a.y + (dy / d) * 18;
    const bx = b.x - (dx / d) * 20;
    const by = b.y - (dy / d) * 20;
    const ended = typeof e.validTo === 'number' && asOf !== undefined && e.validTo < asOf;
    const cls = `nh-edge k-${e.kind} s-${e.status}${ended ? ' ended' : ''}`;
    const vf = typeof e.validFrom === 'number' ? ` data-vf="${e.validFrom}"` : '';
    const vt = typeof e.validTo === 'number' ? ` data-vt="${e.validTo}"` : '';
    const label = clip(e.label, 10);
    const lw = Math.max(28, label.length * 12 + 10);
    parts.push(
      `<g class="${cls}" data-edge="${esc(e.id)}" data-from="${esc(e.from)}" data-to="${esc(e.to)}"${vf}${vt}>` +
        `<title>${esc(`${a.name} → ${b.name}: ${e.label} (${EDGE_KIND_LABEL[e.kind] ?? e.kind}, ${STATUS_LABEL[e.status]})`)}</title>` +
        `<line x1="${r1(ax)}" y1="${r1(ay)}" x2="${r1(bx)}" y2="${r1(by)}"${e.directed ? ` marker-end="url(#nh-arrow-${defsId})"` : ''}/>` +
        `<rect class="nh-elabel-bg" x="${r1(mx - lw / 2)}" y="${r1(my - 9)}" width="${lw}" height="18" rx="4"/>` +
        `<text class="nh-elabel" x="${r1(mx)}" y="${r1(my + 4)}" text-anchor="middle">${esc(label)}</text></g>`,
    );
  }
  parts.push('</g><g class="nh-nodes">');
  for (const n of g.nodes) {
    const cls = `nh-node t-${n.type} s-${n.status}${n.issues ? ' has-issue' : ''}${n.questions ? ' has-question' : ''}`;
    const fc = n.firstChapter ? ` data-first="${n.firstChapter}"` : '';
    const shape = n.type === 'character'
      ? `<circle class="nh-shape" cx="${n.x}" cy="${n.y}" r="16"/>`
      : n.type === 'place'
        ? `<polygon class="nh-shape" points="${n.x},${r1(n.y - 18)} ${r1(n.x + 18)},${n.y} ${n.x},${r1(n.y + 18)} ${r1(n.x - 18)},${n.y}"/>`
        : n.type === 'rule'
          ? `<polygon class="nh-shape" points="${hexPoints(n.x, n.y, 17)}"/>`
          : `<rect class="nh-shape" x="${r1(n.x - 15)}" y="${r1(n.y - 15)}" width="30" height="30" rx="${n.type === 'faction' ? 8 : 3}"/>`;
    const ring = n.issues ? `<circle class="nh-ring" cx="${n.x}" cy="${n.y}" r="23"/>` : '';
    const badge = n.issues || n.questions
      ? `<g class="nh-badge${n.issues ? '' : ' q'}"><circle cx="${r1(n.x + 15)}" cy="${r1(n.y - 15)}" r="8"/><text x="${r1(n.x + 15)}" y="${r1(n.y - 11.5)}" text-anchor="middle">${n.issues ? n.issues : '?'}</text></g>`
      : '';
    parts.push(
      `<g class="${cls}" data-id="${esc(n.id)}"${fc} tabindex="0" role="button" aria-label="${esc(`${n.name} (${ENTITY_TYPE_LABEL[n.type]}, ${STATUS_LABEL[n.status]})`)}">` +
        `<title>${esc(`${n.name} · ${ENTITY_TYPE_LABEL[n.type]} · ${STATUS_LABEL[n.status]}`)}</title>${ring}${shape}` +
        `<text class="nh-ini" x="${n.x}" y="${r1(n.y + 4)}" text-anchor="middle">${esc(n.name.slice(0, 1))}</text>` +
        `<text class="nh-nlabel" x="${n.x}" y="${r1(n.y + 34)}" text-anchor="middle">${esc(clip(n.name, 9))}</text>${badge}</g>`,
    );
  }
  parts.push('</g></svg>');
  return parts.join('');
}

function hexPoints(x: number, y: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    pts.push(`${r1(x + r * Math.cos(a))},${r1(y + r * Math.sin(a))}`);
  }
  return pts.join(' ');
}

// ───────────────────────── 작중 상대 순서 ─────────────────────────

/** 사건 칸 하나의 최소 너비. 이보다 좁히면 사건 이름을 읽을 수 없어 가로 스크롤이나 쪽 나눔으로 넘긴다. */
export const TIMELINE_MIN_COL_W = 176;
const TL_LANE_W = 74;
const TL_PAD_R = 20;

export interface TimelineSvgOptions {
  /** 칸 너비를 정할 기준 너비. 칸이 많으면 이보다 넓어진다. */
  width?: number;
  /** 이 단계 범위만 그린다(쪽 나눔). [from, to) — 0부터, '순서 미정' 칸은 layers. */
  cols?: [number, number];
  /**
   * 가로 스크롤(대시보드): 축소하지 않고 실제 픽셀 크기로 그려 가로 스크롤 상자에 넣고,
   * 인물 이름 칸은 HTML로 왼쪽에 붙여 둔다(스크롤해도 보임). 반환값이 SVG가 아니라 감싼 HTML이 된다.
   */
  scroll?: boolean;
}

export function svgTimeline(tl: RelativeTimeline, vm: ViewModel, opts: TimelineSvgOptions = {}): string {
  const hasIsolated = tl.events.some((e) => e.isolated);
  const allCols = tl.layers + (hasIsolated ? 1 : 0);
  const [c0, c1] = opts.cols ?? [0, allCols];
  const colOf = (e: { isolated: boolean; layer: number }) => (e.isolated ? tl.layers : e.layer);
  const events = tl.events.filter((e) => colOf(e) >= c0 && colOf(e) < c1);
  const cols = Math.max(0, Math.min(c1, allCols) - c0);
  const laneW = TL_LANE_W;
  const width = Math.max(opts.width ?? 960, laneW + Math.max(1, cols) * TIMELINE_MIN_COL_W + TL_PAD_R);
  const colW = cols ? (width - laneW - TL_PAD_R) / cols : width - laneW - TL_PAD_R;
  const boxW = Math.min(160, colW - 16);
  const boxH = 40;
  const local = (e: { isolated: boolean; layer: number }) => colOf(e) - c0;
  // 쪽 나눔이면 이 쪽에 사건이 있는 레인만 그린다.
  const used = new Set(events.flatMap((ev) => lanesOfEvent(ev, tl.lanes)));
  const lanes = opts.cols ? tl.lanes.filter((l) => used.has(l.id)) : tl.lanes;
  // 레인 × 칸별 쌓기
  const stack = new Map<string, string[]>();
  const primaryLane = new Map<string, string>();
  for (const ev of events) {
    const ls = lanesOfEvent(ev, tl.lanes);
    primaryLane.set(ev.id, ls[0]!);
    for (const l of ls) {
      const key = `${l}|${local(ev)}`;
      stack.set(key, [...(stack.get(key) ?? []), ev.id]);
    }
  }
  const laneHeight = new Map<string, number>();
  for (const lane of lanes) {
    let maxStack = 1;
    for (let c = 0; c < cols; c++) maxStack = Math.max(maxStack, stack.get(`${lane.id}|${c}`)?.length ?? 0);
    laneHeight.set(lane.id, maxStack * (boxH + 10) + 18);
  }
  const headH = 30;
  const laneY = new Map<string, number>();
  let y = headH;
  for (const lane of lanes) {
    laneY.set(lane.id, y);
    y += laneHeight.get(lane.id)!;
  }
  const height = Math.max(y + 10, 120);
  const byId = new Map(events.map((e) => [e.id, e]));
  const pos = (evId: string, lane: string) => {
    const ev = byId.get(evId)!;
    const c = local(ev);
    const list = stack.get(`${lane}|${c}`) ?? [evId];
    const i = Math.max(0, list.indexOf(evId));
    return { x: laneW + c * colW + (colW - boxW) / 2, y: laneY.get(lane)! + 9 + i * (boxH + 10) };
  };
  const label = `${vm.project.title} 작중 상대 순서`;
  const parts: string[] = [
    opts.scroll
      ? `<svg class="nh-svg nh-timeline nh-fixed" viewBox="0 0 ${r1(width)} ${r1(height)}" width="${Math.ceil(width)}" height="${Math.ceil(height)}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`
      : svgOpen(width, height, label, 'nh-timeline'),
    defs(opts.cols ? `timeline-${c0}` : 'timeline'),
  ];
  if (!events.length) {
    parts.push(`<text x="${width / 2}" y="60" class="nh-empty" text-anchor="middle">아직 확인된 사건이 없어요</text></svg>`);
    return parts.join('');
  }
  // 칸 머리글
  for (let c = 0; c < cols; c++) {
    const abs = c + c0;
    const iso = hasIsolated && abs === tl.layers;
    const cyc = tl.hasCycle && abs === tl.layers - 1;
    const head = iso ? '순서 미정' : cyc ? '순환(순서 충돌)' : `${abs + 1}단계`;
    parts.push(`<text class="nh-colhead${iso ? ' iso' : ''}${cyc ? ' cyc' : ''}" x="${r1(laneW + c * colW + colW / 2)}" y="18" text-anchor="middle">${esc(head)}</text>`);
    if (c > 0) parts.push(`<line class="nh-colsep" x1="${r1(laneW + c * colW)}" y1="24" x2="${r1(laneW + c * colW)}" y2="${height - 6}"/>`);
  }
  // 레인
  for (const lane of lanes) {
    const ly = laneY.get(lane.id)!;
    const lh = laneHeight.get(lane.id)!;
    parts.push(`<rect class="nh-lane" x="0" y="${ly}" width="${r1(width)}" height="${lh}"/>`);
    parts.push(`<text class="nh-lanelabel" x="8" y="${r1(ly + lh / 2 + 4)}">${esc(clip(lane.name, 5))}</text>`);
  }
  // 같은 사건의 다른 레인 연결선
  for (const ev of events) {
    const ls = lanesOfEvent(ev, tl.lanes);
    if (ls.length < 2) continue;
    const ps = ls.map((l) => pos(ev.id, l));
    const x = ps[0]!.x + boxW / 2;
    parts.push(`<line class="nh-same" x1="${r1(x)}" y1="${r1(Math.min(...ps.map((p) => p.y)) + boxH / 2)}" x2="${r1(x)}" y2="${r1(Math.max(...ps.map((p) => p.y)) + boxH / 2)}"/>`);
  }
  // 순서 간선(대표 레인끼리). 쪽 나눔이면 이 쪽 안의 간선만. 간격 글자는 사건 상자 위에 나중에 그린다.
  const edgeLabels: string[] = [];
  for (const e of tl.edges) {
    if (e.relation === 'same-time' || e.relation === 'overlaps' || e.relation === 'during') continue;
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    const a = pos(e.from, primaryLane.get(e.from)!);
    const b = pos(e.to, primaryLane.get(e.to)!);
    const x1 = a.x + boxW;
    const y1 = a.y + boxH / 2;
    const x2 = b.x;
    const y2 = b.y + boxH / 2;
    const backwards = x2 <= x1;
    const path = backwards
      ? `M${r1(x1)},${r1(y1)} C${r1(x1 + 40)},${r1(y1 - 60)} ${r1(x2 - 40)},${r1(y2 - 60)} ${r1(x2)},${r1(y2)}`
      : `M${r1(x1)},${r1(y1)} C${r1((x1 + x2) / 2)},${r1(y1)} ${r1((x1 + x2) / 2)},${r1(y2)} ${r1(x2)},${r1(y2)}`;
    const cls = `nh-oedge s-${e.status}${e.conflict ? ' conflict' : ''}`;
    parts.push(`<g class="${cls}" data-order="${esc(e.id)}"><path d="${path}" marker-end="url(#nh-arrow-${opts.cols ? `timeline-${c0}` : 'timeline'})"/>`);
    if (e.label) {
      const mx = (x1 + x2) / 2;
      // 앞으로 가는 간선의 간격 글자는 사건 상자 글자를 가리지 않게 위쪽 상자 윗변 바로 위에 둔다.
      const my = backwards ? Math.min(y1, y2) - 46 : Math.min(y1, y2) - boxH / 2 - 3;
      edgeLabels.push(`<text class="nh-olabel${e.conflict ? ' conflict' : ''}" x="${r1(mx)}" y="${r1(my)}" text-anchor="middle">${esc(clip(e.label, 12))}</text>`);
    }
    parts.push('</g>');
  }
  // 사건 상자
  const nameOf = (id: string) => vm.entities.find((x) => x.id === id)?.name ?? id;
  for (const ev of events) {
    lanesOfEvent(ev, tl.lanes).forEach((lane, i) => {
      const p = pos(ev.id, lane);
      const cls = `nh-event s-${ev.status ?? 'candidate'}${ev.unordered ? ' unordered' : ''}${ev.cycle ? ' cycle' : ''}${ev.flashback ? ' flashback' : ''}${i > 0 ? ' echo' : ''}`;
      const sub = [ev.chapter ? `${ev.chapter}화${ev.flashback ? ' 회상' : ''}` : ev.flashback ? '회상' : '', ev.location ? nameOf(ev.location) : ''].filter(Boolean).join(' · ');
      parts.push(
        `<g class="${cls}" data-event="${esc(ev.id)}" tabindex="0" role="button" aria-label="${esc(ev.title)}">` +
          `<title>${esc(`${ev.title}${sub ? ` (${sub})` : ''}${ev.flashback ? ' · 회상(작중 순서로 놓음)' : ''}${ev.unordered ? ' · 순서 미정' : ''}`)}</title>` +
          `<rect x="${r1(p.x)}" y="${r1(p.y)}" width="${r1(boxW)}" height="${boxH}" rx="8"/>` +
          `<text class="nh-etitle" x="${r1(p.x + 8)}" y="${r1(p.y + 17)}">${esc(clip(ev.title, Math.max(4, Math.floor(boxW / 13))))}</text>` +
          `<text class="nh-esub" x="${r1(p.x + 8)}" y="${r1(p.y + 32)}">${esc(clip(sub, Math.floor(boxW / 11)))}</text>` +
          (i === 0 && (ev.unordered || ev.flashback) ? `<text class="nh-ebadge" x="${r1(p.x + boxW - 4)}" y="${r1(p.y - 3)}" text-anchor="end">${[ev.flashback ? '회상' : '', ev.unordered ? '순서 미정' : ''].filter(Boolean).join(' · ')}</text>` : '') +
          '</g>',
      );
    });
  }
  if (edgeLabels.length) parts.push(`<g class="nh-olabels">${edgeLabels.join('')}</g>`);
  parts.push('</svg>');
  if (!opts.scroll) return parts.join('');
  // 왼쪽에 붙는 인물 이름 칸(스크롤해도 보임). SVG와 같은 픽셀 좌표를 쓴다.
  const laneCells = lanes.map((lane) => `<div class="nh-tl-lane" style="top:${laneY.get(lane.id)}px;height:${laneHeight.get(lane.id)}px" title="${esc(lane.name)}">${esc(lane.name)}</div>`).join('');
  return `<div class="nh-tl-scroll" tabindex="0" aria-label="${esc(`${label} (가로로 스크롤)`)}"><div class="nh-tl-lanes" style="width:${laneW}px;height:${Math.ceil(height)}px" aria-hidden="true">${laneCells}</div>${parts.join('')}</div>`;
}

/**
 * 좁은 화면(visualize 736/1024)용 쪽 나눔: 한 줄에 읽을 수 있는 칸 수만큼 단계를 끊어 위아래로 쌓는다.
 * 쪽을 넘는 순서 간선은 그리지 않는다(칸 번호가 이어지고, 표로 보기에 전부 있다).
 */
export function timelinePages(tl: RelativeTimeline, width: number): [number, number][] {
  const allCols = tl.layers + (tl.events.some((e) => e.isolated) ? 1 : 0);
  const per = Math.max(1, Math.floor((width - TL_LANE_W - TL_PAD_R) / TIMELINE_MIN_COL_W));
  const pages: [number, number][] = [];
  for (let c = 0; c < Math.max(1, allCols); c += per) pages.push([c, Math.min(allCols, c + per)]);
  return pages;
}

// ───────────────────────── 스토리 흐름 ─────────────────────────

export function svgFlow(chapters: FlowChapter[], vm: ViewModel, opts: { width?: number } = {}): string {
  const width = opts.width ?? 960;
  const height = 260;
  const L = 44;
  const R = 16;
  const top = 40;
  const tensionH = 110;
  const barTop = top + tensionH + 16;
  const barH = 60;
  const n = Math.max(1, chapters.length);
  const cw = (width - L - R) / n;
  const maxW = Math.max(1, ...chapters.map((c) => c.wordCount ?? 0));
  const parts: string[] = [svgOpen(width, height, `${vm.project.title} 화별 긴장도와 분량`, 'nh-flow')];
  if (!chapters.length) {
    parts.push(`<text x="${width / 2}" y="100" class="nh-empty" text-anchor="middle">아직 화 정보가 없어요</text></svg>`);
    return parts.join('');
  }
  // 아크 띠
  const arcColor = new Map(vm.arcs.map((a, i) => [a.id, i % 6]));
  for (const a of vm.arcs) {
    const idx = chapters.map((c, i) => (c.arc === a.id ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    const x = L + Math.min(...idx) * cw;
    const w = (Math.max(...idx) - Math.min(...idx) + 1) * cw;
    parts.push(`<g class="nh-arc a${arcColor.get(a.id)}"><rect x="${r1(x + 2)}" y="4" width="${r1(w - 4)}" height="20" rx="6"/><text x="${r1(x + w / 2)}" y="18" text-anchor="middle">${esc(clip(a.title, Math.max(3, Math.floor(w / 13))))}</text></g>`);
  }
  // 긴장도 눈금
  for (let t = 1; t <= 5; t++) {
    const yy = top + tensionH - ((t - 1) / 4) * tensionH;
    parts.push(`<line class="nh-grid" x1="${L}" x2="${width - R}" y1="${r1(yy)}" y2="${r1(yy)}"/><text class="nh-axis" x="${L - 8}" y="${r1(yy + 4)}" text-anchor="end">${t}</text>`);
  }
  // 분량 막대
  chapters.forEach((c, i) => {
    const x = L + i * cw;
    if (c.wordCount) {
      const h = (c.wordCount / maxW) * barH;
      parts.push(`<rect class="nh-bar" x="${r1(x + cw * 0.2)}" y="${r1(barTop + barH - h)}" width="${r1(cw * 0.6)}" height="${r1(h)}"><title>${esc(`${c.no}화 분량 ${c.wordCount.toLocaleString('ko-KR')}자`)}</title></rect>`);
    }
    parts.push(`<text class="nh-axis${c.noHook ? ' nohook' : ''}" x="${r1(x + cw / 2)}" y="${barTop + barH + 16}" text-anchor="middle">${c.no}화${c.noHook ? ' ⚠' : ''}</text>`);
    if (c.issues) parts.push(`<circle class="nh-flow-issue" cx="${r1(x + cw / 2)}" cy="${barTop + barH + 28}" r="4"><title>${esc(`${c.no}화 지적 ${c.issues}건`)}</title></circle>`);
  });
  // 긴장도 선
  const pts = chapters.map((c, i) => (c.tension ? [L + i * cw + cw / 2, top + tensionH - ((c.tension - 1) / 4) * tensionH] as const : null));
  let seg: string[] = [];
  const flush = () => {
    if (seg.length > 1) parts.push(`<polyline class="nh-tension" points="${seg.join(' ')}"/>`);
    seg = [];
  };
  for (const p of pts) {
    if (p) seg.push(`${r1(p[0])},${r1(p[1])}`);
    else flush();
  }
  flush();
  pts.forEach((p, i) => {
    if (p) parts.push(`<circle class="nh-tdot" cx="${r1(p[0])}" cy="${r1(p[1])}" r="4"><title>${esc(`${chapters[i]!.no}화 긴장도 ${chapters[i]!.tension}`)}</title></circle>`);
  });
  parts.push(`<text class="nh-axis" x="${L}" y="${top - 4}">긴장도</text>`);
  parts.push(`<text class="nh-axis" x="${L}" y="${barTop + 2}">분량</text>`);
  parts.push('</svg>');
  return parts.join('');
}

// ───────────────────────── 복선 ─────────────────────────

export function svgPromises(rows: PromiseRow[], lastChapter: number, maxChapter: number, vm: ViewModel, opts: { width?: number; defsId?: string } = {}): string {
  const did = opts.defsId ?? 'promises';
  const width = opts.width ?? 960;
  const L = Math.min(200, width * 0.26);
  const R = 16;
  const rowH = 34;
  const top = 30;
  const height = top + Math.max(1, rows.length) * rowH + 30;
  // ‘지금’ 선 오른쪽에 다음 화 칸을 하나 남긴다(지금 표시·‘계획 없음’ 표시가 오른쪽 끝에서 잘리거나 겹치지 않게).
  const cols = Math.max(1, maxChapter, lastChapter + 1);
  const cw = (width - L - R) / cols;
  const cx = (ch: number) => L + cw * (ch - 0.5);
  const parts: string[] = [svgOpen(width, height, `${vm.project.title} 복선 지도`, 'nh-promises'), defs(did)];
  if (!rows.length) {
    parts.push(`<text x="${width / 2}" y="50" class="nh-empty" text-anchor="middle">아직 확인된 복선이 없어요</text></svg>`);
    return parts.join('');
  }
  for (let ch = 1; ch <= cols; ch++) {
    const step = cols > 30 ? 5 : cols > 15 ? 2 : 1;
    if (ch % step !== 0 && ch !== 1) continue;
    parts.push(`<text class="nh-axis${ch > lastChapter ? ' future' : ''}" x="${r1(cx(ch))}" y="18" text-anchor="middle">${ch}화</text>`);
    parts.push(`<line class="nh-grid" x1="${r1(cx(ch))}" x2="${r1(cx(ch))}" y1="24" y2="${height - 24}"/>`);
  }
  if (lastChapter > 0) parts.push(`<line class="nh-now" x1="${r1(L + cw * lastChapter)}" x2="${r1(L + cw * lastChapter)}" y1="22" y2="${height - 20}"/><text class="nh-axis now" x="${r1(L + cw * lastChapter)}" y="${height - 6}" text-anchor="middle">지금(${lastChapter}화)</text>`);
  rows.forEach((p, i) => {
    const y = top + i * rowH;
    const mid = y + rowH / 2;
    const cls = `nh-prow st-${p.state} s-${p.status ?? 'candidate'}${p.pastTarget ? ' past' : ''}${p.noPlan ? ' noplan' : ''}`;
    parts.push(`<g class="${cls}" data-promise="${esc(p.id)}" tabindex="0" role="button" aria-label="${esc(p.title)}">`);
    parts.push(`<text class="nh-plabel" x="${L - 10}" y="${r1(mid + 4)}" text-anchor="end">${esc(clip(p.title, Math.floor(L / 14)))}</text>`);
    if (p.softTarget) {
      parts.push(`<rect class="nh-target" x="${r1(L + cw * (p.softTarget.from - 1))}" y="${r1(y + 5)}" width="${r1(cw * (p.softTarget.to - p.softTarget.from + 1))}" height="${rowH - 10}" rx="5"><title>${esc(`회수 목표 ${p.softTarget.approx ? '약 ' : ''}${p.softTarget.from}~${p.softTarget.to}화(${p.softTarget.source === 'author' ? '작가' : '추천'})`)}</title></rect>`);
    }
    if (p.recommendation?.window) {
      const w = p.recommendation.window;
      parts.push(`<rect class="nh-rec" x="${r1(L + cw * (w.from - 1))}" y="${r1(y + 3)}" width="${r1(cw * (w.to - w.from + 1))}" height="${rowH - 6}" rx="5"><title>${esc(`추천 ${w.from}~${w.to}화: ${p.recommendation.reason}`)}</title></rect>`);
    }
    if (p.planted) {
      const end = typeof p.payoff === 'number' ? p.payoff : Math.max(p.planted, lastChapter);
      const open = typeof p.payoff !== 'number';
      parts.push(`<rect class="nh-pbar${open ? ' open' : ''}"${open ? ` fill="url(#nh-stripe-${did})"` : ''} x="${r1(cx(p.planted))}" y="${r1(mid - 5)}" width="${r1(Math.max(4, cx(end) - cx(p.planted)))}" height="10" rx="5"/>`);
      parts.push(`<circle class="nh-pplant" cx="${r1(cx(p.planted))}" cy="${r1(mid)}" r="6"><title>${esc(`${p.planted}화 심음`)}</title></circle>`);
      if (!open) parts.push(`<circle class="nh-ppay" cx="${r1(cx(end))}" cy="${r1(mid)}" r="6"><title>${esc(`${end}화 회수`)}</title></circle>`);
    }
    if (p.pastTarget || p.noPlan) {
      parts.push(`<text class="nh-pflag" x="${width - R}" y="${r1(mid + 4)}" text-anchor="end">${p.pastTarget ? '목표 지남' : '계획 없음'}</text>`);
    }
    parts.push('</g>');
  });
  parts.push('</svg>');
  return parts.join('');
}

// ───────────────────────── 세계 설정 ─────────────────────────

export function svgWorld(tree: WorldTree, opts: { width?: number } = {}): string {
  const width = opts.width ?? 960;
  const lineH = 24;
  const lines: { depth: number; text: string; cls: string; id?: string }[] = [{ depth: 0, text: tree.title, cls: 'root' }];
  for (const g of tree.groups) {
    lines.push({ depth: 1, text: `${g.label} (${g.items.length})`, cls: `group t-${g.type}` });
    for (const it of g.items) {
      lines.push({ depth: 2, text: it.name + (it.status === 'confirmed' ? '' : ` · ${STATUS_LABEL[it.status]}`), cls: `item t-${g.type} s-${it.status}`, id: it.id });
      for (const c of it.children) lines.push({ depth: 3, text: c.name, cls: `child s-${c.status}`, id: c.id });
    }
  }
  // 넓으면 2단으로 나눈다(그룹 경계에서).
  const twoCols = width >= 700 && lines.length > 18;
  const colsArr: (typeof lines)[] = [lines];
  if (twoCols) {
    let split = Math.ceil(lines.length / 2);
    while (split < lines.length && lines[split]!.depth > 1) split++;
    colsArr.splice(0, 1, lines.slice(0, split), lines.slice(split));
  }
  const rows = Math.max(...colsArr.map((c) => c.length));
  const height = rows * lineH + 20;
  const colW = width / colsArr.length;
  const parts: string[] = [svgOpen(width, height, `${tree.title} 세계 설정 분류`, 'nh-world')];
  colsArr.forEach((col, ci) => {
    col.forEach((ln, i) => {
      const x = ci * colW + 12 + ln.depth * 22;
      const y = 20 + i * lineH;
      if (ln.depth > 0) parts.push(`<path class="nh-tree" d="M${r1(x - 14)},${r1(y - 14)} V${r1(y - 4)} H${r1(x - 4)}"/>`);
      parts.push(`<text class="nh-wl ${ln.cls}" x="${r1(x)}" y="${r1(y)}"${ln.id ? ` data-id="${esc(ln.id)}"` : ''}>${esc(clip(ln.text, Math.floor((colW - x + ci * colW) / 13)))}</text>`);
    });
  });
  parts.push('</svg>');
  return parts.join('');
}
