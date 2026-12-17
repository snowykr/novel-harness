import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations, loadObservations } from '../src/core/observe.js';
import { confirmObservations, readDecisions, recordDecision } from '../src/core/ledger.js';
import { buildIndex } from '../src/core/index-build.js';
import { detectExternalChanges } from '../src/core/external.js';
import { workspaceStatus } from '../src/core/status.js';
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

const rule = {
  axis: 'entity',
  entityType: 'rule',
  name: '달빛 각인',
  aliases: ['각인'],
  evidence: [{ doc: '설정집/세계 규칙/달빛 각인.md', quote: '각인은 달빛 아래에서만 깨어난다.' }],
};
const travel = {
  axis: 'fact',
  subject: '은하 항구',
  predicate: '서리 요새까지 걸리는 시간',
  value: '말로 닷새',
  kind: '사실',
  evidence: [{ doc: '설정집/장소/길과 거리.md', quote: '은하 항구에서 서리 요새까지는 말로 닷새 거리다.' }],
};
const promise = {
  axis: 'promise',
  label: '은빛 열쇠',
  state: 'active',
  plantedIn: { doc: '원고/1화.md', quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' },
  progress: [{ doc: '원고/4화.md', quote: '크기가 맞지 않았다.' }],
  evidence: [{ doc: '원고/1화.md', quote: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.' }],
};

describe('observe ingest', () => {
  it('인용이 원문에 있는 관찰만 미확정으로 저장하고, 가짜 인용은 사유와 함께 거부한다', async () => {
    const fake = {
      axis: 'event',
      label: '하준의 귀환',
      participants: ['하준'],
      evidence: [{ doc: '원고/5화.md', quote: '하준은 살아 돌아와 모두를 놀라게 했다.' }],
    };
    const fuzzy = {
      axis: 'event',
      label: '하준의 죽음',
      participants: ['하준'],
      evidence: [{ doc: '원고/3화.md', quote: '하준의  숨이 멎었다.' }],
    };
    const unknownDoc = { ...rule, name: '다른 규칙', evidence: [{ doc: '설정집/없는 문서.md', quote: '아무 말' }] };
    const badShape = { axis: 'fact', subject: '세아', evidence: [] };
    const res = await ingestObservations(ws, [rule, fake, travel, fuzzy, unknownDoc, badShape, promise], 'test-model');

    expect(res.accepted.map((a) => a.index)).toEqual([0, 2, 6]);
    expect(res.rejected.map((r) => r.index)).toEqual([1, 3, 4, 5]);
    expect(res.rejected[0]!.reasons[0]).toMatch(/원문에 없는 인용/);
    expect(res.rejected[1]!.quoteFailures?.[0]?.closest).toBe('하준의 숨이 멎었다.');
    expect(res.rejected[2]!.reasons[0]).toMatch(/등록되지 않은 문서/);
    expect(res.rejected[3]!.reasons.join(' ')).toMatch(/predicate|evidence/);

    const store = await loadObservations(ws);
    expect(store.observations).toHaveLength(3);
    const saved = store.observations.find((o) => o.axis === 'entity')!;
    expect(saved.status).toBe('candidate');
    expect(saved.id).toMatch(/^RULE-[0-9a-f]{8}$/);
    const loc = saved.evidence[0]!;
    const text = (await fs.readFile(path.join(dir, '설정집', '세계 규칙', '달빛 각인.md'), 'utf8')).replace(/\r\n/g, '\n');
    expect(text.slice(loc.charStart, loc.charEnd)).toBe('각인은 달빛 아래에서만 깨어난다.');
    const p = store.observations.find((o) => o.axis === 'promise');
    expect(p?.axis === 'promise' && p.plantedIn.chapter).toBe(1);
  });

  it('같은 축·키는 하나로 합치고 근거를 모은다', async () => {
    await ingestObservations(ws, [rule], 'm1');
    const again = {
      ...rule,
      evidence: [{ doc: '원고/4화.md', quote: '정오의 햇살이 성벽을 하얗게 달구던 때, 세아는 손등의 각인을 깨웠다.' }],
    };
    const res = await ingestObservations(ws, [again], 'm2');
    expect(res.accepted[0]!.merged).toBe(true);
    const store = await loadObservations(ws);
    expect(store.observations).toHaveLength(1);
    expect(store.observations[0]!.evidence.map((e) => e.doc)).toEqual(['설정집/세계 규칙/달빛 각인.md', '원고/4화.md']);
  });

  it('BOM+CRLF 문서의 인용도 정규화 텍스트 기준으로 대조한다', async () => {
    const term = {
      axis: 'honorific',
      from: '강도윤',
      to: '이세아',
      term: '아가씨',
      since: { chapter: 1 },
      evidence: [{ doc: '설정집/용어와 호칭.md', quote: '| 강도윤 | 이세아 | 아가씨 | 1화 |' }],
    };
    const res = await ingestObservations(ws, [term], 'm');
    expect(res.rejected).toEqual([]);
  });

  it('설정 호칭과 원고 사용처가 합쳐질 때 언제부터는 가장 이른 화를 남긴다', async () => {
    const set = { axis: 'honorific', from: '강도윤', to: '이세아', term: '아가씨', since: { chapter: 1 }, evidence: [{ doc: '설정집/용어와 호칭.md', quote: '| 강도윤 | 이세아 | 아가씨 | 1화 |' }] };
    const use = { axis: 'honorific', from: '강도윤', to: '이세아', term: '아가씨', since: { chapter: 4 }, evidence: [{ doc: '원고/1화.md', quote: '"물러나십시오, 아가씨."' }] };
    await ingestObservations(ws, [set], 'm');
    const res = await ingestObservations(ws, [use], 'm');
    expect(res.accepted[0]!.merged).toBe(true);
    const h = (await loadObservations(ws)).observations.find((o) => o.axis === 'honorific')!;
    expect(h.axis === 'honorific' && h.since).toEqual({ chapter: 1 });
    expect(h.evidence).toHaveLength(2);
  });

  it('호칭은 근거 문장에 그 호칭 말이 있어야 받는다', async () => {
    const res = await ingestObservations(ws, [{
      axis: 'honorific', from: '강도윤', to: '이세아', term: '세아야',
      evidence: [{ doc: '원고/5화.md', quote: '도윤이 회랑 계단을 올라와 세아 옆에 섰다.' }],
    }], 'm');
    expect(res.accepted).toEqual([]);
    expect(res.rejected[0]!.reasons[0]).toContain('‘세아야’이 들어 있는 문장');
  });
});

describe('ledger', () => {
  it('확정은 원장에 결정 1건을 추가하고 색인 상태를 바꾼다', async () => {
    const { accepted } = await ingestObservations(ws, [rule, travel], 'm');
    const ids = accepted.map((a) => a.id);
    const res = await confirmObservations(ws, { ids: [ids[0]!], op: 'confirm', approval: { via: 'cli', evidence: { tty: true } } });
    expect(res.decision).toMatchObject({ id: 'D-0001', op: 'confirm', targets: [ids[0]], approval: { via: 'cli' } });
    expect(Object.keys(res.decision.basis.docVersions)).toEqual(['설정집/세계 규칙/달빛 각인.md']);
    expect(res.history.preserved).toBe(true);
    const idx = await buildIndex(ws);
    expect(idx.counts).toEqual({ candidate: 1, confirmed: 1, rejected: 0, recheck: 0 });
    const decisions = await readDecisions(ws);
    expect(decisions).toHaveLength(1);

    const rej = await confirmObservations(ws, { ids: [ids[0]!], op: 'reject', approval: { via: 'cli', evidence: {} } });
    expect(rej.decision.supersedes).toEqual(['D-0001']);
    expect((await buildIndex(ws)).counts.rejected).toBe(1);
  });

  it('근거 문서가 관찰 뒤에 바뀌면 확정을 거부한다(한국어 안내)', async () => {
    const { accepted } = await ingestObservations(ws, [travel], 'm');
    const file = path.join(dir, '설정집', '장소', '길과 거리.md');
    await fs.appendFile(file, '\n바닷길로는 사흘이면 간다.\n');
    await expect(
      confirmObservations(ws, { ids: [accepted[0]!.id], op: 'confirm', approval: { via: 'cli', evidence: {} } }),
    ).rejects.toThrow('근거 문서가 바뀌어 확정을 멈췄어요: 설정집/장소/길과 거리.md');
    expect(await readDecisions(ws)).toHaveLength(0);
  });

  it('작가 승인 경로가 없으면 확정하지 않는다', async () => {
    const { accepted } = await ingestObservations(ws, [rule], 'm');
    await expect(
      confirmObservations(ws, { ids: [accepted[0]!.id], op: 'confirm', approval: { via: 'none', evidence: null } }),
    ).rejects.toThrow('작가가 직접 승인한 기록이 없어');
  });

  it('확정 뒤 바깥에서 설정집이 바뀌면 재확인 필요와 외부 변경으로 보인다', async () => {
    const { accepted } = await ingestObservations(ws, [rule], 'm');
    await confirmObservations(ws, { ids: [accepted[0]!.id], op: 'confirm', approval: { via: 'mcp-approval', evidence: {} } });
    expect(await detectExternalChanges(ws)).toEqual([]);
    const file = path.join(dir, '설정집', '세계 규칙', '달빛 각인.md');
    const text = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, text.replace('달빛 아래에서만', '한낮에도'));
    const changes = await detectExternalChanges(ws);
    expect(changes).toMatchObject([{ doc: '설정집/세계 규칙/달빛 각인.md', kind: '설정집', status: 'changed' }]);
    const idx = await buildIndex(ws);
    expect(idx.counts.recheck).toBe(1);
    const st = await workspaceStatus(ws);
    expect(st.summary.join('\n')).toContain('설정집이 바깥에서 1곳 바뀌었어요');
    expect(st.changedSinceScan).toEqual(['설정집/세계 규칙/달빛 각인.md']);
  });

  it('recordDecision으로 다른 레인이 setting 결정을 남길 수 있다', async () => {
    const reg = (await scanSources(ws)) && (await buildIndex(ws));
    const doc = '줄거리/아크/1부 각성.md';
    const res = await recordDecision(ws, {
      op: 'setting',
      targets: ['staleGap'],
      payload: { value: 3, unit: '화' },
      docVersions: { [doc]: reg.docVersions[doc]! },
      approval: { via: 'cli', evidence: {} },
      title: '작품 기준값: 방치 알림 3화',
    });
    expect(res.decision.op).toBe('setting');
  });
});
