/**
 * Mermaid 생성기(순수 함수). 노드 id는 ASCII, 라벨은 따옴표 안 한국어(mermaidText로 이스케이프).
 * - 채팅용 관계도: 중심 엔티티 1단계, 노드 ≤12·간선 ≤15, 넘으면 생략 수 + 전체판 링크
 * - 작중 상대 순서: flowchart LR(relative-order-gate §6)
 * - 스토리 흐름: 아크 subgraph → 화 카드, 긴장도 xychart-beta
 * - 복선: gantt(dateFormat x, 화 번호를 시점 값으로)
 * - 세계 설정: mindmap
 */
import type { ViewModel } from '../core/types.js';
import { edgeValidAt, egoNetwork, promiseRows, relativeTimeline, storyFlow, worldTree, type RelativeTimeline } from './derive.js';
import { EDGE_KIND_LABEL, ENTITY_TYPE_LABEL, STATUS_LABEL, makeIdMaker, mdText, mermaidText as mt } from './util.js';

export interface MermaidResult {
  /** ```mermaid 펜스 없이 본문만. */
  code: string;
  /** 그림 밑에 붙일 한국어 설명(생략 수, 읽는 법). */
  caption: string;
  /** 그림이 안 보이는 호스트용 Markdown 표. */
  table: string;
  omitted?: { nodes: number; edges: number };
}

/** 표 칸: 이름·인용 같은 동적 글이라 Markdown·HTML 기호를 막는다(`|`도 포함). */
function mdCell(s: unknown): string {
  return mdText(s);
}
function mdTable(head: string[], rows: unknown[][]): string {
  if (!rows.length) return '(표시할 항목이 없어요)';
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)].join('\n');
}

const CLASS_DEFS = [
  '  classDef character fill:#eef2ff,stroke:#3b5bdb,color:#1d2b6b',
  '  classDef faction fill:#fff4e0,stroke:#c77700,color:#5c3700',
  '  classDef place fill:#e6f6ec,stroke:#2f9e5b,color:#164d2c',
  '  classDef item fill:#f3f0ff,stroke:#6b4bc9,color:#33246b',
  '  classDef rule fill:#fdecec,stroke:#b03a3a,color:#5c1d1d',
  '  classDef term fill:#f0eee9,stroke:#8a909a,color:#22252b',
  '  classDef candidate stroke-dasharray:5 4',
  '  classDef issue stroke:#d63c3c,stroke-width:3px',
];

/**
 * 채팅용 관계도(중심 1단계). full=true면 한도 없이 전체(검수/그림 .mmd용).
 * n화 시점은 공개 투영(cutToReveal)한 뷰 모델로 준다(vm.project.revealedThrough).
 */
