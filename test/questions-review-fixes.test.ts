import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { putGdocsDoc, readSource, scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { readDecisions } from '../src/core/ledger.js';
import { makeLocator, verifyQuote } from '../src/core/locator.js';
import { loadQuestions } from '../src/core/questions-file.js';
import { fromPosixRel } from '../src/core/paths.js';
import { sha256 } from '../src/core/hash.js';
import type { Locator } from '../src/core/types.js';
import { raiseQuestions, type QuestionDraft } from '../src/questions/raise.js';
import { answerQuestions, dismissQuestion } from '../src/questions/answer.js';
import { ackReflection, applyReflections, previewReflections } from '../src/questions/reflect.js';
import { assertReflectablePath, isReflectableDoc } from '../src/questions/common.js';
import { recordTurn } from '../src/hooks/turns.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

let dir: string;
let ws: Workspace;

const CONFIRM = '이렇게 기록할게요: … 맞나요?';
const KEY_QUOTE = '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.';
const NOISE_QUOTE = '그때 복도 끝에서 무언가 깨지는 소리가 났다.';

async function loc(w: Workspace, doc: string, quote: string): Promise<Locator> {
  const src = await readSource(w, doc);
  const v = verifyQuote(src.text, quote);
  if (!v.ok) throw new Error(`quote not found: ${quote}`);
  return makeLocator({ doc, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v });
}

async function localSetup(opts: { dropPlotDoc?: boolean } = {}): Promise<string[]> {
  dir = await copyFixture();
  if (opts.dropPlotDoc) await fs.rm(path.join(dir, '줄거리', '복선.md'));
  ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  const res = await ingestObservations(ws, [
    { axis: 'promise', label: '은빛 열쇠', state: 'active', plantedIn: { doc: '원고/1화.md', quote: KEY_QUOTE }, evidence: [{ doc: '원고/1화.md', quote: KEY_QUOTE }] },
    { axis: 'promise', label: '깨지는 소리', state: 'active', plantedIn: { doc: '원고/1화.md', quote: NOISE_QUOTE }, evidence: [{ doc: '원고/1화.md', quote: NOISE_QUOTE }] },
  ], 'test');
  expect(res.rejected).toEqual([]);
  return res.accepted.map((a) => a.id);
}

async function payoff(promiseId: string, quote = KEY_QUOTE, doc = '원고/1화.md'): Promise<QuestionDraft> {
  return {
    kind: 'payoff-plan',
    target: { entity: promiseId },
    question: '이 복선은 언제쯤 회수할 계획인가요?',
    options: ['추천대로', '다른 화', '아직 모름', '미끼'],
    reason: '회수 계획이 없어요.',
    raisedBy: 'promise.no-payoff-plan',
    evidence: [await loc(ws, doc, quote)],
  };
}

async function answerUnknown(questionId: string, reflect?: { doc: string }) {
  return answerQuestions(ws, {
    userQuote: '아직 몰라',
    confirmText: CONFIRM,
    entries: [{ questionId, interpretation: { action: 'answer', text: '아직 모름', plan: 'unknown', choice: 3, ...(reflect ? { reflect } : {}) } }],
  });
}

async function manuscripts(): Promise<string[]> {
  const out: string[] = [];
  for (let i = 1; i <= 5; i++) out.push(sha256(await fs.readFile(path.join(dir, '원고', `${i}화.md`))));
  return out;
}

afterEach(async () => {
  if (dir) await rmTmp(dir);
});

describe('반영 대상 경로 안전(링크·구분자)', () => {
  it('설정집 아래 링크 폴더가 원고를 가리키면 미리보기·반영 모두 거부하고 원고는 그대로', async () => {
    const ids = await localSetup();
    await fs.symlink(path.join(dir, '원고'), path.join(dir, '설정집', '링크'), 'dir');
    const [q] = (await raiseQuestions(ws, [await payoff(ids[0]!)])).raised;
    const out = await answerUnknown(q!.id, { doc: '설정집/링크/1화.md' });
    expect(out[0]!.status).toBe('recorded');
    const before = await manuscripts();
    const [plan] = await previewReflections(ws, { questionIds: [q!.id] });
    expect(plan!.state).toBe('needs-target');
    expect(plan!.message).toMatch(/다른 곳으로 이어진/);
    expect(plan!.message).not.toMatch(/원고\//);
    const res = await applyReflections(ws, [{ questionId: q!.id, previewHash: 'forged' }]);
    expect(res.outcomes[0]!.status).toBe('error');
    expect(res.written).toEqual([]);
    expect(await manuscripts()).toEqual(before);
  });

  it('링크 파일(설정집 안 파일이 원고 파일을 가리킴)도 거부한다', async () => {
    await localSetup();
    await fs.symlink(path.join(dir, '원고', '1화.md'), path.join(dir, '설정집', '가짜.md'));
    await expect(assertReflectablePath(dir, '설정집/가짜.md')).rejects.toThrow(/다른 곳으로 이어진/);
    await expect(assertReflectablePath(dir, '설정집/인물/강도윤.md')).resolves.toBe(path.join(dir, '설정집', '인물', '강도윤.md'));
    // 아직 없는 문서(새로 만들 곳)는 통과
    await expect(assertReflectablePath(dir, '줄거리/새 문서.md')).resolves.toBe(path.join(dir, '줄거리', '새 문서.md'));
  });

  it("윈도우 구분자('\\\\')로 원고를 가리키는 경로는 거부한다", async () => {
    expect(isReflectableDoc('설정집\\..\\원고\\1화.md')).toBe(false);
    expect(isReflectableDoc('설정집/../원고/1화.md')).toBe(false);
    expect(isReflectableDoc('원고/1화.md')).toBe(false);
    expect(isReflectableDoc('설정집\\인물\\강도윤.md')).toBe(true);
    expect(() => fromPosixRel('/w', '설정집/..\\원고/1화.md')).toThrow(/잘못된 상대경로/);
    expect(() => fromPosixRel('/w', 'C:\\x')).toThrow(/잘못된 상대경로/);
    await expect(assertReflectablePath('/w', '설정집\\..\\원고\\1화.md')).rejects.toThrow(/설정집이나 줄거리/);
  });
});

describe('근거가 바뀐 질문(stale)', () => {
  it('질문을 보여 준 뒤 근거 문서가 바뀌면 답을 기록하지 않는다', async () => {
    const ids = await localSetup();
    const [q] = (await raiseQuestions(ws, [await payoff(ids[0]!)])).raised;
    await fs.appendFile(path.join(dir, '원고', '1화.md'), '\n덧붙인 문장.\n');
    const out = await answerUnknown(q!.id);
    expect(out[0]!.status).toBe('stale');
    expect(out[0]!.message).toMatch(/'1화'/);
    expect(out[0]!.message).not.toMatch(/원고\//);
    expect((await readDecisions(ws)).filter((d) => d.op === 'answer')).toHaveLength(0);
    expect((await loadQuestions(ws)).questions[0]!.status).toBe('open');
  });

  it('답한 뒤 근거 문서가 바뀌면 반영하지 않고 질문을 다시 보여 달라고 한다', async () => {
    const ids = await localSetup();
    const [q] = (await raiseQuestions(ws, [await payoff(ids[0]!)])).raised;
    expect((await answerUnknown(q!.id))[0]!.status).toBe('recorded');
    const plotBefore = await fs.readFile(path.join(dir, '줄거리', '복선.md'));
    await fs.appendFile(path.join(dir, '원고', '1화.md'), '\n덧붙인 문장.\n');
    const [plan] = await previewReflections(ws);
    expect(plan!.state).toBe('stale');
    expect(plan!.message).toMatch(/질문을 다시 보여/);
    const res = await applyReflections(ws, [{ questionId: q!.id, previewHash: 'x' }]);
    expect(res.outcomes[0]!.status).toBe('stale');
    expect(await fs.readFile(path.join(dir, '줄거리', '복선.md'))).toEqual(plotBefore);
  });

  it('회상 질문에 선택지 없이 말로만 답하면 되묻는다', async () => {
    await localSetup();
    const [q] = (await raiseQuestions(ws, [{
      kind: 'flashback', target: { locator: await loc(ws, '원고/5화.md', '하준이 리안의 어깨를 두드리며 말했다.') },
      question: '5화 하준 장면은 회상인가요?', options: ['회상', '꿈·환영', '현재(살아 있음)'], reason: '', raisedBy: 'timeline.flashback-marker',
    }])).raised;
    const out = await answerQuestions(ws, { userQuote: '현재 장면이야', confirmText: CONFIRM, entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '현재 장면' } }] });
    expect(out[0]!.status).toBe('clarify');
    expect(out[0]!.message).toMatch(/회상 \/ 꿈·환영 \/ 현재\(살아 있음\) 중에서 골라/);
    expect((await readDecisions(ws)).filter((d) => d.op === 'answer')).toHaveLength(0);
  });
});

