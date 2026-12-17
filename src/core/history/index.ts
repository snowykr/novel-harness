import fs from 'node:fs/promises';
import path from 'node:path';
import { NhError } from '../errors.js';
import { sha256 } from '../hash.js';
import {
  AUTHOR_DIRS,
  NH_PATHS,
  applyWithHistory,
  createHistoryStore,
  preserveAuthorChanges,
  recordUnsaved,
  syncCheckpointCache,
  type Workspace,
} from '../workspace.js';
import {
  BASELINE_OP,
  STATE_OP,
  recordedPaths,
  type HistoryApplyResult,
  type HistoryEntry,
  type RestoreFilePlan,
  type RestoreLabel,
  type RestorePreview,
  type RestoreTarget,
} from './store.js';
import { readJsonOr, withLock, writeJson } from '../fsx.js';

export type { HistoryApplyResult, HistoryEntry, HistoryOpRequest, HistoryStore, RestoreDiff, RestorePreview, RestoreFilePlan } from './store.js';
export { BASELINE_OP, CHECKPOINT_OPS, STATE_OP } from './store.js';
export { GitStore, findGit, gitInstallGuidance } from './git.js';
export { SnapshotStore } from './snapshot.js';

/** 되돌리기로 덮어쓰면 안 되는 경로(승인 원장은 추가만 한다). */
const RESTORE_FORBIDDEN = new Set<string>([NH_PATHS.decisions, NH_PATHS.config]);
/**
 * 되돌리기는 작품 문서(작가 폴더 아래)만 다룬다. `.nh/` 상태(원장·설정·질문함)와 작품 폴더 규칙(AGENTS.md)은 건너뛴다.
 * 질문함은 검수·답 기록이 이력 없이 계속 바꾸므로 기록 시점 이전본으로 덮으면 그 뒤 질문과 답이 사라진다.
 * 질문함 반영 상태는 호출자가 문서에 맞춰 고친다.
 */
const isAuthorDoc = (rel: string) => {
  const key = rel.normalize('NFC');
  return AUTHOR_DIRS.some((d) => key.startsWith(`${d}/`));
};

/** 이 기록 뒤에 같은 파일을 또 바꾼 기록(최근 순). */
export interface LaterOp {
  id: string;
  ts: string;
  title: string;
}

export interface RestoreFileView extends RestoreFilePlan {
  /** 이 기록 뒤에 이 파일을 또 바꾼 기록. 비었는데 changedSinceOp이면 기록 없이(직접) 고친 것이다. */
  laterOps: LaterOp[];
}

export interface RestorePreviewWithNotes extends RestorePreview {
  /** 이번에 되돌릴 문서(질문함·확정 기록 제외, paths를 줬으면 그 문서만). */
  files: RestoreFileView[];
  /** 이 기록이 바꾼 작품 문서 전체. paths는 이 안에서 고른다. */
  opDocs: string[];
  /** 이 기록의 문서 중 이번에 그대로 두는 것(일부 되돌리기). */
  untouched: string[];
  /** 이 기록 뒤에 또 바뀐 문서. 하나라도 있으면 작가가 다시 확인해야(confirmLater) 되돌린다. */
  conflicts: string[];
  /** 되돌릴 수 없는 이유(있으면 restore가 거부된다). */
  blocked: string[];
  /** 작가에게 보여 줄 주의(작업 뒤에 또 바뀐 파일 등). */
  notes: string[];
}

export interface HistoryListEntry extends HistoryEntry {
  /** 이 기록이 바꾼 작품 문서(`.nh/` 상태 제외). 일부 되돌리기의 paths 후보. */
  docs: string[];
}

const docsOf = (paths: string[]) => paths.filter(isAuthorDoc);

/** 작가용 이력 목록. `.nh/` 상태만 담은 기록(`state`)은 되돌릴 문서가 없으므로 빼고 보여 준다. */
export async function listHistory(ws: Workspace, limit?: number): Promise<HistoryListEntry[]> {
  const entries = await createHistoryStore(ws).history({ ...(limit ? { limit } : {}), hideOps: new Set([STATE_OP]) });
  return entries.map((e) => ({ ...e, docs: docsOf(e.paths) }));
}

/** 작가가 말한 문서 경로를 비교 형식('/' 구분, NFC)으로 맞춘다. */
const normalizeDocPath = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').normalize('NFC');

/** 문서 이름 목록(확장자 뺀 파일 이름). 기록 제목과 작가용 문장에 쓴다. */
const docNames = (paths: string[]) => paths.map((p) => path.posix.basename(p).replace(/\.md$/i, '')).join(', ');