export function graphMermaid(vm: ViewModel, opts: { focus?: string; full?: boolean; dashboardLink?: string } = {}): MermaidResult {
  const upto = vm.project.revealedThrough;
  const id = makeIdMaker('N');
  const lines = ['flowchart LR'];
  let nodes: ViewModel['entities'];
  let edges: ViewModel['relations'];
  let omitted = { nodes: 0, edges: 0 };
  let centerName = '';
  if (opts.full) {
    nodes = vm.entities.filter((e) => e.type !== 'term' && e.status !== 'rejected');
    const ids = new Set(nodes.map((n) => n.id));
    edges = vm.relations.filter((r) => r.status !== 'rejected' && ids.has(r.from) && ids.has(r.to) && r.from !== r.to && edgeValidAt(r, upto));
  } else {
    const ego = egoNetwork(vm, opts.focus, { maxNodes: 12, maxEdges: 15 });
    nodes = ego.nodes;
    edges = ego.edges;
    omitted = { nodes: ego.omittedNodes, edges: ego.omittedEdges };
    centerName = ego.center?.name ?? '';
  }
  const issueRefs = new Set(vm.issues.flatMap((i) => i.refs));
  if (!nodes.length) lines.push('  empty["아직 확인된 인물·설정이 없어요"]');
  for (const n of nodes) {
    lines.push(`  ${id(n.id)}["${mt(n.name)}${n.status === 'confirmed' ? '' : `<br/>${mt(`(${STATUS_LABEL[n.status]})`)}`}"]`);
  }
  edges.forEach((r) => {
    const arrow = r.status === 'confirmed' ? (r.directed ? '-->' : '---') : r.directed ? '-.->' : '-.-';
    lines.push(`  ${id(r.from)} ${arrow}|"${mt(r.label, 20)}"| ${id(r.to)}`);
  });
  lines.push(...CLASS_DEFS);
  const byType = new Map<string, string[]>();
  for (const n of nodes) byType.set(n.type, [...(byType.get(n.type) ?? []), id(n.id)]);
  for (const [t, ids] of byType) lines.push(`  class ${ids.join(',')} ${t}`);
  const cand = nodes.filter((n) => n.status !== 'confirmed').map((n) => id(n.id));
  if (cand.length) lines.push(`  class ${cand.join(',')} candidate`);
  const iss = nodes.filter((n) => issueRefs.has(n.id)).map((n) => id(n.id));
  if (iss.length) lines.push(`  class ${iss.join(',')} issue`);
  const link = opts.dashboardLink ? ` 전체판: ${opts.dashboardLink}` : '';
  const captionParts = [
    opts.full ? '설정 연결 전체' : centerName ? `‘${mdText(centerName)}’ 중심 1단계 연결(이웃 최대 11명·연결 최대 15개)` : '',
    upto ? `${upto}화까지 드러난 것만` : '',
    '실선은 확정, 점선은 미확정이에요.',
    omitted.nodes || omitted.edges ? `노드 ${omitted.nodes}개·연결 ${omitted.edges}개는 생략했어요.${link}` : '',
  ].filter(Boolean);
  const nameOf = (x: string) => vm.entities.find((e) => e.id === x)?.name ?? x;
  return {
    code: lines.join('\n'),
    caption: captionParts.join(' · '),
    table: mdTable(['A', '연결', 'B', '종류', '상태'], edges.map((r) => [nameOf(r.from), r.label, nameOf(r.to), EDGE_KIND_LABEL[r.kind] ?? r.kind, STATUS_LABEL[r.status]])),
    ...(opts.full ? {} : { omitted }),
  };
}

/**
 * 작중 상대 순서: flowchart LR. 순서 미정 사건은 점선 테두리, 충돌 간선은 빨강.
 * maxNodes를 넘으면 앞쪽만 자르지 않고 이어진 단계를 묶음 노드로 요약한다(노드 ≤ maxNodes, 간선 ≤ maxEdges).
 */
