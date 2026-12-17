/**
 * 질문 올리기·중복 제거·재질문 정책·만료(question-loop.md §2).
 * 검사 레인은 `raiseQuestions(ws, drafts)`로 질문을 넣고, 검수 실행 뒤 `expireQuestions(ws)`를 한 번 부른다.
 * 두 함수 모두 작품 락을 직접 잡으므로 락 안에서 부르지 않는다.
 */
import { NhError } from '../core/errors.js';
import { makeLocator, verifyQuote } from '../core/locator.js';
import { loadRegistry, readSource, type LoadedSource } from '../core/sources.js';
import type { Locator, Question, QuestionKind, QuestionTarget, Recommendation, SourceRegistry, TimingRow } from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import { currentChapterOf, mutateQuestions, nextDisplayNo, nextQuestionId } from './common.js';
import { loadWorkSettings } from './settings.js';

/** 검사가 만드는 질문 초안. 근거는 verifyQuote → makeLocator로 만든 Locator. */
export interface QuestionDraft {
  kind: QuestionKind;
  target: QuestionTarget;
  question: string;
  options: string[];
  reason: string;
  raisedBy: string;
  evidence?: Locator[];
  recommendation?: Recommendation;
  /** 묶은 '진행 기준' 질문(kind timing)의 기준값 표. */
  settingRows?: TimingRow[];
  answerForm?: 'choice' | 'free-text';
  priority?: Question['priority'];
  /** 선행 질문의 id 또는 dedupKey(`questionDedupKey`로 계산). */
  dependsOn?: string[];
}

export interface RaiseResult {
  /** 새로 만든 질문 + 다시 열린(재부상) 질문. 채팅에 보일 대상. */
  raised: Question[];
  /** 기존 열린·보류 질문에 근거만 합친 것(채팅에 다시 보이지 않음). */
  merged: Question[];
  /** 답했거나 기각한 질문과 근거가 같아 다시 묻지 않은 초안. */
  suppressed: QuestionDraft[];
  /** raised 중 보류에서 다시 열린 질문. */
  resurfaced: Question[];
}

function targetKey(t: QuestionTarget, rec?: Recommendation, rows?: TimingRow[]): string {
  if ('entity' in t) return `entity:${t.entity}`;
  if ('locator' in t) return `loc:${t.locator.doc}:${t.locator.normSha}`;
  return `work:${rows ? '진행 기준' : rec?.item ?? ''}`;
}

/** dedupKey = kind + target(엔티티 id, 또는 doc + 인용 sha256, 또는 작품 기준값 키·'진행 기준' 묶음). */
export function questionDedupKey(d: { kind: QuestionKind; target: QuestionTarget; recommendation?: Recommendation | undefined; settingRows?: TimingRow[] | undefined }): string {
  return `${d.kind}|${targetKey(d.target, d.recommendation, d.settingRows)}`;
}

/** 근거 sha256 집합. 작품 기준값 질문은 추천 근거 해시(basisHash)도 넣어 근거 변경을 감지한다. */
export function evidenceSetOf(d: { target: QuestionTarget; evidence?: Locator[] | undefined; recommendation?: Recommendation | undefined; settingRows?: TimingRow[] | undefined }): string[] {
  const s = new Set<string>();
  if ('locator' in d.target) s.add(d.target.locator.normSha);
  for (const l of d.evidence ?? []) s.add(l.normSha);
  if ('work' in d.target && d.recommendation?.basisHash) s.add(`basis:${d.recommendation.basisHash}`);
  // '진행 기준' 묶음: 기준값마다 추천 근거가 바뀌면(재확인) 새 질문이 된다.
  for (const r of d.settingRows ?? []) if (!r.decided) s.add(`basis:${r.key}:${r.recommendation.basisHash ?? ''}`);
  return [...s].sort();
}

function locKey(l: Locator): string {
  return `${l.doc}|${l.normSha}|${l.charStart}`;
}

