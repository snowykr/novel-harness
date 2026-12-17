import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { applyWithHistory, initWorkspace, type Workspace } from '../src/core/workspace.js';
import { readSource, scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { makeLocator, verifyQuote } from '../src/core/locator.js';
import { loadQuestions } from '../src/core/questions-file.js';
import type { Locator } from '../src/core/types.js';
import { checkpointAuthorFiles, listHistory, previewRestore, restoreOp } from '../src/core/history/index.js';
import { raiseQuestions } from '../src/questions/raise.js';
import { answerQuestions } from '../src/questions/answer.js';
import { applyReflections, previewReflections, unreflectRestored } from '../src/questions/reflect.js';
import { copyFixture, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

const ROAD = '설정집/장소/길과 거리.md';
const TERMS = '설정집/용어와 호칭.md';
const PAYOFF = '줄거리/복선.md';
const DOCS = [ROAD, TERMS, PAYOFF];

async function setup(mode: 'local-git' | 'local-plain'): Promise<{ dir: string; ws: Workspace }> {
  const dir = await copyFixture();
  dirs.push(dir);
  if (mode === 'local-git') {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'tester');
    git(dir, 'config', 'user.email', 'tester@example.com');
  }
  const ws = (await initWorkspace(dir, { mode, title: '달의 성' })).workspace;
  await checkpointAuthorFiles(ws);
  return { dir, ws };
}

async function readAll(ws: Workspace): Promise<Record<string, Buffer>> {
  return Object.fromEntries(await Promise.all(DOCS.map(async (d) => [d, await fs.readFile(ws.abs(d))] as const)));
}

/** 세 문서에 한 줄씩 덧붙이는 반영 기록 하나. */
async function reflectThree(ws: Workspace) {
  const res = await applyWithHistory(ws, { title: '작가 답변 반영: 세 문서', nhOp: 'reflect', paths: DOCS }, async () => {
    for (const d of DOCS) await fs.appendFile(ws.abs(d), `\n- 반영한 줄(${d})\n`);
  });
  expect(res.entry?.paths.filter((p) => !p.startsWith('.nh/')).sort()).toEqual([...DOCS].sort());
  return res.entry!;
}

describe.each(['local-git', 'local-plain'] as const)('일부 되돌리기 (%s)', (mode) => {
  it('세 문서를 쓴 기록에서 복선 문서 하나만 되돌리고 나머지와 .nh 상태는 그대로 둔다', async () => {
    const { dir, ws } = await setup(mode);
    const before = await readAll(ws);
    const op = await reflectThree(ws);
    const after = await readAll(ws);
    const nhDecisions = await fs.readFile(ws.abs('.nh/decisions.jsonl'), 'utf8');
    const nhQuestions = await fs.readFile(ws.abs('.nh/questions.json'), 'utf8').catch(() => null);

    // 이력 목록이 기록마다 작품 문서를 보여 준다.
    const listed = (await listHistory(ws)).find((e) => e.id === op.id)!;
    expect([...listed.docs].sort()).toEqual([...DOCS].sort());

    await expect(previewRestore(ws, op.id, ['줄거리/없는 문서.md'])).rejects.toThrow('이 기록에서 바뀐 문서가 아니에요');

    const p = await previewRestore(ws, op.id, [PAYOFF.normalize('NFD')]);
    expect(p.files.map((f) => f.path)).toEqual([PAYOFF]);
    expect([...p.opDocs].sort()).toEqual([...DOCS].sort());
    expect([...p.untouched].sort()).toEqual([ROAD, TERMS].sort());
    expect(p.conflicts).toEqual([]);
    expect(p.files[0]!.diff).toMatchObject({ removedLines: 1, addedLines: 0, removedSample: [`- 반영한 줄(${PAYOFF})`] });
    expect(p.notes.join('\n')).toContain('그대로 둬요');

    const res = await restoreOp(ws, op.id, Object.fromEntries(p.files.map((f) => [f.path, f.currentSha])), { paths: [PAYOFF] });
    expect(res.preserved).toBe(true);
    expect(res.paths).toEqual([PAYOFF]);
    const now = await readAll(ws);
    expect(now[PAYOFF]).toEqual(before[PAYOFF]);
    expect(now[ROAD]).toEqual(after[ROAD]);
    expect(now[TERMS]).toEqual(after[TERMS]);
    expect(await fs.readFile(ws.abs('.nh/decisions.jsonl'), 'utf8')).toBe(nhDecisions);
    expect(await fs.readFile(ws.abs('.nh/questions.json'), 'utf8').catch(() => null)).toBe(nhQuestions);

    const top = (await listHistory(ws))[0]!;
    expect(top.nhOp).toBe('restore');
    expect(top.title).toBe('되돌리기: 작가 답변 반영: 세 문서 — 복선 문서만');
    expect(top.docs).toEqual([PAYOFF]);
    if (mode === 'local-git') {
      const body = git(dir, 'log', '-1', '--format=%B');
      expect(body).toContain('Nh-Op: restore');
      expect(body).toContain(`Nh-Restores: `);
      expect(body).toContain(`Nh-Restore-Paths: ${PAYOFF}`);
      expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n')).toEqual([PAYOFF]);
    }
  });

  it('이 기록 뒤에 다른 기록이 그 문서를 또 바꿨으면 작가가 다시 확인해야 되돌린다', async () => {
    const { ws } = await setup(mode);
    const op = await reflectThree(ws);
    await applyWithHistory(ws, { title: '작가 답변 반영: 복선 보강', nhOp: 'reflect', paths: [PAYOFF] }, async () => {
      await fs.appendFile(ws.abs(PAYOFF), '- 나중에 더한 줄\n');
    });
    const later = await readAll(ws);

    // 다른 문서만 고르면 충돌 없음
    const quiet = await previewRestore(ws, op.id, [ROAD]);
    expect(quiet.conflicts).toEqual([]);

    const p = await previewRestore(ws, op.id, [PAYOFF]);
    expect(p.conflicts).toEqual([PAYOFF]);
    expect(p.files[0]!.laterOps.map((o) => o.title)).toEqual(['작가 답변 반영: 복선 보강']);
    expect(p.notes.join('\n')).toContain('‘작가 답변 반영: 복선 보강’에서 또 바뀌었어요');
    expect(p.files[0]!.diff?.removedLines).toBe(2);
    const expected = Object.fromEntries(p.files.map((f) => [f.path, f.currentSha]));

    await expect(restoreOp(ws, op.id, expected, { paths: [PAYOFF] })).rejects.toThrow('이 기록 뒤에 또 바뀐 문서가 있어');
    expect((await readAll(ws))[PAYOFF]).toEqual(later[PAYOFF]);

    const res = await restoreOp(ws, op.id, expected, { paths: [PAYOFF], confirmLater: true });
    expect(res.paths).toEqual([PAYOFF]);
    const now = await readAll(ws);
    expect(now[PAYOFF]!.toString('utf8')).not.toContain('반영한 줄');
    expect(now[ROAD]).toEqual(later[ROAD]);
  });
});

async function loc(w: Workspace, doc: string, quote: string): Promise<Locator> {
  const src = await readSource(w, doc);
  const v = verifyQuote(src.text, quote);
  if (!v.ok) throw new Error(`quote not found: ${quote}`);
  return makeLocator({ doc, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v });
}

describe('일부 되돌리기와 반영 상태', () => {
  it('되돌린 문서의 답만 미반영으로 돌아가고 다른 문서에 반영한 답은 그대로다', async () => {
    const { ws } = await setup('local-git');
    await scanSources(ws);
    const obs = await ingestObservations(ws, [
      {
        axis: 'promise', label: '은빛 열쇠', state: 'active',
        plantedIn: { doc: '원고/1화.md', quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' },
        evidence: [{ doc: '원고/1화.md', quote: '세아는 은빛 열쇠를 목걸이 줄에 꿰어 목에 걸었다.' }],
      },
      { axis: 'entity', entityType: 'character', name: '강도윤', evidence: [{ doc: '설정집/인물/강도윤.md', quote: '도윤. 별칭: 단장(은월기사단 단장).' }] },
    ], 'test');
    const ids = Object.fromEntries(obs.accepted.map((a) => [a.axis, a.id]));
    const [payoff, honor] = (await raiseQuestions(ws, [
      {
        kind: 'payoff-plan', target: { entity: ids.promise! },
        question: "세아의 '은빛 열쇠'(1화)는 언제쯤 회수할 계획인가요?",
        options: ['추천대로', '다른 화(직접 입력)', '아직 모름', '회수 안 함(미끼)'],
        reason: '회수 계획이 문서 어디에도 없어요.', raisedBy: 'promise.no-payoff-plan',
        evidence: [await loc(ws, '원고/1화.md', '"세아야, 언젠가 이 열쇠가 맞는 문을 찾게 될 거란다. 그 문을 열지 말지는 네가 정하렴."')],
      },
      {
        kind: 'intent', target: { entity: ids.entity! },
        question: "도윤이 5화에서 세아를 '세아야'라고 불러요. 의도인가요?", options: ['의도', '실수'],
        reason: '1화에서는 아가씨였어요.', raisedBy: 'term.honorific-change',
        evidence: [await loc(ws, '원고/5화.md', '"세아야, 이제 쉬어라. 밤새 한숨도 못 잤잖아."')],
      },
    ])).raised;
    await answerQuestions(ws, {
      userQuote: '1번 9~10화쯤, 2번 의도야',
      confirmText: '이렇게 기록할게요: … 맞나요?',
      confirmQuote: '맞아',
      entries: [
        { questionId: payoff!.id, interpretation: { action: 'answer', text: '회수 계획 9~10화 무렵(기한 아님)', plan: 'window', window: { from: 9, to: 10 } } },
        { questionId: honor!.id, interpretation: { action: 'answer', choice: 1, text: '아가씨 → 세아야(5화부터, 의도)', label: '도윤이 세아를 부르는 말', reflect: { doc: TERMS } } },
      ],
    });
    const plans = await previewReflections(ws);
    expect(plans.map((x) => x.doc).sort()).toEqual([TERMS, PAYOFF].sort());
    const payoffBefore = await fs.readFile(ws.abs(PAYOFF));
    await applyReflections(ws, plans.map((x) => ({ questionId: x.questionId, previewHash: x.previewHash! })));
    // 진짜 Codex 앱과 같은 모양: 반영 기록 하나에 문서 여러 개
    const op = (await listHistory(ws)).find((h) => h.nhOp === 'reflect')!;
    expect([...op.docs].sort()).toEqual([TERMS, PAYOFF].sort());

    const p = await previewRestore(ws, op.id, [PAYOFF]);
    expect(p.files.map((f) => f.path)).toEqual([PAYOFF]);
    const res = await restoreOp(ws, op.id, Object.fromEntries(p.files.map((f) => [f.path, f.currentSha])), { paths: [PAYOFF] });
    expect(await fs.readFile(ws.abs(PAYOFF))).toEqual(payoffBefore);
    expect(await unreflectRestored(ws, res.paths)).toEqual([payoff!.id]);
    const qs = (await loadQuestions(ws)).questions;
    expect(qs.find((q) => q.id === payoff!.id)!.reflection).toBe('미반영');
    expect(qs.find((q) => q.id === honor!.id)!.reflection).toBe('반영됨');
    expect((await fs.readFile(ws.abs(TERMS), 'utf8'))).toContain('도윤이 세아를 부르는 말');
  });
});
