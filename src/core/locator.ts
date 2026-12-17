import { normalizeQuote, quoteSha } from './hash.js';
import type { Locator } from './types.js';

export interface Paragraph {
  /** 1부터. 빈 줄과 장면 구분선은 세지 않는다. */
  no: number;
  /** 1부터. 장면 구분선을 지날 때마다 1 증가. */
  scene: number;
  start: number;
  end: number;
  text: string;
}

/** 장면 구분선: `***`, `* * *`, `---`, `◆`, `◇◇◇`, `#` 한 글자 등. */
const SCENE_BREAK = /^\s*(?:(?:\*\s*){3,}|-{3,}|={3,}|~{3,}|[◆◇■□○●#]{1,3}(?:\s*[◆◇■□○●#]){0,2})\s*$/;

export function isSceneBreak(line: string): boolean {
  return SCENE_BREAK.test(line);
}

/** 정규화 텍스트를 문단(비어 있지 않은 줄)으로 나눈다. */
export function splitParagraphs(text: string): Paragraph[] {
  const out: Paragraph[] = [];
  let scene = 1;
  let no = 0;
  let pos = 0;
  let sawContentInScene = false;
  for (const line of text.split('\n')) {
    const start = pos;
    const end = pos + line.length;
    pos = end + 1;
    if (line.trim() === '') continue;
    if (isSceneBreak(line)) {
      if (sawContentInScene) {
        scene += 1;
        sawContentInScene = false;
      }
      continue;
    }
    no += 1;
    sawContentInScene = true;
    out.push({ no, scene, start, end, text: line });
  }
  return out;
}

export function paragraphAt(paragraphs: Paragraph[], offset: number): Paragraph | undefined {
  let lo = 0;
  let hi = paragraphs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = paragraphs[mid]!;
    if (offset < p.start) hi = mid - 1;
    else if (offset > p.end) lo = mid + 1;
    else return p;
  }
  return undefined;
}

export type QuoteVerification =
  | {
      ok: true;
      charStart: number;
      charEnd: number;
      paragraph?: number;
      scene?: number;
      /** 같은 인용이 나온 횟수. 2 이상이면 paragraph 힌트로 골랐거나 첫 번째를 골랐다. */
      occurrences: number;
      quote: string;
    }
  | {
      ok: false;
      reason: 'empty' | 'not-found' | 'fuzzy-only' | 'paragraph-mismatch';
      /** 공백·따옴표 차이만 있는 실제 원문(있으면). 이 문자열로 다시 제출하면 된다. */
      closest?: string;
      closestParagraph?: number;
      message: string;
    };

/** 비교용 문자 접기: 공백류는 하나로, 따옴표 변형은 기본형으로. */
function foldChar(ch: string): string {
  if (/\s/.test(ch)) return ' ';
  if ('“”„‟″'.includes(ch)) return '"';
  if ('‘’‚‛′'.includes(ch)) return "'";
  if (ch === '…') return '...';
  if ('–—―'.includes(ch)) return '-';
  return ch;
}

/** 접은 문자열과, 접은 문자열 오프셋 → 원문 오프셋 표. */
function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < text.length; i++) {
    const f = foldChar(text[i]!);
    if (f === ' ') {
      if (prevSpace) continue;
      prevSpace = true;
    } else {
      prevSpace = false;
    }
    for (const c of f) {
      folded += c;
      map.push(i);
    }
  }
  map.push(text.length);
  return { folded, map };
}

