/**
 * 뷰 모델 생성기: 현재 색인 + 검수 결과(.nh/index/findings.json·coverage.json) + 질문함 → ViewModel.
 * 검수 결과가 없으면 빈 목록과 review 없음('검수 전')으로 만든다. 독자용은 cutToReveal로 직렬화 전에 자른다.
 */
import { readJsonOr } from '../core/fsx.js';
import { foldSettings, observationLocators, readDecisions } from '../core/ledger.js';
import { computeIndex } from '../core/index-build.js';
import { loadQuestions } from '../core/questions-file.js';
import { loadRegistry, readSource } from '../core/sources.js';
import { settingCounts } from '../core/status.js';
import { planFlashbacks } from '../order/flashback.js';
import { questionDedupKey } from '../questions/raise.js';
import {
  BundleSchema,
  CoverageCellSchema,
  FindingSchema,
  QuestionSchema,
  ViewModelSchema,
  type Bundle,
  type CoverageCell,
  type CurrentIndex,
  type EntityType,
  type Finding,
  type KnowledgeObs,
  type Locator,
  type Observation,
  type Question,
  type SourceRegistry,
  type TextOrNone,
  type ViewModel,
  type WorkSettingKey,
  type WorkSettings,
  WORK_SETTING_UNITS,
} from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import { AXIS_LABEL } from './util.js';
import { z } from 'zod';

/** checks 레인이 쓰는 검수 결과 파일(작품 폴더 기준 '/' 상대경로). */
export const REVIEW_RESULT_PATHS = {
  findings: '.nh/index/findings.json',
  coverage: '.nh/index/coverage.json',
} as const;

type VM = ViewModel;
type VMEntity = VM['entities'][number];
type VMRelation = VM['relations'][number];
type Review = NonNullable<VM['project']['review']>;

export interface ViewModelInputs {
  title: string;
  mode?: VM['project']['mode'];
  updatedAt?: string;
  index: CurrentIndex;
  registry?: SourceRegistry;
  findings?: Finding[];
  coverage?: CoverageCell[];
  review?: Review;
  questions?: Question[];
  bundles?: Bundle[];
  settings?: WorkSettings;
}

export const SETTING_NAME: Record<WorkSettingKey, string> = {
  staleGap: '복선 방치 알림 간격',
  resurfaceGap: '미룬 질문 다시 묻는 간격',
  deferCap: '질문 미루기 한도',
  softTargetMargin: '회수 목표 여유',
  tensionWindow: '긴장 정체 판단 구간',
  lengthBand: '분량 편차 허용 폭',
  expositionChars: '설명 단락 길이 기준',
  unregisteredMentions: '미등록 이름 언급 횟수',
  approxWidening: '근사 표현 확장 폭',
};

const norm = (s: string) => s.normalize('NFC').trim();

function textOf(v: TextOrNone | undefined): string | undefined {
  if (v === undefined) return undefined;
  return typeof v === 'string' ? v : '없음(의도)';
}

/** 관계 이름과 양 끝 종류로 설정 연결 간선 종류를 고른다. */
export function edgeKind(label: string, fromType?: EntityType, toType?: EntityType): string {
  if (/소속|단원|구성원|일원|멤버|member/i.test(label)) return 'membership';
  if (/위치|거주|머무|본거지|있는 곳|located/i.test(label)) return 'location';
  if (/소유|지닌|보유|주인|가지고|owner/i.test(label)) return 'ownership';
  if (/적용|대상|applies/i.test(label)) return 'rule-applies-to';
  const types = [fromType, toType];
  if (types.includes('rule')) return 'rule-applies-to';
  if (types.includes('faction') && types.includes('character')) return 'membership';
  if (types.includes('place')) return 'location';
  if (types.includes('item')) return 'ownership';
  return 'relation';
}

/** 이름·별칭·id로 엔티티를 찾는 해석기. 두 엔티티가 공유하는 별칭은 해석하지 않는다. */
export function makeEntityResolver(entities: { id: string; name: string; aliases: string[] }[]): (ref: string) => string | undefined {
  const byKey = new Map<string, string | null>();
  const put = (k: string, id: string) => {
    const key = norm(k);
    if (!key) return;
    const prev = byKey.get(key);
    if (prev === undefined) byKey.set(key, id);
    else if (prev !== id) byKey.set(key, null);
  };
  for (const e of entities) put(e.id, e.id);
  for (const e of entities) put(e.name, e.id);
  for (const e of entities) for (const a of e.aliases) put(a, e.id);
  // id·이름은 별칭보다 우선한다.
  for (const e of entities) {
    byKey.set(norm(e.id), e.id);
  }
  return (ref: string) => byKey.get(norm(ref)) ?? undefined;
}

