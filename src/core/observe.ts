import { NhError } from './errors.js';
import { readJsonOr, withLock, writeJson } from './fsx.js';
import { sha256 } from './hash.js';
import { makeLocator, verifyQuote } from './locator.js';
import { loadRegistry, readSource, type LoadedSource } from './sources.js';
import {
  ObservationInputSchema,
  ObservationSchema,
  ObservationStoreSchema,
  type EvidenceInput,
  type Locator,
  type Observation,
  type ObservationInput,
  type ObservationStore,
  type SourceRegistry,
} from './types.js';
import { NH_PATHS, type Workspace } from './workspace.js';

const ENTITY_PREFIX = { character: 'CHAR', faction: 'FAC', place: 'LOC', rule: 'RULE', item: 'ITEM', term: 'TERM' } as const;
const AXIS_PREFIX = {
  fact: 'FACT', relation: 'REL', event: 'EVT', orderConstraint: 'ORD', knowledge: 'KNW', promise: 'PRM',
  chapterCard: 'CARD', arc: 'ARC', premise: 'PREM', honorific: 'HON', styleSample: 'STY',
} as const;

function k(s: string): string {
  return s.normalize('NFC').trim().toLowerCase();
}

/** 축별 중복 판정 키. 같은 축·같은 키면 하나로 합친다. */
export function dedupKey(o: ObservationInput | Observation): string {
  switch (o.axis) {
    case 'entity': return `${o.entityType}|${k(o.name)}`;
    case 'fact': return `${k(o.subject)}|${k(o.predicate)}|${k(o.value)}|${o.kind}`;
    case 'relation': {
      const pair = o.directed ? [k(o.a), k(o.b)] : [k(o.a), k(o.b)].sort();
      return `${pair.join('|')}|${k(o.type)}`;
    }
    case 'event': return k(o.label);
    case 'orderConstraint': return `${o.a}|${o.b}|${o.relation}`;
    case 'knowledge': return `${k(o.who)}|${k(o.fact)}`;
    case 'promise': return k(o.label);
    case 'chapterCard': return `${o.chapterNo}|${o.source ?? 'plan'}`;
    case 'arc': return k(o.label);
    case 'premise': return 'premise';
    case 'honorific': return `${k(o.from)}|${k(o.to)}|${k(o.term)}`;
    case 'styleSample': {
      const ev = o.evidence[0] as { quote: string };
      return sha256(ev.quote.normalize('NFC').trim());
    }
  }
}

export function generateId(o: ObservationInput | Observation): string {
  const prefix = o.axis === 'entity' ? ENTITY_PREFIX[o.entityType] : AXIS_PREFIX[o.axis];
  return `${prefix}-${sha256(`${o.axis}\u0000${dedupKey(o)}`).slice(0, 8)}`;
}

export async function loadObservations(ws: Workspace): Promise<ObservationStore> {
  const raw = await readJsonOr<unknown>(ws.abs(NH_PATHS.observations), null);
  if (raw === null) return { version: 1, updatedAt: new Date(0).toISOString(), observations: [] };
  const parsed = ObservationStoreSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NhError('bad-observations', `관찰 저장소(.nh/index/observations.json)가 손상됐어요: ${parsed.error.issues[0]?.message ?? ''}`);
  }
  return parsed.data;
}

export interface IngestAccepted {
  index: number;
  id: string;
  axis: string;
  /** 같은 축·키의 기존 관찰에 합쳤으면 true. */
  merged: boolean;
  requestedId?: string;
}

export interface IngestRejected {
  index: number;
  axis?: string;
  reasons: string[];
  /** 인용 대조 실패 상세(문서, 이유, 원문의 가장 가까운 문장). */
  quoteFailures?: { doc: string; quote: string; reason: string; closest?: string; closestParagraph?: number }[];
}

export interface IngestResult {
  accepted: IngestAccepted[];
  rejected: IngestRejected[];
}

type Resolver = (ev: EvidenceInput) => Promise<Locator>;

class QuoteFailure extends Error {
  constructor(readonly detail: NonNullable<IngestRejected['quoteFailures']>[number]) {
    super(detail.reason);
  }
}

