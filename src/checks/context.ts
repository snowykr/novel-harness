/**
 * 검사 실행 문맥: 현재 색인(상태 반영), 원문, 엔티티 해석, 작품 기준값, 질문함, 판단 영수증, 순서 게이트.
 * 같은 입력이면 같은 문맥이 나오도록 모든 목록을 정렬한다(C10).
 */
import { computeIndex } from '../core/index-build.js';
import { splitParagraphs, verifyQuote, type Paragraph } from '../core/locator.js';
import { loadQuestions } from '../core/questions-file.js';
import { loadRegistry, readSource } from '../core/sources.js';
import type {
  ArcObs,
  ChapterCardObs,
  CurrentIndex,
  EntityObs,
  EventObs,
  FactObs,
  HonorificObs,
  KnowledgeObs,
  Locator,
  Observation,
  OrderConstraintObs,
  PremiseObs,
  PromiseObs,
  QuestionKind,
  QuestionTarget,
  QuestionsFile,
  RelationObs,
  SourceDocMeta,
  SourceRegistry,
  StyleSampleObs,
  WorkSettingKey,
  WorkSettings,
} from '../core/types.js';
import { observationLocators } from '../core/ledger.js';
import type { Workspace } from '../core/workspace.js';
import { OrderGate, sceneKey, type AnswerInfo } from '../order/gate.js';
import { questionDedupKey } from '../questions/raise.js';
import { loadWorkSettings } from '../questions/settings.js';
import { loadJudgments, type Judgment } from './judgments.js';

export interface DocInfo {
  meta: SourceDocMeta;
  text?: string;
  version?: string;
  error?: string;
  paragraphs: Paragraph[];
}

export interface SceneInfo {
  chapter: number;
  scene: number;
  key: string;
  paragraphs: Paragraph[];
  text: string;
}

export interface ChapterInfo {
  no: number;
  docId: string;
  doc: DocInfo;
  unreadable: boolean;
  scenes: SceneInfo[];
}

export interface QuoteFailure {
  obs: Observation;
  loc: Locator;
  reason: string;
}

export interface SettingRead {
  value?: number;
  status: 'confirmed' | 'draft' | 'missing';
}

export const norm = (s: string): string => s.normalize('NFC').trim().toLowerCase();

export class CheckContext {
  readonly obs: Observation[];
  readonly entities: EntityObs[];
  readonly facts: FactObs[];
  readonly relations: RelationObs[];
  readonly events: EventObs[];
  readonly orders: OrderConstraintObs[];
  readonly knowledge: KnowledgeObs[];
  readonly promises: PromiseObs[];
  readonly cards: ChapterCardObs[];
  readonly arcs: ArcObs[];
  readonly premises: PremiseObs[];
  readonly honorifics: HonorificObs[];
  readonly styleSamples: StyleSampleObs[];
  readonly chapters: ChapterInfo[];
  readonly currentChapter: number;
  /** 사용한 기준값과 그 상태(timing-baseline이 읽는다). */
  readonly settingUse = new Map<WorkSettingKey, SettingRead['status']>();
  private readonly nameIndex = new Map<string, Set<string>>();
  private readonly entityById = new Map<string, EntityObs>();
  private readonly memo = new Map<string, unknown>();
  private gateCache: OrderGate | undefined;

