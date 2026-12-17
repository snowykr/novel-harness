import fs from 'node:fs/promises';
import path from 'node:path';
import { NhError } from '../errors.js';
import { sha256 } from '../hash.js';
import { AUTHOR_DIRS, NH_PATHS, applyWithHistory, createHistoryStore, readUnsaved, type Workspace } from '../workspace.js';
import type { HistoryApplyResult, HistoryEntry, RestorePreview } from './store.js';
import { readJsonOr, withLock, writeJson } from '../fsx.js';

export type { HistoryApplyResult, HistoryEntry, HistoryOpRequest, HistoryStore, RestorePreview, RestoreFilePlan } from './store.js';
export { GitStore, findGit, gitInstallGuidance } from './git.js';
export { SnapshotStore } from './snapshot.js';

/** 되돌리기로 덮어쓰면 안 되는 경로(승인 원장은 추가만 한다). */
const RESTORE_FORBIDDEN = new Set<string>([NH_PATHS.decisions, NH_PATHS.config]);
/**
 * 되돌리기는 작품 문서만 다룬다. `.nh/` 상태(원장·설정·질문함)는 건너뛴다. 질문함은 검수·답 기록이 이력 없이 계속 바꾸므로
 * 기록 시점 이전본으로 덮으면 그 뒤 질문과 답이 사라진다. 질문함 반영 상태는 호출자가 문서에 맞춰 고친다.
 */
const isNhState = (rel: string) => rel === '.nh' || rel.startsWith('.nh/');

export interface RestorePreviewWithNotes extends RestorePreview {
  /** 되돌릴 수 없는 이유(있으면 restore가 거부된다). */
  blocked: string[];
  /** 작가에게 보여 줄 주의(작업 뒤에 또 바뀐 파일 등). */
  notes: string[];
}

export async function listHistory(ws: Workspace, limit?: number): Promise<HistoryEntry[]> {
  return createHistoryStore(ws).history(limit);
}

/** 미리보기의 files는 실제로 되돌릴 파일만 담는다(질문함·확정 기록 제외). */
export async function previewRestore(ws: Workspace, opId: string): Promise<RestorePreviewWithNotes> {
  const preview = await createHistoryStore(ws).previewRestore(opId);
  const blocked: string[] = [];
  const notes: string[] = [];
  const files = preview.files.filter((f) => !isNhState(f.path));
  if (files.length === 0 && preview.files.some((f) => RESTORE_FORBIDDEN.has(f.path))) {
    blocked.push(`확정 기록은 되돌리지 않아요. 확정을 취소하려면 '철회'로 새 결정을 남겨 주세요.`);
  }
  if (files.length === 0 && blocked.length === 0) blocked.push('이 기록에는 되돌릴 작품 문서가 없어요.');
  if (files.length < preview.files.length && files.length > 0) notes.push('확정 기록과 질문함 답은 그대로 두고 문서만 되돌려요.');
  for (const f of files) {
    if (f.changedSinceOp) notes.push(`${f.path}: 이 기록 뒤에 또 바뀌었어요. 되돌리면 그 뒤 변경도 사라져요.`);
    if (f.restoreToSha === null) notes.push(`${f.path}: 이 기록에서 새로 만든 파일이라 되돌리면 지워져요.`);
  }
  return { ...preview, files, blocked, notes };
}

/** 미리보기의 currentSha를 expected로 받아 문서만 되돌린다. 되돌릴 문서가 없으면(확정 기록만 있는 기록 등) 거부한다. */
export async function restoreOp(ws: Workspace, opId: string, expected: Record<string, string | null>): Promise<HistoryApplyResult & { paths: string[] }> {
  const preview = await previewRestore(ws, opId);
  if (preview.blocked.length > 0) throw new NhError('restore-blocked', preview.blocked.join('\n'));
  const paths = preview.files.map((f) => f.path);
  const store = createHistoryStore(ws);
  const result = await store.restore(opId, expected, new Set(paths));
  if (!result.preserved) {
    const unsaved = await readUnsaved(ws);
    unsaved.push({ ts: new Date().toISOString(), title: `되돌리기: ${preview.title}`, paths, error: result.error ?? '' });
    await writeJson(ws.abs(NH_PATHS.unsaved), unsaved);
  }
  return { ...result, paths };
}

/** Stop 훅 등에서 쓰는 멱등 체크포인트: 지정 경로의 지금 상태를 기록한다(바뀐 게 없으면 기록 없음). */
export async function checkpoint(ws: Workspace, title: string, paths: string[]): Promise<HistoryApplyResult> {
  // 지워진 파일도 기록 대상이다(삭제를 남긴다).
  return applyWithHistory(ws, { title, nhOp: 'checkpoint', paths }, async () => {});
}

// ───────────────────────── 작가 폴더 체크포인트 ─────────────────────────

/** 마지막 체크포인트 때 작가 폴더 파일들의 sha256(`.nh/cache/`, gitignore 대상). */
export const CHECKPOINT_STATE = `${NH_PATHS.cache}/checkpoint.json`;

interface CheckpointState {
  files: Record<string, string>;
  at?: string;
}

async function walkFiles(root: string, rel: string, out: string[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const child = `${rel}/${e.name.normalize('NFC')}`;
    if (e.isDirectory()) await walkFiles(root, child, out);
    else if (e.isFile()) out.push(child);
  }
}

/** 작가 폴더(설정집·줄거리·원고·아이디어)의 지금 파일 sha256. */
export async function authorManifest(ws: Workspace): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const d of AUTHOR_DIRS) await walkFiles(ws.root, d, files);
  const out: Record<string, string> = {};
  for (const rel of files.sort()) {
    try {
      out[rel] = sha256(await fs.readFile(ws.abs(rel)));
    } catch {
      // 읽는 사이 사라진 파일은 다음 체크포인트에서 처리한다.
    }
  }
  return out;
}

export function changedPaths(before: Record<string, string>, now: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...keys].filter((k) => before[k] !== now[k]).sort();
}

export interface AuthorCheckpointResult {
  /** 마지막 체크포인트 뒤 바뀐 작가 파일(없으면 기록하지 않음). */
  changed: string[];
  /** 기록했으면 그 결과. */
  result?: HistoryApplyResult;
}

/**
 * 작가 폴더에서 마지막 체크포인트 뒤 바뀐 파일만 이력에 남긴다(Git이면 커밋, 아니면 스냅샷). gdocs 모드는 건너뛴다.
 * 작품 등록 직후(기존 원고의 첫 기록)와 Stop 훅이 같이 쓴다.
 */
export async function checkpointAuthorFiles(ws: Workspace): Promise<AuthorCheckpointResult> {
  if (ws.config.mode === 'gdocs') return { changed: [] };
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const prev = await readJsonOr<CheckpointState>(ws.abs(CHECKPOINT_STATE), { files: {} });
    const now = await authorManifest(ws);
    const changed = changedPaths(prev.files, now);
    if (changed.length === 0) return { changed };
    const first = Object.keys(prev.files).length === 0;
    const title = first ? `작품 파일 기록 시작(${changed.length}개)` : `작업 중 바뀐 파일 보존(${changed.length}개)`;
    const result = await checkpoint(ws, title, changed);
    if (result.preserved) {
      await writeJson(ws.abs(CHECKPOINT_STATE), { files: now, at: new Date().toISOString() } satisfies CheckpointState);
    }
    return { changed, result };
  });
}
