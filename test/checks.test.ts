import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initWorkspace, NH_PATHS, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { buildIndex } from '../src/core/index-build.js';
import { confirmObservations, recordDecision } from '../src/core/ledger.js';
import { loadQuestions } from '../src/core/questions-file.js';
import { normalizeQuote } from '../src/core/hash.js';
import type { Finding, Question } from '../src/core/types.js';
import { CHECK_CATALOG } from '../src/checks/catalog.js';
import {
  assertRegistry,
  COVERAGE_PATH,
  FINDINGS_PATH,
  parseAxis,
  parseChapterRange,
  runChecks,
  summarize,
  type CheckRunResult,
  type CoverageFile,
  type FindingsFile,
} from '../src/checks/engine.js';
import { copyFixture, FIXTURE, FIXTURE_EXPECTED, rmTmp } from './helpers.js';

interface Expected {
  issues: { id: string; checkId: string; chapter: number; outcome: 'finding' | 'question'; severity?: string; questionKind?: string; evidence: { doc: string; quote: string }[] }[];
}

const OBS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dalui-seong.observations.json');

let dir: string;
let ws: Workspace;
let run: CheckRunResult;
let questions: Question[];
let expected: Expected;

const nq = (s: string) => normalizeQuote(s);

/** 기대 인용이 근거 목록 안에 있는지(같은 문서, 인용이 서로 포함). */
function hasQuote(locs: { doc: string; quote: string }[], want: { doc: string; quote: string }): boolean {
  return locs.some((l) => l.doc === want.doc && (nq(l.quote).includes(nq(want.quote)) || nq(want.quote).includes(nq(l.quote))));
}

async function setup(): Promise<void> {
  dir = await copyFixture();
  ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: unknown[] };
  const res = await ingestObservations(ws, raw.observations, 'test');
  expect(res.rejected).toEqual([]);
  const ids = res.accepted.map((a) => a.id);
  expect(ids.length).toBe(raw.observations.length);
  await confirmObservations(ws, { ids, op: 'confirm', approval: { via: 'cli', evidence: {} } });
  const idx = await buildIndex(ws);
  const doc = '원고/4화.md';
  await recordDecision(ws, {
    op: 'setting',
    targets: ['approxWidening'],
    payload: { value: 2, unit: '배' },
    docVersions: { [doc]: idx.docVersions[doc]! },
    approval: { via: 'cli', evidence: {} },
    title: '작품 기준값: 대략 간격 여유 2배',
  });
}

beforeAll(async () => {
  expected = JSON.parse(await fs.readFile(FIXTURE_EXPECTED, 'utf8')) as Expected;
  await setup();
  run = await runChecks(ws, { scope: { mode: 'whole' } });
  questions = (await loadQuestions(ws)).questions;
}, 120_000);

afterAll(async () => {
  if (dir) await rmTmp(dir);
});

describe('검사 등록', () => {
  it('카탈로그의 모든 검사에 구현이 정확히 하나 있다', () => {
    expect(() => assertRegistry()).not.toThrow();
    const timeline = CHECK_CATALOG.filter((c) => c.id.startsWith('timeline.')).map((c) => c.id).sort();
    expect(timeline).toEqual([
      'timeline.age-lifespan', 'timeline.anchor-unresolved', 'timeline.approx-tension', 'timeline.causal-prereq',
      'timeline.co-presence', 'timeline.death-then-act', 'timeline.flashback-marker', 'timeline.gap-stn',
      'timeline.knowledge-before-use', 'timeline.order-cycle', 'timeline.process-duration', 'timeline.rule-cooldown',
      'timeline.travel-time',
    ]);
  });

  it('범위 해석: 화 범위·한국어 축 이름', () => {
    expect(parseChapterRange('5')).toEqual([5, 5]);
    expect(parseChapterRange('5화')).toEqual([5, 5]);
    expect(parseChapterRange('7-9')).toEqual([7, 9]);
    expect(parseChapterRange('9~7화')).toEqual([7, 9]);
    expect(parseAxis('관계')).toBe('relation');
    expect(parseAxis('세계 규칙')).toBe('rule');
    expect(parseAxis('사건')).toBe('timeline');
    expect(parseAxis('복선')).toBe('promise');
    expect(parseAxis('timeline')).toBe('timeline');
    expect(() => parseAxis('없는축')).toThrow();
  });
});

