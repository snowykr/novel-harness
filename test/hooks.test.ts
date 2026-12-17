import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { dispatchHook, normalizeHookEvent, runHook } from '../src/hooks/index.js';
import { detectProtectedWrite, patchTargets, shellWriteTargets, splitShell } from '../src/hooks/guard.js';
import { isReadOnlyTrigger } from '../src/hooks/handlers.js';
import { QUESTION_WAIT_REASON, questionWaitState } from '../src/hooks/question-wait.js';
import { PENDING_MAX, PENDING_TTL_MS, bufferPendingTurn, flushPendingTurns, parseQuestionReplies, pendingTurnsFile, readTurns, turnEvidence } from '../src/hooks/turns.js';
import { DIST, LAUNCHER, copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

async function plainWorkspace(): Promise<Workspace> {
  const dir = await copyFixture();
  dirs.push(dir);
  const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  return ws;
}

/** Codex 앱 질문 창 답이 들어오는 모양(2026-12-17 실측)으로 답 블록을 만든다. */
function replyBlock(items: { question: string; answer: string }[]): string {
  const arr = items.map((it, i) => ({ questionItemId: JSON.stringify(['request_user_input_async', 'call_c09bfe9f', i]), ...it }));
  return `<send_user_message_question_reply>\n${JSON.stringify(arr)}\n</send_user_message_question_reply>`;
}

describe('질문 창 답(send_user_message_question_reply)', () => {
  it('실측 답 블록을 풀어 answers로 저장하고 text는 그대로 둔다. 고른 선택지가 작가 발화로 대조된다', async () => {
    const ws = await plainWorkspace();
    const prompt = '<send_user_message_question_reply>\n[{"questionItemId":"[\\"request_user_input_async\\",\\"call_c09bfe9f99ae4c60a7278eb060bb4900\\",0]","question":"복선 문서만 되돌릴까요?","answer":"복선 문서만 되돌리기"}]\n</send_user_message_question_reply>';
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt, turn_id: 'turn-q1', session_id: 's-1' });
    const [t] = await readTurns(ws);
    expect(t!.text).toBe(prompt);
    expect(t!.answers).toEqual([{ question: '복선 문서만 되돌릴까요?', answer: '복선 문서만 되돌리기' }]);
    const ev = await turnEvidence(ws, ['복선 문서만 되돌리기']);
    expect(ev).toMatchObject([{ channel: 'hook-turn', turnRef: 'turn-q1', quote: '복선 문서만 되돌리기', sha256: t!.sha256 }]);
    // 창의 질문 문장은 모델이 쓴 것이라 작가 발화가 아니다.
    expect(await turnEvidence(ws, ['복선 문서만 되돌릴까요?'])).toEqual([]);
  });

  it('직접 쓴 답의 따옴표·줄바꿈은 원문에서 JSON 이스케이프돼도 풀린 답으로 대조된다', async () => {
    const ws = await plainWorkspace();
    const answer = '"아가씨"는 그대로요.\n5화부터만 세아야로 바꿔 주세요';
    const prompt = replyBlock([{ question: '도윤이 세아를 부르는 말이 5화에서 바뀝니다. 의도인가요?', answer }]);
    expect(prompt).not.toContain(answer); // 원문에는 이스케이프된 모양으로만 있다
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt, turn_id: 'turn-free' });
    const ev = await turnEvidence(ws, [answer, '"아가씨"는 그대로요.']);
    expect(ev.map((e) => [e.turnRef, e.quote])).toEqual([['turn-free', answer], ['turn-free', '"아가씨"는 그대로요.']]);
  });

  it('한 답에 여러 문항·여러 블록이 있으면 모두 풀고, 빈 답(건너뜀)은 답이 아니다. 블록 밖 글도 대조된다', async () => {
    const ws = await plainWorkspace();
    const prompt = `참고로 한 마디
${replyBlock([
      { question: '복선 회수는 언제쥐요?', answer: '9~10화 무렵' },
      { question: '호칭 변화는 의도인가요?', answer: '의도예요' },
      { question: '진행 기준은요?', answer: '  ' },
    ])}
${replyBlock([{ question: '이렇게 기록할까요?', answer: '맞아요, 기록해 주세요' }])}`;
    expect(parseQuestionReplies(prompt.normalize('NFC')).answers.map((a) => a.answer)).toEqual(['9~10화 무렵', '의도예요', '맞아요, 기록해 주세요']);
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt, turn_id: 'turn-multi' });
    const [t] = await readTurns(ws);
    expect(t!.answers).toHaveLength(3);
    const ev = await turnEvidence(ws, ['의도예요', '맞아요, 기록해 주세요', '참고로 한 마디', '진행 기준은요?']);
    expect(ev.map((e) => e.quote)).toEqual(['의도예요', '맞아요, 기록해 주세요', '참고로 한 마디']);
  });

  it('풀리지 않는 블록은 원문만 남기고 예외를 내지 않는다. 그 블록은 작가 발화 대조에서 빠진다', async () => {
    const ws = await plainWorkspace();
    const prompt = '블록 밖 말\n<send_user_message_question_reply>\n[{"question":"어느 쪽이요?","answer":"앞쪽이요"\n</send_user_message_question_reply>';
    expect(parseQuestionReplies(prompt)).toEqual({ answers: [], rest: '블록 밖 말\n' });
    expect(parseQuestionReplies('<send_user_message_question_reply>{"answer":"x"}</send_user_message_question_reply>').answers).toEqual([]);
    const r = await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt, turn_id: 'turn-bad' });
    expect(r.error).toBeUndefined();
    const [t] = await readTurns(ws);
    expect(t!.text).toBe(prompt);
    expect(t).not.toHaveProperty('answers');
    // 깨진 블록 안의 글(모델이 쓴 질문 포함)은 질문과 답을 가를 수 없어 증거가 아니다. 블록 밖 말은 증거다.
    expect(await turnEvidence(ws, ['어느 쪽이요?'])).toEqual([]);
    expect(await turnEvidence(ws, ['앞쪽이요'])).toEqual([]);
    expect((await turnEvidence(ws, ['블록 밖 말'])).map((e) => e.turnRef)).toEqual(['turn-bad']);
  });

  it('닫히지 않은 답 블록도 질문 문장을 증거로 인정하지 않는다', async () => {
    const ws = await plainWorkspace();
    const prompt = '좋아요\n<send_user_message_question_reply>\n[{"question":"이대로 확정할까요?","answer":"네"}]';
    expect(parseQuestionReplies(prompt)).toEqual({ answers: [], rest: '좋아요\n' });
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt, turn_id: 'turn-open' });
    expect((await readTurns(ws))[0]!.text).toBe(prompt);
    expect(await turnEvidence(ws, ['이대로 확정할까요?'])).toEqual([]);
    // 잘 풀린 블록 뒤에 깨진 블록이 있어도 풀린 답은 그대로 인정된다.
    const mixed = `${replyBlock([{ question: '복선 회수는요?', answer: '9화에요' }])}\n<send_user_message_question_reply>{"question":"모델 문장"`;
    expect(parseQuestionReplies(mixed)).toEqual({ answers: [{ question: '복선 회수는요?', answer: '9화에요' }], rest: '\n' });
  });
});

