import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initWorkspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { confirmObservations } from '../src/core/ledger.js';
import { copyFixture, DIST, REPO_ROOT, rmTmp } from './helpers.js';

const CHECK_TOOLS = ['nh_check', 'nh_findings', 'nh_coverage', 'nh_judgment_submit'];
const OBS_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'dalui-seong.observations.json');

type ToolText = { content: { type: string; text: string }[]; isError?: boolean };

function jsonOf(res: unknown): Record<string, unknown> {
  const text = (res as ToolText).content[0]!.text;
  return JSON.parse(text.slice(text.indexOf('\n\n') + 2)) as Record<string, unknown>;
}

describe('검수 도구(MCP stdio)', () => {
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    await fs.access(DIST);
    dir = await copyFixture();
    const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
    await scanSources(ws);
    const raw = JSON.parse(await fs.readFile(OBS_FILE, 'utf8')) as { observations: unknown[] };
    const res = await ingestObservations(ws, raw.observations, 'test');
    await confirmObservations(ws, { ids: res.accepted.map((a) => a.id), op: 'confirm', approval: { via: 'cli', evidence: {} } });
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

  it('도구 4개가 한국어·영어 설명과 workspace 인자를 갖고, 승인 대기(prompt)가 아니다', async () => {
    const { tools } = await client.listTools();
    for (const name of CHECK_TOOLS) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.description).toMatch(/[가-힣]/);
      expect(t!.description).toMatch(/ \/ [A-Z]/);
      expect(Object.keys((t!.inputSchema as { properties?: object }).properties ?? {})).toContain('workspace');
    }
    const mcp = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'plugin', '.mcp.json'), 'utf8'));
    const cfg = (mcp.mcpServers['novel-harness'].tools ?? {}) as Record<string, { approval_mode: string }>;
    for (const name of CHECK_TOOLS) expect(cfg[name]?.approval_mode, name).not.toBe('prompt');
  });

  it('nh_check → nh_findings → nh_coverage가 한국어 요약과 데이터를 돌려준다', async () => {
    const check = await client.callTool({ name: 'nh_check', arguments: { workspace: dir, scope: 'whole' } });
    expect((check as ToolText).isError).toBeFalsy();
    expect((check as ToolText).content[0]!.text).toMatch(/^작품 전체 검수 /);
    const data = jsonOf(check) as { state: string; counts: Record<string, number>; topFindings: { title: string }[]; questions: unknown[]; skipped: { reason: string }[] };
    expect(data.state).toBe('완료(누락 있음)');
    expect(data.counts['오류']).toBeGreaterThanOrEqual(2);
    expect(data.questions.length).toBeGreaterThan(0);
    expect(data.skipped.some((s) => s.reason === 'needs-model-judgment')).toBe(true);

    const f = jsonOf(await client.callTool({ name: 'nh_findings', arguments: { workspace: dir, checkId: 'timeline.', chapter: '2화' } })) as { findings: { checkId: string }[] };
    expect(f.findings.map((x) => x.checkId)).toEqual(['timeline.knowledge-before-use']);

    const cov = jsonOf(await client.callTool({ name: 'nh_coverage', arguments: { workspace: dir, axis: '구조' } })) as { checks: { checkId: string; judgmentUnits?: { unit: { type: string; id: string } }[] }[] };
    const hook = cov.checks.find((c) => c.checkId === 'structure.hook')!;
    expect(hook.judgmentUnits!.length).toBe(5);

    const bad = await client.callTool({ name: 'nh_check', arguments: { workspace: dir, scope: 'axis', target: '없는축' } });
    expect((bad as ToolText).isError).toBe(true);
  });

  it('nh_judgment_submit은 인용을 대조하고 영수증을 남긴다', async () => {
    const ok = await client.callTool({
      name: 'nh_judgment_submit',
      arguments: { workspace: dir, checkId: 'structure.hook', unit: { type: 'chapter', id: 'ch:5' }, verdict: 'pass', evidence: [{ doc: '원고/5화.md', quote: '철문 너머에서 아주 희미하게, 누군가 숨 쉬는 소리가 들려왔다.' }], submittedBy: 'test' },
    });
    expect((ok as ToolText).isError).toBeFalsy();
    expect((ok as ToolText).content[0]!.text).toContain('5화');
    const bad = await client.callTool({
      name: 'nh_judgment_submit',
      arguments: { workspace: dir, checkId: 'structure.hook', unit: { type: 'chapter', id: 'ch:5' }, verdict: 'pass', evidence: [{ doc: '원고/5화.md', quote: '없는 문장' }], submittedBy: 'test' },
    });
    expect((bad as ToolText).isError).toBe(true);
  });
});
