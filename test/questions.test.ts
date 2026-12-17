import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { putGdocsDoc, readSource, scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { confirmObservations, readDecisions } from '../src/core/ledger.js';
import { computeIndex } from '../src/core/index-build.js';
import { makeLocator, verifyQuote } from '../src/core/locator.js';
import { loadQuestions } from '../src/core/questions-file.js';
import { sha256 } from '../src/core/hash.js';
import type { Locator, Question } from '../src/core/types.js';
import { raiseQuestions, expireQuestions, type QuestionDraft } from '../src/questions/raise.js';
import { answerQuestions, deferQuestion, dismissQuestion } from '../src/questions/answer.js';
import { detectExternalChanges } from '../src/core/external.js';
import { applyReflections, previewReflections, ackReflection, checkReflections, unreflectRestored } from '../src/questions/reflect.js';
import { checkpointAuthorFiles, listHistory, previewRestore, restoreOp } from '../src/core/history/index.js';
import {
  capSeverityForDraft,
  loadWorkSettings,
  recommendSettings,
  submitRecommendation,
} from '../src/questions/settings.js';
import { raiseTimingQuestions } from '../src/questions/timing.js';
import { nextBundles } from '../src/questions/bundle.js';
import { recordTurn } from '../src/hooks/turns.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

let dir: string;
let ws: Workspace;
let ids: Record<string, string>;

async function loc(w: Workspace, doc: string, quote: string): Promise<Locator> {
  const src = await readSource(w, doc);
  const v = verifyQuote(src.text, quote);
  if (!v.ok) throw new Error(`quote not found: ${quote}`);
  return makeLocator({ doc, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v });
}

const OBS = [
  {
    axis: 'promise', label: '은빛 열쇠', state: 'active',
    plantedIn: { doc: '원고/1화.md', quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' },
    evidence: [{ doc: '원고/1화.md', quote: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.' }],
  },
  {
    axis: 'arc', label: '1부 각성', chapters: { from: 1, to: 5 },
    turningPoints: [{ label: '각성', chapter: 1 }, { label: '하준의 죽음', chapter: 3 }, { label: '철문', chapter: 5 }],
    evidence: [{ doc: '줄거리/아크/1부 각성.md', quote: '# 1부 각성 (1~5화)' }],
  },
  { axis: 'entity', entityType: 'character', name: '강도윤', evidence: [{ doc: '설정집/인물/강도윤.md', quote: '도윤. 별칭: 단장(은월기사단 단장).' }] },
];

async function setup(mode: 'local-plain' | 'local-git' = 'local-plain'): Promise<void> {
  dir = await copyFixture();
  if (mode === 'local-git') {
    const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
    g('init', '-q');
    g('config', 'user.name', 'tester');
    g('config', 'user.email', 'tester@example.com');
  }
  ws = (await initWorkspace(dir, { mode, title: '달의 성' })).workspace;
  await scanSources(ws);
  const res = await ingestObservations(ws, OBS, 'test');
  expect(res.rejected).toEqual([]);
  ids = Object.fromEntries(res.accepted.map((a) => [a.axis, a.id]));
}

async function payoffDraft(extra: Locator[] = []): Promise<QuestionDraft> {
  return {
    kind: 'payoff-plan',
    target: { entity: ids.promise! },
    question: "세아의 '은빛 열쇠'(1화)는 언제쯤 회수할 계획인가요?",
    options: ['추천대로', '다른 화(직접 입력)', '아직 모름', '회수 안 함(미끼)'],
    reason: '회수 계획이 문서 어디에도 없어요.',
    raisedBy: 'promise.no-payoff-plan',
    evidence: [await loc(ws, '원고/1화.md', '"세아야, 언젠가 이 열쇠가 맞는 문을 찾게 될 거란다. 그 문을 열지 말지는 네가 정하렴."'), ...extra],
  };
}

const CONFIRM = '이렇게 기록할게요: … 맞나요?';

async function manuscriptHashes(): Promise<string[]> {
  const out: string[] = [];
  for (let i = 1; i <= 5; i++) out.push(sha256(await fs.readFile(path.join(dir, '원고', `${i}화.md`))));
  return out;
}

afterEach(async () => {
  if (dir) await rmTmp(dir);
});

describe('질문 수명(raise·dedup·재질문·만료)', () => {
  beforeEach(() => setup());

  it('T1: 회수 계획 없는 복선은 검수 3회에도 질문 1개, 채팅 대상(raised)은 첫 회만', async () => {
    const r1 = await raiseQuestions(ws, [await payoffDraft()]);
    const r2 = await raiseQuestions(ws, [await payoffDraft()]);
    const r3 = await raiseQuestions(ws, [await payoffDraft()]);
    expect(r1.raised).toHaveLength(1);
    expect(r2.raised).toHaveLength(0);
    expect(r3.merged).toHaveLength(1);
    const file = await loadQuestions(ws);
    expect(file.questions).toHaveLength(1);
    expect(file.questions[0]!.displayNo).toBe(1);
    expect(file.questions[0]!.dedupKey).toBe(`payoff-plan|entity:${ids.promise}`);
  });

  it('T2: 보류는 resurfaceAt 화가 되거나 새 근거가 생기면 다시 열린다', async () => {
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await expect(deferQuestion(ws, { questionId: q!.id, resurfaceAt: 5 })).rejects.toThrow(/5화\) 뒤/);
    const d = await deferQuestion(ws, { questionId: q!.displayNo!, resurfaceAt: 7 });
    expect(d.message).toMatch(/7화쯤 다시 물을게요/);
    // 같은 근거 재추출: 보류 유지
    const same = await raiseQuestions(ws, [await payoffDraft()]);
    expect(same.raised).toHaveLength(0);
    expect((await loadQuestions(ws)).questions[0]!.status).toBe('deferred');
    // 7화 원고가 생기면 재부상
    await fs.writeFile(path.join(dir, '원고', '6화.md'), '# 6화\n\n바람이 불었다.\n');
    await fs.writeFile(path.join(dir, '원고', '7화.md'), '# 7화\n\n세아는 다시 열쇠를 꺼냈다.\n');
    await scanSources(ws);
    const exp = await expireQuestions(ws);
    expect(exp.resurfaced.map((x) => x.id)).toEqual([q!.id]);
    expect((await loadQuestions(ws)).questions[0]!.status).toBe('open');
  });

  it('T2: 다시 물을 화 전이라도 대상에 새 근거가 생기면 즉시 재부상', async () => {
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await deferQuestion(ws, { questionId: q!.id, resurfaceAt: 9 });
    const extra = await loc(ws, '원고/5화.md', '세아는 열쇠를 구멍에 밀어 넣었다.');
    const r = await raiseQuestions(ws, [await payoffDraft([extra])]);
    expect(r.resurfaced.map((x) => x.id)).toEqual([q!.id]);
    expect((await loadQuestions(ws)).questions[0]!.status).toBe('open');
  });

  it('T7: 기각한 질문은 다시 묻지 않고, 새 인용이 생기면 새 질문 1회', async () => {
    const identity = async (extra: Locator[] = []): Promise<QuestionDraft> => ({
      kind: 'identity',
      target: { entity: ids.entity! },
      question: "3화 '단장'과 5화 '단장'은 같은 사람(강도윤)인가요?",
      options: ['같음', '다름'],
      reason: "'단장'이 두 사람을 가리킬 수 있어요.",
      raisedBy: 'entity.alias-collision',
      evidence: [await loc(ws, '원고/3화.md', '단장이 고개를 끄덕이자 사내들이 흩어졌다.'), ...extra],
    });
    const [q] = (await raiseQuestions(ws, [await identity()])).raised;
    await dismissQuestion(ws, { questionId: q!.id, userQuote: '그거 묻지 마' });
    for (let i = 0; i < 5; i++) {
      const r = await raiseQuestions(ws, [await identity()]);
      expect(r.raised).toHaveLength(0);
      expect(r.suppressed).toHaveLength(1);
    }
    const r = await raiseQuestions(ws, [await identity([await loc(ws, '원고/5화.md', '단장은 편지를 읽고 나서 한동안 말이 없었다.')])]);
    expect(r.raised).toHaveLength(1);
    expect(r.raised[0]!.id).not.toBe(q!.id);
    expect(r.raised[0]!.displayNo).toBe(2);
    // undo
    const again = await raiseQuestions(ws, [await identity([await loc(ws, '원고/5화.md', '단장은 편지를 읽고 나서 한동안 말이 없었다.')])]);
    expect(again.raised).toHaveLength(0);
    const u = await dismissQuestion(ws, { questionId: q!.id, undo: true, userQuote: '질문 1번 다시 물어봐' });
    expect(u.question.status).toBe('open');
  });

  it('T8: 대상 인용이 사라지면 열린 질문은 dismissed(evidence-removed)', async () => {
    const target = await loc(ws, '원고/5화.md', '하준이 리안의 어깨를 두드리며 말했다.');
    const [q] = (await raiseQuestions(ws, [{
      kind: 'flashback',
      target: { locator: target },
      question: '5화 하준 장면은 회상인가요?',
      options: ['회상', '꿈·환영', '현재(살아 있음)'],
      reason: '3화에서 숨졌어요.',
      raisedBy: 'timeline.flashback-marker',
      evidence: [await loc(ws, '원고/3화.md', '하준의 숨이 멎었다.')],
    }])).raised;
    // 위치만 바뀐 경우: locator 갱신, 질문 유지
    const p5 = path.join(dir, '원고', '5화.md');
    const orig = await fs.readFile(p5, 'utf8');
    await fs.writeFile(p5, `새로 넣은 첫 문단.\n\n${orig}`);
    const moved = await expireQuestions(ws);
    expect(moved.expired).toHaveLength(0);
    expect(moved.relocated).toBeGreaterThan(0);
    // 인용 삭제
    await fs.writeFile(p5, orig.replace('하준이 리안의 어깨를 두드리며 말했다.', '리안은 혼자 검을 휘둘렀다.'));
    const exp = await expireQuestions(ws);
    expect(exp.expired.map((x) => x.id)).toEqual([q!.id]);
    const saved = (await loadQuestions(ws)).questions[0]!;
    expect(saved.status).toBe('dismissed');
    expect(saved.closedBy).toBe('evidence-removed');
    // 근거가 다시 생기면 새 질문
    await fs.writeFile(p5, orig);
    const again = await raiseQuestions(ws, [{
      kind: 'flashback', target: { locator: await loc(ws, '원고/5화.md', '하준이 리안의 어깨를 두드리며 말했다.') },
      question: '5화 하준 장면은 회상인가요?', options: ['회상', '꿈·환영', '현재(살아 있음)'], reason: '', raisedBy: 'timeline.flashback-marker',
    }]);
    expect(again.raised).toHaveLength(1);
  });
});

describe('답 기록과 문서 반영', () => {
  it('승인 정직성: 작가 입력 턴과 대조된 발화가 있으면 hook-turn(관찰됨), 질문 전 턴은 증거가 아니다', async () => {
    await setup();
    // 질문보다 먼저 들어온 턴은 답 증거가 될 수 없다.
    await recordTurn(ws, { prompt: '1번 9~10화쯤', turnId: 'turn-old', at: new Date(Date.now() - 60_000) });
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await recordTurn(ws, { prompt: '음.. 1번 9~10화쯤으로 해줘', turnId: 'turn-a' });
    await recordTurn(ws, { prompt: '맞아', turnId: 'turn-b' });
    const out = await answerQuestions(ws, {
      userQuote: '1번 9~10화쯤',
      confirmText: CONFIRM,
      confirmQuote: '맞아',
      entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '회수 계획 9~10화 무렵', plan: 'window', window: { from: 9, to: 10 } } }],
    });
    expect(out[0]!.status).toBe('recorded');
    const d = (await readDecisions(ws)).at(-1)!;
    expect(d.approval.via).toBe('hook-turn');
    expect(d.approval.observation).toBe('observed');
    expect(d.approval.requestedApprovalMode).toBe('prompt');
    const ev = (d.approval.evidence as { userEvidence: { channel: string; turnRef: string; quote: string }[] }).userEvidence;
    expect(ev.map((e) => [e.channel, e.turnRef, e.quote])).toEqual([['hook-turn', 'turn-a', '1번 9~10화쯤'], ['hook-turn', 'turn-b', '맞아']]);

    // 반영: 답을 기록한 뒤의 승인 발화가 있으면 hook-turn, 없으면 요청만 한 승인.
    const [plan] = await previewReflections(ws);
    await recordTurn(ws, { prompt: '응 그대로 반영해', turnId: 'turn-c' });
    await applyReflections(ws, [{ questionId: q!.id, previewHash: plan!.previewHash! }], { userQuote: '그대로 반영해' });
    const rd = (await readDecisions(ws)).at(-1)!;
    expect(rd.op).toBe('reflect');
    expect(rd.approval.via).toBe('hook-turn');
    expect((rd.approval.evidence as { userEvidence: { turnRef: string }[] }).userEvidence[0]!.turnRef).toBe('turn-c');
  });

  it('질문 창 답: 고른 선택지가 userQuote·confirmQuote이면 hook-turn 승인으로 기록된다', async () => {
    await setup();
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    const reply = (question: string, answer: string, call: string) =>
      `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: JSON.stringify(['request_user_input_async', call, 0]), question, answer }])}\n</send_user_message_question_reply>`;
    await recordTurn(ws, { prompt: reply("'은빛 열쇠'는 언제쥐 풀 생각인가요?", '9~10화 무렵', 'call_a'), turnId: 'turn-a' });
    await recordTurn(ws, { prompt: reply("이렇게 기록할게요: '은빛 열쇠' → 회수 계획 9~10화 무렵. 맞나요?", '맞아요, 기록해 주세요', 'call_b'), turnId: 'turn-b' });
    const out = await answerQuestions(ws, {
      userQuote: '9~10화 무렵',
      confirmText: CONFIRM,
      confirmQuote: '맞아요, 기록해 주세요',
      entries: [{ questionId: q!.id, interpretation: { action: 'answer', choice: 1, text: '회수 계획 9~10화 무렵', plan: 'window', window: { from: 9, to: 10 } } }],
    });
    expect(out[0]!.status).toBe('recorded');
    const d = (await readDecisions(ws)).at(-1)!;
    expect(d.approval).toMatchObject({ via: 'hook-turn', observation: 'observed' });
    const ev = (d.approval.evidence as { userEvidence: { turnRef: string; quote: string }[] }).userEvidence;
    expect(ev.map((e) => [e.turnRef, e.quote])).toEqual([['turn-a', '9~10화 무렵'], ['turn-b', '맞아요, 기록해 주세요']]);
  });

  it('승인 정직성: 대조되지 않는 발화는 증거가 아니라 요청만 한 승인으로 남는다', async () => {
    await setup();
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await recordTurn(ws, { prompt: '전혀 다른 말', turnId: 'turn-x' });
    await answerQuestions(ws, {
      userQuote: '1번 9~10화쯤',
      confirmText: CONFIRM,
      entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '회수 계획 9~10화 무렵', plan: 'window', window: { from: 9, to: 10 } } }],
    });
    const d = (await readDecisions(ws)).at(-1)!;
    expect(d.approval).toMatchObject({ via: 'mcp-approval', observation: 'requested-not-observed', requestedApprovalMode: 'prompt' });
    expect(d.approval.evidence).not.toHaveProperty('userEvidence');
  });

  it('T3·T4: 답 → 미리보기 → 반영(앵커), 원고 불변, 편집 뒤에도 앵커로 찾아 중복 없음', async () => {
    await setup('local-git');
    const before = await manuscriptHashes();
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    const out = await answerQuestions(ws, {
      userQuote: '1번 9~10화쯤',
      confirmText: "이렇게 기록할게요: '은빛 열쇠' → 회수 계획 9~10화 무렵(기한 아님). 맞나요?",
      confirmQuote: '맞아',
      entries: [{ questionId: 1, interpretation: { action: 'answer', text: '회수 계획 9~10화 무렵(기한 아님)', plan: 'window', window: { from: 9, to: 10 } } }],
    });
    expect(out[0]!.status).toBe('recorded');
    const decisions = await readDecisions(ws);
    const d = decisions.at(-1)!;
    expect(d.op).toBe('answer');
    expect(d.targets).toEqual([q!.id]);
    // 턴 기록이 없으면 승인 창을 요청만 했을 뿐 관찰하지 못한 승인이다.
    expect(d.approval.via).toBe('mcp-approval');
    expect(d.approval.observation).toBe('requested-not-observed');
    expect(d.approval.requestedApprovalMode).toBe('prompt');
    expect(d.approval.evidence).not.toHaveProperty('approvalMode');
    expect((d.approval.evidence as { userQuote: string }).userQuote).toBe('1번 9~10화쯤');
    expect(d.payload?.softTarget).toEqual({ from: 9, to: 10, approx: true, source: 'author' });

    const [plan] = await previewReflections(ws);
    expect(plan!.state).toBe('insert');
    expect(plan!.doc).toBe('줄거리/복선.md');
    const md = `${new Date(d.ts).getMonth() + 1}/${new Date(d.ts).getDate()}`;
    expect(plan!.line).toBe(`- 회수 계획: 9~10화 무렵 (작가 답변, ${md})`);
    expect(plan!.context!.before.at(-1)).toBe('### 어떻게 풀 생각인지');

    // 복선.md를 근거로 확정한 설정: nh 반영 뒤에도 재확인 대상이 되지 않아야 한다.
    const ing = await ingestObservations(ws, [{ axis: 'entity', entityType: 'item', name: '은빛 열쇠', aliases: [], evidence: [{ doc: '줄거리/복선.md', quote: '- 4화: 석판의 구멍에 맞지 않는다.' }] }], 'test');
    await confirmObservations(ws, { ids: ing.accepted.map((a) => a.id), op: 'confirm', approval: { via: 'cli', evidence: {} } });

    const res = await applyReflections(ws, [{ questionId: q!.id, previewHash: plan!.previewHash! }]);
    expect(res.outcomes[0]!.status).toBe('reflected');
    expect((await computeIndex(ws)).counts.recheck).toBe(0);
    const text = await fs.readFile(path.join(dir, '줄거리', '복선.md'), 'utf8');
    const lines = text.split('\n');
    const i = lines.findIndex((l) => l.startsWith('- 회수 계획: 9~10화 무렵'));
    expect(lines[i - 1]).toBe('### 어떻게 풀 생각인지');
    expect(lines[i]).toMatch(/ <!-- nh:[0-9a-f]{6} -->$/);
    expect(lines[i + 1]).toBe('### 진전된 곳');
    expect(await manuscriptHashes()).toEqual(before);
    const show = execFileSync('git', ['-c', 'core.quotepath=false', 'show', '--name-only', '--format=%s', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    expect(show).toMatch(/작가 답변 반영/);
    expect(show.split('\n').filter((l) => l && !l.startsWith('작가')).sort()).toEqual(['.nh/decisions.jsonl', '.nh/questions.json', '줄거리/복선.md']);
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('반영됨');
    // nh가 적은 변경은 원장(reflect)에 남아 '바깥 변경'으로 보지 않는다. 답의 근거였던 복선.md도 마찬가지.
    const rd = (await readDecisions(ws)).at(-1)!;
    expect(rd.op).toBe('reflect');
    expect(Object.keys(rd.basis.docVersions)).toEqual(['줄거리/복선.md']);
    expect(await detectExternalChanges(ws)).toEqual([]);

    // T4: 위에 문단 3개 삽입 + 항목을 다른 제목 아래로 이동 → 앵커로 찾음, 중복 없음
    const moved = lines.filter((_, k) => k !== i);
    const j = moved.findIndex((l) => l === '## 하준의 마지막 말');
    moved.splice(j + 1, 0, lines[i]!);
    const edited = ['첫 문단.', '', '둘째 문단.', '', '셋째 문단.', '', ...moved].join('\n');
    await fs.writeFile(path.join(dir, '줄거리', '복선.md'), edited);
    // 작가가 바깥에서 고친 것은 그대로 알린다.
    expect((await detectExternalChanges(ws)).map((c) => c.doc)).toEqual(['줄거리/복선.md']);
    const [again] = await previewReflections(ws, { questionIds: [q!.id] });
    expect(again!.state).toBe('already');
    const r2 = await applyReflections(ws, [{ questionId: q!.id }]);
    expect(r2.outcomes[0]!.status).toBe('already');
    expect((await fs.readFile(path.join(dir, '줄거리', '복선.md'), 'utf8')).match(/회수 계획: 9~10화/g)).toHaveLength(1);

    // 앵커만 지우면 문장으로 찾음
    await fs.writeFile(path.join(dir, '줄거리', '복선.md'), edited.replace(/ <!-- nh:[0-9a-f]+ -->/, ''));
    const [bySentence] = await previewReflections(ws, { questionIds: [q!.id] });
    expect(bySentence!.state).toBe('already');
    expect(bySentence!.message).toMatch(/문장으로 찾았어요/);
    // 문장까지 지우면 물어봄(재확인 필요)
    await fs.writeFile(path.join(dir, '줄거리', '복선.md'), edited.split('\n').filter((l) => !l.includes('회수 계획: 9~10화')).join('\n'));
    const [lost] = await previewReflections(ws, { questionIds: [q!.id] });
    expect(lost!.state).toBe('lost');
    expect(lost!.message).toMatch(/안 보여요. 지우셨나요\?/);
    const chk = await checkReflections(ws);
    expect(chk.lost.map((x) => x.questionId)).toEqual([q!.id]);
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('재확인 필요');
  });

  it('반영을 되돌리면 문서만 돌아가고 질문함의 다른 질문·답 기록은 남는다(답은 미반영으로)', async () => {
    await setup('local-git');
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await answerQuestions(ws, {
      userQuote: '1번 9~10화쯤',
      confirmText: "이렇게 기록할게요: '은빛 열쇠' → 회수 계획 9~10화 무렵(기한 아님). 맞나요?",
      confirmQuote: '맞아',
      entries: [{ questionId: 1, interpretation: { action: 'answer', text: '회수 계획 9~10화 무렵(기한 아님)', plan: 'window', window: { from: 9, to: 10 } } }],
    });
    await checkpointAuthorFiles(ws); // nh_init이 남기는 첫 버전
    const before = await fs.readFile(path.join(dir, '줄거리', '복선.md'));
    const [plan] = await previewReflections(ws);
    await applyReflections(ws, [{ questionId: q!.id, previewHash: plan!.previewHash! }]);
    // 반영 뒤 검수가 새 질문을 올린다(이력 없이 질문함만 바뀜)
    await raiseQuestions(ws, [{
      kind: 'flashback', target: { locator: await loc(ws, '원고/5화.md', '하준이 리안의 어깨를 두드리며 말했다.') },
      question: '5화 하준 장면은 회상인가요?', options: ['회상', '꿈·환영', '현재(살아 있음)'], reason: '', raisedBy: 'timeline.flashback-marker',
    }]);
    const op = (await listHistory(ws)).find((h) => h.nhOp === 'reflect')!;
    expect(op.paths).toContain('.nh/decisions.jsonl');
    const preview = await previewRestore(ws, op.id);
    expect(preview.blocked).toEqual([]);
    expect(preview.files.map((f) => f.path)).toEqual(['줄거리/복선.md']);
    await restoreOp(ws, op.id, Object.fromEntries(preview.files.map((f) => [f.path, f.currentSha])));
    expect(await fs.readFile(path.join(dir, '줄거리', '복선.md'))).toEqual(before);
    expect(await unreflectRestored(ws, ['줄거리/복선.md'])).toEqual([q!.id]);
    const file = await loadQuestions(ws);
    expect(file.questions).toHaveLength(2);
    expect(file.questions[0]!.status).toBe('answered');
    expect(file.questions[0]!.reflection).toBe('미반영');
    expect(await detectExternalChanges(ws)).toEqual([]);
    const [again] = await previewReflections(ws, { questionIds: [q!.id] });
    expect(again!.state).toBe('insert');
  });

  it('T13: BOM+CRLF 파일에 반영해도 BOM·줄바꿈 보존, 반영 줄 외 바이트 동일', async () => {
    await setup();
    const file = path.join(dir, '설정집', '용어와 호칭.md');
    const orig = await fs.readFile(file);
    expect(orig.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const [q] = (await raiseQuestions(ws, [{
      kind: 'intent',
      target: { entity: ids.entity! },
      question: "도윤이 5화에서 세아를 '세아야'라고 불러요. 의도인가요?",
      options: ['의도', '실수'],
      reason: '1화에서는 아가씨였어요.',
      raisedBy: 'term.honorific-change',
      evidence: [await loc(ws, '원고/5화.md', '"세아야, 이제 쉬어라. 밤새 한숨도 못 잤잖아."')],
    }])).raised;
    await answerQuestions(ws, {
      userQuote: '1번 의도야',
      confirmText: CONFIRM,
      entries: [{ questionId: q!.id, interpretation: { action: 'answer', choice: 1, text: "아가씨 → 세아야(5화부터, 의도)", label: '도윤이 세아를 부르는 말', reflect: { doc: '설정집/용어와 호칭.md' } } }],
    });
    const [plan] = await previewReflections(ws);
    expect(plan!.doc).toBe('설정집/용어와 호칭.md');
    await applyReflections(ws, [{ questionId: q!.id, previewHash: plan!.previewHash! }]);
    const after = await fs.readFile(file);
    expect(after.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const s = after.toString('utf8');
    expect(s.replace(/\r\n/g, '').includes('\n')).toBe(false);
    const inserted = s.split('\r\n').find((l) => l.includes('도윤이 세아를 부르는 말'))!;
    expect(inserted).toMatch(/^- 도윤이 세아를 부르는 말: 아가씨 → 세아야\(5화부터, 의도\) \(작가 답변, \d+\/\d+\) <!-- nh:[0-9a-f]{6} -->$/);
    const origStr = orig.toString('utf8');
    const rest = s.split('\r\n');
    const k = rest.indexOf(inserted);
    rest.splice(k, 1);
    let restored = rest.join('\r\n');
    if (restored !== origStr && rest[k - 1] === '') {
      rest.splice(k - 1, 1);
      restored = rest.join('\r\n');
    }
    expect(restored).toBe(origStr);
  });

  it('T11: 묶음 답 중 선택지와 안 맞는 항목만 되묻고 나머지는 기록·보류', async () => {
    await setup();
    const payoff = await payoffDraft();
    const flash: QuestionDraft = {
      kind: 'flashback', target: { locator: await loc(ws, '원고/5화.md', '하준이 리안의 어깨를 두드리며 말했다.') },
      question: '5화 하준 장면은?', options: ['회상', '꿈·환영', '현재(살아 있음)'], reason: '3화에서 숨졌어요.', raisedBy: 'timeline.flashback-marker',
    };
    const identity: QuestionDraft = {
      kind: 'identity', target: { entity: ids.entity! }, question: "'단장'은 같은 사람인가요?", options: ['같음', '다름'], reason: '', raisedBy: 'entity.alias-collision',
      evidence: [await loc(ws, '원고/3화.md', '단장이 고개를 끄덕이자 사내들이 흩어졌다.')],
    };
    const r = await raiseQuestions(ws, [payoff, flash, identity]);
    const [a, b, c] = r.raised;
    const out = await answerQuestions(ws, {
      userQuote: '1번 9화, 2번 예, 3번 나중에',
      confirmText: CONFIRM,
      entries: [
        { questionId: a!.id, interpretation: { action: 'answer', text: '9화 무렵', window: { from: 9, to: 9 } } },
        { questionId: b!.id, interpretation: { action: 'answer', text: '예', choice: 4 } },
        { questionId: c!.id, interpretation: { action: 'defer', text: '나중에', resurfaceAt: 7 } },
      ],
    });
    expect(out.map((o) => o.status)).toEqual(['recorded', 'clarify', 'deferred']);
    expect(out[1]!.message).toMatch(/선택지가 3개/);
    const file = await loadQuestions(ws);
    expect(file.questions.map((q) => q.status)).toEqual(['answered', 'open', 'deferred']);
    expect((await readDecisions(ws)).filter((d) => d.op === 'answer')).toHaveLength(1);
  });

  it('T10: 작가 원문·확인 문장 없이 낸 답은 기록하지 않는다', async () => {
    await setup();
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    await expect(answerQuestions(ws, { userQuote: ' ', confirmText: CONFIRM, entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: 'x', plan: 'unknown' } }] })).rejects.toThrow(/원문/);
    await expect(answerQuestions(ws, { userQuote: '아직 몰라', confirmText: '', entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: 'x', plan: 'unknown' } }] })).rejects.toThrow(/해석 확인/);
    expect((await readDecisions(ws)).filter((d) => d.op === 'answer')).toHaveLength(0);
  });

  it('gdocs: 편집 계획을 돌려주고 Docs에 반영 대기 → ack로 반영됨', async () => {
    dir = await makeTmp('구글 작품');
    ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'home' })).workspace;
    const plot = '# 복선\n\n## 은빛 열쇠\n### 어떻게 풀 생각인지\n### 진전된 곳\n- 4화: 석판의 구멍에 맞지 않는다.\n';
    await putGdocsDoc(ws, { fileId: 'f-plot', revisionId: 'r1', title: '복선', kind: '줄거리', text: plot });
    await putGdocsDoc(ws, { fileId: 'f-ch1', revisionId: 'r1', title: '1화', kind: '원고', text: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.\n', chapterNo: 1 });
    const res = await ingestObservations(ws, [{
      axis: 'promise', label: '은빛 열쇠', state: 'active',
      plantedIn: { doc: 'gdocs:f-ch1', quote: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.' },
      evidence: [{ doc: 'gdocs:f-ch1', quote: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.' }],
    }], 'test');
    const promiseId = res.accepted[0]!.id;
    const [q] = (await raiseQuestions(ws, [{
      kind: 'payoff-plan', target: { entity: promiseId }, question: '은빛 열쇠는 언제 회수하나요?', options: ['추천대로', '다른 화', '아직 모름', '미끼'],
      reason: '', raisedBy: 'promise.no-payoff-plan', evidence: [await loc(ws, 'gdocs:f-ch1', '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.')],
    }])).raised;
    await answerQuestions(ws, { userQuote: '아직 몰라', confirmText: CONFIRM, entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '아직 모름', plan: 'unknown', choice: 3 } }] });
    const [plan] = await previewReflections(ws);
    expect(plan!.state).toBe('gdocs-plan');
    expect(plan!.gdocs).toMatchObject({ fileId: 'f-plot', requiredRevisionId: 'r1', anchorText: '### 어떻게 풀 생각인지' });
    expect(plan!.gdocs!.insertText).toMatch(/^- 회수 계획: 아직 모름 \(작가 답변, \d+\/\d+\)\n$/);
    expect(plan!.gdocs!.insertText).not.toMatch(/<!--/);
    const r = await applyReflections(ws, [{ questionId: q!.id, previewHash: plan!.previewHash! }]);
    expect(r.outcomes[0]!.status).toBe('pending');
    expect(r.written).toEqual([]);
    let saved = (await loadQuestions(ws)).questions[0]!;
    expect(saved.reflection).toBe('Docs에 반영 대기');
    // 쓰기 실패 → 대기 유지
    await ackReflection(ws, { questionId: q!.id, revisionId: 'r1', failed: true });
    expect((await loadQuestions(ws)).questions[0]!.reflection).toBe('Docs에 반영 대기');
    // 적용 후 새 판본 등록 → ack
    const applied = plot.replace('### 어떻게 풀 생각인지\n', `### 어떻게 풀 생각인지\n${plan!.gdocs!.insertText}`);
    await putGdocsDoc(ws, { fileId: 'f-plot', revisionId: 'r2', title: '복선', kind: '줄거리', text: applied });
    const ack = await ackReflection(ws, { questionId: q!.id, revisionId: 'r2' });
    expect(ack.verified).toBe(true);
    saved = (await loadQuestions(ws)).questions[0]!;
    expect(saved.reflection).toBe('반영됨');
    expect(saved.reflectedTo[0]!.anchor).toMatch(/^nh-[0-9a-f]{6}$/);
  });
});

