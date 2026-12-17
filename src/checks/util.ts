/** 검사 공통 도움 함수: 등급 규칙, 입력 지문, 인용 만들기, 셀 결과 만들기. */
import { josa } from '../core/josa.js';
import { makeLocator, verifyQuote } from '../core/locator.js';
import { observationLocators } from '../core/ledger.js';
import type { CoverageUnit, Locator, Observation, QuestionTarget, Severity } from '../core/types.js';
import type { CheckContext } from './context.js';
import type { CellOutcome, FindingDraft, QuestionDraft } from './types.js';

/**
 * structure-and-review-axes §2.4: 근거가 모두 확정이면 기본 등급, 미확정이 끼면 ‘의심’.
 * recheck가 끼면 판정하지 않는다(null → skipped(recheck-pending)).
 */
export function severityFor(involved: Observation[], base: '오류' | '주의' | '참고'): { severity: Severity; baseSeverity?: '오류' | '주의' | '참고' } | null {
  if (involved.some((o) => o.status === 'recheck')) return null;
  if (involved.every((o) => o.status === 'confirmed')) return { severity: base };
  return { severity: '의심', baseSeverity: base };
}

export function hasRecheck(involved: Observation[]): boolean {
  return involved.some((o) => o.status === 'recheck');
}

/** 셀 key에 넣는 관찰 지문: id·상태·마지막 결정·근거 인용 sha. */
export function obsDeps(ctx: CheckContext, list: Observation[]): unknown[] {
  return [...new Map(list.map((o) => [o.id, o])).values()]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((o) => [o.id, o.status, ctx.idx.meta[o.id]?.decisionId ?? null, observationLocators(o).map((l) => `${l.doc}:${l.normSha}`)]);
}

