import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { buildIndex } from '../src/core/index-build.js';
import { confirmObservations, recordDecision } from '../src/core/ledger.js';
import { loadQuestions, saveQuestions } from '../src/core/questions-file.js';
import { buildContext } from '../src/checks/context.js';
import { runChecks } from '../src/checks/engine.js';
import { submitJudgment } from '../src/checks/judgments.js';
import { answerQuestions } from '../src/questions/answer.js';
import { nextBundles } from '../src/questions/bundle.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createToolContext } from '../src/mcp/context.js';
import { register as registerObservations } from '../src/mcp/tools/observations.js';
import { buildViewModel, relativeTimeline, renderDashboard, renderVisualizeFragment, timelineMermaid } from '../src/render/index.js';
import { copyFixture, rmTmp } from './helpers.js';

const OBS_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'dalui-seong.observations.json');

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
});