describe('없는 문서에 여러 답을 한 번에 적기', () => {
  it('복선 문서가 없을 때 두 복선 답은 각자 제목 아래에 들어가고, 미리보기 묶음 그대로 쓴다', async () => {
    const ids = await localSetup({ dropPlotDoc: true });
    const [key, noise] = [ids[0]!, ids[1]!];
    const r = await raiseQuestions(ws, [await payoff(key), await payoff(noise, NOISE_QUOTE)]);
    const [a, b] = r.raised;
    for (const q of [a!, b!]) expect((await answerUnknown(q.id))[0]!.status).toBe('recorded');
    const plans = await previewReflections(ws);
    expect(plans.map((p) => p.state)).toEqual(['create-doc', 'create-doc']);
    expect(plans[0]!.previewHash).toBe(plans[1]!.previewHash);
    const added = plans[0]!.batch!.added;
    expect(added[0]).toBe('# 복선');
    expect(added.filter((l) => l.startsWith('## '))).toEqual(['## 은빛 열쇠', '## 깨지는 소리']);

    // 묶음 중 하나만 승인하면 쓰지 않는다(미리보기와 달라짐).
    const partial = await applyReflections(ws, [{ questionId: a!.id, previewHash: plans[0]!.previewHash! }]);
    expect(partial.outcomes[0]!.status).toBe('error');
    await expect(fs.access(path.join(dir, '줄거리', '복선.md'))).rejects.toThrow();

    const res = await applyReflections(ws, plans.map((p) => ({ questionId: p.questionId, previewHash: p.previewHash! })));
    expect(res.outcomes.map((o) => o.status)).toEqual(['reflected', 'reflected']);
    const lines = (await fs.readFile(path.join(dir, '줄거리', '복선.md'), 'utf8')).split('\n');
    expect(lines.filter((l) => l.trim() !== '')).toEqual(added.filter((l) => l.trim() !== ''));
    const k = lines.indexOf('## 은빛 열쇠');
    const n = lines.indexOf('## 깨지는 소리');
    expect(lines[k + 1]).toMatch(/^- 회수 계획: 아직 모름/);
    expect(lines[n + 1]).toMatch(/^- 회수 계획: 아직 모름/);
    expect(lines[k + 1]).not.toBe(lines[n + 1]); // 앵커가 다르다
  });
});

