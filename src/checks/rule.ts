/** rule.* 검사(조건 위반, 대가, 적용 대상, 규칙끼리 상충, 제도[판]). 규칙 사용 = 사건 참여자에 규칙 엔티티. */
import { josa } from '../core/josa.js';
import type { CoverageUnit, EventObs, FactObs, Observation } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, dedupeLocators, na, obsDeps, severityFor, skipped } from './util.js';

const NONE_RE = /^\(?\s*(없음|없다|없어요|none)\s*\)?$/i;

export function factsOf(ctx: CheckContext, entityId: string): FactObs[] {
  return ctx.facts.filter((f) => ctx.resolve(f.subject) === entityId);
}

/** 사건에 붙은 사실(subject = 사건 id 또는 사건 이름). */
export function eventFacts(ctx: CheckContext, e: EventObs): FactObs[] {
  return ctx.facts.filter((f) => f.subject === e.id || norm(f.subject) === norm(e.label));
}

export interface Use {
  event: EventObs;
  /** 규칙·물건 엔티티 id. */
  target: string;
  users: string[];
  scene: string;
}

/** 장면별 사용(규칙 또는 물건이 사건 참여자에 있음). */
export function usesBy(ctx: CheckContext, type: 'rule' | 'item'): Use[] {
  return ctx.memoize(`uses:${type}`, () => {
    const gate = ctx.gate();
    const out: Use[] = [];
    for (const e of gate.events.values()) {
      const scene = gate.sceneOf(e.id);
      if (!scene) continue;
      const parts = gate.participants(e);
      for (const p of parts) {
        if (ctx.entityType(p) !== type) continue;
        out.push({ event: e, target: p, users: parts.filter((x) => ctx.entityType(x) === 'character'), scene });
      }
    }
    return out;
  });
}

/**
 * 조건 위반 공용(rule.condition-violation, item.property-violation).
 * 대상 사실 `조건:<항목>` = 필요한 값, 사건 사실 `<항목>` = 실제 값. 다르면 위반.
 * `예외` 사실: 값에 실제 값이 들어 있으면 허용, ‘없음’이면 예외 없음, 사실이 아예 없으면 의도 질문.
 */
export function conditionViolations(ctx: CheckContext, checkId: string, type: 'rule' | 'item'): CellOutcome[] {
  const uses = usesBy(ctx, type);
  return ctx.scenes().map((s): CellOutcome => {
    const u: CoverageUnit = { type: 'scene', id: s.key };
    const mine = uses.filter((x) => x.scene === s.key);
    const conds = (t: string) => factsOf(ctx, t).filter((f) => /^조건\s*[:：]/.test(f.predicate));
    if (mine.length === 0 || mine.every((m) => conds(m.target).length === 0)) {
      return na(u, type === 'rule' ? 'no-rule-use' : 'no-item-condition', { uses: mine.map((m) => [m.event.id, m.target]) });
    }
    const findings: FindingDraft[] = [];
    const questions: QuestionDraft[] = [];
    const used: Observation[] = [];
    let recheck = false;
    for (const m of mine) {
      const ent = ctx.entity(m.target)!;
      const exceptions = factsOf(ctx, m.target).filter((f) => f.predicate.trim() === '예외');
      used.push(m.event, ent, ...exceptions);
      for (const c of conds(m.target)) {
        used.push(c);
        const key = norm(c.predicate.replace(/^조건\s*[:：]\s*/, ''));
        for (const ef of eventFacts(ctx, m.event)) {
          if (norm(ef.predicate) !== key) continue;
          used.push(ef);
          if (norm(ef.value) === norm(c.value)) continue;
          if (exceptions.some((x) => !NONE_RE.test(x.value.trim()) && norm(x.value).includes(norm(ef.value)))) continue;
          const involved = [c, ef, m.event, ...exceptions];
          if (exceptions.length === 0) {
            const loc = ef.evidence[0] ?? m.event.evidence[0];
            questions.push({
              kind: 'intent',
              target: loc ? { locator: loc } : { entity: m.target },
              question: `‘${ent.name}’${josa(ent.name, '은/는')} ${c.value}에만 되는데, 이 장면은 ${ef.value}이에요. 정해 두지 않은 예외인가요?`,
              options: ['의도한 예외예요(설정에 적을게요)', '실수예요'],
              reason: '규칙의 예외가 정의되지 않은 채 조건 밖에서 쓰였어요.',
              raisedBy: checkId,
              evidence: dedupeLocators([...ef.evidence, ...c.evidence, ...m.event.evidence]).slice(0, 6),
              answerForm: 'choice',
            });
            continue;
          }
          const sev = severityFor(involved, '오류');
          if (!sev) {
            recheck = true;
            continue;
          }
          findings.push({
            ...sev,
            title: `${ent.name}의 조건을 어겼어요(${ef.value})`,
            why: `설정: “${c.evidence[0]?.quote ?? c.value}” — 그런데 이 장면은 “${ef.evidence[0]?.quote ?? ef.value}”예요. 정의된 예외도 없어요.`,
            evidence: dedupeLocators([...ef.evidence, ...c.evidence, ...exceptions.flatMap((x) => x.evidence)]),
            refs: involved.map((o) => o.id),
            fixOptions: ['장면의 때·조건을 설정에 맞게 바꾸기', '설정집에 예외를 추가하기'],
          });
        }
      }
    }
    const deps = obsDeps(ctx, used);
    if (recheck && findings.length === 0 && questions.length === 0) return skipped(u, 'recheck-pending', deps);
    return checked(u, deps, findings, questions);
  });
}

