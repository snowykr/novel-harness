/**
 * 답 → 작가 문서 반영(question-loop.md §3, §4).
 * 미리보기(nh_reflect_preview) → 승인(nh_reflect). 대상은 `설정집/`·`줄거리/`뿐이고 `원고/`는 절대 고치지 않는다.
 * 반영 줄 끝에 숨은 앵커 `<!-- nh:<id> -->`를 달고, 원래 BOM·줄바꿈·정규화 형식을 지켜 쓴다(writeAuthorFile).
 * gdocs 모드는 core가 원격 문서를 쓰지 않는다: 편집 계획을 돌려주고 'Docs에 반영 대기'로 두었다가 nh_reflect_ack로 마무리한다.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NhError } from '../core/errors.js';
import { exists, readAuthorFile, withLock, writeAuthorFile, type TextFormat } from '../core/fsx.js';
import { normalizeText, sha256, stableHash } from '../core/hash.js';
import { computeIndex } from '../core/index-build.js';
import { appendReflectDecisionUnlocked, harnessVersionChain, readDecisions, toolApproval } from '../core/ledger.js';
import { turnEvidence } from '../hooks/turns.js';
import { fromPosixRel } from '../core/paths.js';
import { loadQuestions, saveQuestions } from '../core/questions-file.js';
import { currentVersion, loadRegistry, readGdocsCache, readSource } from '../core/sources.js';
import {
  WORK_SETTING_UNITS,
  type Decision,
  type Observation,
  type Question,
  type SourceDocMeta,
  type SourceRegistry,
} from '../core/types.js';
import { applyWithHistory, NH_PATHS, type Workspace } from '../core/workspace.js';
import { InterpretationSchema, type Interpretation } from './answer.js';
import {
  assertReflectablePath,
  chapterOfQuestion,
  isReflectableDoc,
  monthDay,
  mutateQuestions,
  normalizeDocRel,
  primaryLocator,
  shortText,
} from './common.js';
import { formatSettingValue, SETTING_NAMES } from './settings.js';

export type ReflectState =
  | 'insert' | 'replace' | 'create-doc' | 'already' | 'lost' | 'needs-target' | 'not-answered' | 'gdocs-plan' | 'pending' | 'record-only' | 'stale';

export interface LineEdit {
  /** 정규화(LF) 줄 배열의 위치(0부터). */
  at: number;
  deleteCount: number;
  insert: string[];
}

export interface GdocsEditPlan {
  docId: string;
  fileId: string;
  tabId?: string;
  title?: string;
  /** 이 줄 바로 뒤에 넣는다(없으면 문서 끝). */
  anchorText?: string;
  insertText: string;
  requiredRevisionId: string;
  namedRange: string;
}

export interface ReflectPlan {
  questionId: string;
  displayNo?: number;
  kind: Question['kind'];
  state: ReflectState;
  message: string;
  doc?: string;
  section?: string;
  /** 반영 문장(앵커 제외). */
  line?: string;
  /** 문서에 실제로 들어갈 줄(앵커 포함). */
  fullLine?: string;
  anchor?: string;
  /** 대상 문서 바이트 sha256(새 문서면 null). */
  base?: string | null;
  context?: { before: string[]; after: string[] };
  /** 줄 번호(1부터, 정규화 텍스트 기준). */
  lineNo?: number;
  previewHash?: string;
  edit?: LineEdit;
  gdocs?: GdocsEditPlan;
  /** 같은 문서에 한 번에 적는 답들(둘 이상일 때). previewHash는 묶음 전체의 해시이고, added는 문서에 실제로 들어갈 줄(문서 순서). */
  batch?: { questionIds: string[]; added: string[] };
}

/** 질문 답을 적어도 되는 문서 종류(원고·아이디어는 아님). */
const REFLECTABLE_KINDS = new Set<SourceDocMeta['kind']>(['설정집', '줄거리']);

// ───────────────────────── 문서 목록 ─────────────────────────

interface CatalogDoc {
  id: string;
  kind: SourceDocMeta['kind'];
  /** 확장자 뺀 파일 이름(gdocs는 제목). */
  base: string;
  chapterNo?: number;
  path?: string;
  meta: SourceDocMeta;
}

function baseName(s: string): string {
  return path.posix.basename(s).replace(/\.(md|markdown|txt)$/i, '').normalize('NFC');
}

function catalogOf(reg: SourceRegistry, gdocs: boolean): CatalogDoc[] {
  return reg.docs
    .filter((d) => !d.readError && (gdocs ? !!d.gdocs : !d.gdocs))
    .map((d) => ({
      id: d.id,
      kind: d.kind,
      base: baseName(d.gdocs ? d.title ?? d.id : d.path ?? d.id),
      ...(d.chapterNo ? { chapterNo: d.chapterNo } : {}),
      ...(d.path ? { path: d.path } : {}),
      meta: d,
    }));
}

interface Ctx {
  ws: Workspace;
  gdocs: boolean;
  reg: SourceRegistry;
  catalog: CatalogDoc[];
  obs: Map<string, Observation>;
  decisions: Map<string, Decision>;
  /** nh 반영으로만 이어진 판본 이동을 따라간다. */
  chain: (doc: string, version: string) => string;
}

async function makeCtx(ws: Workspace): Promise<Ctx> {
  const [reg, decisions, index] = await Promise.all([loadRegistry(ws), readDecisions(ws), computeIndex(ws)]);
  const gdocs = ws.config.mode === 'gdocs';
  return {
    ws,
    gdocs,
    reg,
    catalog: catalogOf(reg, gdocs),
    obs: new Map(index.observations.map((o) => [o.id, o])),
    decisions: new Map(decisions.map((d) => [d.id, d])),
    chain: harnessVersionChain(decisions),
  };
}

// ───────────────────────── 반영 문장(§3.2) ─────────────────────────

function windowText(w: { from: number; to: number }): string {
  return w.from === w.to ? `${w.from}화` : `${w.from}~${w.to}화`;
}

function interpOf(q: Question): Interpretation | null {
  const parsed = InterpretationSchema.safeParse(q.answer?.value);
  return parsed.success ? parsed.data : null;
}

function entityLabel(ctx: Ctx, id: string): string | undefined {
  const o = ctx.obs.get(id);
  if (!o) return undefined;
  if (o.axis === 'entity') return o.name;
  if (o.axis === 'promise') return o.label;
  if (o.axis === 'relation') return o.a;
  if (o.axis === 'honorific') return o.from;
  return undefined;
}

