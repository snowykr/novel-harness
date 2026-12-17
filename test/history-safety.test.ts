import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyWithHistory, initWorkspace, NH_PATHS, type Workspace } from '../src/core/workspace.js';
import { checkpoint, checkpointAuthorFiles, listHistory, previewRestore, restoreOp } from '../src/core/history/index.js';
import { GitStore } from '../src/core/history/git.js';
import { sha256 } from '../src/core/hash.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

const SETTING = '설정집/세계 규칙/달빛 각인.md';
const PLOT = '줄거리/복선.md';
const CHAPTER = '원고/1화.md';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

async function setup(mode: 'local-git' | 'local-plain', prepare?: (dir: string) => Promise<void>): Promise<Workspace> {
  const dir = await copyFixture();
  dirs.push(dir);
  if (mode === 'local-git') {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'tester');
    git(dir, 'config', 'user.email', 'tester@example.com');
  }
  if (prepare) await prepare(dir);
  const ws = (await initWorkspace(dir, { mode, title: '달의 성' })).workspace;
  await checkpointAuthorFiles(ws);
  return ws;
}

const reflect = (ws: Workspace, rel: string, line: string) =>
  applyWithHistory(ws, { title: `반영: ${line}`, nhOp: 'reflect', paths: [rel] }, async () => {
    await fs.appendFile(ws.abs(rel), `${line}\n`);
  });

const expectedOf = (p: { files: { path: string; currentSha: string | null }[] }) => Object.fromEntries(p.files.map((f) => [f.path, f.currentSha]));

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(() => true, () => false);
}

describe.each(['local-git', 'local-plain'] as const)('기록 안 된 작가 수정 보존 (%s)', (mode) => {
  it('Stop 뒤 작가가 고친 문서를 nh 작업이 다시 쓰면, 그 작업을 되돌려도 작가 수정은 남는다', async () => {
    const ws = await setup(mode);
    await fs.appendFile(ws.abs(SETTING), '- 작가가 직접 쓴 줄\n');
    const authored = await fs.readFile(ws.abs(SETTING));
    const op = await reflect(ws, SETTING, '- 반영한 줄');
    expect(op.preserved).toBe(true);
    const titles = (await listHistory(ws, 50)).map((e) => e.title);
    expect(titles.slice(0, 2)).toEqual(['반영: - 반영한 줄', '작업 전 바뀐 파일 보존(1개)']);

    const p = await previewRestore(ws, op.entry!.id);
    expect(p.conflicts).toEqual([]);
    const res = await restoreOp(ws, op.entry!.id, expectedOf(p));
    expect(res.preserved).toBe(true);
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(authored);
  });

  it('confirmLater로 기록 안 된 수정을 덮어써도, 그 수정은 먼저 기록돼 되돌리기를 다시 되돌리면 돌아온다', async () => {
    const ws = await setup(mode);
    const op = await reflect(ws, SETTING, '- 반영한 줄');
    await fs.appendFile(ws.abs(SETTING), '- 나중에 작가가 쓴 줄\n');
    const authored = await fs.readFile(ws.abs(SETTING));
    const p = await previewRestore(ws, op.entry!.id);
    expect(p.conflicts).toEqual([SETTING]);
    const res = await restoreOp(ws, op.entry!.id, expectedOf(p), { confirmLater: true });
    expect(res.preserved).toBe(true);
    expect((await fs.readFile(ws.abs(SETTING), 'utf8'))).not.toContain('나중에 작가가 쓴 줄');

    const [undo, pre] = await listHistory(ws, 50);
    expect(undo!.nhOp).toBe('restore');
    expect(pre!.title).toBe('작업 전 바뀐 파일 보존(1개)');
    const back = await previewRestore(ws, undo!.id);
    expect(back.files[0]!.restoreToSha).toBe(sha256(authored));
    await restoreOp(ws, undo!.id, expectedOf(back));
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(authored);
  });
});