describe('한 문서에 모은 설정집에 반영할 자리', () => {
  // Windows Google 문서 실사용: 화 카드·인물별 문서 없이 설정집 하나. 이동 시간 답이 문서 맨 끝(도윤 말버릇 뒤)에 들어갈 뻔했다.
  const SETTINGS = [
    '# 설정집', '', '# 관계', '', '| 인물 | 상대 | 부르는 말 | 처음 |', '|---|---|---|---|', '| 리안 | 하준 | 스승님 | 2화 |', '| 강도윤 | 이세아 | 아가씨 | 1화 |', '',
    '# 길과 거리', '', '## 가는 길과 걸리는 시간', '', '| 출발 | 도착 | 수단 | 걸리는 시간 |', '|---|---|---|---|', '| 은하 항구 | 서리 요새 | 말 | 하루 |', '',
    '은하 항구에서 서리 요새까지는 말로 하루 거리다. 지름길은 없다.', '', '',
    '# 강도윤', '', '# 강도윤', '## 이름과 부르는 말', '도윤. 별칭: 단장(은월기사단 단장).', '## 지금 상태', '은월기사단 단장.', '## 말버릇', "세아에게는 항상 존댓말을 쓰고 '아가씨'라고 부른다.", '',
  ].join('\n');

  async function gdocsSetup(): Promise<string> {
    dir = await makeTmp('구글 작품');
    ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'home' })).workspace;
    await putGdocsDoc(ws, { fileId: 'f-set', revisionId: 'r1', title: '설정집', kind: '설정집', text: SETTINGS });
    await putGdocsDoc(ws, { fileId: 'f-ch4', revisionId: 'r1', title: '원고 4화', kind: '원고', text: '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.\n', chapterNo: 4 });
    return 'gdocs:f-set';
  }

  it('대략 간격 답은 근거와 상관없이 같은 주제(걸리는 시간) 절 끝에 넣는다', async () => {
    const set = await gdocsSetup();
    const at = await loc(ws, 'gdocs:f-ch4', '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.');
    const [q] = (await raiseQuestions(ws, [{
      kind: 'gap', target: { locator: at }, question: '간격이 빠듯해요 — 원문의 대략적인 시간 표현을 어떻게 볼까요?', options: ['표현 그대로예요', '대략이라 더 길 수 있어요', '설정 쪽이 틀렸어요'],
      reason: '', raisedBy: 'timeline.approx-tension', evidence: [await loc(ws, set, '| 리안 | 하준 | 스승님 | 2화 |'), at],
    }])).raised;
    await answerQuestions(ws, { userQuote: '설정 쪽이 틀렸어요', confirmText: CONFIRM, entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '은하 항구에서 서리 요새까지의 이동 시간 설정에 오류가 있어요.', choice: 3 } }] });
    const [plan] = await previewReflections(ws);
    expect(plan!.state).toBe('gdocs-plan');
    expect(plan!.section).toBe('가는 길과 걸리는 시간');
    expect(plan!.gdocs!.anchorText).toBe('은하 항구에서 서리 요새까지는 말로 하루 거리다. 지름길은 없다.');
  });

  it('호칭 의도 답은 그 인물 제목(같은 제목이 겹쳐도) 아래 부르는 말 소제목 끝에 넣는다', async () => {
    const set = await gdocsSetup();
    const ing = await ingestObservations(ws, [{ axis: 'entity', entityType: 'character', name: '강도윤', evidence: [{ doc: set, quote: '도윤. 별칭: 단장(은월기사단 단장).' }] }], 'test');
    const [q] = (await raiseQuestions(ws, [{
      kind: 'intent', target: { entity: ing.accepted[0]!.id }, question: '호칭을 일부러 바꾼 건가요?', options: ['의도한 변화예요', '실수예요'],
      reason: '', raisedBy: 'character.address-change', evidence: [await loc(ws, set, '| 강도윤 | 이세아 | 아가씨 | 1화 |')],
    }])).raised;
    await answerQuestions(ws, { userQuote: '의도한 변화예요', confirmText: CONFIRM, entries: [{ questionId: q!.id, interpretation: { action: 'answer', text: '5화부터 세아야라고 불러요.', choice: 1 } }] });
    const [plan] = await previewReflections(ws);
    expect(plan!.state).toBe('gdocs-plan');
    expect(plan!.section).toBe('강도윤');
    expect(plan!.gdocs!.anchorText).toBe('도윤. 별칭: 단장(은월기사단 단장).');
  });

  it.each([
    ['반영 줄만 늘었으면 다른 답은 그대로 반영할 수 있다', false, 'gdocs-plan'],
    ['작가가 다른 곳도 고쳤으면 다른 답은 다시 묻는다', true, 'stale'],
  ] as const)('같은 설정집에 답 하나를 반영한 뒤: %s', async (_label, authorEdit, expected) => {
    const set = await gdocsSetup();
    const ing = await ingestObservations(ws, [{ axis: 'entity', entityType: 'character', name: '강도윤', evidence: [{ doc: set, quote: '도윤. 별칭: 단장(은월기사단 단장).' }] }], 'test');
    const at = await loc(ws, 'gdocs:f-ch4', '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.');
    const [qi, qg] = (await raiseQuestions(ws, [
      { kind: 'intent', target: { entity: ing.accepted[0]!.id }, question: '호칭을 일부러 바꾼 건가요?', options: ['의도한 변화예요', '실수예요'], reason: '', raisedBy: 'character.address-change', evidence: [await loc(ws, set, '| 강도윤 | 이세아 | 아가씨 | 1화 |')] },
      { kind: 'gap', target: { locator: at }, question: '간격이 빠듯해요', options: ['표현 그대로예요', '대략이라 더 길 수 있어요', '설정 쪽이 틀렸어요'], reason: '', raisedBy: 'timeline.approx-tension', evidence: [await loc(ws, set, '| 리안 | 하준 | 스승님 | 2화 |'), at] },
    ])).raised;
    await answerQuestions(ws, { userQuote: '의도한 변화예요, 설정 쪽이 틀렸어요', confirmText: CONFIRM, entries: [
      { questionId: qi!.id, interpretation: { action: 'answer', text: '5화부터 세아야라고 불러요.', choice: 1 } },
      { questionId: qg!.id, interpretation: { action: 'answer', text: '이동 시간 설정에 오류가 있어요.', choice: 3 } },
    ] });
    const [pi] = await previewReflections(ws, { questionIds: [qi!.id] });
    await applyReflections(ws, [{ questionId: qi!.id, previewHash: pi!.previewHash! }]);
    let next = SETTINGS.replace(`${pi!.gdocs!.anchorText}\n`, `${pi!.gdocs!.anchorText}\n${pi!.gdocs!.insertText}`);
    expect(next).not.toBe(SETTINGS);
    if (authorEdit) next = next.replace('지름길은 없다.', '지름길이 하나 있다.');
    await putGdocsDoc(ws, { fileId: 'f-set', revisionId: 'r2', title: '설정집', kind: '설정집', text: next });
    expect((await ackReflection(ws, { questionId: qi!.id, revisionId: 'r2' })).verified).toBe(true);
    const [pg] = await previewReflections(ws, { questionIds: [qg!.id] });
    expect(pg!.state).toBe(expected);
    if (expected === 'gdocs-plan') {
      expect(pg!.gdocs!.requiredRevisionId).toBe('r2');
      return;
    }
    // 작가가 고친 경우: 질문함을 다시 읽으면(근거 위치가 지금 판본으로 맞춰짐) 다시 물어 기록하고 반영할 수 있다
    await expireQuestions(ws);
    const again = await answerQuestions(ws, { userQuote: '여전히 설정 쪽이 틀렸어요', confirmText: CONFIRM, entries: [{ questionId: qg!.id, interpretation: { action: 'answer', text: '이동 시간 설정에 오류가 있어요.', choice: 3 } }] });
    expect(again.map((o) => o.status)).toEqual(['recorded']);
    const [re] = await previewReflections(ws, { questionIds: [qg!.id] });
    expect(re!.state).toBe('gdocs-plan');
  });
});