export function timelineMermaid(vm: ViewModel, opts: { maxNodes?: number; maxEdges?: number; tl?: RelativeTimeline; dashboardLink?: string } = {}): MermaidResult {
  const tl = opts.tl ?? relativeTimeline(vm);
  const id = makeIdMaker('E');
  const max = opts.maxNodes ?? Infinity;
  const maxEdges = opts.maxEdges ?? (Number.isFinite(max) ? 15 : Infinity);
  const ordered = [...tl.events].sort((a, b) => (a.isolated ? 1e6 : a.layer) - (b.isolated ? 1e6 : b.layer) || (a.chapter ?? 1e6) - (b.chapter ?? 1e6) || a.id.localeCompare(b.id));
  if (ordered.length > max) return timelineMermaidSummary(vm, tl, ordered, max, opts.dashboardLink);
  const shown = ordered;
  const keep = new Set(shown.map((e) => e.id));
  const nameOf = (x: string) => vm.entities.find((e) => e.id === x)?.name ?? x;
  const lines = ['flowchart LR'];
  if (!shown.length) lines.push('  empty["아직 확인된 사건이 없어요"]');
  for (const ev of shown) {
    const sub = [ev.location ? nameOf(ev.location) : '', ev.participants.slice(0, 2).map(nameOf).join('·')].filter(Boolean).join(' · ');
    lines.push(`  ${id(ev.id)}["${ev.flashback ? '회상 · ' : ''}${mt(ev.title, 30)}${sub ? `<br/>${mt(sub, 30)}` : ''}"]`);
  }
  const edgeLines: { line: string; conflict: boolean }[] = [];
  for (const e of tl.edges) {
    if (!keep.has(e.from) || !keep.has(e.to)) continue;
    const same = e.relation === 'same-time' || e.relation === 'overlaps' || e.relation === 'during';
    const SAME_LABEL: Record<string, string> = { 'same-time': '동시', overlaps: '겹침', during: '도중' };
    const label = same ? e.label || (SAME_LABEL[e.relation] ?? '') : e.label;
    const arrow = same ? (e.status === 'confirmed' ? '===' : '-.-') : e.status === 'confirmed' ? '-->' : '-.->';
    edgeLines.push({ line: `  ${id(e.from)} ${arrow}${label ? `|"${mt(label, 20)}"|` : ''} ${id(e.to)}`, conflict: e.conflict });
  }
  // 간선 한도: 충돌 간선을 먼저 남긴다.
  const edgeTotal = edgeLines.length;
  if (edgeLines.length > maxEdges) {
    const kept = [...edgeLines.filter((x) => x.conflict), ...edgeLines.filter((x) => !x.conflict)].slice(0, maxEdges);
    edgeLines.splice(0, edgeLines.length, ...edgeLines.filter((x) => kept.includes(x)));
  }
  const omittedE = edgeTotal - edgeLines.length;
  lines.push(...edgeLines.map((x) => x.line));
  lines.push('  classDef unknown stroke-dasharray:4 3');
  lines.push('  classDef cycle stroke:#c0392b,stroke-width:3px');
  const unk = shown.filter((e) => e.unordered).map((e) => id(e.id));
  if (unk.length) lines.push(`  class ${unk.join(',')} unknown`);
  const cyc = shown.filter((e) => e.cycle).map((e) => id(e.id));
  if (cyc.length) lines.push(`  class ${cyc.join(',')} cycle`);
  const fb = shown.filter((e) => e.flashback).map((e) => id(e.id));
  if (fb.length) lines.push('  classDef flashback fill:#f3eefb,stroke:#7d5ba6', `  class ${fb.join(',')} flashback`);
  const conflictIdx = edgeLines.map((x, i) => (x.conflict ? i : -1)).filter((i) => i >= 0);
  if (conflictIdx.length) lines.push(`  linkStyle ${conflictIdx.join(',')} stroke:#c0392b,stroke-width:2px`);
  const caption = [
    '왼쪽에서 오른쪽으로 작중 순서예요. 간격은 비례하지 않아요.',
    unk.length ? '점선 테두리는 서로 순서를 모르는 사건이에요.' : '',
    fb.length ? '‘회상’ 사건은 서술한 화가 아니라 작중 시점에 놓았어요.' : '',
    conflictIdx.length ? '빨간 선은 순서가 서로 맞지 않는 곳이에요.' : '',
    omittedE ? `순서 연결 ${omittedE}개는 생략했어요.${opts.dashboardLink ? ` 전체판: ${opts.dashboardLink}` : ''}` : '',
  ].filter(Boolean).join(' ');
  return {
    code: lines.join('\n'),
    caption,
    table: timelineEdgeTable(vm, tl),
    ...(omittedE ? { omitted: { nodes: 0, edges: omittedE } } : {}),
  };
}

function timelineEdgeTable(vm: ViewModel, tl: RelativeTimeline): string {
  const evName = (x: string) => vm.events.find((e) => e.id === x)?.title ?? x;
  return mdTable(['앞', '관계', '뒤', '간격', '상태'], tl.edges.map((e) => [evName(e.from), { before: '먼저', after: '먼저', 'same-time': '동시', overlaps: '겹침', during: '도중' }[e.relation], evName(e.to), e.label, STATUS_LABEL[e.status]]));
}

