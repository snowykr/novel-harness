/**
 * timeline.order-cycle: same-time을 union-find로 병합 → Tarjan SCC → SCC 안에서 BFS로 최단 순환.
 * relative-order-gate §4.1, 수용 테스트 1·2.
 */

export interface StrictEdgeInput {
  key: string;
  /** 앞 사건. */
  from: string;
  /** 뒤 사건. */
  to: string;
}

export interface SameTimeInput {
  key: string;
  a: string;
  b: string;
}

export interface OrderCycle {
  /** 순환 순서대로의 사건(병합 대표). */
  events: string[];
  /** 순환을 이루는 엄격 제약 key(순서대로). */
  edgeKeys: string[];
  /** 순환이 지나는 병합 그룹을 만든 same-time 제약 key. */
  sameTimeKeys: string[];
}

class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x) ?? x;
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // 결정론: 사전순 작은 쪽을 대표로
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
  }
}

export function findOrderCycles(strict: StrictEdgeInput[], sameTime: SameTimeInput[]): OrderCycle[] {
  const uf = new UnionFind();
  for (const s of sameTime) uf.union(s.a, s.b);
  const adj = new Map<string, { to: string; key: string }[]>();
  const nodes = new Set<string>();
  for (const e of strict) {
    const f = uf.find(e.from);
    const t = uf.find(e.to);
    nodes.add(f);
    nodes.add(t);
    if (!adj.has(f)) adj.set(f, []);
    adj.get(f)!.push({ to: t, key: e.key });
  }
  for (const list of adj.values()) list.sort((x, y) => (x.to < y.to ? -1 : x.to > y.to ? 1 : x.key < y.key ? -1 : 1));
  const sorted = [...nodes].sort();

  // Tarjan SCC(재귀 대신 반복)
  let counter = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  for (const root of sorted) {
    if (idx.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    idx.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const edges = adj.get(top.v) ?? [];
      if (top.i < edges.length) {
        const w = edges[top.i]!.to;
        top.i++;
        if (!idx.has(w)) {
          idx.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        }
      } else {
        work.pop();
        if (work.length > 0) {
          const parent = work[work.length - 1]!.v;
          low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
        }
        if (low.get(top.v) === idx.get(top.v)) {
          const comp: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== top.v);
          sccs.push(comp.sort());
        }
      }
    }
  }

  const cycles: OrderCycle[] = [];
  for (const comp of sccs) {
    const inComp = new Set(comp);
    const selfLoop = comp.length === 1 ? (adj.get(comp[0]!) ?? []).find((e) => e.to === comp[0]) : undefined;
    if (comp.length < 2 && !selfLoop) continue;
    let best: { events: string[]; keys: string[] } | null = null;
    if (selfLoop) best = { events: [comp[0]!], keys: [selfLoop.key] };
    else {
      for (const start of comp) {
        const found = shortestCycleFrom(start, adj, inComp);
        if (found && (!best || found.keys.length < best.keys.length)) best = found;
      }
    }
    if (!best) continue;
    const groups = new Set(best.events);
    const sameTimeKeys = sameTime.filter((s) => groups.has(uf.find(s.a))).map((s) => s.key).sort();
    cycles.push({ events: best.events, edgeKeys: best.keys, sameTimeKeys });
  }
  return cycles;
}

function shortestCycleFrom(
  start: string,
  adj: Map<string, { to: string; key: string }[]>,
  inComp: Set<string>,
): { events: string[]; keys: string[] } | null {
  const prev = new Map<string, { from: string; key: string }>();
  const queue: string[] = [start];
  const seen = new Set<string>([start]);
  while (queue.length > 0) {
    const v = queue.shift()!;
    for (const e of adj.get(v) ?? []) {
      if (!inComp.has(e.to)) continue;
      if (e.to === start) {
        const events: string[] = [];
        const keys: string[] = [e.key];
        let cur = v;
        while (cur !== start) {
          events.push(cur);
          const p = prev.get(cur)!;
          keys.push(p.key);
          cur = p.from;
        }
        events.push(start);
        return { events: events.reverse(), keys: keys.reverse() };
      }
      if (!seen.has(e.to)) {
        seen.add(e.to);
        prev.set(e.to, { from: v, key: e.key });
        queue.push(e.to);
      }
    }
  }
  return null;
}
