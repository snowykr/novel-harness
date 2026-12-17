import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { splitParagraphs } from '../src/core/locator.js';
import { ingestObservations, loadObservations, loadRoster } from '../src/core/observe.js';
import { MIN_UNIT_CHARS, buildExtractPlan, planExtraction, type ExtractPlan, type ExtractUnit, type PlanDoc } from '../src/core/extract-plan.js';
import { FIXTURE, copyFixture, makeTmp, rmTmp } from './helpers.js';

const units = (p: Pick<ExtractPlan, 'waves'>) => p.waves.flat();
const ofKind = (p: Pick<ExtractPlan, 'waves'>, kind: ExtractUnit['kind']) => units(p).filter((u) => u.kind === kind);
const flows = (p: Pick<ExtractPlan, 'waves'>) => units(p).filter((u) => u.family === 'flow');

/** 모든 문단이 정확히 한 묶음에만 들어가는지(빠짐·겹침 없음). 원고는 flow 묶음 기준(cast는 같은 범위). */
function expectExactCover(plan: Pick<ExtractPlan, 'waves'>, docs: { id: string; text: string }[]) {
  const seen = new Map<string, number>();
  for (const u of units(plan).filter((x) => x.family !== 'cast')) for (const r of u.ranges) for (let n = r.fromParagraph; n <= r.toParagraph; n++) {
    const key = `${r.doc}#${n}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const d of docs) {
    const total = splitParagraphs(d.text).length;
    for (let n = 1; n <= total; n++) expect(seen.get(`${d.id}#${n}`), `${d.id} ${n}문단`).toBe(1);
  }
  expect([...seen.values()].every((v) => v === 1)).toBe(true);
}

/**
 * 원고 범위는 화 순서대로 이어지고 서로 끼어들지 않으며 최대 3화다. 범위마다 flow·cast 두 묶음이 같은 범위·같은 wave이고,
 * 사건 id는 flow만 만든다.
 */
function expectConsecutiveManuscript(plan: Pick<ExtractPlan, 'waves'>) {
  const fs_ = flows(plan);
  let prevTo = 0;
  for (const u of fs_) {
    const chs = u.ranges.map((r) => r.chapter!);
    expect(chs).toEqual([...chs].sort((a, b) => a - b));
    expect(u.chapters!.from).toBeGreaterThanOrEqual(prevTo);
    expect(u.chapters!.from - prevTo).toBeLessThanOrEqual(1);
    expect(u.chapters!.to - u.chapters!.from).toBeLessThan(3);
    expect(u.axes).toEqual(expect.arrayContaining(['event', 'orderConstraint', 'knowledge', 'promise', 'chapterCard']));
    expect(u.eventIdPrefix).toBeTruthy();
    prevTo = u.chapters!.to;
    const cast = units(plan).find((c) => c.unitId === u.unitId.replace(/-flow$/, '-cast'))!;
    expect(cast.family).toBe('cast');
    expect(cast.ranges).toEqual(u.ranges);
    expect(cast.axes).toEqual(expect.arrayContaining(['entity', 'honorific', 'styleSample']));
    expect(cast.axes).not.toContain('event');
    expect(cast.eventIdPrefix).toBeUndefined();
    expect(plan.waves.findIndex((w) => w.includes(cast))).toBe(plan.waves.findIndex((w) => w.includes(u)));
  }
  expect(ofKind(plan, 'manuscript')).toHaveLength(fs_.length * 2);
}

