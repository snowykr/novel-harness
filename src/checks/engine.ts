/**
 * 검사 엔진: 카탈로그의 모든 검사를 범위(작품·화·축·대상)에 맞춰 돌리고, 셀마다 checked / skipped(사유) / not-applicable로 끝낸다.
 * 결과는 `.nh/index/findings.json`, `.nh/index/coverage.json`, `.nh/index/runs/<runId>.json`(모두 파생물)에 쓰고,
 * 질문은 질문 레인의 raiseQuestions로 넣는다(작품 락을 스스로 잡으므로 락 밖에서 부른다).
 * 작가 문서와 승인 원장은 쓰지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { NhError } from '../core/errors.js';
import { readJsonOr, withLock, writeJson } from '../core/fsx.js';
import { stableHash } from '../core/hash.js';
import { loadQuestions } from '../core/questions-file.js';
import {
  REVIEW_AXES,
  ReceiptSchema,
  type CoverageCell,
  type CoverageUnit,
  type Finding,
  type Question,
  type Receipt,
  type ReviewAxis,
  type Severity,
} from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';
import { expireQuestions, questionDedupKey, raiseQuestions, type RaiseResult } from '../questions/raise.js';
import { recommendSettings, type RecommendSettingsResult } from '../questions/settings.js';
import { CHECK_BY_ID, CHECK_CATALOG, SKIP_REASON_LABELS } from './catalog.js';
import { CHARACTER_CHECKS } from './character.js';
import { buildContext, norm, type CheckContext } from './context.js';
import { ENTITY_CHECKS } from './entity.js';
import { FACTION_CHECKS } from './faction.js';
import { ITEM_CHECKS } from './item.js';
import { KNOWLEDGE_CHECKS } from './knowledge.js';
import { PLACE_CHECKS } from './place.js';
import { PROMISE_CHECKS } from './promise.js';
import { RELATION_CHECKS } from './relation.js';
import { RULE_CHECKS } from './rule.js';
import { SOURCE_CHECKS } from './source.js';
import { STRUCTURE_CHECKS, TIMING_MEMO_KEY } from './structure.js';
import { STYLE_CHECKS } from './style.js';
import { TERM_CHECKS } from './term.js';
import { TIMELINE_CHECKS } from './timeline.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft, RunMode, RunScope } from './types.js';
import { chapterOfLocs, chapterOfUnit } from './util.js';

export const FINDINGS_PATH = `${NH_PATHS.index}/findings.json`;
export const COVERAGE_PATH = `${NH_PATHS.index}/coverage.json`;

export type RunState = Receipt['state'];

export interface FindingsFile {
  version: 1;
  runId: string;
  ts: string;
  indexHash: string;
  scope: RunScope;
  state: RunState;
  /** CoverageFile.stale과 같다. 두 파일은 같은 runId·indexHash로 함께 쓴다. */
  stale?: number;
  findings: Finding[];
}

export interface CoverageFile {
  version: 1;
  runId: string;
  ts: string;
  indexHash: string;
  scope: RunScope;
  state: RunState;
  /** 부분 실행에서 범위 밖 칸 중 지금 입력으로 확인되지 않은 칸 수(있으면 state는 미완). */
  stale?: number;
  cells: CoverageCell[];
}

/** 모든 검사 구현. 카탈로그의 id마다 정확히 하나. */
export const CHECK_SPECS: CheckSpec[] = [
  ...SOURCE_CHECKS,
  ...ENTITY_CHECKS,
  ...CHARACTER_CHECKS,
  ...RELATION_CHECKS,
  ...FACTION_CHECKS,
  ...PLACE_CHECKS,
  ...RULE_CHECKS,
  ...ITEM_CHECKS,
  ...STRUCTURE_CHECKS,
  ...KNOWLEDGE_CHECKS,
  ...PROMISE_CHECKS,
  ...TERM_CHECKS,
  ...STYLE_CHECKS,
  ...TIMELINE_CHECKS,
];