describe('훅 디스패처', () => {
  it('Codex 이벤트 이름을 kebab-case로 바꾼다', () => {
    expect(normalizeHookEvent('SessionStart')).toBe('session-start');
    expect(normalizeHookEvent('UserPromptSubmit')).toBe('user-prompt-submit');
    expect(normalizeHookEvent('pre_tool_use')).toBe('pre-tool-use');
    expect(normalizeHookEvent('stop')).toBe('stop');
  });

  it('깨진 JSON과 모르는 이벤트는 fail-open({})이다', async () => {
    const bad = await runHook('stop', '{not json');
    expect(bad.output).toEqual({});
    expect(bad.error).toMatch(/fail-open/);
    expect((await runHook('Unknown', '{}')).output).toEqual({});
  });

  it('작품 밖 폴더에서는 아무것도 하지 않는다', async () => {
    const dir = await makeTmp('그냥 폴더');
    dirs.push(dir);
    for (const ev of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
      const r = await dispatchHook(ev, { cwd: dir, prompt: '검수해줘' });
      expect(r).toEqual({ output: {} });
    }
    expect(await fs.readdir(dir)).toEqual([]);
    await fs.rm(await pendingTurnsFile(dir), { force: true });
  });

  it('등록 전 입력은 작품 폴더가 아닌 OS 임시 폴더에 보류되고, 등록하면 턴 기록으로 옮겨진다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const file = await pendingTurnsFile(dir);
    expect(file.startsWith(os.tmpdir())).toBe(true);
    // 하루 넘은 기록은 버린다
    await bufferPendingTurn(dir, { prompt: '어제 일', at: new Date(Date.now() - PENDING_TTL_MS - 60_000) });
    for (let i = 0; i < PENDING_MAX + 2; i++) await bufferPendingTurn(dir, { prompt: `메시지 ${i}` });
    await dispatchHook('UserPromptSubmit', { cwd: dir, prompt: '이 폴더 작품으로 등록해줘', session_id: 's-9', turn_id: 'turn-9' });
    await expect(fs.access(path.join(dir, '.nh'))).rejects.toThrow();
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    expect(await flushPendingTurns(ws)).toBe(PENDING_MAX);
    const turns = await readTurns(ws);
    expect(turns).toHaveLength(PENDING_MAX);
    expect(turns.at(-1)).toMatchObject({ turnRef: 'turn-9', sessionId: 's-9', text: '이 폴더 작품으로 등록해줘' });
    expect(turns.some((t) => t.text === '어제 일')).toBe(false);
    await expect(fs.access(file)).rejects.toThrow();
    // 등록 뒤에는 바로 작품 턴 기록에 남는다
    await dispatchHook('UserPromptSubmit', { cwd: dir, prompt: '설정 정리해줘' });
    expect((await readTurns(ws)).at(-1)!.text).toBe('설정 정리해줘');
    await expect(fs.access(file)).rejects.toThrow();
  });
});

