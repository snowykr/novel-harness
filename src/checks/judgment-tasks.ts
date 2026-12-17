/**
 * 판단 과제: 판(모델 판단) 검사 칸 중 지금 입력에 맞는 영수증이 없는 칸을, 모델이 바로 판단할 수 있는 모양으로 내준다.
 * 칸마다 검사 기준(JUDGMENT_RUBRICS), 읽을 원문 범위(nh_source_get 인자), 관련 기록, 제출 대상(checkId·unit)을 싣는다.
 * 파일을 쓰지 않는다. 판단 결과는 nh_judgment_submit(submitJudgment)으로만 들어온다.
 */
import { DEFAULT_MAX_PARALLEL, MAX_PARALLEL_LIMIT } from '../core/extract-plan.js';
import { withJosa } from '../core/josa.js';
import { labelOf } from '../core/ledger.js';
import type { CoverageUnit, Observation } from '../core/types.js';
import { CHECK_BY_ID, JUDGMENT_RUBRICS, type JudgmentRubric } from './catalog.js';
import type { CheckContext } from './context.js';
import { CHECK_SPECS, unitLabel } from './engine.js';
import { currentReceipt, JUDGMENT_SEVERITY_CAP, JUDGMENT_UNITS, type JudgmentUnit } from './judgments.js';
import { chapterOfUnit } from './util.js';

/** nh_source_get으로 읽을 원문 범위. toParagraph까지 읽으면 된다(없으면 문서 끝까지). */
export interface ReadRef {
  doc: string;
  fromParagraph?: number;
  toParagraph?: number;
  why: string;
}

export interface JudgmentTask {
  checkId: string;
  title: string;
  unit: CoverageUnit;
  unitLabel: string;
  chapter?: number;
  rubric: JudgmentRubric;
  read: ReadRef[];
  /** 판단에 쓸 기록(관찰). 미확정이면 그렇다고 적는다. */
  context: string[];
  /** 지적이면 이 등급을 넘지 않는다. */
  severityCap: '주의';
  /** 이 과제를 맡을 판단 묶음(groups[].group). */
  group: string;
}

/** 판단 묶음 하나가 읽을 원문 글자 수(겹치는 문단은 한 번만 셈), 맡는 화 수, 과제 수 상한. */
export const JUDGMENT_GROUP_CHARS = 6000;
export const JUDGMENT_GROUP_CHAPTERS = 3;
export const JUDGMENT_GROUP_MAX_TASKS = 24;

/**
 * 판단 묶음 = 서브에이전트 하나. 화 범위(최대 3화, 읽을 글 약 6000자)마다 한 묶음, 맞춤법은 같은 기준의 따로 묶음,
 * 화가 없는 칸(인물·쌍)은 읽을 글이 겹치는 것끼리 묶는다. wave는 한 차례에 최대 maxParallel개(기본 DEFAULT_MAX_PARALLEL,
 * 호스트의 동시 실행 한도가 더 작으면 그 값을 받는다).
 */
export interface JudgmentGroup {
  group: string;
  kind: 'chapters' | 'spelling' | 'other';
  /** 작가용이 아닌 에이전트용 짧은 이름(예 '1~3화', '1~3화 맞춤법', '인물·관계'). */
  label: string;
  chapters?: { from: number; to: number };
  count: number;
  /** 읽을 원문 글자 수(겹치는 문단은 한 번). */
  chars: number;
  /** 몇 번째 차례에 띄울지(1부터). */
  wave: number;
}

export interface JudgmentTaskList {
  tasks: JudgmentTask[];
  total: number;
  groups: JudgmentGroup[];
  /** 띄울 서브에이전트 수(= groups 수)와 차례 수. */
  agents: number;
  waves: number;
  maxParallel: number;
}

