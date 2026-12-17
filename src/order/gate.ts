/**
 * 상대 순서 정합 게이트(정본: docs/design/relative-order-gate.md).
 * - 기본망: 원문에서 나온 순서 제약(orderConstraint). 모르는 순서는 비워 둔다.
 * - 설정 템플릿 T1~T7은 기본망에 제약을 더해 모순(음의 순환)이 생기는지 본다.
 * - 판정: recheck → 미판정 / approx → 넓혀 보고 질문(gap) / 모두 확정 → 오류 / 미확정 포함 → 의심.
 */
import type {
  EventObs,
  FactObs,
  KnowledgeObs,
  Locator,
  ObservationStatus,
  OrderConstraintObs,
  QuestionKind,
  QuestionStatus,
} from '../core/types.js';
import { findOrderCycles, type OrderCycle } from './cycle.js';
import { flashbackAnswerState, flashbackFactState, planFlashbacks, type FlashbackPlan } from './flashback.js';
import { formatMinutes, gapToRange, MINUTES, normalizeExpression, parseAge, type Range } from './gap.js';
import { Network, OrderQuery, type BfResult, type NetConstraint } from './stn.js';

/** 쌍 계산 상한(내부 상수, 계산량 보호. 작가 판정 기준 아님). */
export const MAX_PAIRS_PER_ENTITY = 400;
/** 여러 충돌이 있을 때 약한 제약을 빼고 다시 도는 최대 횟수(§4(b)). */
export const MAX_CONFLICT_ROUNDS = 5;

export interface SettingValue {
  value?: number;
  status: 'confirmed' | 'draft' | 'missing';
}

export interface AnswerInfo {
  status: QuestionStatus;
  choice?: number;
  text?: string;
}

export interface OrderInput {
  events: EventObs[];
  constraints: OrderConstraintObs[];
  facts: FactObs[];
  knowledge: KnowledgeObs[];
  /** 이름·별칭·id → 엔티티 id(하나로 정해질 때만). */
  resolve(name: string): string | undefined;
  /** 엔티티 종류(인물·규칙 등). */
  entityType(id: string): string | undefined;
  /** 사건의 근거 문단 + 장면 첫 문단 텍스트(회상 표지 탐지용). */
  eventText(e: EventObs): string;
  approxWidening: SettingValue;
  /** 같은 kind·대상(locator)으로 이미 있는 질문의 상태와 답. */
  answer(kind: QuestionKind, target: Locator): AnswerInfo | undefined;
}

/** 제약 한 줄의 출처 정보. */
export interface ConstraintMeta {
  key: string;
  kind: 'text' | 'setting';
  obsIds: string[];
  statuses: ObservationStatus[];
  approx: boolean;
  evidence: Locator[];
  /** 작가용 한 줄(“3화 ‘다음 날 새벽’” 등). */
  label: string;
  a?: string;
  b?: string;
}

export interface ConflictInfo {
  constraints: ConstraintMeta[];
  /** 음의 순환 가중치(분). 음수. */
  weight: number;
  obsIds: string[];
  evidence: Locator[];
  /** 한국어 흐름 설명(인용 포함). */
  chain: string;
}

export type Verdict =
  | { type: 'ok' }
  | { type: 'finding'; severity: '오류' | '의심'; conflict: ConflictInfo }
  | { type: 'question-gap'; conflict: ConflictInfo; reason: 'widened-consistent' | 'widening-unconfirmed' }
  | { type: 'recheck'; conflict: ConflictInfo };

export interface PosInfo {
  chapter: number;
  scene: number;
  paragraph: number;
}

export function sceneKey(chapter: number, scene: number): string {
  return `ch:${chapter}/s:${scene}`;
}

/** 회상 표지(§3-4). 대과거, 기억·꿈, "N년 전 그날", "그때". */
export const FLASHBACK_RE = /그때|그\s*시절|(?:\d+|[일이삼사오육칠팔구십백]+|[한두세네]|여러)\s*(?:년|해|달)\s*전|했었다|였었다|었었다|기억이\s*떠올랐다|기억\s*속|꿈속에서|꿈에서|회상/;

