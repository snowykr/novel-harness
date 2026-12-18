import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers.js';

type Fields = Record<string, string>;
type Reconcile = (env: Fields, run: (...args: string[]) => string, request: (route: string, fields?: Fields) => unknown) => void;
let reconcile: Reconcile;
beforeAll(async () => {
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts/release-issues.mjs')).href;
  reconcile = (await import(url)).reconcile;
});

const main = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', BEFORE: 'a'.repeat(40) };
const tag = { ...main, GITHUB_REF: 'refs/tags/v1.2.3', VERSION: 'v1.2.3' };
const manual = { ...main, GITHUB_EVENT_NAME: 'workflow_dispatch', VERSION: '1.2.3' };
const file = 'releases/1.2.3.json';

function fixture(data: unknown = { issues: [1, 1, 2, 3, 4] }) {
  const writes: [string, Fields][] = [];
  const comments: { user: { login: string }; body: string }[] = [];
  const release = { tag_name: tag.VERSION, published_at: '2026-01-01', html_url: 'https://example.org/release', draft: false, prerelease: false };
  const reads: string[] = [];
  function run(command: string, ...args: string[]) {
    if (command === 'diff' || command === 'ls-tree') return data === null ? '' : `${file}\n`;
    if (command === 'merge-base') return '';
    if (command !== 'show') throw new Error(command);
    reads.push(args.join(' '));
    return JSON.stringify(data);
  }
  function request(route: string, fields?: Fields) {
    if (fields) {
      writes.push([route, fields]);
      if (fields.body) comments.push({ user: { login: 'github-actions[bot]' }, body: fields.body });
      return;
    }
    if (route === 'releases?per_page=100') return [release];
    if (route === 'issues/1/comments?per_page=100') return comments;
    if (!/^issues\/[1-4]$/.test(route)) throw new Error(route);
    return {
      state: route === 'issues/3' ? 'closed' : 'open',
      pull_request: route === 'issues/2' ? {} : undefined,
      labels: route === 'issues/4' ? [{ name: 'release-hold' }] : [],
    };
  }
  return { writes, comments, release, reads, apply: (env: Fields) => reconcile(env, run, request) };
}

describe('릴리스 이슈', () => {
  it('main 반영은 한 번만 알리고 공개 후 태그 명세로 댓글과 종료를 순서대로 처리한다', () => {
    const f = fixture();
    f.apply(main);
    f.apply(main);
    expect(f.writes).toEqual([['issues/1/comments', { body: expect.stringContaining('`main`') }]]);
    f.apply(tag);
    expect(f.reads.at(-1)).toBe(`refs/tags/v1.2.3:${file}`);
    expect(f.writes.slice(1)).toEqual([
      ['issues/1/comments', { body: expect.stringContaining(f.release.html_url) }],
      ['issues/1', { state: 'closed', state_reason: 'completed' }],
    ]);
    // 댓글 이후 종료 요청만 실패해 아직 열린 경우.
    f.apply(manual);
    expect(f.writes.slice(3)).toEqual([['issues/1', { state: 'closed', state_reason: 'completed' }]]);
  });

  it('사용자가 복사한 표식은 무시하고 미리보기에서는 쓰지 않는다', () => {
    const f = fixture();
    f.comments.push({ user: { login: 'someone' }, body: '<!-- novel-harness:1.2.3:1:released -->' });
    f.apply({ ...manual, DRY_RUN: 'true' });
    expect(f.writes).toEqual([]);
    f.apply(manual);
    expect(f.writes).toHaveLength(2);
  });

  it('명세가 없으면 아무 이슈도 건드리지 않는다', () => {
    const f = fixture(null);
    f.apply(main);
    f.apply(tag);
    expect(f.writes).toEqual([]);
  });

  it.each(['draft', 'prerelease'] as const)('%s는 종료 근거가 아니다', key => {
    const f = fixture();
    f.release[key] = true;
    expect(() => f.apply(tag)).toThrow('not published');
    f.apply(manual);
    expect(f.reads).toEqual([`HEAD:${file}`]);
    expect(f.writes).toHaveLength(1);
  });

  it.each(['1.2', 'v01.2.3', '1.2.3-rc', '../1.2.3', ''])('잘못된 버전 %s 거부', VERSION => {
    expect(() => fixture().apply({ ...manual, VERSION })).toThrow('Invalid release version');
  });

  it('main 외 수동 실행과 잘못된 명세를 쓰기 전에 거부한다', () => {
    expect(() => fixture().apply({ ...manual, GITHUB_REF: tag.GITHUB_REF })).toThrow('main only');
    for (const data of [{ issues: [1, 0] }, { issues: ['1'] }, { issues: [1], extra: true }, {}]) {
      const f = fixture(data);
      expect(() => f.apply(main)).toThrow('Invalid issue manifest');
      expect(f.writes).toEqual([]);
    }
  });
});
