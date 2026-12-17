import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { applyWithHistory, initWorkspace, openWorkspace, NH_PATHS, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { confirmObservations } from '../src/core/ledger.js';
import { computeIndex } from '../src/core/index-build.js';
import { SnapshotStore } from '../src/core/history/snapshot.js';
import { checkpoint, checkpointAuthorFiles, listHistory, previewRestore, restoreOp, STATE_TITLE } from '../src/core/history/index.js';
import { dispatchHook } from '../src/hooks/index.js';
import { hooksOffNotice, workspaceStatus } from '../src/core/status.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

const chapter = '원고/1화.md';
const setting = '설정집/세계 규칙/달빛 각인.md';

async function workspace(mode: 'local-plain' | 'local-git'): Promise<Workspace> {
  const dir = await copyFixture();
  dirs.push(dir);
  if (mode === 'local-git') {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    execFileSync('git', ['init', '-q'], { cwd: dir, env });
    execFileSync('git', ['config', 'user.name', 'tester'], { cwd: dir, env });
    execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: dir, env });
  }
  const ws = (await initWorkspace(dir, { mode, title: '달의 성' })).workspace;
  await scanSources(ws);
  return ws;
}

describe('SnapshotStore checkpoint(마지막 기록 이후 변경을 남김)', () => {
  it('처음은 추가로, 무변경은 엔트리 없음, 변경 후에는 엔트리가 생기고 되돌릴 수 있다', async () => {
    const ws = await workspace('local-plain');
    const original = await fs.readFile(ws.abs(setting), 'utf8');

    const first = await checkpoint(ws, '첫 기록', [setting]);
    expect(first.preserved).toBe(true);
    expect(first.entry?.paths).toEqual([setting]);
    const firstPlan = await previewRestore(ws, first.entry!.id);
    expect(firstPlan.files[0]).toMatchObject({ path: setting, restoreToSha: null });

    const again = await checkpoint(ws, '변경 없음', [setting]);
    expect(again).toEqual({ entry: null, preserved: true });

    await fs.writeFile(ws.abs(setting), `${original}\n- 작가가 바깥에서 고친 줄\n`);
    const changed = await checkpoint(ws, '바깥 변경 보존', [setting]);
    expect(changed.entry).not.toBeNull();

    const plan = await previewRestore(ws, changed.entry!.id);
    expect(plan.files[0]!.restoreToSha).toBe(firstPlan.files[0]!.afterSha);
    const expected = Object.fromEntries(plan.files.map((f) => [f.path, f.currentSha]));
    const restored = await restoreOp(ws, changed.entry!.id, expected);
    expect(restored.preserved).toBe(true);
    expect(await fs.readFile(ws.abs(setting), 'utf8')).toBe(original);
  });
});

