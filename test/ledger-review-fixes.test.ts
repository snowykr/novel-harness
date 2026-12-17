import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initWorkspace, NH_PATHS, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations, loadObservations } from '../src/core/observe.js';
import { confirmObservations, readDecisions } from '../src/core/ledger.js';
import { buildIndex } from '../src/core/index-build.js';
import { makeLocator, verifyQuote } from '../src/core/locator.js';
import type { CoverageCell, Finding } from '../src/core/types.js';
import { buildContext } from '../src/checks/context.js';
import { carryOver, COVERAGE_PATH, FINDINGS_PATH, runChecks, type CoverageFile, type FindingsFile } from '../src/checks/engine.js';
import { currentReceipt, JUDGMENT_UNITS, loadJudgments, submitJudgment, type Judgment } from '../src/checks/judgments.js';
import { copyFixture, rmTmp } from './helpers.js';

let dir: string;
let ws: Workspace;

beforeEach(async () => {
  dir = await copyFixture();
  ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
});
afterEach(async () => {
  await rmTmp(dir);
});

const cli = { via: 'cli' as const, evidence: {} };
const Q1 = '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.';
const Q2 = '견습 기사가 밤중에 비밀 서고에 들어가는 것은 금지된 일이었다.';
const ROAD = '설정집/장소/길과 거리.md';
const RULE = '설정집/세계 규칙/달빛 각인.md';
const ROAD_Q = '은하 항구에서 서리 요새까지는 말로 닷새 거리다.';
const RULE_Q = '각인은 달빛 아래에서만 깨어난다.';

const event = (participants: string[], place?: string) => ({
  axis: 'event',
  label: '열쇠를 목에 검',
  participants,
  ...(place ? { place } : {}),
  chapter: 1,
  evidence: [{ doc: '원고/1화.md', quote: Q1 }],
});

describe('확정한 뜻이 바뀌면 재확인', () => {
  it('같은 사건을 다른 참여자로 다시 추출하면 확정이 아니라 재확인으로 돌아가고, 다시 확정하면 확정이 된다', async () => {
    const first = await ingestObservations(ws, [event(['세아'], '숙소')], 'm');
    const id = first.accepted[0]!.id;
    await confirmObservations(ws, { ids: [id], op: 'confirm', approval: cli });
    const fp = (await readDecisions(ws))[0]!.payload?.fingerprints as Record<string, string>;
    expect(typeof fp[id]).toBe('string');
    expect((await buildIndex(ws)).observations.find((o) => o.id === id)!.status).toBe('confirmed');

    // 같은 뜻(순서만 다른 같은 참여자)을 다시 내면 확정이 그대로다.
    const same = await ingestObservations(ws, [event(['세아'], '숙소')], 'm2');
    expect(same.accepted[0]).toMatchObject({ id, merged: true });
    expect((await buildIndex(ws)).observations.find((o) => o.id === id)!.status).toBe('confirmed');

    // 참여자·장소가 다른 해석이 같은 id에 합쳐지면 작가가 확정한 내용이 아니다.
    const changed = await ingestObservations(ws, [event(['리안'], '서고')], 'm3');
    expect(changed.accepted[0]).toMatchObject({ id, merged: true });
    const idx = await buildIndex(ws);
    expect(idx.observations.find((o) => o.id === id)!.status).toBe('recheck');
    expect(idx.counts.confirmed).toBe(0);

    await confirmObservations(ws, { ids: [id], op: 'confirm', approval: cli });
    expect((await buildIndex(ws)).observations.find((o) => o.id === id)!.status).toBe('confirmed');
  });
});