/** 모델이 지켜야 할 제출 형식(도구 응답에 한 번 싣는다). */
export const JUDGMENT_OUTPUT_SCHEMA = {
  tool: 'nh_judgment_submit',
  fields: {
    checkId: '과제의 checkId 그대로',
    unit: '과제의 unit 그대로 {type, id}',
    verdict: "'pass'(통과) | 'finding'(지적) | 'question'(작가에게 물을 것)",
    evidence: '[{doc, quote, paragraph?}] 1개 이상. quote는 원문 글자 그대로(nh_source_get 본문에서 복사). 통과여도 판단 근거 문장을 낸다',
    why: '지적이면 필수: 왜 문제인지 한국어 한두 문장',
    findings: '지적이 여럿이면 항목마다 {evidence:[{doc, quote}], why, suggestion?, title?} (맞춤법은 오류마다 하나, suggestion=고친 표기)',
    severity: `'주의' | '참고' (판단 지적은 ${JUDGMENT_SEVERITY_CAP}를 넘지 않음)`,
    question: "verdict='question'이면 {text, options[]}",
    submittedBy: '판단한 모델·에이전트 이름',
  },
  rules: [
    '인용이 원문과 글자 그대로 맞지 않으면 그 판단 전체가 거절된다(근거 없으면 지적 없음). 거절되면 원문을 다시 읽고 정확히 인용해 다시 낸다.',
    '확신이 없으면 지적 대신 question 또는 pass. 추측으로 지적하지 않는다.',
    '원고·설정집을 고치지 않는다. 판단만 낸다.',
  ],
} as const;

function chapterDoc(ctx: CheckContext, no: number) {
  return ctx.chapters.find((c) => c.no === no);
}

/** deps 안의 관찰 id(obsDeps가 넣는 [id, status, …])를 모은다. */
function obsInDeps(ctx: CheckContext, deps: unknown, byId: Map<string, Observation>, out: Set<string>): void {
  if (Array.isArray(deps)) {
    if (typeof deps[0] === 'string' && byId.has(deps[0])) out.add(deps[0]);
    for (const x of deps) obsInDeps(ctx, x, byId, out);
  } else if (deps && typeof deps === 'object') {
    for (const v of Object.values(deps)) obsInDeps(ctx, v, byId, out);
  }
}

const MAX_CONTEXT_OBS = 12;

function taskFor(ctx: CheckContext, checkId: string, u: JudgmentUnit, byId: Map<string, Observation>): JudgmentTask {
  const def = CHECK_BY_ID.get(checkId)!;
  const read: ReadRef[] = [];
  const context: string[] = [];
  const chapter = chapterOfUnit(u.unit.id);

  if (u.unit.type === 'chapter' && chapter !== undefined) {
    const ch = chapterDoc(ctx, chapter);
    if (ch) {
      if (checkId === 'structure.hook') {
        const tail = ch.doc.paragraphs.slice(-3);
        read.push({ doc: ch.docId, ...(tail[0] ? { fromParagraph: tail[0].no } : {}), why: `${chapter}화 끝 문단` });
      } else {
        read.push({ doc: ch.docId, why: `${chapter}화 원고 전체` });
      }
    }
    if (checkId === 'style.guide') {
      for (const g of ctx.registry.docs.filter((d) => d.kind === '설정집' && /문체/.test(d.path ?? d.title ?? d.id))) {
        read.push({ doc: g.id, why: '문체 가이드' });
      }
    }
  } else if (u.unit.type === 'scene' && chapter !== undefined) {
    const s = ctx.scenes().find((x) => x.key === u.unit.id);
    const ch = chapterDoc(ctx, chapter);
    if (s && ch) {
      const first = s.paragraphs[0]?.no;
      const last = s.paragraphs.at(-1)?.no;
      read.push({ doc: ch.docId, ...(first ? { fromParagraph: first } : {}), ...(last ? { toParagraph: last } : {}), why: `${unitLabel(ctx, u.unit)} 본문` });
    }
  }

  // 관련 기록(관찰): 칸 입력에 들어간 것. 근거 문단도 읽을 거리로 준다.
  const ids = new Set<string>();
  if (u.unit.type === 'entity' && byId.has(u.unit.id)) ids.add(u.unit.id);
  obsInDeps(ctx, u.deps, byId, ids);
  const related = [...ids].map((id) => byId.get(id)!).filter((o) => !(checkId === 'knowledge.pov-leak' && o.axis === 'knowledge')).slice(0, MAX_CONTEXT_OBS);
  for (const o of related) {
    context.push(`${labelOf(o)}${o.status === 'confirmed' ? '' : ' (미확정 기록)'}`);
    for (const l of o.evidence.slice(0, 2)) {
      if (read.some((r) => r.doc === l.doc && r.fromParagraph === undefined)) continue;
      read.push({ doc: l.doc, ...(l.paragraph ? { fromParagraph: l.paragraph, toParagraph: l.paragraph } : {}), why: `기록 근거: ${labelOf(o)}` });
    }
  }
  if (u.unit.type === 'entity') {
    const chs = [...ctx.entityChapters(u.unit.id)].sort((a, b) => a - b);
    for (const no of chs.slice(0, 10)) {
      const ch = chapterDoc(ctx, no);
      if (ch) read.push({ doc: ch.docId, why: `${withJosa(ctx.label(u.unit.id), '이/가')} 나오는 ${no}화` });
    }
  }
  if (checkId === 'knowledge.pov-leak') {
    const pov = (u.deps as { pov?: unknown }).pov;
    if (typeof pov === 'string') context.unshift(`시점 인물: ${ctx.label(pov)}`);
    const knows = ctx.knowledge.filter((k) => typeof pov === 'string' && ctx.key(k.who) === ctx.key(pov)).slice(0, MAX_CONTEXT_OBS);
    for (const k of knows) context.push(`시점 인물이 아는 것: ${k.fact}${k.status === 'confirmed' ? '' : ' (미확정 기록)'}`);
  }

  // 같은 범위 중복 제거
  const seen = new Set<string>();
  const dedup = read.filter((r) => {
    const k = `${r.doc}|${r.fromParagraph ?? ''}|${r.toParagraph ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    checkId,
    title: def.title,
    unit: u.unit,
    unitLabel: unitLabel(ctx, u.unit),
    ...(chapter !== undefined ? { chapter } : {}),
    rubric: JUDGMENT_RUBRICS[checkId]!,
    read: dedup,
    context,
    severityCap: JUDGMENT_SEVERITY_CAP,
    group: '',
  };
}

/** 과제가 읽을 문단(doc#no → 글자 수). */
function readParas(ctx: CheckContext, t: JudgmentTask): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of t.read) {
    for (const p of ctx.doc(r.doc)?.paragraphs ?? []) {
      if (r.fromParagraph !== undefined && p.no < r.fromParagraph) continue;
      if (r.toParagraph !== undefined && p.no > r.toParagraph) continue;
      out.set(`${r.doc}#${p.no}`, p.text.length + 1);
    }
  }
  return out;
}

