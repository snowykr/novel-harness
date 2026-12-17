/** place.* 검사(경로 시간 상충, 방위·포함 모순, 파괴된 장소 재등장). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, FactObs } from '../core/types.js';
import { expressionRange, manuscriptLoc, withEvents } from '../order/gate.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { empty, mapVerdict, merge, outcome } from './timeline.js';
import { checked, obsDeps, pairId, severityFor, skipped } from './util.js';

interface Route {
  fact: FactObs;
  from: string;
  to: string;
  mode?: string;
  lo: number;
  hi: number;
}

function routes(ctx: CheckContext): Route[] {
  return ctx.memoize('placeRoutes', () => {
    const out: Route[] = [];
    for (const f of ctx.facts) {
      const m = f.predicate.match(/^(?:이동|경로)\s*[:：]\s*(.+)$/);
      if (!m) continue;
      const r = expressionRange(f.value);
      if (!r) continue;
      const mode = f.value.match(/^\s*(\S+?)(?:으로|로)\s/)?.[1];
      out.push({ fact: f, from: ctx.key(f.subject), to: ctx.key(m[1]!), lo: r.lo, hi: r.hi, ...(mode ? { mode } : {}) });
    }
    return out;
  });
}

const routeConflict: CheckSpec = {
  id: 'place.route-conflict',
  evaluate(ctx) {
    const groups = new Map<string, Route[]>();
    for (const r of routes(ctx)) {
      const id = pairId(r.from, r.to);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(r);
    }
    return [...groups.entries()].sort().map(([id, rs]): CellOutcome => {
      const u: CoverageUnit = { type: 'pair', id };
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      let recheck = false;
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
        const a = rs[i]!;
        const b = rs[j]!;
        if (a.lo <= b.hi && b.lo <= a.hi) continue;
        if (a.mode && b.mode && a.mode !== b.mode) continue;
        if (a.mode && b.mode) {
          const sev = severityFor([a.fact, b.fact], '오류');
          if (!sev) {
            recheck = true;
            continue;
          }
          findings.push({
            ...sev,
            title: `같은 길의 이동 시간이 다르게 적혀 있어요: ${ctx.label(a.from)}–${ctx.label(a.to)}`,
            why: `“${a.fact.value}”${josa(a.fact.value, '과/와')} “${b.fact.value}”${josa(b.fact.value, '은/는')} 같은 수단(${a.mode})인데 범위가 겹치지 않아요.`,
            evidence: [...a.fact.evidence, ...b.fact.evidence],
            refs: [a.fact.id, b.fact.id],
            fixOptions: ['둘 중 맞는 쪽으로 고치기', '수단이 다르면 수단을 적기'],
          });
        } else {
          const loc = b.fact.evidence[0];
          questions.push({
            kind: 'intent',
            target: loc ? { locator: loc } : { entity: id },
            question: `${ctx.label(a.from)}–${ctx.label(a.to)}${josa(ctx.label(a.to), '이/가')} “${a.fact.value}”${josa(a.fact.value, '과/와')} “${b.fact.value}”${josa(b.fact.value, '으로/로')} 달라요. 이동 수단이 다른 건가요?`,
            options: ['수단이 달라요(직접 알려 주기)', '하나가 실수예요'],
            reason: '같은 길의 이동 시간이 겹치지 않는데 수단이 적혀 있지 않아요.',
            raisedBy: 'place.route-conflict',
            evidence: [...a.fact.evidence, ...b.fact.evidence],
            answerForm: 'free-text',
          });
        }
      }
      const deps = obsDeps(ctx, rs.map((r) => r.fact));
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings, questions);
    });
  },
};

const OPPOSITE: Record<string, string> = { 동: '서', 서: '동', 남: '북', 북: '남', 북동: '남서', 남서: '북동', 북서: '남동', 남동: '북서' };

const direction: CheckSpec = {
  id: 'place.direction',
  evaluate(ctx) {
    const dirFacts = ctx.facts.filter((f) => /^방위\s*[:：]/.test(f.predicate));
    const contain = ctx.facts.filter((f) => /^(포함|속한\s*곳|안에\s*있음)$/.test(f.predicate.trim()));
    return ctx.entitiesOf('place').map((p): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: p.id };
      const mine = dirFacts.filter((f) => ctx.resolve(f.subject) === p.id);
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (const f of mine) {
        const other = ctx.key(f.predicate.replace(/^방위\s*[:：]\s*/, ''));
        const want = OPPOSITE[f.value.replace(/쪽|방향/g, '').trim()];
        if (!want) continue;
        for (const g of dirFacts) {
          if (ctx.key(g.subject) !== other || ctx.key(g.predicate.replace(/^방위\s*[:：]\s*/, '')) !== p.id) continue;
          const got = g.value.replace(/쪽|방향/g, '').trim();
          if (got === want || !OPPOSITE[got]) continue;
          const sev = severityFor([f, g], '오류');
          if (!sev) recheck = true;
          else findings.push({ ...sev, title: `${p.name}${josa(p.name, '과/와')} ${ctx.label(other)}의 방위가 맞지 않아요`, why: `${p.name}${josa(p.name, '은/는')} ${ctx.label(other)}의 ${f.value}인데, 반대 기록은 ${got}이에요(${want}이어야 해요).`, evidence: [...f.evidence, ...g.evidence], refs: [f.id, g.id] });
        }
      }
      // 포함 관계 순환
      const parentOf = (k: string) => contain.find((f) => ctx.key(f.subject) === k);
      const chain: FactObs[] = [];
      let cur = p.id;
      const seen = new Set<string>([cur]);
      for (;;) {
        const f = parentOf(cur);
        if (!f) break;
        chain.push(f);
        cur = ctx.key(f.value);
        if (cur === p.id) {
          const sev = severityFor(chain, '오류');
          if (!sev) recheck = true;
          else if (chain.map((x) => ctx.key(x.subject)).sort()[0] === p.id) findings.push({ ...sev, title: `${p.name}의 포함 관계가 돌고 돌아요`, why: chain.map((x) => `${ctx.label(x.subject)} ⊂ ${ctx.label(x.value)}`).join(', '), evidence: chain.flatMap((x) => x.evidence), refs: chain.map((x) => x.id) });
          break;
        }
        if (seen.has(cur)) break;
        seen.add(cur);
      }
      const deps = obsDeps(ctx, [p, ...mine, ...chain]);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