describe('Stop 훅 체크포인트', () => {
  it('local-plain: 바뀐 작가 파일만 멱등으로 보존하고 원고 내용은 건드리지 않는다', async () => {
    const ws = await workspace('local-plain');
    const before = await fs.readFile(ws.abs(chapter));

    expect((await dispatchHook('Stop', { cwd: ws.root })).output).toEqual({});
    const h1 = await listHistory(ws, 50);
    const start = h1.find((e) => e.nhOp === 'baseline');
    expect(start?.title).toMatch(/작품 파일 기록 시작/);
    expect(start?.paths).toContain(chapter);

    // 두 번째 Stop: 바뀐 게 없으니 새 기록 없음.
    await dispatchHook('Stop', { cwd: ws.root });
    expect((await listHistory(ws, 50)).length).toBe(h1.length);

    // 작가가 원고를 고친 뒤 Stop → 그 파일 하나만 기록.
    await fs.appendFile(ws.abs(chapter), '\n작가가 덧붙인 문장.\n');
    await dispatchHook('Stop', { cwd: ws.root });
    const h3 = await listHistory(ws, 50);
    expect(h3.length).toBe(h1.length + 1);
    expect(h3[0]).toMatchObject({ nhOp: 'checkpoint', paths: [chapter] });
    expect(h3[0]!.title).toMatch(/바뀐 파일 보존\(1개\)/);
    expect((await fs.readFile(ws.abs(chapter))).subarray(0, before.length).equals(before)).toBe(true);
  });

  it('작품 등록 직후 checkpointAuthorFiles가 기존 문서를 첫 커밋으로 남기고, 이어진 Stop은 기록하지 않는다', async () => {
    const ws = await workspace('local-git');
    const base = await checkpointAuthorFiles(ws);
    expect(base.result?.preserved).toBe(true);
    expect(base.changed).toContain(chapter);
    const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws.root, encoding: 'utf8' }).trim();
    const after = head();
    const status = execFileSync('git', ['status', '--porcelain', '--', '설정집', '줄거리', '원고'], { cwd: ws.root, encoding: 'utf8' });
    expect(status.trim()).toBe('');
    await dispatchHook('Stop', { cwd: ws.root });
    expect(head()).toBe(after);
  });

  it('local-git: 바뀐 파일만 커밋한다', async () => {
    const ws = await workspace('local-git');
    await dispatchHook('Stop', { cwd: ws.root });
    await fs.appendFile(ws.abs(setting), '\n- 바깥에서 추가\n');
    await dispatchHook('Stop', { cwd: ws.root });
    const files = execFileSync('git', ['-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD'], { cwd: ws.root, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    expect(files).toEqual([setting]);
    const status = execFileSync('git', ['status', '--porcelain', '--', '설정집', '원고'], { cwd: ws.root, encoding: 'utf8' });
    expect(status.trim()).toBe('');
  });

  it('nh 작업과 되돌리기가 이미 기록한 문서 변경을 다음 Stop이 다시 잡지 않는다(작가 이력에 빈 체크포인트 없음)', async () => {
    const ws = await workspace('local-git');
    await dispatchHook('Stop', { cwd: ws.root });
    const original = await fs.readFile(ws.abs(setting), 'utf8');
    const op = await applyWithHistory(ws, { title: '반영 테스트', nhOp: 'reflect', paths: [setting] }, async () => {
      await fs.writeFile(ws.abs(setting), `${original}\n- 반영된 줄\n`);
    });
    expect(op.preserved).toBe(true);
    // 턴 기록(보존 상태)이 바뀌어 Stop이 실제로 커밋을 만드는 경우에도 제목이 작가 체크포인트가 되면 안 된다.
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '반영해줘', turn_id: 't1', session_id: 's1' });
    await dispatchHook('Stop', { cwd: ws.root });
    let titles = (await listHistory(ws, 50)).map((e) => e.title);
    expect(titles[0]).toBe('반영 테스트');

    const plan = await previewRestore(ws, op.entry!.id);
    const restored = await restoreOp(ws, op.entry!.id, Object.fromEntries(plan.files.map((f) => [f.path, f.currentSha])));
    expect(restored.preserved).toBe(true);
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '되돌려줘', turn_id: 't2', session_id: 's1' });
    await dispatchHook('Stop', { cwd: ws.root });
    titles = (await listHistory(ws, 50)).map((e) => e.title);
    expect(titles[0]).toMatch(/^되돌리기: /);
    expect(titles.some((t) => /작업 중 바뀐 파일 보존/.test(t))).toBe(false);
  });
});

describe('훅이 꺼진 것 같을 때 알림', () => {
  it('작가 입력 기록이 없거나 30분보다 오래됐으면 Codex 상태 요약에 안내하고, 방금 기록됐으면 말하지 않는다', async () => {
    const ws = await workspace('local-plain');
    const none = await workspaceStatus(ws, { expectHooks: true });
    expect(none.hooks).toEqual({ lastTurnAt: null, likelyOff: true });
    expect(none.summary.join('\n')).toContain('Hooks');
    expect((await workspaceStatus(ws)).hooks.likelyOff).toBe(false);

    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '상태 보여줘', turn_id: 't1', session_id: 's1' });
    const fresh = await workspaceStatus(ws, { expectHooks: true });
    expect(fresh.hooks.likelyOff).toBe(false);
    expect(await hooksOffNotice(ws)).toBeNull();
    const later = new Date(Date.parse(fresh.hooks.lastTurnAt!) + 31 * 60 * 1000);
    expect((await workspaceStatus(ws, { expectHooks: true, now: later })).hooks.likelyOff).toBe(true);
    expect(await hooksOffNotice(ws, later)).toMatch(/신뢰/);
  });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

async function addObservation(ws: Workspace, quote = '각인은 달빛 아래에서만 깨어난다.'): Promise<string> {
  const { accepted } = await ingestObservations(ws, [{
    axis: 'entity', entityType: 'rule', name: '달빛 각인', aliases: [],
    evidence: [{ doc: setting, quote }],
  }], 'model');
  return accepted[0]!.id;
}

