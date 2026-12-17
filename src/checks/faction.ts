/** faction.* 검사(소속 충돌, 위계, 세력 관계 변화, 영토 사건[판]). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, FactObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import { changeUnsupported, overlapState, relationPairs } from './relation.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, obsDeps, pairId, severityFor, skipped, targetOf } from './util.js';

const HOSTILE_RE = /적대|원수|전쟁|숙적|적$/;

function hostileRelation(ctx: CheckContext, x: string, y: string) {
  return ctx.relations.find((r) => HOSTILE_RE.test(r.type) && pairId(ctx.key(r.a), ctx.key(r.b)) === pairId(x, y));
}

const membershipConflict: CheckSpec = {
  id: 'faction.membership-conflict',
  evaluate(ctx) {
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const mem = ctx.facts.filter((f) => f.predicate.trim() === '소속' && ctx.resolve(f.subject) === e.id);
      const deps = obsDeps(ctx, [e, ...mem]);
      if (mem.length < 2) return checked(u, deps);
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      let recheck = false;
      for (let i = 0; i < mem.length; i++) for (let j = i + 1; j < mem.length; j++) {
        const a = mem[i]!;
        const b = mem[j]!;
        const rel = hostileRelation(ctx, ctx.key(a.value), ctx.key(b.value));
        if (!rel) continue;
        const overlap = overlapState(ctx, a, b);
        if (overlap === 'disjoint') continue;
        if (overlap === 'unknown') {
          // 같은 때 둘 다 소속인지 순서로 정할 수 없으면 통과시키지 않고 물는다
          questions.push({
            kind: 'intent',
            target: targetOf(b.evidence[0] ?? a.evidence[0], e.id),
            question: `${e.name}${josa(e.name, '이/가')} ‘${a.value}’${josa(a.value, '과/와')} ‘${b.value}’에 속한 때는 서로 다른가요?`,
            options: ['다른 때예요(소속이 바뀐 계기를 적을게요)', '같은 때예요(이중첩자거나 하나를 고칠게요)'],
            reason: `두 세력은 “${rel.type}” 관계인데, 기록된 때만으로는 두 소속이 같은 때인지 알 수 없어요.`,
            raisedBy: 'faction.membership-conflict',
            evidence: [...a.evidence, ...b.evidence, ...rel.evidence].slice(0, 6),
            answerForm: 'choice',
          });
          continue;
        }
        const sev = severityFor([a, b, rel], '오류');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${e.name}${josa(e.name, '이/가')} 적대하는 두 세력에 동시에 속해요`,
          why: `‘${a.value}’${josa(a.value, '과/와')} ‘${b.value}’${josa(b.value, '은/는')} “${rel.type}” 관계인데 같은 때 둘 다 소속이에요. 이중첩자 설정이라면 설정집에 적어 주세요.`,
          evidence: [...a.evidence, ...b.evidence, ...rel.evidence],
          refs: [a.id, b.id, rel.id],
          fixOptions: ['소속이 바뀐 계기를 적기', '이중첩자라는 설정을 적기'],
        });
      }
      if (findings.length === 0 && questions.length > 0) return skipped(u, 'missing-input', deps, questions);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings, questions);
    });
  },
};

const hierarchy: CheckSpec = {
  id: 'faction.hierarchy',
  evaluate(ctx) {
    const superior = ctx.facts.filter((f) => /^(상관|윗사람|직속\s*상관)$/.test(f.predicate.trim()));
    // 지휘 계통 순환 찾기
    const adj = new Map<string, FactObs[]>();
    for (const f of superior) {
      const k = ctx.key(f.subject);
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k)!.push(f);
    }
    const cycleOf = (start: string): FactObs[] | null => {
      const path: FactObs[] = [];
      const seen = new Set<string>();
      let cur = start;
      while (adj.has(cur)) {
        const f = adj.get(cur)![0]!;
        path.push(f);
        cur = ctx.key(f.value);
        if (cur === start) return path;
        if (seen.has(cur)) return null;
        seen.add(cur);
      }
      return null;
    };
    return ctx.entitiesOf('faction').map((fac): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: fac.id };
      const heads = ctx.facts.filter((f) => /^(수장|우두머리|단장|두목)$/.test(f.predicate.trim()) && ctx.resolve(f.subject) === fac.id && !f.validFrom && !f.validTo);
      const members = new Set(ctx.facts.filter((f) => f.predicate.trim() === '소속' && ctx.resolve(f.value) === fac.id).map((f) => ctx.key(f.subject)));
      const findings: FindingDraft[] = [];
      let recheck = false;
      const distinct = [...new Map(heads.map((h) => [norm(h.value), h])).values()];
      if (distinct.length >= 2) {
        const sev = severityFor(distinct, '오류');
        if (!sev) recheck = true;
        else findings.push({ ...sev, title: `${fac.name}의 수장이 둘이에요`, why: `${distinct.map((h) => `‘${h.value}’`).join('와 ')}가 같은 때 수장으로 적혀 있어요.`, evidence: distinct.flatMap((h) => h.evidence), refs: distinct.map((h) => h.id) });
      }
      const usedSup: FactObs[] = [];
      for (const m of members) {
        const cyc = cycleOf(m);
        if (!cyc) continue;
        usedSup.push(...cyc);
        if (cyc.map((f) => ctx.key(f.subject)).sort()[0] !== m) continue; // 순환마다 한 번
        const sev = severityFor(cyc, '오류');
        if (!sev) recheck = true;
        else findings.push({ ...sev, title: `${fac.name}의 지휘 계통이 돌고 돌아요`, why: cyc.map((f) => `${ctx.label(f.subject)} → ${ctx.label(f.value)}`).join(', '), evidence: cyc.flatMap((f) => f.evidence), refs: cyc.map((f) => f.id) });
      }
      const deps = obsDeps(ctx, [fac, ...heads, ...usedSup]);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const stanceChange: CheckSpec = {
  id: 'faction.stance-change-unsupported',
  evaluate: (ctx) =>
    changeUnsupported(
      ctx,
      'faction.stance-change-unsupported',
      relationPairs(ctx, (r) => ctx.entityType(ctx.key(r.a)) === 'faction' && ctx.entityType(ctx.key(r.b)) === 'faction'),
    ),
};

const territoryEvent = judgmentCheck('faction.territory-event', (ctx) => {
  const gate = ctx.gate();
  const ruled = new Set(ctx.facts.filter((f) => /^(지배\s*세력|영주|차지한\s*세력)$/.test(f.predicate.trim())).map((f) => ctx.key(f.subject)));
  return ctx.scenes().map((s) => {
    const evs = [...gate.events.values()].filter((e) => gate.sceneOf(e.id) === s.key);
    const applies = evs.some((e) => {
      const p = gate.place(e);
      return p !== undefined && ruled.has(p);
    });
    return { unit: { type: 'scene' as const, id: s.key }, deps: { text: s.text, obs: obsDeps(ctx, evs) }, ...(applies ? {} : { notApplicable: 'no-ruled-territory' }) };
  });
});

export const FACTION_CHECKS: CheckSpec[] = [membershipConflict, hierarchy, stanceChange, territoryEvent];
