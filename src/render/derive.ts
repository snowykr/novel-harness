/**
 * ViewModel → 그림용 파생 데이터(순수 함수). SVG·Mermaid·대시보드·리포트가 같은 계산을 쓴다.
 * - 설정 연결 그래프(엔티티 + 간선, 결정론적 배치)
 * - 작중 상대 순서 층(relative-order-gate §6: Kahn 층, 인물별 레인, 순서 미정 쌓기)
 * - 스토리 흐름, 복선 행, 커버리지 히트맵, 검사하지 않음 묶음
 */
import type { CoverageCell, Question, Recommendation, ViewModel } from '../core/types.js';
import { checkAxis, skipReasonLabel } from './util.js';

type VM = ViewModel;
export type Entity = VM['entities'][number];
export type Relation = VM['relations'][number];
export type VEvent = VM['events'][number];

// ───────────────────────── 문제 표시(지적·질문) ─────────────────────────

export interface Marks {
  issues: Map<string, VM['issues']>;
  questions: Map<string, Question[]>;
}

/** 남은 질문(열림·미룸). 개수·목록·표시가 모두 이 기준 하나를 쓴다. */
export function isUnresolvedQuestion(q: Pick<Question, 'status'>): boolean {
  return q.status === 'open' || q.status === 'deferred';
}

/**
 * 원고 진행(지금 쓴 마지막 화). 작가용은 등록된 원고가 있는 화(계획만 있는 화 제외),
 * 공개 투영(독자용·n화 시점)은 이미 원고 화만 남아 있어 그 마지막 화.
 */
export function manuscriptProgress(vm: VM): number {
  const chs = vm.project.revealedThrough !== undefined ? vm.chapters : vm.chapters.filter((c) => c.docs?.length);
  return Math.max(0, ...chs.map((c) => c.no));
}

/** 엔티티·사건·복선 id(또는 이름)별 지적과 열린 질문. */
export function marksOf(vm: VM): Marks {
  const issues = new Map<string, VM['issues']>();
  const questions = new Map<string, Question[]>();
  const nameToId = new Map<string, string>();
  for (const e of vm.entities) {
    nameToId.set(e.name, e.id);
  }
  for (const p of vm.promises) nameToId.set(p.title, p.id);
  const idOf = (r: string) => nameToId.get(r) ?? r;
  for (const i of vm.issues) {
    const refs = new Set([...i.refs.map(idOf), ...(i.unit.type === 'entity' ? [idOf(i.unit.id)] : [])]);
    for (const r of refs) issues.set(r, [...(issues.get(r) ?? []), i]);
  }
  for (const q of vm.questions) {
    if (!isUnresolvedQuestion(q)) continue;
    if ('entity' in q.target) {
      const id = idOf(q.target.entity);
      questions.set(id, [...(questions.get(id) ?? []), q]);
    }
  }
  return { issues, questions };
}

// ───────────────────────── 설정 연결 그래프 ─────────────────────────

export interface GraphNode {
  id: string;
  name: string;
  type: Entity['type'];
  status: Entity['status'];
  faction?: string | undefined;
  firstChapter?: number | undefined;
  x: number;
  y: number;
  degree: number;
  issues: number;
  questions: number;
}
export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: string;
  status: Relation['status'];
  validFrom?: number | null | undefined;
  validTo?: number | null | undefined;
  directed: boolean;
}
export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

/** 결정론적 의사난수(배치 초기값). */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

const TYPE_ORDER: Entity['type'][] = ['character', 'faction', 'place', 'item', 'rule', 'term'];

/**
 * 설정 연결 그래프: 노드 = 인물·장소·세력·물건·규칙(용어 제외), 간선 = 관계·소속·위치·소유·규칙 적용.
 * 배치는 종류별 원 위 초기값 + 고정 횟수 힘 배치(같은 입력이면 같은 좌표).
 */
