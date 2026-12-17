import { describe, expect, it } from 'vitest';
import { settingsGraph } from '../src/render/derive.js';

type VM = Parameters<typeof settingsGraph>[0];

function vmOf(chars: number, loners: number): VM {
  const entities = [
    ...Array.from({ length: chars }, (_, i) => ({ id: `C${i}`, name: `인물${i}`, type: 'character', status: 'candidate' })),
    ...Array.from({ length: loners }, (_, i) => ({ id: `P${i}`, name: `장소${i}`, type: i % 2 ? 'place' : 'faction', status: 'candidate' })),
  ];
  const relations = Array.from({ length: chars - 1 }, (_, i) => ({ id: `R${i}`, from: `C${i}`, to: `C${i + 1}`, label: '관계', kind: 'relation', status: 'candidate', directed: false }));
  return { entities, relations, issues: [], questions: [], promises: [] } as unknown as VM;
}

describe('설정 연결 배치', () => {
  it('연결 없는 점이 많아도 연결된 인물들이 한 줄로 겹치지 않는다(실제 작품 19점·인물 사슬 6)', () => {
    const g = settingsGraph(vmOf(6, 13));
    let min = Infinity;
    for (let i = 0; i < g.nodes.length; i++) {
      for (let j = i + 1; j < g.nodes.length; j++) {
        min = Math.min(min, Math.hypot(g.nodes[i]!.x - g.nodes[j]!.x, g.nodes[i]!.y - g.nodes[j]!.y));
      }
    }
    expect(min).toBeGreaterThan(70);
    const chars = g.nodes.filter((n) => n.type === 'character');
    const xs = chars.map((n) => n.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(100);
    expect(settingsGraph(vmOf(6, 13))).toEqual(g);
  });
});
