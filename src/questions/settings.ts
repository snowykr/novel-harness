/**
 * 작품 기준값과 항목별 시점 추천(question-loop.md §1.1).
 * 고정 기본값은 없다. core가 색인(아크·전환점·화 카드·현재 화)에서 근거와 함께 추천 초안을 만들고,
 * 모델이 다듬어 제출할 수 있다. 초안은 `.nh/settings-drafts.json`에만 있고 원장에는 없다.
 * 초안 값에 기댄 결과는 참고·질문까지만 낼 수 있다(`capSeverityForDraft`).
 */
import path from 'node:path';
import { readJsonOr, writeJson, withLock } from '../core/fsx.js';
import { stableHash } from '../core/hash.js';
import { computeIndex } from '../core/index-build.js';
import { foldSettings, readDecisions } from '../core/ledger.js';
import { splitParagraphs, verifyQuote } from '../core/locator.js';
import { loadQuestions, saveQuestions } from '../core/questions-file.js';
import { loadRegistry, readSource } from '../core/sources.js';
import {
  RecommendationSchema,
  WORK_SETTING_KEYS,
  WORK_SETTING_UNITS,
  WorkSettingKeySchema,
  type ArcObs,
  type BasisRef,
  type ChapterCardObs,
  type CurrentIndex,
  type PromiseObs,
  type Recommendation,
  type Severity,
  type SourceRegistry,
  type WorkSettingKey,
  type WorkSettings,
} from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';
import { currentChapterOf } from './common.js';

export const SETTINGS_DRAFTS_PATH = '.nh/settings-drafts.json';

/** 작가에게 보이는 기준값 이름. */
export const SETTING_NAMES: Record<WorkSettingKey, string> = {
  staleGap: '방치 알림',
  resurfaceGap: '보류한 질문 다시 묻기',
  deferCap: '보류 횟수 상한',
  softTargetMargin: '회수 계획 여유',
  tensionWindow: '긴장 정체 구간',
  lengthBand: '분량 편차 허용 폭',
  expositionChars: '설명 문단 길이',
  unregisteredMentions: '미등록 인물 알림',
  approxWidening: '대략 표현 확장 폭',
};

export interface SettingsDraftsFile {
  version: 1;
  /** 작품 기준값 초안. */
  drafts: Partial<Record<WorkSettingKey, Recommendation>>;
  /** 누가 만든 초안인지(core 계산 또는 모델 제출). */
  by?: Partial<Record<WorkSettingKey, 'core' | 'model'>>;
  /** 항목별 시점 초안(`payoffWindow:<복선 id>`, `resurfaceAt:<질문 id>`). */
  targets?: Record<string, Recommendation>;
  targetsBy?: Record<string, 'core' | 'model'>;
}

export async function loadSettingsDrafts(ws: Workspace): Promise<SettingsDraftsFile> {
  const raw = await readJsonOr<SettingsDraftsFile | null>(ws.abs(SETTINGS_DRAFTS_PATH), null);
  if (!raw || raw.version !== 1 || typeof raw.drafts !== 'object') return { version: 1, drafts: {}, by: {}, targets: {}, targetsBy: {} };
  const drafts: SettingsDraftsFile['drafts'] = {};
  for (const [k, v] of Object.entries(raw.drafts)) {
    const key = WorkSettingKeySchema.safeParse(k);
    const rec = RecommendationSchema.safeParse(v);
    if (key.success && rec.success) drafts[key.data] = rec.data;
  }
  const targets: Record<string, Recommendation> = {};
  for (const [k, v] of Object.entries(raw.targets ?? {})) {
    const rec = RecommendationSchema.safeParse(v);
    if (rec.success) targets[k] = rec.data;
  }
  return { version: 1, drafts, by: raw.by ?? {}, targets, targetsBy: raw.targetsBy ?? {} };
}

async function saveSettingsDrafts(ws: Workspace, file: SettingsDraftsFile): Promise<void> {
  await writeJson(ws.abs(SETTINGS_DRAFTS_PATH), file);
}

/**
 * 검사가 쓰는 작품 기준값: 확정값(원장의 setting 결정) + 확정값이 없는 키의 추천 초안.
 * 둘 다 없는 키는 없다(기본값을 채우지 않는다 → 그 값에 기대는 셀은 skipped(answer-pending)).
 */
