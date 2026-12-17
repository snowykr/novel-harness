import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NhError } from './errors.js';
import { sha256 } from './hash.js';
import { ensureDir, exists, readJson, readJsonOr, writeJson, atomicWrite } from './fsx.js';
import {
  WorkspaceConfigSchema,
  type HistoryKind,
  type WorkspaceConfig,
  type WorkspaceMode,
  type QuestionsFile,
} from './types.js';
import { GitStore, findGit, gitInstallGuidance } from './history/git.js';
import { SnapshotStore } from './history/snapshot.js';
import { CHECKPOINT_OPS, recordedPaths, type HistoryApplyResult, type HistoryOpRequest, type HistoryStore } from './history/store.js';
import agentsTemplate from '../../plugin/templates/AGENTS.md';

/** 작품 폴더 규칙 파일. 훅이 없거나 신뢰되지 않은 호스트도 작품 폴더에서 읽는다. 작가가 이미 둔 AGENTS.md는 건드리지 않는다. */
export const AGENTS_FILE = 'AGENTS.md';

/** 작가에게 보이는 폴더(architecture-plan §3). */
export const AUTHOR_DIRS = ['설정집', '줄거리', '원고', '아이디어'] as const;
export const REVIEW_DIR = '검수';
export const NH_DIR = '.nh';

/**
 * `.nh/` 안의 파일 위치. 저장 형식(작업 폴더 기준 '/' 상대경로).
 * 보존 대상(다시 만들 수 없음)은 `.nh/` 바로 아래·`receipts/`·`turns/`에, 다시 만들 수 있는 파생물은 `index/`에 둔다.
 */
export const NH_PATHS = {
  config: '.nh/config.json',
  decisions: '.nh/decisions.jsonl',
  questions: '.nh/questions.json',
  /** 인용 대조를 통과한 모델 추출 관찰(유일본, 원장이 id로 확정한다). */
  observations: '.nh/observations.json',
  settingsDrafts: '.nh/settings-drafts.json',
  gitignore: '.nh/.gitignore',
  lock: '.nh/lock',
  unsaved: '.nh/unsaved.json',
  /** 파생물(재생성 가능, Git 제외). */
  index: '.nh/index',
  sources: '.nh/index/sources.json',
  current: '.nh/index/current.json',
  /** 검수 실행 영수증 `<runId>.json`(파생물: 색인으로 다시 돌리면 같은 결과). */
  runs: '.nh/index/runs',
  receipts: '.nh/receipts',
  /** 모델 판단 영수증(모델 작업, 보존 대상). */
  judgments: '.nh/receipts/judgments.json',
  snapshots: '.nh/s',
  cache: '.nh/cache',
  /** 마지막 체크포인트 때 작가 폴더 파일들의 sha256(Stop 훅이 바뀐 파일을 가르는 기준). */
  checkpointCache: '.nh/cache/checkpoint.json',
  turns: '.nh/turns',
  turnsLog: '.nh/turns/turns.jsonl',
} as const;

/**
 * 다시 만들 수 없는 `.nh/` 상태. 이력 작업과 Stop 체크포인트가 바뀐 것만 함께 기록한다(Git이면 커밋, 아니면 스냅샷).
 * 되돌리기는 이 경로들을 덮어쓰지 않는다.
 */
export const DURABLE_STATE_PATHS: readonly string[] = [
  NH_PATHS.config,
  NH_PATHS.gitignore,
  NH_PATHS.decisions,
  NH_PATHS.observations,
  NH_PATHS.questions,
  NH_PATHS.settingsDrafts,
  NH_PATHS.turnsLog,
  NH_PATHS.judgments,
];

export interface Workspace {
  root: string;
  config: WorkspaceConfig;
  /** 저장 형식 상대경로 → 절대경로. */
  abs(rel: string): string;
}

