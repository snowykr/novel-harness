import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DURABLE_STATE_PATHS, initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { buildIndex } from '../src/core/index-build.js';
import { confirmObservations, recordDecision } from '../src/core/ledger.js';
import { loadQuestions, saveQuestions } from '../src/core/questions-file.js';
import { buildContext } from '../src/checks/context.js';
import { runChecks } from '../src/checks/engine.js';
import { capJudgmentSeverity, submitJudgment } from '../src/checks/judgments.js';
import { listJudgmentTasks } from '../src/checks/judgment-tasks.js';
import { answerQuestions } from '../src/questions/answer.js';
import { nextBundles } from '../src/questions/bundle.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createToolContext } from '../src/mcp/context.js';
import { register as registerObservations } from '../src/mcp/tools/observations.js';
import { buildViewModel, relativeTimeline, renderDashboard, renderVisualizeFragment, timelineMermaid } from '../src/render/index.js';
import { copyFixture, rmTmp } from './helpers.js';

const OBS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dalui-seong.observations.json');

let dir: string | undefined;

async function setup(opts: { confirm: boolean; widening?: number }): Promise<Workspace> {
  dir = await copyFixture();
  const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: unknown[] };
  const res = await ingestObservations(ws, raw.observations, 'test');
  expect(res.rejected).toEqual([]);
  if (opts.confirm) await confirmObservations(ws, { ids: res.accepted.map((a) => a.id), op: 'confirm', approval: { via: 'cli', evidence: {} } });
  if (opts.widening !== undefined) {
    const idx = await buildIndex(ws);
    await recordDecision(ws, {
      op: 'setting',
      targets: ['approxWidening'],
      payload: { value: opts.widening },
      docVersions: { '원고/4화.md': idx.docVersions['원고/4화.md']! },
      approval: { via: 'cli', evidence: {} },
      title: '작품 기준값: 대략 간격 여유',
    });
  }
  return ws;
}

afterEach(async () => {
  if (dir) await rmTmp(dir);
  dir = undefined;
});