describe('기준 기록과 원고', () => {
  it.each(['local-git', 'local-plain'] as const)('작품 등록 때의 첫 기록은 되돌리지 않고 이유를 알린다 (%s)', async (mode) => {
    const ws = await setup(mode);
    const base = (await listHistory(ws, 50)).find((e) => e.nhOp === 'baseline')!;
    expect(base.title).toMatch(/^작품 파일 기록 시작/);
    expect(base.docs).toContain(CHAPTER);
    const p = await previewRestore(ws, base.id);
    expect(p.files).toEqual([]);
    expect(p.blocked.join('\n')).toContain('처음 등록할 때 남긴 기준 기록');
    await expect(restoreOp(ws, base.id, {})).rejects.toThrow('처음 등록할 때 남긴 기준 기록');
    expect(await exists(ws.abs(CHAPTER))).toBe(true);
    expect(await exists(ws.abs(SETTING))).toBe(true);
  });

  it.each(['local-git', 'local-plain'] as const)('원고는 되돌리지 않는다: 전체 되돌리기에서 빠지고, 원고를 고르면 거부한다 (%s)', async (mode) => {
    const ws = await setup(mode);
    const newChapter = '원고/6화.md';
    await fs.writeFile(ws.abs(newChapter), '새로 쓴 6화.\n');
    const settingBefore = await fs.readFile(ws.abs(SETTING));
    await fs.appendFile(ws.abs(SETTING), '- 바깥에서 고친 줄\n');
    const cp = await checkpointAuthorFiles(ws);
    const op = cp.result!.entry!;
    expect(op.nhOp).toBe('checkpoint');

    await expect(previewRestore(ws, op.id, [newChapter])).rejects.toThrow('원고(6화)는 되돌리지 않아요');
    const p = await previewRestore(ws, op.id);
    expect(p.files.map((f) => f.path)).toEqual([SETTING]);
    expect(p.untouched).toContain(newChapter);
    expect(p.notes.join('\n')).toContain('원고(6화)는 되돌리지 않고 그대로 둬요');
    const res = await restoreOp(ws, op.id, expectedOf(p));
    expect(res.paths).toEqual([SETTING]);
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(settingBefore);
    expect(await fs.readFile(ws.abs(newChapter), 'utf8')).toBe('새로 쓴 6화.\n');

    // 원고만 바꾼 기록은 막힌다.
    await fs.appendFile(ws.abs(CHAPTER), '\n작가가 덧붙인 문장.\n');
    const only = (await checkpointAuthorFiles(ws)).result!.entry!;
    const q = await previewRestore(ws, only.id);
    expect(q.files).toEqual([]);
    expect(q.blocked.join('\n')).toContain('원고는 되돌리지 않아요');
    await expect(restoreOp(ws, only.id, {})).rejects.toThrow('원고는 되돌리지 않아요');
  });
});

describe('되돌리기 락', () => {
  it('되돌리기 뒤 할 일(질문함 맞추기)은 같은 작품 락 안에서 돈다', async () => {
    const ws = await setup('local-plain');
    const op = await reflect(ws, SETTING, '- 반영한 줄');
    const p = await previewRestore(ws, op.entry!.id);
    let lockHeld = false;
    let seen: string[] = [];
    await restoreOp(ws, op.entry!.id, expectedOf(p), {
      afterRestore: async (paths) => {
        lockHeld = await exists(ws.abs(NH_PATHS.lock));
        seen = paths;
      },
    });
    expect(lockHeld).toBe(true);
    expect(seen).toEqual([SETTING]);
    expect(await exists(ws.abs(NH_PATHS.lock))).toBe(false);
  });
});