describe('쓰기 가드(휴리스틱)', () => {
  it('apply_patch 대상 경로를 뽑는다', () => {
    const patch = '*** Begin Patch\n*** Update File: 설정집/인물/이서하.md\n@@\n-a\n+b\n*** Add File: 검수/메모.md\n+x\n*** Delete File: .nh/questions.json\n*** End Patch';
    expect(patchTargets(patch)).toEqual(['설정집/인물/이서하.md', '검수/메모.md', '.nh/questions.json']);
  });

  it('리다이렉트·쓰기 명령의 대상만 쓰기로 본다', () => {
    expect(shellWriteTargets('echo hi > 원고/1화.md').paths).toEqual(['원고/1화.md']);
    expect(shellWriteTargets('echo hi >> "설정집/세계 규칙/달빛 각인.md"').paths).toEqual(['설정집/세계 규칙/달빛 각인.md']);
    expect(shellWriteTargets('cat 원고/1화.md 2>/dev/null | head -n 3').paths).toEqual(['/dev/null']);
    expect(shellWriteTargets('grep -n 서하 원고/*.md >&2').paths).toEqual([]);
    expect(shellWriteTargets('cp 원고/1화.md /tmp/copy.md').paths).toEqual(['/tmp/copy.md']);
    expect(shellWriteTargets("sed -i '' 's/a/b/' 설정집/x.md").paths).toContain('설정집/x.md');
    expect(shellWriteTargets("sed -n '1,5p' 설정집/x.md").paths).toEqual([]);
    expect(shellWriteTargets('rm -rf .nh && echo ok').paths).toEqual(['.nh']);
    expect(shellWriteTargets('bash -lc "mv 줄거리/a.md 줄거리/b.md"').paths).toEqual(['줄거리/a.md', '줄거리/b.md']);
    expect(shellWriteTargets('git checkout -- 원고/2화.md').paths).toEqual(['원고/2화.md']);
    expect(shellWriteTargets(`python3 -c "open('설정집/a.md','w').write('x')"`).opaque).toBe(true);
    expect(shellWriteTargets(`python3 -c "print(open('설정집/a.md').read())"`).opaque).toBe(false);
  });

  it('토크나이저는 따옴표 안의 연산자를 나누지 않는다', () => {
    const segs = splitShell(`echo "a; b > c" && ls`);
    expect(segs.map((s) => s.words)).toEqual([['echo', 'a; b > c'], ['ls']]);
    expect(segs[0]!.redirects).toEqual([]);
  });

  it('작품의 보호 폴더 쓰기만 잡는다(상대·절대·배열 명령)', async () => {
    const ws = await plainWorkspace();
    const hit = (toolName: string, toolInput: unknown, cwd = ws.root) => detectProtectedWrite({ toolName, toolInput, cwd });
    expect(await hit('Bash', { command: 'echo x > 원고/1화.md' })).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    expect(await hit('Bash', { command: 'echo x > 검수/메모.md' })).toBeNull();
    expect(await hit('Bash', { command: 'cat 설정집/인물/이서하.md' })).toBeNull();
    expect(await hit('exec_command', { command: ['bash', '-lc', 'rm .nh/questions.json'] })).toMatchObject({ dir: '.nh' });
    expect(await hit('apply_patch', { command: '*** Begin Patch\n*** Update File: 줄거리/복선.md\n*** End Patch' })).toMatchObject({ dir: '줄거리' });
    expect(await hit('apply_patch', { command: '*** Begin Patch\n*** Add File: 검수/a.md\n+x\n*** End Patch' })).toBeNull();
    // cwd가 원고/ 안이면 상대경로도 원고다.
    expect(await hit('Bash', { command: 'rm 1화.md' }, path.join(ws.root, '원고'))).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    // 작품 밖 cwd에서 절대경로로 쓰는 경우.
    const outside = await makeTmp('밖');
    dirs.push(outside);
    expect(await hit('Bash', { command: `touch "${path.join(ws.root, '설정집', '새 문서.md')}"` }, outside)).toMatchObject({ dir: '설정집' });
    // Claude Code Edit/Write
    expect(await hit('Write', { file_path: path.join(ws.root, '원고', '3화.md'), content: 'x' })).toMatchObject({ dir: '원고' });
    // 작품이 아닌 폴더의 원고/는 막지 않는다.
    expect(await hit('Bash', { command: 'echo x > 원고/a.md' }, outside)).toBeNull();
  });

  it('큰따옴표 안 백슬래시는 POSIX 규칙대로(\\ \\" \\$ \\` 만 이스케이프) 읽는다', () => {
    expect(splitShell('touch "C:\\Users\\a b\\설정집\\x.md"', 'posix')[0]!.words).toEqual(['touch', 'C:\\Users\\a b\\설정집\\x.md']);
    expect(splitShell('echo "a\\"b\\$c\\\\d\\e"', 'posix')[0]!.words).toEqual(['echo', 'a"b$c\\d\\e']);
    // 따옴표 밖에서는 백슬래시가 다음 글자를 그대로 만든다.
    expect(splitShell('rm 원고/새\\ 문서.md', 'posix')[0]!.words).toEqual(['rm', '원고/새 문서.md']);
  });

  it('도구의 workdir와 같은 명령 안 cd·pushd를 따라간다', async () => {
    const ws = await plainWorkspace();
    const outside = await makeTmp('밖');
    dirs.push(outside);
    const hit = (toolInput: unknown, cwd = outside) => detectProtectedWrite({ toolName: 'exec_command', toolInput, cwd });
    // Codex exec의 workdir
    expect(await hit({ cmd: 'rm 1화.md', workdir: path.join(ws.root, '원고') })).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    expect(await hit({ cmd: 'echo x > 설정집/a.md', workdir: ws.root })).toMatchObject({ dir: '설정집' });
    expect(await hit({ cmd: 'echo x > 검수/a.md', workdir: ws.root })).toBeNull();
    // 글자 그대로의 cd
    expect(await hit({ command: `cd "${ws.root}" && rm 원고/1화.md` })).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    expect(await hit({ command: `cd "${path.join(ws.root, '원고')}" && echo x > 2화.md` })).toMatchObject({ rel: '원고/2화.md' });
    expect(await hit({ command: 'cd 원고; touch new.md' }, ws.root)).toMatchObject({ rel: '원고/new.md' });
    expect(await hit({ command: `pushd "${ws.root}" && popd && rm 원고/1화.md` })).toBeNull();
    expect(await hit({ command: `pushd "${ws.root}" >/dev/null && mv 줄거리/a.md /tmp/a.md` })).toMatchObject({ dir: '줄거리' });
    expect(await hit({ command: ['bash', '-lc', `cd '${ws.root}/설정집' && sed -i '' s/a/b/ 인물.md`] })).toMatchObject({ dir: '설정집' });
    // 읽기만 하면 cd를 해도 막지 않는다.
    expect(await hit({ command: `cd "${ws.root}" && cat 원고/1화.md > /tmp/out.txt` })).toBeNull();
    // 대상 폴더를 알 수 없는 cd 뒤의 쓰기 + 보호 폴더 언급은 걸린다.
    expect(await hit({ command: 'cd "$WORK"/원고 && rm 1화.md' }, ws.root)).toMatchObject({ dir: '원고' });
    expect(await hit({ command: 'cd - && cd 설정집 && echo x > a.md' }, ws.root)).toMatchObject({ dir: '설정집' });
    expect(await hit({ command: 'cd "$WORK" && rm 1화.md' }, ws.root)).toBeNull();
    expect(await hit({ command: 'cd "$WORK" && ls 원고' }, ws.root)).toBeNull();
  });

  it('링크로 원고·설정집을 가리켜도 실제 경로로 잡는다', async () => {
    const ws = await plainWorkspace();
    const outside = await makeTmp('밖');
    dirs.push(outside);
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    // 작품 안의 링크 폴더 → 원고
    await fs.symlink(path.join(ws.root, '원고'), path.join(ws.root, '링크'), linkType);
    // 작품 밖의 링크 → 설정집
    await fs.symlink(path.join(ws.root, '설정집'), path.join(outside, '별칭'), linkType);
    const hit = (toolName: string, toolInput: unknown, cwd: string) => detectProtectedWrite({ toolName, toolInput, cwd });
    expect(await hit('Bash', { command: 'echo x > 링크/1화.md' }, ws.root)).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    expect(await hit('Bash', { command: 'touch "링크/새 파일.md"' }, ws.root)).toMatchObject({ dir: '원고' });
    expect(await hit('Write', { file_path: path.join(outside, '별칭', '인물', '이서하.md') }, outside)).toMatchObject({ dir: '설정집' });
    expect(await hit('Bash', { command: "rm '별칭/새 폴더/없는 파일.md'" }, outside)).toMatchObject({ dir: '설정집' });
    // 작품 폴더 자체가 링크 뒤에 있어도(작업 폴더가 링크 경로)
    await fs.symlink(ws.root, path.join(outside, '작품 링크'), linkType);
    expect(await hit('Bash', { command: 'rm 원고/1화.md' }, path.join(outside, '작품 링크'))).toMatchObject({ dir: '원고' });
    expect(await hit('Bash', { command: `echo x > "${path.join(outside, '작품 링크', '검수 메모.md')}"` }, outside)).toBeNull();
  });

  it('.nh는 대소문자를 가리지 않고, 셸 문법 낱말 뒤 명령도 본다', async () => {
    const ws = await plainWorkspace();
    const hit = (command: string) => detectProtectedWrite({ toolName: 'Bash', toolInput: { command }, cwd: ws.root });
    expect(await hit('rm .NH/questions.json')).toMatchObject({ dir: '.nh' });
    expect(await hit('if true; then rm 원고/1화.md; fi')).toMatchObject({ dir: '원고' });
    expect(await hit('for f in a; do touch 줄거리/$f.md; done')).toMatchObject({ dir: '줄거리' });
  });
});

