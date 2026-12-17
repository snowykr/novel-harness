import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverWorkspaceRoot, initWorkspace, openWorkspace } from '../src/core/workspace.js';
import { detectChapterNo, putGdocsDoc, readSource, scanSources, loadRegistry } from '../src/core/sources.js';
import { normSha } from '../src/core/hash.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(() => true, () => false);
}

describe('workspace init', () => {
  it('local-plain: 작가 폴더와 .nh 레이아웃을 만들고 스냅샷으로 기록한다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const res = await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' });
    for (const d of ['설정집', '줄거리', '원고', '아이디어', '검수', '.nh/index', '.nh/receipts', '.nh/s', '.nh/cache', '.nh/turns']) {
      expect(await exists(path.join(dir, d)), d).toBe(true);
    }
    for (const f of ['.nh/config.json', '.nh/decisions.jsonl', '.nh/questions.json']) expect(await exists(path.join(dir, f)), f).toBe(true);
    expect(res.workspace.config).toMatchObject({ version: 1, title: '달의 성', mode: 'local-plain', history: 'snapshot' });
    expect(res.history.preserved).toBe(true);
    expect((await fs.readdir(path.join(dir, '.nh', 's', 'ops'))).length).toBe(1);
    expect(await exists(path.join(dir, '.git'))).toBe(false);
    await expect(initWorkspace(dir, { mode: 'local-plain' })).rejects.toThrow('이미 작품으로 등록된 폴더예요');
  });

  it('local-git: git 저장소를 만들고 등록 파일만 커밋한다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const res = await initWorkspace(dir, { mode: 'local-git' });
    expect(res.workspace.config.history).toBe('git');
    expect(res.git?.version).toMatch(/^git version/);
    expect(await exists(path.join(dir, '.git'))).toBe(true);
    expect(res.history.entry?.paths.sort()).toEqual(['.nh/.gitignore', '.nh/config.json', '.nh/decisions.jsonl', '.nh/questions.json', 'AGENTS.md']);
  });

  it('작품 폴더 규칙(AGENTS.md)을 두되, 작가가 이미 둔 파일은 건드리지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    await initWorkspace(dir, { mode: 'local-plain' });
    const text = await fs.readFile(path.join(dir, 'AGENTS.md'), 'utf8');
    expect(text).toContain('`원고/`는 절대 고치지 않아요');
    expect(text).toContain('스킬·도구 이름');

    const own = await makeTmp();
    dirs.push(own);
    await fs.writeFile(path.join(own, 'AGENTS.md'), '작가 규칙\n');
    const res = await initWorkspace(own, { mode: 'local-plain' });
    expect(await fs.readFile(path.join(own, 'AGENTS.md'), 'utf8')).toBe('작가 규칙\n');
    expect(res.created).not.toContain('AGENTS.md');
  });

  it('git이 없으면 설치 안내와 함께 거부하고 아무것도 만들지 않는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const prev = process.env.NH_GIT;
    process.env.NH_GIT = path.join(dir, 'no-such-git');
    try {
      await expect(initWorkspace(dir, { mode: 'local-git' })).rejects.toThrow(/Git이라는 프로그램/);
      const err = await initWorkspace(dir, { mode: 'local-git' }).catch((e: Error) => e);
      expect(String((err as Error).message)).toMatch(process.platform === 'darwin' ? /xcode-select --install/ : /git/i);
      expect(await exists(path.join(dir, '.nh'))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.NH_GIT;
      else process.env.NH_GIT = prev;
    }
  });

  it('하위 폴더에서 위로 찾아 연다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    await initWorkspace(dir, { mode: 'local-plain' });
    const sub = path.join(dir, '원고');
    expect(await discoverWorkspaceRoot(sub)).toBe(dir);
    expect((await openWorkspace(sub)).root).toBe(dir);
    await expect(openWorkspace(path.dirname(path.dirname(dir)))).rejects.toThrow('작품 폴더를 찾지 못했어요');
  });

  it('gdocs: 홈 문서가 필요하고, 넘겨받은 본문을 등록한다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    await expect(initWorkspace(dir, { mode: 'gdocs' })).rejects.toThrow('홈 문서');
    const { workspace } = await initWorkspace(dir, { mode: 'gdocs', gdocsHomeDocId: 'HOME1' });
    expect(await exists(path.join(dir, '원고'))).toBe(false);
    const put = await putGdocsDoc(workspace, { fileId: 'F1', revisionId: 'r1', title: '제3화 축제의 밤', kind: '원고', text: '첫 줄\r\n둘째 줄' });
    expect(put.status).toBe('added');
    expect(put.meta).toMatchObject({ id: 'gdocs:F1', chapterNo: 3, kind: '원고', paragraphs: 2 });
    const src = await readSource(workspace, 'gdocs:F1');
    expect(src.text).toBe('첫 줄\n둘째 줄');
    expect(src.version).toBe('r1');
    expect((await putGdocsDoc(workspace, { fileId: 'F1', revisionId: 'r1', title: '제3화 축제의 밤', kind: '원고', text: '첫 줄\r\n둘째 줄' })).status).toBe('unchanged');
    await expect(scanSources(workspace)).rejects.toThrow('Google 문서 모드');
  });
});

describe('sources', () => {
  it('파일 이름에서 화 번호를 찾는다', () => {
    expect(detectChapterNo('1화.md')).toBe(1);
    expect(detectChapterNo('03화 시작.md')).toBe(3);
    expect(detectChapterNo('제3화 축제의 밤.md')).toBe(3);
    expect(detectChapterNo('제 12 화.md')).toBe(12);
    expect(detectChapterNo('12화-귀환.md')).toBe(12);
    expect(detectChapterNo('화요일.md')).toBeUndefined();
    expect(detectChapterNo('메모.md')).toBeUndefined();
    expect(detectChapterNo('1화의 비밀.md')).toBeUndefined();
  });

  it('픽스처를 읽어 종류·화 번호·해시를 등록하고 바뀐 문서를 알려 준다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const { workspace } = await initWorkspace(dir, { mode: 'local-plain' });
    const r1 = await scanSources(workspace);
    expect(r1.unreadable).toEqual([]);
    expect(r1.added).toContain('원고/1화.md');
    const reg = await loadRegistry(workspace);
    const manuscripts = reg.docs.filter((d) => d.kind === '원고').map((d) => d.chapterNo).sort();
    expect(manuscripts).toEqual([1, 2, 3, 4, 5]);
    const bom = reg.docs.find((d) => d.id === '설정집/용어와 호칭.md')!;
    expect(bom.axisHints).toContain('term');
    const lf = (await fs.readFile(path.join(dir, '설정집', '용어와 호칭.md'), 'utf8')).slice(1).replace(/\r\n/g, '\n');
    expect(bom.normSha).toBe(normSha(lf));
    expect(reg.docs.find((d) => d.id === '아이디어/메모.md')?.kind).toBe('아이디어');

    await fs.appendFile(path.join(dir, '원고', '3화.md'), '\n덧붙인 문장.\n');
    const r2 = await scanSources(workspace);
    expect(r2.changed).toEqual(['원고/3화.md']);
    expect(r2.added).toEqual([]);
  });
});