describe('시점 추천과 작품 기준값', () => {
  beforeEach(() => setup());

  it('추천은 근거·확신도와 함께 초안으로 저장되고, 회수 창은 현재 마지막 화 뒤를 가리킨다', async () => {
    const res = await recommendSettings(ws);
    expect(res.current).toBe(5);
    const stale = res.settings.find((s) => s.key === 'staleGap')!;
    expect(stale.status).toBe('draft');
    expect(stale.value).toBe(3);
    expect(stale.recommendation!.reason).toMatch(/1부 각성/);
    expect(stale.recommendation!.confidence).toBe('medium');
    for (const s of res.settings) if (s.recommendation) expect(s.recommendation.basis.length).toBeGreaterThan(0);
    expect(res.payoffWindows).toHaveLength(1);
    const w = res.payoffWindows[0]!.recommendation.window!;
    expect(w.from).toBeGreaterThan(5);
    expect(res.discarded).toEqual([]);
    const settings = await loadWorkSettings(ws);
    expect(settings.staleGap).toMatchObject({ status: 'draft', value: 3 });
    // T14: 초안 값에 기댄 결과는 참고까지만
    expect(capSeverityForDraft('오류', true)).toBe('참고');
    expect(capSeverityForDraft('주의', true)).toBe('참고');
    expect(capSeverityForDraft('오류', false)).toBe('오류');
  });

  it('T17: 회수 창이 현재 화보다 앞이거나 근거가 원문에 없으면 추천을 버린다', async () => {
    const [q] = (await raiseQuestions(ws, [await payoffDraft()])).raised;
    const bad = await submitRecommendation(ws, {
      item: 'payoffWindow', target: ids.promise!, window: { from: 4, to: 5 }, unit: '화', reason: '4화 무렵이 좋아요.', confidence: 'medium',
      basis: [{ doc: '줄거리/아크/1부 각성.md', quote: '# 1부 각성 (1~5화)' }],
    });
    expect(bad.accepted).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/5화\) 뒤/);
    const ghost = await submitRecommendation(ws, {
      item: 'payoffWindow', target: ids.promise!, window: { from: 7, to: 8 }, unit: '화', reason: '2부 전환점 8화 직전이에요.', confidence: 'medium',
      basis: [{ doc: '줄거리/아크/1부 각성.md', quote: '# 2부 귀환 (6~12화)' }],
    });
    expect(ghost.accepted).toBe(false);
    expect(ghost.errors.join(' ')).toMatch(/원문에 없어요/);
    expect((await loadQuestions(ws)).questions[0]!.recommendation).toBeUndefined();
    const good = await submitRecommendation(ws, {
      item: 'payoffWindow', target: ids.promise!, window: { from: 7, to: 8 }, unit: '화', reason: '1부 마지막 전환점이 5화라 다음 아크 초반인 7~8화가 자연스러워요.', confidence: 'low',
      basis: [{ doc: '줄거리/아크/1부 각성.md', quote: '- 5화: 지하 철문에 은빛 열쇠를 꽂는다.' }],
    });
    expect(good.accepted).toBe(true);
    expect(good.attachedTo).toEqual([q!.id]);
    expect((await loadQuestions(ws)).questions[0]!.recommendation!.window).toEqual({ from: 7, to: 8 });
    const unit = await submitRecommendation(ws, {
      item: 'staleGap', value: 4, unit: '회', reason: '1부가 5화라 4화가 좋아요.', confidence: 'low', basis: [{ doc: '줄거리/아크/1부 각성.md', quote: '# 1부 각성 (1~5화)' }],
    });
    expect(unit.errors.join(' ')).toMatch(/단위/);
  });

  it('T15: 첫 검수의 기준값 질문은 \'진행 기준\' 하나(추천 표) → 1줄 고침 + 나머지 추천대로 = 기준값마다 결정, 진행 기준.md 1줄, 원고 불변', async () => {
    const before = await manuscriptHashes();
    const rec = await recommendSettings(ws);
    const drafts = rec.settings.filter((s) => s.status === 'draft' && s.recommendation?.value !== undefined);
    expect(drafts.length).toBeGreaterThan(3);
    const raised = await raiseTimingQuestions(ws, rec);
    expect(raised.raised).toHaveLength(1);
    const tq = raised.raised[0]!;
    expect(tq.kind).toBe('timing');
    expect(tq.settingRows!.map((r) => r.key)).toEqual(drafts.map((s) => s.key));
    expect(tq.question).toContain(`진행 기준 ${drafts.length}가지`);
    // 다시 돌려도 같은 질문 하나(근거만 합침)
    expect((await raiseTimingQuestions(ws, await recommendSettings(ws))).raised).toHaveLength(0);
    expect((await loadQuestions(ws)).questions.filter((q) => q.kind === 'timing')).toHaveLength(1);

    const next = await nextBundles(ws, {});
    expect(next.bundles).toHaveLength(1);
    expect(next.text).toMatch(/확인되기 전에는 참고·질문에만/);
    expect(next.text).toMatch(/\| 기준 \| AI 추천 \| 이유 \|/);
    expect(next.text).toMatch(/\| 방치 알림 \| 3화 \|/);
    expect(next.text).toContain('추천대로 좋아');

    // 값이 틀리면 아무것도 기록하지 않고 되묻는다
    const bad = await answerQuestions(ws, {
      userQuote: '방치 알림 0화', confirmText: CONFIRM,
      entries: [{ questionId: tq.id, interpretation: { action: 'answer', text: '방치 알림 0화', settings: [{ key: 'staleGap', value: 0 }] } }],
    });
    expect(bad[0]!.status).toBe('clarify');
    expect((await readDecisions(ws)).filter((d) => d.op === 'setting')).toHaveLength(0);

    // 줄 하나만: 나머지는 표에 남는다
    const one = await answerQuestions(ws, {
      userQuote: '방치 알림은 8화', confirmText: CONFIRM,
      entries: [{ questionId: tq.id, interpretation: { action: 'answer', text: '방치 알림 8화', settings: [{ key: 'staleGap', value: 8 }] } }],
    });
    expect(one[0]!.status).toBe('recorded');
    expect(one[0]!.message).toMatch(/아직 정하지 않은 \d+가지는 표에/);
    let saved = (await loadQuestions(ws)).questions.find((q) => q.id === tq.id)!;
    expect(saved.status).toBe('open');
    expect(saved.settingRows!.find((r) => r.key === 'staleGap')!.decided!.value).toBe(8);
    expect((await nextBundles(ws, {})).text).not.toMatch(/\| 방치 알림 \|/);

    // "추천대로 좋아": 남은 줄 전부
    const rest = await answerQuestions(ws, {
      userQuote: '나머지는 추천대로 좋아', confirmText: CONFIRM,
      entries: [{ questionId: tq.id, interpretation: { action: 'answer', text: '나머지 추천대로', useRecommendation: true, choice: 1 } }],
    });
    expect(rest[0]!.status).toBe('recorded');
    saved = (await loadQuestions(ws)).questions.find((q) => q.id === tq.id)!;
    expect(saved.status).toBe('answered');
    const settingDecisions = (await readDecisions(ws)).filter((d) => d.op === 'setting');
    expect(settingDecisions).toHaveLength(drafts.length);
    expect(new Set(settingDecisions.map((d) => d.targets[0])).size).toBe(drafts.length);
    const staleD = settingDecisions.find((d) => d.targets[0] === 'staleGap')!;
    expect(staleD.payload).toMatchObject({ value: 8, recommendation: { value: 3, status: 'edited' } });
    expect(settingDecisions.filter((d) => (d.payload?.recommendation as { status: string }).status === 'confirmed')).toHaveLength(drafts.length - 1);
    const settings = await loadWorkSettings(ws);
    expect(settings.staleGap).toMatchObject({ status: 'confirmed', value: 8 });
    for (const s of drafts) expect(settings[s.key]?.status).toBe('confirmed');
    // 모두 정했으니 다시 추천해도 질문 없음
    expect((await raiseTimingQuestions(ws, await recommendSettings(ws))).raised).toHaveLength(0);

    const plans = await previewReflections(ws);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.state).toBe('create-doc');
    const r = await applyReflections(ws, plans.map((p) => ({ questionId: p.questionId, previewHash: p.previewHash! })));
    expect(r.outcomes.map((o) => o.status)).toEqual(['reflected']);
    const doc = await fs.readFile(path.join(dir, '줄거리', '진행 기준.md'), 'utf8');
    expect(doc.match(/^- /gm)).toHaveLength(1);
    expect(doc.match(/^# 진행 기준$/gm)).toHaveLength(1);
    expect(doc).toMatch(/- 진행 기준: 방치 알림 8화\(추천 3화에서 고침\) · 보류한 질문 다시 묻기 \d+화/);
    expect(doc).toMatch(/\(작가 답변, \d+\/\d+\)/);
    expect(await manuscriptHashes()).toEqual(before);
  });
});