describe('훅 처리기', () => {
  it('SessionStart는 작품 상태와 workspace 경로를 주입한다', async () => {
    const ws = await plainWorkspace();
    const r = await dispatchHook('SessionStart', { cwd: path.join(ws.root, '원고'), source: 'startup' });
    const out = r.output.hookSpecificOutput as { hookEventName: string; additionalContext: string };
    expect(out.hookEventName).toBe('SessionStart');
    expect(out.additionalContext).toContain('《달의 성》');
    expect(out.additionalContext).toContain(`workspace="${ws.root}"`);
    expect(out.additionalContext).toContain('원고/는 절대 고치지 않아요');
  });

  it('SessionStart는 미보존 경고를 요약 앞에 둔다(잘리지 않게)', async () => {
    const ws = await plainWorkspace();
    await fs.writeFile(ws.abs('.nh/unsaved.json'), JSON.stringify([{ ts: new Date().toISOString(), title: '턴 기록 저장', paths: [], error: 'x' }]));
    const r = await dispatchHook('SessionStart', { cwd: ws.root });
    const lines = (r.output.hookSpecificOutput as { additionalContext: string }).additionalContext.split('\n');
    expect(lines[1]).toContain('미보존');
    expect(lines.filter((l) => l.includes('미보존'))).toHaveLength(1);
    expect(lines[2]).toContain('《달의 성》');
  });

  it('SessionStart는 등록 전 작품 폴더에 등록을 안내한다', async () => {
    const dir = await copyFixture();
    dirs.push(dir);
    const r = await dispatchHook('SessionStart', { cwd: dir });
    expect(JSON.stringify(r.output)).toContain('novel-start');
  });

  it('UserPromptSubmit은 턴을 기록하고 검수 요청에만 읽기 전용 알림을 붙인다', async () => {
    const ws = await plainWorkspace();
    const a = await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '3화 검수해줘', turn_id: 'turn-1', session_id: 's-1' });
    expect(JSON.stringify(a.output)).toContain('읽기 전용');
    const b = await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '1번 9화쯤' });
    expect(b.output).toEqual({});
    const turns = await readTurns(ws);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ turnRef: 'turn-1', sessionId: 's-1', text: '3화 검수해줘', host: 'codex' });
    expect(turns[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(turns[1]!.turnRef).toMatch(/^t-[0-9a-f]{8}$/);
  });

  it('NFD 입력도 NFC로 기록한다', async () => {
    const ws = await plainWorkspace();
    await dispatchHook('UserPromptSubmit', { cwd: ws.root, prompt: '맞아'.normalize('NFD') });
    expect((await readTurns(ws))[0]!.text).toBe('맞아'.normalize('NFC'));
  });

  it('인용 속 트리거 단어는 무시한다', () => {
    expect(isReadOnlyTrigger('관계도 보여줘')).toBe(true);
    // 확정·반영·답을 함께 말하면 읽기 전용 알림을 붙이지 않는다(nh 도구 기록을 막지 않게).
    expect(isReadOnlyTrigger('전부 맞아. 확정해줘. 그리고 전체 검수해줘')).toBe(false);
    expect(isReadOnlyTrigger('은빛 열쇠 복선은 7화쯤 회수할게')).toBe(false);
    expect(isReadOnlyTrigger('“검수관이 문을 열었다” 이 문장 어때?')).toBe(false);
    expect(isReadOnlyTrigger('> 타임라인이 꼬였다\n이건 원고 인용이야')).toBe(false);
  });

  it('PreToolUse는 거부 형식(permissionDecision=deny)과 한국어 이유를 돌려준다', async () => {
    const ws = await plainWorkspace();
    const r = await dispatchHook('PreToolUse', { cwd: ws.root, tool_name: 'Bash', tool_input: { command: "sed -i '' 's/a/b/' 설정집/인물/이서하.md" } });
    expect(r.output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('nh_confirm'),
      },
    });
    const ok = await dispatchHook('PreToolUse', { cwd: ws.root, tool_name: 'Bash', tool_input: { command: 'ls 원고' } });
    expect(ok.output).toEqual({});
  });
});