export function settingsGraph(vm: VM, opts: { width?: number; height?: number; ids?: Set<string> } = {}): Graph {
  const width = opts.width ?? 960;
  const height = opts.height ?? 640;
  const marks = marksOf(vm);
  const ents = vm.entities.filter((e) => e.type !== 'term' && e.status !== 'rejected' && (!opts.ids || opts.ids.has(e.id)));
  const ids = new Set(ents.map((e) => e.id));
  const edges: GraphEdge[] = vm.relations
    .filter((r) => r.status !== 'rejected' && ids.has(r.from) && ids.has(r.to) && r.from !== r.to)
    .map((r) => ({ id: r.id, from: r.from, to: r.to, label: r.label, kind: r.kind, status: r.status, validFrom: r.validFrom, validTo: r.validTo, directed: r.directed }));
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  const sorted = [...ents].sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.id.localeCompare(b.id));
  const cx = width / 2;
  const cy = height / 2;
  const n = sorted.length;
  const rnd = seeded(n * 7919 + edges.length);
  const pos = sorted.map((e, i) => {
    const ang = (2 * Math.PI * i) / Math.max(1, n);
    const r = Math.min(width, height) * (e.type === 'character' ? 0.22 : 0.38);
    return { x: cx + r * Math.cos(ang) + (rnd() - 0.5) * 10, y: cy + r * Math.sin(ang) + (rnd() - 0.5) * 10 };
  });
  const index = new Map(sorted.map((e, i) => [e.id, i]));
  const area = width * height;
  const k = Math.sqrt(area / Math.max(1, n)) * 0.75;
  // 중심 인력: 연결이 없는 점이 밀려 멀리 나가면 화면 맞춤 때 연결된 점들이 한 줄로 뭉친다.
  // 반발(n·k²/R)과 R≈화면 반지름에서 균형을 이루게 잡는다.
  const radius = Math.min(width, height) * 0.42;
  const gravity = (n * k * k) / (radius * radius);
  let temp = width / 8;
  const iters = n > 1 ? 260 : 0;
  for (let it = 0; it < iters; it++) {
    const disp = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const pi = pos[i]!;
        const pj = pos[j]!;
        let dx = pi.x - pj.x;
        let dy = pi.y - pj.y;
        let d = Math.hypot(dx, dy);
        if (d < 0.01) {
          dx = 0.01 * (i - j);
          dy = 0.01;
          d = Math.hypot(dx, dy);
        }
        const f = (k * k) / d;
        disp[i]!.x += (dx / d) * f;
        disp[i]!.y += (dy / d) * f;
        disp[j]!.x -= (dx / d) * f;
        disp[j]!.y -= (dy / d) * f;
      }
    }
    for (const e of edges) {
      const i = index.get(e.from)!;
      const j = index.get(e.to)!;
      const pi = pos[i]!;
      const pj = pos[j]!;
      const dx = pi.x - pj.x;
      const dy = pi.y - pj.y;
      const d = Math.max(0.01, Math.hypot(dx, dy));
      const f = (d * d) / k;
      disp[i]!.x -= (dx / d) * f;
      disp[i]!.y -= (dy / d) * f;
      disp[j]!.x += (dx / d) * f;
      disp[j]!.y += (dy / d) * f;
    }
    for (let i = 0; i < n; i++) {
      const p = pos[i]!;
      const dv = disp[i]!;
      dv.x += (cx - p.x) * gravity;
      dv.y += (cy - p.y) * gravity;
      const d = Math.max(0.01, Math.hypot(dv.x, dv.y));
      p.x += (dv.x / d) * Math.min(d, temp);
      p.y += (dv.y / d) * Math.min(d, temp);
    }
    temp = Math.max(1, temp * 0.985);
  }
  // 화면 안으로 맞춘다.
  const padX = 70;
  const padY = 50;
  if (n > 0) {
    const xs = pos.map((p) => p.x);
    const ys = pos.map((p) => p.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const sx = maxX - minX > 1 ? (width - 2 * padX) / (maxX - minX) : 1;
    const sy = maxY - minY > 1 ? (height - 2 * padY) / (maxY - minY) : 1;
    for (const p of pos) {
      p.x = maxX - minX > 1 ? padX + (p.x - minX) * sx : cx;
      p.y = maxY - minY > 1 ? padY + (p.y - minY) * sy : cy;
    }
  }
  const nodes: GraphNode[] = sorted.map((e, i) => ({
    id: e.id,
    name: e.name,
    type: e.type,
    status: e.status,
    faction: e.faction,
    firstChapter: e.firstChapter,
    x: Math.round(pos[i]!.x * 10) / 10,
    y: Math.round(pos[i]!.y * 10) / 10,
    degree: degree.get(e.id) ?? 0,
    issues: marks.issues.get(e.id)?.length ?? 0,
    questions: marks.questions.get(e.id)?.length ?? 0,
  }));
  return { nodes, edges, width, height };
}

/** n화 시점에 유효한 간선인지(유효구간 미상이면 유효로 본다). */
export function edgeValidAt(e: { validFrom?: number | null | undefined; validTo?: number | null | undefined }, ch: number | undefined): boolean {
  if (ch === undefined) return true;
  if (typeof e.validFrom === 'number' && e.validFrom > ch) return false;
  if (typeof e.validTo === 'number' && e.validTo < ch) return false;
  return true;
}

/**
 * 중심 엔티티 1단계 이웃(채팅용). 노드·간선 한도를 넘으면 잘라 내고 생략 수를 센다.
 * n화 시점은 호출자가 공개 투영(cutToReveal)한 뷰 모델로 주고, 여기서는 그 시점에 끝난 관계만 더 뛴다.
 */
