import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { NhError, errorMessage } from './core/errors.js';
import { josa } from './core/josa.js';
import { buildIndex } from './core/index-build.js';
import { confirmObservations, labelOf } from './core/ledger.js';
import { checkpointAuthorFiles, listHistory } from './core/history/index.js';
import { loadObservations } from './core/observe.js';
import { scanSources } from './core/sources.js';
import { modeLabel, workspaceStatus } from './core/status.js';
import { initWorkspace, openWorkspace } from './core/workspace.js';
import { flushPendingTurns } from './hooks/turns.js';
import { WorkspaceModeSchema, HistoryKindSchema } from './core/types.js';
import { runHook } from './hooks/index.js';
import { NH_VERSION } from './version.js';

const USAGE = `nh ${NH_VERSION} — novel-harness

사용법:
  nh init <폴더> --mode local-git|local-plain|gdocs [--title 이름] [--history git|snapshot] [--gdocs-home 문서ID]
  nh status [--workspace 폴더] [--json]
  nh scan [--workspace 폴더]
  nh confirm <항목 id...> [--reject] [--yes] [--workspace 폴더]
  nh history [--limit N] [--workspace 폴더]
  nh mcp                      MCP 서버(stdio)
  nh hook <event>             훅 처리(stdin JSON → stdout JSON)
  nh --version
`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(['json', 'reject', 'yes', 'help', 'version']);

function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-v') flags.set('version', true);
    else if (a === '-h') flags.set('help', true);
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) flags.set(name, a.slice(eq + 1));
      else if (BOOLEAN_FLAGS.has(name)) flags.set(name, true);
      else {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new NhError('usage', `--${name} 뒤에 값이 필요해요.`);
        flags.set(name, v);
        i++;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function flagStr(p: Parsed, name: string): string | undefined {
  const v = p.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const ans = (await rl.question(`${question} (예/아니요) `)).trim();
    return /^(예|네|응|y|yes)$/i.test(ans);
  } finally {
    rl.close();
  }
}

async function cmdInit(p: Parsed): Promise<number> {
  const dir = p.positional[1];
  const modeRaw = flagStr(p, 'mode');
  if (!dir || !modeRaw) throw new NhError('usage', '폴더와 --mode를 알려 주세요. 예: nh init "달의 성" --mode local-plain');
  const mode = WorkspaceModeSchema.safeParse(modeRaw);
  if (!mode.success) throw new NhError('usage', '--mode는 local-git, local-plain, gdocs 중 하나예요.');
  const historyRaw = flagStr(p, 'history');
  const history = historyRaw ? HistoryKindSchema.parse(historyRaw) : undefined;
  const title = flagStr(p, 'title');
  const home = flagStr(p, 'gdocs-home');
  const res = await initWorkspace(path.resolve(dir), {
    mode: mode.data,
    ...(title ? { title } : {}),
    ...(history ? { history } : {}),
    ...(home ? { gdocsHomeDocId: home } : {}),
  });
  out(`《${res.workspace.config.title}》${josa(res.workspace.config.title, '을/를')} ${modeLabel(mode.data)} 방식으로 등록했어요: ${res.workspace.root}`);
  await flushPendingTurns(res.workspace);
  const base = await checkpointAuthorFiles(res.workspace);
  if (base.changed.length > 0) {
    out(base.result?.preserved ? `이미 있던 문서 ${base.changed.length}개를 첫 버전으로 기록했어요.` : `이미 있던 문서 ${base.changed.length}개의 첫 기록은 남기지 못했어요.`);
  }
  out('원고는 바꾸지 않았어요.');
  return 0;
}

async function cmdStatus(p: Parsed): Promise<number> {
  const ws = await openWorkspace(flagStr(p, 'workspace'));
  const st = await workspaceStatus(ws);
  if (p.flags.has('json')) out(JSON.stringify(st, null, 2));
  else for (const l of st.summary) out(l);
  return 0;
}

async function cmdScan(p: Parsed): Promise<number> {
  const ws = await openWorkspace(flagStr(p, 'workspace'));
  const r = await scanSources(ws);
  await buildIndex(ws);
  out(`문서 ${r.total}개를 읽었어요. 새 문서 ${r.added.length} · 바뀐 문서 ${r.changed.length} · 없어진 문서 ${r.removed.length}`);
  for (const u of r.unreadable) out(`  열 수 없음: ${u.id} (${u.reason})`);
  return 0;
}