function allIndexes(hay: string, needle: string): number[] {
  const out: number[] = [];
  let i = hay.indexOf(needle);
  while (i !== -1) {
    out.push(i);
    i = hay.indexOf(needle, i + 1);
  }
  return out;
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.replace(/\s+/g, '');
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

function dice(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  let total = 0;
  for (const v of A.values()) total += v;
  for (const v of B.values()) total += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return total === 0 ? 0 : (2 * inter) / total;
}

/**
 * 인용을 정규화 원문에서 정확히 찾는다(source.quote-verify).
 * - 정확 일치만 통과. 오프셋은 정규화 텍스트 기준.
 * - 공백·따옴표만 다른 경우나 비슷한 문단만 있으면 실패로 보고하고 실제 원문을 closest로 알려 준다.
 */
export function verifyQuote(normText: string, rawQuote: string, hint?: { paragraph?: number }): QuoteVerification {
  const quote = normalizeQuote(rawQuote);
  if (!quote) return { ok: false, reason: 'empty', message: '인용이 비어 있어요.' };
  const paragraphs = splitParagraphs(normText);
  const hits = allIndexes(normText, quote);
  if (hits.length > 0) {
    let pick = hits[0]!;
    if (hint?.paragraph !== undefined) {
      const inPara = hits.find((h) => paragraphAt(paragraphs, h)?.no === hint.paragraph);
      if (inPara === undefined) {
        const actual = paragraphAt(paragraphs, pick)?.no;
        return {
          ok: false,
          reason: 'paragraph-mismatch',
          ...(actual !== undefined ? { closestParagraph: actual } : {}),
          message: `인용은 있지만 ${hint.paragraph}문단이 아니에요${actual !== undefined ? `(${actual}문단에 있어요)` : ''}.`,
        };
      }
      pick = inPara;
    }
    const p = paragraphAt(paragraphs, pick);
    return {
      ok: true,
      charStart: pick,
      charEnd: pick + quote.length,
      ...(p ? { paragraph: p.no, scene: p.scene } : {}),
      occurrences: hits.length,
      quote,
    };
  }
  // 퍼지: 공백·따옴표 차이
  const ft = foldWithMap(normText);
  const fq = foldWithMap(quote).folded.trim();
  const fi = fq ? ft.folded.indexOf(fq) : -1;
  if (fi !== -1) {
    const start = ft.map[fi]!;
    const end = ft.map[fi + fq.length - 1]! + 1;
    const closest = normText.slice(start, end);
    const p = paragraphAt(paragraphs, start);
    return {
      ok: false,
      reason: 'fuzzy-only',
      closest,
      ...(p ? { closestParagraph: p.no } : {}),
      message: '공백이나 따옴표가 원문과 달라요. closest의 원문 그대로 다시 제출해 주세요.',
    };
  }
  // 퍼지: 가장 비슷한 문단(참고용)
  let best: Paragraph | undefined;
  let bestScore = 0;
  for (const p of paragraphs) {
    const s = dice(p.text, quote);
    if (s > bestScore) {
      bestScore = s;
      best = p;
    }
  }
  if (best && bestScore >= 0.6) {
    return {
      ok: false,
      reason: 'not-found',
      closest: best.text,
      closestParagraph: best.no,
      message: `원문에 없는 인용이에요. 가장 비슷한 문단은 ${best.no}문단이에요.`,
    };
  }
  return { ok: false, reason: 'not-found', message: '원문에 없는 인용이에요.' };
}

export interface ParagraphChunk {
  /** `[문단 번호] 본문` 줄과 장면 표시 줄. */
  text: string;
  fromParagraph: number;
  toParagraph: number;
  totalParagraphs: number;
  /** 다음 조각의 시작 문단. 끝이면 null. */
  nextParagraph: number | null;
}

/** 추출용으로 문단 번호를 붙여 본문을 조각낸다. 최소 한 문단은 항상 담는다. toParagraph를 주면 그 문단에서 멈춘다. */
export function chunkParagraphs(text: string, fromParagraph: number, maxChars: number, toParagraph?: number): ParagraphChunk {
  const paragraphs = splitParagraphs(text);
  const total = paragraphs.length;
  const end = toParagraph !== undefined ? Math.min(total, toParagraph) : total;
  const start = Math.max(1, fromParagraph);
  const lines: string[] = [];
  let size = 0;
  let last = start - 1;
  let prevScene = start > 1 ? paragraphs[start - 2]?.scene : undefined;
  for (let i = start - 1; i < end; i++) {
    const p = paragraphs[i]!;
    const sceneLine = prevScene !== undefined && p.scene !== prevScene ? `--- 장면 ${p.scene} ---` : null;
    const line = `[${p.no}] ${p.text}`;
    const add = line.length + (sceneLine ? sceneLine.length + 1 : 0) + 1;
    if (lines.length > 0 && size + add > maxChars) break;
    if (sceneLine) lines.push(sceneLine);
    lines.push(line);
    size += add;
    last = p.no;
    prevScene = p.scene;
  }
  return {
    text: lines.join('\n'),
    fromParagraph: start,
    toParagraph: last,
    totalParagraphs: total,
    nextParagraph: last < end ? last + 1 : null,
  };
}

/** 검증된 인용으로 Locator를 만든다. */
export function makeLocator(args: {
  doc: string;
  version: string;
  chapter?: number;
  verification: Extract<QuoteVerification, { ok: true }>;
}): Locator {
  const v = args.verification;
  const loc: Locator = {
    doc: args.doc,
    version: args.version,
    charStart: v.charStart,
    charEnd: v.charEnd,
    quote: v.quote,
    normSha: quoteSha(v.quote),
  };
  if (args.chapter !== undefined) loc.chapter = args.chapter;
  if (v.scene !== undefined) loc.scene = v.scene;
  if (v.paragraph !== undefined) loc.paragraph = v.paragraph;
  return loc;
}
