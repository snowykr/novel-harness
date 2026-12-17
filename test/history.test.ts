import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initWorkspace, applyWithHistory, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { confirmObservations } from '../src/core/ledger.js';
import { listHistory, previewRestore, restoreOp } from '../src/core/history/index.js';
import { SnapshotStore } from '../src/core/history/snapshot.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

const settingFile = '설정집/세계 규칙/달빛 각인.md';

async function editSetting(ws: Workspace, text: string) {
  return applyWithHistory(ws, { title: '설정집 반영: 달빛 각인', nhOp: 'reflect', paths: [settingFile] }, async () => {
    await fs.writeFile(ws.abs(settingFile), text);
  });
}

describe('GitStore', () => {
  it('지정 경로만 커밋하고 무관한 staged 파일은 그대로 둔다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'tester');
    git(dir, 'config', 'user.email', 'tester@example.com');
    const ws = (await initWorkspace(dir, { mode: 'local-git', title: '달의 성' })).workspace;
    await scanSources(ws);

    // 작가가 따로 staged 해 둔 파일(우리와 무관)
    await fs.writeFile(path.join(dir, '아이디어', '작가 메모.md'), '나중에 쓸 장면\n');
    git(dir, 'add', '--', '아이디어/작가 메모.md');

    const { accepted } = await ingestObservations(ws, [{
      axis: 'entity', entityType: 'rule', name: '달빛 각인', aliases: [],
      evidence: [{ doc: settingFile, quote: '각인은 달빛 아래에서만 깨어난다.' }],
    }], 'm');
    const res = await confirmObservations(ws, { ids: [accepted[0]!.id], op: 'confirm', approval: { via: 'cli', evidence: {} } });
    expect(res.history.preserved).toBe(true);
    expect(res.history.unrelatedStaged).toEqual(['아이디어/작가 메모.md']);

    const files = git(dir, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n');
    // 확정 기록에는 바뀐 보존 상태(이번에 제출된 관찰)가 함께 담긴다.
    expect(files).toEqual(['.nh/decisions.jsonl', '.nh/observations.json']);
    const body = git(dir, 'log', '-1', '--format=%B');
    expect(body).toContain('Nh-Op: confirm');
    expect(body).toMatch(/^설정 확정: 달빛 각인/);
    const staged = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
    expect(staged).toEqual(['아이디어/작가 메모.md']);
    // 원고·설정집은 커밋되지 않았다(작가 파일은 우리가 add 하지 않는다)
    expect(git(dir, 'ls-files', '--', '원고').trim()).toBe('');

    const hist = await listHistory(ws);
    expect(hist.map((h) => h.nhOp)).toEqual(['confirm', 'init']);
  });

  it('되돌리기는 새 커밋으로 남기고, 확정 기록은 되돌리지 않는다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-git' })).workspace;
    const original = await fs.readFile(ws.abs(settingFile), 'utf8');
    const first = await editSetting(ws, `${original}\n- 예외: 월식 밤\n`);
    expect(first.entry?.paths).toEqual([settingFile]);
    const second = await editSetting(ws, `${original}\n- 예외: 월식 밤\n- 대가 강화\n`);
    expect(second.entry).not.toBeNull();

    const preview = await previewRestore(ws, second.entry!.id);
    expect(preview.blocked).toEqual([]);
    expect(preview.files[0]).toMatchObject({ path: settingFile, changedSinceOp: false });
    const expected = Object.fromEntries(preview.files.map((f) => [f.path, f.currentSha]));

    await expect(restoreOp(ws, second.entry!.id, { [settingFile]: 'deadbeef' })).rejects.toThrow('미리보기 뒤에 파일이 바뀌어');
    const res = await restoreOp(ws, second.entry!.id, expected);
    expect(res.preserved).toBe(true);
    expect(await fs.readFile(ws.abs(settingFile), 'utf8')).toBe(`${original}\n- 예외: 월식 밤\n`);
    expect(git(dir, 'log', '-1', '--format=%B')).toContain(`Nh-Restores: `);
    // 등록 · 작가 파일 먼저 보존(작업 전, 아직 기록되지 않은 설정 문서) · 반영 두 번 · 되돌리기
    expect(git(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('5');
    expect((await listHistory(ws)).map((h) => h.title)).toContain('작업 전 바뀐 파일 보존(1개)');

    const init = (await listHistory(ws)).find((h) => h.nhOp === 'init')!;
    const p = await previewRestore(ws, init.id);
    expect(p.blocked.join('\n')).toContain('확정 기록은 되돌리지 않아요');
    await expect(restoreOp(ws, init.id, {})).rejects.toThrow('확정 기록은 되돌리지 않아요');
  });
});