export function locsOf(list: Observation[]): Locator[] {
  const seen = new Set<string>();
  const out: Locator[] = [];
  for (const o of list) for (const l of o.evidence) {
    const k = `${l.doc}|${l.charStart}|${l.charEnd}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(l);
    }
  }
  return out;
}

export function dedupeLocators(locs: Locator[]): Locator[] {
  const seen = new Set<string>();
  return locs.filter((l) => {
    const k = `${l.doc}|${l.charStart}|${l.charEnd}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 원문에서 문장 하나를 인용 Locator로 만든다(대조 통과한 것만). */
export function locatorFor(ctx: CheckContext, docId: string, quote: string, paragraph?: number): Locator | undefined {
  const d = ctx.doc(docId);
  if (!d || d.text === undefined || d.version === undefined) return undefined;
  const v = verifyQuote(d.text, quote, paragraph !== undefined ? { paragraph } : undefined);
  if (!v.ok) return undefined;
  return makeLocator({ doc: d.meta.id, version: d.version, ...(d.meta.chapterNo ? { chapter: d.meta.chapterNo } : {}), verification: v });
}

/** 문단 안에서 needle을 담은 문장을 잘라 인용으로 만든다. */
export function sentenceAround(text: string, at: number, len: number): string {
  const re = /[^.!?…]*[.!?…]+["”’]?\s*|[^.!?…]+$/g;
  for (const m of text.matchAll(re)) {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    if (at >= s && at < e) return text.slice(s, Math.max(e, at + len)).trim();
  }
  return text.trim();
}

/** 원고에서 낱말이 나오는 문장 인용들. */
export function mentionLocators(ctx: CheckContext, docId: string, needle: string): { loc: Locator; paragraph: number; paragraphText: string }[] {
  const d = ctx.doc(docId);
  if (!d || d.text === undefined) return [];
  const out: { loc: Locator; paragraph: number; paragraphText: string }[] = [];
  for (const p of d.paragraphs) {
    let from = 0;
    for (;;) {
      const i = p.text.indexOf(needle, from);
      if (i < 0) break;
      from = i + needle.length;
      const quote = sentenceAround(p.text, i, needle.length);
      const loc = locatorFor(ctx, docId, quote, p.no);
      if (loc && !out.some((x) => x.loc.charStart === loc.charStart)) out.push({ loc, paragraph: p.no, paragraphText: p.text });
    }
  }
  return out;
}

export function pairId(a: string, b: string): string {
  return [a, b].sort().join('+');
}

export function chapterUnit(no: number): CoverageUnit {
  return { type: 'chapter', id: `ch:${no}` };
}

export function sceneUnitId(chapter: number, scene: number): string {
  return `ch:${chapter}/s:${scene}`;
}

export function chapterOfUnit(id: string): number | undefined {
  const m = id.match(/^ch:(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** checked 결과 셀. 지적·질문 수는 엔진이 셈한다. */
export function checked(unit: CoverageUnit, deps: unknown, findings: FindingDraft[] = [], questions: QuestionDraft[] = [], note?: string): CellOutcome {
  return { unit, status: 'checked', deps, findings, questions, ...(note ? { note } : {}) };
}

export function skipped(unit: CoverageUnit, reason: string, deps?: unknown, questions: QuestionDraft[] = []): CellOutcome {
  return { unit, status: 'skipped', reason, deps, questions };
}

export function na(unit: CoverageUnit, reason: string, deps?: unknown): CellOutcome {
  return { unit, status: 'not-applicable', reason, deps };
}

/** 질문 대상: 근거 인용이 있으면 그 locator, 아니면 엔티티. */
export function targetOf(loc: Locator | undefined, entity?: string): QuestionTarget {
  if (loc) return { locator: loc };
  if (entity) return { entity };
  return { work: true };
}

export function chapterOfLocs(locs: Locator[]): number | undefined {
  const cs = locs.map((l) => l.chapter).filter((c): c is number => c !== undefined);
  return cs.length ? Math.max(...cs) : undefined;
}

/** 설정집(계획) 근거인지 원고 근거인지. */
export function splitLocs(ctx: CheckContext, locs: Locator[]): { setting: Locator[]; manuscript: Locator[] } {
  return {
    setting: locs.filter((l) => ctx.isSettingDoc(l.doc)),
    manuscript: locs.filter((l) => ctx.isManuscript(l.doc)),
  };
}

export const normText = (s: string): string => s.normalize('NFC').trim().toLowerCase();

/**
 * 여럿을 가리키는 이름(예: 두 인물의 별칭 ‘단장’)이 끼어 누구끼리인지 정할 수 없는 관찰에 대해 ‘누구인가요’ 질문을 만든다.
 * 관계·호칭 비교는 이 답을 기다린다(skipped answer-pending).
 */
export function identityQuestions(ctx: CheckContext, checkId: string, items: { names: string[]; evidence: Locator[] }[]): QuestionDraft[] {
  const out: QuestionDraft[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    for (const name of it.names) {
      const ids = ctx.ambiguousIds(name);
      if (ids.length === 0) continue;
      const loc = it.evidence[0];
      const key = `${normText(name)}|${loc ? `${loc.doc}|${loc.charStart}` : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const names = ids.map((id) => ctx.label(id));
      const quote = loc ? `${loc.chapter !== undefined ? `${loc.chapter}화 ` : ''}“${loc.quote.slice(0, 60)}”의 ` : '';
      out.push({
        kind: 'identity',
        target: targetOf(loc, ids[0]),
        question: `${quote}‘${name}’${josa(name, '은/는')} ${names.join('·')} 중 누구인가요?`,
        options: [...names, '직접 알려 주기'],
        reason: `‘${name}’${josa(name, '이/가')} 여러 인물을 가리켜 누구의 관계·호칭인지 정해야 비교할 수 있어요.`,
        raisedBy: checkId,
        evidence: it.evidence.slice(0, 4),
        answerForm: 'choice',
      });
    }
  }
  return out;
}

/** 사실 subject가 엔티티(id·이름·별칭)인지 비교. */
export function sameEntity(ctx: CheckContext, a: string, b: string): boolean {
  return ctx.key(a) === ctx.key(b);
}
