import { NhError } from './errors.js';
import { observationLocators } from './ledger.js';
import { splitParagraphs } from './locator.js';
import { loadObservations } from './observe.js';
import { axisHintsFromRel, detectChapterNo, loadRegistry, readSource, versionOf } from './sources.js';
import { OBSERVATION_AXES, type ObservationAxis, type ReviewAxis, type SourceKind } from './types.js';
import type { Workspace } from './workspace.js';

/**
 * 추출 작업 계획(nh_extract_plan). 묶음 = (문단 범위) × (축 묶음). 문서 개수가 아니라 일의 양으로 나눈다:
 * 같은 이야기를 문서 1개에 쓰든 100개에 쓰든 같은 묶음이 나오도록(원고는 화 순서 그대로).
 * 위로는 묶음 하나가 예산(종류별 글자 수, 원고는 3화까지)을 넘지 않고, 아래로는 작은 문서를 모아 아주 작은 묶음을 만들지 않는다.
 * 원고 범위는 같은 범위를 두 축 묶음(흐름·인물 표현)이 나눠 읽는다. 기준은 docs/dev/contract.md "하위 에이전트 나누기".
 */

export const DEFAULT_MAX_PARALLEL = 6;
export const MAX_PARALLEL_LIMIT = 8;
/** 묶음 하나가 읽을 글자 수(NFC) 기본값. budgetChars를 주면 모든 종류에 그 값을 쓴다. */
export const DEFAULT_BUDGETS: Readonly<Record<UnitKind, number>> = { roster: 6000, settings: 6000, plan: 6000, manuscript: 6000 };
/** 원고 묶음 하나가 맡는 화 수 상한. */
export const MAX_CHAPTERS_PER_UNIT = 3;
/** 이보다 작은 묶음은 이웃 묶음에 붙인다(붙이면 예산을 이만큼까지 넘을 수 있음). 그 종류의 글이 이것뿐이면 그대로 둔다. */
export const MIN_UNIT_CHARS = 800;
/** 설정 묶음이 이보다 크고 여러 갈래(규칙·연표·문체…)를 섞었으면 제목 묶음으로 더 나눈다. */
export const SETTINGS_SPLIT_CHARS = 3000;
/** 화 경계 잇기 묶음 하나가 읽을 글자 수. */
const STITCH_GROUP_CHARS = 6000;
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

/** 원고 범위의 축 묶음: flow(사건·순서·지식·복선·화 카드·관계 변화·상태 변화 사실) / cast(새 이름·호칭·문체·속성 사실). */
export type ManuscriptFamily = 'flow' | 'cast';

export interface ExtractUnit {
  unitId: string;
  kind: UnitKind;
  /** 원고 묶음의 축 묶음. 같은 범위의 flow·cast가 같은 wave에 함께 돈다. */
  family?: ManuscriptFamily;
  /** 이 묶음이 제출할 축. 다른 축은 내지 않는다. */
  axes: ObservationAxis[];
  /** 원고 묶음: 같은 축(fact 등)을 두 축 묶음이 나눠 낼 때 이 묶음이 맡는 쪽. */
  focus?: string;
  ranges: PlanRange[];
  chars: number;
  /** 이 묶음이 붙이는 사건 id 접두어(예 c03 → c03-harborFire). 사건(event)을 내는 묶음에만 있다. */
  eventIdPrefix?: string;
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
  /** after·before 글자 수. */
  chars: number;
  /** 잇기 묶음 번호(1부터). 같은 번호의 잇기를 한 서브에이전트가 맡는다. */
  group: number;
}