/** 원고는 하네스가 되돌리지 않는다(작가만 원고를 고친다). 원고 기록은 이력에 그대로 남는다. */
const MANUSCRIPT_DIR = '원고';
const isManuscript = (rel: string) => rel.normalize('NFC').startsWith(`${MANUSCRIPT_DIR}/`);

const MAX_LATER_SCAN = 500;

/**
 * 미리보기의 files는 실제로 되돌릴 파일만 담는다(질문함·확정 기록·원고 제외).
 * paths를 주면 그 기록의 문서 중 그것만 되돌린다(기록에 없는 문서·원고면 거부). 파일마다 줄 요약과, 이 기록 뒤에 그 파일을 또 바꾼 기록을 담는다.
 * 작품 등록 때의 기준 기록(baseline)은 비교 기준으로만 쓰고 되돌리지 않는다(blocked).
 */
export async function previewRestore(ws: Workspace, opId: string, paths?: string[]): Promise<RestorePreviewWithNotes> {
  const store = createHistoryStore(ws);
  const preview = await store.previewRestore(opId);
  const blocked: string[] = [];
  const notes: string[] = [];
  const docFiles = preview.files.filter((f) => isAuthorDoc(f.path));
  const opDocs = docFiles.map((f) => f.path);
  let chosen = docFiles;
  if (paths && paths.length > 0) {
    const want = [...new Set(paths.map(normalizeDocPath))];
    const missing = want.filter((w) => !opDocs.some((d) => d.normalize('NFC') === w));
    if (missing.length > 0) {
      const have = opDocs.length > 0 ? ` 이 기록이 바꾼 문서: ${opDocs.join(', ')}` : ' 이 기록에는 되돌릴 작품 문서가 없어요.';
      throw new NhError('restore-path-not-in-op', `이 기록에서 바뀐 문서가 아니에요: ${missing.join(', ')}.${have}`, { missing, opDocs });
    }
    chosen = docFiles.filter((f) => want.includes(f.path.normalize('NFC')));
    const manuscripts = chosen.filter((f) => isManuscript(f.path)).map((f) => f.path);
    if (manuscripts.length > 0) {
      throw new NhError(
        'restore-manuscript',
        `원고(${docNames(manuscripts)})는 되돌리지 않아요. 원고는 작가가 직접 고쳐 주세요. 원고의 예전 내용은 기록에 그대로 남아 있어요.`,
        { manuscripts },
      );
    }
  }
  const baseline = preview.nhOp === BASELINE_OP;
  const selected = baseline ? [] : chosen.filter((f) => !isManuscript(f.path));
  const untouched = opDocs.filter((p) => !selected.some((f) => f.path === p));
  const skippedManuscripts = baseline ? [] : opDocs.filter(isManuscript);

  const later = new Map<string, LaterOp[]>();
  if (selected.some((f) => f.changedSinceOp)) {
    const after = await store.history({ until: preview.opId, limit: MAX_LATER_SCAN, hideOps: new Set([STATE_OP]) });
    for (const e of after) {
      for (const p of e.paths) {
        if (!later.has(p)) later.set(p, []);
        later.get(p)!.push({ id: e.id, ts: e.ts, title: e.title });
      }
    }
  }
  const files: RestoreFileView[] = selected.map((f) => ({ ...f, laterOps: f.changedSinceOp ? later.get(f.path) ?? [] : [] }));

  if (baseline) {
    blocked.push('작품을 처음 등록할 때 남긴 기준 기록이라 되돌리지 않아요. 그 뒤에 바뀐 내용을 비교하는 기준으로만 써요.');
  }
  if (docFiles.length === 0 && preview.files.some((f) => RESTORE_FORBIDDEN.has(f.path))) {
    blocked.push(`확정 기록은 되돌리지 않아요. 확정을 취소하려면 '철회'로 새 결정을 남겨 주세요.`);
  }
  if (docFiles.length === 0 && blocked.length === 0) blocked.push('이 기록에는 되돌릴 작품 문서가 없어요.');
  if (selected.length === 0 && blocked.length === 0) {
    blocked.push('원고는 되돌리지 않아요. 이 기록에는 원고 말고 되돌릴 문서가 없어요. 원고는 작가가 직접 고쳐 주세요.');
  }
  if (docFiles.length < preview.files.length && files.length > 0) notes.push('확정 기록과 질문함 답은 그대로 두고 문서만 되돌려요.');
  if (skippedManuscripts.length > 0 && files.length > 0) {
    notes.push(`원고(${docNames(skippedManuscripts)})는 되돌리지 않고 그대로 둬요. 원고는 작가가 직접 고쳐 주세요.`);
  }
  const otherUntouched = untouched.filter((p) => !isManuscript(p));
  if (otherUntouched.length > 0 && files.length > 0) notes.push(`이 기록의 다른 문서(${otherUntouched.join(', ')})는 그대로 둬요.`);
  for (const f of files) {
    if (f.changedSinceOp) {
      const by = f.laterOps.length > 0
        ? `이 기록 뒤 ${f.laterOps.map((o) => `‘${o.title}’`).join(', ')}에서 또 바뀌었어요`
        : '이 기록 뒤에 직접 또 고친 내용이 있어요';
      notes.push(`${f.path}: ${by}. 되돌리면 그 뒤 변경도 사라져요.`);
    }
    if (f.restoreToSha === null) notes.push(`${f.path}: 이 기록에서 새로 만든 파일이라 되돌리면 지워져요.`);
  }
  const conflicts = files.filter((f) => f.changedSinceOp).map((f) => f.path);
  return { ...preview, files, opDocs, untouched, conflicts, blocked, notes };
}