interface GroupItem {
  tasks: JudgmentTask[];
  chapter?: number;
}

/** 순서대로 채운다: 화 수·과제 수 상한, 읽을 글이 예산을 넘으면 새 묶음(새로 읽을 글이 없으면 같은 묶음에 넣는다). */
function packItems(ctx: CheckContext, items: GroupItem[], chapterCap: number): { tasks: JudgmentTask[]; chapters: number[]; chars: number }[] {
  const out: { tasks: JudgmentTask[]; chapters: number[]; chars: number }[] = [];
  let cur: { tasks: JudgmentTask[]; chapters: number[]; paras: Map<string, number> } | undefined;
  const charsOf = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const flush = () => {
    if (cur) out.push({ tasks: cur.tasks, chapters: cur.chapters, chars: charsOf(cur.paras) });
    cur = undefined;
  };
  for (const item of items) {
    const paras = new Map<string, number>();
    for (const t of item.tasks) for (const [k, v] of readParas(ctx, t)) paras.set(k, v);
    if (cur) {
      const merged = new Map([...cur.paras, ...paras]);
      const chapters = item.chapter !== undefined && !cur.chapters.includes(item.chapter) ? [...cur.chapters, item.chapter] : cur.chapters;
      const before = charsOf(cur.paras);
      const after = charsOf(merged);
      const over = after > JUDGMENT_GROUP_CHARS && after > before;
      if (over || chapters.length > chapterCap || cur.tasks.length + item.tasks.length > JUDGMENT_GROUP_MAX_TASKS) {
        flush();
      } else {
        cur.tasks.push(...item.tasks);
        cur.chapters = chapters;
        cur.paras = merged;
        continue;
      }
    }
    cur = { tasks: [...item.tasks], chapters: item.chapter !== undefined ? [item.chapter] : [], paras };
  }
  flush();
  return out;
}