/** 사건이 한도보다 많을 때: 이어진 단계를 묶어 노드 ≤ max개로 줄이고, 묶음끼리 순서대로 잇는다. */
function timelineMermaidSummary(vm: ViewModel, tl: RelativeTimeline, ordered: RelativeTimeline['events'], max: number, dashboardLink?: string): MermaidResult {
  const id = makeIdMaker('S');
  const isolated = ordered.filter((e) => e.isolated);
  const slots = Math.max(1, max - (isolated.length ? 1 : 0));
  const per = Math.max(1, Math.ceil(tl.layers / slots));
  const groups: { label: string; events: typeof ordered }[] = [];
  for (let c = 0; c < tl.layers; c += per) {
    const to = Math.min(tl.layers, c + per);
    const evs = ordered.filter((e) => !e.isolated && e.layer >= c && e.layer < to);
    if (evs.length) groups.push({ label: to - c > 1 ? `${c + 1}~${to}단계` : `${c + 1}단계`, events: evs });
  }
  if (isolated.length) groups.push({ label: '순서 미정', events: isolated });
  const lines = ['flowchart LR'];
  groups.forEach((g, i) => {
    const names = g.events.slice(0, 2).map((e) => `${e.flashback ? '회상 · ' : ''}${e.title}`);
    const more = g.events.length - names.length;
    lines.push(`  ${id(String(i))}["${mt(`${g.label} · 사건 ${g.events.length}개`, 30)}<br/>${mt(names.join(', '), 40)}${more ? `<br/>${mt(`외 ${more}개`)}` : ''}"]`);
  });
  const chain = groups.filter((g) => g.label !== '순서 미정');
  for (let i = 1; i < chain.length; i++) lines.push(`  ${id(String(i - 1))} --> ${id(String(i))}`);
  lines.push('  classDef unknown stroke-dasharray:4 3', '  classDef cycle stroke:#c0392b,stroke-width:3px');
  const unk = groups.map((g, i) => (g.label === '순서 미정' || g.events.some((e) => e.unordered) ? id(String(i)) : '')).filter(Boolean);
  if (unk.length) lines.push(`  class ${unk.join(',')} unknown`);
  const cyc = groups.map((g, i) => (g.events.some((e) => e.cycle) ? id(String(i)) : '')).filter(Boolean);
  if (cyc.length) lines.push(`  class ${cyc.join(',')} cycle`);
  const caption = [
    `사건 ${ordered.length}개를 작중 순서 단계별 ${groups.length}묶음으로 줄였어요. 왼쪽에서 오른쪽으로 작중 순서예요.`,
    cyc.length ? '빨간 테두리 묶음에 순서가 서로 맞지 않는 곳이 있어요.' : '',
    `사건 하나하나는 전체판에서 볼 수 있어요.${dashboardLink ? ` 전체판: ${dashboardLink}` : ''}`,
  ].filter(Boolean).join(' ');
  return {
    code: lines.join('\n'),
    caption,
    table: timelineEdgeTable(vm, tl),
    omitted: { nodes: ordered.length - groups.length, edges: tl.edges.length - Math.max(0, chain.length - 1) },
  };
}

/** 스토리 흐름: 아크 subgraph 안에 화 카드, 훅으로 다음 화 연결. 훅 없는 화는 점선. */
export function flowMermaid(vm: ViewModel): MermaidResult {
  const id = makeIdMaker('C');
  const aid = makeIdMaker('A');
  const flow = storyFlow(vm);
  const lines = ['flowchart TB'];
  if (!vm.chapters.length) lines.push('  empty["아직 화 정보가 없어요"]');
  const label = (c: ViewModel['chapters'][number]) => {
    const pov = c.pov ? (vm.entities.find((e) => e.id === c.pov)?.name ?? c.pov) : '';
    const meta = [pov ? `시점 ${pov}` : '', c.tension ? `긴장 ${c.tension}` : ''].filter(Boolean).join(' · ');
    return `${id(String(c.no))}["${mt(`${c.no}화${c.title ? ` ${c.title}` : ''}`, 30)}${meta ? `<br/>${mt(meta)}` : ''}"]`;
  };
  const inArc = new Set<number>();
  for (const a of vm.arcs) {
    const chs = vm.chapters.filter((c) => c.arc === a.id);
    if (!chs.length) continue;
    lines.push(`  subgraph ${aid(a.id)}["${mt(a.title, 30)}"]`, '    direction TB');
    for (const c of chs) {
      lines.push(`    ${label(c)}`);
      inArc.add(c.no);
    }
    lines.push('  end');
  }
  for (const c of vm.chapters) if (!inArc.has(c.no)) lines.push(`  ${label(c)}`);
  for (let i = 0; i + 1 < vm.chapters.length; i++) {
    const c = vm.chapters[i]!;
    const n = vm.chapters[i + 1]!;
    lines.push(c.hook ? `  ${id(String(c.no))} -->|"${mt(`훅: ${c.hook}`, 24)}"| ${id(String(n.no))}` : `  ${id(String(c.no))} -.->|"훅 없음"| ${id(String(n.no))}`);
  }
  lines.push('  classDef nohook fill:#fff4e0,stroke:#c77700,stroke-width:2px,stroke-dasharray:5 3');
  lines.push('  classDef haserror stroke:#d63c3c,stroke-width:3px');
  const noHook = flow.chapters.filter((c, i) => c.noHook && i < flow.chapters.length - 1).map((c) => id(String(c.no)));
  if (noHook.length) lines.push(`  class ${noHook.join(',')} nohook`);
  const err = flow.chapters.filter((c) => c.issues).map((c) => id(String(c.no)));
  if (err.length) lines.push(`  class ${err.join(',')} haserror`);
  return {
    code: lines.join('\n'),
    caption: '아크별 화 카드와 다음 화로 넘어가는 훅이에요. 점선은 훅이 없는 곳이에요.',
    table: mdTable(['화', '제목', '시점', '긴장', '분량(자)', '훅'], vm.chapters.map((c) => [c.no, c.title ?? '', c.pov ? (vm.entities.find((e) => e.id === c.pov)?.name ?? c.pov) : '', c.tension ?? '', c.wordCount ?? '', c.hook ?? '없음'])),
  };
}

