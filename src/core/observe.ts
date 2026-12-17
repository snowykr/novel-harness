import { NhError } from './errors.js';
import { readJsonOr, withLock, writeJson } from './fsx.js';
import { sha256, stableHash } from './hash.js';
import { makeLocator, verifyQuote } from './locator.js';
import { loadRegistry, readSource, versionOf, type LoadedSource } from './sources.js';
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

/** 뜻에 들지 않는 필드: 식별·상태·추출 기록과 모델이 그때그때 다르게 쓰는 설명(근거 인용은 뜻을 뒷받침할 뿐이다). */
const NON_SEMANTIC_FIELDS = new Set(['id', 'status', 'extractedBy', 'extractedAt', 'evidence', 'note', 'summary', 'confidence', 'tensionReason']);

function isLocator(v: unknown): v is Locator {
  return !!v && typeof v === 'object' && typeof (v as Locator).normSha === 'string' && typeof (v as Locator).doc === 'string' && typeof (v as Locator).charStart === 'number';
}

function semanticPart(v: unknown): unknown {
  // 위치 필드(배운 곳·심은 곳 등)는 문서·화·인용문으로만 본다. 반영으로 글자 위치만 밀린 것은 뜻이 바뀐 게 아니다.
  if (isLocator(v)) return { doc: v.doc, chapter: v.chapter ?? null, quote: v.normSha };
  // 문자열 목록(별칭·참여자 등)은 순서가 뜻이 아니다.
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? v.map((x: string) => k(x)).sort() : v.map(semanticPart);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, semanticPart(x)]));
  return typeof v === 'string' ? v.normalize('NFC').trim() : v;
}

/**
 * 관찰의 뜻 지문. 확정 때 원장에 남기고, 같은 id에 다른 해석(참여자·장소 등)이 합쳐지면
 * 색인이 확정 대신 재확인(recheck)으로 돌린다.
 */
export function semanticFingerprint(o: Observation): string {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(o)) {
    if (NON_SEMANTIC_FIELDS.has(key)) continue;
    out[key] = semanticPart(v);
  }
  return stableHash(out);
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
    throw new NhError('bad-observations', `관찰 저장소(.nh/observations.json)가 손상됐어요: ${parsed.error.issues[0]?.message ?? ''}`);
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
  /** 이름·별칭이 기존 등장 요소와 같아 그쪽에 합쳤을 때 그 기준 이름. 다음부터는 이 이름을 그대로 쓴다. */
  canonicalName?: string;
}

export interface IngestRejected {
  index: number;
  axis?: string;
  reasons: string[];
  /** 인용 대조 실패 상세(문서, 이유, 원문의 가장 가까운 문장). */
  quoteFailures?: { doc: string; quote: string; reason: string; closest?: string; closestParagraph?: number }[];
}

export interface IngestWarning {
  index: number;
  message: string;
}

export interface IngestResult {
  accepted: IngestAccepted[];
  rejected: IngestRejected[];
  /** 받았지만 확인이 필요한 것(예: 별칭이 기존 등장 요소 둘과 겹침). */
  warnings: IngestWarning[];
}

type EntityObs = Extract<Observation, { axis: 'entity' }>;
type EventObs = Extract<Observation, { axis: 'event' }>;

/**
 * 같은 종류의 기존 등장 요소 중 들어온 것과 같은 대상으로 볼 것들.
 * 들어온 이름이 기존 이름·별칭과 같거나, 들어온 별칭이 기존 이름과 같으면 같은 대상이다.
 * 별칭끼리만 같은 것(‘단장’이 두 인물의 별칭)은 직함일 수 있어 같은 대상으로 보지 않는다.
 */
function aliasMatches(store: ObservationStore, incoming: EntityObs): number[] {
  const inName = k(incoming.name);
  const inAliases = new Set(incoming.aliases.map(k).filter(Boolean));
  const out: number[] = [];
  store.observations.forEach((o, idx) => {
    if (o.axis !== 'entity' || o.entityType !== incoming.entityType) return;
    const name = k(o.name);
    if (name === inName || inAliases.has(name) || o.aliases.some((a) => k(a) === inName)) out.push(idx);
  });
  return out;
}

