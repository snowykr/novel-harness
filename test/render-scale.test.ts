import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ViewModel } from '../src/core/types.js';
import {
  buildViewModel,
  relativeTimeline,
  renderDashboard,
  renderReport,
  renderVisualizeFragment,
  timelineMermaid,
} from '../src/render/index.js';
import { TIMELINE_MIN_COL_W, timelinePages } from '../src/render/svg.js';
import { rmTmp } from './helpers.js';
import { seedWorkspace, type Seeded } from './render-seed.js';

let seeded: Seeded;
let vm: ViewModel;

/** 사건 n개를 한 줄 순서로 이어 n단계 타임라인을 만든다(실제 앱 테스트: 19단계). */
function chainVm(base: ViewModel, n: number): ViewModel {
  const v: ViewModel = JSON.parse(JSON.stringify(base));
  const who = v.entities.find((e) => e.type === 'character')!.id;
  const source = v.order[0]!.source;
  v.events = Array.from({ length: n }, (_, i) => ({ id: `EV-${i}`, title: `사건 ${i + 1}번째 장면`, chapter: 1 + (i % 5), participants: [who], causes: [], evidence: [], status: 'candidate' as const }));
  v.order = Array.from({ length: n - 1 }, (_, i) => ({ id: `O-${i}`, a: `EV-${i}`, b: `EV-${i + 1}`, relation: 'before' as const, source, status: 'candidate' as const }));
  return v;
}

beforeAll(async () => {
  seeded = await seedWorkspace({ review: true, confirm: true });
  vm = (await buildViewModel(seeded.ws)).vm;
});
afterAll(async () => {
  await rmTmp(seeded.dir);
});

describe('단계가 많은 작중 상대 순서', () => {
  it('대시보드는 줄이지 않고 실제 크기로 그려 가로 스크롤 상자에 넣고, 인물 이름 칸을 붙여 둔다', () => {
    const v = chainVm(vm, 19);
    expect(relativeTimeline(v).layers).toBe(19);
    const html = renderDashboard(v);
    const tab = html.slice(html.indexOf('id="tab-timeline"'), html.indexOf('id="tab-flow"'));
    expect(tab).toContain('class="nh-tl-scroll"');
    expect(tab).toContain('class="nh-tl-lanes"');
    const m = tab.match(/<svg class="nh-svg nh-timeline nh-fixed"[^>]* width="(\d+)" height="(\d+)"/);
    expect(m).not.toBeNull();
    // 칸마다 최소 너비 이상(축소 없음)
    expect(Number(m![1])).toBeGreaterThanOrEqual(19 * TIMELINE_MIN_COL_W);
    expect(tab).toContain('옆으로 넘기며');
  });

  it('visualize 736/1024는 읽을 수 있는 칸 수씩 쪽을 나눠 쌓는다', () => {
    const v = chainVm(vm, 19);
    const tl = relativeTimeline(v);
    for (const width of [736, 1024]) {
      const pages = timelinePages(tl, width);
      expect(pages.length).toBeGreaterThan(1);
      // 한 쪽의 칸은 모두 최소 너비 이상
      for (const [a, b] of pages) expect(74 + (b - a) * TIMELINE_MIN_COL_W + 20).toBeLessThanOrEqual(width);
      // 모든 단계가 빠짐없이 한 번씩
      expect(pages.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i))).toEqual(Array.from({ length: 19 }, (_, i) => i));
      const frag = renderVisualizeFragment(v, 'timeline', { wide: width === 1024 });
      expect(frag.match(/<svg /g)!.length).toBe(pages.length);
      expect(frag).toContain('19단계');
      expect(frag).toContain(`${pages.length}줄로 나눴어요`);
    }
  });

  it('단계가 적으면 visualize는 그림 하나로 그린다', () => {
    const frag = renderVisualizeFragment(chainVm(vm, 3), 'timeline');
    expect(frag.match(/<svg /g)!.length).toBe(1);
    expect(frag).not.toContain('줄로 나눴어요');
  });

  it('채팅용 Mermaid는 노드 ≤12·간선 ≤15로 단계를 묶어 요약한다', () => {
    const v = chainVm(vm, 19);
    const r = timelineMermaid(v, { maxNodes: 12 });
    const nodes = r.code.split('\n').filter((l) => /^\s+S\w*\[/.test(l));
    const edges = r.code.split('\n').filter((l) => /-->|-\.->|===|-\.-/.test(l));
    expect(nodes.length).toBeGreaterThan(1);
    expect(nodes.length).toBeLessThanOrEqual(12);
    expect(edges.length).toBeLessThanOrEqual(15);
    expect(r.code).toContain('1~2단계');
    expect(r.caption).toContain('사건 19개');
    // 요약해도 모든 사건 순서는 표에 남는다
    expect(r.table.split('\n').length).toBe(2 + 18);
  });

  it('사건은 한도 안이어도 간선이 15개를 넘으면 충돌 간선을 먼저 남기고 생략 수를 알린다', () => {
    const v = chainVm(vm, 10);
    const source = v.order[0]!.source;
    for (let i = 0; i < 8; i++) v.order.push({ id: `X-${i}`, a: `EV-${i}`, b: `EV-${i + 2}`, relation: 'before', source, status: 'candidate' });
    const r = timelineMermaid(v, { maxNodes: 12 });
    const edges = r.code.split('\n').filter((l) => /^\s+E\w+ (-->|-\.->|===|-\.-)/.test(l));
    expect(edges.length).toBe(15);
    expect(r.omitted).toEqual({ nodes: 0, edges: 2 });
    expect(r.caption).toContain('순서 연결 2개는 생략했어요');
  });
});

describe('등급 칩', () => {
  it('의심이 있으면 머리 칩·리포트 머리줄 모두 의심 개수를 같은 순서로 보인다', () => {
    const v: ViewModel = JSON.parse(JSON.stringify(vm));
    const html = renderDashboard(v);
    const md = renderReport(v);
    const sus = v.issues.filter((i) => i.severity === '의심').length;
    expect(sus).toBeGreaterThan(0);
    expect(html).toContain(`<a class="badge sus" href="#report">의심<b>${sus}</b></a>`);
    const chips = [...html.matchAll(/<a class="badge \w+" href="#report">([^<]+)<b>(\d+)<\/b><\/a>/g)].map((m) => `${m[1]} ${m[2]}`).join(' · ');
    expect(md.split('\n')[0]).toContain(chips);
  });

  it('의심이 없으면 의심 칩을 숨긴다', () => {
    const v: ViewModel = JSON.parse(JSON.stringify(vm));
    v.issues = v.issues.filter((i) => i.severity !== '의심');
    expect(renderDashboard(v)).not.toContain('badge sus');
  });
});
