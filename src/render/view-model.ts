/**
 * 뷰 모델 생성기: 현재 색인 + 검수 결과(.nh/index/findings.json·coverage.json) + 질문함 → ViewModel.
 * 검수 결과가 없으면 빈 목록과 review 없음('검수 전')으로 만든다. 독자용은 cutToReveal로 직렬화 전에 자른다.
 */
import { readJsonOr } from '../core/fsx.js';
import { foldSettings, readDecisions } from '../core/ledger.js';
import { computeIndex } from '../core/index-build.js';
import { loadQuestions } from '../core/questions-file.js';
import { loadRegistry } from '../core/sources.js';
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
import { z } from 'zod';

/** checks 레인이 쓰는 검수 결과 파일(작품 폴더 기준 '/' 상대경로). */
export const REVIEW_RESULT_PATHS = {
  findings: '.nh/index/findings.json',
  coverage: '.nh/index/coverage.json',
} as const;

type VM = ViewModel;
type VMEntity = VM['entities'][number];
type VMRelation = VM['relations'][number];
type ReviewState = NonNullable<VM['project']['review']>['state'];

export interface ViewModelInputs {
  title: string;
  mode?: VM['project']['mode'];
  updatedAt?: string;
  index: CurrentIndex;
  registry?: SourceRegistry;
  findings?: Finding[];
  coverage?: CoverageCell[];
  review?: { state: ReviewState; runId?: string; ts?: string };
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
  return manuscript.has(loc.doc) || loc.doc.startsWith('원고/') ? loc.chapter : undefined;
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
  const lengthByChapter = new Map<number, number>();
  for (const d of input.registry?.docs ?? []) {
    if (d.kind === '원고' && d.chapterNo && !d.readError) lengthByChapter.set(d.chapterNo, (lengthByChapter.get(d.chapterNo) ?? 0) + d.length);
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

const ReviewFileSchema = z.object({
  runId: z.string().optional(),
  ts: z.string().optional(),
  state: z.enum(['완전', '완료(누락 있음)', '미완']).optional(),
});

/** 작품 폴더에서 모든 입력을 모아 ViewModel을 만든다. 검수 결과가 깨져 있으면 없는 것으로 본다. */
export async function buildViewModel(ws: Workspace): Promise<{ vm: ViewModel; index: CurrentIndex; registry: SourceRegistry }> {
  const [index, registry, qfile, decisions, rawFindings, rawCoverage] = await Promise.all([
    computeIndex(ws),
    loadRegistry(ws),
    loadQuestions(ws),
    readDecisions(ws),
    readJsonOr<unknown>(ws.abs(REVIEW_RESULT_PATHS.findings), null),
    readJsonOr<unknown>(ws.abs(REVIEW_RESULT_PATHS.coverage), null),
  ]);
  const listOf = <T>(raw: unknown, key: string, schema: z.ZodType<T>): T[] => {
    const arr = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
    if (!Array.isArray(arr)) return [];
    return arr.flatMap((x) => {
      const p = schema.safeParse(x);
      return p.success ? [p.data] : [];
    });
  };
  const findings = listOf(rawFindings, 'findings', FindingSchema);
  const coverage = listOf(rawCoverage, 'cells', CoverageCellSchema);
  const meta = ReviewFileSchema.safeParse(rawCoverage && !Array.isArray(rawCoverage) ? rawCoverage : {});
  const review = rawCoverage !== null && meta.success && meta.data.state
    ? { state: meta.data.state, ...(meta.data.runId ? { runId: meta.data.runId } : {}), ...(meta.data.ts ? { ts: meta.data.ts } : {}) }
    : undefined;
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

// ───────────────────────── 독자용 범위 자르기 ─────────────────────────

export interface RevealContext {
  /** reader 대상 지식 관찰(who='reader'). revealedAt.chapter ≤ upto인 사실만 요약에 쓴다. */
  knowledge: KnowledgeObs[];
  /** 원고 문서 id 집합. 원고가 아닌 근거(설정집·줄거리)는 독자에게 공개되지 않은 것으로 본다. */
  manuscriptDocs: Set<string>;
}

/**
 * 독자용 내보내기: uptoChapter 화까지 공개된 것만 남긴다(직렬화 전에 호출).
 * - 근거 인용은 원고 uptoChapter 화 이하만 남긴다. 설정집·줄거리 인용은 모두 뺀다.
 * - 엔티티·사건·관계·순서는 공개 근거가 남는 것만. 요약은 근거가 모두 공개 범위일 때만, 아니면 독자 공개 지식으로 바꾼다.
 * - 별칭은 공개 인용에 나온 것만. 복선의 계획·목표·이후 회수는 뺀다.
 * - 질문·지적·커버리지·기준값(작가용 검수 자료)은 모두 뺀다.
 */
export function cutToReveal(vm: ViewModel, upto: number, ctx: RevealContext): ViewModel {
  const visible = (l: Locator) => (ctx.manuscriptDocs.has(l.doc) || l.doc.startsWith('원고/')) && typeof l.chapter === 'number' && l.chapter <= upto;
  const keepEv = (ls: Locator[]) => ls.filter(visible);
  const allVisible = (ls: Locator[]) => ls.length > 0 && ls.every(visible);
  const revealedFacts = ctx.knowledge.filter((k) => k.who === 'reader' && k.status !== 'rejected' && k.revealedAt && k.revealedAt.chapter <= upto && visible(k.learnedIn));

  const entities = vm.entities.flatMap((e) => {
    const evidence = keepEv(e.evidence);
    if (!evidence.length || !e.firstChapter || e.firstChapter > upto) return [];
    const quotes = evidence.map((l) => l.quote).join('\n');
    const facts = revealedFacts.filter((k) => [e.name, ...e.aliases].some((n) => n && k.fact.includes(n))).map((k) => k.fact);
    const summary = allVisible(e.evidence) && e.summary ? e.summary : facts.length ? facts.join(' / ') : undefined;
    const out: VMEntity = {
      id: e.id,
      type: e.type,
      name: e.name,
      aliases: e.aliases.filter((a) => quotes.includes(a)),
      status: e.status,
      firstChapter: e.firstChapter,
      evidence,
    };
    if (summary) out.summary = summary;
    return [out];
  });
  const kept = new Set(entities.map((e) => e.id));

  const events = vm.events.flatMap((ev) => {
    const evidence = keepEv(ev.evidence);
    if (!ev.chapter || ev.chapter > upto || !evidence.length) return [];
    const out: VM['events'][number] = {
      id: ev.id,
      title: ev.title,
      chapter: ev.chapter,
      participants: ev.participants.filter((p) => kept.has(p)),
      causes: ev.causes.filter((c) => vm.events.some((x) => x.id === c && x.chapter && x.chapter <= upto)),
      evidence,
    };
    if (ev.storyLabel) out.storyLabel = ev.storyLabel;
    if (ev.location && kept.has(ev.location)) out.location = ev.location;
    if (ev.summary && allVisible(ev.evidence)) out.summary = ev.summary;
    if (ev.status) out.status = ev.status;
    if (ev.flashback) out.flashback = true;
    return [out];
  });
  const keptEvents = new Set(events.map((e) => e.id));

  const relations = vm.relations.flatMap((r) => {
    const evidence = keepEv(r.evidence);
    if (!evidence.length || !kept.has(r.from) || !kept.has(r.to)) return [];
    if (typeof r.validFrom === 'number' && r.validFrom > upto) return [];
    const out: VMRelation = { id: r.id, from: r.from, to: r.to, label: r.label, kind: r.kind, directed: r.directed, status: r.status, evidence };
    if (r.validFrom !== undefined) out.validFrom = r.validFrom;
    if (typeof r.validTo === 'number' && r.validTo <= upto) out.validTo = r.validTo;
    return [out];
  });
  for (const e of entities) {
    const src = vm.entities.find((x) => x.id === e.id);
    if (src?.faction && relations.some((r) => r.kind === 'membership' && [r.from, r.to].includes(src.faction as string) && [r.from, r.to].includes(e.id))) e.faction = src.faction;
  }

  const order = vm.order.filter((o) => keptEvents.has(o.a) && keptEvents.has(o.b) && visible(o.source));

  const chapters = vm.chapters.filter((c) => c.no <= upto).map((c) => {
    const out: VM['chapters'][number] = {
      no: c.no,
      characters: c.characters.filter((p) => kept.has(p)),
      reveals: [],
    };
    if (c.title) out.title = c.title;
    if (c.arc) out.arc = c.arc;
    if (c.pov && (kept.has(c.pov) || entities.some((e) => e.name === c.pov))) out.pov = c.pov;
    if (c.tension) out.tension = c.tension;
    if (c.wordCount !== undefined) out.wordCount = c.wordCount;
    return out;
  });
  const arcs = vm.arcs
    .map((a) => ({ id: a.id, title: a.title, chapters: a.chapters.filter((n) => n <= upto) }))
    .filter((a) => a.chapters.length > 0);

  const promises = vm.promises.flatMap((p) => {
    if (!p.planted || p.planted > upto) return [];
    const paid = typeof p.payoff === 'number' && p.payoff <= upto;
    const out: VM['promises'][number] = {
      id: p.id,
      title: p.title,
      planted: p.planted,
      payoff: paid ? p.payoff ?? null : null,
      state: paid ? p.state : p.state === 'paid' || p.state === 'dropped' || p.state === '미끼' ? 'active' : p.state,
    };
    if (p.status) out.status = p.status;
    return [out];
  });

  return ViewModelSchema.parse({
    project: {
      title: vm.project.title,
      updatedAt: vm.project.updatedAt,
      ...(vm.project.indexHash ? { indexHash: vm.project.indexHash } : {}),
      revealedThrough: upto,
    },
    entities,
    relations,
    events,
    order,
    arcs,
    chapters,
    promises,
    questions: [],
    bundles: [],
    issues: [],
    coverage: [],
    baselines: [],
  });
}

/** 색인에서 독자용 범위 자르기 입력을 만든다. */
export function revealContext(index: CurrentIndex, registry: SourceRegistry): RevealContext {
  return {
    knowledge: index.observations.filter((o): o is KnowledgeObs => o.axis === 'knowledge'),
    manuscriptDocs: manuscriptDocsOf(registry),
  };
}
