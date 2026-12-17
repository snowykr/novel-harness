/**
 * 오프라인 HTML 대시보드(검수/한눈에.html). 템플릿(dashboard.template.html, esbuild text 로더) + 서버 쪽 정적 마크업 + 내장 JSON.
 * - 탭 7개: 개요 · 설정 연결 · 타임라인 · 스토리 흐름 · 복선 · 세계 설정 · 검수 리포트(질문함·히트맵·검사하지 않음)
 * - 바깥 URL·CDN 없음. 데이터는 <script id="nh-data" type="application/json">에 `<` 이스케이프로 넣고, 스크립트는 textContent만 쓴다.
 * - 독자용(revealedThrough)이면 검수 리포트 탭을 만들지 않는다.
 */
import type { ViewModel } from '../core/types.js';
import template from './dashboard.template.html';
import {
  heatmap,
  isUnresolvedQuestion,
  marksOf,
  reviewStateLine,
  promiseRows,
  relativeTimeline,
  reviewSummary,
  summaryCounts,
  summaryCountsLine,
  settingsGraph,
  skippedGroups,
  storyFlow,
  worldTree,
  type HeatState,
  type Heatmap,
} from './derive.js';
import { questionKindLabel } from './report.js';
import { svgFlow, svgGraph, svgPromises, svgTimeline, svgWorld, timelinePages } from './svg.js';
import {
  AXIS_LABEL,
  EDGE_KIND_LABEL,
  ENTITY_TYPE_LABEL,
  STATUS_LABEL,
  checkTitle,
  escapeHtml as esc,
  jsonForScript,
  locatorLabel,
  skipReasonLabel,
  type VMStatus,
} from './util.js';

export const DASHBOARD_TABS = [
  { id: 'overview', label: '개요' },
  { id: 'graph', label: '설정 연결' },
  { id: 'timeline', label: '타임라인' },
  { id: 'flow', label: '스토리 흐름' },
  { id: 'promises', label: '복선' },
  { id: 'world', label: '세계 설정' },
  { id: 'report', label: '검수 리포트' },
] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number]['id'];

const SEV_CLASS: Record<string, string> = { 오류: 'err', 주의: 'warn', 참고: 'info', 의심: 'sus' };

function bannerClass(s: ReturnType<typeof reviewSummary>): string {
  return s.allPass ? 'ok' : s.state === '완전' ? '' : 'partial';
}

function chip(status: VMStatus | undefined): string {
  const s = status ?? 'candidate';
  return `<span class="chip st-${s}">${esc(STATUS_LABEL[s])}</span>`;
}

function quote(loc: { quote: string; doc: string; paragraph?: number | undefined }): string {
  return `<blockquote>${esc(loc.quote)}<cite>${esc(locatorLabel(loc))}</cite></blockquote>`;
}

/**
 * 넓은 화면(기본 1000, 옆 패널이 있는 관계도는 880)과 좁은 화면(640)용 그림을 둘 다 넣고 CSS 너비 조건으로 하나만 보인다.
 * 한 그림을 줄여 보이면 글자가 읽을 수 없을 만큼 작아지기 때문이다.
 */
function responsive(draw: (width: number) => string, wide = 1000): string {
  return `<div class="vw-wide">${draw(wide)}</div><div class="vw-narrow">${draw(640)}</div>`;
}