async function readTree(root: string, sub: string): Promise<{ rel: string; text: string }[]> {
  const out: { rel: string; text: string }[] = [];
  const walk = async (dir: string) => {
    for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.name.endsWith('.md')) out.push({ rel: path.relative(root, abs).split(path.sep).join('/').normalize('NFC'), text: (await fs.readFile(abs, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') });
    }
  };
  await walk(path.join(root, sub));
  return out;
}

/** 같은 이야기를 문서 7개로: 설정집 하나, 줄거리 하나(하위 폴더는 제목으로), 원고 5화. */
async function mergedVariant(): Promise<string> {
  const dir = await makeTmp('합친 달의 성');
  for (const sub of ['설정집', '줄거리'] as const) {
    const files = await readTree(FIXTURE, sub);
    const parts = [`# 달의 성 ${sub}`];
    let folder = '';
    for (const f of files) {
      const segs = f.rel.split('/').slice(1, -1);
      const depth = segs.length ? 2 : 1;
      if (segs.length && segs.join('/') !== folder) {
        folder = segs.join('/');
        parts.push(`## ${folder}`);
      }
      parts.push(f.text.trim().replace(/^(#+)/gm, (m) => '#'.repeat(depth) + m));
    }
    await fs.mkdir(path.join(dir, sub), { recursive: true });
    await fs.writeFile(path.join(dir, sub, `${sub}.md`), parts.join('\n\n') + '\n');
  }
  await fs.cp(path.join(FIXTURE, '원고'), path.join(dir, '원고'), { recursive: true });
  return dir;
}

async function openFixtureLike(dir: string): Promise<Workspace> {
  const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  return ws;
}

describe('nh_extract_plan on the 달의 성 fixture', () => {
  let dir: string;
  let ws: Workspace;
  beforeEach(async () => {
    dir = await copyFixture();
    ws = await openFixtureLike(dir);
  });
  afterEach(async () => {
    await rmTmp(dir);
  });

  it('22개 문서를 문서 수가 아닌 일의 양으로 묶는다: 인물표 1 · 설정 1 · 줄거리 1 · 원고 2구간×2 · 잇기 1, 4차례', async () => {
    const plan = await buildExtractPlan(ws);
    const count = (kind: ExtractUnit['kind']) => ofKind(plan, kind).length;
    expect([count('roster'), count('settings'), count('plan'), count('manuscript')]).toEqual([1, 1, 1, 4]);
    expect(flows(plan).map((u) => u.chapters)).toEqual([{ from: 1, to: 3 }, { from: 4, to: 5 }]);
    expect(plan.summary).toMatchObject({ units: 7, agents: 8, waves: 4, perWave: [1, 2, 4, 1], stitchAgents: 1 });
    expect(plan.waves.map((w) => w.length)).toEqual([1, 2, 4]);
    expect(units(plan).every((u) => u.chars <= 6000)).toBe(true);
    expect(plan.options.budgets).toEqual({ roster: 6000, settings: 6000, plan: 6000, manuscript: 6000 });
    expect(plan.waves[0]!.every((u) => u.kind === 'roster')).toBe(true);
    const rosterDocs = new Set(ofKind(plan, 'roster').flatMap((u) => u.ranges.map((r) => r.doc)));
    expect(rosterDocs).toEqual(new Set(['설정집/인물/강도윤.md', '설정집/인물/리안.md', '설정집/인물/이세아.md', '설정집/인물/카엘.md', '설정집/인물/하준.md', '설정집/용어와 호칭.md', '설정집/장소/길과 거리.md']));
    expect(ofKind(plan, 'roster')[0]!.axes).toEqual(expect.arrayContaining(['entity', 'honorific']));
    expect(ofKind(plan, 'manuscript')[0]!.axes).toEqual(expect.arrayContaining(['event', 'orderConstraint', 'knowledge']));
    expect(ofKind(plan, 'plan')[0]!.axes).not.toContain('event');
    expectConsecutiveManuscript(plan);
    expect(plan.skipped.map((s) => s.doc)).toEqual(['아이디어/메모.md']);
    expect(plan.summary.text).not.toMatch(/roster|unit|c0\d|[A-Z]{3}-/);
    // 같은 입력 → 같은 계획
    expect(await buildExtractPlan(ws)).toEqual(plan);
    // 작은 예산이면 원고가 여러 구간으로 나뉘고 경계마다 잇기가 생긴다
    const small = await buildExtractPlan(ws, { budgetChars: 3000 });
    const ms = flows(small);
    expect(ms.length).toBeGreaterThan(1);
    expectConsecutiveManuscript(small);
    expect(ms.length).toBe(flows(small).length);
    expect(small.stitches).toHaveLength(ms.length - 1);
    expect(small.summary.agents).toBe(units(small).length + small.summary.stitchAgents);
    small.stitches.forEach((s, i) => {
      expect(s.units).toEqual([ms[i]!.unitId, ms[i + 1]!.unitId]);
      expect(s.chapters).toEqual([ms[i]!.chapters!.to, ms[i + 1]!.chapters!.from]);
      const lastR = ms[i]!.ranges.at(-1)!;
      expect(s.after.doc).toBe(lastR.doc);
      expect(s.after.toParagraph).toBe(lastR.toParagraph);
      expect(s.before.fromParagraph).toBe(ms[i + 1]!.ranges[0]!.fromParagraph);
    });
    const prefixed = units(small).filter((u) => u.eventIdPrefix);
    expect(new Set(prefixed.map((u) => u.eventIdPrefix)).size).toBe(prefixed.length);
  });

  it('추출한 문서는 다시 잡지 않고, 바뀐 화만 계획한다', async () => {
    const res = await ingestObservations(ws, [
      { axis: 'event', id: 'c01-memorial', label: '어머니의 기일', evidence: [{ doc: '원고/1화.md', quote: '어머니의 기일이었다.' }] },
    ], 'test');
    expect(res.rejected).toEqual([]);
    const plan = await buildExtractPlan(ws);
    const docs = new Set(units(plan).flatMap((u) => u.ranges.map((r) => r.doc)));
    expect(docs.has('원고/1화.md')).toBe(false);
    expect(docs.has('원고/2화.md')).toBe(true);
    const only = await buildExtractPlan(ws, { docs: ['원고/1화.md'] });
    expect(units(only).map((u) => [u.kind, u.family])).toEqual([['manuscript', 'flow'], ['manuscript', 'cast']]);
    expect(only.summary).toMatchObject({ agents: 2, perWave: [2], stitchAgents: 0 });
    await expect(buildExtractPlan(ws, { docs: ['원고/없는 화.md'] })).rejects.toThrow(/등록되지 않은 문서/);
  });

  it('같은 이야기를 문서 7개로 합쳐도 원고 묶음은 같고 설정 범위는 빠짐없이 덮는다', async () => {
    const mdir = await mergedVariant();
    try {
      const mws = await openFixtureLike(mdir);
      for (const budgetChars of [undefined, 3000]) {
        const opts = budgetChars ? { budgetChars } : {};
        const split = await buildExtractPlan(ws, opts);
        const merged = await buildExtractPlan(mws, opts);
        expect(merged.options.docs).toHaveLength(7);
        const strip = (us: ExtractUnit[]) => us.map(({ ranges, chars, eventIdPrefix, chapters }) => ({ ranges, chars, eventIdPrefix, chapters }));
        expect(strip(ofKind(merged, 'manuscript'))).toEqual(strip(ofKind(split, 'manuscript')));
        expect(merged.stitches).toEqual(split.stitches);
        // 인물표·설정·줄거리 분량은 합친 문서의 제목 줄 몇 개만큼만 차이 난다
        for (const kind of ['roster', 'settings', 'plan'] as const) {
          const a = ofKind(split, kind).reduce((n, u) => n + u.chars, 0);
          const b = ofKind(merged, kind).reduce((n, u) => n + u.chars, 0);
          expect(Math.abs(a - b), kind).toBeLessThanOrEqual(Math.max(60, a * 0.1));
        }
        expect(merged.waves[0]!.every((u) => u.kind === 'roster')).toBe(true);
        expect(merged.summary.units).toBeLessThanOrEqual(split.summary.units);
      }
      const texts = await Promise.all((await readTree(mdir, '설정집')).concat(await readTree(mdir, '줄거리'), await readTree(mdir, '원고')).map(async (f) => ({ id: f.rel, text: f.text })));
      expectExactCover(await buildExtractPlan(mws, { budgetChars: 1000 }), texts);
    } finally {
      await rmTmp(mdir);
    }
  });
});

describe('planExtraction packing', () => {
  const para = (n: number, len = 120) => `${n}번 문단 ` + '가'.repeat(len);

  it('작은 설정 문서 100개는 몇 묶음으로 모인다', () => {
    const docs: PlanDoc[] = Array.from({ length: 100 }, (_, i) => ({
      id: `설정집/항목/${String(i).padStart(3, '0')}.md`, kind: '설정집', axisHints: [], text: `# 항목 ${i}\n${para(1)}\n`,
    }));
    const plan = planExtraction(docs);
    expect(plan.summary.units).toBeLessThanOrEqual(3);
    expect(units(plan).every((u) => u.chars <= 6000 + MIN_UNIT_CHARS && u.chars >= MIN_UNIT_CHARS)).toBe(true);
    expectExactCover(plan, docs);
    // 순서를 섞어 넣어도 같은 계획
    expect(planExtraction([...docs].reverse())).toEqual(plan);
  });

  // 항목 하나(약 1550자)를 쪼개지 않으므로 묶음마다 항목 3개(약 4650자)씩 들어간다.
  it('6만 자 설정 문서 하나는 제목에서 잘라 예산 안의 13~14묶음이 된다', () => {
    const lines = ['# 세계 설정'];
    for (let s = 1; s <= 40; s++) {
      lines.push(`## 항목 ${s}`);
      for (let p = 1; p <= 12; p++) lines.push(para(p));
    }
    const doc: PlanDoc = { id: '설정집/설정.md', kind: '설정집', axisHints: [], text: lines.join('\n') };
    const plan = planExtraction([doc]);
    const us = ofKind(plan, 'settings');
    expect(doc.text.length).toBeGreaterThan(55_000);
    expect(us.length).toBeGreaterThanOrEqual(13);
    expect(us.length).toBeLessThanOrEqual(14);
    expect(plan.waves.map((w) => w.length)).toEqual([6, 6, us.length - 12]);
    const paras = splitParagraphs(doc.text);
    for (const u of us) {
      expect(u.chars).toBeLessThanOrEqual(6000);
      const first = paras[u.ranges[0]!.fromParagraph - 1]!.text;
      expect(first).toMatch(/^#{1,2} /);
      if (u.ranges[0]!.fromParagraph > 1) expect(u.ranges[0]!.context).toBe('세계 설정');
    }
    expectExactCover(plan, [doc]);
  });

  it('원고는 이어진 화 범위로만 묶고, 큰 화는 장면에서 나누며, 경계마다 잇기를 둔다', () => {
    const chapters: PlanDoc[] = [];
    for (let c = 1; c <= 30; c++) {
      const body: string[] = [`# ${c}화`];
      const n = c === 7 ? 160 : 20 + (c % 5) * 6;
      for (let p = 1; p <= n; p++) {
        body.push(para(p));
        if (c === 7 && p % 40 === 0) body.push('***');
      }
      chapters.push({ id: `원고/${c}화.md`, kind: '원고', axisHints: [], chapterNo: c, text: body.join('\n') });
    }
    const plan = planExtraction(chapters, { maxParallel: 4 });
    const ms = flows(plan);
    expectConsecutiveManuscript(plan);
    expectExactCover(plan, chapters);
    expect(plan.waves.every((w) => w.length <= 4)).toBe(true);
    // 7화(약 2만 자)는 둘 이상으로 나뉘고 접두어가 겹치지 않는다
    const seven = ms.filter((u) => u.chapters!.from <= 7 && u.chapters!.to >= 7);
    expect(seven.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ms.map((u) => u.eventIdPrefix)).size).toBe(ms.length);
    expect(ms[0]!.eventIdPrefix).toBe('c01');
    expect(plan.stitches).toHaveLength(ms.length - 1);
    for (const s of plan.stitches) {
      expect(s.chapters![1] - s.chapters![0]).toBeLessThanOrEqual(1);
      expect(s.after.toParagraph - s.after.fromParagraph + 1).toBeGreaterThanOrEqual(2);
    }
    // 화 하나에 여러 화를 몰아 쓴 원고도 같은 화 범위로 묶인다
    const one: PlanDoc = { id: '원고/전체.md', kind: '원고', axisHints: [], text: chapters.slice(0, 10).map((d) => d.text).join('\n') };
    const mergedPlan = planExtraction([one]);
    const splitPlan = planExtraction(chapters.slice(0, 10));
    expect(ofKind(mergedPlan, 'manuscript').map((u) => u.chapters)).toEqual(ofKind(splitPlan, 'manuscript').map((u) => u.chapters));
    expect(ofKind(mergedPlan, 'manuscript').map((u) => u.chars)).toEqual(ofKind(splitPlan, 'manuscript').map((u) => u.chars));
  });

  it('5천 자 30화 원고는 화 범위 30개×2묶음, 한 차례 6개씩 여러 차례', () => {
    const chapters: PlanDoc[] = Array.from({ length: 30 }, (_, i) => {
      const body: string[] = [`# ${i + 1}화`];
      while (body.join('\n').length < 5000) {
        body.push(para(body.length));
        if (body.length % 12 === 0) body.push('***');
      }
      return { id: `원고/${i + 1}화.md`, kind: '원고', axisHints: [], chapterNo: i + 1, text: body.join('\n') };
    });
    const plan = planExtraction(chapters);
    const ms = ofKind(plan, 'manuscript');
    expect(ms.length).toBeGreaterThanOrEqual(20);
    expect(flows(plan)).toHaveLength(30);
    expect(plan.waves.length).toBeGreaterThanOrEqual(5);
    expect(plan.waves.every((w) => w.length <= 6)).toBe(true);
    expect(plan.summary.perWave.every((n) => n <= 6)).toBe(true);
    expect(plan.summary.agents).toBe(ms.length + plan.summary.stitchAgents);
    expect(plan.summary.agents).toBe(plan.summary.perWave.reduce((a, b) => a + b, 0));
    // 잇기 29개는 글자 수로 묶여 몇 명이 나눠 맡는다
    expect(plan.stitches).toHaveLength(29);
    expect(plan.summary.stitchAgents).toBeGreaterThan(1);
    expect(plan.summary.stitchAgents).toBeLessThan(29);
    expect(plan.stitches.map((s) => s.group)).toEqual([...plan.stitches.map((s) => s.group)].sort((a, b) => a - b));
    expectConsecutiveManuscript(plan);
    expectExactCover(plan, chapters);
  });

  it('작은 화는 3화까지만 한 구간에 모으고, 아주 작은 조각은 이웃에 붙인다', () => {
    const tiny: PlanDoc[] = Array.from({ length: 9 }, (_, i) => ({ id: `원고/${i + 1}화.md`, kind: '원고', axisHints: [], chapterNo: i + 1, text: [`# ${i + 1}화`, para(1), para(2)].join('\n') }));
    const plan = planExtraction(tiny);
    expect(flows(plan).map((u) => u.chapters)).toEqual([{ from: 1, to: 3 }, { from: 4, to: 6 }, { from: 7, to: 9 }]);
    expectConsecutiveManuscript(plan);
    // 설정 끝에 남은 짧은 조각(800자 미만)은 따로 묶지 않고 앞 묶음에 붙는다
    const lines = ['# 세계 설정'];
    for (let p = 1; p <= 49; p++) lines.push(para(p));
    const settings: PlanDoc = { id: '설정집/설정.md', kind: '설정집', axisHints: [], text: lines.join('\n') };
    const sp = planExtraction([settings]);
    expect(settings.text.length).toBeGreaterThan(6000);
    expect(ofKind(sp, 'settings')).toHaveLength(1);
    expectExactCover(sp, [settings]);
  });

  it('3천 자가 넘고 여러 갈래(규칙·연표·문체)를 섞은 설정 묶음은 제목 묶음으로 나눈다', () => {
    const section = (title: string, n: number) => [`# ${title}`, ...Array.from({ length: n }, (_, p) => para(p))];
    const doc: PlanDoc = { id: '설정집/세계.md', kind: '설정집', axisHints: [], text: [...section('세계 규칙', 10), ...section('연표', 10), ...section('문체', 10)].join('\n') };
    expect(doc.text.length).toBeGreaterThan(3000);
    const plan = planExtraction([doc]);
    const us = ofKind(plan, 'settings');
    expect(us).toHaveLength(3);
    expect(us.map((u) => u.axes.includes('event'))).toEqual([false, true, false]);
    expect(us[2]!.axes).toContain('styleSample');
    expectExactCover(plan, [doc]);
    // 갈래가 하나면 3천 자가 넘어도 예산까지 한 묶음
    const one: PlanDoc = { ...doc, text: [...section('규칙 1', 10), ...section('규칙 2', 10), ...section('규칙 3', 10)].join('\n') };
    expect(ofKind(planExtraction([one]), 'settings')).toHaveLength(1);
  });

  it('단계 순서: 인물표 → 설정·줄거리 → 원고, 한 차례에 maxParallel개까지', () => {
    const docs: PlanDoc[] = [
      ...Array.from({ length: 5 }, (_, i) => ({ id: `설정집/인물/${i}.md`, kind: '설정집' as const, axisHints: ['character' as const], text: Array.from({ length: 40 }, (_, p) => para(p)).join('\n') })),
      { id: '설정집/규칙.md', kind: '설정집', axisHints: ['rule'], text: `# 규칙\n${para(1)}` },
      { id: '줄거리/복선.md', kind: '줄거리', axisHints: ['promise'], text: `# 복선\n${para(1)}` },
      { id: '원고/1화.md', kind: '원고', axisHints: [], chapterNo: 1, text: para(1) },
    ];
    const plan = planExtraction(docs, { maxParallel: 2, budgetChars: 5000 });
    const kinds = plan.waves.map((w) => [...new Set(w.map((u) => u.kind))]);
    const rosterWaves = Math.ceil(ofKind(plan, 'roster').length / 2);
    expect(rosterWaves).toBeGreaterThanOrEqual(2);
    expect(kinds).toEqual([...Array.from({ length: rosterWaves }, () => ['roster']), ['settings', 'plan'], ['manuscript']]);
    expect(plan.waves.every((w) => w.length <= 2)).toBe(true);
    expect(ofKind(plan, 'plan')[0]!.axes).toContain('promise');
  });
});

describe('ingest: 별칭 합치기와 사건 id 접두어', () => {
  let dir: string;
  let ws: Workspace;
  beforeEach(async () => {
    dir = await copyFixture();
    ws = await openFixtureLike(dir);
  });
  afterEach(async () => {
    await rmTmp(dir);
  });
  const seaEv = [{ doc: '설정집/인물/이세아.md', quote: "세아. 기사단 사람들은 '아가씨'라고 부른다." }];
  const titleEv = [{ doc: '설정집/용어와 호칭.md', quote: '- 단장: 강도윤(은월기사단 단장), 카엘(흑랑 용병단 단장)' }];

  it('다른 담당이 별칭으로 낸 인물은 기준 이름 쪽에 합친다', async () => {
    await ingestObservations(ws, [{ axis: 'entity', entityType: 'character', name: '이세아', aliases: ['세아'], evidence: seaEv }], 'roster');
    const res = await ingestObservations(ws, [
      { axis: 'entity', entityType: 'character', name: '세아', aliases: ['아가씨'], evidence: [{ doc: '원고/1화.md', quote: '어머니의 기일이었다.' }] },
      { axis: 'entity', entityType: 'place', name: '세아', aliases: [], evidence: seaEv },
    ], 'lane');
    expect(res.accepted[0]).toMatchObject({ merged: true, canonicalName: '이세아' });
    expect(res.accepted[1]!.merged).toBe(false);
    expect(res.warnings).toEqual([]);
    const roster = await loadRoster(ws, 'character');
    expect(roster).toEqual([{ name: '이세아', entityType: 'character', aliases: ['세아', '아가씨'] }]);
    const sea = (await loadObservations(ws)).observations.find((o) => o.axis === 'entity' && o.name === '이세아')!;
    expect(sea.evidence.map((e) => e.doc)).toEqual(['설정집/인물/이세아.md', '원고/1화.md']);
    // 대소문자·공백·NFC 차이도 같은 이름
    const again = await ingestObservations(ws, [{ axis: 'entity', entityType: 'character', name: ' 세아 '.normalize('NFD'), aliases: [], evidence: seaEv }], 'lane');
    expect(again.accepted[0]).toMatchObject({ merged: true, canonicalName: '이세아' });
  });

  it('별칭끼리만 같으면 합치지 않고, 이름이 둘과 겹치면 따로 받아 알린다', async () => {
    const res = await ingestObservations(ws, [
      { axis: 'entity', entityType: 'character', name: '강도윤', aliases: ['단장'], evidence: titleEv },
      { axis: 'entity', entityType: 'character', name: '카엘', aliases: ['단장'], evidence: titleEv },
    ], 'roster');
    expect(res.accepted.map((a) => a.merged)).toEqual([false, false]);
    const amb = await ingestObservations(ws, [{ axis: 'entity', entityType: 'character', name: '단장', aliases: [], evidence: titleEv }], 'lane');
    expect(amb.accepted[0]!.merged).toBe(false);
    expect(amb.warnings).toHaveLength(1);
    expect(amb.warnings[0]!.message).toContain('‘강도윤’');
    expect(amb.warnings[0]!.message).toContain('‘카엘’');
    expect((await loadRoster(ws, 'character')).map((e) => e.name)).toEqual(['강도윤', '단장', '카엘']);
  });

  it('다른 사건이 쓰는 id는 접두어를 붙이라는 사유로 거부하고, id가 다르면 라벨이 같아도 다른 사건이다', async () => {
    const death = { axis: 'event', id: 'death', label: '하준의 죽음', chapter: 3, participants: ['하준'], evidence: [{ doc: '원고/3화.md', quote: '하준의 숨이 멎었다.' }] };
    expect((await ingestObservations(ws, [death], 'c03')).rejected).toEqual([]);
    const other = await ingestObservations(ws, [
      { axis: 'event', id: 'death', label: '어머니의 죽음', chapter: 1, evidence: [{ doc: '원고/1화.md', quote: '어머니의 기일이었다.' }] },
      { axis: 'event', id: 'c01-death', label: '어머니의 죽음', chapter: 1, evidence: [{ doc: '원고/1화.md', quote: '어머니의 기일이었다.' }] },
      { axis: 'event', id: 'c03b-death', label: '하준의 죽음', chapter: 3, evidence: [{ doc: '원고/3화.md', quote: '하준의 숨이 멎었다.' }] },
      { ...death, evidence: [{ doc: '원고/3화.md', quote: '리안은 스승의 손을 놓지 못했다.' }] },
    ], 'c01');
    expect(other.rejected.map((r) => r.index)).toEqual([0]);
    const reason = other.rejected[0]!.reasons[0]!;
    expect(reason).toContain('하준의 죽음');
    expect(reason).toContain('3화');
    expect(reason).toContain('eventIdPrefix');
    expect(reason).toContain('c03-death');
    expect(other.accepted.map((a) => [a.id, a.merged])).toEqual([['c01-death', false], ['c03b-death', false], ['death', true]]);
    const events = (await loadObservations(ws)).observations.filter((o) => o.axis === 'event');
    expect(events.map((e) => e.id)).toEqual(['death', 'c01-death', 'c03b-death']);
    expect(events[0]!.evidence).toHaveLength(2);
  });
});
