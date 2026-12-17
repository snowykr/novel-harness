/**
 * 단순 시간 제약망(STN). relative-order-gate §2.3·§4(b).
 * 사건 e마다 시점 변수 e⁻(시작)·e⁺(끝). 간선 (u→v, w)는 v − u ≤ w.
 * 음의 순환 = 모순. 가상 원점 Bellman–Ford로 찾고, 순환에 든 제약이 최소 충돌 집합이다.
 */

export type Relation = 'before' | 'same-time' | 'overlaps' | 'during';

/** 계산용 제약(분 단위). after는 before로 뒤집어 넣는다. */
export interface NetConstraint {
  /** 제약 식별자(관찰 id나 템플릿 id). */
  key: string;
  a: string;
  b: string;
  relation: Relation;
  /** before: b⁻ − a⁺ 범위. 그 밖: b⁻ − a⁻ 범위(same-time은 |a⁻ − b⁻| ≤ hi). */
  lo: number;
  hi: number;
  approx: boolean;
  /** 엄격 선행(ε=1분). 선행 조건 템플릿(T5~T7)에서 쓴다. */
  strict?: boolean;
}

export interface Edge {
  from: number;
  to: number;
  w: number;
  /** 제약 번호, 사건 자체 길이 제약이면 -1. */
  c: number;
}

export type BfResult = { ok: true; potential: Float64Array } | { ok: false; cycle: Edge[]; weight: number };

const EPS = 1;

export class Network {
  readonly events: string[];
  readonly index: Map<string, number>;
  readonly constraints: NetConstraint[];

  constructor(events: Iterable<string>, constraints: NetConstraint[] = []) {
    this.events = [...new Set(events)].sort();
    this.index = new Map(this.events.map((e, i) => [e, i]));
    this.constraints = constraints.filter((c) => this.index.has(c.a) && this.index.has(c.b));
  }

  start(e: string): number {
    return 2 * this.index.get(e)!;
  }

  end(e: string): number {
    return 2 * this.index.get(e)! + 1;
  }

  get size(): number {
    return this.events.length * 2;
  }

  with(extra: NetConstraint[]): Network {
    return new Network(this.events, [...this.constraints, ...extra]);
  }

  without(keys: Set<string>): Network {
    return new Network(this.events, this.constraints.filter((c) => !keys.has(c.key)));
  }

  /** 간선 목록. widen>1이면 approx 제약의 범위를 [lo/widen, hi*widen]으로 넓힌다. */
  edges(widen = 1): Edge[] {
    const out: Edge[] = [];
    for (let i = 0; i < this.events.length; i++) out.push({ from: 2 * i + 1, to: 2 * i, w: 0, c: -1 });
    this.constraints.forEach((c, ci) => {
      const lo = c.approx && widen > 1 ? c.lo / widen : c.lo;
      const hi = c.approx && widen > 1 ? c.hi * widen : c.hi;
      const add = (from: number, to: number, w: number) => {
        if (Number.isFinite(w)) out.push({ from, to, w, c: ci });
      };
      const aS = this.start(c.a);
      const aE = this.end(c.a);
      const bS = this.start(c.b);
      const bE = this.end(c.b);
      switch (c.relation) {
        case 'before': {
          const minGap = Math.max(lo, c.strict ? EPS : 0);
          add(bS, aE, -minGap); // a⁺ − b⁻ ≤ −lo
          add(aE, bS, hi); // b⁻ − a⁺ ≤ hi
          break;
        }
        case 'same-time':
          add(aS, bS, hi); // b⁻ − a⁻ ≤ δ
          add(bS, aS, hi); // a⁻ − b⁻ ≤ δ
          break;
        case 'overlaps':
          add(bS, aS, -Math.max(EPS, lo)); // a⁻ < b⁻
          add(aE, bS, -EPS); // b⁻ < a⁺
          add(bE, aE, -EPS); // a⁺ < b⁺
          add(aS, bS, hi);
          break;
        case 'during':
          // a가 b 안: b⁻ ≤ a⁻, a⁺ ≤ b⁺. gap은 a⁻ − b⁻.
          add(aS, bS, -lo); // b⁻ − a⁻ ≤ −lo
          add(bS, aS, hi); // a⁻ − b⁻ ≤ hi
          add(bE, aE, 0); // a⁺ − b⁺ ≤ 0
          break;
      }
    });
    return out;
  }