const DESTROYED_RE = /파괴|무너|불타|폐허|잿더미|함락|가라앉/;
const REBUILT_RE = /재건|복구|다시\s*세|수리/;

const state: CheckSpec = {
  id: 'place.state',
  evaluate(ctx) {
    const gate = ctx.gate();
    return ctx.entitiesOf('place').map((p): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: p.id };
      const states = ctx.facts.filter((f) => f.predicate.trim() === '상태' && ctx.resolve(f.subject) === p.id);
      const destroyed = states.filter((f) => DESTROYED_RE.test(f.value) && f.validFrom);
      const deps = obsDeps(ctx, [p, ...states]);
      if (destroyed.length === 0) return checked(u, deps);
      if (states.some((f) => REBUILT_RE.test(f.value))) return checked(u, deps, [], [], '재건 기록 있음');
      if (!gate.query) return skipped(u, 'upstream-failed', deps);
      const m = empty();
      let waiting = false;
      for (const d of destroyed) {
        const at = gate.eventRef(d.validFrom!);
        if (!at) continue;
        for (const e of gate.events.values()) {
          if (e.id === at || gate.place(e) !== p.id) continue;
          const v = gate.forcedAfter(e.id, at, withEvents({ key: `pstate:${d.id}:${e.id}`, kind: 'setting', obsIds: [d.id], statuses: [d.status], approx: false, evidence: d.evidence, label: `“${d.evidence[0]?.quote ?? d.value}”` }, [e]));
          if (!v) continue;
          const fs = gate.flashbackState(e);
          if (fs === 'marked') continue;
          // 회상 질문에 답을 기다리거나 답의 뜻이 분명하지 않으면 판정하지 않는다
          if (fs === 'pending' || fs === 'unclear') {
            waiting = true;
            continue;
          }
          merge(m, mapVerdict(ctx, 'place.state', v, {
            title: `${norm(d.value) ? `‘${d.value}’된` : '파괴된'} ${p.name}${josa(p.name, '이/가')} 다시 나와요`,
            lead: `“${d.evidence[0]?.quote ?? d.value}” 뒤인 ${e.label} 장면에서 그대로 쓰여요. 재건을 생략했다면 설정집에 적어 주세요.`,
            at: manuscriptLoc(e),
            evidence: [...d.evidence, ...e.evidence],
            refs: [d.id, e.id],
            involved: [d, e],
            fixOptions: ['재건·복구 장면이나 설정을 넣기', '장면 장소를 바꾸기'],
          }));
        }
      }
      return outcome(u, deps, m, waiting ? 'answer-pending' : undefined);
    });
  },
};

export const PLACE_CHECKS: CheckSpec[] = [routeConflict, direction, state];
