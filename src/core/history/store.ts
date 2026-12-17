/**
 * 이력 계약(architecture-plan §3 Store). 두 구현: GitStore(시스템 git), SnapshotStore(.nh/s/ 내용 주소).
 * 모든 경로는 작업 폴더 기준 '/' 구분 상대경로다.
 */

export interface HistoryOpRequest {
  /** 작가에게 보이는 한국어 제목(커밋 제목·manifest 이름). */
  title: string;
  /** 기계용 작업 종류(예: confirm, restore, init, checkpoint). 커밋 트레일러 `Nh-Op:`. */
  nhOp: string;
  /** 이 작업이 쓰는(또는 보존할) 경로. 이 경로만 기록한다. */
  paths: string[];
  /** 추가 트레일러(예: `Nh-Restores`). */
  trailers?: Record<string, string>;
}

/**
 * 쓰기 없이 "마지막 기록 이후 바뀐 것"만 남기는 작업. `checkpoint`는 작가 파일, `state`는 `.nh/` 보존 상태만 담는다.
 * `state` 기록은 작가용 이력 목록에서 빠진다(되돌릴 작품 문서가 없다).
 */
export const CHECKPOINT_OPS: ReadonlySet<string> = new Set(['checkpoint', 'state']);
export const STATE_OP = 'state';

export interface HistoryQuery {
  /** 최근 몇 건(걸러진 뒤 기준). */
  limit?: number;
  /** 빼고 볼 작업 종류(nhOp). */
  hideOps?: ReadonlySet<string>;
  /** 이 id의 기록에 닿으면 멈춘다(그 기록은 빼고). 어떤 기록 뒤에 쌓인 기록만 볼 때 쓴다. */
  until?: string;
}

export interface HistoryEntry {
  /** git: 커밋 해시 앞 12자, snapshot: op id. */
  id: string;
  ts: string;
  title: string;
  nhOp: string;
  paths: string[];
}

export interface HistoryApplyResult {
  /** 기록이 생겼으면 그 항목. 바뀐 것이 없으면 null. */
  entry: HistoryEntry | null;
  /** 보존에 성공했는지. false면 작가에게 `미보존`으로 알린다. */
  preserved: boolean;
  /** 보존 실패 사유(한국어). */
  error?: string;
  /** git: 우리와 무관하게 이미 staged된 파일. 건드리지 않고 남겨 둔다. */
  unrelatedStaged?: string[];
}

export interface RestoreFilePlan {
  path: string;
  /** 지금 파일의 sha256(없으면 null). restore의 expected로 다시 넘긴다. */
  currentSha: string | null;
  /** 이 작업 직후의 sha256(없으면 null). */
  afterSha: string | null;
  /** 되돌리면 될 내용의 sha256(작업 직전, 없으면 null = 삭제). */
  restoreToSha: string | null;
  /** 작업 이후에 파일이 또 바뀌었는지. */
  changedSinceOp: boolean;
  /** 지금 내용 → 되돌릴 내용의 줄 요약. 이전본을 읽지 못하면 없다. */
  diff?: RestoreDiff;
}

export interface RestoreDiff {
  /** 되돌리면 사라지는 줄 수(빈 줄 제외). */
  removedLines: number;
  /** 되돌리면 다시 생기는 줄 수(빈 줄 제외). */
  addedLines: number;
  /** 사라지는 줄 보기(앞의 몇 줄, 잘라서). */
  removedSample: string[];
  /** 다시 생기는 줄 보기. */
  addedSample: string[];
}

/** 되돌리기 기록의 제목·추가 트레일러(일부 되돌리기 등). 없으면 `되돌리기: <제목>`. */
export interface RestoreLabel {
  title?: string;
  trailers?: Record<string, string>;
}

export interface RestorePreview {
  opId: string;
  title: string;
  files: RestoreFilePlan[];
}

export interface HistoryStore {
  readonly kind: 'git' | 'snapshot';
  /** 쓰기 전에 보존 수단을 쓸 수 있는지 확인한다. 못 쓰면 한국어 사유를 담아 throw. */
  ensureReady(): Promise<void>;
  /**
   * write를 실행하고 그 결과를 지정 경로만 기록한다.
   * write가 실패하면 기록하지 않고 오류를 그대로 던진다.
   */
  apply(op: HistoryOpRequest, write: () => Promise<void>): Promise<HistoryApplyResult>;
  history(query?: HistoryQuery): Promise<HistoryEntry[]>;
  previewRestore(opId: string): Promise<RestorePreview>;
  /** expected: path → previewRestore가 돌려준 currentSha. 하나라도 다르면 거부한다. */
  restore(opId: string, expected: Record<string, string | null>, only?: Set<string>, label?: RestoreLabel): Promise<HistoryApplyResult>;
}