export interface ExtractPlan {
  waves: ExtractUnit[][];
  stitches: Stitch[];
  skipped: { doc: string; reason: string }[];
  options: { maxParallel: number; budgets: Record<UnitKind, number>; maxChaptersPerUnit: number; minUnitChars: number; docs: string[] };
  summary: {
    units: number;
    /** 띄울 서브에이전트 총수 = 묶음 수 + 잇기 묶음 수. */
    agents: number;
    /** waves 뒤에 잇기 차례까지 센 총 차례 수. */
    waves: number;
    /** 차례마다 띄울 서브에이전트 수(waves 순서, 끝에 잇기 차례). */
    perWave: number[];
    stitchAgents: number;
    /** 읽을 글의 글자 수(같은 원고 범위를 두 축 묶음이 읽어도 한 번만 셈). */
    totalChars: number;
    docs: number;
    text: string;
  };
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

const BASE_AXES: Record<Exclude<UnitKind, 'manuscript'>, ObservationAxis[]> = {
  // 인물표 묶음은 그 구간을 읽는 유일한 담당이라 등장 요소·호칭과 함께 그 구간의 사실·관계도 낸다.
  roster: ['entity', 'fact', 'relation', 'honorific'],
  settings: ['entity', 'fact', 'relation'],
  plan: ['promise', 'chapterCard', 'arc', 'premise'],
};

/**
 * 원고 범위 하나를 두 축 묶음이 나눠 읽는다. 사건 id는 flow만 만들고, cast는 사건 id를 전혀 쓰지 않는다
 * (사건에 매인 상태 변화는 flow 몴) → 둘이 같은 wave에서 동시에 돈다.
 */
const FAMILY_AXES: Record<ManuscriptFamily, ObservationAxis[]> = {
  flow: ['fact', 'relation', 'event', 'orderConstraint', 'knowledge', 'promise', 'chapterCard'],
  cast: ['entity', 'fact', 'honorific', 'styleSample'],
};

const FAMILY_FOCUS: Record<ManuscriptFamily, string> = {
  flow:
    '사건·사건 사이 순서와 간격·누가 무엇을 알게 됐는지·복선(심기·진행·회수)·화 카드·관계의 시작과 변화(validFrom/validTo)·상태가 바뀌는 사실(생사·소유·위치, validFrom)만 낸다. ' +
    '사건 id는 이 묶음의 eventIdPrefix를 붙여 이 묶음이 만든다. 새 이름 등장 요소·호칭·문체 견본·외모·나이·말투 같은 속성은 같은 범위의 cast 묶음이 낸다.',
  cast:
    '인물표(nh_roster)에 없는 새 이름 등장 요소·원고에서 실제로 부른 호칭·문체 견본·속성 사실(외모·나이·말투·능력을 쓰는 모습·용어 쓰임)만 낸다. ' +
    '사건을 만들지 않고 사건 id를 쓰지 않는다(validFrom·validTo 없는 사실만). 사건·순서·지식·복선·관계·상태 변화는 같은 범위의 flow 묶음이 낸다.',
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
  /** 문서 힌트 + 이 구간 제목 힌트. */
  hints: ReviewAxis[];
  /** 문서 경로·제목 힌트(다시 자를 때 쓴다). */
  docHints: ReviewAxis[];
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
const packChars = (bs: Block[]) => bs.reduce((n, b) => n + sum(b.paras), 0);
/** 화 수를 셀 때 화 번호 없는 원고는 문서마다 한 화로 본다. */
const chapterCount = (bs: Block[]) => new Set(bs.map((b) => b.chapter ?? `doc:${b.doc}`)).size;

/**
 * 순서를 지켜 예산(글자 수·화 수)까지 채운다. 그러고 MIN_UNIT_CHARS보다 작은 묶음은 앞(안 되면 뒤) 묶음에 붙인다:
 * 붙인 결과가 예산 + MIN_UNIT_CHARS 안이고 화 수 상한을 지킬 때만. 그 종류의 묶음이 하나뿐이면 작아도 둔다.
 */
function pack(
  blocks: Block[],
  budget: number,
  maxChapters = Number.POSITIVE_INFINITY,
  breakAt: (prev: Block, next: Block) => boolean = () => false,
): Block[][] {
  const out: Block[][] = [];
  let cur: Block[] = [];
  let size = 0;
  for (const b of blocks) {
    const c = sum(b.paras);
    if (cur.length && (size + c > budget || chapterCount([...cur, b]) > maxChapters || breakAt(cur[cur.length - 1]!, b))) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(b);
    size += c;
  }
  if (cur.length) out.push(cur);
  const fits = (bs: Block[]) => packChars(bs) <= budget + MIN_UNIT_CHARS && chapterCount(bs) <= maxChapters;
  for (let i = 0; i < out.length && out.length > 1; ) {
    if (packChars(out[i]!) >= MIN_UNIT_CHARS) {
      i++;
      continue;
    }
    if (i > 0 && fits([...out[i - 1]!, ...out[i]!])) {
      out[i - 1]!.push(...out[i]!);
      out.splice(i, 1);
    } else if (i + 1 < out.length && fits([...out[i]!, ...out[i + 1]!])) {
      out[i]!.push(...out[i + 1]!);
      out.splice(i + 1, 1);
    } else {
      i++;
    }
  }
  return out;
}

/** 힌트 갈래(비어 있으면 '' = 갈래 없음). */
const familyKey = (b: Block) => [...new Set(b.hints)].sort().join('+');

/**
 * 설정 묶음: 예산으로 묶은 뒤, SETTINGS_SPLIT_CHARS보다 크고 힌트 갈래가 둘 이상 섞인 묶음은
 * 제목에서 다시 자른 조각을 갈래가 바뀔 때마다 끊어 SETTINGS_SPLIT_CHARS 예산으로 다시 묶는다(축이 아니라 제목 묶음으로).
 */
function settingsPacks(blocks: Block[], budget: number): Block[][] {
  return pack(blocks, budget).flatMap((bs) => {
    if (packChars(bs) <= SETTINGS_SPLIT_CHARS) return [bs];
    const pieces = bs.flatMap((b) => blocksOf(b.doc, b.paras, SETTINGS_SPLIT_CHARS, b.docHints, undefined, true));
    if (new Set(pieces.map(familyKey).filter(Boolean)).size < 2) return [bs];
    return pack(pieces, SETTINGS_SPLIT_CHARS, undefined, (prev, next) => familyKey(prev) !== familyKey(next));
  });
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

function unitAxes(kind: Exclude<UnitKind, 'manuscript'>, blocks: Block[]): ObservationAxis[] {
  const set = new Set<ObservationAxis>(BASE_AXES[kind]);
  for (const b of blocks) for (const h of b.hints) for (const a of HINT_AXES[h] ?? []) set.add(a);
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

/** 예산을 넘는 구간을 자른다. atHeadings면 예산과 상관없이 가장 높은 제목마다 먼저 자른다(제목 묶음별 힌트를 보려고). */
function blocksOf(doc: string, paras: Para[], budget: number, docHints: ReviewAxis[], chapter?: number, atHeadings = false): Block[] {
  let groups: Para[][] = [paras];
  if (atHeadings) {
    const levels = paras.slice(1).filter((p) => p.level !== undefined).map((p) => p.level!);
    if (levels.length) {
      const top = Math.min(...levels);
      groups = cutWhere(paras, (p, i) => i > 0 && p.level === top);
    }
  }
  return groups.flatMap((g) => splitParas(g, budget)).map((ps) => ({
    doc,
    paras: ps,
    hints: [...new Set([...docHints, ...ps.flatMap((p) => p.hints)])],
    docHints,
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
  const override = opts.budgetChars !== undefined ? Math.max(1000, Math.floor(opts.budgetChars)) : undefined;
  const budgets: Record<UnitKind, number> = override !== undefined
    ? { roster: override, settings: override, plan: override, manuscript: override }
    : { ...DEFAULT_BUDGETS };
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
      planBlocks.push(...blocksOf(doc.id, paras, budgets.plan, doc.axisHints));
    } else {
      // 설정집·기타: 인물·세력·장소·용어를 다루는 부분(문서 경로나 위쪽 제목 기준)은 인물표 묶음으로.
      const docRoster = doc.axisHints.some((h) => ROSTER_HINTS.has(h));
      const isRoster = (p: Para) => docRoster || p.hints.some((h) => ROSTER_HINTS.has(h));
      for (const run of cutWhere(paras, (p, i) => isRoster(p) !== isRoster(paras[i - 1]!))) {
        if (isRoster(run[0]!)) rosterBlocks.push(...blocksOf(doc.id, run, budgets.roster, doc.axisHints));
        else settingsBlocks.push(...blocksOf(doc.id, run, budgets.settings, doc.axisHints));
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
  // 예산을 넘는 화는 장면에서 잘라 이어진 하위 구간이 된다.
  const manuscriptBlocks = segments.flatMap((s) => blocksOf(s.doc, s.paras, budgets.manuscript, [], s.chapter));

  const makeUnits = (kind: Exclude<UnitKind, 'manuscript'>, packs: Block[][], prefixLetter: string): ExtractUnit[] =>
    packs.map((bs, i) => {
      const axes = unitAxes(kind, bs);
      return {
        unitId: `${kind}-${i + 1}`,
        kind,
        axes,
        ranges: toRanges(bs),
        chars: packChars(bs),
        ...(axes.includes('event') ? { eventIdPrefix: `${prefixLetter}${i + 1}` } : {}),
      };
    });

  const roster = makeUnits('roster', pack(rosterBlocks, budgets.roster), 'r');
  const settings = makeUnits('settings', settingsPacks(settingsBlocks, budgets.settings), 's');
  const plan = makeUnits('plan', pack(planBlocks, budgets.plan), 'p');

  // 원고: 이어진 화 범위(예산 안, 최대 MAX_CHAPTERS_PER_UNIT화)마다 flow·cast 두 묶음.
  const usedPrefix = new Map<string, number>();
  let unknownNo = 0;
  const flows: ExtractUnit[] = [];
  const manuscript: ExtractUnit[] = [];
  pack(manuscriptBlocks, budgets.manuscript, MAX_CHAPTERS_PER_UNIT).forEach((bs, i) => {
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
    const shared = {
      kind: 'manuscript' as const,
      ranges: toRanges(bs),
      chars: packChars(bs),
      ...(chapters.length ? { chapters: { from: Math.min(...chapters), to: Math.max(...chapters) } } : {}),
    };
    const flow: ExtractUnit = { unitId: `manuscript-${i + 1}-flow`, family: 'flow', axes: FAMILY_AXES.flow, focus: FAMILY_FOCUS.flow, ...shared, eventIdPrefix: prefix };
    const cast: ExtractUnit = { unitId: `manuscript-${i + 1}-cast`, family: 'cast', axes: FAMILY_AXES.cast, focus: FAMILY_FOCUS.cast, ...shared, ranges: toRanges(bs) };
    flows.push(flow);
    manuscript.push(flow, cast);
  });

  // 화 경계 잇기: flow 묶음 경계마다. 글자 수 예산으로 잇기 묶음을 나눈다.
  const stitches: Stitch[] = [];
  let group = 0;
  let groupChars = 0;
  for (let i = 0; i + 1 < flows.length; i++) {
    const a = flows[i]!;
    const b = flows[i + 1]!;
    const lastR = a.ranges[a.ranges.length - 1]!;
    const firstR = b.ranges[0]!;
    const after = stitchSide(lastR, parasByDoc.get(lastR.doc)!, 'end');
    const before = stitchSide(firstR, parasByDoc.get(firstR.doc)!, 'start');
    const chars = rangeChars(after, parasByDoc) + rangeChars(before, parasByDoc);
    if (group === 0 || groupChars + chars > STITCH_GROUP_CHARS) {
      group += 1;
      groupChars = 0;
    }
    groupChars += chars;
    stitches.push({
      after,
      before,
      ...(after.chapter !== undefined && before.chapter !== undefined ? { chapters: [after.chapter, before.chapter] as [number, number] } : {}),
      units: [a.unitId, b.unitId],
      eventIdPrefixes: [a.eventIdPrefix!, b.eventIdPrefix!],
      chars,
      group,
    });
  }

  // 단계: 인물표 → 설정·줄거리(인물표 이름을 그대로 씀) → 원고 flow·cast(규칙·물건·복선 이름까지 갖춘 뒤) → 잇기.
  // 단계마다 한 차례에 maxParallel개까지.
  const waves: ExtractUnit[][] = [];
  for (const phase of [roster, [...settings, ...plan], manuscript]) {
    for (let i = 0; i < phase.length; i += maxParallel) waves.push(phase.slice(i, i + maxParallel));
  }
  const perWave = waves.map((w) => w.length);
  for (let left = group; left > 0; left -= maxParallel) perWave.push(Math.min(maxParallel, left));
  const all = waves.flat();
  const totalChars = [...roster, ...settings, ...plan, ...flows].reduce((n, u) => n + u.chars, 0);
  const agents = all.length + group;
  const sentences: string[] = [];
  if (roster.length) sentences.push('먼저 인물·세력·장소·용어 이름을 정해요.');
  if (settings.length || plan.length) sentences.push(roster.length ? '그 이름 그대로 설정과 줄거리를 읽어요.' : '설정과 줄거리를 읽어요.');
  if (flows.length) {
    const split = flows.length > 1 ? `${flows.length}구간으로 나눠 ` : '';
    sentences.push(`원고는 화 순서대로 ${split}사건 흐름과 인물·표현을 따로 읽${stitches.length ? '고, 마지막에 화와 화 사이를 이어요' : '어요'}.`);
  }
  const text = all.length
    ? `문서 ${docs.length}개(${koCount(totalChars)})를 일의 양에 맞춰 ${agents}개 작업으로 나눠 ${perWave.length}차례에 걸쳐 읽어요. ${sentences.join(' ')}`
    : '새로 읽을 문서가 없어요.';
  return {
    waves,
    stitches,
    options: { maxParallel, budgets, maxChaptersPerUnit: MAX_CHAPTERS_PER_UNIT, minUnitChars: MIN_UNIT_CHARS, docs: sorted.map((d) => d.id) },
    summary: { units: all.length, agents, waves: perWave.length, perWave, stitchAgents: group, totalChars, docs: docs.length, text },
  };
}

function rangeChars(r: PlanRange, parasByDoc: Map<string, Para[]>): number {
  return sum((parasByDoc.get(r.doc) ?? []).filter((p) => p.no >= r.fromParagraph && p.no <= r.toParagraph));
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
