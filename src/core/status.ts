import { describeExternalChanges, detectExternalChanges, type ExternalChange } from './external.js';
import { computeIndex, docsChangedSinceScan } from './index-build.js';
import { loadQuestions } from './questions-file.js';
import { loadRegistry } from './sources.js';
import type { CurrentIndex, SourceKind, WorkspaceConfig } from './types.js';
import { readUnsaved, type UnsavedRecord, type Workspace } from './workspace.js';

export interface WorkspaceStatus {
  root: string;
  title: string;
  mode: WorkspaceConfig['mode'];
  history: WorkspaceConfig['history'];
  scannedAt: string | null;
  docs: { total: number; byKind: Record<SourceKind, number>; unreadable: string[] };
  /** 원고 화 번호(오름차순). */
  chapters: number[];
  observations: { candidate: number; confirmed: number; rejected: number; recheck: number; stale: number };
  /** 상태 화면·리포트·검수판 공통 개수(settingCountsLine). */
  settingCounts: SettingCounts;
  questions: { open: number; deferred: number };
  /** 등록 뒤 디스크에서 바뀐 문서(다시 읽기 필요). */
  changedSinceScan: string[];
  externalChanges: ExternalChange[];
  unsaved: UnsavedRecord[];
  /** 작가에게 보여 줄 한국어 요약 줄. */
  summary: string[];
}

export async function workspaceStatus(ws: Workspace): Promise<WorkspaceStatus> {
  const reg = await loadRegistry(ws);
  const idx = await computeIndex(ws);
  const [questions, externalChanges, unsaved] = await Promise.all([
    loadQuestions(ws),
    detectExternalChanges(ws),
    readUnsaved(ws),
  ]);
  const byKind: Record<SourceKind, number> = { 설정집: 0, 줄거리: 0, 원고: 0, 아이디어: 0, 기타: 0 };
  for (const d of reg.docs) byKind[d.kind] += 1;
  const chapters = [...new Set(reg.docs.filter((d) => d.kind === '원고' && d.chapterNo).map((d) => d.chapterNo!))].sort((a, b) => a - b);
  const stale = Object.values(idx.meta).filter((m) => m.stale).length;
  const open = questions.questions.filter((q) => q.status === 'open').length;
  const deferred = questions.questions.filter((q) => q.status === 'deferred').length;
  const changedSinceScan = docsChangedSinceScan(reg, idx.docVersions);
  const unreadable = reg.docs.filter((d) => d.readError).map((d) => d.id);
  const scannedAt = reg.docs.length > 0 ? reg.scannedAt : null;

  const summary: string[] = [];
  summary.push(`《${ws.config.title}》 ${modeLabel(ws.config.mode)}`);
  if (reg.docs.length === 0) summary.push('아직 읽은 문서가 없어요.');
  else {
    summary.push(
      `문서 ${reg.docs.length}개(설정집 ${byKind.설정집} · 줄거리 ${byKind.줄거리} · 원고 ${byKind.원고})` +
        (chapters.length ? `, 원고 ${chapterRange(chapters)}` : ''),
    );
  }
  summary.push(settingCountsLine(settingCounts(idx)));
  if (open || deferred) summary.push(`남은 질문 ${open}개` + (deferred ? `(보류 ${deferred}개)` : ''));
  if (changedSinceScan.length) summary.push(`읽은 뒤 바뀐 문서 ${changedSinceScan.length}개: 다시 읽어야 해요.`);
  const ext = describeExternalChanges(externalChanges);
  if (ext) summary.push(ext);
  if (unreadable.length) summary.push(`열 수 없는 문서 ${unreadable.length}개`);
  if (unsaved.length) summary.push(`미보존 기록 ${unsaved.length}건: 이력에 남기지 못한 변경이 있어요.`);

  return {
    root: ws.root,
    title: ws.config.title,
    mode: ws.config.mode,
    history: ws.config.history,
    scannedAt,
    docs: { total: reg.docs.length, byKind, unreadable },
    chapters,
    observations: { ...idx.counts, stale },
    settingCounts: settingCounts(idx),
    questions: { open, deferred },
    changedSinceScan,
    externalChanges,
    unsaved,
    summary,
  };
}

/** 작가에게 보여 줄 설정 개수: 관찰(설정 항목) 상태별 수 + 등록된 대상(엔티티) 수. 상태 화면·리포트·검수판이 같은 값을 쓴다. */
export interface SettingCounts {
  confirmed: number;
  candidate: number;
  recheck: number;
  /** 기각되지 않은 인물·장소·세력·물건·규칙 수. */
  entities: number;
}

export function settingCounts(idx: Pick<CurrentIndex, 'counts' | 'observations'>): SettingCounts {
  return {
    confirmed: idx.counts.confirmed,
    candidate: idx.counts.candidate,
    recheck: idx.counts.recheck,
    entities: idx.observations.filter((o) => o.axis === 'entity' && o.status !== 'rejected').length,
  };
}

export function settingCountsLine(c: SettingCounts): string {
  return (
    `설정 항목 확정 ${c.confirmed} / 미확정 ${c.candidate}` +
    (c.recheck ? ` / 재확인 필요 ${c.recheck}` : '') +
    ` · 등록된 인물·장소·세력·물건·규칙 ${c.entities}개`
  );
}

export function modeLabel(mode: WorkspaceConfig['mode']): string {
  if (mode === 'local-git') return '내 컴퓨터 + 자동 버전 기록';
  if (mode === 'local-plain') return '내 컴퓨터 폴더만';
  return 'Google 문서';
}

function chapterRange(ch: number[]): string {
  const first = ch[0]!;
  const last = ch.at(-1)!;
  const contiguous = last - first + 1 === ch.length;
  return contiguous ? (first === last ? `${first}화` : `${first}~${last}화`) : ch.map((c) => `${c}화`).join(', ');
}