/** kind별 반영 문장(앵커 제외). 꼬리표 `(작가 답변, 월/일)`는 고정. */
export function reflectionLine(q: Question, it: Interpretation, decision: Decision): string {
  const date = monthDay(decision.ts);
  const rec = q.recommendation;
  const recConfirmed = !!it.useRecommendation && !!rec;
  let tag = recConfirmed ? `추천 확인, 작가 답변, ${date}` : `작가 답변, ${date}`;
  let body: string;
  switch (q.kind) {
    case 'timing': {
      // '진행 기준' 표: 정한 줄을 한 줄로(고친 줄은 추천값을 함께).
      const rows = (q.settingRows ?? []).filter((r) => r.decided);
      if (rows.length === 0) {
        body = it.text;
        break;
      }
      const parts = rows.map((r) => {
        const unit = WORK_SETTING_UNITS[r.key];
        const v = r.decided!.value;
        const recV = r.recommendation.value;
        return `${SETTING_NAMES[r.key]} ${formatSettingValue(v, unit)}${recV !== undefined && recV !== v ? `(추천 ${formatSettingValue(recV, unit)}에서 고침)` : ''}`;
      });
      body = `진행 기준: ${parts.join(' · ')}`;
      tag = rows.every((r) => r.recommendation.value === r.decided!.value) ? `추천 확인, 작가 답변, ${date}` : `작가 답변, ${date}`;
      break;
    }
    case 'payoff-plan': {
      const st = decision.payload?.softTarget as { from: number; to: number } | undefined;
      if (it.plan === 'unknown') body = '회수 계획: 아직 모름';
      else if (it.plan === 'bait') body = '회수 안 함: 미끼';
      else if (st) body = `회수 계획: ${windowText(st)} 무렵`;
      else body = `회수 계획: ${it.text}`;
      break;
    }
    case 'stale-thread':
      body = it.value !== undefined ? `방치 알림: ${it.value}화` : `진행 메모: ${it.text}`;
      break;
    case 'flashback': {
      const scene = primaryLocator(q)?.scene;
      body = `${it.label ?? (scene !== undefined ? `장면 ${scene}` : '장면')}: ${it.text}`;
      break;
    }
    default: {
      const DEFAULT_LABEL: Partial<Record<Question['kind'], string>> = {
        identity: '별칭',
        'fact-status': '사실 여부',
        'relation-reading': '관계 해석',
        gap: '거리·시간',
        'missing-setting': '설정',
        'order-anchor': '작중 순서',
        classify: '분류',
        intent: '호칭',
      };
      body = `${it.label ?? DEFAULT_LABEL[q.kind] ?? '작가 답'}: ${it.text}`;
    }
  }
  return `- ${body} (${tag})`;
}

export function anchorIdOf(decisionId: string, questionId: string): string {
  return `nh:${sha256(`${decisionId}|${questionId}`).slice(0, 6)}`;
}

const ANCHOR_RE = /\s*<!--\s*nh:[0-9a-z]+\s*-->\s*$/;

function stripAnchor(line: string): string {
  return line.replace(ANCHOR_RE, '').trim();
}

// ───────────────────────── 대상 문서·위치 ─────────────────────────

type Target =
  | { doc: string; exists: boolean; mode: 'promise'; label: string; section?: string }
  | { doc: string; exists: boolean; mode: 'section'; section: string }
  | { doc: string; exists: boolean; mode: 'end' }
  | { doc: string; exists: boolean; mode: 'before'; quote: string }
  /** 여러 인물을 한 문서에 모은 설정집: 인물 이름 제목 아래, keys 중 처음 맞는 소제목 끝(없으면 인물 절 끝). */
  | { doc: string; exists: boolean; mode: 'entity'; name: string; keys: string[] };

/** 이름(확장자 뺼 파일 이름·gdocs 제목)이 같은 문서. 둘 이상이면 고르지 않는다(추측해서 엉뚱한 문서에 쓰지 않게). */
function findByBase(ctx: Ctx, base: string, kind?: SourceDocMeta['kind']): CatalogDoc | undefined {
  const b = base.normalize('NFC');
  const found = ctx.catalog.filter((d) => d.base === b && (!kind || d.kind === kind));
  return found.length === 1 ? found[0] : undefined;
}

/** 기본 경로 문서(예: 줄거리/복선.md). 로컬은 디스크에 있으면 있는 것(아직 등록 전이어도), gdocs는 같은 제목의 문서. */
async function defaultDoc(ctx: Ctx, rel: string): Promise<{ doc: string; exists: boolean } | null> {
  const kind = rel.split('/')[0] as SourceDocMeta['kind'];
  const found = findByBase(ctx, baseName(rel), kind);
  if (ctx.gdocs) return found ? { doc: found.id, exists: true } : null;
  if (found) return { doc: found.id, exists: true };
  return { doc: rel, exists: await exists(fromPosixRel(ctx.ws.root, rel)) };
}

/** 한 문서에 모은 설정집에서 인물 절 안의 소제목 후보. */
const ENTITY_KEYS: Partial<Record<Question['kind'], string[]>> = {
  identity: ['별칭', '이름'],
  intent: ['호칭', '부르는 말', '말버릇'],
  'relation-reading': ['관계'],
  'fact-status': ['지금 상태', '상태'],
};

/** 화 카드가 없을 때 같은 주제의 절을 찾는 제목 후보. */
const TOPIC_KEYS: Partial<Record<Question['kind'], string[]>> = {
  gap: ['걸리는 시간', '이동', '거리'],
  'order-anchor': ['연표', '순서'],
  flashback: ['회상'],
};

/** 근거가 있는 문서를 먼저, 그다음 나머지 문서를 kinds 순서로. */
function candidateDocs(ctx: Ctx, q: Question, kinds: SourceDocMeta['kind'][]): CatalogDoc[] {
  const ok = ctx.catalog.filter((d) => kinds.includes(d.kind) && d.chapterNo === undefined);
  const ev = new Set(q.evidence.map((l) => l.doc));
  return [...ok.filter((d) => ev.has(d.id)), ...ok.filter((d) => !ev.has(d.id))];
}

