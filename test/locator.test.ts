import { describe, expect, it } from 'vitest';
import { chunkParagraphs, makeLocator, splitParagraphs, verifyQuote } from '../src/core/locator.js';
import { normalizeText, quoteSha } from '../src/core/hash.js';

const TEXT = normalizeText(
  [
    '# 2화 물안개',
    '',
    '리안은 문 앞에서 숨을 고른 뒤 암호를 속삭였다. "물안개." 자물쇠가 딸깍 풀렸다.',
    '',
    '서고 안은 먼지 냄새로 가득했다.',
    '',
    '* * *',
    '',
    '리안은 그제야 처음으로 암호 \'물안개\'를 들었다.',
    '서고 안은 먼지 냄새로 가득했다.',
  ].join('\r\n'),
);

describe('splitParagraphs', () => {
  it('빈 줄과 장면 구분선을 빼고 문단·장면 번호를 매긴다', () => {
    const ps = splitParagraphs(TEXT);
    expect(ps.map((p) => [p.no, p.scene])).toEqual([[1, 1], [2, 1], [3, 1], [4, 2], [5, 2]]);
    expect(TEXT.slice(ps[3]!.start, ps[3]!.end)).toBe("리안은 그제야 처음으로 암호 '물안개'를 들었다.");
  });
});

describe('verifyQuote', () => {
  it('정확히 일치하면 정규화 텍스트 기준 오프셋과 문단·장면을 준다', () => {
    const q = "리안은 그제야 처음으로 암호 '물안개'를 들었다.";
    const v = verifyQuote(TEXT, q);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(TEXT.slice(v.charStart, v.charEnd)).toBe(q);
    expect(v.paragraph).toBe(4);
    expect(v.scene).toBe(2);
    const loc = makeLocator({ doc: '원고/2화.md', version: 'v1', chapter: 2, verification: v });
    expect(loc).toMatchObject({ doc: '원고/2화.md', chapter: 2, paragraph: 4, scene: 2, normSha: quoteSha(q) });
  });

  it('같은 인용이 여러 번이면 문단 힌트로 고르고, 힌트가 틀리면 실패한다', () => {
    const q = '서고 안은 먼지 냄새로 가득했다.';
    const first = verifyQuote(TEXT, q);
    expect(first.ok && first.occurrences).toBe(2);
    const hinted = verifyQuote(TEXT, q, { paragraph: 5 });
    expect(hinted.ok && hinted.paragraph).toBe(5);
    const wrong = verifyQuote(TEXT, q, { paragraph: 1 });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.reason).toBe('paragraph-mismatch');
  });

  it('따옴표·공백만 다르면 통과시키지 않고 실제 원문을 closest로 알려 준다', () => {
    const v = verifyQuote(TEXT, '암호를 속삭였다.  “물안개.” 자물쇠가');
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.reason).toBe('fuzzy-only');
    expect(v.closest).toBe('암호를 속삭였다. "물안개." 자물쇠가');
    expect(v.closestParagraph).toBe(2);
  });

  it('원문에 없는 인용은 실패한다', () => {
    const v = verifyQuote(TEXT, '리안은 암호를 잊어버렸다.');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toBe('not-found');
    expect(verifyQuote(TEXT, '   ').ok).toBe(false);
  });

  it('NFD로 들어온 인용도 NFC 원문과 맞춘다', () => {
    const v = verifyQuote(TEXT, '서고 안은 먼지 냄새로'.normalize('NFD'));
    expect(v.ok).toBe(true);
  });
});

describe('chunkParagraphs', () => {
  it('문단 번호와 장면 표시를 붙여 자르고 다음 시작 문단을 알려 준다', () => {
    const c = chunkParagraphs(TEXT, 2, 60);
    expect(c.text.startsWith('[2] ')).toBe(true);
    expect(c.nextParagraph).not.toBeNull();
    const all = chunkParagraphs(TEXT, 1, 10_000);
    expect(all.text).toContain('--- 장면 2 ---');
    expect(all.nextParagraph).toBeNull();
    expect(all.totalParagraphs).toBe(5);
  });
});