describe('새 판본으로 다시 낸 근거는 옛 판본 근거를 바꾼다', () => {
  it('바뀐 문서의 옛 근거는 버리고 다른 문서 근거는 남겨, 다시 확정할 수 있다', async () => {
    const fact = (evidence: { doc: string; quote: string }[]) => ({
      axis: 'fact', subject: '은하 항구', predicate: '서리 요새까지 걸리는 시간', value: '말로 닷새', kind: '사실', evidence,
    });
    const first = await ingestObservations(ws, [fact([{ doc: ROAD, quote: ROAD_Q }, { doc: RULE, quote: RULE_Q }])], 'm');
    const id = first.accepted[0]!.id;
    const before = (await loadObservations(ws)).observations.find((o) => o.id === id)!;
    const oldRoad = before.evidence.find((l) => l.doc === ROAD)!.version;

    const file = path.join(dir, ...ROAD.split('/'));
    await fs.writeFile(file, `${await fs.readFile(file, 'utf8')}\n새로 적은 줄이에요.\n`);
    await scanSources(ws);

    const again = await ingestObservations(ws, [fact([{ doc: ROAD, quote: ROAD_Q }])], 'm2');
    expect(again.rejected).toEqual([]);
    const after = (await loadObservations(ws)).observations.find((o) => o.id === id)!;
    const roads = after.evidence.filter((l) => l.doc === ROAD);
    expect(roads).toHaveLength(1);
    expect(roads[0]!.version).not.toBe(oldRoad);
    expect(after.evidence.some((l) => l.doc === RULE)).toBe(true);

    // 섞인 판본 때문에 막히지 않는다.
    await confirmObservations(ws, { ids: [id], op: 'confirm', approval: cli });
    const idx = await buildIndex(ws);
    expect(idx.observations.find((o) => o.id === id)!.status).toBe('confirmed');
    expect(idx.meta[id]!.stale).toBe(false);
  });

  it('새 판본에서 빠진 인용이 남아 관찰 전체를 막지 않는다', async () => {
    const fact = (evidence: { doc: string; quote: string }[]) => ({
      axis: 'fact', subject: '은하 항구', predicate: '서리 요새까지 걸리는 시간', value: '말로 닷새', kind: '사실', evidence,
    });
    const first = await ingestObservations(ws, [fact([{ doc: ROAD, quote: ROAD_Q }, { doc: RULE, quote: RULE_Q }])], 'm');
    const id = first.accepted[0]!.id;
    const file = path.join(dir, ...RULE.split('/'));
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace(RULE_Q, '각인은 새벽에 깨어난다.'));
    await scanSources(ws);
    await ingestObservations(ws, [fact([{ doc: ROAD, quote: ROAD_Q }])], 'm2');
    const after = (await loadObservations(ws)).observations.find((o) => o.id === id)!;
    expect(after.evidence.map((l) => l.doc)).toEqual([ROAD]);
    const ctx = await buildContext(ws);
    expect(ctx.facts.some((f) => f.id === id)).toBe(true);
  });
});