async function resolveTarget(ctx: Ctx, q: Question, it: Interpretation): Promise<Target | { needs: string }> {
  if (it.reflect) {
    const doc = normalizeDocRel(it.reflect.doc);
    let id: string;
    let ex: boolean;
    if (ctx.gdocs) {
      // Google 문서: id 또는 제목이 딱 하나로 가리키는 설정집·줄거리 문서여야 한다(원고 문서는 절대 아님).
      const byId = ctx.catalog.filter((d) => d.id === doc);
      const matches = byId.length > 0 ? byId : ctx.catalog.filter((d) => d.base === baseName(doc));
      if (matches.length === 0) return { needs: `Google 문서에서 '${baseName(doc)}' 문서를 찾지 못했어요. 어느 문서에 적을지 알려 주세요.` };
      if (matches.length > 1) return { needs: `'${baseName(doc)}' 이름의 Google 문서가 여러 개예요. 어느 문서에 적을지 더 자세히 알려 주세요.` };
      if (!REFLECTABLE_KINDS.has(matches[0]!.kind)) return { needs: `'${baseName(doc)}'은(는) 설정집이나 줄거리 문서가 아니라 적지 않아요. 설정집이나 줄거리 문서를 골라 주세요.` };
      id = matches[0]!.id;
      ex = true;
    } else {
      id = ctx.catalog.find((d) => d.id === doc)?.id ?? doc;
      if (!isReflectableDoc(id)) return { needs: `'${baseName(doc)}'은(는) 원고나 작가 문서 밖이라 적지 않아요. 설정집이나 줄거리 문서를 골라 주세요.` };
      ex = await exists(fromPosixRel(ctx.ws.root, id));
    }
    return it.reflect.section ? { doc: id, exists: ex, mode: 'section', section: it.reflect.section } : { doc: id, exists: ex, mode: 'end' };
  }
  const entityId = 'entity' in q.target ? q.target.entity : undefined;
  switch (q.kind) {
    case 'payoff-plan':
    case 'stale-thread': {
      const label = entityId ? entityLabel(ctx, entityId) : undefined;
      if (!label) return { needs: '어느 복선 항목에 적을지 찾지 못했어요. 문서와 제목을 알려 주세요.' };
      const d = await defaultDoc(ctx, '줄거리/복선.md');
      if (!d) return { needs: "Google 문서에 '복선' 문서가 없어요. 어느 문서에 적을지 알려 주세요." };
      return { ...d, mode: 'promise', label };
    }
    case 'timing': {
      const d = await defaultDoc(ctx, '줄거리/진행 기준.md');
      if (!d) return { needs: "Google 문서에 '진행 기준' 문서가 없어요. 어느 문서에 적을지 알려 주세요." };
      return { ...d, mode: 'end' };
    }
    case 'identity':
    case 'intent':
    case 'relation-reading':
    case 'fact-status': {
      const name = entityId ? entityLabel(ctx, entityId) : undefined;
      const SECTION: Partial<Record<Question['kind'], string>> = { identity: '별칭', intent: '호칭', 'relation-reading': '관계' };
      const section = SECTION[q.kind];
      const own = name ? findByBase(ctx, name, '설정집') : undefined;
      if (own) return section ? { doc: own.id, exists: true, mode: 'section', section } : { doc: own.id, exists: true, mode: 'end' };
      if (q.kind === 'relation-reading') {
        const rel = findByBase(ctx, '관계', '설정집');
        if (rel) return { doc: rel.id, exists: true, mode: 'end' };
      }
      if (name) {
        for (const d of candidateDocs(ctx, q, ['설정집'])) {
          const lines = await docLines(ctx, d.id);
          if (lines && findHeading(lines, name, 0, lines.length, true) !== -1) return { doc: d.id, exists: true, mode: 'entity', name, keys: ENTITY_KEYS[q.kind] ?? [] };
        }
      }
      const evDoc = q.evidence.map((l) => ctx.catalog.find((d) => d.id === l.doc)).find((d) => d && d.kind === '설정집');
      if (evDoc) return { doc: evDoc.id, exists: true, mode: 'end' };
      return { needs: `${name ? `'${name}'의 ` : ''}설정집 문서를 찾지 못했어요. 어느 문서에 적을지 알려 주세요.` };
    }
    case 'flashback':
    case 'order-anchor':
    case 'gap':
    case 'missing-setting': {
      const ch = chapterOfQuestion(q);
      const cards = ctx.catalog.filter((d) => d.kind === '줄거리' && d.chapterNo === ch);
      const card = cards.find((d) => /카드|화별/.test(d.path ?? d.base)) ?? cards[0];
      if (card) {
        const scene = primaryLocator(q)?.scene;
        if (q.kind === 'flashback' && scene !== undefined) return { doc: card.id, exists: true, mode: 'section', section: `장면 ${scene}` };
        return { doc: card.id, exists: true, mode: 'end' };
      }
      const keys = TOPIC_KEYS[q.kind] ?? [];
      if (keys.length > 0) {
        for (const d of candidateDocs(ctx, q, ['설정집', '줄거리'])) {
          const lines = await docLines(ctx, d.id);
          if (!lines) continue;
          for (const key of keys) {
            const h = findHeading(lines, key);
            if (h !== -1) return { doc: d.id, exists: true, mode: 'section', section: headingAt(lines[h]!)!.text };
          }
        }
      }
      if (q.kind === 'gap' || q.kind === 'missing-setting') {
        const evDoc = q.evidence.map((l) => ctx.catalog.find((d) => d.id === l.doc)).find((d) => d && d.kind === '설정집');
        if (evDoc) return { doc: evDoc.id, exists: true, mode: 'end' };
      }
      return { needs: `${ch !== undefined ? `${ch}화 ` : ''}화 카드를 찾지 못했어요. 어느 문서에 적을지 알려 주세요.` };
    }
    case 'classify': {
      if (!('locator' in q.target)) return { needs: '분류할 단락을 찾지 못했어요.' };
      const doc = q.target.locator.doc;
      const reflectable = ctx.gdocs ? REFLECTABLE_KINDS.has(ctx.catalog.find((d) => d.id === doc)?.kind ?? '원고') : isReflectableDoc(doc);
      if (!reflectable) return { needs: '원고에는 적지 않아요. 문서 이동은 따로 제안할게요.' };
      return { doc, exists: true, mode: 'before', quote: q.target.locator.quote };
    }
  }
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function headingAt(line: string): { level: number; text: string } | null {
  const m = HEADING.exec(line);
  return m ? { level: m[1]!.length, text: m[2]!.trim().normalize('NFC') } : null;
}

function sectionEnd(lines: string[], start: number, level: number): number {
  for (let i = start + 1; i < lines.length; i++) {
    const h = headingAt(lines[i]!);
    if (h && h.level <= level) return i;
  }
  return lines.length;
}

/** (start, end) 안의 마지막 내용 줄 뒤 위치. 내용이 없으면 start 바로 뒤. */
function afterContent(lines: string[], start: number, end: number): number {
  for (let i = end - 1; i > start; i--) if (lines[i]!.trim() !== '') return i + 1;
  return start + 1;
}

function findHeading(lines: string[], text: string, from = 0, to = lines.length, exact = false): number {
  const t = text.normalize('NFC').trim();
  let partial = -1;
  for (let i = from; i < to; i++) {
    const h = headingAt(lines[i]!);
    if (!h) continue;
    if (h.text === t) return skipEmptyDuplicate(lines, i, to);
    if (!exact && partial === -1 && h.text.includes(t)) partial = i;
  }
  return partial === -1 ? -1 : skipEmptyDuplicate(lines, partial, to);
}

/** 내용 없이 같은 제목이 바로 다시 나오면(문서 제목 + 첫 제목 등) 뒤의 것을 쓴다. */
function skipEmptyDuplicate(lines: string[], i: number, to: number): number {
  const h = headingAt(lines[i]!)!;
  let j = i + 1;
  while (j < to && lines[j]!.trim() === '') j++;
  const next = j < to ? headingAt(lines[j]!) : null;
  return next && next.level === h.level && next.text === h.text ? skipEmptyDuplicate(lines, j, to) : i;
}

function isListOrBlankLine(line: string | undefined): boolean {
  return line === undefined || line.trim() === '' || /^\s*[-*+]\s/.test(line) || headingAt(line) !== null;
}

/** 문서 끝(마지막 내용 줄 뒤)에 덧붙인다. 앞이 문단·표면 빈 줄을 하나 둔다. */
function appendAtEnd(lines: string[], add: string[]): LineEdit {
  const at = afterContent(lines, -1, lines.length);
  const prev = at > 0 ? lines[at - 1] : undefined;
  const sep = isListOrBlankLine(prev) && !(add[0] && headingAt(add[0])) ? [] : at === 0 ? [] : [''];
  return { at, deleteCount: 0, insert: [...sep, ...add] };
}

function computeEdit(lines: string[], target: Target, fullLine: string): LineEdit | { needs: string } {
  switch (target.mode) {
    case 'promise': {
      const h = findHeading(lines, target.label);
      if (h === -1) return appendAtEnd(lines, [`## ${target.label}`, fullLine]);
      const level = headingAt(lines[h]!)!.level;
      const end = sectionEnd(lines, h, level);
      for (const key of ['어떻게 풀', '회수 계획', '계획']) {
        const sub = findHeading(lines, key, h + 1, end);
        if (sub !== -1) {
          const subEnd = sectionEnd(lines, sub, headingAt(lines[sub]!)!.level);
          return { at: afterContent(lines, sub, Math.min(subEnd, end)), deleteCount: 0, insert: [fullLine] };
        }
      }
      return { at: afterContent(lines, h, end), deleteCount: 0, insert: [fullLine] };
    }
    case 'section': {
      const h = findHeading(lines, target.section);
      if (h === -1) return appendAtEnd(lines, [fullLine]);
      const end = sectionEnd(lines, h, headingAt(lines[h]!)!.level);
      return { at: afterContent(lines, h, end), deleteCount: 0, insert: [fullLine] };
    }
    case 'end':
      return appendAtEnd(lines, [fullLine]);
    case 'entity': {
      const h = findHeading(lines, target.name, 0, lines.length, true);
      if (h === -1) return appendAtEnd(lines, [fullLine]);
      const end = sectionEnd(lines, h, headingAt(lines[h]!)!.level);
      for (const key of target.keys) {
        const sub = findHeading(lines, key, h + 1, end);
        if (sub !== -1) return { at: afterContent(lines, sub, Math.min(sectionEnd(lines, sub, headingAt(lines[sub]!)!.level), end)), deleteCount: 0, insert: [fullLine] };
      }
      return { at: afterContent(lines, h, end), deleteCount: 0, insert: [fullLine] };
    }
    case 'before': {
      const idx = lines.findIndex((l) => l.includes(target.quote) || target.quote.includes(l.trim()) && l.trim() !== '');
      if (idx === -1) return { needs: '분류할 단락이 문서에서 안 보여요. 지우셨나요?' };
      return { at: idx, deleteCount: 0, insert: [fullLine] };
    }
  }
}

function newDocLines(target: Target, fullLine: string): string[] {
  const title = baseName(target.doc);
  if (target.mode === 'promise') return [`# ${title}`, '', `## ${target.label}`, fullLine, ''];
  if (target.mode === 'section') return [`# ${title}`, '', `## ${target.section}`, fullLine, ''];
  return [`# ${title}`, '', fullLine, ''];
}

// ───────────────────────── 위치 다시 찾기(§3.3) ─────────────────────────

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.replace(/\s+/g, '');
  for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1);
  return m;
}

