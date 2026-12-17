import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openWorkspace } from '../src/core/workspace.js';
import { dispatchHook } from '../src/hooks/index.js';
import { pendingTurnsFile, readTurns } from '../src/hooks/turns.js';
import { copyFixture, DIST, LAUNCHER, rmTmp } from './helpers.js';

const CORE_TOOLS = [
  'nh_status', 'nh_init', 'nh_scan', 'nh_source_put', 'nh_source_get',
  'nh_observe_submit', 'nh_confirm', 'nh_history', 'nh_restore_preview', 'nh_restore',
];

type ToolText = { content: { type: string; text: string }[]; isError?: boolean };

function jsonOf(res: unknown): Record<string, unknown> {
  const text = (res as ToolText).content[0]!.text;
  return JSON.parse(text.slice(text.indexOf('\n\n') + 2)) as Record<string, unknown>;
}

/** Codex MCP 기본 화이트리스트에 가까운 최소 환경(W-21). */
function minimalEnv(): Record<string, string> {
  const env: Record<string, string> = {
    HOME: process.env.HOME ?? '',
    PATH: `${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    LANG: 'ko_KR.UTF-8',
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

describe('MCP 서버(plugin/bin/nh mcp, stdio)', () => {
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    await fs.access(DIST);
    dir = await copyFixture();
    client = new Client({ name: 'nh-test', version: '0.0.0' });
    const useLauncher = process.platform !== 'win32';
    const transport = new StdioClientTransport({
      command: useLauncher ? LAUNCHER : process.execPath,
      args: useLauncher ? ['mcp'] : [DIST, 'mcp'],
      cwd: dir,
      env: minimalEnv(),
      stderr: 'pipe',
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
    if (dir) await rmTmp(dir);
  });

  it('도구 목록에 core 도구가 모두 있고 설명은 한국어·영어다', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of CORE_TOOLS) expect(names).toContain(n);
    const status = tools.find((t) => t.name === 'nh_status')!;
    expect(status.description).toMatch(/작품/);
    expect(status.description).toMatch(/Workspace summary/);
    expect(Object.keys((status.inputSchema as { properties?: object }).properties ?? {})).toContain('workspace');
  });

  it('작품이 없으면 nh_status가 한국어 오류를 돌려준다', async () => {
    const res = (await client.callTool({ name: 'nh_status', arguments: {} })) as ToolText;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('작품 폴더를 찾지 못했어요');
  });

  it('nh_init → nh_scan → nh_status가 픽스처 사본에서 동작한다', async () => {
    // 등록 전 첫 메시지(등록 동의)는 임시 보류됐다가 nh_init에서 턴 기록으로 옮겨진다.
    await dispatchHook('UserPromptSubmit', { cwd: dir, prompt: '이 폴더 소설 작업 시작하고 싶어. 깃은 안 쓸게', session_id: 's-1', turn_id: 'turn-1' });
    const init = jsonOf(await client.callTool({ name: 'nh_init', arguments: { mode: 'local-plain', title: '달의 성' } }));
    expect(init.ok).toBe(true);
    expect(init.pendingTurns).toBe(1);
    const ws = await openWorkspace(dir);
    const turns = await readTurns(ws);
    expect(turns.map((t) => [t.turnRef, t.sessionId, t.text])).toEqual([['turn-1', 's-1', '이 폴더 소설 작업 시작하고 싶어. 깃은 안 쓸게']]);
    await expect(fs.access(await pendingTurnsFile(dir))).rejects.toThrow();
    // 이미 있던 작가 문서(아이디어 포함 23개)를 첫 버전으로 남긴다.
    expect(init.baseline).toEqual({ files: 23, preserved: true });
    const scan = jsonOf(await client.callTool({ name: 'nh_scan', arguments: {} }));
    expect(scan.total).toBe(23);
    const res = (await client.callTool({ name: 'nh_status', arguments: {} })) as ToolText;
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('《달의 성》 내 컴퓨터 폴더만');
    const st = jsonOf(res);
    expect(st.chapters).toEqual([1, 2, 3, 4, 5]);
    expect(st.mode).toBe('local-plain');
    expect((st.docs as { byKind: Record<string, number> }).byKind.원고).toBe(5);
  });

  it('nh_source_get은 문단 번호를 붙여 주고, nh_observe_submit은 가짜 인용을 거부한다', async () => {
    const got = (await client.callTool({ name: 'nh_source_get', arguments: { doc: '원고/3화.md', maxChars: 800 } })) as ToolText;
    expect(got.content[0]!.text).toContain('[1] # 3화 축제의 밤');
    const meta = JSON.parse(got.content[1]!.text) as { nextParagraph: number | null; chapterNo: number };
    expect(meta.chapterNo).toBe(3);
    expect(meta.nextParagraph).toBeGreaterThan(1);

    const sub = jsonOf(await client.callTool({
      name: 'nh_observe_submit',
      arguments: {
        extractedBy: 'test',
        observations: [
          { axis: 'event', label: '하준의 죽음', participants: ['하준'], chapter: 3, evidence: [{ doc: '원고/3화.md', quote: '하준의 숨이 멎었다.' }] },
          { axis: 'event', label: '가짜 사건', participants: [], evidence: [{ doc: '원고/3화.md', quote: '하준이 웃으며 일어섰다.' }] },
        ],
      },
    }));
    expect((sub.accepted as unknown[]).length).toBe(1);
    expect((sub.rejected as { index: number }[])[0]!.index).toBe(1);
    expect(sub.counts).toMatchObject({ candidate: 1 });

    // 확정 승인: 훅 턴 기록과 대조된 발화가 있어야 hook-turn. 승인 창은 요청만 했을 뿐 관찰하지 못한다.
    const id = (sub.accepted as { id: string }[])[0]!.id;
    await dispatchHook('UserPromptSubmit', { cwd: dir, prompt: '그거 확정해줘', session_id: 's-1', turn_id: 'turn-confirm' });
    const conf = jsonOf(await client.callTool({ name: 'nh_confirm', arguments: { ids: [id], userQuote: '확정해줘' } })) as { decision: { approval: { via: string; observation: string; requestedApprovalMode: string; evidence: { userEvidence: { turnRef: string }[] } } } };
    expect(conf.decision.approval).toMatchObject({ via: 'hook-turn', observation: 'observed', requestedApprovalMode: 'prompt' });
    expect(conf.decision.approval.evidence.userEvidence[0]!.turnRef).toBe('turn-confirm');
  });

  it('nh_extract_plan은 추출한 화를 빼고 계획하고, nh_roster·nh_source_get(toParagraph)이 동작한다', async () => {
    const res = (await client.callTool({ name: 'nh_extract_plan', arguments: {} })) as ToolText;
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toMatch(/^문서 \d+개/);
    const plan = jsonOf(res) as { waves: { kind: string; ranges: { doc: string }[] }[][]; summary: { waves: number } };
    expect(plan.waves[0]!.every((u) => u.kind === 'roster')).toBe(true);
    const docs = plan.waves.flat().flatMap((u) => u.ranges.map((r) => r.doc));
    expect(docs).not.toContain('원고/3화.md');
    expect(docs).toContain('원고/4화.md');
    const roster = jsonOf(await client.callTool({ name: 'nh_roster', arguments: {} })) as { entities: unknown[] };
    expect(roster.entities).toEqual([]);
    const got = (await client.callTool({ name: 'nh_source_get', arguments: { doc: '원고/3화.md', fromParagraph: 2, toParagraph: 3 } })) as ToolText;
    expect(JSON.parse(got.content[1]!.text)).toMatchObject({ fromParagraph: 2, toParagraph: 3, nextParagraph: null });
    expect(got.content[0]!.text).toContain('맡은 구간 끝');
  });
});

describe('nh hook', () => {
  it('처리기가 없는 이벤트는 fail-open으로 {}를 낸다', async () => {
    const out = await new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, [DIST, 'hook', 'session-start'], (err, stdout) => (err ? reject(err) : resolve(stdout)));
      child.stdin!.end(JSON.stringify({ hook_event_name: 'SessionStart', cwd: '/tmp' }));
    });
    expect(JSON.parse(out)).toEqual({});
  });
});