describe('gdocs 반영(대상 문서·대기 계획·완료 확인)', () => {
  async function gdocsSetup(): Promise<{ qid: string; plot: string }> {
    dir = await makeTmp('구글 작품');
    ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'home' })).workspace;
    const plot = '# 복선\n\n## 은빛 열쇠\n### 어떻게 풀 생각인지\n### 진전된 곳\n- 4화: 석판의 구멍에 맞지 않는다.\n';
    await putGdocsDoc(ws, { fileId: 'f-plot', revisionId: 'r1', title: '복선', kind: '줄거리', text: plot });
    await putGdocsDoc(ws, { fileId: 'f-ch1', revisionId: 'r1', title: '1화', kind: '원고', text: `${KEY_QUOTE}\n`, chapterNo: 1 });
    await putGdocsDoc(ws, { fileId: 'f-n1', revisionId: 'r1', title: '노트', kind: '줄거리', text: '# 노트\n' });
    await putGdocsDoc(ws, { fileId: 'f-n2', revisionId: 'r1', title: '노트', kind: '설정집', text: '# 노트\n' });
    const res = await ingestObservations(ws, [{
      axis: 'promise', label: '은빛 열쇠', state: 'active',
      plantedIn: { doc: 'gdocs:f-ch1', quote: KEY_QUOTE }, evidence: [{ doc: 'gdocs:f-ch1', quote: KEY_QUOTE }],
    }], 'test');
    const [q] = (await raiseQuestions(ws, [await payoff(res.accepted[0]!.id, KEY_QUOTE, 'gdocs:f-ch1')])).raised;
    return { qid: q!.id, plot };
  }

  it('원고 Google 문서(id·제목)나 같은 이름이 여럿인 문서로는 편집 계획을 만들지 않는다', async () => {
    const { qid } = await gdocsSetup();
    for (const [doc, msg] of [['gdocs:f-ch1', /설정집이나 줄거리 문서가 아니라/], ['1화', /설정집이나 줄거리 문서가 아니라/], ['노트', /여러 개예요/]] as const) {
      const out = await answerQuestions(ws, {
        userQuote: '아직 몰라', confirmText: CONFIRM,
        entries: [{ questionId: qid, interpretation: { action: 'answer', text: '아직 모름', plan: 'unknown', choice: 3, reflect: { doc } } }],
      });
      expect(out[0]!.status).toBe('recorded');
      const [plan] = await previewReflections(ws, { questionIds: [qid] });
      expect(plan!.state).toBe('needs-target');
      expect(plan!.message).toMatch(msg);
      expect(plan!.gdocs).toBeUndefined();
    }
  });

  it('대기 중인 계획은 다른 세션에서도 그대로 받고, 판본이 바뀌면 다시 계획한다. 완료 확인은 문장이 들어간 판본에서만', async () => {
    const { qid, plot } = await gdocsSetup();
    await answerUnknown(qid);
    const [plan] = await previewReflections(ws);
    const r = await applyReflections(ws, [{ questionId: qid, previewHash: plan!.previewHash! }]);
    expect(r.outcomes[0]!.status).toBe('pending');

    // 다른 세션: 기본 미리보기·반영 모두 저장된 계획을 돌려준다.
    const [again] = await previewReflections(ws);
    expect(again!.state).toBe('pending');
    expect(again!.gdocs).toEqual(plan!.gdocs);
    const r2 = await applyReflections(ws, [{ questionId: qid }]);
    expect(r2.outcomes[0]!.status).toBe('pending');
    expect(r2.outcomes[0]!.gdocs).toEqual(plan!.gdocs);

    // 알려 준 판본 본문이 아직 없으면 확인할 수 없음(대기 유지).
    const unknown = await ackReflection(ws, { questionId: qid, revisionId: 'r9' });
    expect(unknown.result).toBe('cache-unavailable');
    expect(unknown.verified).toBe(false);
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('Docs에 반영 대기');

    // 다른 편집으로 판본이 바뀜(문장은 안 들어감) → 확인 실패, 대기 유지 → 미리보기는 새 판본으로 다시 계획
    const other = plot.replace('- 4화', '- 3화: 처음 본다.\n- 4화');
    await putGdocsDoc(ws, { fileId: 'f-plot', revisionId: 'r2', title: '복선', kind: '줄거리', text: other });
    const miss = await ackReflection(ws, { questionId: qid, revisionId: 'r2' });
    expect(miss.result).toBe('not-found');
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('Docs에 반영 대기');
    const [replan] = await previewReflections(ws);
    expect(replan!.state).toBe('gdocs-plan');
    expect(replan!.gdocs!.requiredRevisionId).toBe('r2');
    expect(replan!.message).toMatch(/다시 만들었어요/);
    const r3 = await applyReflections(ws, [{ questionId: qid, previewHash: replan!.previewHash! }]);
    expect(r3.outcomes[0]!.status).toBe('pending');
    expect((await loadQuestions(ws)).questions[0]!.reflectionPending!.requiredRevisionId).toBe('r2');

    // 적용한 판본을 등록하면 확인됨
    const applied = other.replace('### 어떻게 풀 생각인지\n', `### 어떻게 풀 생각인지\n${replan!.gdocs!.insertText}`);
    await putGdocsDoc(ws, { fileId: 'f-plot', revisionId: 'r3', title: '복선', kind: '줄거리', text: applied });
    const ok = await ackReflection(ws, { questionId: qid, revisionId: 'r3' });
    expect(ok.result).toBe('verified');
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('반영됨');
  });
});

