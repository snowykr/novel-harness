import path from 'node:path';

/**
 * 작업 폴더 기준 상대경로를 '/' 구분 형식으로 바꾼다(W-01). 디스크에서 얻은 실제 이름을 그대로 둔다(W-02).
 * 작업 폴더 밖이면 null.
 */
export function toPosixRel(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** 색인 키(doc id): '/' 구분 + NFC(W-02). */
export function docIdFromRel(rel: string): string {
  return rel.normalize('NFC');
}

/** '/' 구분 상대경로를 이 OS의 절대경로로 바꾼다. '..'·절대경로는 거부한다. */
export function fromPosixRel(root: string, rel: string): string {
  const parts = rel.split('/');
  if (parts.some((p) => p === '..' || p === '' || p === '.') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
    throw new Error(`잘못된 상대경로예요: ${rel}`);
  }
  return path.join(root, ...parts);
}

/** NFC + 소문자 키(W-09). 이름 충돌 검사용. */
export function collisionKey(rel: string): string {
  return rel.normalize('NFC').toLowerCase();
}