export interface RestoreOptions {
  /** 이 기록의 작품 문서 중 되돌릴 것만(없으면 전부). */
  paths?: string[];
  /** 이 기록 뒤에 또 바뀐 문서를 덮어쓰는 것을 작가가 다시 확인했는지. */
  confirmLater?: boolean;
  /**
   * 문서를 되돌린 뒤 같은 작품 락 안에서 할 일(예: 질문함 반영 상태 맞추기). 락을 다시 잡지 않는 함수만 넘긴다.
   * 기록에 실패해도(미보존) 문서가 바뀌었으면 부른다.
   */
  afterRestore?: (paths: string[]) => Promise<void>;
}

/**
 * 미리보기의 currentSha를 expected로 받아 문서만 되돌린다. 되돌릴 문서가 없으면(확정 기록만 있는 기록·기준 기록·원고만 있는 기록) 거부한다.
 * 이 기록 뒤에 또 바뀐 문서가 있으면 confirmLater 없이는 거부한다. 일부만 되돌리면 제목에 문서 이름을, 트레일러에 경로를 남긴다.
 * 작품 락 하나 안에서 다시 확인 → 작가 미기록 변경 먼저 보존 → 쓰기·기록 → 체크포인트 기준값 → afterRestore 순으로 한다.
 */
export async function restoreOp(
  ws: Workspace,
  opId: string,
  expected: Record<string, string | null>,
  opts: RestoreOptions = {},
): Promise<HistoryApplyResult & { paths: string[] }> {
  return withLock(ws.abs(NH_PATHS.lock), () => restoreOpUnlocked(ws, opId, expected, opts));
}

async function restoreOpUnlocked(
  ws: Workspace,
  opId: string,
  expected: Record<string, string | null>,
  opts: RestoreOptions,
): Promise<HistoryApplyResult & { paths: string[] }> {
  const preview = await previewRestore(ws, opId, opts.paths);
  if (preview.blocked.length > 0) throw new NhError('restore-blocked', preview.blocked.join('\n'));
  // 미리보기 뒤 바뀐 파일은 충돌 확인보다 먼저 거부한다(작가가 본 미리보기가 낡았다). 저장소도 쓰기 전에 다시 확인한다.
  for (const f of preview.files) {
    if (!(f.path in expected)) {
      throw new NhError('restore-expected-missing', `되돌리기 확인값이 빠졌어요: ${f.path}. 미리보기부터 다시 해 주세요.`);
    }
    if (expected[f.path] !== f.currentSha) {
      throw new NhError('restore-stale', `미리보기 뒤에 파일이 바뀌어 되돌리기를 멈췄어요: ${f.path}. 미리보기부터 다시 해 주세요.`, { path: f.path });
    }
  }
  if (preview.conflicts.length > 0 && !opts.confirmLater) {
    throw new NhError(
      'restore-conflict',
      `이 기록 뒤에 또 바뀐 문서가 있어 되돌리기를 멈췄어요: ${preview.conflicts.join(', ')}. 되돌리면 그 뒤 변경도 사라져요. 작가가 그래도 되돌리겠다고 다시 확인하면 그때 진행해 주세요.`,
      { conflicts: preview.conflicts },
    );
  }
  const paths = preview.files.map((f) => f.path);
  const targets: Record<string, RestoreTarget> = Object.fromEntries(
    preview.files.map((f) => [f.path, { current: f.currentSha, restoreTo: f.restoreToSha }]),
  );
  const label: RestoreLabel = preview.untouched.length > 0
    ? { title: `되돌리기: ${preview.title} — ${docNames(paths)} 문서만`, trailers: { 'Nh-Restore-Paths': paths.join(', ') } }
    : {};
  const title = label.title ?? `되돌리기: ${preview.title}`;
  const store = createHistoryStore(ws);
  // 기록 없이 고친 작가 변경을 먼저 남긴다. 되돌리기를 다시 되돌릴 때 그 변경이 돌아오게 한다.
  await preserveAuthorChanges(ws, store, paths);
  let result: HistoryApplyResult;
  try {
    result = await store.restore(opId, targets, label);
  } catch (err) {
    if (err instanceof NhError && err.code === 'write-rollback-failed') {
      await recordUnsaved(ws, title, (err.details?.paths as string[] | undefined) ?? paths, err.message);
    }
    throw err;
  }
  await syncCheckpointCache(ws, recordedPaths(result, paths));
  if (!result.preserved) await recordUnsaved(ws, title, result.unsavedPaths ?? paths, result.error ?? '');
  if (opts.afterRestore) await opts.afterRestore(paths);
  return { ...result, paths };
}