describe('SnapshotStore', () => {
  it('내용 주소로 이전본을 보관하고 미리보기 확인값으로 되돌린다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-plain' })).workspace;
    const original = await fs.readFile(ws.abs(settingFile));
    const op = await editSetting(ws, '완전히 바뀐 규칙\n');
    expect(op.entry?.paths).toEqual([settingFile]);
    const objects = await fs.readdir(path.join(dir, '.nh', 's', 'objects'));
    expect(objects.length).toBeGreaterThanOrEqual(2);

    const hist = await listHistory(ws);
    expect(hist[0]!.nhOp).toBe('reflect');
    const preview = await previewRestore(ws, op.entry!.id);
    expect(preview.files[0]!.restoreToSha).not.toBeNull();
    const expected = Object.fromEntries(preview.files.map((f) => [f.path, f.currentSha]));

    // 미리보기 뒤에 바뀌면 거부
    await fs.writeFile(ws.abs(settingFile), '또 바뀜\n');
    await expect(restoreOp(ws, op.entry!.id, expected)).rejects.toThrow('미리보기 뒤에 파일이 바뀌어');
    const preview2 = await previewRestore(ws, op.entry!.id);
    expect(preview2.files[0]!.changedSinceOp).toBe(true);
    expect(preview2.conflicts).toEqual([settingFile]);
    expect(preview2.files[0]!.laterOps).toEqual([]);
    expect(preview2.notes.join('\n')).toContain('직접 또 고친 내용');
    const expected2 = Object.fromEntries(preview2.files.map((f) => [f.path, f.currentSha]));
    // 그 뒤 변경도 사라지므로 작가가 다시 확인해야 한다.
    await expect(restoreOp(ws, op.entry!.id, expected2)).rejects.toThrow('이 기록 뒤에 또 바뀐 문서가 있어');
    const res = await restoreOp(ws, op.entry!.id, expected2, { confirmLater: true });
    expect(res.preserved).toBe(true);
    expect(await fs.readFile(ws.abs(settingFile))).toEqual(original);
    expect((await listHistory(ws))[0]!.nhOp).toBe('restore');
  });

  it('손상된 이전본으로는 되돌리지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-plain' })).workspace;
    await fs.mkdir(ws.abs('설정집'), { recursive: true });
    const rel = '설정집/메모.md';
    await fs.writeFile(ws.abs(rel), '처음\n');
    const store = new SnapshotStore(dir);
    const op = await store.apply({ title: '메모', nhOp: 'reflect', paths: [rel] }, async () => {
      await fs.writeFile(ws.abs(rel), '다음\n');
    });
    const preview = await store.previewRestore(op.entry!.id);
    await fs.writeFile(path.join(dir, '.nh', 's', 'objects', preview.files[0]!.restoreToSha!), '변조');
    await expect(store.restore(op.entry!.id, { [rel]: { current: preview.files[0]!.currentSha, restoreTo: preview.files[0]!.restoreToSha } })).rejects.toThrow('손상');
    expect(await fs.readFile(ws.abs(rel), 'utf8')).toBe('다음\n');
  });

  it('바뀐 것이 없으면 기록을 남기지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    await initWorkspace(dir, { mode: 'local-plain' });
    const store = new SnapshotStore(dir);
    const res = await store.apply({ title: '없음', nhOp: 'checkpoint', paths: ['.nh/config.json'] }, async () => {});
    expect(res).toEqual({ entry: null, preserved: true });
  });
});