describe('.nh 보존 상태 기록', () => {
  it('local-git: Stop이 바뀐 보존 상태만 state 커밋 하나로 남기고, 그대로면 커밋하지 않는다', async () => {
    const ws = await workspace('local-git');
    await dispatchHook('Stop', { cwd: ws.root });
    const afterFirst = git(ws.root, 'rev-parse', 'HEAD').trim();

    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '이 작품 정리해 줘', turn_id: 't1' });
    await addObservation(ws);
    await dispatchHook('Stop', { cwd: ws.root });
    expect(git(ws.root, 'rev-list', '--count', `${afterFirst}..HEAD`).trim()).toBe('1');
    const body = git(ws.root, 'log', '-1', '--format=%B');
    expect(body.startsWith(STATE_TITLE)).toBe(true);
    expect(body).toContain('Nh-Op: state');
    const files = git(ws.root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
    expect(files).toEqual([NH_PATHS.observations, NH_PATHS.turnsLog]);
    // 보존 상태는 모두 커밋됐고, 파생물(index/·cache/)은 무시된다.
    expect(git(ws.root, 'status', '--porcelain', '--untracked-files=all', '--', '.nh').trim()).toBe('');
    expect(git(ws.root, 'check-ignore', '--', '.nh/index/sources.json').trim()).toBe('.nh/index/sources.json');

    const head = git(ws.root, 'rev-parse', 'HEAD').trim();
    await dispatchHook('Stop', { cwd: ws.root });
    expect(git(ws.root, 'rev-parse', 'HEAD').trim()).toBe(head);
    // 작가용 이력 목록에는 state 기록이 보이지 않는다.
    expect((await listHistory(ws, 50)).some((e) => e.nhOp === 'state')).toBe(false);
  });

  it('관찰은 .nh/index/를 지우거나 저장소를 복제해도 남고, 색인은 관찰 + 원장으로 다시 만든다', async () => {
    const ws = await workspace('local-git');
    const id = await addObservation(ws);
    await confirmObservations(ws, { ids: [id], op: 'confirm', approval: { via: 'cli', evidence: {} } });
    await dispatchHook('Stop', { cwd: ws.root });

    await fs.rm(ws.abs(NH_PATHS.index), { recursive: true, force: true });
    await scanSources(ws);
    const idx = await computeIndex(ws);
    expect(idx.observations.find((o) => o.id === id)?.status).toBe('confirmed');

    const parent = await makeTmp();
    dirs.push(parent);
    const clone = path.join(parent, 'clone');
    git(parent, 'clone', '-q', ws.root, clone);
    const cws = await openWorkspace(clone);
    await scanSources(cws);
    const cidx = await computeIndex(cws);
    expect(cidx.observations.find((o) => o.id === id)?.status).toBe('confirmed');
    expect(await fs.readFile(cws.abs(NH_PATHS.turnsLog), 'utf8').catch(() => '')).toBe(await fs.readFile(ws.abs(NH_PATHS.turnsLog), 'utf8').catch(() => ''));
  });

  it('작가 파일 기록에 함께 담긴 보존 상태는 되돌리기가 덮어쓰지 않는다', async () => {
    const ws = await workspace('local-git');
    const plot = '줄거리/복선.md';
    await dispatchHook('Stop', { cwd: ws.root });
    const original = await fs.readFile(ws.abs(plot), 'utf8');
    await fs.appendFile(ws.abs(plot), '\n작가가 덧붙인 문장.\n');
    await addObservation(ws);
    await dispatchHook('Stop', { cwd: ws.root });
    const files = git(ws.root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
    expect(files).toEqual([NH_PATHS.observations, plot].sort());
    const op = (await listHistory(ws, 50))[0]!;
    expect(op.nhOp).toBe('checkpoint');

    const observations = await fs.readFile(ws.abs(NH_PATHS.observations), 'utf8');
    const preview = await previewRestore(ws, op.id);
    expect(preview.files.map((f) => f.path)).toEqual([plot]);
    const res = await restoreOp(ws, op.id, Object.fromEntries(preview.files.map((f) => [f.path, f.currentSha])));
    expect(res.preserved).toBe(true);
    expect(await fs.readFile(ws.abs(plot), 'utf8')).toBe(original);
    expect(await fs.readFile(ws.abs(NH_PATHS.observations), 'utf8')).toBe(observations);
  });

  it('local-plain: Stop이 바뀐 보존 상태를 state 스냅샷으로 남기고, 그대로면 남기지 않는다', async () => {
    const ws = await workspace('local-plain');
    await dispatchHook('Stop', { cwd: ws.root });
    const store = new SnapshotStore(ws.root);
    const n0 = (await store.history({ limit: 1000 })).length;

    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '이 작품 정리해 줘', turn_id: 't1' });
    await addObservation(ws);
    await dispatchHook('Stop', { cwd: ws.root });
    const all = await store.history({ limit: 1000 });
    expect(all.length).toBe(n0 + 1);
    expect(all[0]).toMatchObject({ nhOp: 'state', title: STATE_TITLE });
    expect([...all[0]!.paths].sort()).toEqual([NH_PATHS.observations, NH_PATHS.turnsLog]);
    const plan = await previewRestore(ws, all[0]!.id);
    expect(plan.blocked.length).toBeGreaterThan(0);

    await dispatchHook('Stop', { cwd: ws.root });
    expect((await store.history({ limit: 1000 })).length).toBe(n0 + 1);
    expect((await listHistory(ws, 50)).some((e) => e.nhOp === 'state')).toBe(false);
  });
});
