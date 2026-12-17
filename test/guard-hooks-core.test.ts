import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withLock } from '../src/core/fsx.js';
import { loadRegistry, putGdocsDoc, readSource } from '../src/core/sources.js';
import { initWorkspace } from '../src/core/workspace.js';
import { makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 이 컴퓨터에서 지금 살아 있지 않은 pid. */
function deadPid(): number {
  for (let pid = 4_000_000; ; pid += 7919) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as { code?: string }).code === 'ESRCH') return pid;
    }
  }
}

describe('작품 락(.nh/lock)', () => {
  it('낡은 락을 여럿이 동시에 회수해도 한 번에 하나만 들어간다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const lockFile = path.join(dir, 'lock');
    for (let round = 0; round < 5; round++) {
      await fs.writeFile(lockFile, JSON.stringify({ pid: deadPid(), startedAt: new Date().toISOString(), host: os.hostname(), token: 'dead' }));
      let inside = 0;
      let maxInside = 0;
      await Promise.all(
        Array.from({ length: 8 }, () =>
          withLock(lockFile, async () => {
            inside += 1;
            maxInside = Math.max(maxInside, inside);
            await sleep(5);
            inside -= 1;
          }),
        ),
      );
      expect(maxInside).toBe(1);
      await expect(fs.access(lockFile)).rejects.toThrow();
      await expect(fs.access(`${lockFile}.reclaim`)).rejects.toThrow();
    }
  });

  it('내 락이 아닌 락(다른 작업이 회수 뒤 잡은 것)은 풀 때 지우지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const lockFile = path.join(dir, 'lock');
    const other = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: os.hostname(), token: 'other' });
    await withLock(lockFile, async () => {
      await fs.writeFile(lockFile, other);
    });
    expect(await fs.readFile(lockFile, 'utf8')).toBe(other);
  });
});

describe('Google 문서 등록(nh_source_put)', () => {
  it('동시에 여러 문서를 등록해도 등록 정보에서 하나도 빠지지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'HOME' })).workspace;
    const ids = Array.from({ length: 8 }, (_, i) => `F${i}`);
    await Promise.all(ids.map((fileId, i) => putGdocsDoc(ws, { fileId, revisionId: 'r1', title: `${i + 1}화`, kind: '원고', text: `${i + 1}화 본문\n` })));
    const reg = await loadRegistry(ws);
    expect(reg.docs.map((d) => d.gdocs?.fileId).sort()).toEqual(ids);
    for (const [i, fileId] of ids.entries()) expect((await readSource(ws, `gdocs:${fileId}`)).text).toBe(`${i + 1}화 본문\n`);
  });

  it('같은 문서의 두 판을 동시에 넘겨도 등록된 판과 본문이 어긋나지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'HOME' })).workspace;
    await Promise.all([
      putGdocsDoc(ws, { fileId: 'F', revisionId: 'r1', title: '1화', kind: '원고', text: '첫 판\n' }),
      putGdocsDoc(ws, { fileId: 'F', revisionId: 'r2', title: '1화', kind: '원고', text: '둘째 판\n' }),
    ]);
    const src = await readSource(ws, 'gdocs:F');
    expect(src.text).toBe(src.meta.gdocs!.revisionId === 'r1' ? '첫 판\n' : '둘째 판\n');
  });

  it('본문 캐시가 등록된 해시와 다르면 없는 것으로 본다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'gdocs', title: '달의 성', gdocsHomeDocId: 'HOME' })).workspace;
    const { meta } = await putGdocsDoc(ws, { fileId: 'F', revisionId: 'r1', title: '1화', kind: '원고', text: '본문\n' });
    const cacheDir = ws.abs('.nh/cache/gdocs');
    expect(await fs.readdir(cacheDir)).toEqual([`${meta.normSha}.txt`]);
    await fs.writeFile(path.join(cacheDir, `${meta.normSha}.txt`), '다른 본문\n');
    await expect(readSource(ws, 'gdocs:F')).rejects.toMatchObject({ code: 'doc-cache-missing' });
  });
});
