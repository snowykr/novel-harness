import { NhError } from '../errors.js';
import { NH_PATHS, applyWithHistory, createHistoryStore, readUnsaved, type Workspace } from '../workspace.js';
import type { HistoryApplyResult, HistoryEntry, RestorePreview } from './store.js';
import { writeJson } from '../fsx.js';

export type { HistoryApplyResult, HistoryEntry, HistoryOpRequest, HistoryStore, RestorePreview, RestoreFilePlan } from './store.js';
export { GitStore, findGit, gitInstallGuidance } from './git.js';
export { SnapshotStore } from './snapshot.js';

/** 되돌리기로 덮어쓰면 안 되는 경로(승인 원장은 추가만 한다). */
const RESTORE_FORBIDDEN = new Set<string>([NH_PATHS.decisions, NH_PATHS.config]);

export interface RestorePreviewWithNotes extends RestorePreview {
  /** 되돌릴 수 없는 이유(있으면 restore가 거부된다). */
  blocked: string[];
  /** 작가에게 보여 줄 주의(작업 뒤에 또 바뀐 파일 등). */
  notes: string[];
}

export async function listHistory(ws: Workspace, limit?: number): Promise<HistoryEntry[]> {
  return createHistoryStore(ws).history(limit);
}

export async function previewRestore(ws: Workspace, opId: string): Promise<RestorePreviewWithNotes> {
  const preview = await createHistoryStore(ws).previewRestore(opId);
  const blocked: string[] = [];
  const notes: string[] = [];
  for (const f of preview.files) {
    if (RESTORE_FORBIDDEN.has(f.path)) {
      blocked.push(`${f.path}: 확정 기록은 되돌리지 않아요. 확정을 취소하려면 '철회'로 새 결정을 남겨 주세요.`);
    }
    if (f.changedSinceOp) notes.push(`${f.path}: 이 기록 뒤에 또 바뀌었어요. 되돌리면 그 뒤 변경도 사라져요.`);
    if (f.restoreToSha === null) notes.push(`${f.path}: 이 기록에서 새로 만든 파일이라 되돌리면 지워져요.`);
  }
  return { ...preview, blocked, notes };
}

/** 미리보기의 currentSha를 expected로 받아 되돌린다. 원장·설정 파일이 끼어 있으면 거부한다. */
export async function restoreOp(ws: Workspace, opId: string, expected: Record<string, string | null>): Promise<HistoryApplyResult> {
  const preview = await previewRestore(ws, opId);
  if (preview.blocked.length > 0) throw new NhError('restore-blocked', preview.blocked.join('\n'));
  const store = createHistoryStore(ws);
  const result = await store.restore(opId, expected);
  if (!result.preserved) {
    const unsaved = await readUnsaved(ws);
    unsaved.push({ ts: new Date().toISOString(), title: `되돌리기: ${preview.title}`, paths: preview.files.map((f) => f.path), error: result.error ?? '' });
    await writeJson(ws.abs(NH_PATHS.unsaved), unsaved);
  }
  return result;
}

/** Stop 훅 등에서 쓰는 멱등 체크포인트: 지정 경로의 지금 상태를 기록한다(바뀐 게 없으면 기록 없음). */
export async function checkpoint(ws: Workspace, title: string, paths: string[]): Promise<HistoryApplyResult> {
  // 지워진 파일도 기록 대상이다(삭제를 남긴다).
  return applyWithHistory(ws, { title, nhOp: 'checkpoint', paths }, async () => {});
}
