import { NhError } from './errors.js';
import { observationLocators } from './ledger.js';
import { splitParagraphs } from './locator.js';
import { loadObservations } from './observe.js';
import { axisHintsFromRel, detectChapterNo, loadRegistry, readSource, versionOf } from './sources.js';
import { OBSERVATION_AXES, type ObservationAxis, type ReviewAxis, type SourceKind } from './types.js';
import type { Workspace } from './workspace.js';

/**
 * 추출 작업 계획(nh_extract_plan). 문서 개수가 아니라 글자 수 예산으로 일을 나눈다:
 * 같은 이야기를 문서 1개에 쓰든 100개에 쓰든 같은 묶음이 나오도록(원고는 화 순서 그대로).
 */

export const DEFAULT_MAX_PARALLEL = 6;
export const MAX_PARALLEL_LIMIT = 8;
export const DEFAULT_BUDGET_CHARS = 16_000;
/** 화 경계 잇기 구간: 문단 최소 2개, 이 글자 수가 될 때까지(최대 STITCH_MAX_PARAS개). */
const STITCH_MIN_CHARS = 400;
const STITCH_MAX_PARAS = 6;

export type UnitKind = 'roster' | 'settings' | 'plan' | 'manuscript';

export interface PlanRange {
  doc: string;
  fromParagraph: number;
  toParagraph: number;
  /** 원고 구간의 화 번호. */
  chapter?: number;
  /** 구간이 문서 중간에서 시작할 때 위쪽 제목 줄들(예 "인물 > 이세아"). */
  context?: string;
}

export interface ExtractUnit {
  unitId: string;
  kind: UnitKind;
  /** 이 묶음이 제출할 축. 다른 축은 내지 않는다. */
  axes: ObservationAxis[];
  ranges: PlanRange[];
  chars: number;
  /** 이 묶음이 붙이는 사건 id 접두어(예 c03 → c03-harborFire). */
  eventIdPrefix: string;
  chapters?: { from: number; to: number };
}

export interface Stitch {
  /** 앞 묶음 끝부분. */
  after: PlanRange;
  /** 다음 묶음 첫 부분. */
  before: PlanRange;
  chapters?: [number, number];
  units: [string, string];
  eventIdPrefixes: [string, string];
}

export interface ExtractPlan {
  waves: ExtractUnit[][];
  stitches: Stitch[];
  skipped: { doc: string; reason: string }[];
  options: { maxParallel: number; budgetChars: number; docs: string[] };
  summary: { units: number; waves: number; totalChars: number; docs: number; text: string };
}

export interface PlanDoc {
  id: string;
  kind: SourceKind;
  axisHints: ReviewAxis[];
  chapterNo?: number;
  text: string;
}

export interface PlanOptions {
  maxParallel?: number;
  budgetChars?: number;
}

const ROSTER_HINTS: ReadonlySet<ReviewAxis> = new Set(['character', 'faction', 'place', 'term']);

const BASE_AXES: Record<UnitKind, ObservationAxis[]> = {
  // 인물표 묶음은 그 구간을 읽는 유일한 담당이라 등장 요소·호칭과 함께 그 구간의 사실·관계도 낸다.
  roster: ['entity', 'fact', 'relation', 'honorific'],
  settings: ['entity', 'fact', 'relation'],
  plan: ['promise', 'chapterCard', 'arc', 'premise'],
  // entity는 인물표에 없는 새 이름만. relation은 원고에서 시작·바뀌는 관계(시작·끝 사건 id).
  manuscript: ['entity', 'fact', 'relation', 'event', 'orderConstraint', 'knowledge', 'promise', 'chapterCard', 'honorific', 'styleSample'],
};

/** 문서 경로·제목 힌트가 가리키는 추가 축(설정집의 연표 → 사건·순서 등). */
const HINT_AXES: Partial<Record<ReviewAxis, ObservationAxis[]>> = {
  timeline: ['event', 'orderConstraint'],
  knowledge: ['knowledge'],
  promise: ['promise'],
  structure: ['chapterCard', 'arc', 'premise'],
  style: ['styleSample'],
  term: ['honorific'],
};