describe('질문 닫기 증거', () => {
  it('묻지 마·다시 물어봐는 작가 말을 턴 기록과 대조해 원장에 남긴다', async () => {
    const ids = await localSetup();
    const [q] = (await raiseQuestions(ws, [await payoff(ids[0]!)])).raised;
    await recordTurn(ws, { prompt: '그 열쇠 질문은 묻지 마', turnId: 'turn-d' });
    const res = await dismissQuestion(ws, { questionId: q!.id, userQuote: '묻지 마' });
    expect(res.question.status).toBe('dismissed');
    const d = (await readDecisions(ws)).at(-1)!;
    expect(d.id).toBe(res.decisionId);
    expect(d.op).toBe('answer');
    expect(d.payload).toMatchObject({ questionId: q!.id, action: 'dismiss' });
    expect(d.approval.via).toBe('hook-turn');
    await expect(dismissQuestion(ws, { questionId: q!.id, userQuote: ' ' })).rejects.toThrow(/원문/);
    const undo = await dismissQuestion(ws, { questionId: q!.id, undo: true, userQuote: '다시 물어봐' });
    expect(undo.question.status).toBe('open');
    const u = (await readDecisions(ws)).at(-1)!;
    expect(u.payload).toMatchObject({ action: 'reopen' });
    expect(u.approval.via).toBe('mcp-approval');
  });
});
