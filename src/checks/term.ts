/** term.* 검사(표기 변형, 호칭 허용·변화, 말투 등급, 처음 나오는 용어[판]). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, FactObs, HonorificObs, Locator, RelationObs } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import { judgmentCheck } from './judgments.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, dedupeLocators, identityQuestions, mentionLocators, na, obsDeps, pairId, severityFor, skipped } from './util.js';

/** 표기 사전: 사실 subject=바른 표기, predicate=‘틀린 표기’(또는 ‘틀리기 쉬운 표기’), value=틀린 표기. */
const VARIANT_PRED_RE = /^(?:틀린\s*표기|틀리기\s*쉬운\s*표기|잘못된\s*표기|오표기)$/;

function spellingDictionary(ctx: CheckContext): { correct: string; wrong: string; fact: FactObs }[] {
  return ctx.facts
    .filter((f) => VARIANT_PRED_RE.test(f.predicate.trim()) && f.value.trim() && f.subject.trim())
    .map((f) => ({ correct: ctx.label(f.subject).trim(), wrong: f.value.trim(), fact: f }));
}

const spellingVariant: CheckSpec = {
  id: 'term.spelling-variant',
  evaluate(ctx) {
    const dict = spellingDictionary(ctx);
    return ctx.scenes().map((s): CellOutcome => {
      const u: CoverageUnit = { type: 'scene', id: s.key };
      if (dict.length === 0) return na(u, 'no-spelling-dictionary');
      const ch = ctx.chapters.find((c) => c.no === s.chapter)!;
      if (ch.unreadable) return { unit: u, status: 'skipped', reason: 'unreadable' };
      const paraNos = new Set(s.paragraphs.map((p) => p.no));
      const findings: FindingDraft[] = [];
      let recheck = false;
      for (const d of dict) {
        if (!s.text.includes(d.wrong)) continue;
        const hits = mentionLocators(ctx, ch.docId, d.wrong).filter((m) => paraNos.has(m.paragraph)).filter((m) => {
          // 바른 표기 안에 들어 있는 글자열이면 변형이 아니다
          const at = m.paragraphText.indexOf(d.wrong);
          return !(d.correct.includes(d.wrong) && m.paragraphText.slice(Math.max(0, at - d.correct.length), at + d.correct.length + d.wrong.length).includes(d.correct));
        });
        if (hits.length === 0) continue;
        const sev = severityFor([d.fact], '참고');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `‘${d.wrong}’${josa(d.wrong, '은/는')} ‘${d.correct}’의 틀린 표기예요`,
          why: `표기 사전에 바른 표기는 ‘${d.correct}’${josa(d.correct, '으로/로')} 적혀 있어요. 이 장면에 ‘${d.wrong}’${josa(d.wrong, '이/가')} ${hits.length}번 나와요. 일부러 바꾼 표기라면 사전을 고쳐 주세요.`,
          evidence: dedupeLocators([...hits.map((h) => h.loc), ...d.fact.evidence]),
          refs: [d.fact.id],
          chapter: s.chapter,
          fixOptions: [`‘${d.correct}’${josa(d.correct, '으로/로')} 고치기`, '새 표기가 의도라면 표기 사전을 고치기'],
        });
      }
      const deps = { text: s.text, dict: obsDeps(ctx, dict.map((d) => d.fact)) };
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

// ───────────── 호칭 ─────────────

interface Use {
  h: HonorificObs;
  loc: Locator;
  pos: number;
}

function posOf(l: Locator): number {
  return (l.chapter ?? 0) * 1e6 + (l.paragraph ?? 0);
}

interface Allowed {
  h: HonorificObs;
  /** 설정 문서 근거. */
  locs: Locator[];
}

/** 한 방향(from→to)의 호칭. 같은 호칭 관찰이 설정 근거와 원고 근거를 함께 가질 수 있어(중복 합치기) 근거 단위로 나눈다. */
interface Direction {
  from: string;
  to: string;
  allowed: Allowed[];
  used: Use[];
}

interface HonorificPair {
  id: string;
  a: string;
  b: string;
  dirs: Direction[];
  all: HonorificObs[];
  /** 여럿을 가리키는 이름이 끼어 누가 누구를 부르는지 아직 모르는 쌍. */
  ambiguous: boolean;
}

/** 갈림 이름이 끼어 비교할 수 없는 호칭 쌍: 누구인지 묻고 답을 기다린다. */
function honorificIdentityPending(ctx: CheckContext, checkId: string, p: HonorificPair): CellOutcome {
  const questions = identityQuestions(ctx, checkId, p.all.map((h) => ({ names: [h.from, h.to], evidence: h.evidence })));
  return skipped({ type: 'pair', id: p.id }, 'answer-pending', obsDeps(ctx, p.all), questions);
}

function honorificPairs(ctx: CheckContext): HonorificPair[] {
  return ctx.memoize('honorificPairs', () => {
    const pairs = new Map<string, HonorificPair>();
    for (const h of ctx.honorifics) {
      const from = ctx.key(h.from);
      const to = ctx.key(h.to);
      const id = pairId(from, to);
      if (!pairs.has(id)) {
        const [a, b] = [from, to].sort() as [string, string];
        pairs.set(id, { id, a, b, dirs: [], all: [], ambiguous: false });
      }
      const p = pairs.get(id)!;
      p.all.push(h);
      p.ambiguous ||= ctx.ambiguousIds(h.from).length > 0 || ctx.ambiguousIds(h.to).length > 0;
      let d = p.dirs.find((x) => x.from === from && x.to === to);
      if (!d) {
        d = { from, to, allowed: [], used: [] };
        p.dirs.push(d);
      }
      for (const l of h.evidence) if (ctx.isManuscript(l.doc)) d.used.push({ h, loc: l, pos: posOf(l) });
      const setLocs = h.evidence.filter((l) => !ctx.isManuscript(l.doc));
      if (setLocs.length > 0) d.allowed.push({ h, locs: setLocs });
    }
    for (const p of pairs.values()) for (const d of p.dirs) d.used.sort((x, y) => x.pos - y.pos || (x.h.id < y.h.id ? -1 : 1));
    return [...pairs.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
  });
}

const sameTerm = (a: string, b: string) => norm(a) === norm(b);

function isAllowed(d: Direction, term: string, chapter: number | undefined): boolean {
  return d.allowed.some(({ h: a }) => sameTerm(a.term, term) && (a.since === undefined || chapter === undefined || a.since.chapter <= chapter));
}

/** 두 화 사이(앞 화 포함 안 함, 뒤 화 포함)에 두 인물 관계가 바뀐 기록이 있는지. */
function relationChangeBetween(ctx: CheckContext, a: string, b: string, fromCh: number, toCh: number): RelationObs[] {
  const gate = ctx.gate();
  return ctx.relations.filter((r) => {
    if (pairId(ctx.key(r.a), ctx.key(r.b)) !== pairId(a, b)) return false;
    return [r.validFrom, r.validTo].some((ref) => {
      if (!ref) return false;
      const ev = gate.eventRef(ref);
      const ch = ev ? gate.posOf(ev)?.chapter : undefined;
      return ch !== undefined && ch >= fromCh && ch <= toCh;
    });
  });
}

const honorificAllowed: CheckSpec = {
  id: 'term.honorific-allowed',
  evaluate(ctx) {
    return honorificPairs(ctx).map((p): CellOutcome => {
      const u: CoverageUnit = { type: 'pair', id: p.id };
      const dirs = p.dirs.filter((d) => d.allowed.length > 0 && d.used.length > 0);
      if (dirs.length === 0) return na(u, 'no-allowed-list', obsDeps(ctx, p.all));
      if (p.ambiguous) return honorificIdentityPending(ctx, 'term.honorific-allowed', p);
      const findings: FindingDraft[] = [];
      for (const d of dirs) {
        // 첫 사용부터 목록 밖이면 허용 문제(중간에 바뀐 것은 term.honorific-change가 본다)
        const first = d.used[0]!;
        if (isAllowed(d, first.h.term, first.loc.chapter)) continue;
        const sev = severityFor([first.h, ...d.allowed.map((a) => a.h)], '주의');
        if (!sev) continue;
        findings.push({
          ...sev,
          title: `${ctx.label(d.from)}${josa(ctx.label(d.from), '이/가')} ${ctx.label(d.to)}${josa(ctx.label(d.to), '을/를')} 허용 목록에 없는 ‘${first.h.term}’${josa(first.h.term, '으로/로')} 불러요`,
          why: `설정된 호칭은 ${d.allowed.map((a) => `‘${a.h.term}’`).join(', ')}예요.`,
          evidence: dedupeLocators([first.loc, ...d.allowed.flatMap((a) => a.locs)]),
          refs: [...new Set([first.h.id, ...d.allowed.map((a) => a.h.id)])],
          fixOptions: ['허용 목록에 호칭을 추가하기', '원고 호칭을 고치기'],
        });
      }
      return checked(u, obsDeps(ctx, p.all), findings);
    });
  },
};

const honorificChange: CheckSpec = {
  id: 'term.honorific-change',
  evaluate(ctx) {
    return honorificPairs(ctx).map((p): CellOutcome => {
      const u: CoverageUnit = { type: 'pair', id: p.id };
      const dirs = p.dirs.filter((d) => d.used.length >= 2 || (d.used.length >= 1 && d.allowed.length > 0));
      if (dirs.length === 0) return na(u, 'single-honorific-use', obsDeps(ctx, p.all));
      if (p.ambiguous) return honorificIdentityPending(ctx, 'term.honorific-change', p);
      const questions: QuestionDraft[] = [];
      const relUsed: RelationObs[] = [];
      for (const d of dirs) {
        for (let i = 1; i < d.used.length; i++) {
          const prev = d.used[i - 1]!;
          const cur = d.used[i]!;
          if (sameTerm(prev.h.term, cur.h.term)) continue;
          const fromCh = prev.loc.chapter ?? 0;
          const toCh = cur.loc.chapter ?? fromCh;
          // 허용 목록에 “언제부터” 바뀐다고 적혀 있으면 계획된 변화
          const planned = d.allowed.some(({ h: a }) => sameTerm(a.term, cur.h.term) && a.since !== undefined && a.since.chapter > fromCh && a.since.chapter <= toCh);
          if (planned) continue;
          const rel = relationChangeBetween(ctx, d.from, d.to, fromCh, toCh);
          relUsed.push(...rel);
          if (rel.length > 0) continue;
          const listed = d.allowed.filter((a) => sameTerm(a.h.term, prev.h.term));
          questions.push({
            kind: 'intent',
            target: { locator: cur.loc },
            question: `${ctx.label(d.from)}${josa(ctx.label(d.from), '이/가')} ${ctx.label(d.to)}${josa(ctx.label(d.to), '을/를')} ${fromCh}화까지 ‘${prev.h.term}’${josa(prev.h.term, '이라고/라고')} 부르다 ${toCh}화에서 ‘${cur.h.term}’${josa(cur.h.term, '이라고/라고')} 불러요. 일부러 바꾼 건가요?`,
            options: ['의도한 변화예요(관계가 바뀜)', '실수예요(원래 호칭으로 고칠게요)', '상황에 따라 섞어 써요'],
            reason: '호칭이 바뀌었는데 그 사이에 두 사람의 관계가 바뀐 기록이 없어요.',
            raisedBy: 'term.honorific-change',
            evidence: dedupeLocators([prev.loc, cur.loc, ...listed.flatMap((a) => a.locs)]),
            answerForm: 'choice',
            priority: { impact: true },
          });
        }
      }
      return checked(u, obsDeps(ctx, [...p.all, ...relUsed]), [], questions);
    });
  },
};

// ───────────── 말투 ─────────────

/** 말투 사실: subject=말하는 인물, predicate=‘말투:<듣는 인물>’, value=존댓말/반말… 설정 근거는 기대값, 원고 근거는 관찰값. */
const SPEECH_PRED_RE = /^말투\s*[:：→]\s*(.+)$/;

const speechLevel: CheckSpec = {
  id: 'term.speech-level',
  evaluate(ctx) {
    return ctx.entitiesOf('character').map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const facts = ctx.facts.filter((f) => ctx.resolve(f.subject) === e.id && SPEECH_PRED_RE.test(f.predicate.trim()));
      if (facts.length === 0) return na(u, 'no-speech-level');
      const listener = (f: FactObs) => ctx.key(f.predicate.trim().match(SPEECH_PRED_RE)![1]!);
      const expected = facts.filter((f) => !f.evidence.some((l) => ctx.isManuscript(l.doc)));
      const observed = facts.filter((f) => f.evidence.some((l) => ctx.isManuscript(l.doc)));
      const findings: FindingDraft[] = [];
      const questions: QuestionDraft[] = [];
      const relUsed: RelationObs[] = [];
      let recheck = false;
      const listenerName = (f: FactObs) => f.predicate.trim().match(SPEECH_PRED_RE)![1]!;
      for (const o of observed) {
        const want = expected.find((x) => listener(x) === listener(o));
        if (!want || norm(want.value) === norm(o.value)) continue;
        // 듣는 사람 이름이 여럿을 가리키면 같은 상대인지 몰라 비교하지 않고 누구인지 묻는다
        if (ctx.ambiguousIds(listenerName(o)).length > 0 || ctx.ambiguousIds(listenerName(want)).length > 0) {
          questions.push(...identityQuestions(ctx, 'term.speech-level', [{ names: [listenerName(o)], evidence: o.evidence }, { names: [listenerName(want)], evidence: want.evidence }]));
          continue;
        }
        const ch = o.evidence.find((l) => ctx.isManuscript(l.doc))!.chapter ?? 0;
        const rel = relationChangeBetween(ctx, e.id, listener(o), 1, ch);
        relUsed.push(...rel);
        if (rel.length > 0) continue;
        const sev = severityFor([want, o], '주의');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({
          ...sev,
          title: `${e.name}${josa(e.name, '이/가')} ${ctx.label(listener(o))}에게 ${o.value}${josa(o.value, '을/를')} 써요`,
          why: `설정된 말투는 ${want.value}예요. 관계가 바뀐 기록도 없어요.`,
          evidence: dedupeLocators([...o.evidence, ...want.evidence]),
          refs: [o.id, want.id],
          fixOptions: ['말투를 설정대로 고치기', '관계 변화를 설정에 적기'],
        });
      }
      const deps = obsDeps(ctx, [e, ...facts, ...relUsed]);
      if (findings.length === 0 && questions.length > 0) return skipped(u, 'answer-pending', deps, questions);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings, questions);
    });
  },
};

const undefinedTerm = judgmentCheck('term.undefined', (ctx) => {
  const terms = ctx.entitiesOf('term');
  const first = new Map<string, string>();
  for (const t of terms) {
    const names = [t.name, ...t.aliases].filter((n) => n.trim().length >= 2);
    const s = ctx.scenes().find((sc) => names.some((n) => sc.text.includes(n)));
    if (s) first.set(t.id, s.key);
  }
  return ctx.scenes().map((s) => {
    const mine = terms.filter((t) => first.get(t.id) === s.key);
    const ch = ctx.chapters.find((c) => c.no === s.chapter)!;
    return {
      unit: { type: 'scene' as const, id: s.key },
      deps: { text: s.text, terms: obsDeps(ctx, mine) },
      ...(ch.unreadable ? { skip: 'unreadable' } : mine.length === 0 ? { notApplicable: 'no-new-term' } : {}),
    };
  });
});

export const TERM_CHECKS: CheckSpec[] = [spellingVariant, honorificAllowed, honorificChange, speechLevel, undefinedTerm];