  constructor(
    readonly ws: Workspace,
    readonly idx: CurrentIndex,
    readonly registry: SourceRegistry,
    readonly docs: Map<string, DocInfo>,
    readonly quoteFailures: QuoteFailure[],
    validObs: Observation[],
    readonly settings: WorkSettings,
    readonly questions: QuestionsFile,
    readonly judgments: Judgment[],
  ) {
    const sorted = [...validObs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.obs = sorted;
    const by = <A extends Observation['axis']>(axis: A) => sorted.filter((o): o is Extract<Observation, { axis: A }> => o.axis === axis);
    this.entities = by('entity');
    this.facts = by('fact');
    this.relations = by('relation');
    this.events = by('event');
    this.orders = by('orderConstraint');
    this.knowledge = by('knowledge');
    this.promises = by('promise');
    this.cards = by('chapterCard');
    this.arcs = by('arc');
    this.premises = by('premise');
    this.honorifics = by('honorific');
    this.styleSamples = by('styleSample');
    for (const e of this.entities) {
      this.entityById.set(e.id, e);
      for (const n of [e.id, e.name, ...e.aliases]) {
        const k = norm(n);
        if (!k) continue;
        if (!this.nameIndex.has(k)) this.nameIndex.set(k, new Set());
        this.nameIndex.get(k)!.add(e.id);
      }
    }
    const chapters: ChapterInfo[] = [];
    for (const d of [...docs.values()].sort((a, b) => (a.meta.chapterNo ?? 0) - (b.meta.chapterNo ?? 0) || (a.meta.id < b.meta.id ? -1 : 1))) {
      if (d.meta.kind !== '원고' || d.meta.chapterNo === undefined) continue;
      const no = d.meta.chapterNo;
      const scenesMap = new Map<number, Paragraph[]>();
      for (const p of d.paragraphs) {
        if (!scenesMap.has(p.scene)) scenesMap.set(p.scene, []);
        scenesMap.get(p.scene)!.push(p);
      }
      if (scenesMap.size === 0) scenesMap.set(1, []);
      const scenes: SceneInfo[] = [...scenesMap.entries()].sort((a, b) => a[0] - b[0]).map(([s, ps]) => ({
        chapter: no,
        scene: s,
        key: sceneKey(no, s),
        paragraphs: ps,
        text: ps.map((p) => p.text).join('\n'),
      }));
      chapters.push({ no, docId: d.meta.id, doc: d, unreadable: d.text === undefined, scenes });
    }
    this.chapters = chapters;
    this.currentChapter = chapters.reduce((m, c) => Math.max(m, c.no), 0);
  }

  // ───────────── 엔티티 ─────────────

  entity(id: string): EntityObs | undefined {
    return this.entityById.get(id);
  }

  /** 이름·별칭·id → 엔티티 id들. */
  lookup(name: string): string[] {
    return [...(this.nameIndex.get(norm(name)) ?? [])].sort();
  }

  /** 하나로 정해질 때만 엔티티 id. */
  resolve(name: string): string | undefined {
    const ids = this.lookup(name);
    if (ids.length === 1) return ids[0];
    // 별칭이 여럿을 가리켜도 정식 이름이 정확히 하나면 그쪽
    const exact = ids.filter((id) => norm(this.entityById.get(id)!.name) === norm(name) || id === name);
    return exact.length === 1 ? exact[0] : undefined;
  }

  /**
   * 해석되면 id, 아니면 정규화한 이름(쌍·비교용 키).
   * 여럿을 가리키는 이름(갈림)도 이름 키가 되므로, 사람을 가려야 하는 비교는 먼저 `ambiguousIds`를 본다.
   */
  key(name: string): string {
    return this.resolve(name) ?? norm(name);
  }

  /** 이름이 둘 이상을 가리켜 하나로 정할 수 없으면 그 후보 id들. 해석되거나 모르는 이름이면 빈 배열. */
  ambiguousIds(name: string): string[] {
    const ids = this.lookup(name);
    return ids.length >= 2 && this.resolve(name) === undefined ? ids : [];
  }

  entityType(id: string): string | undefined {
    return this.entityById.get(id)?.entityType;
  }

  entitiesOf(type: EntityObs['entityType']): EntityObs[] {
    return this.entities.filter((e) => e.entityType === type);
  }

  /** 작가용 이름. */
  label(idOrName: string): string {
    return this.entityById.get(idOrName)?.name ?? idOrName;
  }

  /** 엔티티가 나오는 화(원고 본문의 이름·별칭 또는 사건 참여). */
  entityChapters(id: string): Set<number> {
    return this.memoize(`entityChapters:${id}`, () => {
      const out = new Set<number>();
      const e = this.entityById.get(id);
      if (!e) return out;
      const names = [e.name, ...e.aliases].filter((n) => n.trim().length >= 2);
      for (const ch of this.chapters) {
        const text = ch.doc.text ?? '';
        if (names.some((n) => text.includes(n))) out.add(ch.no);
      }
      for (const ev of this.events) {
        if (ev.participants.some((p) => this.resolve(p) === id)) {
          const c = ev.chapter ?? ev.evidence.find((l) => l.chapter)?.chapter;
          if (c) out.add(c);
        }
      }
      return out;
    });
  }

  /** 장면에 나오는 엔티티 id. */
  sceneEntities(key: string): Set<string> {
    return this.memoize(`sceneEntities:${key}`, () => {
      const out = new Set<string>();
      const scene = this.chapters.flatMap((c) => c.scenes).find((s) => s.key === key);
      if (!scene) return out;
      for (const e of this.entities) {
        if ([e.name, ...e.aliases].filter((n) => n.trim().length >= 2).some((n) => scene.text.includes(n))) out.add(e.id);
      }
      return out;
    });
  }

  // ───────────── 원문 ─────────────

  doc(id: string): DocInfo | undefined {
    return this.docs.get(id);
  }

  isSettingDoc(id: string): boolean {
    const k = this.docs.get(id)?.meta.kind;
    return k === '설정집' || k === '줄거리';
  }

  isManuscript(id: string): boolean {
    return this.docs.get(id)?.meta.kind === '원고';
  }

  scenes(): SceneInfo[] {
    return this.chapters.flatMap((c) => c.scenes);
  }

  sceneOfLoc(l: Locator): string | undefined {
    if (l.chapter === undefined || !this.isManuscript(l.doc)) return undefined;
    return sceneKey(l.chapter, l.scene ?? 1);
  }

  /** 사건의 근거 문단들 + 장면 첫 문단(회상 표지 탐지). */
  eventText(e: EventObs): string {
    const parts: string[] = [];
    for (const l of e.evidence) {
      const d = this.docs.get(l.doc);
      if (!d || d.meta.kind !== '원고') continue;
      const p = d.paragraphs.find((pp) => pp.no === l.paragraph);
      if (p) parts.push(p.text);
      const first = d.paragraphs.find((pp) => pp.scene === (l.scene ?? 1));
      if (first) parts.push(first.text);
    }
    return parts.join('\n');
  }

  // ───────────── 기준값·질문·판단 ─────────────

  setting(key: WorkSettingKey): SettingRead {
    const s = this.settings[key];
    const read: SettingRead = !s || s.value === undefined ? { status: 'missing' } : { value: s.value, status: s.status };
    const prev = this.settingUse.get(key);
    if (!prev || prev === 'confirmed') this.settingUse.set(key, read.status);
    return read;
  }

  /** 같은 kind·대상의 가장 최근 질문(답·상태). */
  answer(kind: QuestionKind, target: QuestionTarget): AnswerInfo | undefined {
    const key = questionDedupKey({ kind, target });
    const q = [...this.questions.questions].reverse().find((x) => (x.dedupKey ?? questionDedupKey(x)) === key);
    if (!q) return undefined;
    return {
      status: q.status,
      ...(q.answer?.choice !== undefined ? { choice: q.answer.choice } : {}),
      ...(q.answer?.text !== undefined ? { text: q.answer.text } : {}),
    };
  }

  // ───────────── 순서 게이트 ─────────────

  gate(): OrderGate {
    if (!this.gateCache) {
      this.gateCache = new OrderGate({
        events: this.events,
        constraints: this.orders,
        facts: this.facts,
        knowledge: this.knowledge,
        resolve: (n) => this.resolve(n),
        entityType: (id) => this.entityType(id),
        eventText: (e) => this.eventText(e),
        approxWidening: this.setting('approxWidening'),
        answer: (kind, loc) => this.answer(kind, { locator: loc }),
      });
    }
    return this.gateCache;
  }

  memoize<T>(key: string, fn: () => T): T {
    if (!this.memo.has(key)) this.memo.set(key, fn());
    return this.memo.get(key) as T;
  }
}

/** 작품에서 검사 문맥을 만든다(파일을 쓰지 않음). */
export async function buildContext(ws: Workspace): Promise<CheckContext> {
  const [idx, registry, settings, questions, judgments] = await Promise.all([
    computeIndex(ws),
    loadRegistry(ws),
    loadWorkSettings(ws),
    loadQuestions(ws),
    loadJudgments(ws),
  ]);
  const docs = new Map<string, DocInfo>();
  for (const meta of registry.docs) {
    if (meta.readError) {
      docs.set(meta.id, { meta, error: meta.readError, paragraphs: [] });
      continue;
    }
    try {
      const src = await readSource(ws, meta.id, registry);
      docs.set(meta.id, { meta, text: src.text, version: src.version, paragraphs: splitParagraphs(src.text) });
    } catch (err) {
      docs.set(meta.id, { meta, error: (err as Error).message, paragraphs: [] });
    }
  }
  const quoteFailures: QuoteFailure[] = [];
  const valid: Observation[] = [];
  for (const o of idx.observations) {
    if (o.status === 'rejected') continue;
    let ok = true;
    for (const loc of observationLocators(o)) {
      const d = docs.get(loc.doc);
      if (!d || d.text === undefined) {
        quoteFailures.push({ obs: o, loc, reason: d?.error ?? '문서가 등록돼 있지 않아요' });
        ok = false;
        continue;
      }
      if (loc.version === d.version) continue;
      const v = verifyQuote(d.text, loc.quote);
      if (!v.ok) {
        quoteFailures.push({ obs: o, loc, reason: v.message });
        ok = false;
      }
    }
    if (ok) valid.push(o);
  }
  return new CheckContext(ws, idx, registry, docs, quoteFailures, valid, settings, questions, judgments);
}
