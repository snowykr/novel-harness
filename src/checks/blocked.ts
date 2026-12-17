/**
 * 미확정 설정에 막힌 지적: `의심` 지적 가운데 근거 관찰(refs)에 미확정 후보가 끼어 판정을 못 정한 것.
 * 확정하면 기본 등급(baseSeverity)으로 바뀔 수 있으므로, 확정 후보를 보여 줄 때 영향 큰 순으로 먼저 낸다(novel-confirm).
 */
import type { CurrentIndex, Finding, Observation } from '../core/types.js';

const WEIGHT: Record<string, number> = { 오류: 3, 주의: 2, 참고: 1 };

export interface BlockedFinding {
  finding: Finding;
  /** 확정되면 붙을 등급. */
  ifConfirmed: '오류' | '주의' | '참고';
  /** 판정을 막는 미확정 관찰(refs 순). */
  blockers: Observation[];
}

export interface BlockerImpact {
  observation: Observation;
  /** 이 관찰이 막고 있는 지적. */
  findings: BlockedFinding[];
  /** 막힌 지적 등급 가중 합(오류 3 · 주의 2 · 참고 1). */
  score: number;
}

export function blockedByUnconfirmed(findings: Finding[], index: Pick<CurrentIndex, 'observations'>): { findings: BlockedFinding[]; blockers: BlockerImpact[] } {
  const byId = new Map(index.observations.map((o) => [o.id, o] as const));
  const blocked: BlockedFinding[] = [];
  for (const f of findings) {
    if (f.severity !== '의심') continue;
    const blockers = [...new Set(f.refs)].map((r) => byId.get(r)).filter((o): o is Observation => !!o && o.status === 'candidate');
    if (blockers.length === 0) continue;
    blocked.push({ finding: f, ifConfirmed: f.baseSeverity ?? '참고', blockers });
  }
  blocked.sort(
    (a, b) =>
      WEIGHT[b.ifConfirmed]! - WEIGHT[a.ifConfirmed]! ||
      a.blockers.length - b.blockers.length ||
      (a.finding.chapter ?? 1e6) - (b.finding.chapter ?? 1e6) ||
      a.finding.id.localeCompare(b.finding.id),
  );
  const impact = new Map<string, BlockerImpact>();
  for (const bf of blocked) {
    for (const o of bf.blockers) {
      const cur = impact.get(o.id) ?? { observation: o, findings: [], score: 0 };
      cur.findings.push(bf);
      cur.score += WEIGHT[bf.ifConfirmed]!;
      impact.set(o.id, cur);
    }
  }
  // 가장 무거운 지적을 막는 관찰부터(같은 지적의 사건·사실이 함께 나오게), 그 안에서는 여러 지적을 푸는 것 먼저.
  const firstIndex = (x: BlockerImpact) => blocked.indexOf(x.findings[0]!);
  const blockers = [...impact.values()].sort((a, b) => firstIndex(a) - firstIndex(b) || b.score - a.score || a.observation.id.localeCompare(b.observation.id));
  return { findings: blocked, blockers };
}