/** 화별 긴장도·분량(xychart-beta). */
export function tensionMermaid(vm: ViewModel): MermaidResult {
  const chs = vm.chapters;
  // 화가 하나도 없으면 지어낸 '1화'·0 점을 그리지 않고 자료 없음 그림을 돌려준다.
  if (!chs.length) return { code: 'flowchart LR\n  empty["아직 화 정보가 없어요"]', caption: '긴장도·분량을 그릴 화가 아직 없어요.', table: mdTable(['화', '긴장도', '분량(자)'], []) };
  const xs = chs.map((c) => `"${c.no}화"`).join(', ');
  const hasWords = chs.some((c) => c.wordCount);
  const maxK = Math.max(5, ...chs.map((c) => Math.ceil((c.wordCount ?? 0) / 1000)));
  const lines = [
    'xychart-beta',
    `    title "${hasWords ? '화별 분량(천 자)과 긴장도' : '화별 긴장도'}"`,
    `    x-axis [${xs}]`,
    `    y-axis "${hasWords ? '값' : '긴장도'}" 0 --> ${hasWords ? maxK : 5}`,
  ];
  if (hasWords) lines.push(`    bar [${chs.map((c) => (c.wordCount ? Math.round(c.wordCount / 100) / 10 : 0)).join(', ')}]`);
  lines.push(`    line [${chs.map((c) => c.tension ?? 0).join(', ')}]`);
  return {
    code: lines.join('\n'),
    caption: hasWords ? '막대는 분량(천 자), 선은 긴장도(1~5)예요. 0은 아직 적지 않은 화예요.' : '선은 화별 긴장도(1~5)예요.',
    table: mdTable(['화', '긴장도', '분량(자)'], chs.map((c) => [c.no, c.tension ?? '', c.wordCount ?? ''])),
  };
}