/** 카탈로그와 구현이 1:1인지 확인한다(빠진 검사가 조용히 통과하지 않게). */
export function assertRegistry(): void {
  const ids = CHECK_SPECS.map((s) => s.id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  const missing = CHECK_CATALOG.filter((c) => !ids.includes(c.id)).map((c) => c.id);
  const unknown = ids.filter((id) => !CHECK_BY_ID.has(id));
  if (dup.length || missing.length || unknown.length) {
    throw new Error(`검사 등록 불일치: 중복 ${dup.join(',') || '-'} / 구현 없음 ${missing.join(',') || '-'} / 카탈로그 없음 ${unknown.join(',') || '-'}`);
  }
}
assertRegistry();

// ───────────── 범위 ─────────────

const AXIS_ALIASES: Record<string, ReviewAxis> = {
  인물: 'character', 캐릭터: 'character',
  관계: 'relation',
  세력: 'faction', 조직: 'faction', '세력·조직': 'faction',
  장소: 'place', 지리: 'place', '장소·지리': 'place',
  규칙: 'rule', '세계 규칙': 'rule', 세계규칙: 'rule', 마법: 'rule',
  물건: 'item', 아이템: 'item',
  사건: 'timeline', 순서: 'timeline', 시간: 'timeline', 시간선: 'timeline', '작중 순서': 'timeline', '사건·작중 순서': 'timeline', 타임라인: 'timeline',
  지식: 'knowledge', 시점: 'knowledge', '시점·지식': 'knowledge',
  복선: 'promise', 약속: 'promise', '복선·약속': 'promise',
  용어: 'term', 호칭: 'term', 말투: 'term', '용어·호칭·말투': 'term',
  문체: 'style',
  구조: 'structure', '서사 구조': 'structure', 줄거리: 'structure',
  대상: 'entity', 이름: 'entity',
  문서: 'source', 원문: 'source',
};

export function parseAxis(target: string | undefined): ReviewAxis {
  const t = (target ?? '').trim();
  if ((REVIEW_AXES as readonly string[]).includes(t.toLowerCase())) return t.toLowerCase() as ReviewAxis;
  const a = AXIS_ALIASES[t] ?? AXIS_ALIASES[t.replace(/\s*축$/, '')];
  if (!a) throw new NhError('bad-scope', `어느 축인지 모르겠어요: “${t}”. 예: 인물, 관계, 세계 규칙, 사건, 복선, 용어`);
  return a;
}

/** "5", "5화", "7-9", "7~9화" → [from, to]. */
export function parseChapterRange(target: string | undefined): [number, number] {
  const m = (target ?? '').trim().match(/^(\d+)\s*화?\s*(?:[-~–]\s*(\d+)\s*화?)?$/);
  if (!m) throw new NhError('bad-scope', `몇 화인지 모르겠어요: “${target ?? ''}”. 예: 5, 5화, 7-9`);
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  return [Math.min(a, b), Math.max(a, b)];
}

interface ScopeFilter {
  checks: (id: string) => boolean;
  units: (u: CoverageUnit) => boolean;
  label: string;
}

function promiseChapters(ctx: CheckContext, id: string): number[] {
  const p = ctx.promises.find((x) => x.id === id);
  if (!p) return [];
  return [p.plantedIn, ...p.progress, ...(p.paidIn ? [p.paidIn] : [])].map((l) => l.chapter).filter((c): c is number => c !== undefined);
}

function scopeFilter(ctx: CheckContext, scope: RunScope): ScopeFilter {
  if (scope.mode === 'whole') return { checks: () => true, units: () => true, label: '작품 전체' };
  if (scope.mode === 'axis') {
    const axis = parseAxis(scope.target);
    return { checks: (id) => CHECK_BY_ID.get(id)!.axes.includes(axis), units: () => true, label: `${scope.target} 축` };
  }
  if (scope.mode === 'chapter') {
    const [from, to] = parseChapterRange(scope.target);
    const inRange = (n: number | undefined) => n !== undefined && n >= from && n <= to;
    const entityIn = (id: string) => [...ctx.entityChapters(id)].some(inRange) || promiseChapters(ctx, id).some(inRange);
    return {
      checks: () => true,
      units: (u) => {
        switch (u.type) {
          case 'chapter':
          case 'scene':
            return inRange(chapterOfUnit(u.id));
          case 'doc':
            return inRange(ctx.doc(u.id)?.meta.chapterNo);
          case 'entity':
            return entityIn(u.id);
          case 'pair':
            return u.id.split('+').some(entityIn);
          case 'work':
            return true;
        }
      },
      label: from === to ? `${from}화` : `${from}~${to}화`,
    };
  }
  // entity
  const t = (scope.target ?? '').trim();
  const ids = new Set([...ctx.lookup(t), ...ctx.promises.filter((p) => norm(p.label) === norm(t) || p.id === t).map((p) => p.id)]);
  if (ids.size === 0) throw new NhError('bad-scope', `“${t}”라는 대상을 색인에서 찾지 못했어요. 설정집 이름이나 별칭으로 말해 주세요.`);
  const chapters = new Set([...ids].flatMap((id) => [...ctx.entityChapters(id), ...promiseChapters(ctx, id)]));
  return {
    checks: () => true,
    units: (u) => {
      switch (u.type) {
        case 'entity':
          return ids.has(u.id);
        case 'pair':
          return u.id.split('+').some((x) => ids.has(x));
        case 'scene':
          return [...ids].some((id) => ctx.sceneEntities(u.id).has(id));
        case 'chapter':
          return chapters.has(chapterOfUnit(u.id) ?? -1);
        default:
          return false;
      }
    },
    label: `‘${[...ids].map((id) => ctx.label(id)).join(', ')}’ 관련`,
  };
}

// ───────────── 결과 만들기 ─────────────

const SEVERITY_ORDER: Record<Severity, number> = { 오류: 0, 의심: 1, 주의: 2, 참고: 3 };

function unitKey(checkId: string, u: CoverageUnit): string {
  return `${checkId}|${u.type}|${u.id}`;
}

export function resultText(o: CellOutcome): string | undefined {
  if (o.status !== 'checked') return undefined;
  const f = o.findings?.length ?? 0;
  const q = o.questions?.length ?? 0;
  const parts: string[] = [];
  if (f) parts.push(`지적 ${f}`);
  if (q) parts.push(`질문 ${q}`);
  const base = parts.length ? parts.join(' · ') : '통과';
  return o.note ? `${base} (${o.note})` : base;
}

function toFinding(checkId: string, unit: CoverageUnit, d: FindingDraft): Finding {
  const chapter = d.chapter ?? chapterOfUnit(unit.id) ?? chapterOfLocs(d.evidence);
  const id = `F-${stableHash({ checkId, unit, title: d.title, ev: d.evidence.map((l) => `${l.doc}:${l.normSha}`) }).slice(0, 12)}`;
  return {
    id,
    checkId,
    severity: d.severity,
    ...(d.baseSeverity && d.severity === '의심' ? { baseSeverity: d.baseSeverity } : {}),
    title: d.title,
    why: d.why,
    evidence: d.evidence,
    refs: [...new Set(d.refs ?? [])],
    fixOptions: d.fixOptions ?? [],
    unit,
    ...(chapter !== undefined ? { chapter } : {}),
  };
}

/**
 * 부분 실행에서 범위 밖 칸의 지난 결과를 이어 쓴다. 지금 색인으로 계산한 입력 지문이 지난 칸과 같은 것만 이어 쓰고
 * (지적도 그 칸의 것만), 사라진 칸은 버린다. 입력이 바뀌었거나 지난 결과가 없는 칸은 `stale`로 센다.
 */
export function carryOver(
  prevCov: Pick<CoverageFile, 'cells'> | null,
  prevFind: Pick<FindingsFile, 'findings'> | null,
  outside: ReadonlyMap<string, string>,
  unverifiable: ReadonlySet<string>,
): { cells: CoverageCell[]; findings: Finding[]; stale: number } {
  const cells = (prevCov?.cells ?? []).filter((c) => outside.get(unitKey(c.checkId, c.unit)) === c.inputHash);
  const kept = new Set(cells.map((c) => unitKey(c.checkId, c.unit)));
  const findings = (prevFind?.findings ?? []).filter((f) => kept.has(unitKey(f.checkId, f.unit)));
  return { cells, findings, stale: outside.size - kept.size + unverifiable.size };
}

export function runState(cells: { status: CoverageCell['status'] }[], unresolved: number): RunState {
  if (unresolved > 0) return '미완';
  return cells.some((c) => c.status === 'skipped') ? '완료(누락 있음)' : '완전';
}

/** 작가에게 보일 칸 이름(id·해시 없이). */
export function unitLabel(ctx: CheckContext | null, u: CoverageUnit): string {
  switch (u.type) {
    case 'work':
      return '작품 전체';
    case 'chapter':
      return `${chapterOfUnit(u.id) ?? '?'}화`;
    case 'scene': {
      const m = u.id.match(/^ch:(\d+)\/s:(\d+)$/);
      return m ? `${m[1]}화 ${m[2]}장면` : '장면';
    }
    case 'doc': {
      const d = ctx?.doc(u.id);
      return d?.meta.path ?? d?.meta.title ?? u.id;
    }
    case 'entity': {
      if (!ctx) return '대상';
      const p = ctx.promises.find((x) => x.id === u.id);
      return p ? `복선 ‘${p.label}’` : ctx.label(u.id);
    }
    case 'pair':
      return u.id.split('+').map((x) => (ctx ? ctx.label(x) : x)).join('–');
  }
}

// ───────────── 실행 ─────────────

export interface CheckRunOptions {
  scope: RunScope;
}

export interface CheckRunResult {
  runId: string;
  scope: RunScope;
  scopeLabel: string;
  state: RunState;
  indexHash: string;
  cells: CoverageCell[];
  findings: Finding[];
  questions: Question[];
  raise: Pick<RaiseResult, 'raised' | 'merged'> & { suppressed: number };
  errors: { checkId: string; message: string }[];
  /** 칸 이름(작가용) — 요약에 쓴다. */
  labels: Map<string, string>;
}

function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `run-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${randomBytes(3).toString('hex')}`;
}

