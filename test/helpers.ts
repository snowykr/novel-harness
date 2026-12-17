import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = path.join(REPO_ROOT, 'fixtures', '달의-성');
/** 심어 둔 문제의 정답지. 작품 폴더를 통째로 복사해 실험할 때 모델이 보지 않도록 폴더 밖에 둔다. */
export const FIXTURE_EXPECTED = path.join(REPO_ROOT, 'fixtures', '달의-성.expected.json');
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
  // 전체 스위트 부하에서 macOS가 .git 삭제 중 ENOTEMPTY를 드물게 낸다(재현 1/4). Node의 rm 재시도로 정리만 다시 한다.
  await fs.rm(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