export function hasFlashbackMarker(text: string): boolean {
  return FLASHBACK_RE.test(text);
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

function statusRank(s: ObservationStatus): number {
  return s === 'confirmed' ? 0 : 1;
}

export interface BaseConflict {
  verdict: Exclude<Verdict, { type: 'ok' }>;
  removed: string;
}

export interface CycleResult {
  cycle: OrderCycle;
  constraints: ConstraintMeta[];
  verdict: Exclude<Verdict, { type: 'ok' | 'question-gap' }>;
  chain: string;
}

export interface AnchorIssue {
  obsIds: string[];
  evidence: Locator[];
  expression?: string;
  missing: string[];
  pos?: PosInfo;
}

export interface PairResult {
  x: string;
  y: string;
  /** 판정이 붙는 쪽(뒤 사건). */
  later: string;
  verdict: Verdict;
  extra: ConstraintMeta[];
}

export class OrderGate {
  readonly events = new Map<string, EventObs>();
  readonly metas = new Map<string, ConstraintMeta>();
  readonly base: Network;
  /** 충돌을 덜어 낸 일관된 기본망. 다섯 번 덜어 내도 모순이면 null. */
  readonly consistent: Network | null;
  readonly query: OrderQuery | null;
  readonly baseConflicts: BaseConflict[] = [];
  readonly remainingConflicts: number;
  readonly anchorIssues: AnchorIssue[] = [];
  readonly cycles: CycleResult[];
  /** approx-tension 질문이 걸린 사건 쌍(a|b 정렬) → 판정. */
  readonly approxQuestions = new Map<string, Extract<Verdict, { type: 'question-gap' }>>();
  /** 작가가 회상으로 정한 장면의 작중 배치(빼는 서술 제약·사망 앞 고정). */
  readonly flashbacks: FlashbackPlan;
  private readonly pos = new Map<string, PosInfo>();
  private readonly eventByLabel = new Map<string, string>();

  constructor(readonly input: OrderInput) {
    for (const e of input.events) {
      if (e.status === 'rejected') continue;
      this.events.set(e.id, e);
      this.eventByLabel.set(norm(e.label), e.id);
      const p = eventPos(e);
      if (p) this.pos.set(e.id, p);
    }
    this.flashbacks = planFlashbacks({
      events: input.events,
      constraints: input.constraints,
      facts: input.facts,
      resolve: (n) => input.resolve(n),
      answer: (loc) => input.answer('flashback', loc),
    });
    const netCons: NetConstraint[] = [];
    for (const c of input.constraints) {
      if (c.status === 'rejected' || this.flashbacks.dropped.has(c.id)) continue;
      const missing = [c.a, c.b].filter((x) => !this.events.has(x));
      if (missing.length > 0) {
        this.anchorIssues.push({
          obsIds: [c.id],
          evidence: [c.source, ...c.evidence],
          ...(c.expression ? { expression: c.expression } : {}),
          missing,
          ...(locPos(c.source) ? { pos: locPos(c.source)! } : {}),
        });
        continue;
      }
      const nc = toNetConstraint(c);
      netCons.push(nc);
      this.metas.set(nc.key, {
        key: nc.key,
        kind: 'text',
        obsIds: [c.id],
        statuses: [c.status],
        approx: nc.approx,
        evidence: [c.source],
        label: textLabel(c, this.events),
        a: nc.a,
        b: nc.b,
      });
    }
    for (const an of this.flashbacks.anchors) {
      netCons.push({ key: an.key, a: an.a, b: an.b, relation: 'before', lo: 0, hi: Infinity, approx: false, strict: true });
      this.metas.set(an.key, this.settingMeta(an.key, [an.fact], `설정: “${an.fact.evidence[0]?.quote ?? an.fact.value}” (회상 장면은 이보다 앞이에요)`));
    }
    for (const f of input.facts) {
      if (f.status === 'rejected' || f.predicate.trim() !== '기준 미상') continue;
      this.anchorIssues.push({ obsIds: [f.id], evidence: f.evidence, expression: f.value, missing: [], ...(locPos(f.evidence[0]) ? { pos: locPos(f.evidence[0])! } : {}) });
    }
    this.base = new Network(this.events.keys(), netCons);

    // 기본망 모순 덜어 내기(§4(b))
    let net = this.base;
    let rounds = 0;
    let bf = net.bellmanFord();
    while (!bf.ok && rounds < MAX_CONFLICT_ROUNDS) {
      const cons = net.cycleConstraints(bf.cycle);
      const verdict = this.decide(net, cons, bf.weight);
      const weakest = this.weakest(cons);
      this.baseConflicts.push({ verdict, removed: weakest.key });
      if (verdict.type === 'question-gap') this.markApprox(verdict);
      net = net.without(new Set([weakest.key]));
      bf = net.bellmanFord();
      rounds++;
    }
    let remaining = 0;
    if (!bf.ok) {
      // 남은 충돌은 개수만 센다
      let n2 = net;
      let b2: BfResult = bf;
      while (!b2.ok && remaining < 50) {
        remaining++;
        const cons = n2.cycleConstraints(b2.cycle);
        n2 = n2.without(new Set([this.weakest(cons).key]));
        b2 = n2.bellmanFord();
      }
    }
    this.remainingConflicts = remaining;
    this.consistent = bf.ok ? net : null;
    this.query = this.consistent ? new OrderQuery(this.consistent) : null;
    this.cycles = this.computeCycles();
  }

  /** 사건 id 또는 사건 이름 → 사건 id. */
  eventRef(ref: string): string | undefined {
    if (this.events.has(ref)) return ref;
    return this.eventByLabel.get(norm(ref));
  }

  posOf(eventId: string): PosInfo | undefined {
    return this.pos.get(eventId);
  }

  sceneOf(eventId: string): string | undefined {
    const p = this.pos.get(eventId);
    return p ? sceneKey(p.chapter, p.scene) : undefined;
  }

  participants(e: EventObs): string[] {
    return e.participants.map((p) => this.input.resolve(p) ?? norm(p));
  }

  place(e: EventObs): string | undefined {
    if (!e.place) return undefined;
    return this.input.resolve(e.place) ?? norm(e.place);
  }

  private weakest(cons: NetConstraint[]): NetConstraint {
    const scored = cons.map((c) => {
      const m = this.metas.get(c.key);
      const cand = m ? Math.max(...m.statuses.map(statusRank)) : 0;
      const pa = this.pos.get(c.a)?.chapter ?? 0;
      const pb = this.pos.get(c.b)?.chapter ?? 0;
      return { c, score: [m?.kind === 'setting' ? 0 : 1, cand, c.approx ? 1 : 0, Math.abs(pa - pb)] };
    });
    scored.sort((x, y) => {
      for (let i = 0; i < x.score.length; i++) if (x.score[i] !== y.score[i]) return y.score[i]! - x.score[i]!;
      return x.c.key < y.c.key ? -1 : 1;
    });
    return scored[0]!.c;
  }

  private markApprox(v: Extract<Verdict, { type: 'question-gap' }>): void {
    for (const m of v.conflict.constraints) {
      if (m.approx && m.kind === 'text' && m.a && m.b) this.approxQuestions.set([m.a, m.b].sort().join('|'), v);
    }
  }

  /** 최소 충돌 집합의 상태로 판정(§4.2). */
  decide(net: Network, cons: NetConstraint[], weight: number): Exclude<Verdict, { type: 'ok' }> {
    const metas = cons.map((c) => this.metas.get(c.key)).filter((m): m is ConstraintMeta => !!m);
    const conflict = this.conflictInfo(metas, weight);
    const statuses = metas.flatMap((m) => m.statuses);
    if (statuses.includes('recheck')) return { type: 'recheck', conflict };
    if (metas.some((m) => m.approx)) {
      const w = this.input.approxWidening;
      if (w.value !== undefined && w.value > 1 && net.bellmanFord(w.value).ok) {
        return { type: 'question-gap', conflict, reason: 'widened-consistent' };
      }
      if (w.status !== 'confirmed') return { type: 'question-gap', conflict, reason: 'widening-unconfirmed' };
    }
    const allConfirmed = statuses.every((s) => s === 'confirmed');
    return { type: 'finding', severity: allConfirmed ? '오류' : '의심', conflict };
  }

  conflictInfo(metas: ConstraintMeta[], weight: number): ConflictInfo {
    const obsIds = [...new Set(metas.flatMap((m) => m.obsIds))];
    const evidence = dedupeLocs(metas.flatMap((m) => m.evidence));
    const lines = metas.map((m) => `· ${m.label}`);
    // 엄격한 앞뒤(ε)만 어긋나면 시간 부족이 아니라 순서가 뒤집힌 것이다
    const tail = -weight <= 1 ? '이 순서들을 함께 만족할 수 없어요(앞뒤가 뒤집혀요).' : `이 제약들을 함께 만족하려면 ${formatMinutes(-weight)}이 모자라요.`;
    const chain = `${lines.join('\n')}\n${tail}`;
    return { constraints: metas, weight, obsIds, evidence, chain };
  }

  /** 기본망(일관본)에 제약을 더해 모순이 생기는지. 기본망이 모순이면 null(판정 불가). */
  testAdd(extra: { c: NetConstraint; meta: ConstraintMeta }[]): Verdict | null {
    if (!this.consistent) return null;
    for (const x of extra) this.metas.set(x.meta.key, x.meta);
    const net = this.consistent.with(extra.map((x) => x.c));
    const bf = net.bellmanFord();
    if (bf.ok) return { type: 'ok' };
    const cons = net.cycleConstraints(bf.cycle);
    const v = this.decide(net, cons, bf.weight);
    if (v.type === 'question-gap') this.markApprox(v);
    return v;
  }

  /**
   * 두 사건 사이에 최소 간격 lo가 필요할 때(이동·주기·동시 위치). 순서를 모르면 두 방향을 모두 보고,
   * 둘 다 모순일 때만 보고한다(§4(c)). 두 사건은 서로 다른 때여야 하므로 항상 엄격하게 떼어 놓는다
   * (간격 0이어도 같은 시각은 허용하지 않음). 두 사건의 등장·장소 기록도 판정 근거라 그 상태를 함께 본다.
   */
  twoWay(x: string, y: string, lo: number, meta: (from: string, to: string) => ConstraintMeta): PairResult | null {
    if (!this.query) return null;
    const pairEvents = [this.events.get(x), this.events.get(y)].filter((e): e is EventObs => !!e);
    const mk = (from: string, to: string) => {
      const m = withEvents(meta(from, to), pairEvents);
      return { c: { key: m.key, a: from, b: to, relation: 'before' as const, lo, hi: Infinity, approx: false, strict: true }, meta: m };
    };
    const narrativeLater = this.narrativeOrder(x, y) <= 0 ? y : x;
    if (this.query.forcedBefore(x, y) || this.query.forcedBefore(y, x)) {
      const [from, to] = this.query.forcedBefore(x, y) ? [x, y] : [y, x];
      const m = mk(from, to);
      const v = this.testAdd([m])!;
      return { x, y, later: to, verdict: v, extra: [m.meta] };
    }
    const m1 = mk(x, y);
    const v1 = this.testAdd([m1])!;
    if (v1.type === 'ok') return { x, y, later: narrativeLater, verdict: v1, extra: [m1.meta] };
    const m2 = mk(y, x);
    const v2 = this.testAdd([m2])!;
    if (v2.type === 'ok') return { x, y, later: narrativeLater, verdict: v2, extra: [m2.meta] };
    return { x, y, later: narrativeLater, verdict: v1, extra: [m1.meta] };
  }

  /** e가 d보다 뒤로 강제되는지(“d 다음에 e”). 강제되면 그 근거 충돌, 아니면 null. */
  forcedAfter(e: string, d: string, meta: ConstraintMeta): Exclude<Verdict, { type: 'ok' }> | null {
    if (!this.consistent || !this.query || !this.events.has(e) || !this.events.has(d) || e === d) return null;
    if (!this.query.forcedBefore(d, e)) return null;
    const v = this.testAdd([{ c: { key: meta.key, a: e, b: d, relation: 'before', lo: 0, hi: Infinity, approx: false, strict: true }, meta }]);
    return v && v.type !== 'ok' ? v : null;
  }

  /** 서술 순서 비교(음수면 a가 먼저). 위치를 모르면 0. */
  narrativeOrder(a: string, b: string): number {
    const pa = this.pos.get(a);
    const pb = this.pos.get(b);
    if (!pa || !pb) return 0;
    return pa.chapter - pb.chapter || pa.scene - pb.scene || pa.paragraph - pb.paragraph;
  }

  private computeCycles(): CycleResult[] {
    const strict: { key: string; from: string; to: string }[] = [];
    const same: { key: string; a: string; b: string }[] = [];
    for (const c of this.base.constraints) {
      if (c.relation === 'before' || c.relation === 'overlaps') strict.push({ key: c.key, from: c.a, to: c.b });
      else if (c.relation === 'same-time') same.push({ key: c.key, a: c.a, b: c.b });
    }
    return findOrderCycles(strict, same).map((cycle) => {
      const metas = [...cycle.edgeKeys, ...cycle.sameTimeKeys].map((k) => this.metas.get(k)!).filter(Boolean);
      const statuses = metas.flatMap((m) => m.statuses);
      const chainLines = metas.map((m) => `· ${m.label}`);
      const chain = `${chainLines.join('\n')}\n이 순서를 따라가면 처음 사건으로 되돌아와요.`;
      const conflict = this.conflictInfo(metas, 0);
      conflict.chain = chain;
      const verdict: CycleResult['verdict'] = statuses.includes('recheck')
        ? { type: 'recheck', conflict }
        : { type: 'finding', severity: statuses.every((s) => s === 'confirmed') ? '오류' : '의심', conflict };
      return { cycle, constraints: metas, verdict, chain };
    });
  }

  // ───────────── 설정 템플릿 ─────────────

  private settingMeta(key: string, facts: FactObs[], label: string, approx = false): ConstraintMeta {
    return {
      key,
      kind: 'setting',
      obsIds: facts.map((f) => f.id),
      statuses: facts.map((f) => f.status),
      approx,
      evidence: dedupeLocs(facts.flatMap((f) => f.evidence)),
      label,
    };
  }

  /** 장소 간 이동 하한 그래프(T1). 설정 사실 `이동:<도착>` = 표현. */
  routes(): Map<string, { to: string; lo: number; fact: FactObs; mode?: string }[]> {
    const out = new Map<string, { to: string; lo: number; fact: FactObs; mode?: string }[]>();
    for (const f of this.input.facts) {
      if (f.status === 'rejected') continue;
      const m = f.predicate.match(/^(?:이동|경로)\s*[:：]\s*(.+)$/);
      if (!m) continue;
      const range = expressionRange(f.value);
      if (!range) continue;
      const from = this.input.resolve(f.subject) ?? norm(f.subject);
      const to = this.input.resolve(m[1]!) ?? norm(m[1]!);
      const mode = f.value.match(/^\s*(\S+?)(?:으로|로)\s/)?.[1];
      for (const [s, t] of [[from, to], [to, from]] as const) {
        if (!out.has(s)) out.set(s, []);
        out.get(s)!.push({ to: t, lo: range.lo, fact: f, ...(mode ? { mode } : {}) });
      }
    }
    return out;
  }

  /** 두 장소 사이 최소 이동 시간(가장 빠른 수단, 여러 구간 합). */
  shortestRoute(from: string, to: string, routes = this.routes()): { lo: number; facts: FactObs[] } | null {
    if (from === to) return { lo: 0, facts: [] };
    const dist = new Map<string, number>([[from, 0]]);
    const via = new Map<string, { prev: string; fact: FactObs }>();
    const done = new Set<string>();
    for (;;) {
      let u: string | undefined;
      let best = Infinity;
      for (const [k, v] of dist) if (!done.has(k) && v < best) {
        best = v;
        u = k;
      }
      if (u === undefined) return null;
      if (u === to) break;
      done.add(u);
      for (const r of routes.get(u) ?? []) {
        const nd = best + r.lo;
        if (nd < (dist.get(r.to) ?? Infinity)) {
          dist.set(r.to, nd);
          via.set(r.to, { prev: u, fact: r.fact });
        }
      }
    }
    const facts: FactObs[] = [];
    let cur = to;
    while (cur !== from) {
      const v = via.get(cur)!;
      facts.unshift(v.fact);
      cur = v.prev;
    }
    return { lo: dist.get(to)!, facts };
  }

  /** 인물별 등장 사건(장소 있음). */
  appearances(entityId: string): { placed: EventObs[]; unplaced: number } {
    const placed: EventObs[] = [];
    let unplaced = 0;
    for (const e of this.events.values()) {
      if (!this.participants(e).includes(entityId)) continue;
      if (this.place(e)) placed.push(e);
      else unplaced++;
    }
    placed.sort((a, b) => this.narrativeOrder(a.id, b.id) || (a.id < b.id ? -1 : 1));
    return { placed, unplaced };
  }

  /** timeline.co-presence / item.duplicate-location: 같은 때 다른 곳. */
  coPresence(entityId: string): { results: PairResult[]; unplaced: number; budgetHit: boolean } {
    const { placed, unplaced } = this.appearances(entityId);
    const results: PairResult[] = [];
    let pairs = 0;
    let budgetHit = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const x = placed[i]!;
        const y = placed[j]!;
        if (this.place(x) === this.place(y)) continue;
        if (++pairs > MAX_PAIRS_PER_ENTITY) {
          budgetHit = true;
          continue;
        }
        const r = this.twoWay(x.id, y.id, 0, (from, to) => ({
          key: `copresence:${entityId}:${from}>${to}`,
          kind: 'setting',
          obsIds: [],
          statuses: [],
          approx: false,
          evidence: [],
          label: `같은 인물은 같은 때 두 곳에 있을 수 없어요(${this.events.get(from)!.label} → ${this.events.get(to)!.label})`,
        }));
        if (r && r.verdict.type !== 'ok') results.push(r);
      }
    }
    return { results, unplaced, budgetHit };
  }

  /** T1 이동. 인물마다 다른 장소의 두 사건에 이동 하한을 더해 본다. */
  travel(characters: string[]): {
    results: (PairResult & { entity: string; facts: FactObs[] })[];
    missing: { entity: string; x: string; y: string; later: string; from: string; to: string }[];
    checkedLater: Set<string>;
    budgetHit: string[];
  } {
    const routes = this.routes();
    const results: (PairResult & { entity: string; facts: FactObs[] })[] = [];
    const missing: { entity: string; x: string; y: string; later: string; from: string; to: string }[] = [];
    const checkedLater = new Set<string>();
    const budgetHit: string[] = [];
    if (!this.query) return { results, missing, checkedLater, budgetHit };
    for (const ent of characters) {
      const { placed } = this.appearances(ent);
      let pairs = 0;
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const x = placed[i]!;
          const y = placed[j]!;
          const px = this.place(x)!;
          const py = this.place(y)!;
          if (px === py) continue;
          const later = this.query.forcedBefore(y.id, x.id) ? x.id : y.id;
          if (++pairs > MAX_PAIRS_PER_ENTITY) {
            budgetHit.push(later);
            continue;
          }
          checkedLater.add(later);
          // 같은 때 두 곳이면 co-presence가 맡는다
          const zero = this.twoWay(x.id, y.id, 0, (from, to) => ({ key: `tp0:${ent}:${from}>${to}`, kind: 'setting', obsIds: [], statuses: [], approx: false, evidence: [], label: '' }));
          if (zero && zero.verdict.type !== 'ok') continue;
          const route = this.shortestRoute(px, py, routes);
          if (!route) {
            missing.push({ entity: ent, x: x.id, y: y.id, later, from: x.place!, to: y.place! });
            continue;
          }
          if (route.lo <= 0) continue;
          const routeLabel = route.facts.map((f) => `설정: “${f.evidence[0]?.quote ?? f.value}”`).join(' · ');
          const r = this.twoWay(x.id, y.id, route.lo, (from, to) =>
            this.settingMeta(`travel:${ent}:${from}>${to}`, route.facts, `${routeLabel} (${this.events.get(from)!.place} → ${this.events.get(to)!.place} 최소 ${formatMinutes(route.lo)})`),
          );
          if (r && r.verdict.type !== 'ok') results.push({ ...r, entity: ent, facts: route.facts });
        }
      }
    }
    return { results, missing, checkedLater, budgetHit };
  }

  /** 규칙 사용 사건: 참여자에 규칙 엔티티가 있는 사건. */
  ruleUses(): { event: EventObs; rule: string; users: string[] }[] {
    const out: { event: EventObs; rule: string; users: string[] }[] = [];
    for (const e of this.events.values()) {
      const parts = this.participants(e);
      for (const p of parts) {
        if (this.input.entityType(p) !== 'rule') continue;
        out.push({ event: e, rule: p, users: parts.filter((x) => this.input.entityType(x) === 'character') });
      }
    }
    return out;
  }

  /** T2 주기. 규칙 사실 `주기|재사용 간격` = 표현. */
  cooldown(): { results: (PairResult & { rule: string; user: string })[]; scenesWithCooldown: Set<string> } {
    const cd = new Map<string, { lo: number; facts: FactObs[] }>();
    for (const f of this.input.facts) {
      if (f.status === 'rejected' || !/^(?:주기|재사용\s*간격|재사용|다시\s*쓰려면)$/.test(f.predicate.trim())) continue;
      const r = expressionRange(f.value);
      const rule = this.input.resolve(f.subject) ?? norm(f.subject);
      if (r && r.lo > 0) cd.set(rule, { lo: r.lo, facts: [f] });
    }
    const results: (PairResult & { rule: string; user: string })[] = [];
    const scenesWithCooldown = new Set<string>();
    const uses = this.ruleUses().filter((u) => cd.has(u.rule));
    for (const u of uses) {
      const s = this.sceneOf(u.event.id);
      if (s) scenesWithCooldown.add(s);
    }
    const byKey = new Map<string, EventObs[]>();
    for (const u of uses) for (const user of u.users) {
      const k = `${u.rule}\u0000${user}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k)!.push(u.event);
    }
    for (const [k, evs] of byKey) {
      const [rule, user] = k.split('\u0000') as [string, string];
      const c = cd.get(rule)!;
      for (let i = 0; i < evs.length; i++) for (let j = i + 1; j < evs.length; j++) {
        const r = this.twoWay(evs[i]!.id, evs[j]!.id, c.lo, (from, to) =>
          this.settingMeta(`cooldown:${rule}:${user}:${from}>${to}`, c.facts, `설정: “${c.facts[0]!.evidence[0]?.quote ?? c.facts[0]!.value}” (다시 쓰려면 최소 ${formatMinutes(c.lo)})`),
        );
        if (r && r.verdict.type !== 'ok') results.push({ ...r, rule, user });
      }
    }
    return { results, scenesWithCooldown };
  }

  /** T3 과정 기간. 사실 `…기간` + validFrom(시작 사건)·validTo(끝 사건). */
  processDuration(): { endEvent: string; fact: FactObs; verdict: Verdict | null }[] {
    const out: { endEvent: string; fact: FactObs; verdict: Verdict | null }[] = [];
    for (const f of this.input.facts) {
      if (f.status === 'rejected' || !/기간$/.test(f.predicate.trim()) || !f.validFrom || !f.validTo) continue;
      const a = this.eventRef(f.validFrom);
      const b = this.eventRef(f.validTo);
      const r = expressionRange(f.value);
      if (!a || !b || !r) continue;
      const meta = this.settingMeta(`process:${f.id}`, [f], `설정: “${f.evidence[0]?.quote ?? f.value}” (${f.predicate} 최소 ${formatMinutes(r.lo)})`);
      out.push({ endEvent: b, fact: f, verdict: this.testAdd([{ c: { key: meta.key, a, b, relation: 'before', lo: r.lo, hi: Infinity, approx: false }, meta }]) });
    }
    return out;
  }

  /** 출생 노드: 이름이 ‘출생’으로 시작하는 사건(참여자 = 그 인물). */
  birthOf(entityId: string): EventObs | undefined {
    for (const e of this.events.values()) {
      if (/^출생/.test(e.label.trim()) && this.participants(e).includes(entityId)) return e;
    }
    return undefined;
  }

  /** T4 나이·수명. 출생 노드가 없으면 undefined(해당 없음). */
  ageLifespan(entityId: string): { verdict: Verdict | null } | undefined {
    const birth = this.birthOf(entityId);
    if (!birth) return undefined;
    const extra: { c: NetConstraint; meta: ConstraintMeta }[] = [];
    for (const f of this.input.facts) {
      if (f.status === 'rejected') continue;
      if ((this.input.resolve(f.subject) ?? norm(f.subject)) !== entityId) continue;
      const pred = f.predicate.trim();
      if (pred === '나이' && f.validFrom) {
        const ev = this.eventRef(f.validFrom);
        const n = parseAge(f.value);
        if (!ev || n === null || ev === birth.id) continue;
        const meta = this.settingMeta(`age:${f.id}`, [f], `${f.subject} 나이 “${f.evidence[0]?.quote ?? f.value}”`);
        extra.push({ c: { key: meta.key, a: birth.id, b: ev, relation: 'before', lo: n * MINUTES.년 * 0.9, hi: (n + 1) * MINUTES.년 * 1.1, approx: false }, meta });
      } else if (pred === '수명') {
        const n = parseAge(f.value);
        if (n === null) continue;
        for (const e of this.events.values()) {
          if (e.id === birth.id || !this.participants(e).includes(entityId)) continue;
          const meta = withEvents(this.settingMeta(`life:${f.id}:${e.id}`, [f], `수명 “${f.evidence[0]?.quote ?? f.value}” (${e.label})`), [e]);
          extra.push({ c: { key: meta.key, a: birth.id, b: e.id, relation: 'before', lo: 0, hi: (n + 1) * MINUTES.년 * 1.1, approx: false }, meta });
        }
      }
    }
    if (extra.length === 0) return { verdict: this.consistent ? { type: 'ok' } : null };
    return { verdict: this.testAdd(extra) };
  }

  /** T5 인과. 사실 subject=결과 사건, predicate=‘선행 조건’, value=선행 사건(id 또는 이름). */
  causalPrereq(): { event: string; fact: FactObs; prereq?: string; verdict: Verdict | null }[] {
    const out: { event: string; fact: FactObs; prereq?: string; verdict: Verdict | null }[] = [];
    for (const f of this.input.facts) {
      if (f.status === 'rejected' || f.predicate.trim() !== '선행 조건') continue;
      const b = this.eventRef(f.subject);
      if (!b) continue;
      const a = this.eventRef(f.value);
      if (!a) {
        out.push({ event: b, fact: f, verdict: null });
        continue;
      }
      const meta = this.settingMeta(`causal:${f.id}`, [f], `설정: “${f.evidence[0]?.quote ?? f.value}” (${this.events.get(a)!.label}이 먼저여야 해요)`);
      out.push({ event: b, fact: f, prereq: a, verdict: this.testAdd([{ c: { key: meta.key, a, b, relation: 'before', lo: 0, hi: Infinity, approx: false, strict: true }, meta }]) });
    }
    return out;
  }

  /** 사망 사실: subject=인물, predicate=‘상태’, value에 사망·죽음·전사, validFrom=사망 사건. */
  deaths(): { entity: string; fact: FactObs; event: string }[] {
    const out: { entity: string; fact: FactObs; event: string }[] = [];
    for (const f of this.input.facts) {
      if (f.status === 'rejected' || f.predicate.trim() !== '상태' || !/사망|죽음|전사|숨졌|죽었/.test(f.value) || !f.validFrom) continue;
      const ev = this.eventRef(f.validFrom);
      if (!ev) continue;
      out.push({ entity: this.input.resolve(f.subject) ?? norm(f.subject), fact: f, event: ev });
    }
    return out;
  }

  /**
   * 사건 하나가 회상 표지를 가졌는지(원문 표지, 확정된 ‘회상’ 사실, 선택지로 답한 질문).
   * 'unclear'는 답이 선택지가 아니라 글로만 적혀 뜻을 정할 수 없는 경우(되물어야 함).
   */
  flashbackState(e: EventObs): 'marked' | 'present' | 'pending' | 'unclear' | 'unmarked' {
    if (hasFlashbackMarker(this.input.eventText(e))) return 'marked';
    const fact = flashbackFactState(e, this.input.facts, (r) => this.eventRef(r));
    if (fact) return fact === 'flashback' ? 'marked' : 'present';
    const loc = manuscriptLoc(e);
    if (!loc) return 'unmarked';
    const a = flashbackAnswerState(this.input.answer('flashback', loc));
    if (!a) return 'unmarked';
    return a === 'flashback' ? 'marked' : a;
  }

  /**
   * T6 생사 + 회상 표지(§4(d)): 사망 뒤로 강제된 같은 인물의 행동.
   * 표지가 없으면 먼저 flashback 질문을 낸다. ‘현재’라고 답했으면 death-then-act 판정.
   */
  deathThenAct(): { entity: string; death: FactObs; act: EventObs; verdict: Exclude<Verdict, { type: 'ok' }>; flashback: ReturnType<OrderGate['flashbackState']> }[] {
    const out: { entity: string; death: FactObs; act: EventObs; verdict: Exclude<Verdict, { type: 'ok' }>; flashback: ReturnType<OrderGate['flashbackState']> }[] = [];
    for (const d of this.deaths()) {
      for (const e of this.events.values()) {
        if (e.id === d.event || !this.participants(e).includes(d.entity)) continue;
        const meta = withEvents(this.settingMeta(`death:${d.fact.id}:${e.id}`, [d.fact], `설정: “${d.fact.evidence[0]?.quote ?? d.fact.value}” (이 뒤로는 행동할 수 없어요)`), [e]);
        const v = this.forcedAfter(e.id, d.event, meta);
        if (!v) continue;
        out.push({ entity: d.entity, death: d.fact, act: e, verdict: v, flashback: this.flashbackState(e) });
      }
    }
    return out;
  }

  /** §4(d) 서술·작중 순서 역전: 작중으로 b가 a보다 앞인데 서술은 a가 먼저. b에 표지가 없으면 질문. */
  reversals(): { early: EventObs; late: EventObs; flashback: ReturnType<OrderGate['flashbackState']> }[] {
    const out: { early: EventObs; late: EventObs; flashback: ReturnType<OrderGate['flashbackState']> }[] = [];
    if (!this.query) return out;
    const evs = [...this.events.values()].filter((e) => this.pos.has(e.id));
    for (const a of evs) for (const b of evs) {
      if (a.id === b.id || this.narrativeOrder(a.id, b.id) >= 0) continue;
      if (!this.query.forcedBefore(b.id, a.id)) continue;
      // b(나중에 서술, 작중으로 먼저)가 회상 장면이어야 한다
      out.push({ early: a, late: b, flashback: this.flashbackState(b) });
    }
    return out;
  }

  /** T7 지식: 같은 정보를 쓰는 사건은 습득 뒤여야 한다. 사실 subject=사용 사건, predicate=‘사용 지식’, value=지식(문장 또는 id). */
  knowledgeUse(): { knowledge: KnowledgeObs; use: EventObs; useFact: FactObs; verdict: Verdict | null }[] {
    const out: { knowledge: KnowledgeObs; use: EventObs; useFact: FactObs; verdict: Verdict | null }[] = [];
    for (const k of this.input.knowledge) {
      if (k.status === 'rejected' || !k.learnedAt || k.who === 'reader') continue;
      const learn = this.eventRef(k.learnedAt);
      if (!learn) continue;
      const who = this.input.resolve(k.who) ?? norm(k.who);
      for (const f of this.input.facts) {
        if (f.status === 'rejected' || f.predicate.trim() !== '사용 지식') continue;
        if (norm(f.value) !== norm(k.fact) && f.value.trim() !== k.id) continue;
        const use = this.eventRef(f.subject);
        if (!use || use === learn) continue;
        const ev = this.events.get(use)!;
        if (!this.participants(ev).includes(who)) continue;
        const kMeta: ConstraintMeta = {
          key: `know:${k.id}:${use}`,
          kind: 'setting',
          obsIds: [k.id, f.id, ev.id],
          statuses: [k.status, f.status, ev.status],
          approx: false,
          evidence: dedupeLocs([k.learnedIn, ...f.evidence]),
          label: `“${k.learnedIn.quote}”(${k.learnedIn.chapter ?? '?'}화)에서 처음 알게 된 것을 “${f.evidence[0]?.quote ?? ''}”에서 써요`,
        };
        out.push({ knowledge: k, use: ev, useFact: f, verdict: this.testAdd([{ c: { key: kMeta.key, a: learn, b: use, relation: 'before', lo: 0, hi: Infinity, approx: false, strict: true }, meta: kMeta }]) });
      }
    }
    return out;
  }

  /** knowledge.relearn: 사실 subject=인물, predicate=‘앎’, value=지식, validFrom=이미 아는 사건이 습득보다 앞으로 강제됨. */
  relearn(): { knowledge: KnowledgeObs; fact: FactObs; verdict: Exclude<Verdict, { type: 'ok' }> }[] {
    const out: { knowledge: KnowledgeObs; fact: FactObs; verdict: Exclude<Verdict, { type: 'ok' }> }[] = [];
    for (const k of this.input.knowledge) {
      if (k.status === 'rejected' || !k.learnedAt) continue;
      const learn = this.eventRef(k.learnedAt);
      if (!learn) continue;
      const who = this.input.resolve(k.who) ?? norm(k.who);
      for (const f of this.input.facts) {
        if (f.status === 'rejected' || f.predicate.trim() !== '앎' || !f.validFrom) continue;
        if ((this.input.resolve(f.subject) ?? norm(f.subject)) !== who) continue;
        if (norm(f.value) !== norm(k.fact) && f.value.trim() !== k.id) continue;
        const known = this.eventRef(f.validFrom);
        if (!known) continue;
        const meta: ConstraintMeta = {
          key: `relearn:${k.id}:${f.id}`, kind: 'setting', obsIds: [k.id, f.id], statuses: [k.status, f.status], approx: false,
          evidence: dedupeLocs([...f.evidence, k.learnedIn]), label: `이미 알고 있던 “${f.evidence[0]?.quote ?? f.value}”`,
        };
        // 습득 사건이 ‘이미 앎’ 사건보다 뒤로 강제되면 다시 알게 되는 반응
        const v = this.forcedAfter(learn, known, meta);
        if (v) out.push({ knowledge: k, fact: f, verdict: v });
      }
    }
    return out;
  }
}

// ───────────── 도움 함수 ─────────────

export function expressionRange(expr: string): Range | null {
  const n = normalizeExpression(expr);
  if (!n || n.kind !== 'gap') return null;
  return gapToRange(n.gap);
}

/** 원문 제약 → 계산 제약. 표현 사전이 있으면 제출된 수치보다 우선한다. */
export function toNetConstraint(c: OrderConstraintObs): NetConstraint {
  let a = c.a;
  let b = c.b;
  const relation: NetConstraint['relation'] = c.relation === 'after' ? 'before' : c.relation;
  if (c.relation === 'after') [a, b] = [b, a];
  const normd = c.expression ? normalizeExpression(c.expression) : null;
  let range: Range;
  if (relation === 'same-time') {
    const delta = normd?.kind === 'same-time' ? normd.deltaMin : c.gap ? gapToRange(c.gap, { fromModel: true }).hi : 0;
    range = { lo: 0, hi: Number.isFinite(delta) ? delta : 0, approx: false };
  } else if (normd?.kind === 'gap') range = gapToRange(normd.gap);
  else if (normd?.kind === 'no-gap' && !c.gap) range = { lo: 0, hi: Infinity, approx: false };
  else range = gapToRange(c.gap, { fromModel: true });
  return { key: c.id, a, b, relation, lo: range.lo, hi: range.hi, approx: range.approx };
}

function textLabel(c: OrderConstraintObs, events: Map<string, EventObs>): string {
  const ch = c.source.chapter ? `${c.source.chapter}화 ` : '';
  const ea = events.get(c.a)?.label ?? c.a;
  const eb = events.get(c.b)?.label ?? c.b;
  const rel = { before: '→', after: '←', 'same-time': '=', overlaps: '⋈', during: '⊂' }[c.relation];
  return `${ch}“${c.source.quote}” (${ea} ${rel} ${eb}${c.expression ? `, ‘${c.expression}’` : ''})`;
}

function locPos(l: Locator | undefined): PosInfo | undefined {
  if (!l || l.chapter === undefined) return undefined;
  return { chapter: l.chapter, scene: l.scene ?? 1, paragraph: l.paragraph ?? 0 };
}

export function manuscriptLoc(e: EventObs): Locator | undefined {
  return e.evidence.find((l) => l.chapter !== undefined) ?? undefined;
}

export function eventPos(e: EventObs): PosInfo | undefined {
  const l = manuscriptLoc(e);
  if (l) return { chapter: l.chapter!, scene: e.scene ?? l.scene ?? 1, paragraph: l.paragraph ?? 0 };
  if (e.chapter !== undefined) return { chapter: e.chapter, scene: e.scene ?? 1, paragraph: 0 };
  return undefined;
}

/** 판정 근거에 사건 관찰(등장·장소 기록)을 더한다. 후보 사건이 끼면 오류가 아니라 의심이 된다. */
export function withEvents(meta: ConstraintMeta, events: EventObs[]): ConstraintMeta {
  const add = events.filter((e) => !meta.obsIds.includes(e.id));
  return { ...meta, obsIds: [...meta.obsIds, ...add.map((e) => e.id)], statuses: [...meta.statuses, ...add.map((e) => e.status)] };
}

export function dedupeLocs(locs: Locator[]): Locator[] {
  const seen = new Set<string>();
  const out: Locator[] = [];
  for (const l of locs) {
    const k = `${l.doc}|${l.charStart}|${l.charEnd}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}