describe.each(['local-git', 'local-plain'] as const)('쓰기 도중 실패 (%s)', (mode) => {
  it('두 번째 파일에서 실패하면 첫 파일을 되돌리고 기록을 남기지 않는다', async () => {
    const ws = await setup(mode);
    const before = await fs.readFile(ws.abs(SETTING));
    const n = (await listHistory(ws, 200)).length;
    await expect(
      applyWithHistory(ws, { title: '반영: 두 문서', nhOp: 'reflect', paths: [SETTING, PLOT] }, async () => {
        await fs.writeFile(ws.abs(SETTING), '덮어쓴 내용\n');
        throw new Error('두 번째 문서 쓰기 실패');
      }),
    ).rejects.toThrow('두 번째 문서 쓰기 실패');
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(before);
    expect((await listHistory(ws, 200)).length).toBe(n);
    expect(await exists(path.join(ws.root, '.nh', 's', 'pending.json'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('되돌리기도 실패하면 미보존으로 남기고 알린다', async () => {
    const ws = await setup(mode);
    const memo = '아이디어/메모.md';
    const memoDir = path.dirname(ws.abs(memo));
    try {
      const err = (await applyWithHistory(ws, { title: '반영: 메모', nhOp: 'reflect', paths: [memo] }, async () => {
        await fs.writeFile(ws.abs(memo), '덮어쓴 내용\n');
        await fs.chmod(memoDir, 0o555);
        throw new Error('쓰기 실패');
      }).then(
        () => ({ code: 'no-error', message: '' }),
        (e: unknown) => e as { code?: string; message: string },
      ));
      expect(err.code).toBe('write-rollback-failed');
      expect(err.message).toContain('미보존');
    } finally {
      await fs.chmod(memoDir, 0o755);
    }
    const unsaved = JSON.parse(await fs.readFile(ws.abs(NH_PATHS.unsaved), 'utf8')) as { paths: string[] }[];
    expect(unsaved.at(-1)!.paths).toEqual([memo]);
    if (mode === 'local-plain') expect(await exists(path.join(ws.root, '.nh', 's', 'pending.json'))).toBe(true);
  });
});

describe('Git이 무시하는 작가 파일', () => {
  const SECRET = '설정집/비밀.md';
  const ignoreSecret = async (dir: string) => {
    await fs.writeFile(path.join(dir, '설정집', '비밀.md'), '숨긴 설정\n');
    await fs.appendFile(path.join(dir, '.git', 'info', 'exclude'), '비밀.md\n');
  };

  it('체크포인트는 기록하지 못한 파일을 미보존으로 알리고 기준값을 옮기지 않는다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    git(dir, 'init', '-q');
    await ignoreSecret(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-git' })).workspace;
    const cp = await checkpointAuthorFiles(ws);
    expect(cp.changed).toContain(SECRET);
    expect(cp.result!.preserved).toBe(false);
    expect(cp.result!.unsavedPaths).toEqual([SECRET]);
    expect(cp.result!.entry?.paths).toContain(CHAPTER);
    const cache = JSON.parse(await fs.readFile(ws.abs(NH_PATHS.checkpointCache), 'utf8')) as { files: Record<string, string> };
    expect(cache.files[SECRET]).toBeUndefined();
    expect(cache.files[CHAPTER]).toBeDefined();
    const unsaved = JSON.parse(await fs.readFile(ws.abs(NH_PATHS.unsaved), 'utf8')) as { paths: string[] }[];
    expect(unsaved.some((u) => u.paths.includes(SECRET))).toBe(true);
    // 다음 체크포인트도 다시 시도한다(조용히 '보존됨'이 되지 않는다).
    expect((await checkpointAuthorFiles(ws)).changed).toEqual([SECRET]);
  });

  it('기록할 수 없는 문서에는 nh 작업이 쓰지 않는다(먼저 남기지 못하면 멈춤)', async () => {
    const ws = await setup('local-git', ignoreSecret);
    await expect(reflect(ws, SECRET, '- 반영한 줄')).rejects.toThrow('먼저 기록하지 못해 작업을 멈췄어요');
    expect(await fs.readFile(ws.abs(SECRET), 'utf8')).toBe('숨긴 설정\n');
  });
});

describe('Git 이전본 읽기 실패', () => {
  async function wrapper(dir: string, failOn: string): Promise<string> {
    const bin = path.join(dir, 'fake-git.sh');
    await fs.writeFile(bin, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = "${failOn}" ]; then echo "fatal: simulated" >&2; exit 128; fi; done\nexec git "$@"\n`);
    await fs.chmod(bin, 0o755);
    return bin;
  }

  it.skipIf(process.platform === 'win32').each(['ls-tree', 'cat-file'])('%s가 실패해도 파일을 지우지 않고 멈춘다', async (failOn) => {
    const ws = await setup('local-git');
    const op = await reflect(ws, SETTING, '- 반영한 줄');
    const p = await previewRestore(ws, op.entry!.id);
    const now = await fs.readFile(ws.abs(SETTING));
    const tmp = await makeTmp('bin');
    dirs.push(tmp);
    const prev = process.env.NH_GIT;
    process.env.NH_GIT = await wrapper(tmp, failOn);
    try {
      await expect(previewRestore(ws, op.entry!.id)).rejects.toThrow('Git 명령이 실패했어요');
      await expect(restoreOp(ws, op.entry!.id, expectedOf(p))).rejects.toThrow('Git 명령이 실패했어요');
    } finally {
      if (prev === undefined) delete process.env.NH_GIT;
      else process.env.NH_GIT = prev;
    }
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(now);
  });

  it('되돌릴 내용이 미리보기와 다르면 쓰지 않는다', async () => {
    const ws = await setup('local-git');
    const op = await reflect(ws, SETTING, '- 반영한 줄');
    const p = await previewRestore(ws, op.entry!.id);
    const now = await fs.readFile(ws.abs(SETTING));
    const store = new GitStore(ws.root);
    await expect(store.restore(op.entry!.id, { [SETTING]: { current: p.files[0]!.currentSha, restoreTo: null } })).rejects.toThrow('미리보기와 달라');
    expect(await fs.readFile(ws.abs(SETTING))).toEqual(now);
  });
});

describe('바이트 그대로 기록', () => {
  it('core.autocrlf=true 저장소에서도 CRLF 문서를 그대로 기록하고 되돌린다', async () => {
    const ws = await setup('local-git', async (dir) => {
      git(dir, 'config', 'core.autocrlf', 'true');
      await fs.writeFile(path.join(dir, '설정집', '줄바꿈.md'), '첫 줄\r\n둘째 줄\r\n');
    });
    const rel = '설정집/줄바꿈.md';
    const original = await fs.readFile(ws.abs(rel));
    expect(git(ws.root, 'status', '--porcelain', '--', rel).trim()).toBe('');
    expect((await new GitStore(ws.root).unrecorded([rel]))).toEqual([]);
    const op = await applyWithHistory(ws, { title: '반영: 줄바꿈', nhOp: 'reflect', paths: [rel] }, async () => {
      await fs.appendFile(ws.abs(rel), '셋째 줄\r\n');
    });
    const p = await previewRestore(ws, op.entry!.id);
    expect(p.files[0]!.restoreToSha).toBe(sha256(original));
    await restoreOp(ws, op.entry!.id, expectedOf(p));
    expect(await fs.readFile(ws.abs(rel))).toEqual(original);
  });
});

describe('NFD 파일 이름', () => {
  it('디스크 이름으로 읽고 기록하며, 비교는 NFC 이름으로 한다', async () => {
    const nfc = '설정집/새 메모.md';
    const ws = await setup('local-plain', async (dir) => {
      // 폴더는 기존 NFC 이름 그대로, 파일 이름만 NFD(NTFS는 두 철자를 다른 이름으로 본다).
      await fs.writeFile(path.join(dir, '설정집', '새 메모.md'.normalize('NFD')), '처음\n');
    });
    const onDisk = (await fs.readdir(ws.abs('설정집'))).find((n) => n.normalize('NFC') === '새 메모.md')!;
    const disk = `설정집/${onDisk}`;
    const cache = JSON.parse(await fs.readFile(ws.abs(NH_PATHS.checkpointCache), 'utf8')) as { files: Record<string, string>; disk?: Record<string, string> };
    expect(cache.files[nfc]).toBe(sha256(Buffer.from('처음\n')));
    if (disk !== nfc) expect(cache.disk?.[nfc]).toBe(disk);
    expect((await checkpointAuthorFiles(ws)).changed).toEqual([]);

    await fs.writeFile(ws.abs(disk), '다음\n');
    const cp = await checkpointAuthorFiles(ws);
    expect(cp.changed).toEqual([nfc]);
    expect(cp.result!.entry!.paths).toContain(disk);
    const p = await previewRestore(ws, cp.result!.entry!.id, [nfc]);
    expect(p.files.map((f) => f.path)).toEqual([disk]);
    await restoreOp(ws, cp.result!.entry!.id, expectedOf(p), { paths: [nfc] });
    expect(await fs.readFile(ws.abs(disk), 'utf8')).toBe('처음\n');
  });
});

describe('checkpoint 기본 동작', () => {
  it('기준 기록이 아닌 체크포인트는 되돌릴 수 있다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-plain' })).workspace;
    await fs.mkdir(ws.abs('설정집'), { recursive: true });
    await fs.writeFile(ws.abs('설정집/a.md'), '하나\n');
    const first = await checkpoint(ws, '첫 기록', ['설정집/a.md']);
    expect(first.entry?.nhOp).toBe('checkpoint');
    expect((await previewRestore(ws, first.entry!.id)).blocked).toEqual([]);
  });
});

describe('기록 시각 표시', () => {
  it('UTC·오프셋 시각을 이 컴퓨터의 현지 시각으로 보여 준다(자정 넘은 KST가 전날로 보이지 않음)', async () => {
    const { localStamp } = await import('../src/mcp/tools/history.js');
    const prev = process.env.TZ;
    process.env.TZ = 'Asia/Seoul';
    try {
      expect(localStamp('2026-12-16T15:30:00.000Z')).toBe('2026-12-17 00:30');
      expect(localStamp('2026-12-17T00:30:00+09:00')).toBe('2026-12-17 00:30');
      expect(localStamp('2026-12-16T10:30:00-05:00')).toBe('2026-12-17 00:30');
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});
