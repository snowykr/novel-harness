import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = path.join(REPO_ROOT, 'fixtures', '달의-성');
export const DIST = path.join(REPO_ROOT, 'plugin', 'dist', 'nh.mjs');
export const LAUNCHER = path.join(REPO_ROOT, 'plugin', 'bin', 'nh');

/** 공백과 한글이 들어간 임시 폴더(W-01·W-02 경로 처리 확인용). */
export async function makeTmp(label = '작업 폴더'): Promise<string> {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'nh-test-'));
  const dir = path.join(base, label);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** 픽스처 원문(설정집·줄거리·원고·아이디어)을 새 임시 폴더에 복사한다. */
export async function copyFixture(label = '달의 성'): Promise<string> {
  const dir = await makeTmp(label);
  for (const d of ['설정집', '줄거리', '원고', '아이디어']) {
    await fs.cp(path.join(FIXTURE, d), path.join(dir, d), { recursive: true });
  }
  return dir;
}

export async function rmTmp(dir: string): Promise<void> {
  await fs.rm(path.dirname(dir), { recursive: true, force: true });
}
