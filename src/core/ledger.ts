import { promises as fs } from 'node:fs';
import { NhError } from './errors.js';
import { appendLine, withLock } from './fsx.js';
import { loadObservations, semanticFingerprint } from './observe.js';
import { currentVersion, loadRegistry } from './sources.js';
import {
  DecisionSchema,
  POLICY_VERSION,
  WorkSettingKeySchema,
  type Approval,
  type UserEvidence,
  type Decision,
  type DecisionOp,
  type Locator,
  type Observation,
  type ObservationStatus,
  type WorkSettings,
} from './types.js';
import { applyWithHistory, NH_PATHS, type Workspace } from './workspace.js';
import type { HistoryApplyResult } from './history/store.js';

/** 승인 원장 전체를 읽는다. 깨진 줄이 있으면 줄 번호와 함께 거부한다. */
export async function readDecisions(ws: Workspace): Promise<Decision[]> {
  let raw: string;
  try {
    raw = await fs.readFile(ws.abs(NH_PATHS.decisions), 'utf8');
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return [];
    throw err;
  }
  const out: Decision[] = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new NhError('ledger-corrupt', `확정 기록(.nh/decisions.jsonl) ${i + 1}번째 줄이 깨졌어요.`);
    }
    const parsed = DecisionSchema.safeParse(json);
    if (!parsed.success) {
      throw new NhError('ledger-corrupt', `확정 기록 ${i + 1}번째 줄 형식이 맞지 않아요: ${parsed.error.issues[0]?.message ?? ''}`);
    }
    out.push(parsed.data);
  }
  return out;
}

export function nextDecisionId(decisions: Decision[]): string {
  let max = 0;
  for (const d of decisions) max = Math.max(max, Number(d.id.slice(2)));
  return `D-${String(max + 1).padStart(4, '0')}`;
}

const STATUS_BY_OP: Partial<Record<DecisionOp, ObservationStatus>> = {
  confirm: 'confirmed',
  revise: 'confirmed',
  keep: 'confirmed',
  reject: 'rejected',
  withdraw: 'rejected',
};

export interface FoldedStatus {
  status: ObservationStatus;
  decisionId: string;
  decision: Decision;
}

/** 원장을 앞에서부터 접어 대상별 현재 상태를 만든다(뒤 결정이 앞 결정을 대체). */
export function foldStatuses(decisions: Decision[]): Map<string, FoldedStatus> {
  const out = new Map<string, FoldedStatus>();
  for (const d of decisions) {
    const status = STATUS_BY_OP[d.op];
    if (!status) continue;
    for (const t of d.targets) out.set(t, { status, decisionId: d.id, decision: d });
  }
  return out;
}

/** setting 결정을 접어 확정된 작품 기준값을 만든다. 추천 초안은 원장에 없다. */
export function foldSettings(decisions: Decision[]): WorkSettings {
  const out: WorkSettings = {};
  for (const d of decisions) {
    if (d.op !== 'setting') continue;
    const key = WorkSettingKeySchema.safeParse(d.targets[0]);
    if (!key.success) continue;
    const value = d.payload?.value;
    out[key.data] = {
      status: 'confirmed',
      decisionId: d.id,
      ...(typeof value === 'number' ? { value } : {}),
    };
  }
  return out;
}

/**
 * nh가 직접 쓴 판본 이동(reflect 결정의 previousVersions → basis.docVersions)을 따라가는 함수.
 * 확정·답의 근거 판본이 nh 반영으로만 바뀌었으면 지금 판본으로 이어져 '바깥 변경'이나 재확인 대상으로 보지 않는다.
 */
export function harnessVersionChain(decisions: Decision[]): (doc: string, version: string) => string {
  const next = new Map<string, string>();
  for (const d of decisions) {
    if (d.op !== 'reflect') continue;
    const prev = (d.payload?.previousVersions ?? {}) as Record<string, unknown>;
    for (const [doc, v] of Object.entries(d.basis.docVersions)) {
      const old = prev[doc];
      if (typeof old === 'string' && old !== v) next.set(`${doc}\u0000${old}`, v);
    }
  }
  return (doc, version) => {
    let cur = version;
    const seen = new Set<string>();
    while (!seen.has(cur)) {
      seen.add(cur);
      const n = next.get(`${doc}\u0000${cur}`);
      if (n === undefined) break;
      cur = n;
    }
    return cur;
  };
}

/** 관찰의 모든 위치 필드(evidence + 축별 위치). */
export function observationLocators(o: Observation): Locator[] {
  const locs = [...o.evidence];
  if (o.axis === 'orderConstraint') locs.push(o.source);
  if (o.axis === 'knowledge') locs.push(o.learnedIn);
  if (o.axis === 'promise') {
    locs.push(o.plantedIn, ...o.progress);
    if (o.paidIn) locs.push(o.paidIn);
  }
  return locs;
}