function manuscriptChapter(loc: Locator, manuscript: Set<string>): number | undefined {
  return manuscript.has(loc.doc) ? loc.chapter : undefined;
}

function minDefined(nums: (number | undefined)[]): number | undefined {
  const xs = nums.filter((n): n is number => typeof n === 'number');
  return xs.length ? Math.min(...xs) : undefined;
}

export function manuscriptDocsOf(registry: SourceRegistry | undefined): Set<string> {
  return new Set((registry?.docs ?? []).filter((d) => d.kind === '원고').map((d) => d.id));
}

/** 순수 함수: 입력 묶음 → 검증된 ViewModel. */
export function viewModelFromInputs(input: ViewModelInputs): ViewModel {
  const obs = input.index.observations.filter((o) => o.status !== 'rejected');
  const manuscript = manuscriptDocsOf(input.registry);
  const of = <A extends Observation['axis']>(axis: A) => obs.filter((o): o is Extract<Observation, { axis: A }> => o.axis === axis);

  // 엔티티
  const entityObs = of('entity');
  const resolve = makeEntityResolver(entityObs.map((e) => ({ id: e.id, name: e.name, aliases: e.aliases })));
  const typeOf = new Map(entityObs.map((e) => [e.id, e.entityType] as const));
  const entities: VMEntity[] = entityObs.map((e) => {
    const firstChapter = minDefined(e.evidence.map((l) => manuscriptChapter(l, manuscript)));
    return {
      id: e.id,
      type: e.entityType,
      name: e.name,
      aliases: e.aliases,
      ...(e.summary ? { summary: e.summary } : {}),
      status: e.status,
      ...(firstChapter ? { firstChapter } : {}),
      evidence: e.evidence,
    };
  });

  // 사건
  const eventObs = of('event');
  const eventByKey = new Map<string, string>();
  for (const ev of eventObs) {
    eventByKey.set(norm(ev.label), ev.id);
    if (ev.storyLabel) eventByKey.set(norm(ev.storyLabel), ev.id);
  }
  for (const ev of eventObs) eventByKey.set(norm(ev.id), ev.id);
  const resolveEvent = (ref: string) => eventByKey.get(norm(ref));
  const eventChapter = new Map<string, number>();
  // 작가가 회상으로 정한 장면: 서술 흐름으로 잇는 제약을 빼고 작중 순서(등장인물 사망 앞)로 놓는다(검사 게이트와 같은 계획).
  const questionList = input.questions ?? [];
  const flash = planFlashbacks({
    events: eventObs,
    constraints: of('orderConstraint'),
    facts: of('fact'),
    resolve,
    answer: (loc) => {
      const key = questionDedupKey({ kind: 'flashback', target: { locator: loc } });
      const q = [...questionList].reverse().find((x) => (x.dedupKey ?? questionDedupKey(x)) === key);
      return q ? { status: q.status, ...(q.answer?.choice !== undefined ? { choice: q.answer.choice } : {}) } : undefined;
    },
  });
  const events: VM['events'] = eventObs.map((ev) => {
    const chapter = ev.chapter ?? minDefined(ev.evidence.map((l) => manuscriptChapter(l, manuscript)));
    if (chapter) eventChapter.set(ev.id, chapter);
    const location = ev.place ? resolve(ev.place) ?? ev.place : undefined;
    return {
      id: ev.id,
      title: ev.label,
      ...(ev.storyLabel ? { storyLabel: ev.storyLabel } : {}),
      ...(chapter ? { chapter } : {}),
      participants: ev.participants.map((p) => resolve(p) ?? p),
      ...(location ? { location } : {}),
      ...(ev.note ? { summary: ev.note } : {}),
      causes: [],
      status: ev.status,
      ...(flash.events.has(ev.id) ? { flashback: true } : {}),
      evidence: ev.evidence,
    };
  });
  const refChapter = (ref: string | undefined): number | null | undefined => {
    if (!ref) return undefined;
    const id = resolveEvent(ref);
    return id ? eventChapter.get(id) ?? null : null;
  };

  // 설정 연결 간선: 관계 + 사실(주어·값이 둘 다 엔티티) + 엔티티 속성
  const relations: VMRelation[] = [];
  const edgeKeys = new Set<string>();
  const pushEdge = (r: VMRelation) => {
    const key = `${r.from}|${r.to}|${r.kind}|${r.label}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    relations.push(r);
  };
  for (const r of of('relation')) {
    const from = resolve(r.a) ?? r.a;
    const to = resolve(r.b) ?? r.b;
    const vf = refChapter(r.validFrom);
    const vt = refChapter(r.validTo);
    pushEdge({
      id: r.id,
      from,
      to,
      label: r.type,
      kind: edgeKind(r.type, typeOf.get(from), typeOf.get(to)),
      ...(vf !== undefined ? { validFrom: vf } : {}),
      ...(vt !== undefined ? { validTo: vt } : {}),
      directed: r.directed,
      status: r.status,
      evidence: r.evidence,
    });
  }
  for (const f of of('fact')) {
    const from = resolve(f.subject);
    const to = resolve(f.value);
    if (!from || !to || from === to) continue;
    const vf = refChapter(f.validFrom);
    const vt = refChapter(f.validTo);
    pushEdge({
      id: f.id,
      from,
      to,
      label: f.predicate,
      kind: edgeKind(f.predicate, typeOf.get(from), typeOf.get(to)),
      ...(vf !== undefined ? { validFrom: vf } : {}),
      ...(vt !== undefined ? { validTo: vt } : {}),
      directed: true,
      status: f.status,
      evidence: f.evidence,
    });
  }
  for (const e of entityObs) {
    for (const [k, v] of Object.entries(e.attributes ?? {})) {
      const to = resolve(v);
      if (!to || to === e.id) continue;
      const kind = edgeKind(k, e.entityType, typeOf.get(to));
      if (kind === 'relation' && !/세력|소속/.test(k)) continue;
      pushEdge({ id: `${e.id}~${k}`, from: e.id, to, label: k, kind, directed: true, status: e.status, evidence: e.evidence });
    }
  }
  // 소속 세력
  for (const ent of entities) {
    if (ent.type !== 'character') continue;
    const m = relations.find((r) => r.kind === 'membership' && ((r.from === ent.id && typeOf.get(r.to) === 'faction') || (r.to === ent.id && typeOf.get(r.from) === 'faction')));
    if (m) ent.faction = m.from === ent.id ? m.to : m.from;
  }

  // 순서 제약
  const order: VM['order'] = [];
  for (const c of of('orderConstraint')) {
    if (flash.dropped.has(c.id)) continue;
    const a = resolveEvent(c.a);
    const b = resolveEvent(c.b);
    if (!a || !b) continue;
    order.push({
      id: c.id,
      a,
      b,
      relation: c.relation,
      ...(c.gap ? { gap: c.gap } : {}),
      ...(c.expression ? { label: c.expression } : {}),
      source: c.source,
      status: c.status,
    });
  }
  for (const an of flash.anchors) order.push({ id: an.key, a: an.a, b: an.b, relation: 'before', label: an.label, source: an.source, status: an.status });

  // 아크
  const arcObs = of('arc');
  const arcs: VM['arcs'] = arcObs.map((a) => {
    const chapters: number[] = [];
    if (a.chapters) for (let n = a.chapters.from; n <= a.chapters.to; n++) chapters.push(n);
    return { id: a.id, title: a.label, chapters, ...(a.goal ? { goal: a.goal } : {}) };
  });
  const arcOfChapter = (no: number) => arcs.find((a) => a.chapters.includes(no))?.id;

  // 화
  // 원고 화: 등록돼 있고 지금 읽히는(삭제되지 않은) 원고 문서만.
  const lengthByChapter = new Map<number, number>();
  const docsByChapter = new Map<number, string[]>();
  for (const d of input.registry?.docs ?? []) {
    if (d.kind !== '원고' || !d.chapterNo || d.readError || input.index.docVersions[d.id] === undefined) continue;
    lengthByChapter.set(d.chapterNo, (lengthByChapter.get(d.chapterNo) ?? 0) + d.length);
    docsByChapter.set(d.chapterNo, [...(docsByChapter.get(d.chapterNo) ?? []), d.id]);
  }
  const cards = of('chapterCard');
  const chapterNos = new Set<number>([...lengthByChapter.keys(), ...cards.map((c) => c.chapterNo)]);
  const chapters: VM['chapters'] = [...chapterNos].sort((x, y) => x - y).map((no) => {
    const plan = cards.find((c) => c.chapterNo === no && c.source === 'plan');
    const seen = cards.find((c) => c.chapterNo === no && c.source === 'observed');
    const pick = <K extends 'title' | 'tension'>(k: K) => seen?.[k] ?? plan?.[k];
    const pickT = (k: 'pov' | 'goal' | 'conflict' | 'turn' | 'result' | 'hook') => textOf(plan?.[k] ?? seen?.[k]);
    const arcRef = textOf(plan?.arc ?? seen?.arc);
    const arc = (arcRef && arcs.find((a) => norm(a.title) === norm(arcRef) || a.id === arcRef)?.id) ?? arcOfChapter(no);
    const chars = new Set<string>();
    for (const c of [plan, seen]) for (const s of c?.scenes ?? []) for (const p of s.characters) chars.add(resolve(p) ?? p);
    const reveals = [...new Set([plan, seen].flatMap((c) => (c?.scenes ?? []).flatMap((s) => s.reveals)))];
    const title = pick('title');
    const tension = pick('tension');
    const wordCount = lengthByChapter.get(no) ?? seen?.length ?? plan?.length;
    const out: VM['chapters'][number] = { no, characters: [...chars], reveals };
    if (title) out.title = title;
    if (arc) out.arc = arc;
    for (const k of ['pov', 'goal', 'conflict', 'turn', 'result', 'hook'] as const) {
      const v = pickT(k);
      if (v) out[k] = v;
    }
    if (tension) out.tension = tension;
    if (wordCount !== undefined) out.wordCount = wordCount;
    const docs = docsByChapter.get(no);
    if (docs) out.docs = docs;
    return out;
  });

  // 복선
  const promises: VM['promises'] = of('promise').map((p) => {
    const planted = manuscriptChapter(p.plantedIn, manuscript) ?? minDefined(p.evidence.map((l) => manuscriptChapter(l, manuscript)));
    const payoff = p.paidIn ? manuscriptChapter(p.paidIn, manuscript) ?? null : null;
    return {
      id: p.id,
      title: p.label,
      ...(planted ? { planted } : {}),
      payoff,
      state: p.state,
      ...(p.plan ? { plan: p.plan } : {}),
      ...(p.softTarget ? { softTarget: p.softTarget } : {}),
      status: p.status,
    };
  });

  const baselines: VM['baselines'] = Object.entries(input.settings ?? {}).flatMap(([k, v]) => {
    if (!v) return [];
    const key = k as WorkSettingKey;
    return [{
      key,
      name: SETTING_NAME[key],
      ...(v.value !== undefined ? { value: v.value } : {}),
      unit: WORK_SETTING_UNITS[key],
      status: v.status,
      ...(v.recommendation?.reason ? { rationale: v.recommendation.reason } : {}),
    }];
  });

  const vm = {
    project: {
      title: input.title,
      updatedAt: input.updatedAt ?? new Date().toISOString(),
      ...(input.mode ? { mode: input.mode } : {}),
      indexHash: input.index.indexHash,
      counts: settingCounts(input.index),
      ...(input.review ? { review: input.review } : {}),
    },
    entities,
    relations,
    events,
    order,
    arcs,
    chapters,
    promises,
    questions: input.questions ?? [],
    bundles: input.bundles ?? [],
    issues: input.findings ?? [],
    coverage: input.coverage ?? [],
    baselines,
  };
  return ViewModelSchema.parse(vm);
}

const ReviewFileMetaSchema = z.object({
  runId: z.string().min(1),
  ts: z.string().optional(),
  indexHash: z.string().min(1),
  scope: z.object({ mode: z.string().min(1), target: z.string().optional() }),
  state: z.string().min(1),
});
const FindingsFileSchema = ReviewFileMetaSchema.extend({ findings: z.array(FindingSchema) });
const CoverageFileSchema = ReviewFileMetaSchema.extend({ cells: z.array(CoverageCellSchema) });
const RunScopeOnlySchema = z.object({ scope: ReviewFileMetaSchema.shape.scope });
const KNOWN_REVIEW_STATES = ['완전', '완료(누락 있음)', '미완'] as const;

/** 검수 범위를 작가가 읽는 말로(영문 축 이름·id 없이). */
export function reviewScopeLabel(scope: { mode: string; target?: string | undefined }): string {
  const t = scope.target?.normalize('NFC').trim();
  switch (scope.mode) {
    case 'whole': return '작품 전체';
    case 'chapter': return t ? `${t.replace(/\s*화$/, '')}화` : '일부 화';
    case 'axis': return t ? `${(AXIS_LABEL[t] ?? t).replace(/\s*축$/, '')} 축` : '일부 축';
    case 'entity': return t ? `‘${t}’` : '일부 대상';
    default: return '알 수 없는 범위';
  }
}

export interface ReviewInputs {
  review?: Review;
  findings: Finding[];
  coverage: CoverageCell[];
}

/**
 * 검수 결과 두 파일(findings.json·coverage.json)을 짝지어 읽는다.
 * 둘 다 없으면 '검수 전'. 하나라도 깨졌거나 없거나, 두 파일의 runId·indexHash·state가 다르거나,
 * indexHash가 지금 색인과 다르면 결과를 보여 주지 않고 '오래됨'으로 둔다(중단·옛 실행을 지금 결과처럼 보이지 않게).
 */
export function pairReviewFiles(rawFindings: unknown, rawCoverage: unknown, indexHash: string): ReviewInputs {
  if (rawFindings === null && rawCoverage === null) return { findings: [], coverage: [] };
  const f = FindingsFileSchema.safeParse(rawFindings);
  const c = CoverageFileSchema.safeParse(rawCoverage);
  const scopeOf = (raw: unknown) => {
    const p = RunScopeOnlySchema.safeParse(raw);
    return p.success ? p.data.scope : undefined;
  };
  const raw = scopeOf(rawCoverage) ?? scopeOf(rawFindings) ?? { mode: 'unknown' };
  const scope: Review['scope'] = { mode: raw.mode, ...(raw.target !== undefined ? { target: raw.target } : {}), label: reviewScopeLabel(raw) };
  if (!f.success || !c.success) return { review: { state: '오래됨', scope }, findings: [], coverage: [] };
  const paired = f.data.runId === c.data.runId && f.data.indexHash === c.data.indexHash && f.data.state === c.data.state;
  if (!paired || c.data.indexHash !== indexHash) return { review: { state: '오래됨', scope }, findings: [], coverage: [] };
  const state = (KNOWN_REVIEW_STATES as readonly string[]).includes(c.data.state) ? (c.data.state as Review['state']) : '미완';
  return {
    review: { state, scope, runId: c.data.runId, indexHash: c.data.indexHash, ...(c.data.ts ? { ts: c.data.ts } : {}) },
    findings: f.data.findings,
    coverage: c.data.cells,
  };
}

/** 작품 폴더에서 모든 입력을 모아 ViewModel을 만든다. 검수 결과가 깨졌거나 지금 색인과 맞지 않으면 '오래됨'. */
export async function buildViewModel(ws: Workspace): Promise<{ vm: ViewModel; index: CurrentIndex; registry: SourceRegistry }> {
  const [index, registry, qfile, decisions, rawFindings, rawCoverage] = await Promise.all([
    computeIndex(ws),
    loadRegistry(ws),
    loadQuestions(ws),
    readDecisions(ws),
    readJsonOr<unknown>(ws.abs(REVIEW_RESULT_PATHS.findings), null),
    readJsonOr<unknown>(ws.abs(REVIEW_RESULT_PATHS.coverage), null),
  ]);
  const { review, findings, coverage } = pairReviewFiles(rawFindings, rawCoverage, index.indexHash);
  const vm = viewModelFromInputs({
    title: ws.config.title,
    mode: ws.config.mode,
    index,
    registry,
    findings,
    coverage,
    ...(review ? { review } : {}),
    questions: qfile.questions.flatMap((q) => {
      const p = QuestionSchema.safeParse(q);
      return p.success ? [p.data] : [];
    }),
    bundles: qfile.bundles.flatMap((b) => {
      const p = BundleSchema.safeParse(b);
      return p.success ? [p.data] : [];
    }),
    settings: foldSettings(decisions),
  });
  return { vm, index, registry };
}

// ───────────────────────── 독자용 범위 자르기(공개 투영) ─────────────────────────

export interface RevealManuscript {
  /** 지금 문서 version. 근거 위치의 version이 이것과 같아야 공개로 본다. */
  version: string;
  /** 파일 단위 화 번호(등록 정보). 여러 화를 담은 문서면 없고, 근거 위치의 화 번호를 쓴다. */
  chapter?: number;
  /** 화 번호가 있는 원고의 지금 본문. 이름이 그 화까지 드러났는지 볼 때 쓴다. */
  text?: string;
}

export interface RevealContext {
  /** 기각되지 않은 관찰 전체(독자 지식·화 카드·아크·복선 위치를 다시 본다). */
  observations: Observation[];
  /** 지금 등록돼 있고 읽히는 원고 문서. 설정집·줄거리·지운 원고·옛 판본 근거는 공개되지 않은 것으로 본다. */
  manuscripts: Map<string, RevealManuscript>;
}

/** 색인 + 등록 정보(+ 원고 본문)로 공개 투영 입력을 만든다(순수 함수). */
export function revealContext(index: CurrentIndex, registry: SourceRegistry, texts: Map<string, string> = new Map()): RevealContext {
  const manuscripts = new Map<string, RevealManuscript>();
  for (const d of registry.docs) {
    if (d.kind !== '원고' || d.readError) continue;
    const version = index.docVersions[d.id];
    if (version === undefined) continue;
    const text = texts.get(d.id);
    manuscripts.set(d.id, { version, ...(d.chapterNo ? { chapter: d.chapterNo } : {}), ...(text !== undefined ? { text } : {}) });
  }
  return { observations: index.observations.filter((o) => o.status !== 'rejected'), manuscripts };
}

/** 원고 본문까지 읽어 공개 투영 입력을 만든다. 지금 판본과 다른 본문은 쓰지 않는다. */
export async function loadRevealContext(ws: Workspace, index: CurrentIndex, registry: SourceRegistry): Promise<RevealContext> {
  const texts = new Map<string, string>();
  for (const d of registry.docs) {
    const version = index.docVersions[d.id];
    if (d.kind !== '원고' || d.readError || !d.chapterNo || version === undefined) continue;
    const src = await readSource(ws, d.id, registry).catch(() => null);
    if (src && src.version === version) texts.set(d.id, src.text);
  }
  return revealContext(index, registry, texts);
}

type ChapterCardObs = Extract<Observation, { axis: 'chapterCard' }>;
type ArcObs = Extract<Observation, { axis: 'arc' }>;
type PromiseObs = Extract<Observation, { axis: 'promise' }>;

/**
 * 공개 투영: uptoChapter 화까지 독자에게 드러난 것만 남긴다(직렬화·배치·표·Mermaid 전에 호출).
 * 독자용 내보내기와 n화 시점 그림(nh_view·nh_visualize의 upto)이 모두 이 함수 하나를 쓴다.
 * - 근거는 지금 등록된 원고의 지금 판본, uptoChapter 화 이하만. 설정집·줄거리·지운 원고·옛 판본 근거는 뺀다.
 * - 엔티티는 공개 근거가 있고 이름(본명 또는 별칭)이 그 화까지의 원고에 나온 것만, 드러난 이름으로 보인다.
 *   아직 드러나지 않은 이름은 다른 글(제목·관계·요약)에서도 드러난 이름으로 바꾸고, 바꿀 수 없으면 그 글을 뺀다.
 * - 화는 등록된 원고와 공개된 관찰 화 카드에서만, 아크는 원고 근거가 있는 것만. 계획 화 카드·계획 아크는 뺀다.
 * - 복선의 계획·목표·이후 회수, 질문·지적·커버리지·기준값(작가용 검수 자료)은 모두 뺀다.
 * - id는 이름을 담을 수 있어 순번 id(e1, v1, …)로 바꾼다.
 */
export function cutToReveal(vm: ViewModel, upto: number, ctx: RevealContext): ViewModel {
  const chapterOf = (l: Locator): number | undefined => {
    const m = ctx.manuscripts.get(l.doc);
    if (!m || m.version !== l.version) return undefined;
    return m.chapter ?? l.chapter;
  };
  const visible = (l: Locator) => {
    const ch = chapterOf(l);
    return ch !== undefined && ch <= upto;
  };
  const keepEv = (ls: Locator[]) => ls.filter(visible);
  const allVisible = (ls: Locator[]) => ls.length > 0 && ls.every(visible);
  const firstVisible = (ls: Locator[]) => minDefined(ls.filter(visible).map(chapterOf));

  // 공개 본문: upto 화까지의 원고 본문 + 공개 근거 인용. 이름은 여기에 나와야 드러난 것이다.
  const corpusParts: string[] = [];
  for (const m of ctx.manuscripts.values()) if (m.text !== undefined && m.chapter !== undefined && m.chapter <= upto) corpusParts.push(m.text);
  for (const o of ctx.observations) for (const l of observationLocators(o)) if (visible(l)) corpusParts.push(l.quote);
  const corpus = corpusParts.join('\n').normalize('NFC');
  const grounded = (s: string) => {
    const k = s.normalize('NFC').trim();
    return k.length > 0 && corpus.includes(k);
  };

  // 엔티티: 공개 근거 + 드러난 이름
  const shownName = new Map<string, string>();
  const shownAliases = new Map<string, string[]>();
  for (const e of vm.entities) {
    if (!keepEv(e.evidence).length) continue;
    const names = [...new Set([e.name, ...e.aliases].map((n) => n.normalize('NFC').trim()).filter(grounded))];
    if (!names.length) continue;
    shownName.set(e.id, names[0]!);
    shownAliases.set(e.id, names.slice(1));
  }
  const kept = new Set(shownName.keys());
  // 드러나지 않은 이름(두 글자 이상) → 드러난 이름으로 바꾸거나, 바꿀 수 없으면 그 글을 뺀다.
  const hidden: { name: string; id: string }[] = [];
  for (const e of vm.entities) {
    for (const n of [e.name, ...e.aliases]) {
      const k = n.normalize('NFC').trim();
      if (k.length >= 2 && !grounded(k)) hidden.push({ name: k, id: e.id });
    }
  }
  hidden.sort((a, b) => b.name.length - a.name.length);
  const redact = (text: string | undefined): string | undefined => {
    if (!text) return undefined;
    let out = text.normalize('NFC');
    for (const h of hidden) {
      if (!out.includes(h.name)) continue;
      const pub = shownName.get(h.id);
      if (!pub) return undefined;
      out = out.split(h.name).join(pub);
    }
    return out;
  };

  const revealedFacts = ctx.observations.filter(
    (k): k is KnowledgeObs => k.axis === 'knowledge' && k.who === 'reader' && !!k.revealedAt && k.revealedAt.chapter <= upto && visible(k.learnedIn),
  );

  const entities: VMEntity[] = [];
  for (const e of vm.entities) {
    const name = shownName.get(e.id);
    if (!name) continue;
    const aliases = shownAliases.get(e.id) ?? [];
    const facts = revealedFacts
      .filter((k) => [name, ...aliases].some((n) => k.fact.includes(n)))
      .flatMap((k) => redact(k.fact) ?? []);
    const own = allVisible(e.evidence) ? redact(e.summary) : undefined;
    const summary = own ?? (facts.length ? facts.join(' / ') : undefined);
    const out: VMEntity = { id: e.id, type: e.type, name, aliases, status: e.status, firstChapter: firstVisible(e.evidence)!, evidence: keepEv(e.evidence) };
    if (summary) out.summary = summary;
    entities.push(out);
  }

  // 사건
  const events: VM['events'] = [];
  for (const ev of vm.events) {
    const evidence = keepEv(ev.evidence);
    const reveal = firstVisible(ev.evidence);
    const title = redact(ev.title);
    if (!evidence.length || reveal === undefined || !title) continue;
    if (ev.chapter !== undefined && ev.chapter > upto) continue;
    const out: VM['events'][number] = {
      id: ev.id,
      title,
      chapter: ev.chapter ?? reveal,
      participants: ev.participants.filter((p) => kept.has(p)),
      causes: [],
      evidence,
    };
    const storyLabel = redact(ev.storyLabel);
    if (storyLabel) out.storyLabel = storyLabel;
    if (ev.location && kept.has(ev.location)) out.location = ev.location;
    const summary = allVisible(ev.evidence) ? redact(ev.summary) : undefined;
    if (summary) out.summary = summary;
    if (ev.status) out.status = ev.status;
    if (ev.flashback) out.flashback = true;
    events.push(out);
  }
  const keptEvents = new Set(events.map((e) => e.id));
  for (const ev of events) ev.causes = (vm.events.find((x) => x.id === ev.id)?.causes ?? []).filter((c) => keptEvents.has(c));

  // 관계: 공개 근거가 있고 양 끝이 드러났으며, 시작이 그 화 이후가 아닌 것
  const relations: VMRelation[] = [];
  for (const r of vm.relations) {
    const evidence = keepEv(r.evidence);
    const label = redact(r.label);
    if (!evidence.length || !label || !kept.has(r.from) || !kept.has(r.to)) continue;
    if (typeof r.validFrom === 'number' && r.validFrom > upto) continue;
    const out: VMRelation = { id: r.id, from: r.from, to: r.to, label, kind: r.kind, directed: r.directed, status: r.status, evidence };
    if (r.validFrom !== undefined) out.validFrom = r.validFrom;
    if (typeof r.validTo === 'number' && r.validTo <= upto) out.validTo = r.validTo;
    relations.push(out);
  }
  for (const e of entities) {
    const faction = vm.entities.find((x) => x.id === e.id)?.faction;
    if (faction && relations.some((r) => r.kind === 'membership' && [r.from, r.to].includes(faction) && [r.from, r.to].includes(e.id))) e.faction = faction;
  }

  const order: VM['order'] = vm.order.flatMap((o) => {
    if (!keptEvents.has(o.a) || !keptEvents.has(o.b) || !visible(o.source)) return [];
    const out: VM['order'][number] = { id: o.id, a: o.a, b: o.b, relation: o.relation, source: o.source, status: o.status };
    if (o.gap) out.gap = o.gap;
    const label = redact(o.label);
    if (label) out.label = label;
    return [out];
  });

  // 화: 등록된 원고 + 공개된 관찰 화 카드
  const publicCards = ctx.observations.filter(
    (c): c is ChapterCardObs => c.axis === 'chapterCard' && c.source === 'observed' && c.chapterNo <= upto && allVisible(c.evidence),
  );
  const chapterNos = new Set<number>(publicCards.map((c) => c.chapterNo));
  for (const m of ctx.manuscripts.values()) if (m.chapter !== undefined && m.chapter <= upto) chapterNos.add(m.chapter);
  for (const o of ctx.observations) for (const l of observationLocators(o)) if (visible(l)) chapterNos.add(chapterOf(l)!);

  // 아크: 공개 근거가 있는 것만, 공개된 화로 좁힌다.
  const arcs: VM['arcs'] = ctx.observations
    .filter((a): a is ArcObs => a.axis === 'arc' && keepEv(a.evidence).length > 0)
    .flatMap((a) => {
      const title = redact(a.label);
      const chapters = (vm.arcs.find((x) => x.id === a.id)?.chapters ?? []).filter((n) => chapterNos.has(n));
      return title && chapters.length ? [{ id: a.id, title, chapters }] : [];
    });

  const resolve = makeEntityResolver(vm.entities.map((e) => ({ id: e.id, name: e.name, aliases: e.aliases })));
  const chapters: VM['chapters'] = [...chapterNos].sort((x, y) => x - y).map((no) => {
    const card = publicCards.find((c) => c.chapterNo === no);
    const src = vm.chapters.find((c) => c.no === no);
    const chars = new Set<string>();
    for (const s of card?.scenes ?? []) for (const p of s.characters) {
      const id = resolve(p);
      if (id && kept.has(id)) chars.add(id);
    }
    const reveals = [...new Set((card?.scenes ?? []).flatMap((s) => s.reveals).flatMap((r) => redact(r) ?? []))];
    const out: VM['chapters'][number] = { no, characters: [...chars], reveals };
    const title = redact(card?.title);
    if (title) out.title = title;
    const arcRef = textOf(card?.arc);
    const arc = (arcRef && arcs.find((a) => norm(a.title) === norm(arcRef) || a.id === arcRef)?.id) ?? arcs.find((a) => a.chapters.includes(no))?.id;
    if (arc) out.arc = arc;
    const povRef = typeof card?.pov === 'string' ? resolve(card.pov) : undefined;
    if (povRef && kept.has(povRef)) out.pov = shownName.get(povRef)!;
    for (const k of ['goal', 'conflict', 'turn', 'result', 'hook'] as const) {
      const v = redact(textOf(card?.[k]));
      if (v) out[k] = v;
    }
    if (card?.tension) out.tension = card.tension;
    if (src?.docs?.length && src.wordCount !== undefined) out.wordCount = src.wordCount;
    return out;
  });

  // 복선: 심은 곳이 공개된 것만. 회수는 공개된 경우만, 계획·목표는 뺀다.
  const promiseObs = new Map(ctx.observations.filter((p): p is PromiseObs => p.axis === 'promise').map((p) => [p.id, p] as const));
  const promises: VM['promises'] = vm.promises.flatMap((p) => {
    const o = promiseObs.get(p.id);
    const title = redact(p.title);
    if (!o || !title) return [];
    const planted = visible(o.plantedIn) ? chapterOf(o.plantedIn) : firstVisible(o.evidence);
    if (planted === undefined) return [];
    const paid = o.paidIn && visible(o.paidIn) ? chapterOf(o.paidIn) : undefined;
    const out: VM['promises'][number] = {
      id: p.id,
      title,
      planted,
      payoff: paid ?? null,
      state: paid !== undefined ? p.state : p.state === 'paid' || p.state === 'dropped' || p.state === '미끼' ? 'active' : p.state,
    };
    if (p.status) out.status = p.status;
    return [out];
  });

  // 순번 id로 바꾼다(원래 id에 이름이 들어 있을 수 있다).
  const mapper = (prefix: string, ids: string[]) => {
    const m = new Map(ids.map((id, i) => [id, `${prefix}${i + 1}`] as const));
    return (id: string) => m.get(id) ?? id;
  };
  const E = mapper('e', entities.map((e) => e.id));
  const V = mapper('v', events.map((e) => e.id));
  const R = mapper('r', relations.map((r) => r.id));
  const O = mapper('o', order.map((o) => o.id));
  const A = mapper('a', arcs.map((a) => a.id));
  const P = mapper('p', promises.map((p) => p.id));

  return ViewModelSchema.parse({
    project: {
      title: vm.project.title,
      updatedAt: vm.project.updatedAt,
      ...(vm.project.indexHash ? { indexHash: vm.project.indexHash } : {}),
      revealedThrough: upto,
    },
    entities: entities.map((e) => ({ ...e, id: E(e.id), ...(e.faction ? { faction: E(e.faction) } : {}) })),
    relations: relations.map((r) => ({ ...r, id: R(r.id), from: E(r.from), to: E(r.to) })),
    events: events.map((ev) => ({
      ...ev,
      id: V(ev.id),
      participants: ev.participants.map(E),
      causes: ev.causes.map(V),
      ...(ev.location ? { location: E(ev.location) } : {}),
    })),
    order: order.map((o) => ({ ...o, id: O(o.id), a: V(o.a), b: V(o.b) })),
    arcs: arcs.map((a) => ({ ...a, id: A(a.id) })),
    chapters: chapters.map((c) => ({ ...c, characters: c.characters.map(E), ...(c.arc ? { arc: A(c.arc) } : {}) })),
    promises: promises.map((p) => ({ ...p, id: P(p.id) })),
    questions: [],
    bundles: [],
    issues: [],
    coverage: [],
    baselines: [],
  });
}
