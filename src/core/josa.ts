/**
 * 한국어 조사 고르기. 앞 낱말의 마지막 한글 음절 받침으로 이/가·은/는·을/를·과/와·으로/로를 정한다.
 * 닫는 따옴표·괄호·문장부호는 건너뛰고 본다. 마지막 글자가 한글이 아니면(영문·숫자·ID) '을(를)'처럼 짝 표기를 쓴다.
 */
export type JosaPair = '이/가' | '은/는' | '을/를' | '과/와' | '으로/로' | '이라고/라고' | '이에요/예요';

const PAIRS: Record<JosaPair, [withFinal: string, noFinal: string]> = {
  '이/가': ['이', '가'],
  '은/는': ['은', '는'],
  '을/를': ['을', '를'],
  '과/와': ['과', '와'],
  '으로/로': ['으로', '로'],
  '이라고/라고': ['이라고', '라고'],
  '이에요/예요': ['이에요', '예요'],
};

/** 조사를 고를 때 건너뛰는 꼬리 글자(닫는 따옴표·괄호·문장부호·공백). */
const TRAILING = /[\s'"’”」』》〉\]}.,!?…·]+$/u;
/** 끝에 붙은 괄호 덧말 '이세아(몰락한 왕조의 핏줄)'은 괄호 앞 낱말로 고른다. */
const TRAILING_PAREN = /\([^()]*\)$/u;

function stripTail(word: string): string {
  let s = word;
  for (;;) {
    const next = s.replace(TRAILING, '').replace(TRAILING_PAREN, '');
    if (next === s || !next) return next || s;
    s = next;
  }
}

/** 마지막 한글 음절의 받침 번호(0=받침 없음). 한글로 끝나지 않으면 undefined. */
function finalConsonant(word: string): number | undefined {
  const stripped = stripTail(word);
  const last = stripped.codePointAt(stripped.length - 1);
  if (last === undefined || last < 0xac00 || last > 0xd7a3) return undefined;
  return (last - 0xac00) % 28;
}

/** 조사만 돌려준다. 예: josa('리안', '이/가') → '이', josa('ID-1', '을/를') → '을(를)'. */
export function josa(word: string, pair: JosaPair): string {
  const [withFinal, noFinal] = PAIRS[pair];
  const fc = finalConsonant(word);
  if (fc === undefined) return `${withFinal}(${noFinal})`;
  // 으로/로: ㄹ 받침(8)은 받침 없음처럼 '로'.
  if (pair === '으로/로') return fc === 0 || fc === 8 ? noFinal : withFinal;
  return fc === 0 ? noFinal : withFinal;
}

/** 낱말 뒤에 조사를 붙여 돌려준다. 예: withJosa('이세아', '을/를') → '이세아를'. */
export function withJosa(word: string, pair: JosaPair): string {
  return `${word}${josa(word, pair)}`;
}