describe('부분 실행은 지금 입력과 같은 칸만 이어 쓴다', () => {
  const cell = (id: string, inputHash: string): CoverageCell => ({
    checkId: 'x.check', checkVersion: '1', unit: { type: 'chapter', id }, status: 'checked', result: '통과', inputHash,
  });
  const finding = (id: string): Finding => ({
    id: `F-${id}`, checkId: 'x.check', severity: '주의', title: 't', why: 'w', evidence: [], refs: [], fixOptions: [], unit: { type: 'chapter', id },
  });

  it('입력이 바뀐 칸·사라진 칸은 버리고, 결과가 없는 칸은 오래됨으로 센다', () => {
    const outside = new Map([
      ['x.check|chapter|ch:1', 'same'],
      ['x.check|chapter|ch:2', 'new-hash'],
      ['x.check|chapter|ch:4', 'never-run'],
    ]);
    const res = carryOver(
      { cells: [cell('ch:1', 'same'), cell('ch:2', 'old-hash'), cell('ch:3', 'gone')] },
      { findings: [finding('ch:1'), finding('ch:2'), finding('ch:3')] },
      outside,
      new Set(),
    );
    expect(res.cells.map((c) => c.unit.id)).toEqual(['ch:1']);
    expect(res.findings.map((f) => f.unit.id)).toEqual(['ch:1']);
    expect(res.stale).toBe(2);
    expect(carryOver(null, null, new Map(), new Set(['y.check'])).stale).toBe(1);
  });

  it('범위 밖 화가 바뀐 뒤 다른 화만 검수하면 옛 결과를 지금 것으로 남기지 않고 미완으로 쓴다', async () => {
    const raw = JSON.parse(await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dalui-seong.observations.json'), 'utf8')) as { observations: unknown[] };
    const res = await ingestObservations(ws, raw.observations, 'test');
    await confirmObservations(ws, { ids: res.accepted.map((a) => a.id), op: 'confirm', approval: cli });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const prev = JSON.parse(await fs.readFile(path.join(dir, COVERAGE_PATH), 'utf8')) as CoverageFile;
    const prevCh5 = prev.cells.filter((c) => c.unit.type === 'chapter' && c.unit.id === 'ch:5');
    expect(prevCh5.length).toBeGreaterThan(0);

    const file = path.join(dir, '원고', '5화.md');
    await fs.writeFile(file, `${await fs.readFile(file, 'utf8')}\n그날 밤 바람이 불었다.\n`);
    await runChecks(ws, { scope: { mode: 'chapter', target: '2화' } });
    const cov = JSON.parse(await fs.readFile(path.join(dir, COVERAGE_PATH), 'utf8')) as CoverageFile;
    const fnd = JSON.parse(await fs.readFile(path.join(dir, FINDINGS_PATH), 'utf8')) as FindingsFile;
    expect(cov.runId).toBe(fnd.runId);
    expect(cov.indexHash).toBe(fnd.indexHash);
    expect(cov.state).toBe('미완');
    expect(fnd.state).toBe('미완');
    expect(cov.stale).toBeGreaterThan(0);
    // 5화 본문을 입력으로 쓰는 칸(맞춤법)은 지난 결과를 이어 쓰지 않는다. 입력이 그대로인 칸은 이어 쓴다.
    expect(prevCh5.some((c) => c.checkId === 'style.spelling')).toBe(true);
    expect(cov.cells.some((c) => c.checkId === 'style.spelling' && c.unit.id === 'ch:5')).toBe(false);
    expect(cov.cells.some((c) => c.checkId === 'style.banned-phrase' && c.unit.id === 'ch:5')).toBe(true);

    await runChecks(ws, { scope: { mode: 'whole' } });
    const whole = JSON.parse(await fs.readFile(path.join(dir, COVERAGE_PATH), 'utf8')) as CoverageFile;
    expect(whole.stale).toBeUndefined();
    expect(whole.state).not.toBe('미완');
  }, 120_000);
});

describe('판단 근거는 칸 자신의 본문에서', () => {
  const spellingUnit = { type: 'chapter' as const, id: 'ch:2' };

  it('2화 맞춤법 칸에 1화 문장을 근거로 내면 거부한다', async () => {
    const ctx = await buildContext(ws);
    await expect(
      submitJudgment(ws, { checkId: 'style.spelling', unit: spellingUnit, verdict: 'pass', evidence: [{ doc: '원고/1화.md', quote: Q1 }], submittedBy: 't' }, ctx),
    ).rejects.toThrow('원문과 맞지 않아요');
    const ok = await submitJudgment(ws, { checkId: 'style.spelling', unit: spellingUnit, verdict: 'pass', evidence: [{ doc: '원고/2화.md', quote: Q2 }], submittedBy: 't' }, ctx);
    expect(ok.evidence[0]!.doc).toBe('원고/2화.md');
  });

  it('영수증 근거가 칸 밖이거나 지금 원문에서 사라졌으면 쓰지 않는다', async () => {
    let ctx = await buildContext(ws);
    const good = await submitJudgment(ws, { checkId: 'style.spelling', unit: spellingUnit, verdict: 'pass', evidence: [{ doc: '원고/2화.md', quote: Q2 }], submittedBy: 't' }, ctx);
    const u = JUDGMENT_UNITS.get('style.spelling')!(await buildContext(ws)).find((x) => x.unit.id === 'ch:2')!;
    const write = async (j: Judgment) => {
      await fs.writeFile(ws.abs(NH_PATHS.judgments), JSON.stringify({ version: 1, judgments: [j] }));
      return buildContext(ws);
    };
    ctx = await buildContext(ws);
    expect(currentReceipt(ctx, 'style.spelling', u)).toBeDefined();

    const src1 = await fs.readFile(path.join(dir, '원고', '1화.md'), 'utf8');
    const v = verifyQuote(src1.normalize('NFC').replace(/\r\n/g, '\n').replace(/^\uFEFF/, ''), Q1);
    if (!v.ok) throw new Error('fixture quote');
    const foreign = makeLocator({ doc: '원고/1화.md', version: 'x', chapter: 1, verification: v });
    ctx = await write({ ...good, evidence: [foreign] });
    expect(currentReceipt(ctx, 'style.spelling', u)).toBeUndefined();

    ctx = await write({ ...good, evidence: [{ ...good.evidence[0]!, version: 'old', quote: '지금 원문에 없는 문장이에요.' }] });
    expect(currentReceipt(ctx, 'style.spelling', u)).toBeUndefined();
    ctx = await write({ ...good, evidence: [{ ...good.evidence[0]!, version: 'old' }] });
    expect(currentReceipt(ctx, 'style.spelling', u)).toBeDefined();
    expect((await loadJudgments(ws))).toHaveLength(1);
  });
});