/**
 * Stop 훅 등에서 쓰는 멱등 체크포인트: 지정 경로와 바뀐 `.nh/` 보존 상태의 지금 모습을 기록한다(바뀐 게 없으면 기록 없음).
 * 지워진 파일도 기록 대상이다(삭제를 남긴다). 호출자가 작품 락을 잡는다.
 */
export async function checkpoint(ws: Workspace, title: string, paths: string[], nhOp: 'checkpoint' | typeof BASELINE_OP = 'checkpoint'): Promise<HistoryApplyResult> {
  return applyWithHistory(ws, { title, nhOp, paths }, async () => {});
}

/** 상태 기록의 작가용 제목. */
export const STATE_TITLE = '작업 기록 저장';

/**
 * `.nh/` 보존 상태(관찰·질문함·턴 기록·기준값 초안·판단 영수증 등) 중 바뀐 것만 기록한다(Git이면 커밋 하나, 아니면 스냅샷 하나).
 * 바뀐 게 없으면 기록하지 않는다. 호출자가 작품 락을 잡는다.
 */
export async function checkpointStateUnlocked(ws: Workspace): Promise<HistoryApplyResult> {
  return applyWithHistory(ws, { title: STATE_TITLE, nhOp: STATE_OP, paths: [] }, async () => {});
}

// ───────────────────────── 작가 폴더 체크포인트 ─────────────────────────

/** 마지막 체크포인트 때 작가 폴더 파일들의 sha256(`.nh/cache/`, gitignore 대상). */
export const CHECKPOINT_STATE = NH_PATHS.checkpointCache;

/** files의 키는 NFC 이름(비교용), disk는 디스크 이름이 NFC와 다를 때 그 디스크 이름(읽기·기록용). */
interface CheckpointState {
  files: Record<string, string>;
  disk?: Record<string, string>;
  at?: string;
}

interface AuthorManifest {
  /** NFC 이름 → sha256. */
  files: Record<string, string>;
  /** NFC 이름 → 디스크 이름(작업 폴더 기준 '/' 상대경로). */
  disk: Record<string, string>;
}

/**
 * 디스크 이름 그대로 내려가며 파일을 모은다. NFD 이름(macOS에서 만든 파일을 Windows로 옮긴 경우 등)도 디스크 이름으로 열어야 한다.
 * 사라진 폴더는 건너뛰고, 그 밖의 읽기 실패는 던진다(조용히 빠뜨리면 그 파일이 기록에서 사라진다).
 */
async function walkFiles(root: string, rel: string, out: string[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return;
    throw new NhError('author-scan-failed', `작가 폴더를 읽지 못해 기록을 멈췄어요: ${rel.normalize('NFC')}. ${(err as Error).message}`, { rel });
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) await walkFiles(root, child, out);
    else if (e.isFile()) out.push(child);
  }
}