function groupTasks(ctx: CheckContext, tasks: JudgmentTask[], maxParallel: number): JudgmentGroup[] {
  const byChapter = (ts: JudgmentTask[]): GroupItem[] => {
    const m = new Map<number, JudgmentTask[]>();
    for (const t of ts) m.set(t.chapter!, [...(m.get(t.chapter!) ?? []), t]);
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([chapter, ts2]) => ({ chapter, tasks: ts2 }));
  };
  const withCh = tasks.filter((t) => t.chapter !== undefined);
  const streams: { kind: JudgmentGroup['kind']; items: GroupItem[]; cap: number }[] = [
    { kind: 'chapters', items: byChapter(withCh.filter((t) => t.checkId !== 'style.spelling')), cap: JUDGMENT_GROUP_CHAPTERS },
    { kind: 'spelling', items: byChapter(withCh.filter((t) => t.checkId === 'style.spelling')), cap: JUDGMENT_GROUP_CHAPTERS },
    { kind: 'other', items: tasks.filter((t) => t.chapter === undefined).map((t) => ({ tasks: [t] })), cap: Number.POSITIVE_INFINITY },
  ];
  const groups: JudgmentGroup[] = [];
  for (const s of streams) {
    for (const p of packItems(ctx, s.items, s.cap)) {
      const group = `g${groups.length + 1}`;
      for (const t of p.tasks) t.group = group;
      const chapters = p.chapters.length ? { from: Math.min(...p.chapters), to: Math.max(...p.chapters) } : undefined;
      const range = chapters ? (chapters.from === chapters.to ? `${chapters.from}화` : `${chapters.from}~${chapters.to}화`) : '';
      const label = s.kind === 'other' ? '인물·관계' : s.kind === 'spelling' ? `${range} 맞춤법` : range;
      groups.push({ group, kind: s.kind, label, ...(chapters ? { chapters } : {}), count: p.tasks.length, chars: p.chars, wave: Math.floor(groups.length / maxParallel) + 1 });
    }
  }
  return groups;
}

export interface JudgmentTaskFilter {
  checkId?: string;
  /** [from, to] 화 범위. 화가 없는 칸(인물·쌍)은 범위를 주면 빠진다. */
  chapters?: [number, number];
  /** 한 차례에 띄울 묶음 수(호스트 동시 실행 한도에서 메인을 뺀 수). 1~MAX_PARALLEL_LIMIT로 자른다. */
  maxParallel?: number;
}

/** 판단이 필요한(영수증 없는) 칸의 과제 목록. 화 순서, 같은 화 안에서는 검사 카탈로그 순서. */
export function listJudgmentTasks(ctx: CheckContext, filter: JudgmentTaskFilter = {}): JudgmentTaskList {
  const byId = new Map(ctx.obs.map((o) => [o.id, o]));
  const tasks: JudgmentTask[] = [];
  for (const spec of CHECK_SPECS) {
    const unitsFn = JUDGMENT_UNITS.get(spec.id);
    if (!unitsFn) continue;
    if (filter.checkId && spec.id !== filter.checkId && !spec.id.startsWith(filter.checkId)) continue;
    for (const u of unitsFn(ctx)) {
      if (u.notApplicable || u.skip) continue;
      if (currentReceipt(ctx, spec.id, u)) continue;
      const ch = chapterOfUnit(u.unit.id);
      if (filter.chapters && (ch === undefined || ch < filter.chapters[0] || ch > filter.chapters[1])) continue;
      tasks.push(taskFor(ctx, spec.id, u, byId));
    }
  }
  const order = (t: JudgmentTask) => t.chapter ?? Number.MAX_SAFE_INTEGER;
  tasks.sort((a, b) => order(a) - order(b));
  const maxParallel = Math.min(MAX_PARALLEL_LIMIT, Math.max(1, Math.floor(filter.maxParallel ?? DEFAULT_MAX_PARALLEL)));
  const groups = groupTasks(ctx, tasks, maxParallel);
  // 같은 묶음의 과제가 이어지게(묶음 순서, 그 안에서는 화 순서).
  const rank = new Map(groups.map((g, i) => [g.group, i]));
  tasks.sort((a, b) => rank.get(a.group)! - rank.get(b.group)!);
  return {
    tasks,
    total: tasks.length,
    groups,
    agents: groups.length,
    waves: groups.length ? groups[groups.length - 1]!.wave : 0,
    maxParallel,
  };
}