function mergeLocators(a: Locator[], b: Locator[]): Locator[] {
  const seen = new Map(a.map((l) => [locKey(l), l]));
  for (const l of b) if (!seen.has(locKey(l))) seen.set(locKey(l), l);
  return [...seen.values()];
}

function mergePriority(a: Question['priority'], b: Question['priority']): Question['priority'] {
  if (!a) return b;
  if (!b) return a;
  const out: NonNullable<Question['priority']> = {};
  if (a.impact || b.impact) out.impact = true;
  const sk = Math.max(a.skipped ?? 0, b.skipped ?? 0);
  if (sk > 0) out.skipped = sk;
  const su = Math.max(a.suspects ?? 0, b.suspects ?? 0);
  if (su > 0) out.suspects = su;
  return out;
}

function validateDraft(d: QuestionDraft): void {
  if (!d.question.trim()) throw new NhError('bad-question', '질문 문장이 비어 있어요.');
  if (!d.raisedBy.trim()) throw new NhError('bad-question', '질문을 낸 검사(raisedBy)가 비어 있어요.');
}

/**
 * 질문 초안들을 질문함에 넣는다.
 * - 같은 키의 열린 질문: 근거·raisedBy를 합친다(merged).
 * - 같은 키의 보류 질문: 새 근거가 생기면 다시 연다(보류 횟수 상한에 닿았으면 질문함에만 둔다).
 * - 같은 키의 답함·기각(작가가 닫음) 질문: 근거 집합이 같으면 다시 묻지 않고(suppressed), 새 인용이 생겼으면 새 질문.
 * - 근거가 사라져 닫힌 질문(evidence-removed): 다시 나오면 새 질문.
 * 끝으로 다시 물을 화(resurfaceAt)가 지난 보류 질문을 연다.
 */