export async function loadWorkSettings(ws: Workspace): Promise<WorkSettings> {
  const [decisions, drafts] = await Promise.all([readDecisions(ws), loadSettingsDrafts(ws)]);
  const out = foldSettings(decisions);
  for (const d of decisions) {
    if (d.op !== 'setting') continue;
    const key = WorkSettingKeySchema.safeParse(d.targets[0]);
    const rec = RecommendationSchema.safeParse(d.payload?.recommendation);
    if (key.success && rec.success && out[key.data]?.decisionId === d.id) out[key.data]!.recommendation = rec.data;
  }
  for (const key of WORK_SETTING_KEYS) {
    if (out[key]) continue;
    const rec = drafts.drafts[key];
    if (!rec) continue;
    out[key] = { status: 'draft', recommendation: rec, ...(rec.value !== undefined ? { value: rec.value } : {}) };
  }
  return out;
}

export function isDraft(settings: WorkSettings, key: WorkSettingKey): boolean {
  return settings[key]?.status === 'draft';
}

/** 초안 기준값에 기댄 결과의 등급 상한: 주의·오류는 참고로 내린다(의심은 질문으로 가므로 그대로). */
export function capSeverityForDraft(severity: Severity, draft: boolean): Severity {
  if (!draft) return severity;
  return severity === '오류' || severity === '주의' ? '참고' : severity;
}

// ───────────────────────── 추천 입력 수집 ─────────────────────────

interface ArcInfo {
  label: string;
  from: number;
  to: number;
  turningPoints: number[];
  basis?: BasisRef;
}

export interface RecommendContext {
  current: number;
  /** 계획된 마지막 화(아크·화 카드의 최대). 없으면 undefined. */
  plannedLast?: number;
  arcs: ArcInfo[];
  /** 전환점 화(중복 없음, 오름차순). */
  turningPoints: number[];
  chapterLengths: Map<number, number>;
  /** 최신 원고 화의 첫 문단(아크 정보가 없을 때의 근거). */
  latestBasis?: BasisRef;
  longestParagraph?: { chars: number; chapter: number; basis: BasisRef };
  approxGaps: number;
  promises: PromiseObs[];
  /** 아크·화 카드·현재 화 해시(§1.1 basisHash). */
  basisHash: string;
  index: CurrentIndex;
  reg: SourceRegistry;
}

function basisOf(o: { evidence: { doc: string; quote: string }[] }): BasisRef | undefined {
  const e = o.evidence[0];
  return e ? { doc: e.doc, quote: e.quote } : undefined;
}

