import { readJsonOr, writeJson } from './fsx.js';
import { stableHash } from './hash.js';
import { foldStatuses, harnessVersionChain, observationLocators, readDecisions } from './ledger.js';
import { loadObservations, semanticFingerprint } from './observe.js';
import { currentVersion, loadRegistry, versionOf } from './sources.js';
import {
  CurrentIndexSchema,
  POLICY_VERSION,
  type CurrentIndex,
  type Decision,
  type Observation,
  type SourceRegistry,
} from './types.js';
import { NH_PATHS, type Workspace } from './workspace.js';

/** 등록된 문서마다 지금 version(로컬은 디스크를 다시 읽는다). 읽지 못하면 값이 없다. */
export async function currentDocVersions(ws: Workspace, reg?: SourceRegistry): Promise<Record<string, string>> {
  const registry = reg ?? (await loadRegistry(ws));
  const out: Record<string, string> = {};
  for (const d of registry.docs) {
    if (d.readError) continue;
    const v = await currentVersion(ws, d.id, registry);
    if (v !== null) out[d.id] = v;
  }
  return out;
}

/**
 * 관찰 저장소와 승인 원장을 합쳐 현재 색인을 만든다(파생물, 언제든 재생성).
 * - 원장의 마지막 결정이 상태를 정한다. 결정이 없으면 candidate.
 * - 확정의 basis 문서가 지금 바뀌었거나, 확정 때 남긴 뜻 지문과 지금 관찰이 다르면 recheck(재확인 필요).
 * - 미확정 관찰의 근거 문서가 바뀌었으면 stale=true(재추출 대상).
 */
export function mergeIndex(args: {
  observations: Observation[];
  decisions: Decision[];
  docVersions: Record<string, string>;
}): CurrentIndex {
  const folded = foldStatuses(args.decisions);
  const chain = harnessVersionChain(args.decisions);
  const meta: CurrentIndex['meta'] = {};
  const counts = { candidate: 0, confirmed: 0, rejected: 0, recheck: 0 };
  const observations: Observation[] = [];
  for (const o of args.observations) {
    const f = folded.get(o.id);
    const stale = observationLocators(o).some((l) => args.docVersions[l.doc] !== l.version);
    let status = f?.status ?? 'candidate';
    if (status === 'confirmed' && f) {
      const basisStale = Object.entries(f.decision.basis.docVersions).some(([doc, v]) => args.docVersions[doc] !== chain(doc, v));
      // 확정 뒤 같은 id에 다른 뜻(참여자·장소 등)이 합쳐졌으면 작가가 확정한 내용이 아니다.
      const fingerprints = f.decision.payload?.fingerprints as Record<string, unknown> | undefined;
      const meaningChanged = fingerprints?.[o.id] !== semanticFingerprint(o);
      if (basisStale || meaningChanged) status = 'recheck';
    }
    counts[status] += 1;
    observations.push({ ...o, status } as Observation);
    meta[o.id] = { stale, ...(f ? { decisionId: f.decisionId } : {}) };
  }
  const lastDecision = args.decisions.at(-1)?.id ?? null;
  const indexHash = stableHash({
    docVersions: args.docVersions,
    lastDecision,
    observations: observations.map((o) => [o.id, o.status, meta[o.id]?.stale]),
    policy: POLICY_VERSION,
  });
  return {
    version: 1,
    builtAt: new Date().toISOString(),
    policyVersion: POLICY_VERSION,
    indexHash,
    docVersions: args.docVersions,
    observations,
    meta,
    counts,
  };
}

/** 색인을 계산만 한다(파일에 쓰지 않음). */
export async function computeIndex(ws: Workspace): Promise<CurrentIndex> {
  const [store, decisions, reg] = await Promise.all([loadObservations(ws), readDecisions(ws), loadRegistry(ws)]);
  const docVersions = await currentDocVersions(ws, reg);
  return mergeIndex({ observations: store.observations, decisions, docVersions });
}

/** 색인을 계산해 `.nh/index/current.json`에 쓴다. */
export async function buildIndex(ws: Workspace): Promise<CurrentIndex> {
  const idx = await computeIndex(ws);
  await writeJson(ws.abs(NH_PATHS.current), idx);
  return idx;
}

export async function readIndex(ws: Workspace): Promise<CurrentIndex | null> {
  const raw = await readJsonOr<unknown>(ws.abs(NH_PATHS.current), null);
  if (raw === null) return null;
  const parsed = CurrentIndexSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** 등록 뒤 디스크에서 바뀐 문서(다시 읽기 필요). */
export function docsChangedSinceScan(reg: SourceRegistry, docVersions: Record<string, string>): string[] {
  return reg.docs.filter((d) => !d.readError && docVersions[d.id] !== versionOf(d)).map((d) => d.id);
}
