import { afterEach, describe, expect, it, vi } from 'vitest';
import { NhError } from '../src/core/errors.js';
import { initWorkspace, readUnsaved } from '../src/core/workspace.js';
import { copyFixture, rmTmp } from './helpers.js';

const failure = vi.hoisted(() => ({ err: null as Error | null }));

vi.mock('../src/core/history/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/history/index.js')>();
  return {
    ...actual,
    checkpointTurn: async (...args: Parameters<typeof actual.checkpointTurn>) => {
      if (failure.err) throw failure.err;
      return actual.checkpointTurn(...args);
    },
  };
});

const { dispatchHook } = await import('../src/hooks/index.js');

const dirs: string[] = [];
afterEach(async () => {
  failure.err = null;
  while (dirs.length) await rmTmp(dirs.pop()!);
});

describe('Stop 기록이 예외로 멈출 때', () => {
  it('턴은 막지 않고 한국어 알림을 돌려주며 미보존 기록을 남긴다. 다음 세션 첫머리에 알린다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    failure.err = new NhError('locked', '다른 작업이 이 작품을 쓰고 있어요. 잠시 뒤 다시 해 주세요.');
    const r = await dispatchHook('Stop', { cwd: dir });
    expect(r.error).toBeUndefined();
    const msg = r.output.systemMessage as string;
    expect(msg).toContain('미보존');
    expect(msg).toContain('다른 작업이 작품을 쓰고 있었어요');
    expect(msg).not.toContain(dir);
    expect(r.output).not.toHaveProperty('decision');
    const unsaved = await readUnsaved(ws);
    expect(unsaved).toHaveLength(1);
    expect(unsaved[0]).toMatchObject({ title: '턴 기록 저장', paths: [] });

    const ss = await dispatchHook('SessionStart', { cwd: dir });
    const lines = (ss.output.hookSpecificOutput as { additionalContext: string }).additionalContext.split('\n');
    expect(lines[1]).toContain('미보존');

    // 예상 밖 오류는 경로·영어 원문을 작가에게 보이지 않는다.
    failure.err = new Error(`EACCES: permission denied, open '${dir}/.nh/x'`);
    const r2 = await dispatchHook('Stop', { cwd: dir });
    expect(r2.output.systemMessage).toContain('미보존');
    expect(r2.output.systemMessage).not.toContain('EACCES');
    expect(await readUnsaved(ws)).toHaveLength(2);

    // 기록이 다시 되면 평소처럼 조용히 끝난다.
    failure.err = null;
    const ok = await dispatchHook('Stop', { cwd: dir });
    expect(ok.output).toEqual({});
  });
});
