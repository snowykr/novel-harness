import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { NhError, errorMessage } from '../core/errors.js';
import { openWorkspace, type Workspace } from '../core/workspace.js';

export interface ToolContext {
  version: string;
  /** 도구 인자 workspace(선택) → 작품. 없으면 NH_WORKSPACE, 그다음 현재 폴더에서 위로 찾는다. */
  resolveWorkspace(arg?: string): Promise<Workspace>;
  /** 작품이 아직 없을 때 쓸 기준 폴더(nh_init 등). */
  baseDir(arg?: string): string;
}

/**
 * 도구 등록 함수. 레인은 `src/mcp/tools/<이름>.ts`에서 `export function register(server, ctx)`를 내보내고
 * `src/mcp/tools/index.ts`의 TOOL_REGISTRARS에 한 줄 추가한다.
 */
export type ToolRegistrar = (server: McpServer, ctx: ToolContext) => void;

export function createToolContext(version: string): ToolContext {
  const base = () => process.env.NH_WORKSPACE ?? process.cwd();
  return {
    version,
    resolveWorkspace: (arg?: string) => openWorkspace(arg ? path.resolve(base(), arg) : undefined),
    baseDir: (arg?: string) => (arg ? path.resolve(base(), arg) : base()),
  };
}

/** 모든 도구가 받는 선택 인자. */
export const workspaceArg = z
  .string()
  .optional()
  .describe('작품 폴더 경로(선택). 없으면 현재 폴더에서 위로 찾음 / Optional workspace path; defaults to NH_WORKSPACE or cwd discovery.');

/** 한국어 요약 줄 + JSON 데이터를 하나의 텍스트 결과로 돌려준다. */
export function okResult(summary: string, data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: `${summary}\n\n${JSON.stringify(data, null, 2)}` }] };
}

export function errorResult(err: unknown): CallToolResult {
  const code = err instanceof NhError ? err.code : 'internal';
  const details = err instanceof NhError && err.details ? err.details : undefined;
  return {
    isError: true,
    content: [{ type: 'text', text: `${errorMessage(err)}\n\n${JSON.stringify({ ok: false, code, ...(details ? { details } : {}) }, null, 2)}` }],
  };
}

/** 핸들러 예외를 도구 오류 결과로 바꾼다(서버가 죽지 않게). */
export function guarded<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return errorResult(err);
    }
  };
}