function dedupeDrafts(drafts: QuestionDraft[]): QuestionDraft[] {
  const by = new Map<string, QuestionDraft>();
  for (const d of drafts) {
    const k = questionDedupKey(d);
    const prev = by.get(k);
    if (!prev) {
      by.set(k, { ...d, evidence: [...(d.evidence ?? [])] });
      continue;
    }
    const seen = new Set(prev.evidence!.map((l) => `${l.doc}|${l.charStart}|${l.charEnd}`));
    for (const l of d.evidence ?? []) if (!seen.has(`${l.doc}|${l.charStart}|${l.charEnd}`)) prev.evidence!.push(l);
    if (d.priority?.impact) prev.priority = { ...(prev.priority ?? {}), impact: true };
  }
  return [...by.values()];
}

export async function runChecks(ws: Workspace, opts: CheckRunOptions): Promise<CheckRunResult> {
  const scope: RunScope = { mode: opts.scope.mode, ...(opts.scope.target ? { target: opts.scope.target } : {}) };
  // 작품 기준값 추천 초안을 먼저 갱신한다(초안은 질문 레인 파일, 작가 문서·원장 아님).
  let rec: RecommendSettingsResult | null = null;
  try {
    rec = await recommendSettings(ws);
  } catch {
    rec = null;
  }
  const ctx = await buildContext(ws);
  ctx.memoize(TIMING_MEMO_KEY, () => rec);
  const filter = scopeFilter(ctx, scope);

  const runId = newRunId();
  const ts = new Date().toISOString();
  const cells: CoverageCell[] = [];
  const findings: Finding[] = [];
  const drafts: QuestionDraft[] = [];
  const errors: { checkId: string; message: string }[] = [];
  const labels = new Map<string, string>();
  let unresolved = 0;
  // 범위 밖 칸의 지금 입력 지문(부분 실행에서 지난 결과를 이어 쓸지 가른다). 평가가 실패한 범위 밖 검사는 확인할 수 없다.
  const outside = new Map<string, string>();
  const outsideUnverifiable = new Set<string>();

  for (const spec of CHECK_SPECS) {
    const inScope = filter.checks(spec.id);
    const def = CHECK_BY_ID.get(spec.id)!;
    let outs: CellOutcome[];
    try {
      outs = await spec.evaluate(ctx);
    } catch (err) {
      if (!inScope) {
        outsideUnverifiable.add(spec.id);
        continue;
      }
      errors.push({ checkId: spec.id, message: (err as Error).message });
      // 단위 목록조차 못 만들었으면 칸을 알 수 없다 → 미결로 센다
      unresolved++;
      continue;
    }
    const seen = new Set<string>();
    for (const o of outs) {
      const k = unitKey(spec.id, o.unit);
      const inputHash = stableHash({ check: `${spec.id}@${def.version}`, unit: o.unit, deps: o.deps ?? null });
      if (!inScope || !filter.units(o.unit)) {
        outside.set(k, inputHash);
        continue;
      }
      if (seen.has(k)) {
        errors.push({ checkId: spec.id, message: `같은 칸이 두 번 나왔어요(${o.unit.type})` });
        continue;
      }
      seen.add(k);
      labels.set(`${o.unit.type}|${o.unit.id}`, unitLabel(ctx, o.unit));
      const result = resultText(o);
      cells.push({
        checkId: spec.id,
        checkVersion: def.version,
        unit: o.unit,
        status: o.status,
        ...(o.reason ? { reason: o.reason } : {}),
        ...(result ? { result } : {}),
        inputHash,
      });
      if (o.status === 'checked') for (const f of o.findings ?? []) findings.push(toFinding(spec.id, o.unit, f));
      for (const q of o.questions ?? []) drafts.push(q);
    }
  }

  const state = runState(cells, unresolved);
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.chapter ?? 0) - (b.chapter ?? 0) || (a.id < b.id ? -1 : 1));

  // 질문 넣기(락 밖). 근거가 사라진 질문 정리는 실행 끝에 한 번.
  const unique = dedupeDrafts(drafts);
  const raise = unique.length ? await raiseQuestions(ws, unique) : { raised: [], merged: [], suppressed: [], resurfaced: [] };
  await expireQuestions(ws);
  const qfile = await loadQuestions(ws);
  const wantKeys = new Set(unique.map((d) => questionDedupKey(d)));
  const questions = qfile.questions.filter((q) => (q.status === 'open' || q.status === 'deferred') && wantKeys.has(q.dedupKey ?? questionDedupKey(q)));

  const indexHash = ctx.idx.indexHash;
  await withLock(ws.abs(NH_PATHS.lock), async () => {
    let allCells = cells;
    let allFindings = findings;
    let stale = 0;
    if (scope.mode !== 'whole') {
      const prevCov = await readJsonOr<CoverageFile | null>(ws.abs(COVERAGE_PATH), null);
      const prevFind = await readJsonOr<FindingsFile | null>(ws.abs(FINDINGS_PATH), null);
      const carried = carryOver(prevCov, prevFind, outside, outsideUnverifiable);
      stale = carried.stale;
      allCells = [...carried.cells, ...cells];
      allFindings = [...carried.findings, ...findings];
      allFindings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.chapter ?? 0) - (b.chapter ?? 0) || (a.id < b.id ? -1 : 1));
    }
    // 범위 밖에 지금 입력으로 보지 않은 칸이 남아 있으면 작품 전체 결과는 미완이다(옛 통과를 지금 것처럼 남기지 않는다).
    const fileState: RunState = scope.mode === 'whole' ? state : stale > 0 ? '미완' : runState(allCells, unresolved);
    const staleField = stale > 0 ? { stale } : {};
    const cov: CoverageFile = { version: 1, runId, ts, indexHash, scope, state: fileState, ...staleField, cells: allCells };
    const fnd: FindingsFile = { version: 1, runId, ts, indexHash, scope, state: fileState, ...staleField, findings: allFindings };
    await writeJson(ws.abs(COVERAGE_PATH), cov);
    await writeJson(ws.abs(FINDINGS_PATH), fnd);
    const receipt: Receipt = ReceiptSchema.parse({
      runId,
      ts,
      scope: { ...scope, label: filter.label, ...(errors.length ? { errors } : {}) },
      indexHash,
      cells,
      findings,
      questionIds: questions.map((q) => q.id),
      state,
    });
    await writeJson(ws.abs(`${NH_PATHS.runs}/${runId}.json`), receipt);
  });

  return {
    runId,
    scope,
    scopeLabel: filter.label,
    state,
    indexHash,
    cells,
    findings,
    questions,
    raise: { raised: raise.raised, merged: raise.merged, suppressed: raise.suppressed.length },
    errors,
    labels,
  };
}

