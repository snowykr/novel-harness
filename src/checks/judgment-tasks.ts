/**
 * 판단 과제: 판(모델 판단) 검사 칸 중 지금 입력에 맞는 영수증이 없는 칸을, 모델이 바로 판단할 수 있는 모양으로 내준다.
 * 칸마다 검사 기준(JUDGMENT_RUBRICS), 읽을 원문 범위(nh_source_get 인자), 관련 기록, 제출 대상(checkId·unit)을 싣는다.
 * 파일을 쓰지 않는다. 판단 결과는 nh_judgment_submit(submitJudgment)으로만 들어온다.
 */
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
}

export interface JudgmentTaskList {
  tasks: JudgmentTask[];
  total: number;
  /** 화별 과제 수(화 단위로 나눠 병렬 판단할 때). 화가 없는 칸(인물·쌍)은 chapter 없음. */
  groups: { chapter?: number; count: number }[];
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
  };
}

export interface JudgmentTaskFilter {
  checkId?: string;
  /** [from, to] 화 범위. 화가 없는 칸(인물·쌍)은 범위를 주면 빠진다. */
  chapters?: [number, number];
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
  const groups = new Map<number | undefined, number>();
  for (const t of tasks) groups.set(t.chapter, (groups.get(t.chapter) ?? 0) + 1);
  return {
    tasks,
    total: tasks.length,
    groups: [...groups.entries()].map(([chapter, count]) => ({ ...(chapter !== undefined ? { chapter } : {}), count })),
  };
}
