import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsx.js';
import { fromPosixRel } from '../paths.js';
import { NhError, errorMessage } from '../errors.js';

/** 쓰기 전 파일 내용(없으면 null). write가 실패했을 때 되돌리는 데 쓴다. */
export type BeforeImages = Map<string, Buffer | null>;

export async function readOrNull(abs: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(abs);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return null;
    throw err;
  }
}

export async function captureBefore(root: string, rels: readonly string[]): Promise<BeforeImages> {
  const out: BeforeImages = new Map();
  for (const rel of rels) out.set(rel, await readOrNull(fromPosixRel(root, rel)));
  return out;
}

/** 쓰기 전 내용으로 되돌린다. 되돌리지 못한 경로를 돌려준다(비었으면 모두 되돌림). */
export async function rollbackTo(root: string, before: BeforeImages): Promise<string[]> {
  const failed: string[] = [];
  for (const [rel, bytes] of before) {
    const abs = fromPosixRel(root, rel);
    try {
      const now = await readOrNull(abs);
      if (now === null && bytes === null) continue;
      if (now !== null && bytes !== null && now.equals(bytes)) continue;
      if (bytes === null) await fs.rm(abs, { force: true });
      else await atomicWrite(abs, bytes);
    } catch {
      failed.push(rel);
    }
  }
  return failed;
}

/**
 * write를 실행하고, 실패하면 쓰기 전 내용으로 되돌린 뒤 원래 오류를 던진다.
 * 되돌리기도 실패하면 `write-rollback-failed`(details.paths)를 던진다. 호출자는 이를 미보존으로 남긴다.
 */
export async function writeOrRollback(root: string, before: BeforeImages, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (err) {
    const failed = await rollbackTo(root, before);
    if (failed.length === 0) throw err;
    const names = failed.map((p) => path.posix.basename(p)).join(', ');
    throw new NhError(
      'write-rollback-failed',
      `쓰는 도중 실패했고, 이미 바뀐 파일(${names})을 원래대로 돌리지도 못했어요(미보존). ${errorMessage(err)}`,
      { paths: failed, cause: errorMessage(err) },
    );
  }
}