/** 입력 관찰의 모든 위치 필드를 대조된 Locator로 바꾼다. 하나라도 실패하면 모아서 던진다. */
async function resolveLocators(input: ObservationInput, resolve: Resolver): Promise<Observation | { failures: QuoteFailure[] }> {
  const failures: QuoteFailure[] = [];
  const one = async (ev: EvidenceInput): Promise<Locator | null> => {
    try {
      return await resolve(ev);
    } catch (err) {
      if (err instanceof QuoteFailure) failures.push(err);
      else failures.push(new QuoteFailure({ doc: ev.doc, quote: ev.quote, reason: (err as Error).message }));
      return null;
    }
  };
  const many = async (evs: EvidenceInput[]): Promise<Locator[]> => {
    const out: Locator[] = [];
    for (const e of evs) {
      const l = await one(e);
      if (l) out.push(l);
    }
    return out;
  };
  const evidence = await many(input.evidence);
  // 축별 추가 위치 필드
  const extra: Record<string, unknown> = {};
  switch (input.axis) {
    case 'orderConstraint':
      extra.source = await one(input.source);
      break;
    case 'knowledge':
      extra.learnedIn = await one(input.learnedIn);
      break;
    case 'promise':
      extra.plantedIn = await one(input.plantedIn);
      extra.progress = await many(input.progress);
      if (input.paidIn) extra.paidIn = await one(input.paidIn);
      break;
    default:
      break;
  }
  if (failures.length > 0) return { failures };
  return { ...input, ...extra, evidence } as unknown as Observation;
}

function locKey(l: Locator): string {
  return `${l.doc}|${l.version}|${l.charStart}|${l.charEnd}`;
}

function mergeEvidence(a: Locator[], b: Locator[]): Locator[] {
  const seen = new Set(a.map(locKey));
  const out = [...a];
  for (const l of b) if (!seen.has(locKey(l))) {
    seen.add(locKey(l));
    out.push(l);
  }
  return out;
}

/**
 * 관찰 묶음을 받아 검증하고 인용을 원문과 대조한 뒤 미확정 관찰로 저장한다.
 * 대조하지 못한 인용이 하나라도 있으면 그 관찰은 통째로 거부한다(source.quote-verify).
 */