interface Para {
  no: number;
  scene: number;
  chars: number;
  text: string;
  /** 제목 줄이면 1~6. */
  level?: number;
  /** 이 문단 위쪽 제목들(자기 자신 제외). */
  trail: string[];
  /** 이 문단까지의 제목 힌트(자기 자신 포함). */
  hints: ReviewAxis[];
}

interface Block {
  doc: string;
  paras: Para[];
  hints: ReviewAxis[];
  chapter?: number;
}

const HEADING = /^(#{1,6})\s+(.*)$/;

function analyze(text: string): Para[] {
  const out: Para[] = [];
  const stack: { level: number; title: string; hints: ReviewAxis[] }[] = [];
  for (const p of splitParagraphs(text)) {
    const m = HEADING.exec(p.text.trim());
    let level: number | undefined;
    if (m) {
      level = m[1]!.length;
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    }
    const trail = stack.map((s) => s.title);
    if (m) {
      const title = m[2]!.trim();
      stack.push({ level: level!, title, hints: axisHintsFromRel(title) });
    }
    const hints = [...new Set(stack.flatMap((s) => s.hints))];
    out.push({ no: p.no, scene: p.scene, chars: p.text.length + 1, text: p.text, ...(level ? { level } : {}), trail, hints });
  }
  return out;
}

const sum = (ps: Para[]) => ps.reduce((n, p) => n + p.chars, 0);

/** 예산을 넘는 구간을 가장 높은 제목에서, 없으면 장면에서, 그래도 크면 문단에서 자른다. */
function splitParas(ps: Para[], budget: number): Para[][] {
  if (ps.length <= 1 || sum(ps) <= budget) return [ps];
  const levels = ps.slice(1).filter((p) => p.level !== undefined).map((p) => p.level!);
  if (levels.length) {
    const top = Math.min(...levels);
    return cutWhere(ps, (p, i) => i > 0 && p.level === top).flatMap((g) => splitParas(g, budget));
  }
  if (ps[0]!.scene !== ps[ps.length - 1]!.scene) {
    return cutWhere(ps, (p, i) => i > 0 && p.scene !== ps[i - 1]!.scene).flatMap((g) => splitParas(g, budget));
  }
  const out: Para[][] = [];
  let cur: Para[] = [];
  let size = 0;
  for (const p of ps) {
    if (cur.length && size + p.chars > budget) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += p.chars;
  }
  if (cur.length) out.push(cur);
  return out;
}

function cutWhere(ps: Para[], cut: (p: Para, i: number) => boolean): Para[][] {
  const out: Para[][] = [];
  ps.forEach((p, i) => {
    if (i === 0 || cut(p, i)) out.push([]);
    out[out.length - 1]!.push(p);
  });
  return out;
}

/** 순서를 지키며 예산까지 채운다(같은 입력 → 같은 묶음). */
function pack(blocks: Block[], budget: number): Block[][] {
  const out: Block[][] = [];
  let cur: Block[] = [];
  let size = 0;
  for (const b of blocks) {
    const c = sum(b.paras);
    if (cur.length && size + c > budget) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(b);
    size += c;
  }
  if (cur.length) out.push(cur);
  return out;
}

function toRanges(blocks: Block[]): PlanRange[] {
  const out: PlanRange[] = [];
  for (const b of blocks) {
    const first = b.paras[0]!;
    const last = b.paras[b.paras.length - 1]!;
    const prev = out[out.length - 1];
    if (prev && prev.doc === b.doc && prev.toParagraph + 1 === first.no && prev.chapter === b.chapter) {
      prev.toParagraph = last.no;
      continue;
    }
    const context = first.no > 1 && first.trail.length ? first.trail.join(' > ') : undefined;
    out.push({
      doc: b.doc,
      fromParagraph: first.no,
      toParagraph: last.no,
      ...(b.chapter !== undefined ? { chapter: b.chapter } : {}),
      ...(context ? { context } : {}),
    });
  }
  return out;
}

function unitAxes(kind: UnitKind, blocks: Block[]): ObservationAxis[] {
  const set = new Set<ObservationAxis>(BASE_AXES[kind]);
  if (kind !== 'manuscript') for (const b of blocks) for (const h of b.hints) for (const a of HINT_AXES[h] ?? []) set.add(a);
  return OBSERVATION_AXES.filter((a) => set.has(a));
}

/** 원고 화 제목 줄(‘# 3화 …’ 또는 짧은 ‘제3화’ 줄)의 화 번호. */
function chapterHeading(text: string): number | undefined {
  const t = text.trim();
  const m = HEADING.exec(t);
  if (!m && t.length > 30) return undefined;
  return detectChapterNo(m ? m[2]! : t);
}

interface Segment {
  doc: string;
  chapter?: number;
  paras: Para[];
}

function manuscriptSegments(doc: PlanDoc, paras: Para[]): Segment[] {
  if (doc.chapterNo !== undefined || paras.length === 0) return [{ doc: doc.id, ...(doc.chapterNo !== undefined ? { chapter: doc.chapterNo } : {}), paras }];
  const starts: { i: number; chapter: number }[] = [];
  paras.forEach((p, i) => {
    const ch = chapterHeading(p.text);
    if (ch !== undefined) starts.push({ i, chapter: ch });
  });
  if (!starts.length) return [{ doc: doc.id, paras }];
  return starts.map((s, j) => ({
    doc: doc.id,
    chapter: s.chapter,
    // 첫 화 제목 앞의 문단(작품 제목 등)은 첫 화에 붙인다.
    paras: paras.slice(j === 0 ? 0 : s.i, starts[j + 1]?.i ?? paras.length),
  }));
}

function blocksOf(doc: string, paras: Para[], budget: number, docHints: ReviewAxis[], chapter?: number): Block[] {
  return splitParas(paras, budget).map((ps) => ({
    doc,
    paras: ps,
    hints: [...new Set([...docHints, ...ps.flatMap((p) => p.hints)])],
    ...(chapter !== undefined ? { chapter } : {}),
  }));
}

function stitchSide(r: PlanRange, paras: Para[], side: 'end' | 'start'): PlanRange {
  const inRange = paras.filter((p) => p.no >= r.fromParagraph && p.no <= r.toParagraph);
  const ordered = side === 'end' ? [...inRange].reverse() : inRange;
  const picked: Para[] = [];
  let content = 0;
  let size = 0;
  for (const p of ordered) {
    if (content >= 2 && (size >= STITCH_MIN_CHARS || content >= STITCH_MAX_PARAS)) break;
    picked.push(p);
    if (p.level === undefined) {
      content += 1;
      size += p.chars;
    }
  }
  const nos = picked.map((p) => p.no);
  return {
    doc: r.doc,
    fromParagraph: Math.min(...nos),
    toParagraph: Math.max(...nos),
    ...(r.chapter !== undefined ? { chapter: r.chapter } : {}),
  };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function koCount(n: number): string {
  const thousands = Math.round(n / 1000);
  if (thousands >= 10) return `약 ${thousands / 10}만 자`;
  if (thousands >= 1) return `약 ${thousands}천 자`;
  return `${n}자`;
}

/** 순수 계획 함수: 같은 문서 목록과 옵션이면 언제나 같은 계획. */
export function planExtraction(docs: PlanDoc[], opts: PlanOptions = {}): Omit<ExtractPlan, 'skipped'> {
  const maxParallel = Math.min(MAX_PARALLEL_LIMIT, Math.max(1, Math.floor(opts.maxParallel ?? DEFAULT_MAX_PARALLEL)));
  const budget = Math.max(1000, Math.floor(opts.budgetChars ?? DEFAULT_BUDGET_CHARS));
  const sorted = [...docs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const rosterBlocks: Block[] = [];
  const settingsBlocks: Block[] = [];
  const planBlocks: Block[] = [];
  const segments: Segment[] = [];
  const parasByDoc = new Map<string, Para[]>();

  for (const doc of sorted) {
    const paras = analyze(doc.text);
    parasByDoc.set(doc.id, paras);
    if (!paras.length) continue;
    if (doc.kind === '원고') {
      segments.push(...manuscriptSegments(doc, paras));
    } else if (doc.kind === '줄거리' || doc.kind === '아이디어') {
      planBlocks.push(...blocksOf(doc.id, paras, budget, doc.axisHints));
    } else {
      // 설정집·기타: 인물·세력·장소·용어를 다루는 부분(문서 경로나 위쪽 제목 기준)은 인물표 묶음으로.
      const docRoster = doc.axisHints.some((h) => ROSTER_HINTS.has(h));
      const isRoster = (p: Para) => docRoster || p.hints.some((h) => ROSTER_HINTS.has(h));
      for (const run of cutWhere(paras, (p, i) => isRoster(p) !== isRoster(paras[i - 1]!))) {
        (isRoster(run[0]!) ? rosterBlocks : settingsBlocks).push(...blocksOf(doc.id, run, budget, doc.axisHints));
      }
    }
  }

  segments.sort((a, b) => {
    const ca = a.chapter ?? Number.MAX_SAFE_INTEGER;
    const cb = b.chapter ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    if (a.doc !== b.doc) return a.doc < b.doc ? -1 : 1;
    return a.paras[0]!.no - b.paras[0]!.no;
  });
  const manuscriptBlocks = segments.flatMap((s) => blocksOf(s.doc, s.paras, budget, [], s.chapter));

  const makeUnits = (kind: UnitKind, blocks: Block[], prefixLetter: string): ExtractUnit[] =>
    pack(blocks, budget).map((bs, i) => ({
      unitId: `${kind}-${i + 1}`,
      kind,
      axes: unitAxes(kind, bs),
      ranges: toRanges(bs),
      chars: bs.reduce((n, b) => n + sum(b.paras), 0),
      eventIdPrefix: `${prefixLetter}${i + 1}`,
    }));

  const roster = makeUnits('roster', rosterBlocks, 'r');
  const settings = makeUnits('settings', settingsBlocks, 's');
  const plan = makeUnits('plan', planBlocks, 'p');
  const manuscriptPacks = pack(manuscriptBlocks, budget);
  const usedPrefix = new Map<string, number>();
  let unknownNo = 0;
  const manuscript: ExtractUnit[] = manuscriptPacks.map((bs, i) => {
    const chapters = bs.map((b) => b.chapter).filter((c): c is number => c !== undefined);
    let prefix: string;
    if (chapters.length) {
      const base = `c${pad2(chapters[0]!)}`;
      const seen = usedPrefix.get(base) ?? 0;
      usedPrefix.set(base, seen + 1);
      prefix = seen === 0 ? base : `${base}${String.fromCharCode(97 + Math.min(seen, 25))}${seen > 25 ? seen : ''}`;
    } else {
      unknownNo += 1;
      prefix = `m${unknownNo}`;
    }
    return {
      unitId: `manuscript-${i + 1}`,
      kind: 'manuscript' as const,
      axes: unitAxes('manuscript', bs),
      ranges: toRanges(bs),
      chars: bs.reduce((n, b) => n + sum(b.paras), 0),
      eventIdPrefix: prefix,
      ...(chapters.length ? { chapters: { from: Math.min(...chapters), to: Math.max(...chapters) } } : {}),
    };
  });

  const stitches: Stitch[] = [];
  for (let i = 0; i + 1 < manuscript.length; i++) {
    const a = manuscript[i]!;
    const b = manuscript[i + 1]!;
    const lastR = a.ranges[a.ranges.length - 1]!;
    const firstR = b.ranges[0]!;
    const after = stitchSide(lastR, parasByDoc.get(lastR.doc)!, 'end');
    const before = stitchSide(firstR, parasByDoc.get(firstR.doc)!, 'start');
    stitches.push({
      after,
      before,
      ...(after.chapter !== undefined && before.chapter !== undefined ? { chapters: [after.chapter, before.chapter] as [number, number] } : {}),
      units: [a.unitId, b.unitId],
      eventIdPrefixes: [a.eventIdPrefix, b.eventIdPrefix],
    });
  }

  // 단계: 인물표 → 설정·줄거리(인물표 이름을 그대로 씀) → 원고(규칙·물건·복선 이름까지 갖춘 뒤). 단계마다 동시 maxParallel개.
  const waves: ExtractUnit[][] = [];
  for (const phase of [roster, [...settings, ...plan], manuscript]) {
    for (let i = 0; i < phase.length; i += maxParallel) waves.push(phase.slice(i, i + maxParallel));
  }
  const all = waves.flat();
  const totalChars = all.reduce((n, u) => n + u.chars, 0);
  const sentences: string[] = [];
  if (roster.length) sentences.push('먼저 인물·세력·장소·용어 이름을 정해요.');
  if (settings.length || plan.length) sentences.push(roster.length ? '그 이름 그대로 설정과 줄거리를 읽어요.' : '설정과 줄거리를 읽어요.');
  if (manuscript.length) {
    const split = manuscript.length > 1 ? `${manuscript.length}구간으로 나눠 ` : '';
    sentences.push(`원고는 화 순서대로 ${split}${stitches.length ? '읽고 화와 화 사이를 이어요' : '읽어요'}.`);
  }
  const text = all.length
    ? `문서 ${docs.length}개(${koCount(totalChars)})를 분량에 맞춰 ${all.length}묶음으로 나눠 ${waves.length}차례에 걸쳐 읽어요. ${sentences.join(' ')}`
    : '새로 읽을 문서가 없어요.';
  return {
    waves,
    stitches,
    options: { maxParallel, budgetChars: budget, docs: sorted.map((d) => d.id) },
    summary: { units: all.length, waves: waves.length, totalChars, docs: docs.length, text },
  };
}

/**
 * 작품의 추출 계획. docs를 안 주면 마지막 추출 뒤 바뀐 문서(관찰이 지금 판본을 하나도 가리키지 않는 문서),
 * 추출한 적이 없으면 전부. 아이디어 메모는 직접 고를 때만 넣는다.
 */
export async function buildExtractPlan(ws: Workspace, args: { docs?: string[]; maxParallel?: number; budgetChars?: number } = {}): Promise<ExtractPlan> {
  const reg = await loadRegistry(ws);
  const skipped: ExtractPlan['skipped'] = [];
  let metas = reg.docs;
  if (args.docs && args.docs.length) {
    const want = [...new Set(args.docs.map((d) => d.normalize('NFC')))];
    const missing = want.filter((d) => !reg.docs.some((m) => m.id === d));
    if (missing.length) throw new NhError('doc-not-found', `등록되지 않은 문서예요: ${missing.join(', ')}. 먼저 문서 읽기(nh_scan / nh_source_put)를 해 주세요.`);
    metas = reg.docs.filter((m) => want.includes(m.id));
  } else {
    const store = await loadObservations(ws);
    const extracted = new Set<string>();
    for (const o of store.observations) for (const l of observationLocators(o)) extracted.add(`${l.doc}\u0000${l.version}`);
    metas = reg.docs.filter((m) => {
      if (m.kind === '아이디어') {
        skipped.push({ doc: m.id, reason: '아이디어 메모는 정하지 않은 생각이라 직접 고를 때만 읽어요.' });
        return false;
      }
      if (store.observations.length && !m.readError && extracted.has(`${m.id}\u0000${versionOf(m)}`)) return false;
      return true;
    });
  }
  const docs: PlanDoc[] = [];
  for (const m of metas) {
    if (m.readError) {
      skipped.push({ doc: m.id, reason: m.readError });
      continue;
    }
    let src;
    try {
      src = await readSource(ws, m.id, reg);
    } catch (err) {
      skipped.push({ doc: m.id, reason: (err as Error).message });
      continue;
    }
    if (src.version !== versionOf(m)) {
      skipped.push({ doc: m.id, reason: '읽은 뒤 바뀐 문서예요. 문서 읽기(nh_scan)를 다시 해 주세요.' });
      continue;
    }
    docs.push({ id: m.id, kind: m.kind, axisHints: m.axisHints, ...(m.chapterNo !== undefined ? { chapterNo: m.chapterNo } : {}), text: src.text });
  }
  return { ...planExtraction(docs, args), skipped };
}