  /** 가상 원점 Bellman–Ford. 음의 순환이면 순환 간선과 가중치를 돌려준다. */
  bellmanFord(widen = 1): BfResult {
    const n = this.size;
    const edges = this.edges(widen);
    const dist = new Float64Array(n);
    const pred = new Int32Array(n).fill(-1);
    let last = -1;
    for (let iter = 0; iter < n + 1; iter++) {
      last = -1;
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei]!;
        const nd = dist[e.from]! + e.w;
        if (nd < dist[e.to]! - 1e-9) {
          dist[e.to] = nd;
          pred[e.to] = ei;
          last = e.to;
        }
      }
      if (last === -1) return { ok: true, potential: dist };
    }
    // 음의 순환: pred를 n번 따라가 순환 안의 정점을 잡는다.
    let v = last;
    for (let i = 0; i < n; i++) v = edges[pred[v]!]!.from;
    const cycle: Edge[] = [];
    let u = v;
    do {
      const e = edges[pred[u]!]!;
      cycle.push(e);
      u = e.from;
    } while (u !== v && cycle.length <= n);
    cycle.reverse();
    const weight = cycle.reduce((s, e) => s + e.w, 0);
    return { ok: false, cycle, weight };
  }

  /** 순환에 든 제약 번호(사건 길이 간선 제외, 중복 제거, 등장 순서). */
  cycleConstraints(cycle: Edge[]): NetConstraint[] {
    const seen = new Set<number>();
    const out: NetConstraint[] = [];
    for (const e of cycle) {
      if (e.c < 0 || seen.has(e.c)) continue;
      seen.add(e.c);
      out.push(this.constraints[e.c]!);
    }
    return out;
  }

  /** 모든 쌍 최단거리(Floyd–Warshall). 일관된 망에서만 부른다. d[u*n+v] = v − u의 상한. */
  distances(): Float64Array {
    const n = this.size;
    const d = new Float64Array(n * n).fill(Infinity);
    for (let i = 0; i < n; i++) d[i * n + i] = 0;
    for (const e of this.edges()) {
      const k = e.from * n + e.to;
      if (e.w < d[k]!) d[k] = e.w;
    }
    for (let k = 0; k < n; k++) {
      const kn = k * n;
      for (let i = 0; i < n; i++) {
        const dik = d[i * n + k]!;
        if (dik === Infinity) continue;
        const in_ = i * n;
        for (let j = 0; j < n; j++) {
          const v = dik + d[kn + j]!;
          if (v < d[in_ + j]!) d[in_ + j] = v;
        }
      }
    }
    return d;
  }
}

/** 일관된 망에서의 순서 질의. */
export class OrderQuery {
  private readonly d: Float64Array;
  private readonly n: number;

  constructor(readonly net: Network) {
    this.d = net.distances();
    this.n = net.size;
  }

  private dist(u: number, v: number): number {
    return this.d[u * this.n + v]!;
  }

  has(e: string): boolean {
    return this.net.index.has(e);
  }

  /** a가 b보다 앞(a⁺ ≤ b⁻)으로 강제되는가. 모르면 false. */
  forcedBefore(a: string, b: string): boolean {
    if (!this.has(a) || !this.has(b) || a === b) return false;
    return this.dist(this.net.start(b), this.net.end(a)) <= 0;
  }

  /** 두 사건 구간이 겹치도록 강제되는가. */
  forcedOverlap(a: string, b: string): boolean {
    if (!this.has(a) || !this.has(b) || a === b) return false;
    return this.dist(this.net.end(b), this.net.start(a)) <= 0 && this.dist(this.net.end(a), this.net.start(b)) <= 0;
  }

  /** b⁻ − a⁺의 상한(분). 정보가 없으면 Infinity. */
  maxGap(a: string, b: string): number {
    if (!this.has(a) || !this.has(b)) return Infinity;
    return this.dist(this.net.end(a), this.net.start(b));
  }

  comparable(a: string, b: string): boolean {
    return this.forcedBefore(a, b) || this.forcedBefore(b, a);
  }
}
