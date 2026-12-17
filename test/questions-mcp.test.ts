import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initWorkspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { copyFixture, DIST, REPO_ROOT, rmTmp } from './helpers.js';

const QUESTION_TOOLS = [
  'nh_questions_list', 'nh_questions_next', 'nh_answer', 'nh_question_defer', 'nh_question_dismiss',
  'nh_settings_recommend', 'nh_recommendation_submit', 'nh_reflect_preview', 'nh_reflect', 'nh_reflect_ack',
];
const PROMPT_TOOLS = ['nh_answer', 'nh_question_dismiss', 'nh_reflect', 'nh_reflect_ack'];

type ToolText = { content: { type: string; text: string }[]; isError?: boolean };

function jsonOf(res: unknown): Record<string, unknown> {
  const text = (res as ToolText).content[0]!.text;
  return JSON.parse(text.slice(text.indexOf('\n\n') + 2)) as Record<string, unknown>;
}

describe('질문 도구(MCP stdio)', () => {
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    await fs.access(DIST);
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    client = new Client({ name: 'nh-test', version: '0.0.0' });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [DIST, 'mcp'],
      cwd: REPO_ROOT,
      env: { HOME: process.env.HOME ?? '', PATH: path.dirname(process.execPath) },
      stderr: 'pipe',
    }));
  });

  afterAll(async () => {
    await client?.close();
    if (dir) await rmTmp(dir);
  });

  it('도구 10개가 한국어·영어 설명과 workspace 인자를 갖고, 쓰기 도구는 plugin/.mcp.json에서 prompt다', async () => {
    const { tools } = await client.listTools();
    for (const name of QUESTION_TOOLS) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.description).toMatch(/[가-힣]/);
      expect(t!.description).toMatch(/ \/ [A-Z]/);
      expect(Object.keys((t!.inputSchema as { properties?: object }).properties ?? {})).toContain('workspace');
    }
    const mcp = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'plugin', '.mcp.json'), 'utf8'));
    const cfg = mcp.mcpServers['novel-harness'].tools as Record<string, { approval_mode: string }>;
    for (const name of PROMPT_TOOLS) expect(cfg[name]?.approval_mode, name).toBe('prompt');
  });

  it('빈 질문함·추천·묶음을 workspace 인자로 돌려준다', async () => {
    const list = await client.callTool({ name: 'nh_questions_list', arguments: { workspace: dir } });
    expect((list as ToolText).isError).toBeFalsy();
    expect((list as ToolText).content[0]!.text).toMatch(/^열린 질문 0개/);
    const rec = await client.callTool({ name: 'nh_settings_recommend', arguments: { workspace: dir } });
    expect((rec as ToolText).isError).toBeFalsy();
    expect(jsonOf(rec).current).toBe(5);
    const next = await client.callTool({ name: 'nh_questions_next', arguments: { workspace: dir, criterion: 'same-scene' } });
    expect((next as ToolText).content[0]!.text).toMatch(/확인할 질문이 없어요/);
    const bad = await client.callTool({ name: 'nh_answer', arguments: { workspace: dir, userQuote: '1번', confirmText: '맞나요?', entries: [{ questionId: 1, interpretation: { text: '예' } }] } });
    expect(jsonOf(bad).outcomes).toEqual([{ questionId: '1', status: 'error', message: '질문을 찾지 못했어요: 1' }]);
  });
});