async function cmdConfirm(p: Parsed): Promise<number> {
  const ids = p.positional.slice(1);
  if (ids.length === 0) throw new NhError('usage', '확정할 항목 id를 알려 주세요.');
  const ws = await openWorkspace(flagStr(p, 'workspace'));
  const store = await loadObservations(ws);
  const byId = new Map(store.observations.map((o) => [o.id, o]));
  const op = p.flags.has('reject') ? 'reject' : 'confirm';
  const verb = op === 'confirm' ? '확정' : '기각';
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) throw new NhError('obs-not-found', `찾지 못한 항목이 있어요: ${missing.join(', ')}`);
  for (const id of ids) out(`· ${id}: ${labelOf(byId.get(id)!)}`);
  const tty = Boolean(process.stdin.isTTY);
  let evidence: Record<string, unknown>;
  if (tty) {
    if (!(await askYes(`위 ${ids.length}건을 ${verb}할까요?`))) {
      out('그만뒀어요. 아무것도 바꾸지 않았어요.');
      return 0;
    }
    evidence = { tty: true, prompt: `${verb} 확인`, answeredAt: new Date().toISOString(), user: os.userInfo().username };
  } else if (p.flags.has('yes')) {
    evidence = { tty: false, flag: '--yes', at: new Date().toISOString() };
  } else {
    throw new NhError('approval-missing', '터미널에서 직접 실행해 확인해 주세요(또는 --yes).');
  }
  const res = await confirmObservations(ws, { ids, op, approval: { via: 'cli', ...(tty ? { observation: 'observed' as const } : {}), evidence } });
  await buildIndex(ws);
  out(`${ids.length}건 ${verb}했어요(${res.decision.id}). 원고는 그대로예요.`);
  if (!res.history.preserved) out(`미보존: ${res.history.error ?? ''}`);
  return 0;
}

async function cmdHistory(p: Parsed): Promise<number> {
  const ws = await openWorkspace(flagStr(p, 'workspace'));
  const limit = Number(flagStr(p, 'limit') ?? '20');
  const entries = await listHistory(ws, Number.isFinite(limit) && limit > 0 ? limit : 20);
  if (entries.length === 0) out('아직 기록이 없어요.');
  for (const e of entries) {
    out(`${e.id}  ${e.ts.slice(0, 16).replace('T', ' ')}  ${e.title}${e.docs.length > 0 ? `  [${e.docs.join(', ')}]` : ''}`);
  }
  return 0;
}

async function cmdHook(p: Parsed): Promise<number> {
  const event = p.positional[1];
  if (!event) throw new NhError('usage', '훅 이벤트 이름이 필요해요. 예: nh hook session-start');
  const res = await runHook(event, await readStdin());
  if (res.error) process.stderr.write(`${res.error}\n`);
  out(JSON.stringify(res.output));
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  let p: Parsed;
  try {
    p = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n${USAGE}`);
    return 2;
  }
  const cmd = p.positional[0];
  if (p.flags.has('version') && !cmd) {
    out(NH_VERSION);
    return 0;
  }
  if (!cmd || p.flags.has('help') || cmd === 'help') {
    out(USAGE);
    return cmd || p.flags.has('help') ? 0 : 2;
  }
  try {
    switch (cmd) {
      case 'mcp': {
        const { runStdioServer } = await import('./mcp/server.js');
        await runStdioServer();
        return -1; // 서버는 stdin이 닫힐 때까지 살아 있다.
      }
      case 'init': return await cmdInit(p);
      case 'status': return await cmdStatus(p);
      case 'scan': return await cmdScan(p);
      case 'confirm': return await cmdConfirm(p);
      case 'history': return await cmdHistory(p);
      case 'hook': return await cmdHook(p);
      default:
        process.stderr.write(`모르는 명령이에요: ${cmd}\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n`);
    return err instanceof NhError && err.code === 'usage' ? 2 : 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`${errorMessage(err)}\n`);
    process.exitCode = 1;
  },
);
