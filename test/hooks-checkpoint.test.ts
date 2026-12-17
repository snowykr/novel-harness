import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { checkpoint, checkpointAuthorFiles, listHistory, previewRestore, restoreOp } from '../src/core/history/index.js';
import { dispatchHook } from '../src/hooks/index.js';
import { copyFixture, rmTmp } from './helpers.js';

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
    const start = h1.find((e) => e.nhOp === 'checkpoint');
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
});