describe('T16: 확인값 재확인', () => {
  beforeEach(() => setup());

  it('아크 구성이 바뀌어 새 추천이 다르면 진행 기준 재확인 1회, 무응답이면 확인값 유지', async () => {
    const [tq] = (await raiseTimingQuestions(ws, await recommendSettings(ws))).raised;
    await answerQuestions(ws, { userQuote: '추천대로 좋아', confirmText: CONFIRM, entries: [{ questionId: tq!.id, interpretation: { action: 'answer', text: '추천대로', useRecommendation: true } }] });
    expect((await loadWorkSettings(ws)).staleGap).toMatchObject({ status: 'confirmed', value: 3 });
    // 다시 추천해도 근거가 같으면 재확인 없음
    const same = await raiseTimingQuestions(ws, await recommendSettings(ws));
    expect(same.raised).toHaveLength(0);

    await fs.mkdir(path.join(dir, '줄거리', '아크'), { recursive: true });
    await fs.writeFile(path.join(dir, '줄거리', '아크', '2부 귀환.md'), '# 2부 귀환 (6~16화)\n## 전환점\n- 10화: 철문이 열린다.\n');
    await fs.writeFile(path.join(dir, '원고', '6화.md'), '# 6화\n\n새 아크가 시작됐다.\n');
    await scanSources(ws);
    await ingestObservations(ws, [{
      axis: 'arc', label: '2부 귀환', chapters: { from: 6, to: 16 }, turningPoints: [{ label: '철문', chapter: 10 }],
      evidence: [{ doc: '줄거리/아크/2부 귀환.md', quote: '# 2부 귀환 (6~16화)' }],
    }], 'test');
    const rec = await recommendSettings(ws);
    const row = rec.settings.find((s) => s.key === 'staleGap')!;
    expect(row).toMatchObject({ status: 'confirmed', confirmedValue: 3, reconfirm: true });
    expect(row.recommendation!.value).toBe(6);
    const r1 = await raiseTimingQuestions(ws, rec);
    expect(r1.raised).toHaveLength(1);
    const re = r1.raised[0]!;
    expect(re.id).not.toBe(tq!.id);
    expect(re.settingRows!.find((x) => x.key === 'staleGap')).toMatchObject({ confirmedValue: 3, recommendation: { value: 6 } });
    expect(re.question).toMatch(/다시 볼 것/);
    expect((await nextBundles(ws, {})).text).toMatch(/\| 방치 알림 \| 3화 \| 6화 \|/);
    const r2 = await raiseTimingQuestions(ws, await recommendSettings(ws));
    expect(r2.raised).toHaveLength(0);
    expect((await loadWorkSettings(ws)).staleGap).toMatchObject({ status: 'confirmed', value: 3 });
    // "지금 값 유지"
    const keep = await answerQuestions(ws, { userQuote: '방치 알림은 그대로', confirmText: CONFIRM, entries: [{ questionId: re.id, interpretation: { action: 'answer', text: '방치 알림 유지', settings: [{ key: 'staleGap', keepCurrent: true }] } }] });
    expect(keep[0]!.status).toBe('recorded');
    expect((await loadWorkSettings(ws)).staleGap).toMatchObject({ status: 'confirmed', value: 3 });
    // 회수 창 추천은 다음 전환점(10화) 직전
    expect(rec.payoffWindows[0]!.recommendation.window).toEqual({ from: 9, to: 9 });
  });
});

