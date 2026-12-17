/**
 * 간격 표현 → 분 단위 범위(relative-order-gate §2.4). 결정론적 사전이며 core 버전 관리 대상(작가 설정 아님).
 */
import type { Gap, GapUnit } from '../core/types.js';

export const MINUTES: Record<GapUnit, number> = {
  시간: 60,
  일: 1440,
  주: 10080,
  달: 43200,
  년: 525600,
};

/** 분 단위 범위. hi가 Infinity면 상한 없음. */
export interface Range {
  lo: number;
  hi: number;
  approx: boolean;
}

/** 표현 정규화 결과. */
export type Normalized =
  | { kind: 'gap'; gap: Gap }
  | { kind: 'same-time'; deltaMin: number }
  | { kind: 'no-gap' };

const NATIVE_DAY: Record<string, number> = {
  하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 이레: 7, 여드레: 8, 아흐레: 9, 열흘: 10, 보름: 15,
};
const NATIVE_TENS: Record<string, number> = { 열: 10, 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90 };
const NATIVE_ONES: Record<string, number> = {
  하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 석: 3, 넷: 4, 네: 4, 넉: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
};
const SINO: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };

/** 한자어 수사(예: 이십오, 십, 삼). 실패하면 null. */
function parseSino(s: string): number | null {
  if (!/^[일이삼사오육칠팔구십백]+$/.test(s)) return null;
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch === '백') {
      total += (cur || 1) * 100;
      cur = 0;
    } else if (ch === '십') {
      total += (cur || 1) * 10;
      cur = 0;
    } else {
      cur = SINO[ch]!;
    }
  }
  return total + cur;
}

/** 고유어 수(예: 열일곱, 서른두, 쉰, 세). 실패하면 null. */
function parseNative(s: string): number | null {
  let rest = s;
  let n = 0;
  for (const [w, v] of Object.entries(NATIVE_TENS)) {
    if (rest.startsWith(w)) {
      n += v;
      rest = rest.slice(w.length);
      break;
    }
  }
  if (rest) {
    const ones = NATIVE_ONES[rest];
    if (ones === undefined) return null;
    n += ones;
  }
  return n > 0 ? n : null;
}

/** 숫자 토큰(아라비아·한자어·고유어). */
export function parseKoreanNumber(token: string): number | null {
  const t = token.trim();
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return parseNative(t) ?? parseSino(t);
}

const UNIT_WORDS: [RegExp, GapUnit][] = [
  [/^(?:시간)/, '시간'],
  [/^(?:주일|주)/, '주'],
  [/^(?:개월|달)/, '달'],
  [/^(?:년|해)/, '년'],
  [/^(?:일|날)/, '일'],
];

const NUM_TOKEN = '(\\d+(?:\\.\\d+)?|[일이삼사오육칠팔구십백]+|(?:열|스물|스무|서른|마흔|쉰|예순|일흔|여든|아흔)?(?:하나|한|둘|두|셋|세|석|넷|네|넉|다섯|여섯|일곱|여덟|아홉)?)';

/** 표현 안의 "수 + 단위"를 찾는다. */
function findQuantity(expr: string): { n: number; unit: GapUnit } | null {
  for (const [w, v] of Object.entries(NATIVE_DAY).sort((a, b) => b[0].length - a[0].length)) {
    if (expr.includes(w)) return { n: v, unit: '일' };
  }
  const re = new RegExp(`${NUM_TOKEN}\\s*(시간|주일|주|개월|달|년|해|일|날)`, 'g');
  for (const m of expr.matchAll(re)) {
    const numTok = m[1] ?? '';
    if (!numTok) continue;
    const n = parseKoreanNumber(numTok);
    if (n === null) continue;
    const unitWord = m[2]!;
    const unit = UNIT_WORDS.find(([r]) => r.test(unitWord))?.[1];
    if (!unit) continue;
    return { n, unit };
  }
  return null;
}

/** 나이 표현("열일곱 살", "17세", "서른두")을 년 수로. */
export function parseAge(expr: string): number | null {
  const m = expr.match(new RegExp(`${NUM_TOKEN}\\s*(?:살|세)`));
  if (m && m[1]) {
    const n = parseKoreanNumber(m[1]);
    if (n !== null) return n;
  }
  const bare = expr.replace(/\s|살|세|쯤|정도|넘(?:게|어)?/g, '');
  return parseKoreanNumber(bare);
}

const APPROX_RE = /약\s|약$|^약|쯤|정도|가량|남짓|대략|어림|여\s*(?:일|년|달)/;