// ───────────── 요약(도구 응답) ─────────────

export interface CheckSummary {
  state: RunState;
  scope: string;
  counts: { 오류: number; 주의: number; 참고: number; 의심: number; 질문: number; checked: number; skipped: number; notApplicable: number };
  topFindings: { severity: Severity; title: string; why: string; chapter?: number; evidence: { doc: string; quote: string }[]; fixOptions: string[] }[];
  questions: { displayNo?: number; kind: string; question: string; options: string[] }[];
  skipped: { reason: string; label: string; count: number; examples: string[]; hint: string }[];
  notApplicableCount: number;
  /** AI 판단 대기 칸(에이전트용 안내). 판단 과제는 nh_judgment_tasks로 받는다. */
  judgmentPending?: { count: number; byCheck: { checkId: string; title: string; count: number }[]; next: string };
  errors?: string[];
}

export function summarize(run: CheckRunResult): { text: string; data: CheckSummary } {
  const counts = { 오류: 0, 주의: 0, 참고: 0, 의심: 0, 질문: run.questions.length, checked: 0, skipped: 0, notApplicable: 0 };
  for (const f of run.findings) counts[f.severity]++;
  const skippedBy = new Map<string, CoverageCell[]>();
  for (const c of run.cells) {
    if (c.status === 'checked') counts.checked++;
    else if (c.status === 'not-applicable') counts.notApplicable++;
    else {
      counts.skipped++;
      const r = c.reason ?? 'unknown';
      if (!skippedBy.has(r)) skippedBy.set(r, []);
      skippedBy.get(r)!.push(c);
    }
  }
  const skipped = [...skippedBy.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([reason, cs]) => {
      const lab = SKIP_REASON_LABELS[reason];
      const examples = [...new Set(cs.map((c) => `${CHECK_BY_ID.get(c.checkId)?.title ?? '검사'} — ${run.labels.get(`${c.unit.type}|${c.unit.id}`) ?? c.unit.type}`))].slice(0, 3);
      return { reason, label: lab?.label ?? reason, count: cs.length, examples, hint: lab?.fix ?? '' };
    });
  const topFindings = run.findings.slice(0, 10).map((f) => ({
    severity: f.severity,
    title: f.title,
    why: f.why,
    ...(f.chapter !== undefined ? { chapter: f.chapter } : {}),
    evidence: f.evidence.slice(0, 4).map((l) => ({ doc: l.doc, quote: l.quote })),
    fixOptions: f.fixOptions,
  }));
  const questions = run.questions.map((q) => ({ ...(q.displayNo !== undefined ? { displayNo: q.displayNo } : {}), kind: q.kind, question: q.question, options: q.options }));
  const parts = [`${run.scopeLabel} 검수 ${run.state}`];
  const sev = (['오류', '의심', '주의', '참고'] as const).filter((s) => counts[s] > 0).map((s) => `${s} ${counts[s]}`);
  parts.push(sev.length ? sev.join(', ') : '지적 없음');
  if (counts.질문) parts.push(`질문 ${counts.질문}`);
  parts.push(`확인 ${counts.checked}칸 · 못 본 칸 ${counts.skipped} · 해당 없음 ${counts.notApplicable}`);
  const pending = skippedBy.get('needs-model-judgment') ?? [];
  const byCheck = new Map<string, number>();
  for (const c of pending) byCheck.set(c.checkId, (byCheck.get(c.checkId) ?? 0) + 1);
  if (pending.length) parts.push(`AI 판단 대기 ${pending.length}칸`);
  const text = `${parts.join(' — ')}.${run.errors.length ? ` 검사 ${run.errors.length}개가 실패했어요.` : ''}`;
  return {
    text,
    data: {
      state: run.state,
      scope: run.scopeLabel,
      counts,
      topFindings,
      questions,
      skipped,
      notApplicableCount: counts.notApplicable,
      ...(pending.length
        ? {
          judgmentPending: {
            count: pending.length,
            byCheck: [...byCheck.entries()].map(([checkId, count]) => ({ checkId, title: CHECK_BY_ID.get(checkId)?.title ?? checkId, count })),
            next: '판단 패스: nh_judgment_tasks로 과제를 받아(화별로 나눠 서브에이전트 병렬 가능) 원문을 nh_source_get으로 읽고 nh_judgment_submit으로 낸 뒤 nh_check를 다시 돌린다.',
          },
        }
        : {}),
      ...(run.errors.length ? { errors: run.errors.map((e) => `${CHECK_BY_ID.get(e.checkId)?.title ?? e.checkId}: ${e.message}`) } : {}),
    },
  };
}

export async function loadFindings(ws: Workspace): Promise<FindingsFile | null> {
  return readJsonOr<FindingsFile | null>(ws.abs(FINDINGS_PATH), null);
}

export async function loadCoverage(ws: Workspace): Promise<CoverageFile | null> {
  return readJsonOr<CoverageFile | null>(ws.abs(COVERAGE_PATH), null);
}

export type { RunMode, RunScope };