/** 기준 이름은 빼고 순서를 지키며 별칭을 합친다. */
function unionAliases(canonical: string, ...lists: string[][]): string[] {
  const seen = new Set([k(canonical)]);
  const out: string[] = [];
  for (const list of lists) for (const a of list) {
    const key = k(a);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(a.trim());
  }
  return out;
}

function sameEvent(a: EventObs, b: EventObs): boolean {
  return k(a.label) === k(b.label) && (a.chapter === undefined || b.chapter === undefined || a.chapter === b.chapter);
}

/** 사건 id가 이미 다른 사건에 쓰였을 때 에이전트에게 돌려줄 사유. */
export function eventIdClashReason(id: string, existing: Observation): string {
  if (existing.axis !== 'event') {
    return `id ‘${id}’는 이미 다른 관찰(${existing.axis})이 쓰고 있어요. 맡은 구간의 사건 id 접두어(eventIdPrefix)를 붙인 새 id로 다시 내 주세요.`;
  }
  const where = existing.chapter !== undefined ? `, ${existing.chapter}화` : '';
  return `사건 id ‘${id}’는 이미 다른 사건(‘${existing.label}’${where})이 쓰고 있어요. ` +
    `맡은 구간의 사건 id 접두어(eventIdPrefix, 예: c03-${id})를 붙인 새 id로 다시 내고, 이 사건을 가리키는 순서·사실·지식도 같은 새 id로 고쳐 주세요.`;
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

/**
 * 기존 근거에 새 근거를 더한다. 등록된 지금 판본과 다른 판본의 기존 근거(옛 판본 인용)는 버린다.
 * 새 근거는 늘 지금 판본에서 대조된 것이라, 다시 낸 문서의 근거는 새 것으로 바뀌고 다른 문서의 근거는 남는다.
 */
function mergeEvidence(a: Locator[], b: Locator[], registered: ReadonlyMap<string, string>): Locator[] {
  const kept = a.filter((l) => registered.get(l.doc) === l.version);
  const seen = new Set(kept.map(locKey));
  const out = [...kept];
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
  const result: IngestResult = { accepted: [], rejected: [], warnings: [] };
  const reg: SourceRegistry = await loadRegistry(ws);
  const registered = new Map(reg.docs.map((d) => [d.id, versionOf(d)]));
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
    const accept = (p: (typeof prepared)[number], id: string, merged: boolean, extra: Partial<IngestAccepted> = {}) =>
      result.accepted.push({ index: p.index, id, axis: p.obs.axis, merged, ...(p.requestedId ? { requestedId: p.requestedId } : {}), ...extra });
    const insert = (p: (typeof prepared)[number], key: string) => {
      store.observations.push(p.obs);
      const at = store.observations.length - 1;
      if (!byKey.has(key)) byKey.set(key, at);
      byId.set(p.obs.id, at);
      accept(p, p.obs.id, false);
    };
    for (const p of prepared) {
      const key = `${p.obs.axis}|${dedupKey(p.obs)}`;
      if (p.obs.axis === 'event' && p.requestedId) {
        // id를 붙인 사건은 id가 정체다. 같은 id면 같은 사건(라벨·화가 같을 때만), 다른 id면 라벨이 같아도 다른 사건.
        // 라벨로 합쳐 버리면 같은 묶음의 순서·사실이 가리키는 id가 사라진다.
        const at = byId.get(p.requestedId);
        if (at === undefined) {
          insert(p, key);
          continue;
        }
        const existing = store.observations[at]!;
        if (existing.axis !== 'event' || !sameEvent(existing, p.obs)) {
          result.rejected.push({ index: p.index, axis: p.obs.axis, reasons: [eventIdClashReason(p.requestedId, existing)] });
          continue;
        }
        store.observations[at] = { ...p.obs, id: existing.id, evidence: mergeEvidence(existing.evidence, p.obs.evidence, registered) } as Observation;
        accept(p, existing.id, true);
        continue;
      }
      const existingIdx = byKey.get(key);
      if (existingIdx !== undefined) {
        const existing = store.observations[existingIdx]!;
        const merged = { ...p.obs, id: existing.id, evidence: mergeEvidence(existing.evidence, p.obs.evidence, registered) } as Observation;
        if (merged.axis === 'entity' && existing.axis === 'entity') {
          merged.name = existing.name;
          merged.aliases = unionAliases(existing.name, existing.aliases, merged.aliases);
        }
        if (merged.axis === 'honorific' && existing.axis === 'honorific' && p.obs.axis === 'honorific') {
          // 설정의 허용 호칭과 원고 사용처가 한 관찰로 합쳐질 때 ‘언제부터’는 가장 이른 화를 남긴다(나중 화가 허용 범위를 줄이지 않게).
          const since = [existing.since, p.obs.since].filter((x) => x !== undefined).sort((a, b) => a.chapter - b.chapter)[0];
          if (since) merged.since = since;
          else delete merged.since;
        }
        store.observations[existingIdx] = merged;
        accept(p, existing.id, true);
        continue;
      }
      if (p.obs.axis === 'entity') {
        // 별칭 정리: ‘세아’가 기존 ‘이세아’(별칭 세아)와 같으면 그쪽에 합친다. 둘 이상과 겹치면 짐작하지 않고 따로 받아 알린다.
        const matches = aliasMatches(store, p.obs);
        if (matches.length === 1) {
          const at = matches[0]!;
          const existing = store.observations[at] as EntityObs;
          const attributes = existing.attributes || p.obs.attributes ? { ...p.obs.attributes, ...existing.attributes } : undefined;
          const summary = existing.summary ?? p.obs.summary;
          store.observations[at] = {
            ...existing,
            aliases: unionAliases(existing.name, existing.aliases, [p.obs.name], p.obs.aliases),
            evidence: mergeEvidence(existing.evidence, p.obs.evidence, registered),
            ...(summary !== undefined ? { summary } : {}),
            ...(attributes ? { attributes } : {}),
          };
          accept(p, existing.id, true, { canonicalName: existing.name });
          continue;
        }
        if (matches.length > 1) {
          const names = matches.map((i) => `‘${(store.observations[i] as EntityObs).name}’`).join(', ');
          result.warnings.push({
            index: p.index,
            message: `‘${p.obs.name}’의 이름·별칭이 기존 ${names}과 모두 겹쳐요. 어느 쪽인지 정하지 않고 따로 받았어요. 같은 대상이면 기준 이름(nh_roster)으로 다시 내 주세요.`,
          });
        }
      }
      if (byId.has(p.obs.id)) {
        result.rejected.push({ index: p.index, axis: p.obs.axis, reasons: [`id ‘${p.obs.id}’는 이미 다른 관찰이 쓰고 있어요. id를 빼거나 다른 id로 다시 내 주세요.`] });
        continue;
      }
      insert(p, key);
    }
    store.updatedAt = new Date().toISOString();
    await writeJson(ws.abs(NH_PATHS.observations), store);
  });
  result.rejected.sort((a, b) => a.index - b.index);
  return result;
}

export interface RosterEntry {
  name: string;
  entityType: EntityObs['entityType'];
  aliases: string[];
}

/** 기준 이름 목록(nh_roster): 저장된 등장 요소 전부(상태 무관), 종류·이름 순. */
export async function loadRoster(ws: Workspace, entityType?: EntityObs['entityType']): Promise<RosterEntry[]> {
  const store = await loadObservations(ws);
  const order = Object.keys(ENTITY_PREFIX);
  return store.observations
    .filter((o): o is EntityObs => o.axis === 'entity' && (!entityType || o.entityType === entityType))
    .map((o) => ({ name: o.name, entityType: o.entityType, aliases: [...o.aliases] }))
    .sort((a, b) => order.indexOf(a.entityType) - order.indexOf(b.entityType) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
