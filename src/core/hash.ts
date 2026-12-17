import { createHash } from 'node:crypto';

const BOM = '\uFEFF';

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 바이트 그대로의 sha256(W-03 rawSha). */
export function rawSha(bytes: Uint8Array): string {
  return sha256(bytes);
}

/** BOM 제거 → CRLF/CR을 LF로 → NFC(W-03). 모든 오프셋은 이 텍스트 기준이다. */
export function normalizeText(text: string): string {
  let t = text.startsWith(BOM) ? text.slice(1) : text;
  t = t.replace(/\r\n?/g, '\n');
  return t.normalize('NFC');
}

/** 정규화 텍스트의 sha256. 입력이 바이트면 UTF-8로 해석한다. */
export function normSha(input: string | Uint8Array): string {
  const text = typeof input === 'string' ? input : new TextDecoder('utf-8').decode(input);
  return sha256(normalizeText(text));
}

/** 인용문 정규화(앞뒤 공백 제거 + normalizeText). */
export function normalizeQuote(quote: string): string {
  return normalizeText(quote).trim();
}

export function quoteSha(quote: string): string {
  return sha256(normalizeQuote(quote));
}

/** 객체를 키 정렬 JSON으로 만든 뒤 sha256. 입력 해시(inputHash 등)에 쓴다. */
export function stableHash(value: unknown): string {
  return sha256(stableStringify(value));
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}
