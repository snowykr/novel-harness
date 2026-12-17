/** character.* 검사(배타 속성, 상태 연속성, 동기 변화[판]). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, FactObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft } from './types.js';
import { checked, obsDeps, severityFor, skipped } from './util.js';

/** 한 인물에 값이 하나뿐인 속성(관찰 관례: predicate). 시간에 따라 바뀌는 값은 validFrom/validTo로 적는다. */
export const EXCLUSIVE_PREDICATE_RE = /^(?:(?:겉모습|외형)(?:\s*[:：].*)?|눈\s*색|눈동자\s*색?|머리\s*색|머리카락\s*색?|흉터(?:\s*위치)?|주\s*손|주로\s*쓰는\s*손|성별|키|출신|종족|혈액형)$/;
/** 풀리려면 계기가 필요한 상태. */
export const PERSISTENT_STATE_RE = /부상|실명|투옥|감금|마비|중독|저주|불구|기억\s*상실/;

export function factsAbout(ctx: CheckContext, entityId: string): FactObs[] {
  return ctx.facts.filter((f) => ctx.resolve(f.subject) === entityId);
}

const timeless = (f: FactObs) => !f.validFrom && !f.validTo;

const attributeExclusive: CheckSpec = {
  id: 'character.attribute-exclusive',
  evaluate(ctx) {
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const facts = factsAbout(ctx, e.id).filter((f) => EXCLUSIVE_PREDICATE_RE.test(f.predicate.trim()) && f.kind === '사실' && timeless(f));
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
        const a = facts[i]!;
        const b = facts[j]!;
        if (norm(a.predicate) !== norm(b.predicate) || norm(a.value) === norm(b.value)) continue;
        const sev = severityFor([a, b], '오류');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${e.name}의 ${a.predicate}${josa(a.predicate, '이/가')} 두 가지로 적혀 있어요`,
          why: `“${a.value}”${josa(a.value, '과/와')} “${b.value}”${josa(b.value, '은/는')} 함께 성립할 수 없어요.`,
          evidence: [...a.evidence, ...b.evidence],
          refs: [a.id, b.id],
          fixOptions: ['둘 중 맞는 쪽으로 문서를 고치기', '시기에 따라 바뀐 것이면 바뀐 계기를 적기'],
        });
      }
      const deps = obsDeps(ctx, [e, ...facts]);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const stateContinuity: CheckSpec = {
  id: 'character.state-continuity',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const states = factsAbout(ctx, e.id).filter((f) => f.predicate.trim() === '상태' && f.validFrom);
      const deps = obsDeps(ctx, [e, ...states]);
      const persistent = states.filter((f) => PERSISTENT_STATE_RE.test(f.value) && !f.validTo);
      if (persistent.length === 0) return checked(u, deps);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (const p of persistent) {
        const from = gate.eventRef(p.validFrom!);
        if (!from) continue;
        for (const s of states) {
          if (s === p || PERSISTENT_STATE_RE.test(s.value) && norm(s.value) === norm(p.value)) continue;
          const at = gate.eventRef(s.validFrom!);
          if (!at || !gate.query.forcedBefore(from, at)) continue;
          if (/사망|죽음/.test(s.value)) continue;
          const sev = severityFor([p, s], '주의');
          if (!sev) {
            recheck = true;
            continue;
          }
          findings.push({
            ...sev,
            title: `${e.name}의 ‘${p.value}’ 상태가 이유 없이 풀렸어요`,
            why: `“${p.evidence[0]?.quote ?? p.value}” 뒤에 회복 장면이나 끝난 계기 없이 “${s.evidence[0]?.quote ?? s.value}”${josa(s.evidence[0]?.quote ?? s.value, '이/가')} 나와요.`,
            evidence: [...p.evidence, ...s.evidence],
            refs: [p.id, s.id],
            fixOptions: ['회복·석방 장면이나 계기를 넣기', '화면 밖에서 회복했다면 한 줄 언급하기'],
          });
        }
      }
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const motivationShift = judgmentCheck('character.motivation-shift', (ctx) =>
  ctx.entitiesOf('character').map((e) => {
    const facts = factsAbout(ctx, e.id).filter((f) => /^(동기|원하는\s*것|두려워하는\s*것|목표)$/.test(f.predicate.trim()));
    const cards = ctx.cards.map((c) => [c.chapterNo, c.id]);
    return {
      unit: { type: 'entity' as const, id: e.id },
      deps: { obs: obsDeps(ctx, [e, ...facts]), cards },
      ...(facts.length === 0 ? { notApplicable: 'no-motivation-fact' } : {}),
    };
  }),
);

export const CHARACTER_CHECKS: CheckSpec[] = [attributeExclusive, stateContinuity, motivationShift];