function dice(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  let total = 0;
  for (const v of A.values()) total += v;
  for (const v of B.values()) total += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return total === 0 ? 0 : (2 * inter) / total;
}

/** 내부 상수: 문장 퍼지 일치 하한. */
const FUZZY_LINE_MIN = 0.85;

export interface LocateResult {
  found: boolean;
  doc?: string;
  lineNo?: number;
  by?: 'anchor' | 'sentence' | 'fuzzy';
  /** 후보 수(0 또는 2 이상이면 찾지 못함). */
  candidates: number;
}

async function docLines(ctx: Ctx, doc: string): Promise<string[] | null> {
  try {
    if (ctx.gdocs) return (await readSource(ctx.ws, doc, ctx.reg)).text.split('\n');
    const { decoded } = await readAuthorFile(fromPosixRel(ctx.ws.root, doc));
    return normalizeText(decoded).split('\n');
  } catch {
    return null;
  }
}

/** 반영한 문장을 찾는다: ① 앵커(같은 문서 → 다른 작가 문서) ② 문장 일치 ③ 퍼지 일치. 후보가 0개거나 2개 이상이면 못 찾음. */
export async function locateReflection(ctx: Ctx, ref: { doc: string; quote: string; anchor?: string | undefined }): Promise<LocateResult> {
  const docs = [ref.doc, ...ctx.catalog.map((d) => d.id).filter((id) => id !== ref.doc && (ctx.gdocs || isReflectableDoc(id)))];
  if (ref.anchor && !ref.anchor.startsWith('nh-')) {
    for (const doc of docs) {
      const lines = await docLines(ctx, doc);
      if (!lines) continue;
      const i = lines.findIndex((l) => l.includes(`<!-- ${ref.anchor} -->`));
      if (i !== -1) return { found: true, doc, lineNo: i + 1, by: 'anchor', candidates: 1 };
    }
  }
  const lines = await docLines(ctx, ref.doc);
  if (!lines) return { found: false, candidates: 0 };
  const want = stripAnchor(ref.quote);
  const exact = lines.map((l, i) => [stripAnchor(l), i] as const).filter(([l]) => l === want);
  if (exact.length === 1) return { found: true, doc: ref.doc, lineNo: exact[0]![1] + 1, by: 'sentence', candidates: 1 };
  if (exact.length > 1) return { found: false, candidates: exact.length };
  const fuzzy = lines.map((l, i) => [dice(stripAnchor(l), want), i] as const).filter(([s]) => s >= FUZZY_LINE_MIN);
  if (fuzzy.length === 1) return { found: true, doc: ref.doc, lineNo: fuzzy[0]![1] + 1, by: 'fuzzy', candidates: 1 };
  return { found: false, candidates: fuzzy.length };
}

// ───────────────────────── 미리보기 ─────────────────────────

function baseHash(bytes: Uint8Array | null): string | null {
  return bytes ? sha256(bytes) : null;
}