function makeWorkspace(root: string, config: WorkspaceConfig): Workspace {
  return {
    root,
    config,
    abs: (rel: string) => path.join(root, ...rel.split('/')),
  };
}

/** start에서 위로 올라가며 `.nh/config.json`이 있는 폴더를 찾는다. */
export async function discoverWorkspaceRoot(start: string): Promise<string | null> {
  let dir = path.resolve(start);
  for (;;) {
    if (await exists(path.join(dir, NH_DIR, 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** 작품 폴더를 연다. start가 없으면 NH_WORKSPACE 또는 현재 폴더에서 찾는다. */
export async function openWorkspace(start?: string): Promise<Workspace> {
  const from = start ?? process.env.NH_WORKSPACE ?? process.cwd();
  const root = await discoverWorkspaceRoot(from);
  if (!root) {
    throw new NhError('no-workspace', `작품 폴더를 찾지 못했어요(${from}). 먼저 "새 작품 시작"으로 작품을 등록해 주세요.`);
  }
  const raw = await readJson<unknown>(path.join(root, NH_DIR, 'config.json'));
  const parsed = WorkspaceConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NhError('bad-config', `작품 설정(.nh/config.json)을 읽지 못했어요: ${parsed.error.issues[0]?.message ?? ''}`);
  }
  return makeWorkspace(root, parsed.data);
}

export interface InitOptions {
  mode: WorkspaceMode;
  title?: string;
  /** gdocs 모드의 로컬 기록 방식. local-git은 git, local-plain은 snapshot으로 고정. */
  history?: HistoryKind;
  gdocsHomeDocId?: string;
}

export interface InitResult {
  workspace: Workspace;
  created: string[];
  git?: { path: string; version: string };
  history: HistoryApplyResult;
}

/** 파생물(index/: 원문 등록·현재 색인·지적·커버리지·실행 영수증)·캐시·락·스냅샷(Git 끔 모드 전용)은 Git에 넣지 않는다. */
const NH_GITIGNORE = 'cache/\nindex/\nlock\nlock.reclaim\ns/\nunsaved.json\n.*.nh-tmp-*\n';

export function historyKindFor(mode: WorkspaceMode, requested?: HistoryKind): HistoryKind {
  if (mode === 'local-git') return 'git';
  if (mode === 'local-plain') return 'snapshot';
  return requested ?? 'snapshot';
}

/** 새 작품 폴더를 만든다. 이미 작품이면 거부한다. Git 모드인데 Git이 없으면 설치 안내와 함께 거부한다. */
export async function initWorkspace(dir: string, opts: InitOptions): Promise<InitResult> {
  const root = path.resolve(dir);
  if (await exists(path.join(root, NH_DIR, 'config.json'))) {
    throw new NhError('already-workspace', `이미 작품으로 등록된 폴더예요: ${root}`);
  }
  if (opts.mode === 'gdocs' && !opts.gdocsHomeDocId) {
    throw new NhError('gdocs-home-missing', 'Google 문서 모드에는 작품 홈 문서 링크(문서 ID)가 필요해요.');
  }
  const history = historyKindFor(opts.mode, opts.history);
  let git: { path: string; version: string } | undefined;
  if (history === 'git') {
    const found = await findGit();
    if (!found) throw new NhError('git-missing', gitInstallGuidance());
    git = found;
  }

  const created: string[] = [];
  await ensureDir(root);
  const dirs = [
    ...(opts.mode === 'gdocs' ? [] : AUTHOR_DIRS),
    REVIEW_DIR,
    NH_PATHS.index,
    NH_PATHS.receipts,
    NH_PATHS.snapshots,
    NH_PATHS.cache,
    NH_PATHS.turns,
  ];
  for (const d of dirs) {
    const abs = path.join(root, ...d.split('/'));
    if (!(await exists(abs))) {
      await ensureDir(abs);
      created.push(`${d}/`);
    }
  }

  const config: WorkspaceConfig = {
    version: 1,
    title: opts.title?.trim() || path.basename(root),
    mode: opts.mode,
    history,
    createdAt: new Date().toISOString(),
  };
  if (opts.gdocsHomeDocId) config.gdocs = { homeDocId: opts.gdocsHomeDocId };
  const ws = makeWorkspace(root, config);

  const store = createHistoryStore(ws);
  const writeAgents = !(await exists(ws.abs(AGENTS_FILE)));
  const initialPaths = [NH_PATHS.config, NH_PATHS.gitignore, NH_PATHS.decisions, NH_PATHS.questions, ...(writeAgents ? [AGENTS_FILE] : [])];
  const result = await store.apply(
    { title: `작품 등록: ${config.title}`, nhOp: 'init', paths: initialPaths },
    async () => {
      await writeJson(ws.abs(NH_PATHS.config), config);
      await atomicWrite(ws.abs(NH_PATHS.gitignore), NH_GITIGNORE);
      if (!(await exists(ws.abs(NH_PATHS.decisions)))) await atomicWrite(ws.abs(NH_PATHS.decisions), '');
      if (!(await exists(ws.abs(NH_PATHS.questions)))) {
        const q: QuestionsFile = { version: 1, questions: [], bundles: [] };
        await writeJson(ws.abs(NH_PATHS.questions), q);
      }
      if (writeAgents) await atomicWrite(ws.abs(AGENTS_FILE), agentsTemplate);
    },
  );
  created.push(...initialPaths);
  const out: InitResult = { workspace: ws, created, history: result };
  if (git) out.git = git;
  return out;
}

export function createHistoryStore(ws: Workspace): HistoryStore {
  return ws.config.history === 'git' ? new GitStore(ws.root) : new SnapshotStore(ws.root);
}

// ───────────────────────── 미보존 표시 ─────────────────────────

export interface UnsavedRecord {
  ts: string;
  title: string;
  paths: string[];
  error: string;
}

export async function readUnsaved(ws: Workspace): Promise<UnsavedRecord[]> {
  return readJsonOr<UnsavedRecord[]>(ws.abs(NH_PATHS.unsaved), []);
}

/** 미보존 기록을 하나 더한다(다음 세션에서 알린다). */
export async function recordUnsaved(ws: Workspace, title: string, paths: readonly string[], error: string): Promise<void> {
  const unsaved = await readUnsaved(ws);
  unsaved.push({ ts: new Date().toISOString(), title, paths: [...paths], error });
  await writeJson(ws.abs(NH_PATHS.unsaved), unsaved);
}

const isAuthorPath = (rel: string) => AUTHOR_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));
const isNhPath = (rel: string) => rel === NH_DIR || rel.startsWith(`${NH_DIR}/`);

/**
 * nh 작업(반영·되돌리기 등)이 이력에 남긴 작가 파일을 체크포인트 기준값에도 반영한다.
 * 이걸 안 하면 다음 Stop 훅이 이미 기록된 변경을 '작업 중 바뀐 파일'로 다시 잡아 빈 기록을 작가 이력에 남긴다.
 * 기준값이 아직 없으면(첫 기록 전) 건드리지 않는다. 기준값 키는 NFC 이름이다.
 */
export async function syncCheckpointCache(ws: Workspace, paths: readonly string[]): Promise<void> {
  const authorPaths = paths.filter(isAuthorPath);
  if (authorPaths.length === 0) return;
  const cache = await readJsonOr<{ files: Record<string, string>; disk?: Record<string, string>; at?: string } | null>(ws.abs(NH_PATHS.checkpointCache), null);
  if (!cache) return;
  for (const rel of authorPaths) {
    const key = rel.normalize('NFC');
    try {
      cache.files[key] = sha256(await fs.readFile(ws.abs(rel)));
      if (key !== rel) (cache.disk ??= {})[key] = rel;
    } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') throw err;
      delete cache.files[key];
      if (cache.disk) delete cache.disk[key];
    }
  }
  await writeJson(ws.abs(NH_PATHS.checkpointCache), cache);
}

/**
 * 쓰기 전에, 쓸 작가 문서 중 마지막 기록 뒤 작가가 고친(아직 기록되지 않은) 것을 체크포인트 하나로 먼저 남긴다.
 * 이걸 안 하면 Git 모드에서 이 작업을 되돌릴 때 기록 직전본(작가 수정 전)으로 돌아가 작가 수정이 사라진다.
 * 먼저 남기지 못하면 미보존으로 남기고 작업을 멈춘다(작가 파일은 그대로). 호출자가 작품 락을 잡는다.
 */
export async function preserveAuthorChanges(ws: Workspace, store: HistoryStore, paths: readonly string[]): Promise<HistoryApplyResult | null> {
  const docs = [...new Set(paths)].filter((p) => !isNhPath(p));
  if (docs.length === 0) return null;
  const dirty = await store.unrecorded(docs);
  if (dirty.length === 0) return null;
  const title = `작업 전 바뀐 파일 보존(${dirty.length}개)`;
  const pre = await store.apply({ title, nhOp: 'checkpoint', paths: dirty }, async () => {});
  await syncCheckpointCache(ws, recordedPaths(pre, dirty));
  if (!pre.preserved) {
    const lost = pre.unsavedPaths ?? dirty;
    await recordUnsaved(ws, title, lost, pre.error ?? '');
    throw new NhError(
      'history-unpreserved',
      `작가가 고친 내용을 먼저 기록하지 못해 작업을 멈췄어요(미보존). 고친 내용은 그대로 있어요. ${pre.error ?? ''}`.trim(),
      { paths: lost },
    );
  }
  return pre;
}

/**
 * 이력 저장소로 쓰기를 실행한다. 바뀐 보존 상태(`DURABLE_STATE_PATHS`)도 같은 기록에 함께 남긴다.
 * 쓰기 작업이면 먼저 작가가 고친 미기록 변경을 따로 남긴다(`preserveAuthorChanges`).
 * 보존에 실패하면 `.nh/unsaved.json`에 남겨 다음 세션에서 알린다. 보존에 성공하면 같은 경로의 이전 미보존 기록을 지운다.
 * 호출자가 작품 락을 잡는다.
 */
export async function applyWithHistory(
  ws: Workspace,
  request: HistoryOpRequest,
  write: () => Promise<void>,
): Promise<HistoryApplyResult> {
  const op: HistoryOpRequest = { ...request, paths: [...new Set([...request.paths, ...DURABLE_STATE_PATHS])] };
  const store = createHistoryStore(ws);
  if (!CHECKPOINT_OPS.has(op.nhOp)) await preserveAuthorChanges(ws, store, request.paths);
  let result: HistoryApplyResult;
  try {
    result = await store.apply(op, write);
  } catch (err) {
    if (err instanceof NhError && err.code === 'write-rollback-failed') {
      await recordUnsaved(ws, op.title, (err.details?.paths as string[] | undefined) ?? request.paths, err.message);
    }
    throw err;
  }
  await syncCheckpointCache(ws, recordedPaths(result, request.paths));
  if (!result.preserved) {
    await recordUnsaved(ws, op.title, result.unsavedPaths ?? request.paths, result.error ?? '');
    return result;
  }
  const unsaved = await readUnsaved(ws);
  if (unsaved.length > 0) {
    const covered = new Set(op.paths);
    const rest = unsaved.filter((u) => !u.paths.every((p) => covered.has(p)));
    if (rest.length !== unsaved.length) {
      if (rest.length === 0) await fs.rm(ws.abs(NH_PATHS.unsaved), { force: true });
      else await writeJson(ws.abs(NH_PATHS.unsaved), rest);
    }
  }
  return result;
}
