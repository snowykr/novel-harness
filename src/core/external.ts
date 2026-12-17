import { harnessVersionChain, readDecisions } from './ledger.js';
import { currentDocVersions } from './index-build.js';
import { kindFromRel, loadRegistry } from './sources.js';
import type { Decision, SourceKind } from './types.js';
import type { Workspace } from './workspace.js';

export interface ExternalChange {
  doc: string;
  kind: SourceKind;
  confirmedVersion: string;
  currentVersion: string | null;
  status: 'changed' | 'missing';
  /** 이 판본에 기댄 마지막 결정. */
  decisionId: string;
}

const CONFIRMING_OPS = new Set(['confirm', 'revise', 'keep', 'answer', 'setting']);

/** 마지막 확정 시점의 문서 판본 manifest(문서 → {version, decisionId}). 원장에서 접어 만든다. */
export function confirmedManifest(decisions: Decision[]): Map<string, { version: string; decisionId: string }> {
  const out = new Map<string, { version: string; decisionId: string }>();
  for (const d of decisions) {
    if (!CONFIRMING_OPS.has(d.op)) continue;
    for (const [doc, version] of Object.entries(d.basis.docVersions)) out.set(doc, { version, decisionId: d.id });
  }
  return out;
}

/**
 * 외부 변경 감지(모든 모드): 마지막 확정 시점 manifest와 지금 문서를 비교한다.
 * 편집을 막지 않고 다음에 열 때 발견한다(architecture-plan §3).
 */
export async function detectExternalChanges(ws: Workspace): Promise<ExternalChange[]> {
  const [decisions, reg] = await Promise.all([readDecisions(ws), loadRegistry(ws)]);
  const manifest = confirmedManifest(decisions);
  if (manifest.size === 0) return [];
  const current = await currentDocVersions(ws, reg);
  const chain = harnessVersionChain(decisions);
  const out: ExternalChange[] = [];
  for (const [doc, m] of manifest) {
    const cur = current[doc] ?? null;
    if (cur === m.version || cur === chain(doc, m.version)) continue;
    const meta = reg.docs.find((d) => d.id === doc);
    out.push({
      doc,
      kind: meta?.kind ?? kindFromRel(doc),
      confirmedVersion: m.version,
      currentVersion: cur,
      status: cur === null ? 'missing' : 'changed',
      decisionId: m.decisionId,
    });
  }
  return out.sort((a, b) => (a.doc < b.doc ? -1 : 1));
}

/** 작가용 한 줄 안내. */
export function describeExternalChanges(changes: ExternalChange[]): string | null {
  if (changes.length === 0) return null;
  const settings = changes.filter((c) => c.kind === '설정집').length;
  const where = settings === changes.length ? '설정집이' : '확정에 쓴 문서가';
  return `${where} 바깥에서 ${changes.length}곳 바뀌었어요. 다시 검수할까요?`;
}
