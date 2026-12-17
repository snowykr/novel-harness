import type { ToolRegistrar } from '../context.js';
import { register as registerStatus } from './status.js';
import { register as registerInit } from './init.js';
import { register as registerSources } from './sources.js';
import { register as registerObserve } from './observe.js';
import { register as registerConfirm } from './confirm.js';
import { register as registerHistory } from './history.js';
import { register as registerHooks } from './hooks.js';
import { register as registerObservations } from './observations.js';
import { register as registerQuestions } from './questions.js';
import { register as registerRender } from './render.js';
import { register as registerCheck } from './check.js';
import { register as registerExtract } from './extract.js';

/**
 * MCP 도구 등록 목록. 레인은 자기 파일(`./checks.ts`, `./render.ts`, `./questions.ts` …)에
 * `export function register(server, ctx)`를 만들고 여기에 한 줄 추가한다.
 * 쓰기 도구를 추가하면 plugin/.mcp.json의 tools.<name>.approval_mode도 정한다.
 */
export const TOOL_REGISTRARS: ToolRegistrar[] = [
  registerStatus,
  registerInit,
  registerSources,
  registerObserve,
  registerExtract,
  registerConfirm,
  registerHistory,
  registerHooks,
  registerObservations,
  registerRender,
  registerQuestions,
  registerCheck,
];