const conditionViolation: CheckSpec = { id: 'rule.condition-violation', evaluate: (ctx) => conditionViolations(ctx, 'rule.condition-violation', 'rule') };

/**
 * 사용한 뒤 같은 화에서 드러난 대가. 사건 사실 `대가` 말고도, 쓴 인물이나 사건에 붙은 사실로
 * 술어에 `대가` 또는 규칙 이름이 든 것(예 ‘달빛 각인 사용 후 증상’)이 사용 문단 이후 같은 원고 문서에 있으면 치른 것으로 본다
 * (“그날 밤 … 손끝에서 한기가 가시지 않았다”처럼 대가가 뒤 장면에 나오는 경우).
 */
function laterCosts(ctx: CheckContext, m: Use, names: string[]): FactObs[] {
  const at = m.event.evidence.filter((l) => l.doc.startsWith('원고/'));
  if (at.length === 0) return [];
  const doc = at[0]!.doc;
  const from = Math.min(...at.filter((l) => l.doc === doc).map((l) => l.paragraph ?? 0));
  const subjects = new Set([m.event.id, ...m.users]);
  return ctx.facts.filter((f) => {
    if (f.subject !== m.event.id && !subjects.has(ctx.resolve(f.subject) ?? '')) return false;
    const p = norm(f.predicate);
    if (!p.includes('대가') && !names.some((n) => n && p.includes(norm(n)))) return false;
    return f.evidence.some((l) => l.doc === doc && (l.paragraph ?? 0) >= from);
  });
}