export async function gatherRecommendContext(ws: Workspace): Promise<RecommendContext> {
  const [index, reg] = await Promise.all([computeIndex(ws), loadRegistry(ws)]);
  const current = currentChapterOf(reg);
  const live = index.observations.filter((o) => o.status !== 'rejected');
  const arcs: ArcInfo[] = live
    .filter((o): o is ArcObs => o.axis === 'arc' && !!o.chapters)
    .map((a) => {
      const info: ArcInfo = {
        label: a.label,
        from: a.chapters!.from,
        to: a.chapters!.to,
        turningPoints: a.turningPoints.map((t) => t.chapter).filter((c): c is number => c !== undefined),
      };
      const b = basisOf(a);
      if (b) info.basis = b;
      return info;
    })
    .sort((a, b) => a.from - b.from);
  const cards = live.filter((o): o is ChapterCardObs => o.axis === 'chapterCard');
  const turningPoints = [...new Set(arcs.flatMap((a) => a.turningPoints))].sort((a, b) => a - b);
  const plannedCandidates = [...arcs.map((a) => a.to), ...cards.filter((c) => c.source === 'plan').map((c) => c.chapterNo)];
  const plannedLast = plannedCandidates.length > 0 ? Math.max(...plannedCandidates) : undefined;

  const chapterLengths = new Map<number, number>();
  let latestBasis: BasisRef | undefined;
  let longest: RecommendContext['longestParagraph'];
  const manuscripts = reg.docs.filter((d) => d.kind === '원고' && !d.readError && d.chapterNo).sort((a, b) => a.chapterNo! - b.chapterNo!);
  for (const d of manuscripts) {
    chapterLengths.set(d.chapterNo!, d.length);
    let text: string;
    try {
      text = (await readSource(ws, d.id, reg)).text;
    } catch {
      continue;
    }
    const paras = splitParagraphs(text).filter((p) => !/^#/.test(p.text.trim()));
    const first = paras[0];
    if (first && d.chapterNo === current) latestBasis = { doc: d.id, quote: first.text.trim() };
    for (const p of paras) {
      const t = p.text.trim();
      if (!longest || t.length > longest.chars) longest = { chars: t.length, chapter: d.chapterNo!, basis: { doc: d.id, quote: t } };
    }
  }
  const approxGaps = live.filter((o) => o.axis === 'orderConstraint' && o.gap?.approx).length;
  const promises = live.filter((o): o is PromiseObs => o.axis === 'promise');
  const basisHash = stableHash({
    arcs: arcs.map((a) => [a.label, a.from, a.to, a.turningPoints]),
    cards: cards.map((c) => [c.chapterNo, c.source]).sort(),
    current,
  });
  return {
    current,
    ...(plannedLast !== undefined ? { plannedLast } : {}),
    arcs,
    turningPoints,
    chapterLengths,
    ...(latestBasis ? { latestBasis } : {}),
    ...(longest ? { longestParagraph: longest } : {}),
    approxGaps,
    promises,
    basisHash,
    index,
    reg,
  };
}

// ───────────────────────── core 추천 계산 ─────────────────────────

function currentArc(ctx: RecommendContext): ArcInfo | undefined {
  return ctx.arcs.find((a) => a.from <= ctx.current && ctx.current <= a.to) ?? [...ctx.arcs].reverse().find((a) => a.to <= ctx.current);
}

function avgGap(tps: number[]): number | undefined {
  if (tps.length < 2) return undefined;
  let sum = 0;
  for (let i = 1; i < tps.length; i++) sum += tps[i]! - tps[i - 1]!;
  return Math.max(1, Math.round(sum / (tps.length - 1)));
}

function rec(
  ctx: RecommendContext,
  item: string,
  scope: 'work' | 'target',
  unit: NonNullable<Recommendation['unit']>,
  reason: string,
  confidence: Recommendation['confidence'],
  basis: BasisRef | undefined,
  val: { value?: number; window?: { from: number; to: number } },
): Recommendation {
  return {
    item,
    scope,
    unit,
    reason,
    confidence,
    basis: basis ? [basis] : [],
    basisHash: ctx.basisHash,
    status: 'draft',
    ...(val.value !== undefined ? { value: val.value } : {}),
    ...(val.window ? { window: val.window } : {}),
  };
}

/** 작품 기준값 추천 초안을 계산한다. 근거가 전혀 없으면(원고도 아크도 없음) 그 키는 추천하지 않는다. */
export function computeSettingRecommendations(ctx: RecommendContext, deferHistory: number[]): Partial<Record<WorkSettingKey, Recommendation>> {
  const out: Partial<Record<WorkSettingKey, Recommendation>> = {};
  if (ctx.current === 0 && ctx.arcs.length === 0) return out;
  const arc = currentArc(ctx);
  const arcLen = arc ? arc.to - arc.from + 1 : Math.max(ctx.current, 1);
  const arcBasis = arc?.basis ?? ctx.latestBasis;
  const conf: Recommendation['confidence'] = arc ? 'medium' : 'low';
  const arcPhrase = arc ? `현재 아크 '${arc.label}'가 ${arcLen}화(${arc.from}~${arc.to}화)라` : `아크 정보가 없어 지금까지 쓴 ${ctx.current}화만 보고 골랐어요.`;
  const gap = avgGap(ctx.turningPoints);
  const tpText = ctx.turningPoints.map((t) => `${t}화`).join('·');

  const stale = Math.max(2, Math.round(arcLen / 2));
  out.staleGap = rec(ctx, 'staleGap', 'work', '화',
    arc ? `${arcPhrase} 절반쯤인 ${stale}화 동안 안 나오면 독자가 잊기 쉬워요.` : `${arcPhrase} 그 절반쯤인 ${stale}화 동안 안 나오면 잊기 쉬워요.`,
    conf, arcBasis, { value: stale });

  const resurface = gap ?? Math.max(2, Math.round(arcLen / 3));
  out.resurfaceGap = rec(ctx, 'resurfaceGap', 'work', '화',
    gap ? `전환점이 ${tpText}에 있어 평균 ${gap}화 간격이에요. 다음 전환점 뒤쯤 다시 묻는 게 자연스러워요.` : `${arc ? arcPhrase : `지금 ${ctx.current}화까지라`} 대략 ${resurface}화 뒤에 다시 물으면 흐름을 덜 끊어요.`,
    gap ? conf : 'low', arcBasis, { value: resurface });

  const tension = gap ?? Math.max(2, Math.round(arcLen / 4));
  out.tensionWindow = rec(ctx, 'tensionWindow', 'work', '화',
    gap ? `전환점(${tpText}) 간격이 평균 ${gap}화라 그보다 길게 긴장이 같으면 정체로 볼게요.` : `${arc ? arcPhrase : `지금 ${ctx.current}화까지라`} ${tension}화 넘게 긴장이 같으면 정체로 볼게요.`,
    gap ? conf : 'low', arcBasis, { value: tension });

  const margin = Math.max(1, Math.round(arcLen / 5));
  out.softTargetMargin = rec(ctx, 'softTargetMargin', 'work', '화',
    `${arc ? arcPhrase : `지금 ${ctx.current}화까지라`} 계획보다 ${margin}화쯤 늦어지는 건 흐름 안으로 볼게요.`,
    conf, arcBasis, { value: margin });

  const answeredDefers = deferHistory.filter((n) => n > 0);
  const cap = answeredDefers.length > 0 ? Math.max(2, Math.max(...answeredDefers) + 1) : 2;
  out.deferCap = rec(ctx, 'deferCap', 'work', '회',
    answeredDefers.length > 0
      ? `지금까지 보류한 질문은 ${Math.max(...answeredDefers)}번 안에 답하셨어요(지금 ${ctx.current}화). ${cap}번까지만 다시 물을게요.`
      : `보류 이력이 아직 없어 ${cap}번까지만 다시 묻는 것으로 시작해요(지금 ${ctx.current}화).`,
    answeredDefers.length > 0 ? 'medium' : 'low', arcBasis, { value: cap });

  const lens = [...ctx.chapterLengths.entries()].filter(([, l]) => l > 0);
  if (lens.length >= 2) {
    const mean = lens.reduce((s, [, l]) => s + l, 0) / lens.length;
    const maxDev = Math.max(...lens.map(([, l]) => (Math.abs(l - mean) / mean) * 100));
    const band = Math.min(60, Math.max(10, Math.ceil(maxDev / 5) * 5 + 5));
    const first = Math.min(...lens.map(([c]) => c));
    const last = Math.max(...lens.map(([c]) => c));
    out.lengthBand = rec(ctx, 'lengthBand', 'work', '%',
      `${first}~${last}화 분량이 평균 ${Math.round(mean).toLocaleString('ko-KR')}자 대비 ±${Math.ceil(maxDev)}% 안에 있어요. 여유를 두고 ±${band}%로 볼게요.`,
      lens.length >= 5 ? 'medium' : 'low', ctx.latestBasis ?? arcBasis, { value: band });
  }

  if (ctx.longestParagraph) {
    const lp = ctx.longestParagraph;
    const chars = Math.max(300, Math.ceil((lp.chars * 1.15) / 100) * 100);
    out.expositionChars = rec(ctx, 'expositionChars', 'work', '자',
      `원고에서 가장 긴 문단이 ${lp.chars.toLocaleString('ko-KR')}자(${lp.chapter}화)라 그보다 조금 긴 ${chars.toLocaleString('ko-KR')}자부터 알려 드릴게요.`,
      'low', lp.basis, { value: chars });
  }

  const mentions = ctx.current <= 10 ? 2 : 3;
  out.unregisteredMentions = rec(ctx, 'unregisteredMentions', 'work', '회',
    `지금 ${ctx.current}화까지라 조연이 ${mentions}번 나오면 설정집에 올릴지 여쭤볼게요.`,
    'low', ctx.latestBasis ?? arcBasis, { value: mentions });

  out.approxWidening = rec(ctx, 'approxWidening', 'work', '배',
    ctx.approxGaps > 0
      ? `대략 표현으로 적힌 간격이 ${ctx.approxGaps}곳 있어요(지금 ${ctx.current}화까지). '며칠' 같은 말을 2배 폭까지 넓혀 볼게요.`
      : `대략 표현으로 적힌 간격이 아직 없어 '며칠' 같은 말을 2배 폭까지 넓혀 보는 것으로 시작해요(지금 ${ctx.current}화까지).`,
    ctx.approxGaps > 0 ? 'medium' : 'low', arcBasis, { value: 2 });
  return out;
}

/** 회수 계획이 없는 복선마다 회수 창 추천. 창은 항상 현재 마지막 화 뒤를 가리킨다. */
export function computePayoffWindows(ctx: RecommendContext): { promiseId: string; label: string; recommendation: Recommendation }[] {
  const out: { promiseId: string; label: string; recommendation: Recommendation }[] = [];
  const cur = ctx.current;
  const arc = currentArc(ctx);
  const arcLen = arc ? arc.to - arc.from + 1 : Math.max(cur, 1);
  for (const p of ctx.promises) {
    if (p.paidIn || p.softTarget || (p.plan && p.plan.trim()) || p.state === 'paid' || p.state === 'dropped' || p.state === '미끼') continue;
    const nextTp = ctx.turningPoints.find((t) => t > cur);
    let window: { from: number; to: number };
    let reason: string;
    let confidence: Recommendation['confidence'];
    let basis: BasisRef | undefined;
    if (nextTp !== undefined) {
      const tpArc = ctx.arcs.find((a) => a.turningPoints.includes(nextTp));
      const at = nextTp - 1 > cur ? nextTp - 1 : nextTp;
      window = { from: at, to: at };
      reason = at < nextTp
        ? `${tpArc ? `'${tpArc.label}' ` : ''}전환점이 ${nextTp}화라 그 직전인 ${at}화 무렵 회수를 추천해요.`
        : `${tpArc ? `'${tpArc.label}' ` : ''}전환점인 ${nextTp}화 무렵 회수를 추천해요.`;
      confidence = 'medium';
      basis = tpArc?.basis;
    } else if (ctx.plannedLast !== undefined && ctx.plannedLast > cur) {
      window = { from: Math.max(cur + 1, ctx.plannedLast - 1), to: ctx.plannedLast };
      reason = `계획된 마지막 화가 ${ctx.plannedLast}화라 그 무렵(${window.from}~${window.to}화) 회수를 추천해요.`;
      confidence = 'low';
      basis = arc?.basis ?? ctx.latestBasis;
    } else {
      const span = Math.max(2, Math.round(arcLen / 2));
      window = { from: cur + 1, to: cur + span };
      reason = `아크 계획이 ${cur}화까지만 있어 다음 ${window.from}~${window.to}화 무렵을 추천해요. 다음 아크 계획이 생기면 다시 추천할게요.`;
      confidence = 'low';
      basis = arc?.basis ?? ctx.latestBasis;
    }
    if (!basis) basis = basisOf(p);
    out.push({ promiseId: p.id, label: p.label, recommendation: rec(ctx, 'payoffWindow', 'target', '화', reason, confidence, basis, { window }) });
  }
  return out;
}

// ───────────────────────── 추천 검증(§1.1 core 검증) ─────────────────────────

/**
 * 추천을 결정론적으로 검증한다. 하나라도 실패하면 오류 문장 목록(한국어)을 돌려준다(→ 추천을 버리고 추천 없이 묻는다).
 * 1) basis가 모두 지금 원문에 있고 rationale이 화 번호나 근거 문서 이름을 가리킨다
 * 2) 값이 논리적으로 가능하다(앞으로의 시점은 현재 화 뒤, 계획된 마지막 화 안)
 * 3) unit이 기준값 키의 단위와 같다
 */
export async function validateRecommendation(ws: Workspace, ctx: RecommendContext, r: Recommendation): Promise<string[]> {
  const errors: string[] = [];
  const item = r.item ?? '';
  const settingKey = WorkSettingKeySchema.safeParse(item);
  const isFuture = item === 'payoffWindow' || item === 'resurfaceAt';
  if (!settingKey.success && !isFuture) errors.push(`알 수 없는 추천 항목이에요: ${item}`);
  // 3) 단위
  const expectedUnit = settingKey.success ? WORK_SETTING_UNITS[settingKey.data] : isFuture ? '화' : undefined;
  if (expectedUnit && r.unit !== expectedUnit) errors.push(`단위가 맞지 않아요(${r.unit ?? '없음'} ≠ ${expectedUnit}).`);
  // 1) 근거
  if (r.basis.length === 0) errors.push('추천 근거(basis)가 없어요.');
  for (const b of r.basis) {
    let ok = false;
    try {
      const src = await readSource(ws, b.doc, ctx.reg);
      ok = verifyQuote(src.text, b.quote).ok;
    } catch {
      ok = false;
    }
    if (!ok) errors.push(`근거가 지금 원문에 없어요: ${b.doc} “${b.quote.slice(0, 30)}”`);
  }
  const names = r.basis.map((b) => path.posix.basename(b.doc).replace(/\.(md|markdown|txt)$/i, ''));
  const arcNames = ctx.arcs.map((a) => a.label);
  const mentions = /\d+\s*화/.test(r.reason) || names.some((n) => n && r.reason.includes(n)) || arcNames.some((n) => r.reason.includes(n));
  if (!mentions) errors.push('추천 이유가 화 번호나 아크·문서 이름을 가리키지 않아요.');
  // 2) 값
  const intUnits = new Set(['화', '회']);
  if (settingKey.success) {
    if (r.value === undefined) errors.push('기준값 추천에 값이 없어요.');
    else if (intUnits.has(r.unit ?? '') && (!Number.isInteger(r.value) || r.value < 1)) errors.push('화 수·횟수는 1 이상 정수여야 해요.');
    else if (!(r.value > 0)) errors.push('값은 0보다 커야 해요.');
  }
  if (item === 'payoffWindow') {
    if (!r.window) errors.push('회수 창(window)이 없어요.');
    else {
      if (r.window.from > r.window.to) errors.push('회수 창의 시작이 끝보다 뒤예요.');
      if (r.window.from <= ctx.current) errors.push(`회수 창은 지금 마지막 화(${ctx.current}화) 뒤여야 해요.`);
      if (ctx.plannedLast !== undefined && ctx.plannedLast > ctx.current && r.window.to > ctx.plannedLast) {
        errors.push(`회수 창이 계획된 마지막 화(${ctx.plannedLast}화)를 넘어요.`);
      }
    }
  }
  if (item === 'resurfaceAt') {
    if (r.value === undefined || !Number.isInteger(r.value)) errors.push('다시 물을 화가 정수가 아니에요.');
    else if (r.value <= ctx.current) errors.push(`다시 물을 화는 지금 마지막 화(${ctx.current}화) 뒤여야 해요.`);
  }
  return errors;
}

// ───────────────────────── 도구용 진입점 ─────────────────────────

export interface SettingRow {
  key: WorkSettingKey;
  name: string;
  unit: string;
  status: 'confirmed' | 'draft' | 'none';
  value?: number;
  confirmedValue?: number;
  recommendation?: Recommendation;
  /** 확인값이 있는데 새 추천이 다르고 근거(아크·화 카드)가 바뀌었으면 true(재확인 질문 대상). */
  reconfirm?: boolean;
}

export interface RecommendSettingsResult {
  current: number;
  plannedLast?: number;
  settings: SettingRow[];
  payoffWindows: { promiseId: string; label: string; recommendation: Recommendation }[];
  /** 검증에 실패해 버린 core 추천(사유 포함). */
  discarded: { item: string; errors: string[] }[];
  /** 추천이 열린 질문에 붙은 수. */
  attached: number;
}

/**
 * 현재 색인으로 작품 기준값·회수 창 추천을 다시 계산해 초안으로 저장한다.
 * 같은 근거(basisHash)에서 모델이 다듬어 제출한 초안은 그대로 둔다. 회수 창 추천은 열린 payoff-plan·stale-thread 질문에 붙인다.
 */
export async function recommendSettings(ws: Workspace): Promise<RecommendSettingsResult> {
  const ctx = await gatherRecommendContext(ws);
  const qf = await loadQuestions(ws);
  const deferHistory = qf.questions.filter((q) => q.status === 'answered').map((q) => q.deferCount ?? 0);
  const computed = computeSettingRecommendations(ctx, deferHistory);
  const windows = computePayoffWindows(ctx);
  const discarded: RecommendSettingsResult['discarded'] = [];
  const validWork: Partial<Record<WorkSettingKey, Recommendation>> = {};
  for (const key of WORK_SETTING_KEYS) {
    const r = computed[key];
    if (!r) continue;
    const errs = await validateRecommendation(ws, ctx, r);
    if (errs.length > 0) discarded.push({ item: key, errors: errs });
    else validWork[key] = r;
  }
  const validWindows: RecommendSettingsResult['payoffWindows'] = [];
  for (const w of windows) {
    const errs = await validateRecommendation(ws, ctx, w.recommendation);
    if (errs.length > 0) discarded.push({ item: `payoffWindow:${w.promiseId}`, errors: errs });
    else validWindows.push(w);
  }
  const settings = await loadWorkSettings(ws);

  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const drafts = await loadSettingsDrafts(ws);
    drafts.by ??= {};
    drafts.targets ??= {};
    for (const key of WORK_SETTING_KEYS) {
      const r = validWork[key];
      const prev = drafts.drafts[key];
      const keepModel = prev && drafts.by[key] === 'model' && prev.basisHash === ctx.basisHash;
      if (keepModel) continue;
      if (r) {
        drafts.drafts[key] = r;
        drafts.by[key] = 'core';
      } else {
        delete drafts.drafts[key];
        delete drafts.by[key];
      }
    }
    for (const w of validWindows) {
      const k = `payoffWindow:${w.promiseId}`;
      const prev = drafts.targets[k];
      if (prev && drafts.targetsBy?.[k] === 'model' && prev.basisHash === ctx.basisHash) continue;
      drafts.targets[k] = w.recommendation;
      (drafts.targetsBy ??= {})[k] = 'core';
    }
    await saveSettingsDrafts(ws, drafts);

    const file = await loadQuestions(ws);
    let attached = 0;
    for (const q of file.questions) {
      if (q.status !== 'open' && q.status !== 'deferred') continue;
      if ((q.kind === 'payoff-plan' || q.kind === 'stale-thread') && 'entity' in q.target) {
        const r = drafts.targets[`payoffWindow:${q.target.entity}`];
        if (r && q.kind === 'payoff-plan' && (!q.recommendation || q.recommendation.status === 'draft')) {
          q.recommendation = r;
          attached += 1;
        }
      }
      if (q.kind === 'timing' && q.settingRows) {
        // '진행 기준' 표의 아직 정하지 않은 줄은 새 초안으로 바꾼다.
        let changed = false;
        q.settingRows = q.settingRows.map((row) => {
          const r = drafts.drafts[row.key];
          if (row.decided || !r || stableHash(r) === stableHash(row.recommendation)) return row;
          changed = true;
          return { ...row, recommendation: r };
        });
        if (changed) attached += 1;
      }
    }
    if (attached > 0) await saveQuestions(ws, file);

    const rows: SettingRow[] = WORK_SETTING_KEYS.map((key) => {
      const s = settings[key];
      const r = drafts.drafts[key];
      const row: SettingRow = { key, name: SETTING_NAMES[key], unit: WORK_SETTING_UNITS[key], status: 'none' };
      if (r) row.recommendation = r;
      if (s?.status === 'confirmed') {
        row.status = 'confirmed';
        if (s.value !== undefined) {
          row.value = s.value;
          row.confirmedValue = s.value;
        }
        const prevBasis = s.recommendation?.basisHash;
        if (r && r.value !== undefined && r.value !== s.value && prevBasis !== undefined && prevBasis !== r.basisHash) row.reconfirm = true;
      } else if (r) {
        row.status = 'draft';
        if (r.value !== undefined) row.value = r.value;
      }
      return row;
    });
    return {
      current: ctx.current,
      ...(ctx.plannedLast !== undefined ? { plannedLast: ctx.plannedLast } : {}),
      settings: rows,
      payoffWindows: validWindows.map((w) => ({ ...w, recommendation: drafts.targets![`payoffWindow:${w.promiseId}`] ?? w.recommendation })),
      discarded,
      attached,
    };
  });
}