async function planFor(ctx: Ctx, q: Question, lineOverride?: string): Promise<ReflectPlan> {
  const head = { questionId: q.id, kind: q.kind, ...(q.displayNo !== undefined ? { displayNo: q.displayNo } : {}) };
  if (q.status !== 'answered' || !q.decisionId) return { ...head, state: 'not-answered', message: '아직 답하지 않은 질문이에요.' };
  const decision = ctx.decisions.get(q.decisionId);
  const it = interpOf(q);
  if (!decision || !it) return { ...head, state: 'not-answered', message: '답 기록을 찾지 못했어요. 다시 답해 주세요.' };
  const anchor = anchorIdOf(decision.id, q.id);
  const line = (lineOverride ?? reflectionLine(q, it, decision)).trim();
  if (!line) return { ...head, state: 'needs-target', message: '반영 문장이 비어 있어요.' };
  const prev = q.reflectedTo[0];

  let drifted = false;
  if (q.reflection === 'Docs에 반영 대기' && q.reflectionPending) {
    const p = q.reflectionPending;
    const quote = prev?.quote ?? line;
    const saved = savedGdocsPlan(ctx, p);
    if (saved) {
      return {
        ...head,
        state: 'pending',
        doc: p.doc,
        line: quote,
        anchor: saved.namedRange,
        gdocs: saved,
        message: `Docs에 반영 대기 중이에요. Google 문서 '${saved.title ?? baseName(p.doc)}'에 저장된 계획대로 넣은 뒤 알려 주세요.`,
      };
    }
    // 계획을 만든 뒤 문서 판본이 바뀜: 이미 들어갔으면 완료 확인만, 아니면 지금 문서로 계획을 다시 만든다.
    const lines = ctx.catalog.some((d) => d.id === p.doc) ? await docLines(ctx, p.doc) : null;
    if (lines && lines.some((l) => stripAnchor(l) === quote)) {
      return { ...head, state: 'pending', doc: p.doc, line: quote, message: '문장이 이미 Google 문서에 들어간 것 같아요. 반영을 마친 새 판본으로 완료를 알려 주세요.' };
    }
    drifted = true;
  }
  if ((q.reflection === '반영됨' || q.reflection === '재확인 필요') && prev && (prev.anchor === anchor || prev.anchor === `nh-${anchor.slice(3)}`)) {
    const loc = await locateReflection(ctx, prev);
    if (loc.found) {
      return {
        ...head,
        state: 'already',
        doc: loc.doc!,
        line: prev.quote,
        anchor,
        lineNo: loc.lineNo!,
        message: loc.by === 'anchor' ? `이미 반영돼 있어요(${loc.doc} ${loc.lineNo}번째 줄).` : `위치 표시는 지워졌지만 문장으로 찾았어요(${loc.doc} ${loc.lineNo}번째 줄).`,
      };
    }
    return {
      ...head,
      state: 'lost',
      doc: prev.doc,
      line: prev.quote,
      anchor,
      message: `반영했던 문장(“${shortText(prev.quote, 40)}”)이 ${prev.doc}에서 안 보여요. 지우셨나요?`,
    };
  }

  const drift = await basisDrift(ctx, q);
  if (drift.length > 0) {
    return {
      ...head,
      state: 'stale',
      line,
      message: `답한 뒤 근거 문서(${drift.map((d) => `'${baseName(d)}'`).join(', ')})가 바뀌었어요. 바뀐 내용으로 질문을 다시 보여 드릴게요.`,
    };
  }

  const target = await resolveTarget(ctx, q, it);
  if ('needs' in target) return { ...head, state: 'needs-target', message: target.needs, line };
  const section = target.mode === 'promise' ? target.label : target.mode === 'section' ? target.section : target.mode === 'entity' ? target.name : undefined;

  if (ctx.gdocs) {
    const cat = ctx.catalog.find((d) => d.id === target.doc);
    if (!cat || !cat.meta.gdocs || !REFLECTABLE_KINDS.has(cat.kind)) {
      return { ...head, state: 'needs-target', message: '설정집이나 줄거리 Google 문서에만 적어요. 원고에는 적지 않아요. 어느 문서에 적을지 알려 주세요.', line };
    }
    const lines = (await docLines(ctx, target.doc)) ?? [];
    const named = `nh-${anchor.slice(3)}`;
    const edit = computeEdit(lines, target, line);
    if ('needs' in edit) return { ...head, state: 'needs-target', message: edit.needs, line };
    const anchorText = edit.at > 0 ? lines[edit.at - 1] : undefined;
    const gd: GdocsEditPlan = {
      docId: cat.id,
      fileId: cat.meta.gdocs!.fileId,
      ...(cat.meta.gdocs!.tabId ? { tabId: cat.meta.gdocs!.tabId } : {}),
      ...(cat.meta.title ? { title: cat.meta.title } : {}),
      ...(anchorText !== undefined ? { anchorText } : {}),
      insertText: `${edit.insert.join('\n')}\n`,
      requiredRevisionId: cat.meta.gdocs!.revisionId,
      namedRange: named,
    };
    const plan: ReflectPlan = {
      ...head,
      state: 'gdocs-plan',
      doc: cat.id,
      line,
      fullLine: line,
      anchor: named,
      base: cat.meta.gdocs!.revisionId,
      gdocs: gd,
      message: `${drifted ? '전에 만든 편집 계획 뒤로 문서가 바뀌어 계획을 다시 만들었어요. ' : ''}Google 문서 '${cat.meta.title ?? baseName(cat.id)}'에 넣을 문장이에요. 승인하면 편집 계획을 드릴게요.`,
      ...(section ? { section } : {}),
    };
    plan.previewHash = stableHash({ q: q.id, d: decision.id, gd, line });
    return plan;
  }

  const fullLine = `${line} <!-- ${anchor} -->`;
  let abs: string;
  try {
    abs = await assertReflectablePath(ctx.ws.root, target.doc);
  } catch (err) {
    if (err instanceof NhError) return { ...head, state: 'needs-target', message: err.message, line };
    throw err;
  }
  let bytes: Buffer | null = null;
  let lines: string[];
  if (target.exists) {
    const f = await readAuthorFile(abs);
    bytes = f.bytes;
    lines = normalizeText(f.decoded).split('\n');
  } else {
    lines = [];
  }
  let edit: LineEdit;
  let state: ReflectState;
  const oldIdx = prev?.anchor && prev.anchor !== anchor ? lines.findIndex((l) => l.includes(`<!-- ${prev.anchor} -->`)) : -1;
  if (oldIdx !== -1) {
    edit = { at: oldIdx, deleteCount: 1, insert: [fullLine] };
    state = 'replace';
  } else if (!target.exists) {
    edit = { at: 0, deleteCount: 0, insert: newDocLines(target, fullLine) };
    state = 'create-doc';
  } else {
    const e = computeEdit(lines, target, fullLine);
    if ('needs' in e) return { ...head, state: 'needs-target', message: e.needs, line };
    edit = e;
    state = 'insert';
  }
  const base = baseHash(bytes);
  const lineIdx = edit.at + edit.insert.indexOf(fullLine);
  const plan: ReflectPlan = {
    ...head,
    state,
    doc: target.doc,
    line,
    fullLine,
    anchor,
    base,
    edit,
    lineNo: lineIdx + 1,
    context: { before: lines.slice(Math.max(0, edit.at - 2), edit.at), after: lines.slice(edit.at + edit.deleteCount, edit.at + edit.deleteCount + 2) },
    message:
      state === 'create-doc'
        ? `${target.doc} 문서를 새로 만들어 적을게요.`
        : state === 'replace'
          ? `${target.doc}의 이전 답 문장을 바꿀게요.`
          : `${target.doc}${section ? `의 '${section}'` : ''}에 한 줄 적을게요.`,
    ...(section ? { section } : {}),
  };
  plan.previewHash = stableHash({ q: q.id, d: decision.id, doc: target.doc, base, edit, state });
  TARGETS.set(plan, target);
  return plan;
}

/** 로컬 계획의 대상 위치(같은 문서에 여러 답을 한 번에 적을 때 다시 계산하려고 둔다). */
const TARGETS = new WeakMap<ReflectPlan, Target>();

/** 저장된 gdocs 편집 계획. 등록된 문서 판본이 계획의 requiredRevisionId와 같을 때만 돌려준다. */
function savedGdocsPlan(ctx: Ctx, p: NonNullable<Question['reflectionPending']>): GdocsEditPlan | null {
  const cat = ctx.catalog.find((d) => d.id === p.doc);
  const g = cat?.meta.gdocs;
  if (!cat || !g || !REFLECTABLE_KINDS.has(cat.kind) || !p.requiredRevisionId || g.revisionId !== p.requiredRevisionId || !p.namedRange) return null;
  return {
    docId: cat.id,
    fileId: g.fileId,
    ...(g.tabId ? { tabId: g.tabId } : {}),
    ...(cat.meta.title ? { title: cat.meta.title } : {}),
    ...(p.anchorText !== undefined ? { anchorText: p.anchorText } : {}),
    insertText: p.insertText,
    requiredRevisionId: p.requiredRevisionId,
    namedRange: p.namedRange,
  };
}

/** 답 결정의 근거 문서 중 그 뒤로 바뀐 것(nh 반영으로만 바뀐 건 제외). 진행 기준 표는 줄마다의 결정을 본다. */
async function basisDrift(ctx: Ctx, q: Question): Promise<string[]> {
  const ids = q.kind === 'timing' && q.settingRows?.length ? q.settingRows.map((r) => r.decided?.decisionId) : [q.decisionId];
  const out = new Set<string>();
  for (const id of ids) {
    const d = id ? ctx.decisions.get(id) : undefined;
    if (!d) continue;
    for (const [doc, v] of Object.entries(d.basis.docVersions)) {
      const cur = await currentVersion(ctx.ws, doc, ctx.reg);
      if (cur === null || (cur !== v && cur !== ctx.chain(doc, v))) out.add(doc);
    }
  }
  return [...out].sort();
}

export interface PreviewInput {
  questionIds?: string[];
  /** 고쳐서 반영: 질문별 반영 문장. */
  edits?: { questionId: string; line: string }[];
}