const costMissing: CheckSpec = {
  id: 'rule.cost-missing',
  evaluate(ctx) {
    const uses = usesBy(ctx, 'rule');
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = uses.filter((x) => x.scene === s.key);
      if (mine.length === 0) return na(u, 'no-rule-use');
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      const used: Observation[] = [];
      let recheck = false;
      for (const m of mine) {
        const ent = ctx.entity(m.target)!;
        const costs = factsOf(ctx, m.target).filter((f) => f.predicate.trim() === '대가');
        const direct = eventFacts(ctx, m.event).filter((f) => f.predicate.trim() === '대가');
        const paid = direct.length ? direct : laterCosts(ctx, m, [ent.name, ...ent.aliases]);
        used.push(m.event, ent, ...costs, ...paid);
        if (costs.length === 0) {
          questions.push({
            kind: 'intent',
            target: { entity: m.target },
            question: `‘${ent.name}’의 대가는 무엇인가요? 설정에 비어 있어요.`,
            options: ['대가 없음', '대가가 있어요(직접 알려 주기)', '아직 정하지 않음'],
            reason: '대가가 “미상”이라 대가 없이 쓴 장면인지 판정할 수 없어요.',
            raisedBy: 'rule.cost-missing',
            evidence: ent.evidence.slice(0, 3),
            answerForm: 'choice',
          });
          continue;
        }
        if (costs.every((c) => NONE_RE.test(c.value.trim())) || paid.length > 0) continue;
        const sev = severityFor([m.event, ...costs], '주의');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${ent.name}${josa(ent.name, '을/를')} 대가 없이 썼어요`,
          why: `설정: “${costs[0]!.evidence[0]?.quote ?? costs[0]!.value}” — 이 장면에서 대가가 드러나지 않아요.`,
          evidence: dedupeLocators([...m.event.evidence, ...costs[0]!.evidence]),
          refs: [m.event.id, ...costs.map((c) => c.id)],
          fixOptions: ['대가를 치르는 묘사를 넣기', '대가가 나중에 온다면 다음 장면에 적기'],
        });
      }
      const deps = obsDeps(ctx, used);
      if (recheck && findings.length === 0 && questions.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings, questions);
    });
  },
};

const QUALIFY_PRED_RE = /^(혈통|자격|출신|종족|핏줄)$/;

const applicationScope: CheckSpec = {
  id: 'rule.application-scope',
  evaluate(ctx) {
    const uses = usesBy(ctx, 'rule');
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      const mine = uses.filter((x) => x.scene === s.key);
      if (mine.length === 0 || mine.every((m) => m.users.length === 0)) return na(u, 'no-rule-target');
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      const used: Observation[] = [];
      let recheck = false;
      for (const m of mine) {
        const ent = ctx.entity(m.target)!;
        const scope = factsOf(ctx, m.target).filter((f) => /^(적용\s*대상|사용\s*가능|누가\s*쓸\s*수\s*있나)$/.test(f.predicate.trim()));
        used.push(m.event, ent, ...scope);
        if (scope.length === 0) continue;
        for (const user of m.users) {
          const userFacts = factsOf(ctx, user);
          used.push(...userFacts);
          const qualifies = scope.some((sc) => ctx.lookup(sc.value).includes(user) || userFacts.some((f) => norm(f.value) === norm(sc.value)));
          if (qualifies) continue;
          const determinable = userFacts.filter((f) => QUALIFY_PRED_RE.test(f.predicate.trim()));
          if (determinable.length === 0) continue;
          // 글자가 다르다고 자격이 없는 건 아니다(‘마지막 핏줄’ vs ‘피를 이은 자’). 작가 답으로만 위반을 판정한다.
          const at = determinable[0]!.evidence[0];
          const answer = at ? ctx.answer('fact-status', { locator: at }) : undefined;
          if (answer?.status === 'answered' && answer.choice === 1) continue;
          if (answer?.status !== 'answered' || answer.choice !== 2) {
            if (at && !questions.some((q) => 'locator' in q.target && q.target.locator === at)) {
              questions.push({
                kind: 'fact-status',
                target: { locator: at },
                question: `${ctx.label(user)}(“${determinable[0]!.value}”)${josa(ctx.label(user), '은/는')} ${ent.name}의 적용 대상 “${scope[0]!.value}”에 해당하나요?`,
                options: ['해당해요', '해당하지 않아요(이 장면은 설정 위반)'],
                reason: '자격을 적은 말이 설정과 글자가 달라 같은 뜻인지 판단하지 못했어요.',
                raisedBy: 'rule.application-scope',
                evidence: dedupeLocators([...determinable.flatMap((x) => x.evidence), ...scope.flatMap((x) => x.evidence)]).slice(0, 4),
                answerForm: 'choice',
              });
            }
            continue;
          }
          const involved = [m.event, ...scope, ...determinable];
          const sev = severityFor(involved, '오류');
          if (!sev) {
            recheck = true;
            continue;
          }
          findings.push({
            ...sev,
            title: `${ctx.label(user)}${josa(ctx.label(user), '은/는')} ${ent.name}${josa(ent.name, '을/를')} 쓸 수 없는 인물이에요`,
            why: `설정: “${scope[0]!.evidence[0]?.quote ?? scope[0]!.value}” — ${ctx.label(user)}${josa(ctx.label(user), '은/는')} “${determinable[0]!.value}”예요.`,
            evidence: dedupeLocators([...m.event.evidence, ...scope.flatMap((x) => x.evidence), ...determinable.flatMap((x) => x.evidence)]),
            refs: involved.map((o) => o.id),
          });
        }
      }
      const deps = obsDeps(ctx, used);
      if (recheck && findings.length === 0 && questions.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings, questions);
    });
  },
};

const SINGLE_VALUED_RE = /^(?:조건\s*[:：].+|주기|재사용\s*간격|대가)$/;

const selfContradiction: CheckSpec = {
  id: 'rule.self-contradiction',
  evaluate(ctx) {
    return ctx.entitiesOf('rule').map((r): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: r.id };
      // 설정집 안의 규칙끼리만 비교한다. 원고에서 뽑은 규칙 사실(장면 묘사의 요약)은 설정 진술이 아니다.
      const facts = factsOf(ctx, r.id).filter(
        (f) => SINGLE_VALUED_RE.test(f.predicate.trim()) && f.kind === '사실' && !f.validFrom && !f.validTo && f.evidence.length > 0 && f.evidence.every((l) => ctx.isSettingDoc(l.doc)),
      );
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
        const a = facts[i]!;
        const b = facts[j]!;
        if (norm(a.predicate) !== norm(b.predicate) || norm(a.value) === norm(b.value)) continue;
        // 같은 문장(겡치는 인용 범위)을 근거로 든 두 값은 한 문장을 다르게 옮긴 것이다(원문 인용과 요약).
        if (a.evidence.some((x) => b.evidence.some((y) => x.doc === y.doc && x.charStart < y.charEnd && y.charStart < x.charEnd))) continue;
        const sev = severityFor([a, b], '오류');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({ ...sev, title: `${r.name}의 ${a.predicate}${josa(a.predicate, '이/가')} 서로 달라요`, why: `“${a.value}”${josa(a.value, '과/와')} “${b.value}”${josa(b.value, '이/가')} 함께 적혀 있어요.`, evidence: [...a.evidence, ...b.evidence], refs: [a.id, b.id] });
      }
      const deps = obsDeps(ctx, [r, ...facts]);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const institution = judgmentCheck('rule.institution', (ctx) => {
  const uses = usesBy(ctx, 'rule');
  return ctx.scenes().map((s) => {
    const mine = uses.filter((x) => x.scene === s.key && factsOf(ctx, x.target).some((f) => f.predicate.trim() === '종류' && /제도|법|신분|계급/.test(f.value)));
    return { unit: { type: 'scene' as const, id: s.key }, deps: { text: s.text, obs: obsDeps(ctx, mine.map((m) => m.event)) }, ...(mine.length ? {} : { notApplicable: 'no-institution-use' }) };
  });
});

export const RULE_CHECKS: CheckSpec[] = [conditionViolation, costMissing, applicationScope, selfContradiction, institution];
