import type { RestoreDiff } from './store.js';

const SAMPLE_LINES = 3;
const SAMPLE_CHARS = 80;

function lines(bytes: Buffer | null): string[] {
  if (!bytes) return [];
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC');
  const out = text.split('\n');
  if (out.at(-1) === '') out.pop();
  return out;
}

function clip(line: string): string {
  const t = line.trim();
  return t.length > SAMPLE_CHARS ? `${t.slice(0, SAMPLE_CHARS - 1)}…` : t;
}

/**
 * 지금 내용(from) → 되돌릴 내용(to)의 줄 단위 요약. 줄 순서가 아닌 줄 묶음 차이로 센다(미리보기용 요약이라 정확한 diff는 필요 없다).
 * 빈 줄은 세지 않는다. 보기 줄은 앞에서부터 몇 개만 담는다.
 */
export function restoreDiff(from: Buffer | null, to: Buffer | null): RestoreDiff {
  const a = lines(from);
  const b = lines(to);
  const pool = new Map<string, number>();
  for (const l of b) pool.set(l, (pool.get(l) ?? 0) + 1);
  const removed: string[] = [];
  for (const l of a) {
    const n = pool.get(l) ?? 0;
    if (n > 0) pool.set(l, n - 1);
    else if (l.trim()) removed.push(l);
  }
  const keep = new Map<string, number>();
  for (const l of a) keep.set(l, (keep.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of b) {
    const n = keep.get(l) ?? 0;
    if (n > 0) keep.set(l, n - 1);
    else if (l.trim()) added.push(l);
  }
  return {
    removedLines: removed.length,
    addedLines: added.length,
    removedSample: removed.slice(0, SAMPLE_LINES).map(clip),
    addedSample: added.slice(0, SAMPLE_LINES).map(clip),
  };
}
