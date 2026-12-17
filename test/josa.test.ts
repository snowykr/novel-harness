import { describe, expect, it } from 'vitest';
import { josa, withJosa } from '../src/core/josa.js';

describe('josa', () => {
  it('받침 유무로 이/가·은/는·을/를·과/와를 고른다', () => {
    expect(withJosa('리안', '이/가')).toBe('리안이');
    expect(withJosa('이세아', '이/가')).toBe('이세아가');
    expect(withJosa('월령석', '은/는')).toBe('월령석은');
    expect(withJosa('하준', '을/를')).toBe('하준을');
    expect(withJosa('이세아', '을/를')).toBe('이세아를');
    expect(withJosa('카엘', '과/와')).toBe('카엘과');
    expect(withJosa('아가씨', '과/와')).toBe('아가씨와');
  });

  it('으로/로는 ㄹ 받침을 받침 없음처럼 다룬다', () => {
    expect(withJosa('아가씨', '으로/로')).toBe('아가씨로');
    expect(withJosa('서울', '으로/로')).toBe('서울로');
    expect(withJosa('항구', '으로/로')).toBe('항구로');
    expect(withJosa('은하 항구 남쪽', '으로/로')).toBe('은하 항구 남쪽으로');
  });

  it('라고·예요 짝도 고른다', () => {
    expect(withJosa('세아', '이라고/라고')).toBe('세아라고');
    expect(withJosa('단장', '이라고/라고')).toBe('단장이라고');
    expect(withJosa('규칙', '이에요/예요')).toBe('규칙이에요');
    expect(withJosa('나무', '이에요/예요')).toBe('나무예요');
  });

  it('닫는 따옴표·괄호 덧말·문장부호는 건너뛰고 본다', () => {
    expect(josa('‘물안개’', '을/를')).toBe('를');
    expect(josa('“사망”', '으로/로')).toBe('으로');
    expect(josa('비밀 서고 암호 \'물안개\'', '을/를')).toBe('를');
    expect(josa('이세아(“몰락한 달 왕조의 마지막 핏줄”)', '은/는')).toBe('는');
    expect(josa('《달의 성》', '을/를')).toBe('을');
    expect(josa('달빛 각인…', '이/가')).toBe('이');
  });

  it('한글로 끝나지 않으면 짝 표기를 쓴다', () => {
    expect(josa('ENT-1', '이/가')).toBe('이(가)');
    expect(josa('notes.md', '을/를')).toBe('을(를)');
    expect(josa('3', '은/는')).toBe('은(는)');
    expect(josa('', '으로/로')).toBe('으로(로)');
    expect(josa('(초고)', '은/는')).toBe('은(는)');
  });
});
