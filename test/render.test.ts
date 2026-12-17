import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createToolContext } from '../src/mcp/context.js';
import { register as registerRender } from '../src/mcp/tools/render.js';
import { ViewModelSchema, type ViewModel } from '../src/core/types.js';
import {
  DASHBOARD_TABS,
  allFigures,
  buildViewModel,
  exportReader,
  graphMermaid,
  promiseGanttMermaid,
  relativeTimeline,
  renderAll,
  renderDashboard,
  renderReport,
  renderVisualizeFragment,
  skippedGroups,
  timelineMermaid,
  viewModelAt,
  writeVisualize,
  VISUALIZE_MAX_BYTES,
} from '../src/render/index.js';
import { mermaidText } from '../src/render/util.js';
import { settingCountsLine, workspaceStatus } from '../src/core/status.js';
import { computeIndex } from '../src/core/index-build.js';
import { rmTmp } from './helpers.js';
import { LATER_SECRETS, seedWorkspace, type Seeded } from './render-seed.js';

/** HTML 안 nh-data JSON을 꺼낸다. */
function embedded(html: string): unknown {
  const m = html.match(/<script type="application\/json" id="nh-data">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('nh-data 없음');
  return JSON.parse(m[1]!);
}

/** 이 OS에서 fileLink가 만들 링크(맥: 절대경로, 윈도우: '/C:/…' 슬래시 모양). 공백만 있는 임시 경로 기준. */
function expectedLink(abs: string): string {
  const p = abs.split(path.sep).join('/');
  return (/^[A-Za-z]:\//.test(p) ? `/${p}` : p).replace(/ /g, '%20');
}

/** 바깥 URL(xmlns 제외). */
function externalUrls(html: string): string[] {
  return [...html.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'<>)]*/gi)].map((m) => m[0]).filter((u) => !u.startsWith('http://www.w3.org/'));
}

/**
 * 가벼운 Mermaid 문법 점검: 머리줄, ASCII 노드 id, 따옴표 짝, 따옴표 라벨 안의 금지 문자.
 * 실제 렌더 확인은 mermaid-cli 시각 QA에서 한다.
 */
function lintMermaid(code: string): string[] {
  const errs: string[] = [];
  const lines = code.split('\n');
  const head = lines[0]!.trim();
  if (!/^(flowchart (LR|TB|TD)|gantt|mindmap|xychart-beta)$/.test(head)) errs.push(`머리줄: ${head}`);
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    if ((line.match(/"/g) ?? []).length % 2) errs.push(`${i + 1}: 따옴표 짝 ${line}`);
    for (const m of line.matchAll(/"([^"]*)"/g)) {
      if (/[<>]/.test(m[1]!.replace(/<br\/>/g, ''))) errs.push(`${i + 1}: 라벨 안 꺾쇠 ${m[1]}`);
    }
    if (head.startsWith('flowchart')) {
      // 노드 정의·간선의 id는 ASCII
      const ids = [...line.matchAll(/(?:^|\s)([^\s"[\]|(){}-]+)(?=\[|\s*(?:-->|-\.->|---|-\.-|===))/g)].map((m) => m[1]!);
      for (const id of ids) if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) errs.push(`${i + 1}: id ${id}`);
    }
  }
  return errs;
}

let seeded: Seeded;
let bare: Seeded;
let vm: ViewModel;

beforeAll(async () => {
  seeded = await seedWorkspace({ review: true, confirm: true });
  bare = await seedWorkspace();
  vm = (await buildViewModel(seeded.ws)).vm;
});
afterAll(async () => {
  await rmTmp(seeded.dir);
  await rmTmp(bare.dir);
});

describe('뷰 모델', () => {
  it('설정 연결 간선 종류(소속·위치·소유·규칙 적용)와 미확정/확정 상태를 만든다', () => {
    expect(ViewModelSchema.safeParse(vm).success).toBe(true);
    const kind = (id: string) => vm.relations.find((r) => r.id === id)?.kind;
    expect(kind('REL-doyun-silver')).toBe('membership');
    expect(kind('REL-kael-wolf')).toBe('membership');
    expect(kind('REL-key-owner')).toBe('ownership');
    expect(kind('REL-rule-sea')).toBe('rule-applies-to');
    expect(kind('REL-fort-silver')).toBe('location');
    expect(kind('REL-guard')).toBe('relation');
    // 이름 참조가 엔티티 id로 바뀐다
    const guard = vm.relations.find((r) => r.id === 'REL-guard')!;
    expect([guard.from, guard.to]).toEqual(['CHAR-doyun', 'CHAR-sea']);
    expect(guard.status).toBe('confirmed');
    expect(vm.relations.find((r) => r.id === 'REL-kael-wolf')!.status).toBe('candidate');
    // 유효구간: 사건 → 화
    expect(vm.relations.find((r) => r.id === 'REL-master')!.validTo).toBe(3);
    expect(vm.relations.find((r) => r.id === 'REL-contract')!.validFrom).toBe(3);
    expect(vm.entities.find((e) => e.id === 'CHAR-doyun')!.faction).toBe('FAC-silver');
    expect(vm.entities.find((e) => e.id === 'CHAR-marten')!.firstChapter).toBe(4);
  });

  it('화·아크·복선·검수 결과·질문을 모은다', () => {
    expect(vm.chapters.map((c) => c.no)).toEqual([1, 2, 3, 4, 5]);
    expect(vm.chapters.every((c) => (c.wordCount ?? 0) >= 1200)).toBe(true);
    expect(vm.chapters.find((c) => c.no === 1)!.hook).toBe('탑 아래에서 누군가 길을 막고 있다.');
    expect(vm.arcs[0]!.chapters).toEqual([1, 2, 3, 4, 5]);
    expect(vm.chapters.every((c) => c.arc === 'ARC-1')).toBe(true);
    const words = vm.promises.find((p) => p.id === 'PRM-words')!;
    expect(words.planted).toBe(3);
    expect(words.softTarget).toMatchObject({ from: 8, to: 12 });
    expect(vm.issues.map((i) => i.id).sort()).toEqual(['F-rule', 'F-travel']);
    expect(vm.coverage).toHaveLength(8);
    expect(vm.project.review?.state).toBe('완료(누락 있음)');
    expect(vm.questions.map((q) => q.id)).toEqual(['Q-key', 'Q-who']);
  });

  it('설정 항목 확정/미확정 수는 상태 화면·리포트·검수판이 같은 관찰 기준', async () => {
    const st = await workspaceStatus(seeded.ws);
    expect(vm.project.counts).toEqual(st.settingCounts);
    const { counts } = await computeIndex(seeded.ws);
    expect(st.settingCounts).toMatchObject({ confirmed: counts.confirmed, candidate: counts.candidate });
    // 엔티티 수는 따로, 관찰 수와 다르다
    expect(st.settingCounts.entities).toBe(vm.entities.length);
    expect(st.settingCounts.entities).not.toBe(counts.confirmed + counts.candidate);
    const line = settingCountsLine(st.settingCounts);
    expect(st.summary).toContain(line);
    expect(renderReport(vm)).toContain(line);
    const html = renderDashboard(vm);
    expect(html).toContain('설정 항목 확정 / 미확정');
    expect(html).toContain(`${counts.confirmed} / ${counts.candidate}`);
    expect(html).not.toContain('>확정 / 미확정<');
  });

  it('검수 결과가 없으면 빈 목록과 검수 전', async () => {
    const b = (await buildViewModel(bare.ws)).vm;
    expect(b.issues).toEqual([]);
    expect(b.coverage).toEqual([]);
    expect(b.project.review).toBeUndefined();
    expect(renderReport(b)).toContain('상태: 검수 전');
    expect(renderDashboard(b)).toContain('아직 검수 전이에요');
  });

  it('상대 순서: Kahn 층, 같은 층 다른 묶음은 순서 미정, 제약 없는 사건은 따로', () => {
    const tl = relativeTimeline(vm);
    const ev = (id: string) => tl.events.find((e) => e.id === id)!;
    expect(ev('EV-attack').layer).toBe(0);
    expect(ev('EV-festival').layer).toBe(1);
    expect(ev('EV-death').layer).toBe(2);
    expect(ev('EV-dawn').layer).toBe(2);
    expect(ev('EV-death').unordered).toBe(true);
    expect(ev('EV-festival').unordered).toBe(false);
    expect(ev('EV-letter').isolated).toBe(true);
    expect(ev('EV-letter').unordered).toBe(true);
    expect(tl.hasCycle).toBe(false);
    expect(tl.lanes.map((l) => l.name)).toContain('이세아');
    // 지적의 refs에 든 제약은 충돌 간선
    expect(tl.edges.find((e) => e.id === 'ORD-3')!.conflict).toBe(true);
  });

  it('순서 순환은 cycle로 표시한다', () => {
    const cyc: ViewModel = {
      ...vm,
      order: [
        { ...vm.order[0]!, id: 'c1', a: 'EV-attack', b: 'EV-festival', relation: 'before' },
        { ...vm.order[0]!, id: 'c2', a: 'EV-festival', b: 'EV-dawn', relation: 'before' },
        { ...vm.order[0]!, id: 'c3', a: 'EV-dawn', b: 'EV-attack', relation: 'before' },
      ],
    };
    const tl = relativeTimeline(cyc);
    expect(tl.hasCycle).toBe(true);
    expect(tl.events.filter((e) => e.cycle).map((e) => e.id).sort()).toEqual(['EV-attack', 'EV-dawn', 'EV-festival']);
  });
});

describe('대시보드 HTML', () => {
  let html: string;
  beforeAll(() => {
    html = renderDashboard(vm);
  });

  it('7개 탭과 깊은 링크용 섹션 id', () => {
    expect(DASHBOARD_TABS).toHaveLength(7);
    for (const t of DASHBOARD_TABS) {
      expect(html).toContain(`data-tab="${t.id}"`);
      expect(html).toContain(`id="tab-${t.id}"`);
    }
    expect(html).toContain('질문함');
    expect(html).toContain('검사하지 않음');
    expect(html).toContain('data-hm-table="chapter"');
  });

  it('내장 JSON은 뷰 모델과 같고 `<`가 이스케이프돼 스크립트가 끊기지 않는다', () => {
    const data = embedded(html) as { vm: ViewModel };
    expect(data.vm).toEqual(JSON.parse(JSON.stringify(vm)));
    const m = html.match(/<script type="application\/json" id="nh-data">([\s\S]*?)<\/script>/)!;
    expect(m[1]).not.toContain('<');
    // 지적 제목의 <script>는 마크업으로 들어가지 않는다
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect((html.match(/<script\b/g) ?? []).length).toBe(2);
  });

  it('바깥 URL·innerHTML 없이 오프라인, 크기 한도 안', () => {
    expect(externalUrls(html)).toEqual([]);
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|fetch\(|XMLHttpRequest/);
    expect(html).toContain("default-src 'none'");
    expect(Buffer.byteLength(html)).toBeLessThan(2_000_000);
    expect(html).toContain('Apple SD Gothic Neo');
  });

  it('미확정은 점선(class s-candidate), 지적 노드는 빨간 테두리', () => {
    expect(html).toMatch(/class="nh-edge k-membership s-candidate"[^>]*data-edge="REL-kael-wolf"/);
    expect(html).toMatch(/class="nh-node t-character s-confirmed has-issue[^"]*" data-id="CHAR-sea"/);
    expect(html).toMatch(/data-edge="REL-master"[^>]*data-vt="3"/);
  });
});

describe('리포트 Markdown', () => {
  it('작가용 형식: 머리줄·위치·근거·왜·방법·검사하지 않음(사유별)·질문함', () => {
    const md = renderReport(vm);
    expect(md.split('\n')[0]).toBe('# 《달의 성》 전체 검수 — 오류 1 · 주의 0 · 참고 0 · 의심 1 · 질문 2');
    expect(md).toContain('상태: 완료(누락 있음)(검사하지 않은 칸 3개)');
    expect(md).toContain('### [오류] 하룻밤 사이에 닷새 길을 간 세아');
    expect(md).toContain('- 위치: 4화 2문단 “다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.”');
    expect(md).toContain('- 근거: 3화');
    expect(md).toContain('- 왜 문제인가요:');
    expect(md).toContain('- 고를 수 있는 방법: ① 두 장면 사이에 시간 경과를 넣기 ②');
    expect(md).toContain('[의심 · 확정되면 오류]');
    expect(md).toMatch(/- AI가 원문을 읽고 판단하기 전이에요\(2화, 3화\) — 2칸/);
    expect(md).toMatch(/- 문서를 열 수 없어요\(원고\/1화\) — 1칸/);
    expect(md).toContain('해당 없음 1칸은 숨겼어요.');
    expect(md).toContain('### 질문 1. 은빛 열쇠는 어떻게 풀 생각인가요?');
    expect(md).toContain('- 추천(6~9화):');
    expect(md).not.toMatch(/F-travel|Q-key|CHAR-/);
  });

  it('검사하지 않음 묶음은 칸 수 순서', () => {
    const g = skippedGroups(vm);
    expect(g.map((x) => [x.reason, x.count])).toEqual([['needs-model-judgment', 2], ['unreadable', 1]]);
  });
});

describe('Mermaid', () => {
  it('모든 그림이 가벼운 문법 점검을 통과한다', () => {
    const figs = allFigures(vm);
    for (const [k, f] of Object.entries(figs)) expect(lintMermaid(f.code), k).toEqual([]);
    expect(figs.promises.code).toContain('dateFormat x');
    expect(figs.promises.caption).toContain('화 번호');
    expect(figs.timeline.code.split('\n')[0]).toBe('flowchart LR');
    expect(figs.timeline.code).toMatch(/class [A-Za-z0-9_,]+ unknown/);
    expect(figs.world.code.split('\n')[0]).toBe('mindmap');
  });

  it('채팅용 관계도: 중심 1단계, 노드 ≤12·간선 ≤15, 넘으면 생략 수와 링크', () => {
    const big: ViewModel = JSON.parse(JSON.stringify(vm));
    for (let i = 0; i < 20; i++) {
      big.entities.push({ id: `X${i}`, type: 'character', name: `조연${i}`, aliases: [], status: 'candidate', evidence: [] });
      big.relations.push({ id: `XR${i}`, from: 'CHAR-sea', to: `X${i}`, label: '아는 사이', kind: 'relation', directed: false, status: 'candidate', evidence: [] });
    }
    const r = graphMermaid(big, { focus: '세아', dashboardLink: '[전체판](/x#graph)' });
    const nodeLines = r.code.split('\n').filter((l) => /^\s+[A-Za-z][A-Za-z0-9_]*\["/.test(l));
    const edgeLines = r.code.split('\n').filter((l) => /(-->|-\.->|---|-\.-)/.test(l));
    expect(nodeLines.length).toBeLessThanOrEqual(12);
    expect(edgeLines.length).toBeLessThanOrEqual(15);
    expect(r.omitted!.nodes).toBeGreaterThan(0);
    expect(r.caption).toContain('생략');
    expect(r.caption).toContain('/x#graph');
    expect(r.code).toContain('"이세아"');
    expect(lintMermaid(r.code)).toEqual([]);
  });

  it('원고 텍스트를 라벨 안에서 이스케이프한다', () => {
    const t = mermaidText('그가 "끝"이라 했다 <b>#1</b> {x} | `y`');
    expect(t).not.toMatch(/["<>{}|`]/);
    const odd: ViewModel = JSON.parse(JSON.stringify(vm));
    odd.events[0]!.title = '"문" <열림> #2';
    expect(lintMermaid(timelineMermaid(odd).code)).toEqual([]);
    const p: ViewModel = JSON.parse(JSON.stringify(vm));
    p.promises[0]!.title = '열쇠: 문; #비밀';
    expect(promiseGanttMermaid(p).code).toMatch(/ 열쇠 문 비밀 :/);
  });
});

describe('독자용 내보내기', () => {
  it('3화까지: 4~5화 비밀·인용·요약이 파일 바이트에 없다', async () => {
    const r = await exportReader(seeded.ws, 3);
    const bytes = await fs.readFile(r.file);
    const text = bytes.toString('utf8');
    for (const s of LATER_SECRETS.slice(0, 4)) expect(text.includes(s), s).toBe(false);
    // JSON 이스케이프로 숨는 경우도 막는다(\uXXXX로 바뀐 비밀)
    const data = embedded(text) as { vm: ViewModel };
    const json = JSON.stringify(data);
    for (const s of LATER_SECRETS.slice(0, 4)) expect(json.includes(s), s).toBe(false);
    expect(data.vm.project.revealedThrough).toBe(3);
    expect(data.vm.issues).toEqual([]);
    expect(data.vm.questions).toEqual([]);
    expect(data.vm.coverage).toEqual([]);
    expect(data.vm.chapters.map((c) => c.no)).toEqual([1, 2, 3]);
    expect(data.vm.promises.length).toBeGreaterThan(0);
    expect(data.vm.promises.every((p) => p.plan === undefined && p.softTarget === undefined)).toBe(true);
    // 이름을 담을 수 있는 원래 id는 내보내지 않는다
    expect(json).not.toMatch(/CHAR-|REL-|PRM-|EV-|ARC-|ITEM-|LOC-|FAC-/);
    expect(text).not.toContain('2부 끝에서');
    expect(text).not.toContain('설정집/');
    expect(text).not.toContain('id="tab-report"');
    expect(text).toContain('축제 사흘째 밤');
    expect(path.basename(r.file)).toBe('독자용-3화까지.html');
  });

  it('2화까지: 3화에 일어나는 죽음과 그 설정 요약이 없다', async () => {
    const r = await exportReader(seeded.ws, 2);
    const text = await fs.readFile(r.file, 'utf8');
    expect(text).not.toContain('세아를 지키다 죽는다');
    expect(text).not.toContain('하준의 죽음');
    expect(text).not.toContain('하준의 숨이 멎었다');
    expect(text).not.toContain('카엘');
    const data = embedded(text) as { vm: ViewModel };
    // 3화에 끝나는 관계는 끝을 드러내지 않는다
    const master = data.vm.relations.find((x) => x.label === '제자와 스승');
    expect(master).toBeDefined();
    expect(master!.validTo).toBeUndefined();
    // 공개 지식은 요약으로 남는다
    // 원고에 한 번도 나오지 않은 본명 '이세아'는 드러난 이름 '세아'로 바뀐다
    expect(data.vm.entities.find((e) => e.name === '은빛 열쇠')?.summary).toBe('세아는 어머니에게서 은빛 열쇠를 받았다');
    expect(text).not.toContain('이세아');
  });
});

describe('$visualize 조각', () => {
  it('조각 계약: html/head/body 없음, 외부 요청 없음, 1MB 미만, 루트 id, 정확한 visualize 줄', async () => {
    for (const view of ['graph', 'timeline', 'flow', 'promises', 'world'] as const) {
      const r = await writeVisualize(seeded.ws, view);
      expect(path.isAbsolute(r.path)).toBe(true);
      expect(r.path.startsWith(seeded.ws.abs('검수/visualize/'))).toBe(true);
      expect(path.basename(r.path)).toMatch(/^[a-z0-9-]+\.html$/);
      expect(r.line).toBe(`visualize{"path":${JSON.stringify(r.path)}}`);
      const html = await fs.readFile(r.path, 'utf8');
      expect(html).not.toMatch(/<!doctype|<html|<head|<body/i);
      expect(html).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|<script|tabindex/);
      expect(externalUrls(html)).toEqual([]);
      expect(Buffer.byteLength(html)).toBeLessThan(VISUALIZE_MAX_BYTES);
      expect(html).toMatch(new RegExp(`<div id="nh-viz-${view}-[a-z0-9]+"`));
      expect(html).toContain('<svg');
      expect(html).not.toMatch(/#[0-9a-f]{6}/i);
    }
  });

  it('wide 모드는 1024 폭과 mode:wide 줄', async () => {
    const r = await writeVisualize(seeded.ws, 'timeline', { wide: true });
    expect(r.line).toBe(`visualize{"path":${JSON.stringify(r.path)},"mode":"wide"}`);
    expect(renderVisualizeFragment(vm, 'flow', { wide: true })).toContain('viewBox="0 0 1024 ');
    expect(renderVisualizeFragment(vm, 'flow')).toContain('viewBox="0 0 736 ');
  });

  it('graph focus·upto: 중심 이웃만, n화 시점 이후 등장 인물은 뺀다', async () => {
    const at2 = await viewModelAt(seeded.ws, 2);
    const html = renderVisualizeFragment(at2, 'graph', { focus: '하준' });
    expect(html).toContain('하준 중심 연결');
    expect(html).toContain('2화까지');
    expect(html).not.toContain('마르텐');
    expect(html).toContain('리안');
  });
});

describe('파일 쓰기와 MCP 도구', () => {
  it('renderAll: 검수/한눈에.html·리포트.md·그림/*.mmd, 원고는 그대로', async () => {
    const before = await fs.readFile(path.join(seeded.dir, '원고', '4화.md'));
    const r = await renderAll(seeded.ws);
    expect(r.dashboard).toBe(seeded.ws.abs('검수/한눈에.html'));
    expect(r.link).toBe(`[검수판 보기](${expectedLink(r.dashboard)})`);
    // 리포트는 같은 폴더의 검수판을 상대 링크로 가리킨다
    expect(await fs.readFile(r.report, 'utf8')).toContain('한눈에 보기: [검수판 보기](한눈에.html)');
    expect(r.figures).toHaveLength(6);
    for (const f of [r.dashboard, r.report, ...r.figures]) expect((await fs.stat(f)).size).toBeGreaterThan(0);
    expect(r.summary).toContain('검수 범위 작품 전체, 상태 완료(누락 있음)');
    expect(await fs.readFile(path.join(seeded.dir, '원고', '4화.md'))).toEqual(before);
  });

  it('도구 4개가 등록되고 결과를 돌려준다', async () => {
    const tools: Record<string, { def: { annotations?: { readOnlyHint?: boolean } }; handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }> = {};
    const fake = { registerTool: (name: string, def: never, handler: never) => { tools[name] = { def, handler }; } } as unknown as McpServer;
    registerRender(fake, createToolContext('test'));
    expect(Object.keys(tools).sort()).toEqual(['nh_export_reader', 'nh_render', 'nh_view', 'nh_visualize']);
    expect(tools.nh_view!.def.annotations?.readOnlyHint).toBe(true);
    const view = await tools.nh_view!.handler({ workspace: seeded.dir, kind: 'graph', focus: '세아' });
    expect(view.isError).toBeFalsy();
    expect(view.content[0]!.text).toContain('```mermaid\nflowchart LR');
    expect(view.content[0]!.text).toContain('| A | 연결 | B |');
    const flow = await tools.nh_view!.handler({ workspace: seeded.dir, kind: 'flow' });
    expect(flow.content[0]!.text).toContain('xychart-beta');
    const rend = await tools.nh_render!.handler({ workspace: seeded.dir });
    expect(rend.content[0]!.text).toMatch(/\[검수판 보기\]\(\/.*\/검수\/한눈에\.html\)/);
    const vis = await tools.nh_visualize!.handler({ workspace: seeded.dir, view: 'promises' });
    expect(vis.content[0]!.text).toMatch(/\nvisualize\{"path":"[^"]+visualize(?:\/|\\\\)promises\.html"\}\n/);
    const bad = await tools.nh_export_reader!.handler({ workspace: seeded.dir, uptoChapter: 0 });
    expect(bad.isError).toBe(true);
  });
});
