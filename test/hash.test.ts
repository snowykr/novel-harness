import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normSha, normalizeText, rawSha, stableHash } from '../src/core/hash.js';
import { applyFormat, detectFormat } from '../src/core/fsx.js';
import { FIXTURE } from './helpers.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('hash', () => {
  it('BOM 제거, CRLF/CR → LF, NFC로 정규화한다', () => {
    const nfd = '세아'.normalize('NFD');
    expect(nfd).not.toBe('세아');
    expect(normalizeText(`\uFEFF${nfd}\r\n둘째\r셋째\n`)).toBe('세아\n둘째\n셋째\n');
  });

  it('BOM·CRLF·NFD 판본은 normSha가 같고 rawSha는 다르다', () => {
    const lf = '# 달빛 각인\n각인은 달빛 아래에서만 깨어난다.\n';
    const crlfBom = `\uFEFF${lf.replace(/\n/g, '\r\n')}`;
    const nfd = lf.normalize('NFD');
    expect(normSha(enc(crlfBom))).toBe(normSha(enc(lf)));
    expect(normSha(enc(nfd))).toBe(normSha(lf));
    expect(rawSha(enc(crlfBom))).not.toBe(rawSha(enc(lf)));
    expect(rawSha(enc(nfd))).not.toBe(rawSha(enc(lf)));
  });

  it('픽스처의 BOM+CRLF 설정집 문서는 LF 판과 normSha가 같다', async () => {
    const bytes = await fs.readFile(path.join(FIXTURE, '설정집', '용어와 호칭.md'));
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.includes(Buffer.from('\r\n'))).toBe(true);
    const lf = bytes.toString('utf8').slice(1).replace(/\r\n/g, '\n');
    expect(normSha(bytes)).toBe(normSha(lf));
  });

  it('작가 문서 형식(BOM, CRLF, NFD)을 되돌려 쓴다', () => {
    const original = `\uFEFF첫 줄\r\n둘째 줄\r\n`;
    const fmt = detectFormat(original);
    expect(fmt).toEqual({ bom: true, eol: '\r\n', unicode: 'NFC' });
    const edited = applyFormat(`${normalizeText(original)}추가\n`, fmt);
    expect(edited).toBe(`\uFEFF첫 줄\r\n둘째 줄\r\n추가\r\n`);
    const nfdFmt = detectFormat('하준'.normalize('NFD'));
    expect(nfdFmt.unicode).toBe('NFD');
    expect(applyFormat('하준', nfdFmt)).toBe('하준'.normalize('NFD'));
  });

  it('stableHash는 키 순서에 무관하다', () => {
    expect(stableHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(stableHash({ b: [1, { d: 3, c: 2 }], a: 1 }));
  });
});