export type { Approval };

/**
 * MCP 쓰기 도구의 승인 기록. 검증된 작가 발화(hook-turn)가 있으면 그것이 승인 증거다.
 * 없으면 도구가 요청한 승인 창(approval_mode=prompt)뿐이라 'mcp-approval' + requested-not-observed로 남긴다
 * (호스트가 approval_policy=never면 창이 뜨지 않아도 우리는 알 수 없다).
 */
export function toolApproval(tool: string, userEvidence: UserEvidence[], extra: Record<string, unknown> = {}): Approval {
  if (userEvidence.length > 0) {
    return { via: 'hook-turn', observation: 'observed', requestedApprovalMode: 'prompt', evidence: { tool, ...extra, userEvidence } };
  }
  return { via: 'mcp-approval', observation: 'requested-not-observed', requestedApprovalMode: 'prompt', evidence: { tool, ...extra } };
}

export interface RecordDecisionInput {
  op: DecisionOp;
  targets: string[];
  payload?: Record<string, unknown>;
  /** 결정이 기대는 문서와 그 version. 확정 계열(confirm·revise·keep·answer·setting)은 지금 version과 같아야 한다. */
  docVersions: Record<string, string>;
  approval: Approval;
  /** 커밋 제목·manifest 이름(한국어). */
  title: string;
}

export interface RecordDecisionResult {
  decision: Decision;
  history: HistoryApplyResult;
}

/** 지금 문서 version과 비교해 바뀐 문서 목록을 돌려준다. */
export async function staleDocs(ws: Workspace, docVersions: Record<string, string>): Promise<string[]> {
  const [reg, decisions] = await Promise.all([loadRegistry(ws), readDecisions(ws)]);
  const chain = harnessVersionChain(decisions);
  const stale: string[] = [];
  for (const [doc, version] of Object.entries(docVersions)) {
    const cur = await currentVersion(ws, doc, reg);
    if (cur !== version && cur !== chain(doc, version)) stale.push(doc);
  }
  return stale.sort();
}

const NEEDS_CURRENT_BASIS = new Set<DecisionOp>(['confirm', 'revise', 'keep', 'answer', 'setting']);
const NEEDS_APPROVAL = new Set<DecisionOp>(['confirm', 'revise', 'keep', 'withdraw', 'answer', 'setting', 'reject']);

async function appendDecisionLocked(ws: Workspace, input: RecordDecisionInput): Promise<RecordDecisionResult> {
  if (NEEDS_APPROVAL.has(input.op) && input.approval.via === 'none') {
    throw new NhError('approval-missing', '작가가 직접 승인한 기록이 없어 확정할 수 없어요. 제안까지만 할 수 있어요.');
  }
  if (NEEDS_CURRENT_BASIS.has(input.op)) {
    const stale = await staleDocs(ws, input.docVersions);
    if (stale.length > 0) {
      throw new NhError(
        'basis-stale',
        `근거 문서가 바뀌어 확정을 멈췄어요: ${stale.join(', ')}. ${ws.config.mode === 'gdocs' ? '바뀐 Google 문서를 다시 읽어 넘기고(nh_source_put)' : '문서를 다시 읽고(nh_scan)'} 다시 검수해 주세요.`,
        { stale },
      );
    }
  }
  const decisions = await readDecisions(ws);
  const folded = foldStatuses(decisions);
  const supersedes = [...new Set(input.targets.map((t) => folded.get(t)?.decisionId).filter((x): x is string => !!x))];
  const decision: Decision = {
    id: nextDecisionId(decisions),
    ts: new Date().toISOString(),
    op: input.op,
    targets: input.targets,
    basis: { docVersions: input.docVersions, policyVersion: POLICY_VERSION },
    approval: input.approval,
  };
  if (input.payload) decision.payload = input.payload;
  if (STATUS_BY_OP[input.op] === 'confirmed') {
    // 확정한 뜻을 남긴다. 나중에 같은 id에 다른 해석이 합쳐지면 색인이 재확인으로 돌린다.
    const store = await loadObservations(ws);
    const byId = new Map(store.observations.map((o) => [o.id, o]));
    const fingerprints: Record<string, string> = {};
    for (const t of input.targets) {
      const o = byId.get(t);
      if (o) fingerprints[t] = semanticFingerprint(o);
    }
    decision.payload = { ...decision.payload, fingerprints };
  }
  if (supersedes.length > 0) decision.supersedes = supersedes;
  DecisionSchema.parse(decision);
  const history = await applyWithHistory(
    ws,
    { title: input.title, nhOp: input.op, paths: [NH_PATHS.decisions] },
    () => appendLine(ws.abs(NH_PATHS.decisions), JSON.stringify(decision)),
  );
  return { decision, history };
}