export function egoNetwork(vm: VM, focus: string | undefined, opts: { maxNodes?: number; maxEdges?: number } = {}): {
  center?: Entity;
  nodes: Entity[];
  edges: Relation[];
  omittedNodes: number;
  omittedEdges: number;
} {
  const maxNodes = opts.maxNodes ?? 12;
  const maxEdges = opts.maxEdges ?? 15;
  const live = vm.entities.filter((e) => e.type !== 'term' && e.status !== 'rejected');
  const rels = vm.relations.filter((r) => r.status !== 'rejected' && edgeValidAt(r, vm.project.revealedThrough) && r.from !== r.to);
  const deg = (id: string) => rels.filter((r) => r.from === id || r.to === id).length;
  const f = focus?.normalize('NFC').trim();
  const center = (f ? live.find((e) => e.id === f || e.name === f || e.aliases.includes(f)) : undefined) ??
    [...live].sort((a, b) => deg(b.id) - deg(a.id) || a.id.localeCompare(b.id))[0];
  if (!center) return { nodes: [], edges: [], omittedNodes: 0, omittedEdges: 0 };
  const touching = rels.filter((r) => r.from === center.id || r.to === center.id);
  // 확정 먼저, 그다음 id 순.
  touching.sort((a, b) => (a.status === 'confirmed' ? 0 : 1) - (b.status === 'confirmed' ? 0 : 1) || a.id.localeCompare(b.id));
  const neighborIds: string[] = [];
  for (const r of touching) {
    const other = r.from === center.id ? r.to : r.from;
    if (!neighborIds.includes(other) && live.some((e) => e.id === other)) neighborIds.push(other);
  }
  const keptNeighbors = neighborIds.slice(0, maxNodes - 1);
  const keepIds = new Set([center.id, ...keptNeighbors]);
  const allEdges = rels.filter((r) => keepIds.has(r.from) && keepIds.has(r.to));
  allEdges.sort((a, b) => {
    const ca = a.from === center.id || a.to === center.id ? 0 : 1;
    const cb = b.from === center.id || b.to === center.id ? 0 : 1;
    return ca - cb || a.id.localeCompare(b.id);
  });
  const edges = allEdges.slice(0, maxEdges);
  const totalEdgesAround = rels.filter((r) => r.from === center.id || r.to === center.id || (keepIds.has(r.from) && keepIds.has(r.to))).length;
  return {
    center,
    nodes: [center, ...keptNeighbors.map((id) => live.find((e) => e.id === id)!)],
    edges,
    omittedNodes: neighborIds.length - keptNeighbors.length,
    omittedEdges: Math.max(0, totalEdgesAround - edges.length),
  };
}

// ───────────────────────── 작중 상대 순서 ─────────────────────────

export interface TimelineEvent {
  id: string;
  title: string;
  chapter?: number | undefined;
  participants: string[];
  location?: string | undefined;
  status?: VEvent['status'];
  layer: number;
  /** 같은 층의 다른 사건과 순서를 모름. */
  unordered: boolean;
  /** 제약이 하나도 없음(따로 쌓는다). */
  isolated: boolean;
  /** 순환에 걸려 층을 정하지 못함. */
  cycle: boolean;
  /** 작가가 회상으로 정한 장면(서술 순서가 아니라 작중 순서로 놓임). */
  flashback: boolean;
}
export interface TimelineEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  relation: VM['order'][number]['relation'];
  status: VM['order'][number]['status'];
  conflict: boolean;
}
export interface RelativeTimeline {
  events: TimelineEvent[];
  edges: TimelineEdge[];
  layers: number;
  lanes: { id: string; name: string }[];
  hasCycle: boolean;
}

export function gapText(o: { gap?: VM['order'][number]['gap'] | undefined; label?: string | undefined }): string {
  if (o.label) return o.label;
  const g = o.gap;
  if (!g) return '';
  const range = g.min !== undefined && g.max !== undefined && g.min !== g.max ? `${g.min}~${g.max}` : `${g.min ?? g.max ?? ''}`;
  return `${g.approx ? '약 ' : ''}${range}${g.unit}`;
}

/**
 * relative-order-gate §6: before/after는 방향 간선, same-time·overlaps·during은 같은 묶음(같은 층).
 * Kahn으로 층을 나눈다. 제약이 없는 사건은 isolated(순서 미정 칸), 순환에 걸린 사건은 cycle.
 */