/** 작가 폴더(설정집·줄거리·원고·아이디어)의 지금 파일 sha256(NFC 이름 기준)과 디스크 이름. */
export async function authorManifest(ws: Workspace): Promise<AuthorManifest> {
  const found: string[] = [];
  for (const d of AUTHOR_DIRS) await walkFiles(ws.root, d, found);
  const out: AuthorManifest = { files: {}, disk: {} };
  for (const disk of found.sort()) {
    const key = disk.normalize('NFC');
    try {
      out.files[key] = sha256(await fs.readFile(ws.abs(disk)));
      out.disk[key] = disk;
    } catch (err) {
      // 읽는 사이 사라진 파일은 다음 체크포인트에서 처리한다. 그 밖의 실패는 숨기지 않는다.
      if ((err as { code?: string }).code !== 'ENOENT') {
        throw new NhError('author-scan-failed', `작가 파일을 읽지 못해 기록을 멈췄어요: ${key}. ${(err as Error).message}`, { rel: key });
      }
    }
  }
  return out;
}

export function changedPaths(before: Record<string, string>, now: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...keys].filter((k) => before[k] !== now[k]).sort();
}

export interface AuthorCheckpointResult {
  /** 마지막 체크포인트 뒤 바뀐 작가 파일(NFC 이름, 없으면 기록하지 않음). */
  changed: string[];
  /** 기록했으면 그 결과. */
  result?: HistoryApplyResult;
}

/**
 * 작가 폴더에서 마지막 체크포인트 뒤 바뀐 파일만 이력에 남긴다(Git이면 커밋, 아니면 스냅샷). gdocs 모드는 건너뛴다.
 * 작품 등록 직후(기존 원고의 첫 기록, 되돌릴 수 없는 기준 기록)와 Stop 훅이 같이 쓴다.
 */
export async function checkpointAuthorFiles(ws: Workspace): Promise<AuthorCheckpointResult> {
  if (ws.config.mode === 'gdocs') return { changed: [] };
  return withLock(ws.abs(NH_PATHS.lock), () => checkpointAuthorFilesUnlocked(ws));
}

async function checkpointAuthorFilesUnlocked(ws: Workspace): Promise<AuthorCheckpointResult> {
  const prev = await readJsonOr<CheckpointState>(ws.abs(CHECKPOINT_STATE), { files: {} });
  const now = await authorManifest(ws);
  const changed = changedPaths(prev.files, now.files);
  if (changed.length === 0) return { changed };
  const first = Object.keys(prev.files).length === 0;
  const title = first ? `작품 파일 기록 시작(${changed.length}개)` : `작업 중 바뀐 파일 보존(${changed.length}개)`;
  // 기록·파일 읽기는 디스크 이름으로 한다(지워진 파일은 마지막으로 본 디스크 이름).
  const diskOf = (key: string) => now.disk[key] ?? prev.disk?.[key] ?? key;
  const diskPaths = changed.map(diskOf);
  const result = await checkpoint(ws, title, diskPaths, first ? BASELINE_OP : 'checkpoint');
  const recorded = new Set(recordedPaths(result, diskPaths));
  if (recorded.size > 0) {
    // 기록하지 못한 파일은 기준값을 옮기지 않는다(다음 Stop이 다시 기록을 시도한다).
    const files: Record<string, string> = { ...prev.files };
    const disk: Record<string, string> = { ...(prev.disk ?? {}) };
    for (const key of changed) {
      if (!recorded.has(diskOf(key))) continue;
      if (key in now.files) files[key] = now.files[key]!;
      else delete files[key];
      if (now.disk[key] && now.disk[key] !== key) disk[key] = now.disk[key]!;
      else delete disk[key];
    }
    const state: CheckpointState = { files, at: new Date().toISOString() };
    if (Object.keys(disk).length > 0) state.disk = disk;
    await writeJson(ws.abs(CHECKPOINT_STATE), state);
  }
  return { changed, result };
}

export interface TurnCheckpointResult extends AuthorCheckpointResult {
  /** 작가 파일 기록과 별도로 남긴 `.nh/` 상태 기록(바뀐 게 없으면 entry null). */
  state: HistoryApplyResult;
}

/**
 * 한 턴이 끝날 때(Stop 훅) 쓰는 체크포인트. 바뀐 작가 파일이 있으면 그 기록에 바뀐 `.nh/` 상태를 함께 담고,
 * 작가 파일이 그대로면 `.nh/` 상태만 따로 기록한다(작가용 이력 목록에는 보이지 않음). gdocs 모드는 상태만 기록한다.
 */
export async function checkpointTurn(ws: Workspace): Promise<TurnCheckpointResult> {
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const author = ws.config.mode === 'gdocs' ? { changed: [] } : await checkpointAuthorFilesUnlocked(ws);
    const state = await checkpointStateUnlocked(ws);
    return { ...author, state };
  });
}