/**
 * nh_reflect가 문서에 적은 판본 이동을 원장에 남긴다. 호출자가 작품 락과 이력 기록(NH_PATHS.decisions 포함)을 맡는다.
 */
export async function appendReflectDecisionUnlocked(
  ws: Workspace,
  input: { targets: string[]; previousVersions: Record<string, string>; docVersions: Record<string, string>; approval: Approval },
): Promise<Decision> {
  const decisions = await readDecisions(ws);
  const decision: Decision = {
    id: nextDecisionId(decisions),
    ts: new Date().toISOString(),
    op: 'reflect',
    targets: input.targets,
    payload: { previousVersions: input.previousVersions },
    basis: { docVersions: input.docVersions, policyVersion: POLICY_VERSION },
    approval: input.approval,
  };
  DecisionSchema.parse(decision);
  await appendLine(ws.abs(NH_PATHS.decisions), JSON.stringify(decision));
  return decision;
}

/** 결정 1건을 작품 락 안에서 원장에 추가한다(질문 답·작품 기준값 등 다른 레인도 이 함수를 쓴다). */
export async function recordDecision(ws: Workspace, input: RecordDecisionInput): Promise<RecordDecisionResult> {
  return withLock(ws.abs(NH_PATHS.lock), () => appendDecisionLocked(ws, input));
}

export interface ConfirmInput {
  ids: string[];
  op: 'confirm' | 'reject';
  approval: Approval;
  /** 호출자가 미리 본 문서 version. 주면 지금 version과도 같아야 한다. */
  expectedDocVersions?: Record<string, string>;
  note?: string;
}

/**
 * 관찰을 확정하거나 기각한다. 확정은 관찰의 근거 문서 version이 지금 문서와 모두 같아야 한다.
 * 관찰 이후 문서가 바뀌었으면 거부한다("근거 문서가 바뀌어 확정을 멈췄어요").
 */
export async function confirmObservations(ws: Workspace, input: ConfirmInput): Promise<RecordDecisionResult> {
  if (input.ids.length === 0) throw new NhError('no-targets', '확정할 항목이 없어요.');
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const store = await loadObservations(ws);
    const byId = new Map(store.observations.map((o) => [o.id, o]));
    const missing = input.ids.filter((id) => !byId.has(id));
    if (missing.length > 0) throw new NhError('obs-not-found', `찾지 못한 항목이 있어요: ${missing.join(', ')}`);

    const docVersions: Record<string, string> = {};
    const conflicts: string[] = [];
    for (const id of input.ids) {
      for (const loc of observationLocators(byId.get(id)!)) {
        const prev = docVersions[loc.doc];
        if (prev !== undefined && prev !== loc.version) conflicts.push(loc.doc);
        docVersions[loc.doc] = loc.version;
      }
    }
    if (input.op === 'confirm' && conflicts.length > 0) {
      throw new NhError('basis-mixed', `같은 문서의 서로 다른 판본에서 나온 근거가 섞여 있어요: ${[...new Set(conflicts)].join(', ')}. 다시 추출해 주세요.`);
    }
    if (input.expectedDocVersions) {
      for (const [doc, v] of Object.entries(input.expectedDocVersions)) {
        if (docVersions[doc] !== undefined && docVersions[doc] !== v) {
          throw new NhError('basis-stale', `미리 본 내용과 근거 문서 판본이 달라 확정을 멈췄어요: ${doc}. 다시 확인해 주세요.`);
        }
      }
    }
    const verb = input.op === 'confirm' ? '설정 확정' : '설정 기각';
    const labels = input.ids.map((id) => labelOf(byId.get(id)!)).slice(0, 3).join(', ');
    const title = `${verb}: ${labels}${input.ids.length > 3 ? ` 외 ${input.ids.length - 3}건` : ''}`;
    return appendDecisionLocked(ws, {
      op: input.op,
      targets: input.ids,
      docVersions,
      approval: input.approval,
      title,
      ...(input.note ? { payload: { note: input.note } } : {}),
    });
  });
}

/** 작가에게 보여 줄 짧은 이름. */
export function labelOf(o: Observation): string {
  switch (o.axis) {
    case 'entity': return o.name;
    case 'fact': return `${o.subject} ${o.predicate} ${o.value}`;
    case 'relation': return `${o.a}–${o.b} ${o.type}`;
    case 'event': return o.label;
    case 'orderConstraint': return `${o.a} ${o.relation} ${o.b}`;
    case 'knowledge': return `${o.who}: ${o.fact}`;
    case 'promise': return o.label;
    case 'chapterCard': return `${o.chapterNo}화 카드`;
    case 'arc': return o.label;
    case 'premise': return '전제';
    case 'honorific': return `${o.from}→${o.to} '${o.term}'`;
    case 'styleSample': return o.label ?? '문체 본보기';
  }
}