/** 복선 gantt: 화 번호를 시점 값으로 쓴다(dateFormat x). 날짜가 아니라 화 순서예요. */
export function promiseGanttMermaid(vm: ViewModel): MermaidResult {
  const { rows, lastChapter } = promiseRows(vm);
  const id = makeIdMaker('P');
  const lines = ['gantt', '    title 복선 지도(가로축 = 화 번호)', '    dateFormat x', '    axisFormat %-L', '    tickInterval 1millisecond'];
  const sections: [string, typeof rows][] = [
    ['회수 전', rows.filter((r) => r.payoff == null && r.state !== 'dropped' && r.state !== '미끼')],
    ['회수함', rows.filter((r) => r.payoff != null)],
    ['접음·미끼', rows.filter((r) => r.payoff == null && (r.state === 'dropped' || r.state === '미끼'))],
  ];
  let any = false;
  for (const [name, list] of sections) {
    const items = list.filter((r) => r.planted);
    if (!items.length) continue;
    lines.push(`    section ${name}`);
    for (const r of items) {
      const start = r.planted!;
      const end = (typeof r.payoff === 'number' ? r.payoff : Math.max(start, lastChapter)) + 1;
      const tags = [r.payoff == null && (r.pastTarget || r.noPlan) ? 'crit' : '', r.payoff == null ? 'active' : 'done'].filter(Boolean).join(', ');
      lines.push(`    ${ganttText(r.title)} :${tags ? `${tags}, ` : ''}${id(r.id)}, ${start}, ${end}`);
      if (r.softTarget) lines.push(`    ${ganttText(`${r.title} 회수 목표`)} :${id(`${r.id}t`)}, ${r.softTarget.from}, ${r.softTarget.to + 1}`);
      any = true;
    }
  }
  if (!any) return { code: 'flowchart LR\n  empty["아직 확인된 복선이 없어요"]', caption: '그릴 복선이 아직 없어요.', table: mdTable(['복선', '심은 화', '회수', '계획', '회수 목표', '상태'], []) };
  return {
    code: lines.join('\n'),
    caption: '가로축 숫자는 날짜가 아니라 화 번호예요. 막대는 심은 화에서 회수한 화(회수 전이면 지금 화)까지예요. 빨간 막대는 계획이 없거나 목표를 지난 복선이에요.',
    table: mdTable(['복선', '심은 화', '회수', '계획', '회수 목표', '상태'], rows.map((r) => [
      r.title,
      r.planted ? `${r.planted}화` : '',
      typeof r.payoff === 'number' ? `${r.payoff}화` : '회수 전',
      r.plan ?? '(비어 있음)',
      r.softTarget ? `${r.softTarget.approx ? '약 ' : ''}${r.softTarget.from}~${r.softTarget.to}화` : r.recommendation?.window ? `추천 ${r.recommendation.window.from}~${r.recommendation.window.to}화` : '',
      STATUS_LABEL[r.status ?? 'candidate'],
    ])),
  };
}

/** gantt 작업 이름: 콜론·세미콜론·#은 문법 기호라 빼고, 'Section'·'title' 같은 키워드로 시작하면 앞에 표시를 붙여 작업으로 읽히게 한다. */
const GANTT_KEYWORD = /^(section|title|dateformat|axisformat|tickinterval|excludes|includes|todaymarker|weekday|weekend|click|acctitle|accdescr|inclusiveenddates|topaxis|displaymode)\b/i;
export function ganttText(s: string): string {
  const t = s.replace(/[:;#\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '이름 없음';
  return GANTT_KEYWORD.test(t) ? `· ${t}` : t;
}

/** 세계 설정 mindmap. 괄호·대괄호는 모양 문법이라 텍스트를 ["..."]로 감싼다. */
export function worldMermaid(vm: ViewModel): MermaidResult {
  const tree = worldTree(vm, ENTITY_TYPE_LABEL);
  const id = makeIdMaker('W');
  const lines = ['mindmap', `  root(("${mt(tree.title, 30)}"))`];
  for (const g of tree.groups) {
    lines.push(`    ${id(`g${g.type}`)}["${mt(g.label)}"]`);
    for (const it of g.items) {
      lines.push(`      ${id(it.id)}["${mt(it.name + (it.status === 'confirmed' ? '' : ` (${STATUS_LABEL[it.status]})`))}"]`);
      for (const c of it.children.slice(0, 8)) lines.push(`        ${id(`${it.id}>${c.id}`)}["${mt(c.name)}"]`);
    }
  }
  if (!tree.groups.length) lines.push('    empty["아직 확인된 설정이 없어요"]');
  return {
    code: lines.join('\n'),
    caption: '종류별로 묶은 작품 설정이에요. 세력 아래는 소속, 장소 아래는 그곳에 있는 것이에요.',
    table: mdTable(['종류', '이름', '상태'], tree.groups.flatMap((g) => g.items.map((it) => [g.label, it.name, STATUS_LABEL[it.status]]))),
  };
}

/** 펜스로 감싼 Markdown 블록. */
export function fence(code: string): string {
  return `\`\`\`mermaid\n${code}\n\`\`\``;
}