describe('달의 성 전체 검수', () => {
  it('실행 오류 없이 끝나고 모든 칸이 세 상태 중 하나다(미결 0)', () => {
    expect(run.errors).toEqual([]);
    expect(run.state).not.toBe('미완');
    for (const c of run.cells) {
      expect(['checked', 'skipped', 'not-applicable']).toContain(c.status);
      if (c.status !== 'checked') expect(c.reason).toBeTruthy();
      else expect(c.result).toBeTruthy();
      expect(c.inputHash).toMatch(/^[0-9a-f]{64}$/);
    }
    // 판 검사는 영수증 없이 통과하지 않는다
    const judgment = run.cells.filter((c) => CHECK_CATALOG.find((d) => d.id === c.checkId)!.method === '판');
    expect(judgment.length).toBeGreaterThan(0);
    for (const c of judgment) expect(c.status === 'skipped' ? c.reason : c.status).toMatch(/needs-model-judgment|not-applicable|unreadable/);
    // 판단 영수증이 없으므로 완전이 아니라 누락 있음. 맞춤법도 AI 판단 칸이고 '도구 미연결'은 없다.
    expect(run.state).toBe('완료(누락 있음)');
    const spelling = run.cells.filter((c) => c.checkId === 'style.spelling');
    expect(spelling.length).toBe(5);
    expect(spelling.every((c) => c.reason === 'needs-model-judgment')).toBe(true);
    expect(run.cells.some((c) => c.reason === 'tool-unavailable')).toBe(false);
  });

  it('칸이 없는 검사는 단위 대상이 아예 없는 것뿐이다(세력·물건 기록 없음)', () => {
    const withCells = new Set(run.cells.map((c) => c.checkId));
    const none = CHECK_CATALOG.filter((c) => !withCells.has(c.id)).map((c) => c.id);
    // 이 관찰 묶음에는 세력·물건 엔티티가 없다 → 세력·물건 단위 검사는 칸이 생기지 않는다
    expect(none).toEqual(['faction.hierarchy', 'faction.stance-change-unsupported', 'item.owner-chain', 'item.duplicate-location', 'item.destroyed-reuse']);
    expect(withCells.has('timeline.approx-tension')).toBe(true);
  });

  it('심어 둔 문제를 모두 찾는다(달의-성.expected.json)', () => {
    for (const issue of expected.issues) {
      if (issue.outcome === 'finding') {
        const f = run.findings.filter((x) => x.checkId === issue.checkId);
        expect(f.length, `${issue.id} ${issue.checkId}`).toBeGreaterThan(0);
        const match = f.find((x) => x.severity === issue.severity && issue.evidence.every((e) => hasQuote(x.evidence, e)));
        expect(match, `${issue.id}: ${JSON.stringify(f.map((x) => [x.severity, x.evidence.map((l) => l.quote)]))}`).toBeTruthy();
        expect(match!.chapter).toBe(issue.chapter);
      } else {
        const q = questions.filter((x) => x.raisedBy === issue.checkId || (x.raisedByAll ?? []).includes(issue.checkId));
        expect(q.length, `${issue.id} ${issue.checkId}`).toBeGreaterThan(0);
        const match = q.find((x) => x.kind === issue.questionKind && x.status === 'open');
        expect(match, `${issue.id}`).toBeTruthy();
        const locs = [...('locator' in match!.target ? [match!.target.locator] : []), ...match!.evidence];
        // 작가 설정 문서 인용 중 질문 근거로 쓰지 않는 것(예: 복선 문서의 빈 칸)은 원고 인용만 대조한다
        for (const e of issue.evidence.filter((x) => x.doc.startsWith('원고/'))) expect(hasQuote(locs, e), `${issue.id} ${e.quote}`).toBe(true);
      }
    }
  });

  it('P1 이동 시간: 오류의 설명은 근거 인용을 담은 한국어 흐름이다', () => {
    const f = run.findings.find((x) => x.checkId === 'timeline.travel-time')!;
    expect(f.severity).toBe('오류');
    expect(f.why).toContain('다음 날 새벽');
    expect(f.why).toContain('모자라요');
    expect(f.title).toContain('이세아');
  });

  it('죽음 뒤 행동·끝난 관계는 회상 질문의 답을 기다린다(P3)', () => {
    const cell = run.cells.find((c) => c.checkId === 'timeline.death-then-act' && c.unit.id === 'E-hajun')!;
    expect(cell.status).toBe('skipped');
    expect(cell.reason).toBe('answer-pending');
    const rel = run.cells.find((c) => c.checkId === 'relation.ended-still-active' && c.unit.id.includes('E-hajun'))!;
    expect(rel.status).toBe('skipped');
    expect(rel.reason).toBe('answer-pending');
    expect(run.findings.some((f) => f.checkId === 'timeline.death-then-act')).toBe(false);
    const fb = run.cells.find((c) => c.checkId === 'timeline.flashback-marker' && c.unit.id === 'ch:5/s:1')!;
    expect(fb.status).toBe('checked');
    expect(fb.result).toBe('질문 1');
  });

  it('순서를 모르는 무관한 사건은 지적하지 않는다', () => {
    const refsKey = (f: Finding) => f.refs.includes('E5-key');
    expect(run.findings.some(refsKey)).toBe(false);
    expect(questions.some((q) => q.evidence.some((l) => l.quote === '세아는 열쇠를 구멍에 밀어 넣었다.'))).toBe(false);
  });

  it('오류는 모두 확정 관찰에서만 나온다(의심 없음)', () => {
    expect(run.findings.filter((f) => f.severity === '의심')).toEqual([]);
  });

  it('결과 파일을 쓰고, 작가 원고는 건드리지 않는다', async () => {
    const cov = JSON.parse(await fs.readFile(path.join(dir, COVERAGE_PATH), 'utf8')) as CoverageFile;
    const fnd = JSON.parse(await fs.readFile(path.join(dir, FINDINGS_PATH), 'utf8')) as FindingsFile;
    expect(cov.runId).toBe(run.runId);
    expect(cov.cells.length).toBe(run.cells.length);
    expect(fnd.findings.length).toBe(run.findings.length);
    expect(cov.state).toBe(run.state);
    const receipt = JSON.parse(await fs.readFile(path.join(dir, NH_PATHS.runs, `${run.runId}.json`), 'utf8')) as { questionIds: string[] };
    expect(receipt.questionIds.length).toBe(run.questions.length);
    for (let i = 1; i <= 5; i++) {
      const a = await fs.readFile(path.join(dir, '원고', `${i}화.md`));
      const b = await fs.readFile(path.join(FIXTURE, '원고', `${i}화.md`));
      expect(a.equals(b)).toBe(true);
    }
  });

  it('요약은 한국어 한 줄 + 개수, 못 본 칸 사유를 묶어 보인다(id·해시 없이)', () => {
    const { text, data } = summarize(run);
    expect(text).toContain('작품 전체 검수');
    expect(data.counts.오류).toBeGreaterThanOrEqual(3);
    expect(data.topFindings[0]!.severity).toBe('오류');
    const sk = data.skipped.find((s) => s.reason === 'needs-model-judgment')!;
    expect(sk.label).toBe('AI가 원문을 읽고 판단해야 하는 칸인데 아직 판단하지 않았어요');
    expect(sk.hint).not.toMatch(/nh_/);
    expect(data.judgmentPending!.count).toBe(sk.count);
    expect(data.judgmentPending!.byCheck.map((b) => b.checkId)).toContain('style.spelling');
    expect(text).toContain(`AI 판단 대기 ${sk.count}칸`);
    expect(sk.examples.join(' ')).toMatch(/\d화/);
    expect(JSON.stringify(data.skipped)).not.toMatch(/ch:\d|E-[a-z]/);
  });

  it('같은 입력으로 다시 돌리면 셀 key·지적이 같고 질문은 늘지 않는다', async () => {
    const before = questions.length;
    const again = await runChecks(ws, { scope: { mode: 'whole' } });
    const diff = again.cells.filter((c, i) => c.inputHash !== run.cells[i]!.inputHash).map((c) => `${c.checkId} ${c.unit.id}`);
    expect(diff).toEqual([]);
    expect(again.cells.map((c) => c.inputHash)).toEqual(run.cells.map((c) => c.inputHash));
    expect(again.findings.map((f) => f.id)).toEqual(run.findings.map((f) => f.id));
    expect((await loadQuestions(ws)).questions.length).toBe(before);
    expect(again.raise.raised.length).toBe(0);
  });

  it('축 범위(사건)는 timeline 검사만, 화 범위는 그 화 칸만 돌리고 결과 파일에 합친다', async () => {
    const t = await runChecks(ws, { scope: { mode: 'axis', target: '사건' } });
    expect(new Set(t.cells.map((c) => c.checkId.split('.')[0]))).toContain('timeline');
    expect(t.cells.every((c) => CHECK_CATALOG.find((d) => d.id === c.checkId)!.axes.includes('timeline'))).toBe(true);
    expect(t.findings.some((f) => f.checkId === 'timeline.travel-time')).toBe(true);
    const c4 = await runChecks(ws, { scope: { mode: 'chapter', target: '4화' } });
    expect(c4.cells.filter((c) => c.unit.type === 'scene').every((c) => c.unit.id.startsWith('ch:4/'))).toBe(true);
    const cov = JSON.parse(await fs.readFile(path.join(dir, COVERAGE_PATH), 'utf8')) as CoverageFile;
    expect(cov.cells.length).toBe(run.cells.length);
    const e = await runChecks(ws, { scope: { mode: 'entity', target: '하준' } });
    expect(e.cells.some((c) => c.unit.id === 'E-hajun')).toBe(true);
    expect(e.cells.every((c) => c.unit.type !== 'work')).toBe(true);
  });
});