export interface SubmitRecommendationInput {
  item: string;
  /** payoffWindow면 복선 관찰 id, resurfaceAt이면 질문 id. */
  target?: string;
  value?: number;
  window?: { from: number; to: number };
  unit: NonNullable<Recommendation['unit']>;
  reason: string;
  confidence: Recommendation['confidence'];
  basis: BasisRef[];
}

export interface SubmitRecommendationResult {
  accepted: boolean;
  errors: string[];
  recommendation?: Recommendation;
  attachedTo: string[];
}

/** 모델이 다듬은 추천을 검증해 초안으로 저장한다. 실패하면 버리고(저장 안 함) 사유를 돌려준다. */
export async function submitRecommendation(ws: Workspace, input: SubmitRecommendationInput): Promise<SubmitRecommendationResult> {
  const ctx = await gatherRecommendContext(ws);
  const settingKey = WorkSettingKeySchema.safeParse(input.item);
  const r: Recommendation = {
    item: input.item,
    scope: settingKey.success ? 'work' : 'target',
    unit: input.unit,
    reason: input.reason,
    confidence: input.confidence,
    basis: input.basis,
    basisHash: ctx.basisHash,
    status: 'draft',
    ...(input.value !== undefined ? { value: input.value } : {}),
    ...(input.window ? { window: input.window } : {}),
  };
  const errors = await validateRecommendation(ws, ctx, r);
  if (!settingKey.success && !input.target) errors.push('항목별 추천에는 대상(target: 복선 id 또는 질문 id)이 필요해요.');
  if (input.item === 'payoffWindow' && input.target && !ctx.promises.some((p) => p.id === input.target)) {
    errors.push(`복선을 찾지 못했어요: ${input.target}`);
  }
  if (errors.length > 0) return { accepted: false, errors, attachedTo: [] };

  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const drafts = await loadSettingsDrafts(ws);
    drafts.by ??= {};
    drafts.targets ??= {};
    if (settingKey.success) {
      drafts.drafts[settingKey.data] = r;
      drafts.by[settingKey.data] = 'model';
    } else {
      drafts.targets[`${input.item}:${input.target}`] = r;
      (drafts.targetsBy ??= {})[`${input.item}:${input.target}`] = 'model';
    }
    await saveSettingsDrafts(ws, drafts);
    const file = await loadQuestions(ws);
    const attachedTo: string[] = [];
    for (const q of file.questions) {
      if (q.status !== 'open' && q.status !== 'deferred') continue;
      if (settingKey.success && q.kind === 'timing' && q.settingRows) {
        const i = q.settingRows.findIndex((row) => row.key === settingKey.data && !row.decided);
        if (i === -1) continue;
        q.settingRows[i] = { ...q.settingRows[i]!, recommendation: r };
        attachedTo.push(q.id);
        continue;
      }
      if (q.recommendation && q.recommendation.status !== 'draft') continue;
      const hit =
        (input.item === 'payoffWindow' && q.kind === 'payoff-plan' && 'entity' in q.target && q.target.entity === input.target) ||
        (input.item === 'resurfaceAt' && q.id === input.target);
      if (!hit) continue;
      if (input.item === 'resurfaceAt') {
        q.resurfaceAt = r.value!;
      } else {
        q.recommendation = r;
      }
      attachedTo.push(q.id);
    }
    if (attachedTo.length > 0) await saveQuestions(ws, file);
    return { accepted: true, errors: [], recommendation: r, attachedTo };
  });
}

/** 기준값을 작가용 문구로: '6화', '±30%', '1,800자', '3회', '2배'. */
export function formatSettingValue(value: number, unit: string): string {
  if (unit === '%') return `±${value}%`;
  if (unit === '자') return `${value.toLocaleString('ko-KR')}자`;
  return `${value}${unit}`;
}