function pickQuestions(file: { questions: Question[] }, ids?: string[]): Question[] {
  if (ids && ids.length > 0) {
    return ids.map((id) => {
      const q = file.questions.find((x) => x.id === id || String(x.displayNo) === id.replace(/[^0-9]/g, ''));
      if (!q) throw new NhError('question-not-found', `질문을 찾지 못했어요: ${id}`);
      return q;
    });
  }
  return file.questions.filter(
    (q) => q.status === 'answered' && (q.reflection === '미반영' || q.reflection === undefined || q.reflection === '재확인 필요' || q.reflection === 'Docs에 반영 대기'),
  );
}

/** 로컬 문서에 쓰는 계획(같은 문서에 여러 답이면 한 번에 적는다). */
function isLocalWrite(plan: ReflectPlan): boolean {
  return (plan.state === 'insert' || plan.state === 'replace' || plan.state === 'create-doc') && !!plan.doc && TARGETS.has(plan);
}

/** 같은 문서 계획들을 질문 id 순으로 하나씩 적용한 결과(제목을 보고 넣으므로 같은 복선 제목은 한 번만 생긴다). */
function composeDoc(base: string[], members: ReflectPlan[]): { lines: string[]; added: string[] } | { needs: string } {
  const exists = members.every((m) => m.state !== 'create-doc');
  let lines = exists ? [...base] : [];
  let created = exists;
  const removed = new Set<number>();
  for (const m of members) {
    const target = TARGETS.get(m)!;
    const full = m.fullLine!;
    if (!created) {
      lines = newDocLines(target, full);
      created = true;
      continue;
    }
    if (m.state === 'replace') {
      const old = base[m.edit!.at]!;
      const i = lines.indexOf(old);
      if (i === -1) return { needs: '바꿀 이전 답 문장을 찾지 못했어요. 미리보기를 다시 보여 드릴게요.' };
      lines.splice(i, 1, full);
      removed.add(m.edit!.at);
      continue;
    }
    const e = computeEdit(lines, target, full);
    if ('needs' in e) return e;
    lines.splice(e.at, e.deleteCount, ...e.insert);
  }
  // 원래 문서에 없던 줄(문서 순서). 바꾼 줄의 옛 문장은 건너뛴다.
  const added: string[] = [];
  const kept = exists ? base.filter((_, i) => !removed.has(i)) : [];
  let j = 0;
  for (const l of lines) {
    if (j < kept.length && l === kept[j]) j++;
    else added.push(l);
  }
  return { lines, added };
}

function batchHash(doc: string, members: ReflectPlan[], lines: string[]): string {
  return stableHash({ doc, members: members.map((m) => m.previewHash), lines });
}

async function readBaseLines(abs: string, exists: boolean): Promise<string[]> {
  if (!exists) return [];
  const f = await readAuthorFile(abs);
  return normalizeText(f.decoded).split('\n');
}

function byQuestionId<T extends { questionId: string }>(a: T, b: T): number {
  return a.questionId < b.questionId ? -1 : a.questionId > b.questionId ? 1 : 0;
}

/** 반영 미리보기(읽기 전용). 반영 대상이 없으면 빈 목록. 같은 문서에 둘 이상 적으면 한 번에 적을 결과를 batch로 보여 준다. */
export async function previewReflections(ws: Workspace, input: PreviewInput = {}): Promise<ReflectPlan[]> {
  const [ctx, file] = await Promise.all([makeCtx(ws), loadQuestions(ws)]);
  const edits = new Map((input.edits ?? []).map((e) => [e.questionId, e.line]));
  const out: ReflectPlan[] = [];
  for (const q of pickQuestions(file, input.questionIds)) {
    out.push(await planFor(ctx, q, edits.get(q.id) ?? (q.displayNo !== undefined ? edits.get(String(q.displayNo)) : undefined)));
  }
  const groups = new Map<string, ReflectPlan[]>();
  for (const p of out.filter(isLocalWrite)) {
    if (!groups.has(p.doc!)) groups.set(p.doc!, []);
    groups.get(p.doc!)!.push(p);
  }
  for (const [doc, members] of groups) {
    if (members.length < 2) continue;
    members.sort(byQuestionId);
    const base = await readBaseLines(fromPosixRel(ws.root, doc), members.every((m) => m.state !== 'create-doc'));
    const res = composeDoc(base, members);
    const hash = 'needs' in res ? undefined : batchHash(doc, members, res.lines);
    for (const m of members) {
      if ('needs' in res) {
        Object.assign(m, { state: 'needs-target', message: res.needs });
        delete m.previewHash;
        continue;
      }
      m.previewHash = hash!;
      m.batch = { questionIds: members.map((x) => x.questionId), added: res.added };
      m.message = `${baseName(doc)} 문서에 답 ${members.length}건을 한 번에 적을게요.`;
    }
  }
  return out;
}

// ───────────────────────── 반영 ─────────────────────────

export interface ReflectItem {
  questionId: string;
  previewHash?: string;
  line?: string;
  recordOnly?: boolean;
}

export interface ReflectOutcome {
  questionId: string;
  status: 'reflected' | 'record-only' | 'already' | 'pending' | 'recheck' | 'stale' | 'error';
  message: string;
  doc?: string;
  line?: string;
  gdocs?: GdocsEditPlan;
}

export interface ReflectResult {
  outcomes: ReflectOutcome[];
  written: string[];
  history?: { preserved: boolean; error?: string };
}

/**
 * 승인된 미리보기를 반영한다. 작품 락 안에서 미리보기를 다시 계산해 previewHash가 다르면 그 항목은 쓰지 않는다.
 * 같은 문서에 여러 답을 적으면 미리보기와 같은 방식으로 한 번에 계산하고, 그 묶음 해시가 맞을 때만 그 결과를 그대로 쓴다.
 * 로컬: 대상 문서 + 질문함을 한 기록으로 남긴다. gdocs: 편집 계획을 돌려주고 'Docs에 반영 대기'로 둔다.
 */
