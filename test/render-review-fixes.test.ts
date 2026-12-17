/**
 * 출시 전 검토 지적(렌더 레인) 회귀 테스트: 공개 투영(독자용·n화 시점), 검수 결과 짝 맞추기·범위·전부 통과,
 * 의심 칸, 남은 질문 기준, 화 매핑, 원고 진행, 순환 판정, 링크·Markdown 이스케이프, 빈 그림.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createToolContext } from '../src/mcp/context.js';
import { register as registerRender } from '../src/mcp/tools/render.js';
import { ingestObservations } from '../src/core/observe.js';
import { computeIndex } from '../src/core/index-build.js';
import type { CoverageCell, Finding, Question, ViewModel } from '../src/core/types.js';
import {
  STALE_REVIEW_TEXT,
  buildViewModel,
  exportReader,
  fileLink,
  ganttText,
  heatmap,
  pairReviewFiles,
  promiseGanttMermaid,
  promiseRows,
  relativeTimeline,
  renderDashboard,
  renderReport,
  reviewSummary,
  tensionMermaid,
  timelineMermaid,
  viewModelAt,
  writeVisualize,
} from '../src/render/index.js';
import { rmTmp } from './helpers.js';
import { seedWorkspace, type Seeded } from './render-seed.js';

const M1 = '원고/1화.md';
const M2 = '원고/2화.md';

function embedded(html: string): { vm: ViewModel } {
  const m = html.match(/<script type="application\/json" id="nh-data">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('nh-data 없음');
  return JSON.parse(m[1]!) as { vm: ViewModel };
}

type Handler = (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
function tools(): Record<string, Handler> {
  const out: Record<string, Handler> = {};
  const fake = { registerTool: (name: string, _def: never, handler: Handler) => { out[name] = handler; } } as unknown as McpServer;
  registerRender(fake, createToolContext('test'));
  return out;
}

let seeded: Seeded;
let vm: ViewModel;

beforeAll(async () => {
  seeded = await seedWorkspace({ review: true, confirm: true });
  const res = await ingestObservations(seeded.ws, [
    // 원고가 없는 9화의 계획 카드(결말 제목)
    { id: 'CARD-9', axis: 'chapterCard', chapterNo: 9, title: '왕의 최후', source: 'plan', evidence: [{ doc: '줄거리/화 카드/5화.md', quote: '- 훅: 철문 너머의 숨소리.' }] },
    // 원고에서 관찰한 2화 카드
    { id: 'CARD-2o', axis: 'chapterCard', chapterNo: 2, title: '뒷계단', source: 'observed', evidence: [{ doc: M2, quote: '리안은 횃불도 없이 기사단 숙소의 뒷계단을 내려갔다.' }] },
    // 원고에 한 번도 나오지 않는 본명('이세아')을 담은 관계 이름
    { id: 'REL-named', axis: 'relation', a: '강도윤', b: '이세아', type: '이세아의 그림자', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M1, quote: '"물러나십시오, 아가씨."' }] },
  ], 'test');
  if (res.rejected.length) throw new Error(JSON.stringify(res.rejected));
  vm = (await buildViewModel(seeded.ws)).vm;
});
afterAll(async () => {
  await rmTmp(seeded.dir);
});

describe('공개 투영(독자용 내보내기·n화 시점)', () => {
  it('계획 화 카드·계획 아크는 빼고 원고 화와 관찰 카드만 남긴다', async () => {
    expect(vm.chapters.map((c) => c.no)).toContain(9); // 작가용에는 있다
    const r = await exportReader(seeded.ws, 3);
    const text = await fs.readFile(r.file, 'utf8');
    const data = embedded(text).vm;
    expect(data.chapters.map((c) => c.no)).toEqual([1, 2, 3]);
    expect(text).not.toContain('왕의 최후');
    expect(text).not.toContain('1부 각성'); // 줄거리에만 근거가 있는 아크
    expect(data.arcs).toEqual([]);
    expect(text).not.toContain('어머니의 유품을 확인한다'); // 계획 카드의 목표
    expect(data.chapters.find((c) => c.no === 2)?.title).toBe('뒷계단');
    expect(data.chapters.every((c) => c.docs === undefined)).toBe(true);
  });

  it('드러나지 않은 본명은 드러난 이름으로 바꾸고, 이름을 담은 id는 내보내지 않는다', async () => {
    const r = await exportReader(seeded.ws, 3);
    const text = await fs.readFile(r.file, 'utf8');
    const data = embedded(text).vm;
    expect(text).not.toContain('이세아');
    expect(data.entities.find((e) => e.aliases.includes('아가씨') || e.name === '세아')?.name).toBe('세아');
    expect(data.relations.map((x) => x.label)).toContain('세아의 그림자');
    expect(JSON.stringify(data)).not.toMatch(/CHAR-|REL-|EV-|PRM-|ARC-|CARD-/);
    expect(data.entities.every((e) => /^e\d+$/.test(e.id))).toBe(true);
  });

  it('지운 원고·바뀐 판본의 근거는 내보내지 않는다', async () => {
    const s = await seedWorkspace({ confirm: true });
    try {
      await fs.rm(path.join(s.dir, '원고', '3화.md'));
      const p2 = path.join(s.dir, '원고', '2화.md');
      await fs.writeFile(p2, `${await fs.readFile(p2, 'utf8')}\n덧붙인 문장.\n`);
      const r = await exportReader(s.ws, 5);
      const text = await fs.readFile(r.file, 'utf8');
      const data = embedded(text).vm;
      // 2화는 지금 원고가 있어 화로 남고(옛 판본 인용만 빠짐), 지운 3화는 빠진다
      expect(data.chapters.map((c) => c.no)).toEqual([1, 2, 4, 5]);
      expect(text).not.toContain('축제 사흘째 밤'); // 3화(지움) 인용
      expect(text).not.toContain('리안은 횃불도 없이'); // 2화 옛 판본 인용
      expect(data.events.map((e) => e.title)).not.toContain('비밀 서고 잠입');
    } finally {
      await rmTmp(s.dir);
    }
  });

  it('nh_view는 모든 kind에 upto를 적용하고 timeline·flow에도 focus를 쓴다', async () => {
    const t = tools();
    const graph = (await t.nh_view!({ workspace: seeded.dir, kind: 'graph', focus: '하준', upto: 2 })).content[0]!.text;
    expect(graph).not.toContain('카엘');
    expect(graph).not.toContain('마르텐');
    expect(graph).toContain('2화까지');
    expect(graph).not.toContain('[전체판]');
    const tl = (await t.nh_view!({ workspace: seeded.dir, kind: 'timeline', upto: 2 })).content[0]!.text;
    expect(tl).not.toContain('하준의 죽음');
    expect(tl).not.toContain('축제 사흘째 밤');
    const flow = (await t.nh_view!({ workspace: seeded.dir, kind: 'flow', upto: 2 })).content[0]!.text;
    expect(flow).not.toContain('지하 서고로 내려간다');
    expect(flow).not.toContain('3화');
    const focused = (await t.nh_view!({ workspace: seeded.dir, kind: 'timeline', focus: '리안' })).content[0]!.text;
    expect(focused).toContain('비밀 서고 잠입');
    expect(focused).not.toContain('북쪽 탑 습격');
    const promises = (await t.nh_view!({ workspace: seeded.dir, kind: 'promises', upto: 2 })).content[0]!.text;
    expect(promises).not.toContain('하준의 마지막 말'); // 3화에 심음
    expect(promises).not.toContain('2부 끝에서');
  });

  it('nh_visualize upto: 뒤에 나오는 인물·끝나는 관계가 조각에 없다', async () => {
    const r = await writeVisualize(seeded.ws, 'graph', { upto: 2 });
    const html = await fs.readFile(r.path, 'utf8');
    expect(html).not.toContain('카엘');
    expect(html).not.toContain('흑랑 용병단');
    expect(html).not.toContain('이세아');
    const at2 = await viewModelAt(seeded.ws, 2);
    expect(at2.entities.every((e) => (e.firstChapter ?? 99) <= 2)).toBe(true);
  });
});

describe('검수 결과 짝 맞추기', () => {
  const finding: Finding = {
    id: 'F1', checkId: 'timeline.travel-time', severity: '주의', title: 't', why: 'w', evidence: [], refs: [], fixOptions: [], unit: { type: 'chapter', id: '1' },
  };
  const cell: CoverageCell = { checkId: 'timeline.travel-time', checkVersion: '1', unit: { type: 'chapter', id: '1' }, status: 'checked', result: '통과', inputHash: 'h' };
  const meta = { version: 1, runId: 'R1', ts: 't', indexHash: 'H', scope: { mode: 'chapter', target: '5' }, state: '완전' };

  it('짝이 맞으면 결과와 범위를 싣는다', () => {
    const r = pairReviewFiles({ ...meta, findings: [finding] }, { ...meta, cells: [cell] }, 'H');
    expect(r.review).toMatchObject({ state: '완전', runId: 'R1', indexHash: 'H', scope: { mode: 'chapter', target: '5', label: '5화' } });
    expect(r.findings).toHaveLength(1);
    expect(r.coverage).toHaveLength(1);
  });

  it('runId·indexHash가 서로 또는 지금 색인과 다르거나 파일이 깨지면 오래됨이고 결과를 싣지 않는다', () => {
    const cases: [unknown, unknown, string][] = [
      [{ ...meta, runId: 'R0', findings: [] }, { ...meta, cells: [cell] }, 'H'],
      [{ ...meta, indexHash: 'X', findings: [] }, { ...meta, cells: [cell] }, 'H'],
      [{ ...meta, findings: [] }, { ...meta, cells: [cell] }, 'NOW'],
      [{ ...meta, findings: [{ id: 'broken' }] }, { ...meta, cells: [cell] }, 'H'],
      [null, { ...meta, cells: [cell] }, 'H'],
      [[finding], [cell], 'H'],
    ];
    for (const [f, c, h] of cases) {
      const r = pairReviewFiles(f, c, h);
      expect(r.review?.state).toBe('오래됨');
      expect(r.findings).toEqual([]);
      expect(r.coverage).toEqual([]);
    }
    expect(pairReviewFiles(null, null, 'H').review).toBeUndefined();
  });

  it('지금 색인과 맞지 않는 결과는 작업 폴더에서도 오래됨으로 보인다', async () => {
    const s = await seedWorkspace({ review: true });
    try {
      const p = path.join(s.dir, '원고', '1화.md');
      await fs.writeFile(p, `${await fs.readFile(p, 'utf8')}\n덧붙임.\n`);
      const v = (await buildViewModel(s.ws)).vm;
      expect(v.project.review?.state).toBe('오래됨');
      expect(v.issues).toEqual([]);
      const md = renderReport(v);
      expect(md).toContain(STALE_REVIEW_TEXT);
      expect(md).not.toContain('지적이 없어요');
      expect(md).not.toMatch(/R-test|[0-9a-f]{16}/);
      expect(renderDashboard(v)).toContain('검수 다시 필요');
    } finally {
      await rmTmp(s.dir);
    }
  });
});

describe('검수 범위와 전부 통과', () => {
  const base = (over: Partial<ViewModel>): ViewModel => ({ ...vm, issues: [], questions: [], coverage: [], ...over });
  const cell = (status: CoverageCell['status']): CoverageCell => ({ checkId: 'timeline.travel-time', checkVersion: '1', unit: { type: 'chapter', id: '1' }, status, inputHash: 'h', ...(status === 'skipped' ? { reason: 'budget' } : {}) });
  const review = (mode: string, target?: string) => ({ state: '완전' as const, scope: { mode, ...(target ? { target } : {}), label: mode === 'whole' ? '작품 전체' : `${target}화` } });
  const q: Question = { id: 'Q1', kind: 'intent', target: { entity: 'CHAR-sea' }, question: '미룬 질문', options: [], reason: 'r', raisedBy: 'entity.alias-collision', status: 'deferred', reflectedTo: [], evidence: [] };

  it('좁은 범위·빈 커버리지·미룬 질문이 있으면 전부 통과가 아니다', () => {
    const narrow = base({ project: { ...vm.project, review: review('chapter', '5') }, coverage: [cell('checked')] });
    expect(reviewSummary(narrow).allPass).toBe(false);
    expect(renderReport(narrow).split('\n')[0]).toContain('5화 검수');
    expect(renderReport(narrow).split('\n')[0]).not.toContain('전체 검수');
    expect(reviewSummary(base({ project: { ...vm.project, review: review('whole') } })).allPass).toBe(false);
    const deferred = base({ project: { ...vm.project, review: review('whole') }, coverage: [cell('checked')], questions: [q] });
    expect(reviewSummary(deferred).allPass).toBe(false);
    expect(reviewSummary(deferred).counts.질문).toBe(1);
    expect(renderReport(deferred)).toContain('질문 1');
  });

  it('작품 전체 + 모든 칸 검사함/해당 없음 + 지적·질문 0이면 전부 통과', () => {
    const ok = base({ project: { ...vm.project, review: review('whole') }, coverage: [cell('checked'), cell('not-applicable')] });
    expect(reviewSummary(ok).allPass).toBe(true);
    expect(renderReport(ok)).toContain('전부 통과했어요');
  });
});

describe('히트맵·화 매핑·원고 진행·순환', () => {
  it('미확정 사실에 기댄 의심은 오류가 아니라 의심 칸으로 칠하고 범례가 있다', () => {
    const v: ViewModel = {
      ...vm,
      issues: [{ id: 'S1', checkId: 'rule.condition-violation', severity: '의심', baseSeverity: '오류', title: 't', why: 'w', evidence: [], refs: [], fixOptions: [], unit: { type: 'chapter', id: '2' } }],
      coverage: [{ checkId: 'rule.condition-violation', checkVersion: '1', unit: { type: 'chapter', id: '2' }, status: 'checked', inputHash: 'h' }],
    };
    expect(heatmap(v, 'chapter').rows[0]!.cells.c2!.state).toBe('suspect');
    const html = renderDashboard(v);
    expect(html).toContain('class="hc h-suspect"');
    expect(html).toContain('data-state="지적(의심)"');
  });

  it('문서 단위 칸은 등록된 원고로 화를 찾는다(11화가 1화로 가지 않음)', () => {
    const v: ViewModel = {
      ...vm,
      chapters: [{ no: 1, characters: [], reveals: [], docs: ['원고/1화.md'] }, { no: 11, characters: [], reveals: [], docs: ['원고/11화.md'] }],
      coverage: [{ checkId: 'style.metrics', checkVersion: '1', unit: { type: 'doc', id: '원고/11화.md' }, status: 'checked', inputHash: 'h' }],
      issues: [],
    };
    expect(heatmap(v, 'chapter').columns).toEqual([{ key: 'c11', label: '11화' }]);
  });

  it('복선 방치·목표 초과는 계획 화가 아니라 원고 진행으로 센다', () => {
    const chapters: ViewModel['chapters'] = Array.from({ length: 30 }, (_, i) => ({ no: i + 1, characters: [], reveals: [], ...(i < 5 ? { docs: [`원고/${i + 1}화.md`] } : {}) }));
    const v: ViewModel = {
      ...vm,
      chapters,
      promises: [{ id: 'P1', title: '약속', planted: 2, payoff: null, state: 'active', softTarget: { from: 8, to: 10, approx: false, source: 'author' } }],
      questions: [],
    };
    const p = promiseRows(v);
    expect(p.lastChapter).toBe(5);
    expect(p.rows[0]!.pastTarget).toBe(false);
    expect(p.rows[0]!.elapsed).toBe(3);
  });

  it('순환 뒤에 이어진 사건은 순환이 아니다(강결합 요소)', () => {
    const o = vm.order[0]!;
    const v: ViewModel = {
      ...vm,
      order: [
        { ...o, id: 'c1', a: 'EV-attack', b: 'EV-festival', relation: 'before' },
        { ...o, id: 'c2', a: 'EV-festival', b: 'EV-attack', relation: 'before' },
        { ...o, id: 'c3', a: 'EV-festival', b: 'EV-dawn', relation: 'before' },
      ],
    };
    const tl = relativeTimeline(v);
    const ev = (id: string) => tl.events.find((e) => e.id === id)!;
    expect(tl.hasCycle).toBe(true);
    expect(ev('EV-attack').cycle).toBe(true);
    expect(ev('EV-festival').cycle).toBe(true);
    expect(ev('EV-dawn').cycle).toBe(false);
    expect(ev('EV-dawn').layer).toBeGreaterThan(ev('EV-attack').layer);
  });
});

describe('링크·이스케이프·빈 그림', () => {
  it('파일 링크는 경로 조각을 퍼센트 인코딩하고 윈도우는 /C:/ 슬래시 모양 하나로', () => {
    expect(fileLink('/Users/a b/#1 (x)?%/검수/한눈에.html', 'graph', '/')).toBe('/Users/a%20b/%231%20%28x%29%3F%25/검수/한눈에.html#graph');
    expect(fileLink('C:\\Users\\a b\\검수\\한눈에.html', undefined, '\\')).toBe('/C:/Users/a%20b/검수/한눈에.html');
  });

  it('리포트와 표의 동적 글은 Markdown·HTML 기호를 막는다', () => {
    const v: ViewModel = {
      ...vm,
      issues: [{ id: 'X', checkId: 'timeline.travel-time', severity: '주의', title: '*굵게* [링크](x) <b>', why: 'a|b', evidence: [{ ...vm.entities[0]!.evidence[0]!, quote: '`코드` _밑줄_' }], refs: [], fixOptions: [], unit: { type: 'chapter', id: '1' } }],
    };
    const md = renderReport(v);
    expect(md).toContain('### [주의] \\*굵게\\* \\[링크\\](x) \\<b\\>');
    expect(md).toContain('“\\`코드\\` \\_밑줄\\_”');
    expect(md).toContain('왜 문제인가요: a\\|b');
    const odd: ViewModel = JSON.parse(JSON.stringify(vm));
    odd.events[0]!.title = '<img src=x> | *별*';
    expect(timelineMermaid(odd).table).toContain('\\<img src=x\\> \\| \\*별\\*');
  });

  it('화·복선이 없으면 지어낸 1화·0 점 없이 자료 없음 그림', () => {
    const empty: ViewModel = { ...vm, chapters: [], promises: [] };
    const t = tensionMermaid(empty);
    expect(t.code).not.toContain('1화');
    expect(t.code).toContain('아직 화 정보가 없어요');
    const g = promiseGanttMermaid(empty);
    expect(g.code).not.toContain('milestone');
    expect(g.code).toContain('아직 확인된 복선이 없어요');
    expect(ganttText('Section 2 비밀')).toBe('· Section 2 비밀');
    expect(ganttText('title')).toBe('· title');
    expect(ganttText('섹션')).toBe('섹션');
  });
});

describe('대시보드 시점 슬라이더', () => {
  it('점·선·상세를 같은 기준으로 거르는 코드가 들어 있다', () => {
    const html = renderDashboard(vm);
    expect(html).toContain("entityShown(g.getAttribute('data-from'), ch)");
    expect(html).toContain('relShown(r, ch)');
    expect(html).toContain('clearSide()');
  });
});

describe('색인과 같은 indexHash', () => {
  it('씨앗 검수 결과는 지금 색인과 짝이 맞는다', async () => {
    const idx = await computeIndex(seeded.ws);
    // 위에서 관찰을 더 넣어 색인이 바뀌었으므로 오래됨이어야 한다
    expect(vm.project.review?.state).toBe('오래됨');
    expect(vm.project.indexHash).toBe(idx.indexHash);
  });
});