export async function ingestObservations(ws: Workspace, inputs: unknown[], extractedBy: string): Promise<IngestResult> {
  const result: IngestResult = { accepted: [], rejected: [] };
  const reg: SourceRegistry = await loadRegistry(ws);
  const sourceCache = new Map<string, LoadedSource | Error>();
  const resolve: Resolver = async (ev) => {
    const id = ev.doc.normalize('NFC');
    let src = sourceCache.get(id);
    if (!src) {
      try {
        src = await readSource(ws, id, reg);
      } catch (err) {
        src = err as Error;
      }
      sourceCache.set(id, src);
    }
    if (src instanceof Error) throw new QuoteFailure({ doc: ev.doc, quote: ev.quote, reason: src.message });
    if (src.version !== (src.meta.gdocs ? src.meta.gdocs.revisionId : src.meta.normSha)) {
      throw new QuoteFailure({ doc: ev.doc, quote: ev.quote, reason: '문서가 등록 뒤 바뀌었어요. 문서를 다시 읽은(nh_scan) 뒤 추출해 주세요.' });
    }
    const v = verifyQuote(src.text, ev.quote, ev.paragraph !== undefined ? { paragraph: ev.paragraph } : undefined);
    if (!v.ok) {
      throw new QuoteFailure({
        doc: ev.doc,
        quote: ev.quote,
        reason: v.message,
        ...(v.closest !== undefined ? { closest: v.closest } : {}),
        ...(v.closestParagraph !== undefined ? { closestParagraph: v.closestParagraph } : {}),
      });
    }
    return makeLocator({ doc: src.meta.id, version: src.version, ...(src.meta.chapterNo ? { chapter: src.meta.chapterNo } : {}), verification: v });
  };

  const prepared: { index: number; obs: Observation; requestedId?: string }[] = [];
  const now = new Date().toISOString();
  for (let i = 0; i < inputs.length; i++) {
    const parsed = ObservationInputSchema.safeParse(inputs[i]);
    if (!parsed.success) {
      const axis = typeof inputs[i] === 'object' && inputs[i] !== null ? (inputs[i] as { axis?: unknown }).axis : undefined;
      result.rejected.push({
        index: i,
        ...(typeof axis === 'string' ? { axis } : {}),
        reasons: parsed.error.issues.map((iss) => `${iss.path.join('.') || '(전체)'}: ${iss.message}`),
      });
      continue;
    }
    const input = parsed.data;
    const resolved = await resolveLocators(input, resolve);
    if ('failures' in resolved) {
      result.rejected.push({
        index: i,
        axis: input.axis,
        reasons: resolved.failures.map((f) => `인용 대조 실패(${f.detail.doc}): ${f.detail.reason}`),
        quoteFailures: resolved.failures.map((f) => f.detail),
      });
      continue;
    }
    if (input.axis === 'honorific') {
      // 호칭 사용 위치는 근거 문장으로 잡는다. 호칭 말이 없는 문장이면 엉뚱한 화·문단에 호칭이 붙는다.
      const term = k(input.term);
      if (term && !input.evidence.some((ev) => k(ev.quote).includes(term))) {
        result.rejected.push({ index: i, axis: input.axis, reasons: [`호칭 ‘${input.term}’이 들어 있는 문장을 근거로 골라 주세요.`] });
        continue;
      }
    }
    const obs = { ...resolved, id: input.id ?? generateId(input), status: 'candidate', extractedBy, extractedAt: now } as Observation;
    const check = ObservationSchema.safeParse(obs);
    if (!check.success) {
      result.rejected.push({ index: i, axis: input.axis, reasons: check.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`) });
      continue;
    }
    prepared.push({ index: i, obs: check.data, ...(input.id ? { requestedId: input.id } : {}) });
  }

  if (prepared.length === 0) return result;

  await withLock(ws.abs(NH_PATHS.lock), async () => {
    const store = await loadObservations(ws);
    const byKey = new Map<string, number>();
    const byId = new Map<string, number>();
    store.observations.forEach((o, idx) => {
      byKey.set(`${o.axis}|${dedupKey(o)}`, idx);
      byId.set(o.id, idx);
    });
    for (const p of prepared) {
      const key = `${p.obs.axis}|${dedupKey(p.obs)}`;
      const existingIdx = byKey.get(key);
      if (existingIdx !== undefined) {
        const existing = store.observations[existingIdx]!;
        const merged = { ...p.obs, id: existing.id, evidence: mergeEvidence(existing.evidence, p.obs.evidence) } as Observation;
        if (merged.axis === 'honorific' && existing.axis === 'honorific' && p.obs.axis === 'honorific') {
          // 설정의 허용 호칭과 원고 사용처가 한 관찰로 합쳐질 때 ‘언제부터’는 가장 이른 화를 남긴다(나중 화가 허용 범위를 줄이지 않게).
          const since = [existing.since, p.obs.since].filter((x) => x !== undefined).sort((a, b) => a.chapter - b.chapter)[0];
          if (since) merged.since = since;
          else delete merged.since;
        }
        store.observations[existingIdx] = merged;
        result.accepted.push({ index: p.index, id: existing.id, axis: p.obs.axis, merged: true, ...(p.requestedId ? { requestedId: p.requestedId } : {}) });
        continue;
      }
      const clash = byId.get(p.obs.id);
      if (clash !== undefined) {
        result.rejected.push({ index: p.index, axis: p.obs.axis, reasons: [`id가 다른 관찰과 겹쳐요: ${p.obs.id}`] });
        continue;
      }
      store.observations.push(p.obs);
      byKey.set(key, store.observations.length - 1);
      byId.set(p.obs.id, store.observations.length - 1);
      result.accepted.push({ index: p.index, id: p.obs.id, axis: p.obs.axis, merged: false, ...(p.requestedId ? { requestedId: p.requestedId } : {}) });
    }
    store.updatedAt = new Date().toISOString();
    await writeJson(ws.abs(NH_PATHS.observations), store);
  });
  result.rejected.sort((a, b) => a.index - b.index);
  return result;
}