export async function applyReflections(ws: Workspace, items: ReflectItem[], opts: { userQuote?: string } = {}): Promise<ReflectResult> {
  if (items.length === 0) throw new NhError('no-targets', '반영할 답이 없어요.');
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const ctx = await makeCtx(ws);
    const file = await loadQuestions(ws);
    const outcomes: ReflectOutcome[] = [];
    const candidates = new Map<string, { plan: ReflectPlan; q: Question; hash: string | undefined }[]>();
    let dirty = false;

    for (const item of items) {
      const q = pickQuestions(file, [item.questionId])[0]!;
      if (item.recordOnly) {
        if (q.status !== 'answered') {
          outcomes.push({ questionId: q.id, status: 'error', message: '아직 답하지 않은 질문이에요.' });
          continue;
        }
        q.reflection = '기록만';
        delete q.reflectionPending;
        dirty = true;
        outcomes.push({ questionId: q.id, status: 'record-only', message: '기록만 남겼어요(문서 미반영).' });
        continue;
      }
      const plan = await planFor(ctx, q, item.line);
      switch (plan.state) {
        case 'already':
          if (q.reflection !== '반영됨' || (plan.doc && q.reflectedTo[0] && q.reflectedTo[0].doc !== plan.doc)) {
            q.reflection = '반영됨';
            if (q.reflectedTo[0] && plan.doc) q.reflectedTo[0] = { ...q.reflectedTo[0], doc: plan.doc };
            dirty = true;
          }
          outcomes.push({ questionId: q.id, status: 'already', message: plan.message, ...(plan.doc ? { doc: plan.doc } : {}) });
          continue;
        case 'lost':
          q.reflection = '재확인 필요';
          dirty = true;
          outcomes.push({ questionId: q.id, status: 'recheck', message: plan.message });
          continue;
        case 'pending':
          outcomes.push({
            questionId: q.id,
            status: 'pending',
            message: plan.message,
            ...(plan.doc ? { doc: plan.doc } : {}),
            ...(plan.line ? { line: plan.line } : {}),
            ...(plan.gdocs ? { gdocs: plan.gdocs } : {}),
          });
          continue;
        case 'stale':
          outcomes.push({ questionId: q.id, status: 'stale', message: plan.message });
          continue;
        case 'needs-target':
        case 'not-answered':
          outcomes.push({ questionId: q.id, status: 'error', message: plan.message });
          continue;
        default:
          break;
      }
      if (plan.state === 'gdocs-plan') {
        if (!item.previewHash || item.previewHash !== plan.previewHash) {
          outcomes.push({ questionId: q.id, status: 'error', message: '미리보기 뒤에 문서나 답이 바뀌었어요. 미리보기를 다시 보여 드릴게요.' });
          continue;
        }
        const baseMeta = ctx.catalog.find((d) => d.id === plan.doc)?.meta;
        q.reflection = 'Docs에 반영 대기';
        q.reflectionPending = {
          doc: plan.doc!,
          insertText: plan.gdocs!.insertText,
          requiredRevisionId: plan.gdocs!.requiredRevisionId,
          namedRange: plan.gdocs!.namedRange,
          ...(plan.gdocs!.anchorText !== undefined ? { anchorText: plan.gdocs!.anchorText } : {}),
          ...(baseMeta?.gdocs?.revisionId === plan.gdocs!.requiredRevisionId ? { baseNormSha: baseMeta.normSha } : {}),
        };
        q.reflectedTo = [{ doc: plan.doc!, quote: plan.line!, anchor: plan.gdocs!.namedRange }];
        dirty = true;
        outcomes.push({ questionId: q.id, status: 'pending', message: 'Google 문서에 아래 계획대로 넣은 뒤 알려 주세요.', doc: plan.doc!, line: plan.line!, gdocs: plan.gdocs! });
        continue;
      }
      if (!isLocalWrite(plan) || !isReflectableDoc(plan.doc!)) {
        outcomes.push({ questionId: q.id, status: 'error', message: '원고에는 적지 않아요.' });
        continue;
      }
      if (!candidates.has(plan.doc!)) candidates.set(plan.doc!, []);
      candidates.get(plan.doc!)!.push({ plan, q, hash: item.previewHash });
    }

    // 문서별로 한 번에 계산한다: 미리보기와 같은 순서(질문 id)·같은 해시여야 그 결과를 쓴다.
    const byDoc = new Map<string, { list: { plan: ReflectPlan; q: Question }[]; lines: string[]; base: string | null; creating: boolean }>();
    for (const [doc, list] of candidates) {
      list.sort((a, b) => byQuestionId(a.plan, b.plan));
      const members = list.map((x) => x.plan);
      const reject = (message: string) => {
        for (const { q } of list) outcomes.push({ questionId: q.id, status: 'error', message });
      };
      let abs: string;
      try {
        abs = await assertReflectablePath(ws.root, doc);
      } catch (err) {
        if (err instanceof NhError) {
          reject(err.message);
          continue;
        }
        throw err;
      }
      const creating = members.some((m) => m.state === 'create-doc');
      const res = composeDoc(await readBaseLines(abs, !creating), members);
      if ('needs' in res) {
        reject(res.needs);
        continue;
      }
      const expected = members.length > 1 ? batchHash(doc, members, res.lines) : members[0]!.previewHash;
      if (list.some((x) => !x.hash || x.hash !== expected)) {
        reject('미리보기 뒤에 문서나 답이 바뀌었어요. 미리보기를 다시 보여 드릴게요.');
        continue;
      }
      byDoc.set(doc, { list: list.map(({ plan, q }) => ({ plan, q })), lines: res.lines, base: members[0]!.base ?? null, creating });
    }

    const written = [...byDoc.keys()];
    if (written.length === 0) {
      if (dirty) await saveQuestions(ws, file);
      return { outcomes, written };
    }
    const all = [...byDoc.values()].flatMap((g) => g.list);
    const labels = all.map(({ q }) => shortText(q.answer?.text ?? q.question, 20));
    const title = `작가 답변 반영: ${labels.slice(0, 2).join(', ')}${labels.length > 2 ? ` 외 ${labels.length - 2}건` : ''}`;
    const previousVersions: Record<string, string> = {};
    const history = await applyWithHistory(ws, { title, nhOp: 'reflect', paths: [...written, NH_PATHS.questions, NH_PATHS.decisions] }, async () => {
      const reg = await loadRegistry(ws);
      for (const doc of written) {
        const v = await currentVersion(ws, doc, reg);
        if (v !== null) previousVersions[doc] = v;
      }
      for (const [doc, group] of byDoc) {
        // 쓰기 직전에 경로를 다시 확인한다(미리보기 뒤에 링크로 바뀌었을 수 있다).
        const abs = await assertReflectablePath(ws.root, doc);
        let format: TextFormat = { bom: false, eol: '\n', unicode: 'NFC' };
        if (!group.creating) {
          const f = await readAuthorFile(abs);
          if (sha256(f.bytes) !== group.base) throw new NhError('basis-stale', `${baseName(doc)} 문서가 방금 바뀌었어요. 미리보기를 다시 보여 드릴게요.`);
          format = f.format;
        } else if (await exists(abs)) {
          throw new NhError('basis-stale', `${baseName(doc)} 문서가 방금 생겼어요. 미리보기를 다시 보여 드릴게요.`);
        } else {
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await assertReflectablePath(ws.root, doc);
        }
        await writeAuthorFile(abs, group.lines.join('\n'), format);
        for (const { plan, q } of group.list) {
          q.reflection = '반영됨';
          q.reflectedTo = [{ doc, quote: plan.line!, anchor: plan.anchor! }];
          delete q.reflectionPending;
          outcomes.push({ questionId: q.id, status: 'reflected', message: `${baseName(doc)} 문서에 적었어요.`, doc, line: plan.line! });
        }
      }
      await saveQuestions(ws, file);
      // nh가 적은 판본 이동을 원장에 남긴다(바깥 변경·재확인 대상으로 오인하지 않게).
      const docVersions: Record<string, string> = {};
      for (const doc of written) {
        const v = await currentVersion(ws, doc, reg);
        if (v !== null) docVersions[doc] = v;
      }
      const reflected = all.map(({ q }) => q.id);
      // 반영 승인 발화는 답을 기록한 뒤의 턴이어야 한다.
      const since = all.map(({ q }) => q.answeredAt).filter((x): x is string => !!x).sort().at(-1);
      const userEvidence = opts.userQuote ? await turnEvidence(ws, [opts.userQuote], since) : [];
      await appendReflectDecisionUnlocked(ws, {
        targets: reflected,
        previousVersions,
        docVersions,
        approval: toolApproval('nh_reflect', userEvidence, {
          previewHashes: all.map(({ plan }) => plan.previewHash ?? null),
          ...(opts.userQuote ? { userQuote: opts.userQuote } : {}),
        }),
      });
    });
    return { outcomes, written, history: { preserved: history.preserved, ...(history.error ? { error: history.error } : {}) } };
  });
}