export function relativeTimeline(vm: VM): RelativeTimeline {
  const evs = vm.events.filter((e) => e.status !== 'rejected');
  const ids = new Set(evs.map((e) => e.id));
  const cons = vm.order.filter((o) => o.status !== 'rejected' && ids.has(o.a) && ids.has(o.b));
  // 동시 묶음(union-find)
  const parent = new Map(evs.map((e) => [e.id, e.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const c of cons) if (c.relation === 'same-time' || c.relation === 'overlaps' || c.relation === 'during') parent.set(find(c.a), find(c.b));
  const groups = [...new Set(evs.map((e) => find(e.id)))];
  const succ = new Map(groups.map((g) => [g, new Set<string>()]));
  const indeg = new Map(groups.map((g) => [g, 0]));
  for (const c of cons) {
    if (c.relation !== 'before' && c.relation !== 'after') continue;
    const [x, y] = c.relation === 'before' ? [find(c.a), find(c.b)] : [find(c.b), find(c.a)];
    if (x === y) continue;
    if (!succ.get(x)!.has(y)) {
      succ.get(x)!.add(y);
      indeg.set(y, indeg.get(y)! + 1);
    }
  }
  const constrained = new Set(cons.flatMap((c) => [c.a, c.b]));
  // 강결합 요소(Tarjan): 둘 이상이 서로 이어진 묶음만 진짜 순환이다. 순환 뒤에 달린 사건은 순환이 아니다.
  const comp = new Map<string, number>();
  const compSize: number[] = [];
  {
    let counter = 0;
    const idx = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const visit = (v: string) => {
      idx.set(v, counter);
      low.set(v, counter);
      counter += 1;
      stack.push(v);
      onStack.add(v);
      for (const w of [...succ.get(v)!].sort()) {
        if (!idx.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
      }
      if (low.get(v) === idx.get(v)) {
        const id = compSize.length;
        let size = 0;
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.set(w, id);
          size += 1;
        } while (w !== v);
        compSize.push(size);
      }
    };
    for (const g of [...groups].sort()) if (!idx.has(g)) visit(g);
  }
  // 요소 그래프(DAG)를 Kahn으로 층을 나눈다. 순환 묶음은 한 층에 함께 놓는다.
  const csucc = compSize.map(() => new Set<number>());
  const cindeg = compSize.map(() => 0);
  for (const [g, ss] of succ) {
    for (const s of ss) {
      const a = comp.get(g)!;
      const b = comp.get(s)!;
      if (a !== b && !csucc[a]!.has(b)) {
        csucc[a]!.add(b);
        cindeg[b]! += 1;
      }
    }
  }
  const isConstrained = (g: string) => evs.some((e) => find(e.id) === g && constrained.has(e.id));
  const compLayer = new Map<number, number>();
  let frontier = compSize.map((_, i) => i).filter((i) => cindeg[i] === 0);
  let depth = 0;
  while (frontier.length) {
    const next: number[] = [];
    for (const c of frontier) {
      compLayer.set(c, depth);
      for (const s of csucc[c]!) {
        cindeg[s]! -= 1;
        if (cindeg[s] === 0) next.push(s);
      }
    }
    frontier = [...new Set(next)];
    depth += 1;
  }
  // 제약 없는 묶음(고립)은 층을 차지하지 않게 앞쪽 빈 층을 당긴다.
  const usedLayers = [...new Set(groups.filter(isConstrained).map((g) => compLayer.get(comp.get(g)!)!))].sort((a, b) => a - b);
  const layerOf = new Map(groups.filter(isConstrained).map((g) => [g, usedLayers.indexOf(compLayer.get(comp.get(g)!)!)] as const));
  const cycleGroups = groups.filter((g) => isConstrained(g) && compSize[comp.get(g)!]! > 1);
  const hasCycle = cycleGroups.length > 0;
  const layers = usedLayers.length;
  const conflictIds = new Set(vm.issues.filter((i) => i.checkId.startsWith('timeline.')).flatMap((i) => i.refs));
  const events: TimelineEvent[] = evs.map((e) => {
    const g = find(e.id);
    const isolated = !constrained.has(e.id);
    const cyc = cycleGroups.includes(g);
    const l = isolated ? -1 : layerOf.get(g)!;
    return {
      id: e.id,
      title: e.title,
      chapter: e.chapter,
      participants: e.participants,
      location: e.location,
      status: e.status,
      layer: l,
      unordered: false,
      isolated,
      cycle: cyc,
      flashback: e.flashback === true,
    };
  });
  // 같은 층에서 서로 다른 묶음 = 순서 미정
  for (const ev of events) {
    if (ev.isolated) {
      ev.unordered = true;
      continue;
    }
    const sameLayerOtherGroup = events.some((o) => o !== ev && !o.isolated && o.layer === ev.layer && find(o.id) !== find(ev.id));
    ev.unordered = sameLayerOtherGroup;
  }
  const edges: TimelineEdge[] = cons.map((c) => {
    const [from, to] = c.relation === 'after' ? [c.b, c.a] : [c.a, c.b];
    return {
      id: c.id,
      from,
      to,
      label: gapText(c),
      relation: c.relation,
      status: c.status,
      conflict: conflictIds.has(c.id) || conflictIds.has(c.a) && conflictIds.has(c.b),
    };
  });
  // 레인: 사건에 나오는 인물(등장 순), 인물이 없는 사건은 '기타'
  const laneIds: string[] = [];
  const sortedEvents = [...events].sort((a, b) => (a.isolated ? 1e6 : a.layer) - (b.isolated ? 1e6 : b.layer) || (a.chapter ?? 1e6) - (b.chapter ?? 1e6));
  for (const ev of sortedEvents) for (const p of ev.participants) if (vm.entities.some((x) => x.id === p && x.type === 'character') && !laneIds.includes(p)) laneIds.push(p);
  const lanes = laneIds.map((id) => ({ id, name: vm.entities.find((x) => x.id === id)?.name ?? id }));
  if (events.some((ev) => !ev.participants.some((p) => laneIds.includes(p)))) lanes.push({ id: '__other', name: '기타' });
  return { events, edges, layers, lanes, hasCycle };
}

/** 이름·별칭·id로 엔티티를 찾는다(초점 지정용). */
export function findEntity(vm: VM, ref: string | undefined): Entity | undefined {
  const f = ref?.normalize('NFC').trim();
  if (!f) return undefined;
  return vm.entities.find((e) => e.id === f) ?? vm.entities.find((e) => e.name === f) ?? vm.entities.find((e) => e.aliases.includes(f));
}

/**
 * 초점 인물·장소가 나오는 사건만 남긴 상대 순서. 층은 전체 순서에서 계산해 남긴 사건끼리 앞뒤가 그대로다.
 * 없는 이름이면 center가 없고 전체를 돌려준다.
 */
export function focusTimeline(vm: VM, focus: string | undefined): { tl: RelativeTimeline; center?: Entity } {
  const tl = relativeTimeline(vm);
  const center = findEntity(vm, focus);
  if (!center) return { tl };
  const events = tl.events.filter((e) => e.participants.includes(center.id) || e.location === center.id);
  const keep = new Set(events.map((e) => e.id));
  const used = [...new Set(events.filter((e) => !e.isolated).map((e) => e.layer))].sort((a, b) => a - b);
  const relayered = events.map((e) => ({ ...e, layer: e.isolated ? e.layer : used.indexOf(e.layer) }));
  const lanes = tl.lanes.filter((l) => relayered.some((e) => (l.id === '__other' ? !e.participants.some((p) => tl.lanes.some((x) => x.id === p)) : e.participants.includes(l.id))));
  return {
    tl: { events: relayered, edges: tl.edges.filter((e) => keep.has(e.from) && keep.has(e.to)), layers: used.length, lanes, hasCycle: relayered.some((e) => e.cycle) },
    center,
  };
}

/** 초점 인물이 장면에 나오거나 시점인 화만 남긴 뷰 모델(스토리 흐름용). 없는 이름이면 그대로. */
export function focusChapters(vm: VM, focus: string | undefined): { vm: VM; center?: Entity } {
  const center = findEntity(vm, focus);
  if (!center) return { vm };
  const names = new Set([center.id, center.name, ...center.aliases]);
  return { vm: { ...vm, chapters: vm.chapters.filter((c) => c.characters.includes(center.id) || (c.pov !== undefined && names.has(c.pov))) }, center };
}

/** 사건의 레인 목록(인물 레인이 없으면 '기타'). */
export function lanesOfEvent(ev: TimelineEvent, lanes: { id: string }[]): string[] {
  const ls = ev.participants.filter((p) => lanes.some((l) => l.id === p));
  return ls.length ? ls : ['__other'];
}

// ───────────────────────── 스토리 흐름 ─────────────────────────

export interface FlowChapter {
  no: number;
  title?: string | undefined;
  arc?: string | undefined;
  tension?: number | undefined;
  wordCount?: number | undefined;
  noHook: boolean;
  issues: number;
  questions: number;
}

export function storyFlow(vm: VM): { chapters: FlowChapter[]; maxWords: number } {
  const chapters = vm.chapters.map((c) => ({
    no: c.no,
    title: c.title,
    arc: c.arc,
    tension: c.tension,
    wordCount: c.wordCount,
    noHook: !c.hook,
    issues: vm.issues.filter((i) => i.chapter === c.no || (i.unit.type === 'chapter' && i.unit.id === String(c.no))).length,
    questions: vm.questions.filter((q) => isUnresolvedQuestion(q) && 'locator' in q.target && q.target.locator.chapter === c.no).length,
  }));
  return { chapters, maxWords: Math.max(1, ...chapters.map((c) => c.wordCount ?? 0)) };
}

// ───────────────────────── 복선 ─────────────────────────

export interface PromiseRow {
  id: string;
  title: string;
  planted?: number | undefined;
  payoff?: number | null | undefined;
  state: VM['promises'][number]['state'];
  status?: VM['promises'][number]['status'];
  plan?: string | undefined;
  softTarget?: VM['promises'][number]['softTarget'];
  recommendation?: Recommendation | undefined;
  /** 회수 전이고 원고 진행(마지막으로 쓴 화)까지 지난 화 수. */
  elapsed?: number | undefined;
  /** 작가 목표 구간(softTarget)을 지났는데 회수 전. */
  pastTarget: boolean;
  /** 회수 계획이 비어 있음. */
  noPlan: boolean;
  openQuestions: number;
}

export function promiseRows(vm: VM): { rows: PromiseRow[]; lastChapter: number; maxChapter: number } {
  // 계획 화 카드가 앞서 있어도 '지금'은 원고를 쓴 마지막 화다(계획으로 방치·목표 초과를 만들지 않음).
  const lastChapter = manuscriptProgress(vm);
  const marks = marksOf(vm);
  const rows = vm.promises.map((p) => {
    const qs = [...(marks.questions.get(p.id) ?? []), ...vm.questions.filter((q) => isUnresolvedQuestion(q) && 'entity' in q.target && q.target.entity === p.title && !(marks.questions.get(p.id) ?? []).includes(q))];
    const rec = qs.find((q) => q.recommendation)?.recommendation;
    const open = p.payoff == null && p.state !== 'dropped' && p.state !== '미끼';
    return {
      id: p.id,
      title: p.title,
      planted: p.planted,
      payoff: p.payoff,
      state: p.state,
      status: p.status,
      plan: p.plan,
      softTarget: p.softTarget,
      recommendation: rec,
      elapsed: open && p.planted ? Math.max(0, lastChapter - p.planted) : undefined,
      pastTarget: open && !!p.softTarget && lastChapter > p.softTarget.to,
      noPlan: !p.plan && open,
      openQuestions: qs.length,
    };
  });
  const maxChapter = Math.max(
    lastChapter,
    1,
    ...rows.map((r) => Math.max(r.payoff ?? 0, r.softTarget?.to ?? 0, r.recommendation?.window?.to ?? 0)),
  );
  return { rows, lastChapter, maxChapter };
}

// ───────────────────────── 커버리지 ─────────────────────────

/** 셀 상태(나쁜 순서): skipped > 지적(오류>의심>주의>참고) > 질문 > 통과 > 해당 없음. 의심은 미확정 사실에 기대는 지적이라 오류로 칠하지 않는다. */
export type HeatState = 'skipped' | 'err' | 'suspect' | 'warn' | 'info' | 'question' | 'pass' | 'na';
const HEAT_RANK: Record<HeatState, number> = { skipped: 7, err: 6, suspect: 5, warn: 4, info: 3, question: 2, pass: 1, na: 0 };

export interface HeatCell {
  state: HeatState;
  count: number;
  reason?: string | undefined;
  result?: string | undefined;
  units: string[];
}
export interface Heatmap {
  mode: 'chapter' | 'entity' | 'doc';
  columns: { key: string; label: string }[];
  rows: { checkId: string; axis: string; cells: Record<string, HeatCell> }[];
}

function cellState(c: CoverageCell, vm: VM): HeatState {
  if (c.status === 'skipped') return 'skipped';
  if (c.status === 'not-applicable') return 'na';
  const fs = vm.issues.filter((i) => i.checkId === c.checkId && i.unit.type === c.unit.type && i.unit.id === c.unit.id);
  const sev = fs.map((f) => f.severity);
  if (sev.includes('오류')) return 'err';
  if (sev.includes('의심')) return 'suspect';
  if (sev.includes('주의')) return 'warn';
  if (sev.includes('참고')) return 'info';
  if (/지적/.test(c.result ?? '')) return 'warn';
  if (/질문/.test(c.result ?? '')) return 'question';
  return 'pass';
}

/** 셀 단위를 열 키로. 장면 셀은 화 열로 모은다. */
function columnKey(c: CoverageCell, mode: Heatmap['mode'], vm: VM): { key: string; label: string } | undefined {
  const u = c.unit;
  if (mode === 'chapter') {
    let no: number | undefined;
    if (u.type === 'chapter') no = Number.parseInt(u.id.replace(/[^0-9]/g, ''), 10);
    else if (u.type === 'scene') no = Number.parseInt(u.id.split(/[^0-9]+/).find((x) => x) ?? '', 10);
    else if (u.type === 'doc') no = vm.chapters.find((ch) => ch.docs?.includes(u.id))?.no;
    if (!no || Number.isNaN(no)) return u.type === 'work' ? { key: 'work', label: '작품 전체' } : undefined;
    return { key: `c${no}`, label: `${no}화` };
  }
  if (mode === 'entity') {
    if (u.type !== 'entity' && u.type !== 'pair') return undefined;
    const first = u.id.split(/[|+,]/)[0] ?? u.id;
    const e = vm.entities.find((x) => x.id === first || x.name === first);
    return { key: e?.id ?? first, label: e?.name ?? first };
  }
  if (u.type !== 'doc') return undefined;
  return { key: u.id, label: u.id.replace(/\.(md|txt)$/i, '') };
}

export function heatmap(vm: VM, mode: Heatmap['mode']): Heatmap {
  const cols = new Map<string, string>();
  const rows = new Map<string, Record<string, HeatCell>>();
  for (const c of vm.coverage) {
    const col = columnKey(c, mode, vm);
    if (!col) continue;
    cols.set(col.key, col.label);
    const row = rows.get(c.checkId) ?? {};
    rows.set(c.checkId, row);
    const st = cellState(c, vm);
    const prev = row[col.key];
    if (!prev) row[col.key] = { state: st, count: 1, reason: c.reason, result: c.result, units: [`${c.unit.type}:${c.unit.id}`] };
    else {
      prev.count += 1;
      if (prev.units.length < 5) prev.units.push(`${c.unit.type}:${c.unit.id}`);
      if (HEAT_RANK[st] > HEAT_RANK[prev.state]) Object.assign(prev, { state: st, reason: c.reason, result: c.result });
    }
  }
  const colOrder = [...cols.entries()].sort((a, b) => {
    const na = Number.parseInt(a[0].slice(1), 10);
    const nb = Number.parseInt(b[0].slice(1), 10);
    if (mode === 'chapter' && a[0] !== 'work' && b[0] !== 'work') return na - nb;
    if (a[0] === 'work') return 1;
    if (b[0] === 'work') return -1;
    return a[1].localeCompare(b[1], 'ko');
  });
  return {
    mode,
    columns: colOrder.map(([key, label]) => ({ key, label })),
    rows: [...rows.entries()]
      .sort((a, b) => checkAxis(a[0]).localeCompare(checkAxis(b[0])) || a[0].localeCompare(b[0]))
      .map(([checkId, cells]) => ({ checkId, axis: checkAxis(checkId), cells })),
  };
}

export interface SkippedGroup {
  reason: string;
  text: string;
  fix: string;
  count: number;
  /** 대표 단위 3개(작가용 표기). */
  samples: string[];
  checks: string[];
}

export function unitLabel(vm: VM, u: { type: string; id: string }): string {
  switch (u.type) {
    case 'chapter': return `${u.id.replace(/[^0-9]/g, '') || u.id}화`;
    case 'scene': {
      const [ch, sc] = u.id.split(/[^0-9]+/).filter(Boolean);
      return sc ? `${ch}화 ${sc}장면` : u.id;
    }
    case 'doc': return u.id.replace(/\.(md|txt)$/i, '');
    case 'entity': return vm.entities.find((e) => e.id === u.id)?.name ?? u.id;
    case 'pair': return u.id.split(/[|+,]/).map((x) => vm.entities.find((e) => e.id === x)?.name ?? x).join('·');
    case 'work': return '작품 전체';
    default: return u.id;
  }
}

/** structure-and-review-axes §3.4: 검사하지 않음을 사유별로 묶고, 칸 수·대표 단위 3개·해결 방법. */
export function skippedGroups(vm: VM): SkippedGroup[] {
  const by = new Map<string, CoverageCell[]>();
  for (const c of vm.coverage) {
    if (c.status !== 'skipped') continue;
    const r = c.reason ?? 'unknown';
    by.set(r, [...(by.get(r) ?? []), c]);
  }
  return [...by.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([reason, cells]) => {
      const label = skipReasonLabel(reason === 'unknown' ? undefined : reason);
      const samples = [...new Set(cells.map((c) => unitLabel(vm, c.unit)))].slice(0, 3);
      return { reason, text: label.text, fix: label.fix, count: cells.length, samples, checks: [...new Set(cells.map((c) => c.checkId))] };
    });
}

export interface ReviewSummary {
  reviewed: boolean;
  state: string;
  /** 검수 결과가 지금 원고·설정과 맞지 않거나 깨져 결과를 보여 주지 않음. */
  stale: boolean;
  /** 작품 전체 범위로 돌린 검수인지. */
  whole: boolean;
  /** 검수 범위(작가용 말). */
  scopeLabel: string;
  counts: { 오류: number; 주의: number; 참고: number; 의심: number; 질문: number };
  skipped: number;
  notApplicable: number;
  checked: number;
  allPass: boolean;
}

/** 등급별 개수(대시보드 칩·리포트 머리줄·대화 요약 공통). 의심은 있을 때만 넣는다. */
export const SUMMARY_SEVERITIES = ['오류', '주의', '참고', '의심', '질문'] as const;
export function summaryCounts(s: ReviewSummary): [label: (typeof SUMMARY_SEVERITIES)[number], count: number][] {
  return SUMMARY_SEVERITIES.filter((k) => k !== '의심' || s.counts.의심 > 0).map((k) => [k, s.counts[k]]);
}
export function summaryCountsLine(s: ReviewSummary): string {
  return summaryCounts(s).map(([k, n]) => `${k} ${n}`).join(' · ');
}

/** 검수 결과가 오래됐을 때 작가에게 보이는 문장. */
export const STALE_REVIEW_TEXT = '검수 결과가 지금 원고·설정과 맞지 않거나 중간에 멈췄어요. 다시 검수해 주세요.';

export function reviewSummary(vm: VM): ReviewSummary {
  const sev = (s: string) => vm.issues.filter((i) => i.severity === s).length;
  const unresolved = vm.questions.filter(isUnresolvedQuestion).length;
  const counts = { 오류: sev('오류'), 주의: sev('주의'), 참고: sev('참고'), 의심: sev('의심'), 질문: unresolved };
  const review = vm.project.review;
  const reviewed = !!review || vm.coverage.length > 0;
  const state = review?.state ?? (reviewed ? '미완' : '검수 전');
  const stale = state === '오래됨';
  const whole = review?.scope.mode === 'whole';
  const skipped = vm.coverage.filter((c) => c.status === 'skipped').length;
  const settled = vm.coverage.length > 0 && vm.coverage.every((c) => c.status === 'checked' || c.status === 'not-applicable');
  return {
    reviewed,
    state,
    stale,
    whole,
    scopeLabel: review?.scope.label ?? (whole ? '작품 전체' : '일부'),
    counts,
    skipped,
    notApplicable: vm.coverage.filter((c) => c.status === 'not-applicable').length,
    checked: vm.coverage.filter((c) => c.status === 'checked').length,
    // 전부 통과: 작품 전체 범위 + 완전 + 모든 칸 검사함/해당 없음 + 건너뛴 칸·지적·남은 질문 0.
    allPass: !stale && whole && state === '완전' && settled && skipped === 0 && vm.issues.length === 0 && unresolved === 0,
  };
}

/** 검수 상태 한 줄(대시보드 배너·리포트·대화 요약 공통). */
export function reviewStateLine(s: ReviewSummary): string {
  if (!s.reviewed) return '검수 전';
  if (s.stale) return STALE_REVIEW_TEXT;
  return `범위 ${s.scopeLabel} · ${s.state}${s.skipped ? ` · 검사하지 않은 칸 ${s.skipped}개` : ''}${s.allPass ? ' · 전부 통과' : ''}`;
}

// ───────────────────────── 세계 설정 트리 ─────────────────────────

export interface WorldTree {
  title: string;
  groups: { type: Entity['type']; label: string; items: { id: string; name: string; status: Entity['status']; children: { id: string; name: string; status: Entity['status'] }[] }[] }[];
}

/** 분류 트리: 종류 → 엔티티. 세력 아래에는 소속 인물을, 장소 아래에는 그곳에 있는 것을 둔다. */
export function worldTree(vm: VM, labels: Record<string, string>): WorldTree {
  const live = vm.entities.filter((e) => e.status !== 'rejected');
  const childrenOf = (id: string, type: Entity['type']) => {
    const kind = type === 'faction' ? 'membership' : type === 'place' ? 'location' : type === 'rule' ? 'rule-applies-to' : undefined;
    if (!kind) return [];
    const ids = vm.relations.filter((r) => r.kind === kind && r.status !== 'rejected' && (r.from === id || r.to === id)).map((r) => (r.from === id ? r.to : r.from));
    return live.filter((e) => ids.includes(e.id) && e.id !== id && e.type !== type).map((e) => ({ id: e.id, name: e.name, status: e.status }));
  };
  const types: Entity['type'][] = ['character', 'faction', 'place', 'rule', 'item', 'term'];
  return {
    title: vm.project.title,
    groups: types
      .map((type) => ({
        type,
        label: labels[type] ?? type,
        items: live.filter((e) => e.type === type).map((e) => ({ id: e.id, name: e.name, status: e.status, children: childrenOf(e.id, type) })),
      }))
      .filter((g) => g.items.length > 0),
  };
}