export async function raiseQuestions(ws: Workspace, drafts: QuestionDraft[]): Promise<RaiseResult> {
  for (const d of drafts) validateDraft(d);
  const [reg, settings] = await Promise.all([loadRegistry(ws), loadWorkSettings(ws)]);
  const current = currentChapterOf(reg);
  const deferCap = settings.deferCap?.value;
  const now = new Date().toISOString();

  return mutateQuestions(ws, (file) => {
    const out: RaiseResult = { raised: [], merged: [], suppressed: [], resurfaced: [] };
    const touched = new Set<string>();

    const resolveDeps = (deps: string[] | undefined): string[] | undefined => {
      if (!deps || deps.length === 0) return undefined;
      const ids = deps
        .map((ref) => {
          if (file.questions.some((q) => q.id === ref)) return ref;
          const byKey = [...file.questions].reverse().find((q) => q.dedupKey === ref);
          return byKey?.id;
        })
        .filter((x): x is string => !!x);
      return ids.length > 0 ? [...new Set(ids)] : undefined;
    };

    const create = (d: QuestionDraft, key: string, set: string[]): Question => {
      const q: Question = {
        id: nextQuestionId(file),
        kind: d.kind,
        target: d.target,
        question: d.question,
        options: d.options,
        reason: d.reason,
        raisedBy: d.raisedBy,
        status: 'open',
        reflectedTo: [],
        evidence: d.evidence ?? [],
        displayNo: nextDisplayNo(file),
        dedupKey: key,
        evidenceSet: set,
        deferCount: 0,
        answerForm: d.answerForm ?? (d.options.length > 0 ? 'choice' : 'free-text'),
        createdAt: now,
        raisedByAll: [d.raisedBy],
      };
      if (d.recommendation) q.recommendation = d.recommendation;
      if (d.settingRows) q.settingRows = d.settingRows;
      if (d.priority) q.priority = d.priority;
      const deps = resolveDeps(d.dependsOn);
      if (deps) q.dependsOn = deps;
      file.questions.push(q);
      return q;
    };

    const mergeInto = (q: Question, d: QuestionDraft, set: string[]): void => {
      q.evidence = mergeLocators(q.evidence, d.evidence ?? []);
      q.evidenceSet = [...new Set([...(q.evidenceSet ?? []), ...set])].sort();
      q.raisedByAll = [...new Set([...(q.raisedByAll ?? [q.raisedBy]), d.raisedBy])];
      const pr = mergePriority(q.priority, d.priority);
      if (pr) q.priority = pr;
      // 확인 전 추천은 새 추천으로 바꾼다(재추천). 확인된 추천은 그대로 둔다.
      if (d.recommendation && (!q.recommendation || q.recommendation.status === 'draft')) q.recommendation = d.recommendation;
      // '진행 기준' 표: 정한 줄은 두고, 아직 안 정한 줄은 새 추천으로 바꾼다.
      if (d.settingRows) {
        const decided = (q.settingRows ?? []).filter((r) => r.decided);
        q.settingRows = [...decided, ...d.settingRows.filter((r) => !decided.some((x) => x.key === r.key))];
      }
      const deps = resolveDeps(d.dependsOn);
      if (deps) q.dependsOn = [...new Set([...(q.dependsOn ?? []), ...deps])];
    };

    for (const d of drafts) {
      const key = questionDedupKey(d);
      const set = evidenceSetOf(d);
      const existing = [...file.questions].reverse().find((q) => q.dedupKey === key);
      if (!existing) {
        out.raised.push(create(d, key, set));
        continue;
      }
      if (existing.status === 'open') {
        mergeInto(existing, d, set);
        if (!touched.has(existing.id) && !out.raised.includes(existing)) out.merged.push(existing);
        touched.add(existing.id);
        continue;
      }
      if (existing.status === 'deferred') {
        const fresh = set.filter((s) => !(existing.evidenceSet ?? []).includes(s));
        mergeInto(existing, d, set);
        const capped = deferCap !== undefined && (existing.deferCount ?? 0) >= deferCap;
        if (fresh.length > 0 && !capped) {
          existing.status = 'open';
          out.raised.push(existing);
          out.resurfaced.push(existing);
        } else if (!touched.has(existing.id)) {
          out.merged.push(existing);
        }
        touched.add(existing.id);
        continue;
      }
      // answered | dismissed
      const removed = existing.status === 'dismissed' && existing.closedBy === 'evidence-removed';
      const changed = set.some((s) => !(existing.evidenceSet ?? []).includes(s));
      if (removed || changed) out.raised.push(create(d, key, set));
      else out.suppressed.push(d);
    }

    for (const q of resurfaceDue(file.questions, current, deferCap)) {
      if (!out.raised.includes(q)) {
        out.raised.push(q);
        out.resurfaced.push(q);
      }
    }
    return { save: drafts.length > 0 || out.resurfaced.length > 0, result: out };
  });
}

/** 다시 물을 화가 지난 보류 질문을 연다(상한에 닿은 것은 질문함에만). 바뀐 질문을 돌려준다. */
function resurfaceDue(questions: Question[], current: number, deferCap: number | undefined): Question[] {
  const out: Question[] = [];
  for (const q of questions) {
    if (q.status !== 'deferred' || q.resurfaceAt === undefined) continue;
    if (deferCap !== undefined && (q.deferCount ?? 0) >= deferCap) continue;
    if (current >= q.resurfaceAt) {
      q.status = 'open';
      out.push(q);
    }
  }
  return out;
}

export interface ExpireResult {
  /** 근거가 사라져 닫은 질문(dismissed, closedBy=evidence-removed). */
  expired: Question[];
  /** 답했지만 근거가 사라져 반영 문장을 '재확인 필요'로 표시한 질문. */
  recheck: Question[];
  /** 다시 물을 화가 지나 다시 연 보류 질문. */
  resurfaced: Question[];
  /** 근거 위치가 옮겨져 locator를 고친 질문 수. */
  relocated: number;
}

type TextCache = Map<string, LoadedSource | 'gone' | 'unknown'>;