/** Codex rollout JSONL 한 줄(2026-12-17 실측 모양). */
const roll = {
  turn: () => ({ type: 'event_msg', payload: { type: 'task_started' } }),
  user: (text: string) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
  ask: (id: string) => ({ type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', call_id: id, arguments: '{}' } }),
  asked: (id: string, output = '{"accepted":true}') => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: id, output } }),
  nh: () => ({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c-x', input: 'await tools.mcp__novel_harness__nh_check({})' } }),
  sleep: () => ({ type: 'response_item', payload: { type: 'function_call', name: 'sleep', call_id: 'c-s', arguments: '{"duration_ms":60000}' } }),
};
const jsonl = (rows: object[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const reply = (id: string): string =>
  `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: JSON.stringify(['request_user_input_async', id, 0]), question: 'q', answer: '회상' }])}\n</send_user_message_question_reply>`;

describe('질문 창 대기(Stop)', () => {
  it.each([
    ['답이 안 온 창', [roll.turn(), roll.user('검수해줘'), roll.nh(), roll.ask('call_a'), roll.asked('call_a'), roll.sleep()], ['call_a']],
    ['답이 온 창', [roll.turn(), roll.user('검수해줘'), roll.ask('call_a'), roll.asked('call_a'), roll.user(reply('call_a'))], []],
    ['다른 창의 답만 온 경우', [roll.turn(), roll.ask('call_a'), roll.asked('call_a'), roll.ask('call_b'), roll.asked('call_b'), roll.user(reply('call_a'))], ['call_b']],
    ['환경 정보 메시지는 답이 아님', [roll.turn(), roll.ask('call_a'), roll.asked('call_a'), roll.user('<environment_context>\n  <current_date>2026-12-18</current_date>\n</environment_context>')], ['call_a']],
    ['작가가 채팅으로 이어 말함', [roll.turn(), roll.ask('call_a'), roll.asked('call_a'), roll.user('그냥 넘어가자')], []],
    ['창이 뜨지 않음', [roll.turn(), roll.ask('call_a'), roll.asked('call_a', 'collab tool failed: unavailable')], []],
    ['지난 턴의 창', [roll.turn(), roll.ask('call_a'), roll.asked('call_a'), roll.turn(), roll.user('다음 화 검수해줘')], []],
  ])('%s', (_name, rows, pending) => {
    expect(questionWaitState(jsonl(rows)).pending).toEqual(pending);
  });

  it('대기 중이면 기록은 그대로 하고 한 번만 막는다', async () => {
    const ws = await plainWorkspace();
    const transcript = path.join(ws.root, '..', `rollout-${path.basename(ws.root)}.jsonl`);
    await fs.writeFile(transcript, jsonl([roll.turn(), roll.user('검수해줘'), roll.ask('call_a'), roll.asked('call_a')]));
    try {
      const first = await dispatchHook('Stop', { cwd: ws.root, transcript_path: transcript, stop_hook_active: false });
      expect(first.output).toEqual({ decision: 'block', reason: QUESTION_WAIT_REASON });
      const again = await dispatchHook('Stop', { cwd: ws.root, transcript_path: transcript, stop_hook_active: true });
      expect(again.output).toEqual({});
      const noPath = await dispatchHook('Stop', { cwd: ws.root, transcript_path: null, stop_hook_active: false });
      expect(noPath.output).toEqual({});
    } finally {
      await fs.rm(transcript, { force: true });
    }
  });

  it('작품 폴더 밖에서는 novel-harness 도구를 쓴 턴만 막는다', async () => {
    const dir = await makeTmp();
    dirs.push(dir);
    const transcript = path.join(dir, 'rollout.jsonl');
    await fs.writeFile(transcript, jsonl([roll.turn(), roll.user('안녕'), roll.ask('call_a'), roll.asked('call_a')]));
    expect((await dispatchHook('Stop', { cwd: dir, transcript_path: transcript })).output).toEqual({});
    await fs.writeFile(transcript, jsonl([roll.turn(), roll.user('작품 등록'), roll.nh(), roll.ask('call_a'), roll.asked('call_a')]));
    expect((await dispatchHook('Stop', { cwd: dir, transcript_path: transcript })).output).toMatchObject({ decision: 'block' });
  });
});

describe('MCP 훅 도구(nh_hook)와 nh_observations', () => {
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    await fs.access(DIST);
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    client = new Client({ name: 'nh-hooks-test', version: '0.0.0' });
    const useLauncher = process.platform !== 'win32';
    // Codex 플러그인처럼 서버 cwd는 작품 폴더가 아니다(플러그인 루트).
    await client.connect(new StdioClientTransport({
      command: useLauncher ? LAUNCHER : process.execPath,
      args: useLauncher ? ['mcp'] : [DIST, 'mcp'],
      cwd: path.dirname(path.dirname(LAUNCHER)),
      stderr: 'pipe',
    }));
  });

  afterAll(async () => {
    await client?.close();
    if (dir) await rmTmp(dir);
  });

  function text(res: unknown): string {
    return ((res as { content: { type: string; text: string }[] }).content[0]!).text;
  }

  it('도구 목록에 nh_hook·nh_observations가 있다', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['nh_hook', 'nh_observations']));
  });

  it('nh_hook 결과 텍스트는 훅 stdout으로 쓸 JSON 하나다', async () => {
    const deny = await client.callTool({
      name: 'nh_hook',
      arguments: { event: 'PreToolUse', cwd: dir, tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: 원고/1화.md\n*** End Patch' } },
    });
    expect(JSON.parse(text(deny)).hookSpecificOutput.permissionDecision).toBe('deny');
    const ss = await client.callTool({ name: 'nh_hook', arguments: { event: 'SessionStart', cwd: dir } });
    expect(JSON.parse(text(ss)).hookSpecificOutput.additionalContext).toContain('《달의 성》');
    const stop = await client.callTool({ name: 'nh_hook', arguments: { event: 'Stop', cwd: dir } });
    expect(JSON.parse(text(stop))).toEqual({});
  });

  it('nh_observations는 workspace를 받아 후보를 보여 준다(없으면 안내)', async () => {
    const res = await client.callTool({ name: 'nh_observations', arguments: { workspace: dir, status: 'candidate' } });
    expect(text(res)).toContain('조건에 맞는 설정 후보가 없어요');
  });
});
