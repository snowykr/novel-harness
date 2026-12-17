/** item.* 검사(소유 이력, 같은 때 두 곳, 파괴 뒤 재사용, 성질 위반). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, FactObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { manuscriptLoc, withEvents } from '../order/gate.js';
import { conditionViolations, factsOf } from './rule.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { empty, mapVerdict, merge, outcome } from './timeline.js';
import { checked, obsDeps, severityFor, skipped } from './util.js';

const OWNER_RE = /^(소유자|소유|주인|가진\s*사람)$/;

const ownerChain: CheckSpec = {
  id: 'item.owner-chain',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('item').map((it): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: it.id };
      const owners = factsOf(ctx, it.id).filter((f) => OWNER_RE.test(f.predicate.trim()));
      const deps = obsDeps(ctx, [it, ...owners]);
      const distinct = new Set(owners.map((o) => ctx.key(o.value)));
      if (distinct.size < 2) return checked(u, deps);
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      for (const o of owners) {
        if (o.validFrom && !gate.eventRef(o.validFrom)) {
          const sev = severityFor([o], '주의');
          if (sev) findings.push({ ...sev, title: `${it.name}${josa(it.name, '을/를')} 넘겨받은 장면이 없어요`, why: `${o.value}에게 넘어간 계기로 적힌 사건 ‘${o.validFrom}’${josa(o.validFrom, '을/를')} 찾지 못했어요.`, evidence: o.evidence, refs: [o.id] });
        }
      }
      const unanchored = owners.filter((o) => !o.validFrom);
      if (unanchored.length >= 2) {
        const loc = unanchored[1]!.evidence[0];
        questions.push({
          kind: 'intent',
          target: loc ? { locator: loc } : { entity: it.id },
          question: `${it.name}의 주인이 ${[...distinct].map((k) => ctx.label(k)).join(' → ')}${josa([...distinct].map((k) => ctx.label(k)).join(' → '), '으로/로')} 바뀌는데 넘겨준 장면이 없어요. 화면 밖에서 전달된 건가요?`,
          options: ['화면 밖 전달(그대로 둠)', '전달 장면을 쓸 예정', '실수예요'],
          reason: '소유 이력이 끊겨 있어요.',
          raisedBy: 'item.owner-chain',
          evidence: unanchored.flatMap((o) => o.evidence).slice(0, 6),
          answerForm: 'choice',
        });
      }
      return checked(u, deps, findings, questions);
    });
  },
};

const duplicateLocation: CheckSpec = {
  id: 'item.duplicate-location',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('item').map((it): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: it.id };
      const evs = [...gate.events.values()].filter((e) => gate.participants(e).includes(it.id));
      const deps = obsDeps(ctx, [it, ...evs]);
      if (evs.length < 2) return checked(u, deps);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const res = gate.coPresence(it.id);
      const m = empty();
      for (const r of res.results) {
        const x = gate.events.get(r.x)!;
        const y = gate.events.get(r.y)!;
        merge(m, mapVerdict(ctx, 'item.duplicate-location', r.verdict, {
          title: `${it.name}${josa(it.name, '이/가')} 같은 때 두 곳에 있어요`,
          lead: `${x.label}(${x.place})${josa(x.place ?? x.label, '과/와')} ${y.label}(${y.place})${josa(y.place ?? y.label, '이/가')} 같은 때로 묶여 있어요.`,
          at: manuscriptLoc(gate.events.get(r.later)!),
          evidence: [...x.evidence, ...y.evidence],
          refs: [it.id, x.id, y.id],
        }));
      }
      return outcome(u, deps, m, res.budgetHit ? 'budget' : undefined);
    });
  },
};

const DESTROYED_RE = /파괴|부서|깨졌|녹아|불타|잃어버|사라졌/;

const destroyedReuse: CheckSpec = {
  id: 'item.destroyed-reuse',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('item').map((it): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: it.id };
      const destroyed: FactObs[] = factsOf(ctx, it.id).filter((f) => f.predicate.trim() === '상태' && DESTROYED_RE.test(f.value) && f.validFrom);
      const deps = obsDeps(ctx, [it, ...destroyed]);
      if (destroyed.length === 0) return checked(u, deps);
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      let waiting = false;
      for (const d of destroyed) {
        const at = gate.eventRef(d.validFrom!);
        if (!at) continue;
        for (const e of gate.events.values()) {
          if (e.id === at || !gate.participants(e).includes(it.id)) continue;
          const v = gate.forcedAfter(e.id, at, withEvents({ key: `istate:${d.id}:${e.id}`, kind: 'setting', obsIds: [d.id], statuses: [d.status], approx: false, evidence: d.evidence, label: `“${d.evidence[0]?.quote ?? d.value}”` }, [e]));
          if (!v) continue;
          const fs = gate.flashbackState(e);
          if (fs === 'marked') continue;
          // 회상 질문에 답을 기다리거나 답의 뜻이 분명하지 않으면 판정하지 않는다
          if (fs === 'pending' || fs === 'unclear') {
            waiting = true;
            continue;
          }
          merge(m, mapVerdict(ctx, 'item.destroyed-reuse', v, {
            title: `${norm(d.value) ? `‘${d.value}’` : '파괴된'} ${it.name}${josa(it.name, '을/를')} 다시 써요`,
            lead: `“${d.evidence[0]?.quote ?? d.value}” 뒤인 ${e.label} 장면에 다시 나와요.`,
            at: manuscriptLoc(e),
            evidence: [...d.evidence, ...e.evidence],
            refs: [d.id, e.id],
            involved: [d, e],
          }));
        }
      }
      return outcome(u, deps, m, waiting ? 'answer-pending' : undefined);
    });
  },
};

const propertyViolation: CheckSpec = { id: 'item.property-violation', evaluate: (ctx) => conditionViolations(ctx, 'item.property-violation', 'item') };

export const ITEM_CHECKS: CheckSpec[] = [ownerChain, duplicateLocation, destroyedReuse, propertyViolation];