describe('검수 흐름', () => {
  it('회상 질문에 ‘현재’라고 답하면 죽은 뒤 행동·끝난 관계가 오류로 판정된다', async () => {
    const ws = await setup({ confirm: true, widening: 2 });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const file = await loadQuestions(ws);
    const q = file.questions.find((x) => x.kind === 'flashback')!;
    expect(q.options[2]).toContain('현재');
    q.status = 'answered';
    q.answer = { text: '현재(지금 일어나는 일)', choice: 3 };
    await saveQuestions(ws, file);
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    const death = run.findings.find((f) => f.checkId === 'timeline.death-then-act')!;
    expect(death.severity).toBe('오류');
    expect(death.chapter).toBe(5);
    expect(death.why).toContain('하준의 숨이 멎었다.');
    expect(run.findings.some((f) => f.checkId === 'relation.ended-still-active' && f.severity === '오류')).toBe(true);
    const fb = run.cells.find((c) => c.checkId === 'timeline.flashback-marker' && c.unit.id === 'ch:5/s:1')!;
    expect(fb.result).toBe('통과');
  });

  it('회상 질문에 ‘회상’이라고 답하면 검사·타임라인·Mermaid·visualize가 작중 순서로 놓는다', async () => {
    const ws = await setup({ confirm: true, widening: 2 });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const before = await buildViewModel(ws);
    expect(before.vm.order.some((o) => o.id === 'OC-wake-hajun')).toBe(true);
    const q = (await loadQuestions(ws)).questions.find((x) => x.kind === 'flashback')!;
    const out = await answerQuestions(ws, {
      userQuote: '그건 회상이야',
      confirmText: '이렇게 기록할게요: 5화 하준 장면은 회상. 맞나요?',
      confirmQuote: '맞아',
      entries: [{ questionId: q.id, interpretation: { action: 'answer', text: '5화 하준 장면은 회상', choice: 1 } }],
    });
    expect(out[0]!.status).toBe('recorded');

    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(run.findings.some((f) => f.checkId === 'timeline.death-then-act')).toBe(false);
    expect(run.findings.some((f) => f.checkId === 'relation.ended-still-active')).toBe(false);
    expect(run.findings.some((f) => f.refs.includes('E5-hajun') && f.checkId.startsWith('timeline.'))).toBe(false);

    const { vm } = await buildViewModel(ws);
    expect(vm.events.find((e) => e.id === 'E5-hajun')!.flashback).toBe(true);
    expect(vm.events.find((e) => e.id === 'E5-key')!.flashback).toBeUndefined();
    // 서술 흐름으로 이어 붙인 제약(4화 각성 → 5화 하준)은 빠지고, 하준 사망 앞에 놓인다
    expect(vm.order.some((o) => o.id === 'OC-wake-hajun')).toBe(false);
    expect(vm.order.some((o) => o.a === 'E5-hajun' && o.b === 'E3-death' && o.relation === 'before')).toBe(true);
    const tl = relativeTimeline(vm);
    const ev = (id: string) => tl.events.find((e) => e.id === id)!;
    expect(ev('E5-hajun').flashback).toBe(true);
    expect(ev('E5-hajun').layer).toBeLessThan(ev('E3-death').layer);
    expect(ev('E5-hajun').layer).toBeLessThan(ev('E4-wake').layer);
    const mm = timelineMermaid(vm);
    expect(mm.code).toMatch(/\["회상 · 하준이 리안의 검/);
    expect(mm.code).toContain('class ');
    expect(mm.caption).toContain('회상');
    expect(renderDashboard(vm)).toMatch(/class="nh-event [^"]*flashback[^"]*" data-event="E5-hajun"/);
    expect(renderVisualizeFragment(vm, 'timeline')).toContain('(회상) 하준이 리안의 검 자세를 고쳐 줌');
  });

  it('첫 검수의 작품 기준값은 ‘진행 기준’ 질문 하나(추천 표)로, 실제 문제 질문보다 뒤에 둔다', async () => {
    const ws = await setup({ confirm: false });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const qs = (await loadQuestions(ws)).questions;
    const timing = qs.filter((q) => q.kind === 'timing');
    expect(timing).toHaveLength(1);
    expect(timing[0]!.settingRows!.length).toBeGreaterThan(3);
    expect(qs.length).toBeGreaterThan(1);
    const next = await nextBundles(ws, {});
    expect(next.bundles.length).toBeLessThanOrEqual(3);
    expect(next.bundles[0]!.questions.some((q) => q.kind === 'timing')).toBe(false);
  });

  it('확정 후보 보기는 미확정 설정에 막힌 지적(P7·P2)을 영향 큰 순으로 먼저, 그 후보를 목록 맨 앞에 둔다', async () => {
    const ws = await setup({ confirm: false, widening: 2 });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const tools: Record<string, (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
    const fake = { registerTool: (name: string, _def: never, handler: never) => { tools[name] = handler; } } as unknown as McpServer;
    registerObservations(fake, createToolContext('test'));
    const res = await tools.nh_observations!({ workspace: ws.root, status: 'candidate', limit: 200 });
    expect(res.isError).toBeFalsy();
    const text = res.content[0]!.text;
    const data = JSON.parse(text.slice(text.indexOf('\n\n', text.indexOf('설정 후보')) + 2)) as {
      blockedFindings: { title: string; ifConfirmed: string; needs: { id: string }[] }[];
      items: { id: string; unblocks?: { ifConfirmed: string }[] }[];
    };
    expect(text.startsWith('확정하면 판정이 정해지는 지적')).toBe(true);
    // 확정되면 오류인 것(P7 규칙 위반·P2 알기 전 사용)이 참고(표기)보다 앞
    const sev = data.blockedFindings.map((b) => b.ifConfirmed);
    expect(sev.slice(0, 2)).toEqual(['오류', '오류']);
    expect(sev.at(-1)).toBe('참고');
    expect(data.blockedFindings.some((b) => b.needs.some((n) => n.id === 'F-mark-cond'))).toBe(true);
    expect(data.blockedFindings.some((b) => b.needs.some((n) => n.id === 'K-pw'))).toBe(true);
    // 목록 앞쪽은 오류 판정을 막는 후보
    const firstNeeds = new Set(data.blockedFindings[0]!.needs.map((n) => n.id));
    expect(firstNeeds.has(data.items[0]!.id)).toBe(true);
    expect(data.items[0]!.unblocks![0]!.ifConfirmed).toBe('오류');
    const firstFree = data.items.findIndex((i) => !i.unblocks);
    expect(firstFree).toBeGreaterThanOrEqual(firstNeeds.size);
    expect(data.items.slice(firstFree).every((i) => !i.unblocks)).toBe(true);

    // 막던 설정을 확정하고 다시 검수하면 의심이 오류가 된다
    const p7 = data.blockedFindings.find((b) => b.needs.some((n) => n.id === 'F-mark-cond'))!;
    await confirmObservations(ws, { ids: p7.needs.map((n) => n.id), op: 'confirm', approval: { via: 'cli', evidence: {} } });
    const rerun = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(rerun.findings.find((f) => f.checkId === 'rule.condition-violation')!.severity).toBe('오류');
    const after = await tools.nh_observations!({ workspace: ws.root, status: 'candidate' });
    expect(after.content[0]!.text).not.toContain(p7.title);
  });

  it('미확정 관찰만 있으면 오류 대신 의심', async () => {
    const ws = await setup({ confirm: false, widening: 2 });
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(run.findings.some((f) => f.severity === '오류')).toBe(false);
    const p7 = run.findings.find((f) => f.checkId === 'rule.condition-violation')!;
    expect(p7.severity).toBe('의심');
    expect(p7.baseSeverity).toBe('오류');
  });

  it('대략 간격 여유가 확정 전이면 P1은 오류가 아니라 gap 질문', async () => {
    const ws = await setup({ confirm: true });
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(run.findings.some((f) => f.checkId === 'timeline.travel-time')).toBe(false);
    const cell = run.cells.find((c) => c.checkId === 'timeline.travel-time' && c.unit.id === 'ch:4/s:1')!;
    expect(cell.status).toBe('checked');
    expect(cell.result).toMatch(/질문 1/);
    const qs = (await loadQuestions(ws)).questions.filter((q) => q.kind === 'gap');
    expect(qs.some((q) => q.raisedBy === 'timeline.travel-time')).toBe(true);
  });

  it.each([
    [1, '표현 그대로예요(설정이나 원고를 고칠게요)', '오류'],
    [2, '대략이라 더 길 수 있어요', null],
    [3, '설정 쪽이 틀렸어요', null],
  ] as const)('gap 질문에 %i번(%s)으로 답하면 판정이 답을 따른다', async (choice, text, severity) => {
    const ws = await setup({ confirm: true });
    await runChecks(ws, { scope: { mode: 'whole' } });
    const q = (await loadQuestions(ws)).questions.find((x) => x.kind === 'gap' && x.raisedBy === 'timeline.travel-time')!;
    expect(q.options[choice - 1]).toBe(text);
    const out = await answerQuestions(ws, {
      userQuote: text,
      confirmText: `이렇게 기록할게요: ${text}. 맞나요?`,
      confirmQuote: '맞아요',
      entries: [{ questionId: q.id, interpretation: { action: 'answer', text, choice } }],
    });
    expect(out[0]!.status).toBe('recorded');
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    const travel = run.findings.filter((f) => f.checkId === 'timeline.travel-time');
    const cell = run.cells.find((c) => c.checkId === 'timeline.travel-time' && c.unit.id === 'ch:4/s:1')!;
    expect(cell.status).toBe('checked');
    if (severity) {
      expect(travel.map((f) => f.severity)).toEqual([severity]);
      expect(travel[0]!.why).toContain('넓혀 보지 않았어요');
    } else {
      expect(travel).toEqual([]);
      expect(cell.result).not.toMatch(/질문/);
    }
    // 답한 질문을 다시 열지 않는다
    const again = (await loadQuestions(ws)).questions.filter((x) => x.kind === 'gap' && x.raisedBy === 'timeline.travel-time');
    expect(again.filter((x) => x.status === 'open')).toEqual([]);
  });

  it('이동 시간 설정이 없으면 같은 길은 작품 전체에서 한 번만 묻는다', async () => {
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: { id?: string }[] };
    const res = await ingestObservations(ws, raw.observations.filter((o) => !o.id?.startsWith('F-route-')), 'test');
    expect(res.rejected).toEqual([]);
    await runChecks(ws, { scope: { mode: 'whole' } });
    const asks = (await loadQuestions(ws)).questions.filter((q) => q.kind === 'missing-setting' && q.raisedBy === 'timeline.travel-time');
    expect(asks.length).toBeGreaterThan(0);
    const texts = asks.map((q) => q.question);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('적용 대상과 자격이 글자만 다르면 위반 대신 질문하고, 작가 답으로 판정한다', async () => {
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: { id?: string; value?: string }[] };
    const obs = raw.observations.map((o) => (o.id === 'F-seah-blood' ? { ...o, value: '몰락한 달 왕조의 마지막 핏줄' } : o));
    const res = await ingestObservations(ws, obs, 'test');
    expect(res.rejected).toEqual([]);
    const first = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(first.findings.some((f) => f.checkId === 'rule.application-scope')).toBe(false);
    const file = await loadQuestions(ws);
    const asks = file.questions.filter((q) => q.raisedBy === 'rule.application-scope');
    expect(asks).toHaveLength(1);
    expect(asks[0]!.kind).toBe('fact-status');
    asks[0]!.status = 'answered';
    asks[0]!.answer = { text: '해당하지 않아요', choice: 2 };
    await saveQuestions(ws, file);
    const second = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(second.findings.some((f) => f.checkId === 'rule.application-scope')).toBe(true);
  });

  it.each([
    ['대가 기록 없음', [], true],
    // Windows 실사용: 추출이 대가를 사건 사실 대신 쓴 인물의 ‘<규칙> 사용 후 증상’으로 냈다(같은 화 뒤 장면)
    ['같은 화 뒤 문단, 인물 사실', [{ id: 'F-seah-after', axis: 'fact', subject: '이세아', predicate: '달빛 각인 사용 후 증상', value: '손끝의 한기', kind: '사실', evidence: [{ doc: '원고/4화.md', quote: '손끝에서 한기가 가시지 않았다.' }] }], false],
    ['다른 화의 인물 사실은 치른 대가가 아님', [{ id: 'F-seah-other', axis: 'fact', subject: '이세아', predicate: '달빛 각인 대가', value: '손끝이 시림', kind: '사실', evidence: [{ doc: '원고/1화.md', quote: '손끝이 시렸다.' }] }], true],
  ] as const)('규칙의 대가: %s', async (_label, extra, missing) => {
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: { id?: string }[] };
    const obs = [...raw.observations.filter((o) => o.id !== 'F-e4-cost'), ...extra];
    const res = await ingestObservations(ws, obs, 'test');
    expect(res.rejected).toEqual([]);
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    const cost = run.findings.filter((f) => f.checkId === 'rule.cost-missing');
    expect(cost.length > 0).toBe(missing);
    if (missing) expect(cost[0]!.chapter).toBe(4);
  });

  it.each([
    // Windows Google 문서 실사용: 추출이 1화 묘사를 규칙의 ‘대가=체온 저하’로 냈다
    ['원고에서 뽑은 규칙 사실은 설정이 아님', { doc: '원고/1화.md', quote: '손끝이 시렸다.' }, false],
    ['같은 설정 문장의 요약', { doc: '설정집/세계 규칙/달빛 각인.md', quote: '쓰고 나면 하룻밤 동안 몸의 열이 빠져나가 손끝이 시리다.' }, false],
    ['설정집의 다른 문장', { doc: '설정집/세계 규칙/달빛 각인.md', quote: '달 왕조의 유물과 문을 깨운다.' }, true],
  ] as const)('규칙 자기모순: %s', async (_label, evidence, contradiction) => {
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: unknown[] };
    const extra = { id: 'F-mark-cost-2', axis: 'fact', subject: '달빛 각인', predicate: '대가', value: '체온 저하', kind: '사실', evidence: [evidence] };
    const res = await ingestObservations(ws, [...raw.observations, extra], 'test');
    expect(res.rejected).toEqual([]);
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(run.findings.some((f) => f.checkId === 'rule.self-contradiction')).toBe(contradiction);
  });

  it('문체 지표는 작가가 확정한 견본만 기준으로 쓰고, 한 문단 견본으로 대사 비율을 말하지 않는다', async () => {
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: unknown[] };
    const samples = [
      { id: 'S-1', axis: 'styleSample', label: '물건 묘사', evidence: [{ doc: '원고/1화.md', quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }] },
      { id: 'S-2', axis: 'styleSample', label: '내력', evidence: [{ doc: '원고/1화.md', quote: '달의 성은 한때 달 왕조의 여름 궁전이었다.' }] },
    ];
    const res = await ingestObservations(ws, [...raw.observations, ...samples], 'test');
    expect(res.rejected).toEqual([]);
    const metricCells = async () => (await runChecks(ws, { scope: { mode: 'whole' } })).cells.filter((c) => c.checkId === 'style.metrics');
    // 후보 견본만 있으면 기준이 없다
    expect((await metricCells()).every((c) => c.reason === 'no-style-sample')).toBe(true);
    const ids = res.accepted.filter((a) => a.id === 'S-1' || a.id === 'S-2').map((a) => a.id);
    expect(ids).toHaveLength(2);
    await confirmObservations(ws, { ids, op: 'confirm', approval: { via: 'cli', evidence: {} } });
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    expect(run.cells.filter((c) => c.checkId === 'style.metrics').every((c) => c.status === 'checked')).toBe(true);
    expect(run.findings.filter((f) => f.checkId === 'style.metrics').some((f) => f.why.includes('대사 문단 비율'))).toBe(false);
  });

  it('판 검사는 인용 대조를 통과한 판단 영수증이 있어야 확인함이 된다', async () => {
    const ws = await setup({ confirm: true, widening: 2 });
    const first = await runChecks(ws, { scope: { mode: 'axis', target: '구조' } });
    const unit = { type: 'chapter' as const, id: 'ch:5' };
    expect(first.cells.find((c) => c.checkId === 'structure.hook' && c.unit.id === 'ch:5')!.reason).toBe('needs-model-judgment');
    const ctx = await buildContext(ws);
    await expect(
      submitJudgment(ws, { checkId: 'structure.hook', unit, verdict: 'pass', evidence: [{ doc: '원고/5화.md', quote: '원문에 없는 문장이다.' }], submittedBy: 'test' }, ctx),
    ).rejects.toThrow(/인용/);
    await submitJudgment(ws, { checkId: 'structure.hook', unit, verdict: 'pass', evidence: [{ doc: '원고/5화.md', quote: '철문 너머에서 아주 희미하게, 누군가 숨 쉬는 소리가 들려왔다.' }], submittedBy: 'test' }, ctx);
    const second = await runChecks(ws, { scope: { mode: 'axis', target: '구조' } });
    const cell = second.cells.find((c) => c.checkId === 'structure.hook' && c.unit.id === 'ch:5')!;
    expect(cell.status).toBe('checked');
    expect(cell.result).toContain('모델 판단');
    // 다른 화는 여전히 영수증 대기
    expect(second.cells.find((c) => c.checkId === 'structure.hook' && c.unit.id === 'ch:4')!.reason).toBe('needs-model-judgment');
  });

  it('판단 과제: 대기 칸마다 기준·읽을 원문 범위·제출 대상을 주고, 판단을 내면 과제에서 빠진다', async () => {
    const ws = await setup({ confirm: true, widening: 2 });
    const run = await runChecks(ws, { scope: { mode: 'whole' } });
    const pending = run.cells.filter((c) => c.reason === 'needs-model-judgment');
    let list = listJudgmentTasks(await buildContext(ws));
    // nh_check의 판단 대기 칸과 과제가 1:1
    expect(list.total).toBe(pending.length);
    expect(list.tasks.map((t) => `${t.checkId}|${t.unit.id}`).sort()).toEqual(pending.map((c) => `${c.checkId}|${c.unit.id}`).sort());
    for (const t of list.tasks) {
      expect(t.rubric.question).toBeTruthy();
      expect(t.read.length).toBeGreaterThan(0);
      expect(t.severityCap).toBe('주의');
    }
    const hook5 = list.tasks.find((t) => t.checkId === 'structure.hook' && t.unit.id === 'ch:5')!;
    expect(hook5.chapter).toBe(5);
    expect(hook5.read[0]!.doc).toBe('원고/5화.md');
    expect(hook5.read[0]!.fromParagraph).toBeGreaterThan(1);
    expect(list.tasks.filter((t) => t.checkId === 'style.spelling').map((t) => t.read[0]!.doc)).toEqual(['원고/1화.md', '원고/2화.md', '원고/3화.md', '원고/4화.md', '원고/5화.md']);
    const pov = list.tasks.find((t) => t.checkId === 'knowledge.pov-leak');
    if (pov) expect(pov.read[0]!.toParagraph).toBeGreaterThanOrEqual(pov.read[0]!.fromParagraph!);
    // 판단 묶음(묶음 하나 = 서브에이전트 하나): 화 범위 최대 3화·약 6000자, 맞춤법은 따로, 책 전체 하나도 칸마다 하나도 아니다
    expect(list.groups.map((g) => [g.label, g.count])).toEqual([['1~3화', 10], ['4~5화', 7], ['1~3화 맞춤법', 3], ['4~5화 맞춤법', 2]]);
    expect(list.groups.reduce((a, g) => a + g.count, 0)).toBe(list.total);
    expect(list.agents).toBe(list.groups.length);
    expect(list.agents).toBeGreaterThan(1);
    expect(list.agents).toBeLessThan(list.total / 2);
    expect(list.waves).toBe(Math.ceil(list.groups.length / list.maxParallel));
    // 호스트 동시 실행 한도: 묶음은 그대로, 차례만 그 수로 나뉜다
    const narrow = listJudgmentTasks(await buildContext(ws), { maxParallel: 3 });
    expect(narrow.maxParallel).toBe(3);
    expect(narrow.groups.map((g) => g.group)).toEqual(list.groups.map((g) => g.group));
    expect(narrow.groups.map((g) => g.wave)).toEqual([1, 1, 1, 2]);
    expect(narrow.waves).toBe(2);
    for (const g of list.groups) {
      const ts = list.tasks.filter((t) => t.group === g.group);
      expect(ts).toHaveLength(g.count);
      expect(ts.every((t) => (t.checkId === 'style.spelling') === (g.kind === 'spelling'))).toBe(true);
      if (g.kind === 'other') {
        expect(ts.every((t) => t.chapter === undefined)).toBe(true);
        continue;
      }
      expect(g.chapters!.to - g.chapters!.from).toBeLessThan(3);
      expect(ts.every((t) => t.chapter! >= g.chapters!.from && t.chapter! <= g.chapters!.to)).toBe(true);
      if (g.chapters!.from !== g.chapters!.to) expect(g.chars).toBeLessThanOrEqual(6000);
    }
    for (const kind of ['chapters', 'spelling'] as const) {
      const rs = list.groups.filter((g) => g.kind === kind).map((g) => g.chapters!);
      for (let i = 1; i < rs.length; i++) expect(rs[i]!.from).toBeGreaterThan(rs[i - 1]!.to);
    }
    // 같은 묶음의 과제는 이어서 나온다
    const order = list.tasks.map((t) => t.group).filter((g, i, a) => i === 0 || a[i - 1] !== g);
    expect(order).toEqual(list.groups.map((g) => g.group));
    expect(listJudgmentTasks(await buildContext(ws), { chapters: [5, 5] }).tasks.every((t) => t.chapter === 5)).toBe(true);

    await submitJudgment(ws, { checkId: 'structure.hook', unit: hook5.unit, verdict: 'pass', evidence: [{ doc: '원고/5화.md', quote: '철문 너머에서 아주 희미하게, 누군가 숨 쉬는 소리가 들려왔다.' }], submittedBy: 'test' }, await buildContext(ws));
    list = listJudgmentTasks(await buildContext(ws));
    expect(list.total).toBe(pending.length - 1);
    expect(list.tasks.some((t) => t.checkId === 'structure.hook' && t.unit.id === 'ch:5')).toBe(false);
    // 영수증은 보존 대상 경로에 남는다
    expect(DURABLE_STATE_PATHS).toContain('.nh/receipts/judgments.json');
    await fs.access(path.join(dir!, '.nh', 'receipts', 'judgments.json'));
  });

  it('맞춤법은 AI 판단 칸: 오류 후보마다 검증된 인용 + 고침 제안, 가짜 인용이 하나라도 있으면 전체 거절, 등급은 주의를 넘지 않는다', async () => {
    const ws = await setup({ confirm: true, widening: 2 });
    const first = await runChecks(ws, { scope: { mode: 'axis', target: '문체' } });
    expect(first.cells.filter((c) => c.checkId === 'style.spelling').every((c) => c.reason === 'needs-model-judgment')).toBe(true);
    const unit = { type: 'chapter' as const, id: 'ch:2' };
    const real1 = '쇠로 된 자물쇠에는 열쇠 구멍이 없었다.';
    const real2 = '리안은 책장 뒤로 몸을 숨겼다.';
    // 인용 없는 지적은 없다: 항목 하나의 인용이 가짜면 판단 전체를 받지 않는다.
    await expect(submitJudgment(ws, {
      checkId: 'style.spelling', unit, verdict: 'finding', evidence: [{ doc: '원고/2화.md', quote: real1 }], submittedBy: 'test',
      findings: [
        { evidence: [{ doc: '원고/2화.md', quote: real1 }], why: '띄어쓰기', suggestion: '쇠로된' },
        { evidence: [{ doc: '원고/2화.md', quote: '원문에 없는 문장이에요.' }], why: '맞춤법' },
      ],
    }, await buildContext(ws))).rejects.toThrow(/인용/);
    await expect(fs.access(path.join(dir!, '.nh', 'receipts', 'judgments.json'))).rejects.toThrow();

    const j = await submitJudgment(ws, {
      checkId: 'style.spelling', unit, verdict: 'finding', evidence: [{ doc: '원고/2화.md', quote: real1 }], submittedBy: 'test',
      findings: [
        { evidence: [{ doc: '원고/2화.md', quote: real1 }], why: '예시 판단 1', suggestion: '쇠로된' },
        { evidence: [{ doc: '원고/2화.md', quote: real2 }], why: '예시 판단 2', suggestion: '책장뒤로', severity: '주의' },
      ],
    }, await buildContext(ws));
    expect(j.items).toHaveLength(2);
    const second = await runChecks(ws, { scope: { mode: 'axis', target: '문체' } });
    const cell = second.cells.find((c) => c.checkId === 'style.spelling' && c.unit.id === 'ch:2')!;
    expect(cell.status).toBe('checked');
    const fs2 = second.findings.filter((f) => f.checkId === 'style.spelling');
    expect(fs2.map((f) => [f.severity, f.evidence[0]!.quote, f.fixOptions[0]])).toEqual([
      ['주의', real2, '‘책장뒤로’(으)로 고치기'],
      ['참고', real1, '‘쇠로된’(으)로 고치기'],
    ]);
    expect(fs2.every((f) => f.chapter === 2)).toBe(true);

    // 오래된 영수증에 오류 등급이 있어도 판단 지적은 주의로 낙추어 보인다.
    const file = path.join(dir!, '.nh', 'receipts', 'judgments.json');
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { judgments: { severity?: string; items?: unknown }[] };
    stored.judgments[0]!.severity = '오류';
    delete stored.judgments[0]!.items;
    await fs.writeFile(file, JSON.stringify(stored));
    const third = await runChecks(ws, { scope: { mode: 'axis', target: '문체' } });
    expect(third.findings.filter((f) => f.checkId === 'style.spelling').map((f) => f.severity)).toEqual(['주의']);
    expect(capJudgmentSeverity('오류')).toBe('주의');
    expect(capJudgmentSeverity('참고')).toBe('참고');
  });
});