export type AckResult =
  | 'verified'
  /** 알려 준 판본의 본문이 아직 등록되지 않아 확인할 수 없음(대기 유지). */
  | 'cache-unavailable'
  /** 등록된 본문에 반영 문장이 없음(대기 유지). */
  | 'not-found'
  | 'failed';

export interface AckOutcome {
  question: Question;
  verified: boolean;
  result: AckResult;
  message: string;
}

/**
 * gdocs 편집이 끝났다는 알림(새 승인 증거가 아니라 nh_reflect 때 받은 승인의 마무리 확인).
 * 알려 준 revisionId의 본문이 등록돼 있고 반영 문장이 그 안에 있을 때만 '반영됨'으로 바꾼다. 아니면 대기로 두고 이유를 알린다.
 */
export async function ackReflection(
  ws: Workspace,
  input: { questionId: string; revisionId: string; failed?: boolean },
): Promise<AckOutcome> {
  const reg = await loadRegistry(ws);
  return mutateQuestions<AckOutcome>(ws, async (file) => {
    const q = pickQuestions(file, [input.questionId])[0]!;
    if (q.reflection !== 'Docs에 반영 대기' || !q.reflectionPending) throw new NhError('not-pending', 'Docs에 반영 대기 중인 답이 아니에요.');
    if (input.failed) {
      return { save: false, result: { question: q, verified: false, result: 'failed', message: 'Docs에 반영 대기로 둘게요. 다음에 다시 반영할지 여쭤볼게요.' } };
    }
    const pending = q.reflectionPending;
    const meta = reg.docs.find((d) => d.id === pending.doc);
    let text: string | null = null;
    if (meta?.gdocs?.revisionId === input.revisionId) {
      try {
        text = (await readSource(ws, pending.doc, reg)).text;
      } catch {
        text = null;
      }
    }
    if (text === null) {
      return {
        save: false,
        result: {
          question: q,
          verified: false,
          result: 'cache-unavailable',
          message: '고친 판본의 본문을 아직 받지 못해 확인할 수 없어요. 문서를 다시 읽어 넘겨 주시면 문장이 들어갔는지 확인할게요. 그때까지 Docs에 반영 대기로 둘게요.',
        },
      };
    }
    const line = q.reflectedTo[0]?.quote ?? stripAnchor(pending.insertText.trim().split('\n').at(-1) ?? '');
    if (!line || !text.split('\n').some((l) => stripAnchor(l).includes(line))) {
      return {
        save: false,
        result: {
          question: q,
          verified: false,
          result: 'not-found',
          message: `고친 판본에서 반영 문장(“${shortText(line, 40)}”)을 찾지 못했어요. Docs에 반영 대기로 둘게요. 편집 계획을 다시 확인해 주세요.`,
        },
      };
    }
    // 새 판본이 nh가 넣은 줄만 늘어난 것이면 판본 이동을 원장에 남긴다(같은 문서를 근거로 한 다른 답이 '근거가 바뀜'이 되지 않게).
    const base = pending.requiredRevisionId;
    if (base && base !== input.revisionId && pending.baseNormSha) {
      const old = await readGdocsCache(ws, pending.baseNormSha);
      const ours = new Set(
        file.questions
          .filter((x) => x.reflectionPending?.doc === pending.doc && x.reflectionPending.requiredRevisionId === base)
          .map((x) => x.reflectedTo[0]?.quote ?? '')
          .filter((x) => x !== ''),
      );
      if (old !== null && onlyLinesAdded(old, text, ours)) {
        await appendReflectDecisionUnlocked(ws, {
          targets: [q.id],
          previousVersions: { [pending.doc]: base },
          docVersions: { [pending.doc]: input.revisionId },
          approval: toolApproval('nh_reflect_ack', [], { revisionId: input.revisionId }),
        });
      }
    }
    q.reflection = '반영됨';
    q.reflectedTo = [{ doc: pending.doc, quote: line, ...(pending.namedRange ? { anchor: pending.namedRange } : {}) }];
    delete q.reflectionPending;
    return { save: true, result: { question: q, verified: true, result: 'verified', message: 'Google 문서에 반영된 것을 확인했어요.' } };
  });
}

/** after가 before에 added 줄(과 빈 줄)만 더한 것인가. */
function onlyLinesAdded(before: string, after: string, added: Set<string>): boolean {
  const norm = (t: string, drop: boolean) =>
    t.split('\n').map((l) => stripAnchor(l).trimEnd()).filter((l) => l.trim() !== '' && !(drop && added.has(l.trim())));
  const a = norm(before, false);
  const b = norm(after, true);
  return a.length === b.length && a.every((l, i) => l === b[i]);
}

async function unreflectIn(ws: Workspace, file: { questions: Question[] }, docs: string[]): Promise<string[]> {
  const restored = new Set(docs);
  const ctx = await makeCtx(ws);
  const reset: string[] = [];
  for (const q of file.questions) {
    const ref = q.reflectedTo[0];
    if (q.status !== 'answered' || q.reflection !== '반영됨' || !ref || !restored.has(ref.doc)) continue;
    if ((await locateReflection(ctx, ref)).found) continue;
    q.reflection = '미반영';
    q.reflectedTo = [];
    reset.push(q.id);
  }
  return reset;
}

/**
 * 되돌리기로 문서가 반영 전으로 돌아간 뒤 질문함을 맞춘다. 되돌린 문서에서 반영 문장이 사라진 답은 '미반영'으로 돌린다
 * (답 기록은 그대로라 다시 반영할 수 있다). 호출자가 작품 락을 잡고 있을 때 쓴다(되돌리기와 한 락 안에서).
 */
export async function unreflectRestoredUnlocked(ws: Workspace, docs: string[]): Promise<string[]> {
  const file = await loadQuestions(ws);
  const reset = await unreflectIn(ws, file, docs);
  if (reset.length > 0) await saveQuestions(ws, file);
  return reset;
}

/** unreflectRestoredUnlocked를 작품 락 안에서 부른다. */
export async function unreflectRestored(ws: Workspace, docs: string[]): Promise<string[]> {
  return withLock(ws.abs(NH_PATHS.lock), () => unreflectRestoredUnlocked(ws, docs));
}

/**
 * 반영한 문장들의 위치를 다시 확인한다(검수 시작 때 등). 옮겨졌으면 reflectedTo 문서를 고치고,
 * 못 찾으면 '재확인 필요'로 표시해 작가에게 묻게 한다.
 */
export async function checkReflections(ws: Workspace): Promise<{ moved: string[]; lost: { questionId: string; message: string }[] }> {
  const ctx = await makeCtx(ws);
  return mutateQuestions(ws, async (file) => {
    const moved: string[] = [];
    const lost: { questionId: string; message: string }[] = [];
    for (const q of file.questions) {
      if (q.status !== 'answered' || q.reflection !== '반영됨' || !q.reflectedTo[0]) continue;
      const ref = q.reflectedTo[0];
      const loc = await locateReflection(ctx, ref);
      if (loc.found) {
        if (loc.doc && loc.doc !== ref.doc) {
          q.reflectedTo[0] = { ...ref, doc: loc.doc };
          moved.push(q.id);
        }
      } else {
        q.reflection = '재확인 필요';
        lost.push({ questionId: q.id, message: `반영했던 문장(“${shortText(ref.quote, 40)}”)이 ${ref.doc}에서 안 보여요. 지우셨나요?` });
      }
    }
    return { save: moved.length > 0 || lost.length > 0, result: { moved, lost } };
  });
}