function q(id: string, over: Partial<Question> = {}): Question {
  const n = Number(id.replace(/\D/g, ''));
  return {
    id,
    kind: 'intent',
    target: { entity: `E-${n}` },
    question: `질문 ${n}`,
    options: ['예', '아니요'],
    reason: '',
    raisedBy: 'term.honorific-change',
    status: 'open',
    reflectedTo: [],
    evidence: [],
    displayNo: n,
    evidenceSet: [`sha-${n}`],
    ...over,
  };
}

describe('묶음 가드레일(planBundles)', async () => {
  const { planBundles } = await import('../src/questions/bundle.js');

  it('T9: 질문 7개 → 3묶음, 판정 영향(flashback)이 1순위, 나머지는 질문함', () => {
    const qs = [1, 2, 3, 4, 5, 6].map((n) => q(`Q-${n}`, { target: { entity: `E-${n}` } }));
    qs.push(q('Q-7', { kind: 'flashback', raisedBy: 'timeline.flashback-marker', priority: { impact: true } }));
    const plan = planBundles(qs, {});
    expect(plan.bundles).toHaveLength(3);
    expect(plan.bundles[0]!.questionIds).toEqual(['Q-7']);
    expect(plan.bundles.every((b) => b.chosenBy === 'fallback')).toBe(true);
    expect(plan.inbox).toBe(4);
  });

  it('T18: 선택형과 자유 입력형을 same-scene으로 묶으면 G5 위반 → 그 묶음만 fallback-single', () => {
    const scene = (n: number, extra: Partial<Question> = {}) => q(`Q-${n}`, {
      target: { locator: { doc: '원고/8화.md', version: 'v', chapter: 8, charStart: n, charEnd: n + 1, quote: 'x', normSha: 'a'.repeat(64) } },
      ...extra,
    });
    const qs = [
      scene(1, { kind: 'flashback' }),
      scene(2, { kind: 'missing-setting', options: [], answerForm: 'free-text' }),
      q('Q-3', { target: { entity: 'E-9' } }),
      q('Q-4', { target: { entity: 'E-9' } }),
    ];
    const plan = planBundles(qs, {
      bundles: [
        { questionIds: ['Q-1', 'Q-2'], criterion: 'same-scene', reason: '8화 소율 장면에서 나온 질문이에요.' },
        { questionIds: ['Q-3', 'Q-4'], criterion: 'same-entity', reason: '하람에 대한 질문 두 개예요.' },
      ],
    });
    expect(plan.rejected).toHaveLength(1);
    expect(plan.rejected[0]!.violation).toMatch(/^G5 위반/);
    const model = plan.bundles.find((b) => b.chosenBy === 'model')!;
    expect(model.questionIds).toEqual(['Q-3', 'Q-4']);
    const fb = plan.bundles.filter((b) => b.chosenBy === 'fallback');
    expect(fb.every((b) => b.criterion === 'fallback-single' && /G5 위반\(선택형과 자유 입력 혼합\)/.test(b.reason))).toBe(true);
  });

  it('T19: 후행(relation-reading)을 선행(identity)보다 앞 묶음에 두면 G6 위반 → fallback-dependency 선행→후행', () => {
    const identity = q('Q-1', { kind: 'identity', raisedBy: 'entity.same-name', target: { entity: 'E-1' } });
    const rel = q('Q-2', { kind: 'relation-reading', raisedBy: 'relation.symmetry-unclear', target: { entity: 'E-2' }, dependsOn: ['Q-1'] });
    const plan = planBundles([identity, rel], {
      bundles: [
        { questionIds: ['Q-2'], criterion: 'same-axis', reason: '관계 질문이에요.' },
        { questionIds: ['Q-1'], criterion: 'same-axis', reason: '인물 질문이에요.' },
      ],
    });
    expect(plan.rejected[0]!.violation).toMatch(/^G6/);
    expect(plan.bundles).toHaveLength(1);
    expect(plan.bundles[0]!.criterion).toBe('fallback-dependency');
    expect(plan.bundles[0]!.questionIds).toEqual(['Q-1', 'Q-2']);
  });

  it('T20·G1: 묶음 5개 제안 → 앞의 3묶음만, 4개 초과 묶음은 거부, 묶음마다 criterion·reason 기록', () => {
    const qs = Array.from({ length: 12 }, (_, i) => q(`Q-${i + 1}`, { target: { entity: `E-${Math.floor(i / 2)}` } }));
    const bundles = [0, 1, 2, 3, 4].map((b) => ({ questionIds: [`Q-${b * 2 + 1}`, `Q-${b * 2 + 2}`], criterion: 'same-entity', reason: `인물 ${b}에 대한 질문 두 개예요.` }));
    const plan = planBundles(qs, { bundles });
    expect(plan.bundles).toHaveLength(3);
    expect(plan.bundles.map((b) => b.questionIds)).toEqual([['Q-1', 'Q-2'], ['Q-3', 'Q-4'], ['Q-5', 'Q-6']]);
    for (const b of plan.bundles) {
      expect(b.criterion).toBe('same-entity');
      expect(b.reason).toMatch(/질문 두 개예요/);
    }
    const big = planBundles(qs, { bundles: [{ questionIds: ['Q-1', 'Q-2', 'Q-3', 'Q-4', 'Q-5'], criterion: 'same-axis', reason: '호칭 질문이에요.' }] });
    expect(big.rejected[0]!.violation).toMatch(/^G1/);
    expect(big.bundles.every((b) => b.questionIds.length <= 4)).toBe(true);
  });

  it('G3·G4: 기준이 거짓이거나 대상 종류가 섞이면 거부', () => {
    const a = q('Q-1', { target: { entity: 'E-1' } });
    const b = q('Q-2', { target: { entity: 'E-2' } });
    const c = q('Q-3', { target: { work: true }, kind: 'timing', raisedBy: 'term.x' });
    const plan = planBundles([a, b, c], {
      bundles: [
        { questionIds: ['Q-1', 'Q-2'], criterion: 'same-entity', reason: '같은 인물이에요.' },
        { questionIds: ['Q-1', 'Q-3'], criterion: 'same-axis', reason: '같은 축이에요.' },
      ],
    });
    expect(plan.rejected.map((r) => r.violation.slice(0, 2))).toEqual(['G3', 'G4']);
  });
});

describe('nh_questions_next 출력', () => {
  beforeEach(() => setup());

  it('한국어 번호 질문 + 선택지 + 추천과 이유, 번호→질문 id 대응', async () => {
    await raiseQuestions(ws, [await payoffDraft()]);
    await recommendSettings(ws);
    const res = await nextBundles(ws, { criterion: 'same-entity', reason: "'은빛 열쇠'에 대한 질문이에요." });
    expect(res.text).toMatch(/^확인할 게 1가지 있어요\./);
    expect(res.text).toMatch(/1\. 세아의 '은빛 열쇠'\(1화\)는 언제쯤 회수할 계획인가요\?/);
    expect(res.text).toMatch(/근거: 1화 “/);
    expect(res.text).toMatch(/추천: \d+~?\d*화 무렵 — /);
    expect(res.text).toMatch(/① 추천대로 {2}② 다른 화\(직접 입력\)/);
    expect(res.text).toMatch(/기한은 안 정해도 괜찮아요/);
    expect(res.numbers['1']).toBe((await loadQuestions(ws)).questions[0]!.id);
    expect((await loadQuestions(ws)).bundles).toHaveLength(1);
  });
});