/**
 * 원문 시간 표현을 정규화한다. 모르는 표현이면 null(호출자가 제출된 gap을 쓴다).
 * 반환 gap은 이미 입도 확장을 마친 최종값이다.
 */
export function normalizeExpression(raw: string): Normalized | null {
  const expr = raw.normalize('NFC').trim();
  if (!expr) return null;
  if (/같은\s*날\s*밤/.test(expr)) return { kind: 'same-time', deltaMin: 6 * 60 };
  if (/같은\s*날|그날\s*밤|동시에|그\s*순간|같은\s*때/.test(expr)) return { kind: 'same-time', deltaMin: expr.includes('같은 날') ? 12 * 60 : 60 };
  if (/다음\s*날\s*새벽|이튿날\s*새벽/.test(expr)) return { kind: 'gap', gap: { min: 3, max: 12, unit: '시간', approx: true } };
  if (/하루\s*이틀/.test(expr)) return { kind: 'gap', gap: { min: 1, max: 2.5, unit: '일', approx: true } };
  if (/며칠|수일/.test(expr)) return { kind: 'gap', gap: { min: 2, max: 9, unit: '일', approx: true } };
  if (/몇\s*주/.test(expr)) return { kind: 'gap', gap: { min: 2, max: 6, unit: '주', approx: true } };
  if (/몇\s*(?:달|개월)/.test(expr)) return { kind: 'gap', gap: { min: 2, max: 11, unit: '달', approx: true } };
  if (/몇\s*(?:년|해)/.test(expr)) return { kind: 'gap', gap: { min: 2, max: 9, unit: '년', approx: true } };
  if (/다음\s*날|이튿날|어제|어젯밤|전날/.test(expr)) return { kind: 'gap', gap: { min: 0.5, max: 1.5, unit: '일', approx: false } };
  const q = findQuantity(expr);
  if (q) {
    const { n, unit } = q;
    if (/넘게|넘어|이상|넘도록/.test(expr)) return { kind: 'gap', gap: { min: n, unit, approx: false } };
    if (/안에|이내|안쪽|못\s*되어|채\s*안/.test(expr)) return { kind: 'gap', gap: { max: n + 0.5, unit, approx: false } };
    if (/꼬박|꼭|정확히/.test(expr)) return { kind: 'gap', gap: { min: n, max: n + 0.5, unit, approx: false } };
    if (APPROX_RE.test(expr)) return { kind: 'gap', gap: { min: round(n * 0.8), max: round(n * 1.2), unit, approx: true } };
    return { kind: 'gap', gap: { min: Math.max(0, n - 0.5), max: n + 0.5, unit, approx: false } };
  }
  if (/이윽고|얼마\s*뒤|얼마\s*후|그\s*후|그\s*뒤|뒤에|후에|나중에|끝나고|돌아온|마친\s*뒤|전에|앞서/.test(expr)) return { kind: 'no-gap' };
  return null;
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/**
 * Gap → 분 범위. `fromModel`이고 min===max인 정확 수사는 입도(±0.5단위)로 넓힌다.
 * 달·년 단위에는 ±10% 오차를 더한다(가상 달력 없음).
 */
export function gapToRange(gap: Gap | undefined, opts: { fromModel?: boolean } = {}): Range {
  if (!gap) return { lo: 0, hi: Infinity, approx: false };
  let min = gap.min;
  let max = gap.max;
  if (opts.fromModel && !gap.approx && min !== undefined && max !== undefined && min === max) {
    min = Math.max(0, min - 0.5);
    max = max + 0.5;
  }
  const u = MINUTES[gap.unit];
  const fuzz = gap.unit === '달' || gap.unit === '년' ? 0.1 : 0;
  const lo = min !== undefined ? min * u * (1 - fuzz) : 0;
  const hi = max !== undefined ? max * u * (1 + fuzz) : Infinity;
  return { lo, hi, approx: gap.approx };
}

/** 분 → 작가용 한국어 길이(“4일”, “12시간”, “약 3년”). */
export function formatMinutes(min: number): string {
  const m = Math.abs(min);
  if (!Number.isFinite(m)) return '제한 없음';
  if (m >= MINUTES.년) return `${trim(m / MINUTES.년)}년`;
  if (m >= MINUTES.달 * 2) return `${trim(m / MINUTES.달)}달`;
  if (m >= MINUTES.일) return `${trim(m / MINUTES.일)}일`;
  if (m >= 60) return `${trim(m / 60)}시간`;
  return `${Math.round(m)}분`;
}

function trim(x: number): string {
  const r = Math.round(x * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}