function overview(vm: ViewModel): string {
  const s = reviewSummary(vm);
  const count = (t: string) => vm.entities.filter((e) => e.type === t && e.status !== 'rejected').length;
  const c = vm.project.counts;
  const pr = promiseRows(vm);
  const stats: [string, string | number][] = [
    ['인물', count('character')],
    ['장소', count('place')],
    ['세력', count('faction')],
    ['물건·규칙', count('item') + count('rule')],
    ['사건', vm.events.length],
    ['화', vm.chapters.length],
    ['회수 전 복선', pr.rows.filter((r) => r.payoff == null && r.state !== 'dropped' && r.state !== '미끼').length],
  ];
  if (c) stats.push(['설정 항목 확정 / 미확정', `${c.confirmed} / ${c.candidate}${c.recheck ? ` (재확인 ${c.recheck})` : ''}`], ['등록된 인물·장소 등', c.entities]);
  const reader = vm.project.revealedThrough;
  const banner = reader
    ? `<div class="banner reader">${esc(`${reader}화까지 공개된 내용만 담은 독자용 보기예요.`)}</div>`
    : !s.reviewed
      ? '<div class="banner pending">아직 검수 전이에요. "검수해 줘"라고 말하면 시작해요.</div>'
      : `<div class="banner ${bannerClass(s)}">${esc(s.stale ? reviewStateLine(s) : `검수 ${reviewStateLine(s)}`)}</div>`;
  const top = vm.issues
    .slice()
    .sort((a, b) => ['오류', '주의', '의심', '참고'].indexOf(a.severity) - ['오류', '주의', '의심', '참고'].indexOf(b.severity))
    .slice(0, 6)
    .map((i) => `<li><span class="sev ${SEV_CLASS[i.severity]}">${esc(i.severity)}</span><a class="rowlink" href="#report" data-goto-issue="${esc(i.id)}">${esc(i.title)}</a>${i.chapter ? `<span class="hint">${i.chapter}화</span>` : ''}</li>`)
    .join('');
  const openQ = vm.questions.filter(isUnresolvedQuestion).slice(0, 5)
    .map((q) => `<li><span class="qno">질문</span><a class="rowlink" href="#report" data-goto-question="${esc(q.id)}">${esc(q.question)}</a></li>`)
    .join('');
  const arcs = vm.arcs.map((a) => `<div class="arcrow"><div class="t">${esc(a.title)}</div><span class="chip">${a.chapters.length ? `${a.chapters[0]}~${a.chapters[a.chapters.length - 1]}화` : '화 미정'}</span>${a.goal ? `<div class="g">${esc(a.goal)}</div>` : ''}</div>`).join('');
  return `${banner}
<div class="grid stats">${stats.map(([k, v]) => `<div class="card stat"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>
${reader ? '' : `<div class="grid two">
  <div class="card"><h2 class="sec-title">먼저 볼 것</h2>${top ? `<ul class="list">${top}</ul>` : `<p class="hint">${s.stale ? '검수 결과가 오래돼 보여 주지 않아요.' : s.reviewed ? '지적이 없어요.' : '검수 전이에요.'}</p>`}</div>
  <div class="card"><h2 class="sec-title">남은 질문</h2>${openQ ? `<ul class="list">${openQ}</ul>` : '<p class="hint">남은 질문이 없어요.</p>'}</div>
</div>`}
<h2 class="sec-title">아크</h2><div class="card">${arcs || '<p class="hint">아크가 아직 없어요.</p>'}</div>
<h2 class="sec-title">화별 긴장도와 분량</h2><div class="card scroll">${responsive((w) => svgFlow(storyFlow(vm).chapters, vm, { width: w }))}</div>`;
}

function graphTab(vm: ViewModel): string {
  const maxCh = Math.max(1, ...vm.chapters.map((c) => c.no));
  const legendTypes = (['character', 'faction', 'place', 'item', 'rule'] as const).map((t) => `<span><i class="lg t-${t}"></i>${esc(ENTITY_TYPE_LABEL[t])}</span>`).join('');
  const legendKinds = Object.entries(EDGE_KIND_LABEL).map(([k, l]) => `<span><i class="ll k-${k}"></i>${esc(l)}</span>`).join('');
  return `<div class="toolbar">
  <label class="slider">몇 화 시점?
    <input type="range" id="ch-slider" min="1" max="${maxCh}" value="${maxCh}" aria-label="화 시점">
    <output id="ch-out">${maxCh}화</output>
  </label>
  <label class="hint"><input type="checkbox" id="show-cand" checked> 미확정 연결도 보기</label>
</div>
<div class="graph-wrap">
  <div id="graph-box" class="card graph-card">${responsive((w) => svgGraph(settingsGraph(vm, { width: w, height: w > 640 ? 620 : 560 }), vm, maxCh, `graph-${w}`), 880)}</div>
  <aside id="side" class="card side" aria-live="polite"><p class="hint">점을 누르면 자세한 내용이 나와요.</p></aside>
</div>
<div class="legend">${legendTypes}<span class="sep"></span>${legendKinds}<span class="sep"></span><span><i class="ll dashed"></i>미확정</span><span><i class="ll ended"></i>끝난 관계</span><span><i class="lg ring"></i>지적 있음</span></div>
<p class="hint">인물뿐 아니라 장소·세력·물건·세계 규칙도 함께 이어요. 실선은 확정, 점선은 아직 확인하지 않은 연결이에요.</p>`;
}

function timelineTab(vm: ViewModel): string {
  const tl = relativeTimeline(vm);
  const byChapter = vm.chapters.map((c) => {
    const evs = vm.events.filter((e) => e.chapter === c.no);
    return `<tr><th>${c.no}화</th><td>${evs.length ? evs.map((e) => `<button class="ref" data-event="${esc(e.id)}">${e.flashback ? '회상 · ' : ''}${esc(e.title)}</button>`).join('') : '<span class="hint">—</span>'}</td><td>${c.reveals.map((r) => `<span class="chip">${esc(r)}</span>`).join(' ')}</td></tr>`;
  }).join('');
  return `<h2 class="sec-title">작중 상대 순서 <span class="hint">날짜 없이 앞뒤 관계만으로 단계를 나눴어요. 같은 단계는 서로 순서를 모르거나 동시예요. 간격은 비례하지 않아요.${timelinePages(tl, 1000).length > 1 ? ` 단계가 ${tl.layers}개라 옆으로 넘기며 보세요. 인물 이름은 왼쪽에 붙어 있어요.` : ''}</span></h2>
${tl.hasCycle ? '<div class="banner partial">순서가 돌고 도는 곳이 있어요. 빨간 선을 확인해 주세요.</div>' : ''}
<div class="card tl-card">${svgTimeline(tl, vm, { width: 1000, scroll: true })}</div>
<div class="legend"><span><i class="lg ev"></i>확정 사건</span><span><i class="lg ev dashed"></i>미확정·순서 미정</span><span><i class="ll conflict"></i>순서 충돌</span><span><i class="ll same"></i>같은 사건(여러 인물)</span>${tl.events.some((e) => e.flashback) ? '<span><i class="lg ev flashback"></i>회상(서술한 화가 아니라 작중 시점에 놓음)</span>' : ''}</div>
<div id="tl-detail" class="card" aria-live="polite"><p class="hint">사건을 누르면 앞뒤 순서와 근거가 나와요.</p></div>
<h2 class="sec-title">서술 순서상 공개 <span class="hint">화별로 나오는 사건과 독자에게 드러나는 것이에요.</span></h2>
<div class="card scroll"><table class="tbl"><thead><tr><th>화</th><th>사건</th><th>드러나는 것</th></tr></thead><tbody>${byChapter || '<tr><td colspan="3" class="hint">화 정보가 없어요.</td></tr>'}</tbody></table></div>`;
}

function flowTab(vm: ViewModel): string {
  const flow = storyFlow(vm);
  const marks = vm.issues;
  const card = (c: ViewModel['chapters'][number]) => {
    const fc = flow.chapters.find((x) => x.no === c.no)!;
    const pov = c.pov ? (vm.entities.find((e) => e.id === c.pov)?.name ?? c.pov) : undefined;
    const row = (k: string, v: string | undefined) => `<dt>${esc(k)}</dt><dd>${v ? esc(v) : '<span class="missing">비어 있음</span>'}</dd>`;
    const iss = marks.filter((i) => i.chapter === c.no);
    return `<article class="card chcard${fc.noHook ? ' nohook' : ''}" id="card-${c.no}"><div class="hd"><div><div class="hint">${c.no}화${c.wordCount ? ` · ${c.wordCount.toLocaleString('ko-KR')}자` : ''}</div><h4>${esc(c.title ?? `${c.no}화`)}</h4></div>${c.tension ? `<span class="chip">긴장 ${c.tension}</span>` : ''}</div>
<dl>${row('시점', pov)}${row('목표', c.goal)}${row('갈등', c.conflict)}${row('전환', c.turn)}${row('결과', c.result)}${row('훅', c.hook)}</dl>
${iss.length ? `<div class="iss">${iss.map((i) => `<a class="sev ${SEV_CLASS[i.severity]}" href="#report" data-goto-issue="${esc(i.id)}">${esc(`${i.severity} · ${i.title}`)}</a>`).join(' ')}</div>` : ''}</article>`;
  };
  const inArc = new Set<number>();
  const arcSections = vm.arcs.map((a) => {
    const chs = vm.chapters.filter((c) => c.arc === a.id);
    chs.forEach((c) => inArc.add(c.no));
    return `<section class="arc"><div class="arc-h"><h3>${esc(a.title)}</h3>${a.chapters.length ? `<span class="chip">${a.chapters[0]}~${a.chapters[a.chapters.length - 1]}화</span>` : ''}${a.goal ? `<span class="hint">아크 목표: ${esc(a.goal)}</span>` : ''}</div><div class="grid cards">${chs.map(card).join('') || '<p class="hint">이 아크의 화 카드가 아직 없어요.</p>'}</div></section>`;
  }).join('');
  const rest = vm.chapters.filter((c) => !inArc.has(c.no));
  return `<h2 class="sec-title">긴장도와 분량 <span class="hint">선은 화별 긴장도(1~5), 막대는 분량이에요. ⚠는 다음 화로 넘어가는 훅이 비어 있는 화예요.</span></h2>
<div class="card scroll">${responsive((w) => svgFlow(flow.chapters, vm, { width: w }))}</div>
${arcSections}${rest.length ? `<section class="arc"><div class="arc-h"><h3>아크 밖의 화</h3></div><div class="grid cards">${rest.map(card).join('')}</div></section>` : ''}
${vm.chapters.length ? '' : '<p class="hint">화 카드가 아직 없어요.</p>'}`;
}

function promisesTab(vm: ViewModel): string {
  const pr = promiseRows(vm);
  const STATE_LABEL: Record<string, string> = { planted: '심음', active: '진행 중', paid: '회수함', dropped: '접음', 미끼: '미끼' };
  const cards = (st: string) => pr.rows.filter((r) => r.state === st).map((r) => {
    const target = r.softTarget ? `회수 목표 ${r.softTarget.approx ? '약 ' : ''}${r.softTarget.from}~${r.softTarget.to}화(${r.softTarget.source === 'author' ? '작가' : '추천'})` : '';
    const rec = r.recommendation;
    const recText = rec ? `${rec.window ? `${rec.window.from}~${rec.window.to}화` : rec.value !== undefined ? `${rec.value}${rec.unit ?? ''}` : ''} ${rec.reason}`.trim() : '';
    return `<div class="pcard${r.pastTarget ? ' passed' : ''}" id="prm-${esc(r.id)}"><div class="t">${esc(r.title)} ${chip(r.status)}</div>
<div class="s">${esc(`${r.planted ? `${r.planted}화 심음` : '심은 화 미상'}${typeof r.payoff === 'number' ? ` → ${r.payoff}화 회수` : r.elapsed !== undefined ? ` · 회수 전(${r.elapsed}화 경과)` : ''}`)}</div>
<div class="s">${r.plan ? `계획: ${esc(r.plan)}` : '<span class="missing">회수 계획이 비어 있어요</span>'}</div>
${target ? `<div class="s">${esc(target)}${r.pastTarget ? ' · <b class="warn-t">목표를 지났어요</b>' : ''}</div>` : ''}
${recText ? `<div class="rec"><b>추천</b> ${esc(recText)}</div>` : ''}
${r.openQuestions ? `<div class="s"><a href="#report" class="qno">질문 ${r.openQuestions}개</a></div>` : ''}</div>`;
  }).join('');
  const board = ['planted', 'active', 'paid', 'dropped', '미끼'].map((st) => {
    const n = pr.rows.filter((r) => r.state === st).length;
    if (!n && (st === 'dropped' || st === '미끼')) return '';
    return `<div class="col"><h3>${esc(STATE_LABEL[st] ?? st)} <span class="hint">${n}</span></h3>${cards(st) || '<p class="hint">없음</p>'}</div>`;
  }).join('');
  return `<h2 class="sec-title">복선 지도 <span class="hint">심은 화부터 회수한 화까지 막대예요. 빗금은 아직 회수 전, 옅은 칸은 작가 목표, 점선 칸은 추천 구간이에요.</span></h2>
<div class="card scroll">${responsive((w) => svgPromises(pr.rows, pr.lastChapter, pr.maxChapter, vm, { width: w, defsId: `promises-${w}` }))}</div>
<h2 class="sec-title">상태별 보드</h2><div class="grid board">${board}</div>`;
}

function worldTab(vm: ViewModel): string {
  const tree = worldTree(vm, ENTITY_TYPE_LABEL);
  const marks = marksOf(vm);
  const lists = tree.groups.map((g) => `<section class="card wgroup"><h3>${esc(g.label)} <span class="hint">${g.items.length}</span></h3><ul class="list">${g.items.map((it) => {
    const e = vm.entities.find((x) => x.id === it.id)!;
    const n = marks.issues.get(e.id)?.length ?? 0;
    return `<li><button class="rowbtn" data-id="${esc(e.id)}"><b>${esc(e.name)}</b>${e.aliases.length ? ` <span class="hint">${esc(e.aliases.join(', '))}</span>` : ''}${e.summary ? `<div class="hint">${esc(e.summary)}</div>` : ''}</button>${chip(e.status)}${n ? `<span class="sev err">지적 ${n}</span>` : ''}</li>`;
  }).join('')}</ul></section>`).join('');
  return `<h2 class="sec-title">세계 설정 분류 <span class="hint">종류별로 묶었어요. 세력 아래는 소속, 장소 아래는 그곳에 있는 것, 규칙 아래는 적용 대상이에요.</span></h2>
<div class="card scroll">${responsive((w) => svgWorld(tree, { width: w }))}</div>
<div class="grid wgrid">${lists || '<p class="hint">아직 확인된 설정이 없어요.</p>'}</div>`;
}

const HEAT_SYMBOL: Record<HeatState, string> = { pass: '✓', err: '!', suspect: '?!', warn: '!', info: '!', question: '?', skipped: '/', na: '' };
const HEAT_LABEL: Record<HeatState, string> = { pass: '통과', err: '지적(오류)', suspect: '지적(의심)', warn: '지적(주의)', info: '지적(참고)', question: '질문', skipped: '검사하지 않음', na: '해당 없음' };

function heatTable(vm: ViewModel, hm: Heatmap, hidden: boolean): string {
  if (!hm.rows.length || !hm.columns.length) return `<div class="hm-table${hidden ? ' off' : ''}" data-hm-table="${hm.mode}"><p class="hint">이 보기로 나눌 칸이 없어요.</p></div>`;
  const axes = [...new Set(hm.rows.map((r) => r.axis))];
  const head = `<thead><tr><th class="ck-name">검사</th>${hm.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>`;
  const bodies = axes.map((ax) => {
    const rows = hm.rows.filter((r) => r.axis === ax);
    return `<tbody data-axis="${esc(ax)}"><tr class="axis-h"><th colspan="${hm.columns.length + 1}"><button class="axis-toggle" data-axis-toggle="${esc(ax)}">${esc(AXIS_LABEL[ax] ?? ax)} <span class="hint">${rows.length}</span></button></th></tr>${rows.map((r) => `<tr class="ck-row"><th class="ck-name">${esc(checkTitle(r.checkId))}</th>${hm.columns.map((c) => {
      const cell = r.cells[c.key];
      if (!cell) return '<td class="h-none"></td>';
      const reason = cell.state === 'skipped' ? skipReasonLabel(cell.reason).text : '';
      const sym = cell.state === 'skipped' ? reason.slice(0, 1) : HEAT_SYMBOL[cell.state];
      return `<td class="h-${cell.state}" data-cell="1" data-check="${esc(checkTitle(r.checkId))}" data-unit="${esc(c.label)}" data-state="${esc(HEAT_LABEL[cell.state])}" data-detail="${esc([reason, cell.result ?? '', cell.count > 1 ? `칸 ${cell.count}개` : ''].filter(Boolean).join(' · '))}" tabindex="0">${esc(sym)}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
  }).join('');
  return `<div class="hm-table${hidden ? ' off' : ''}" data-hm-table="${hm.mode}"><table class="hm">${head}${bodies}</table></div>`;
}

function reportTab(vm: ViewModel): string {
  const s = reviewSummary(vm);
  const head = !s.reviewed
    ? '<div class="banner pending">아직 검수 전이에요. "검수해 줘"라고 말하면 시작해요. 검수 결과가 생기면 지적·질문·검사 범위가 여기에 나와요.</div>'
    : `<div class="banner ${bannerClass(s)}">${esc(s.stale ? reviewStateLine(s) : `${reviewStateLine(s)} · ${summaryCountsLine(s)}`)}</div>`;
  const sevs = ['오류', '주의', '참고', '의심'].filter((x) => vm.issues.some((i) => i.severity === x));
  const filters = vm.issues.length ? `<div class="filters" id="filters"><button class="on" data-sev="all">전체 ${vm.issues.length}</button>${sevs.map((x) => `<button data-sev="${esc(x)}">${esc(x)} ${vm.issues.filter((i) => i.severity === x).length}</button>`).join('')}</div>` : '';
  const issueCards = ['오류', '주의', '의심', '참고'].flatMap((sev) => vm.issues.filter((i) => i.severity === sev)).map((i) => {
    const [first, ...rest] = i.evidence;
    return `<article class="card issue ${SEV_CLASS[i.severity]}" id="iss-${esc(i.id)}" data-sev="${esc(i.severity)}"><header><span class="sev ${SEV_CLASS[i.severity]}">${esc(i.severity === '의심' && i.baseSeverity ? `의심 · 확정되면 ${i.baseSeverity}` : i.severity)}</span><h3>${esc(i.title)}</h3><span class="id">${esc(checkTitle(i.checkId))}</span></header><dl>
<dt>위치</dt><dd>${i.chapter ? `<a class="ref" href="#flow" data-card="${i.chapter}">${i.chapter}화</a>` : ''}${first ? quote(first) : ''}</dd>
${rest.length ? `<dt>근거</dt><dd>${rest.map(quote).join('')}</dd>` : ''}
<dt>왜 문제인가요</dt><dd>${esc(i.why)}</dd>
${i.fixOptions.length ? `<dt>고를 수 있는 방법</dt><dd><ol>${i.fixOptions.map((o) => `<li>${esc(o)}</li>`).join('')}</ol></dd>` : ''}</dl></article>`;
  }).join('');
  const qs = vm.questions.filter(isUnresolvedQuestion);
  const bundleOf = (qid: string) => vm.bundles.find((b) => b.questionIds.includes(qid));
  const qCards = qs.map((q, k) => {
    const r = q.recommendation;
    const b = bundleOf(q.id);
    return `<article class="card qbox" id="q-${esc(q.id)}"><header><span class="qno">질문 ${q.displayNo ?? k + 1}</span><span class="chip">${esc(questionKindLabel(q.kind))}</span>${q.status === 'deferred' ? '<span class="chip">미뤄 둠</span>' : ''}<h3>${esc(q.question)}</h3></header>
${q.reason ? `<div class="why">${esc(q.reason)}</div>` : ''}${q.evidence.map(quote).join('')}
${q.options.length ? `<ol>${q.options.map((o) => `<li>${esc(o)}</li>`).join('')}</ol>` : ''}
${r ? `<div class="rec"><b>추천${r.window ? ` ${r.window.from}~${r.window.to}화` : r.value !== undefined ? ` ${r.value}${r.unit ?? ''}` : ''}</b> ${esc(r.reason)} <span class="hint">(${esc({ high: '확신 높음', medium: '확신 보통', low: '확신 낮음' }[r.confidence])})</span></div>` : ''}
${b ? `<div class="hint">함께 묻는 질문 묶음: ${esc(b.reason)}</div>` : ''}</article>`;
  }).join('');
  const groups = skippedGroups(vm);
  const skipped = groups.map((g) => `<li><div><b>${esc(g.text)}</b> — ${g.count}칸${g.samples.length ? ` <span class="hint">(${esc(g.samples.join(', '))})</span>` : ''}</div><div class="hint">${esc(g.checks.slice(0, 4).map(checkTitle).join(', '))}${g.checks.length > 4 ? ` 외 ${g.checks.length - 4}개` : ''}</div>${g.fix ? `<div class="fix">${esc(g.fix)}</div>` : ''}</li>`).join('');
  const modes: Heatmap['mode'][] = ['chapter', 'entity', 'doc'];
  const heat = vm.coverage.length
    ? `<div class="filters" id="hm-modes">${modes.map((m, i) => `<button data-hm="${m}"${i === 0 ? ' class="on"' : ''}>${{ chapter: '화별', entity: '엔티티별', doc: '문서별' }[m]}</button>`).join('')}</div>
<div class="card scroll">${modes.map((m, i) => heatTable(vm, heatmap(vm, m), i !== 0)).join('')}</div>
<div class="legend"><span><i class="hc h-pass">✓</i>통과</span><span><i class="hc h-err">!</i>오류</span><span><i class="hc h-suspect">?!</i>의심(미확정 사실에 기대는 지적)</span><span><i class="hc h-warn">!</i>주의</span><span><i class="hc h-info">!</i>참고</span><span><i class="hc h-question">?</i>질문</span><span><i class="hc h-skipped">/</i>검사하지 않음</span><span><i class="hc h-na"></i>해당 없음</span></div>
<div id="hm-detail" class="card" aria-live="polite"><p class="hint">칸을 누르면 단위·검사·상태·사유가 나와요.</p></div>`
    : '<p class="hint">검사 범위 기록이 아직 없어요.</p>';
  return `${head}
${filters}<div id="report">${issueCards || (s.stale ? '<p class="hint">검수 결과가 오래돼 보여 주지 않아요.</p>' : s.reviewed ? '<p class="hint">지적이 없어요.</p>' : '')}</div>
<h2 class="sec-title" id="questions-h">질문함 <span class="hint">답하지 않아도 돼요. 답하면 설정집·줄거리 문서에 적어 두고, 원고는 고치지 않아요.</span></h2>
<div id="questions">${qCards || '<p class="hint">남은 질문이 없어요.</p>'}</div>
<h2 class="sec-title">검사하지 않음 <span class="hint">사유별로 묶었어요. 통과로 세지 않아요.</span></h2>
<div class="card">${skipped ? `<ul class="list skipped">${skipped}</ul>` : `<p class="hint">${s.stale ? '검수 결과가 오래돼 보여 주지 않아요.' : s.reviewed ? '검사하지 않은 칸이 없어요.' : '검수 전이에요.'}</p>`}${s.notApplicable ? `<p class="hint">해당 없음 ${s.notApplicable}칸은 숨겼어요.</p>` : ''}</div>
<h2 class="sec-title">검사 범위 지도 <span class="hint">행은 검사, 열은 화·엔티티·문서예요. 한 칸에 여러 단위가 모이면 가장 나쁜 상태로 칠해요.</span></h2>
${heat}`;
}

/** 대시보드에 내장할 JSON(상호작용용). 뷰 모델 그대로. */
export function dashboardData(vm: ViewModel): unknown {
  return { vm, labels: { status: STATUS_LABEL, type: ENTITY_TYPE_LABEL, edge: EDGE_KIND_LABEL } };
}

export function renderDashboard(vm: ViewModel): string {
  const reader = vm.project.revealedThrough !== undefined;
  const tabs = DASHBOARD_TABS.filter((t) => !(reader && t.id === 'report'));
  const nav = tabs.map((t, i) => `<button role="tab" id="tabbtn-${t.id}" data-tab="${t.id}" aria-controls="tab-${t.id}" aria-selected="${i === 0}"${i === 0 ? ' class="on"' : ''}>${esc(t.label)}</button>`).join('');
  const body: Record<DashboardTab, () => string> = {
    overview: () => overview(vm),
    graph: () => graphTab(vm),
    timeline: () => timelineTab(vm),
    flow: () => flowTab(vm),
    promises: () => promisesTab(vm),
    world: () => worldTab(vm),
    report: () => reportTab(vm),
  };
  const sections = tabs.map((t, i) => `<section id="tab-${t.id}" class="tab${i === 0 ? ' on' : ''}" role="tabpanel" aria-labelledby="tabbtn-${t.id}">\n${body[t.id]()}\n</section>`).join('\n');
  const updated = new Date(vm.project.updatedAt);
  const updatedText = Number.isNaN(updated.getTime()) ? vm.project.updatedAt : updated.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  const s = reviewSummary(vm);
  const badges = reader
    ? `<span class="badge reader">${esc(`${vm.project.revealedThrough}화까지 · 독자용`)}</span>`
    : !s.reviewed
      ? '<span class="badge pending">검수 전</span>'
      : s.stale
        ? '<a class="badge pending" href="#report">검수 다시 필요</a>'
        : summaryCounts(s).map(([k, n]) => `<a class="badge ${k === '질문' ? 'q' : SEV_CLASS[k]}" href="#report">${k}<b>${n}</b></a>`).join('');
  const fill: Record<string, string> = {
    TITLE: esc(reader ? `${vm.project.title} · ${vm.project.revealedThrough}화까지` : `${vm.project.title} · 한눈에`),
    HEADING: esc(vm.project.title),
    EYEBROW: esc(reader ? 'novel-harness 독자용 보기' : 'novel-harness 검수판'),
    UPDATED: esc(`${updatedText} 기준`),
    BADGES: badges,
    TABS: nav,
    SECTIONS: sections,
    DATA: jsonForScript(dashboardData(vm)),
  };
  return template.replace(/\{\{NH:([A-Z]+)\}\}/g, (m, key: string) => fill[key] ?? m);
}