async function loadText(ws: Workspace, reg: SourceRegistry, cache: TextCache, doc: string): Promise<LoadedSource | 'gone' | 'unknown'> {
  const hit = cache.get(doc);
  if (hit) return hit;
  let v: LoadedSource | 'gone' | 'unknown';
  try {
    v = await readSource(ws, doc, reg);
  } catch (err) {
    const code = err instanceof NhError ? err.code : (err as { code?: string }).code;
    // 읽을 수 없는 문서·캐시 없음은 판단 보류. 등록이 사라졌거나 파일이 없으면 근거도 사라진 것.
    v = code === 'doc-unreadable' || code === 'doc-cache-missing' ? 'unknown' : 'gone';
  }
  cache.set(doc, v);
  return v;
}

/** 인용을 지금 원문에서 다시 찾는다. 찾으면 새 Locator, 사라졌으면 null, 판단 불가면 undefined. */
async function relocate(ws: Workspace, reg: SourceRegistry, cache: TextCache, loc: Locator): Promise<Locator | null | undefined> {
  const src = await loadText(ws, reg, cache, loc.doc);
  if (src === 'unknown') return undefined;
  if (src === 'gone') return null;
  if (src.version === loc.version) return loc;
  const v = verifyQuote(src.text, loc.quote);
  if (v.ok) {
    return makeLocator({ doc: loc.doc, version: src.version, ...(loc.chapter !== undefined ? { chapter: loc.chapter } : {}), verification: v });
  }
  // 공백·따옴표만 바뀐 것은 같은 인용(재탐색 성공)으로 보되 위치는 그대로 둔다.
  if (v.reason === 'fuzzy-only') return loc;
  return null;
}

/**
 * 근거 인용이 원문에서 사라진 질문을 정리한다(question-loop §2 만료).
 * - 열림·보류: 대상 인용(locator 대상) 또는 근거 전부가 사라지면 dismissed(evidence-removed).
 * - 답함: 답은 남기고 반영 상태를 '재확인 필요'로 표시.
 * 옮겨졌을 뿐인 인용은 locator를 고친다. 다시 물을 화가 지난 보류 질문도 연다.
 */
export async function expireQuestions(ws: Workspace): Promise<ExpireResult> {
  const reg = await loadRegistry(ws);
  const current = currentChapterOf(reg);
  const settings = await loadWorkSettings(ws);
  const cache: TextCache = new Map();
  const now = new Date().toISOString();
  return mutateQuestions(ws, async (file) => {
    const out: ExpireResult = { expired: [], recheck: [], resurfaced: [], relocated: 0 };
    let dirty = false;
    for (const q of file.questions) {
      if (q.status === 'dismissed') continue;
      let targetGone = false;
      if ('locator' in q.target) {
        const r = await relocate(ws, reg, cache, q.target.locator);
        if (r === null) targetGone = true;
        else if (r && r !== q.target.locator) {
          q.target = { locator: r };
          out.relocated += 1;
          dirty = true;
        }
      }
      const kept: Locator[] = [];
      let goneCount = 0;
      for (const l of q.evidence) {
        const r = await relocate(ws, reg, cache, l);
        if (r === null) {
          goneCount += 1;
          continue;
        }
        if (r && r !== l) {
          out.relocated += 1;
          dirty = true;
        }
        kept.push(r ?? l);
      }
      const allGone = q.evidence.length > 0 && goneCount === q.evidence.length;
      if (!targetGone && !allGone) {
        if (goneCount > 0) dirty = true;
        q.evidence = kept;
        continue;
      }
      dirty = true;
      if (q.status === 'answered') {
        if (q.reflection !== '재확인 필요') {
          q.reflection = '재확인 필요';
          out.recheck.push(q);
        }
      } else {
        q.status = 'dismissed';
        q.closedBy = 'evidence-removed';
        q.closedAt = now;
        out.expired.push(q);
      }
    }
    const res = resurfaceDue(file.questions, current, settings.deferCap?.value);
    out.resurfaced.push(...res);
    return { save: dirty || res.length > 0, result: out };
  });
}
