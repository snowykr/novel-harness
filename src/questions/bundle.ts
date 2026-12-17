/**
 * 질문 묶음(question-loop.md §2.1). 응답 시점에 AI가 묶음 기준을 고르고, core가 가드레일 G1–G7을 결정론적으로 강제한다.
 * 어긴 묶음만 버리고 그 질문은 의존 간선 → 같은 엔티티 → 단독 순으로 다시 묶는다(fallback-*).
 */
import { computeIndex } from '../core/index-build.js';
import type { Bundle, BundleCriterion, Question, QuestionsFile } from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import {
  answerFormOf,
  chapterOfQuestion,
  comparePriority,
  findQuestion,
  mutateQuestions,
  placeLabel,
  primaryLocator,
  shortText,
  targetType,
} from './common.js';
import { expireQuestions } from './raise.js';
import { formatSettingValue } from './settings.js';
import { timingTableLines } from './timing.js';

/** UX 상수: 한 턴 최대 묶음 수, 묶음당 최대 질문 수(G1). */
export const MAX_BUNDLES_PER_TURN = 3;
export const MAX_QUESTIONS_PER_BUNDLE = 4;
/** 내부 상수: 질문함에 남겨 둘 묶음 기록 수. */
const BUNDLE_HISTORY_KEEP = 60;

export const MODEL_CRITERIA = [
  'same-evidence', 'same-entity', 'same-axis', 'same-scene', 'impact', 'dependency-chain', 'same-setting',
] as const;
export type ModelCriterion = (typeof MODEL_CRITERIA)[number];

export interface BundleProposal {
  id?: string;
  /** 질문 id 또는 작가에게 보인 번호. */
  questionIds: (string | number)[];
  criterion: string;
  reason: string;
}

export interface NextInput {
  /** 모델이 직접 짠 묶음들. */
  bundles?: BundleProposal[];
  /** 묶음 대신 기준 하나만 고르면 core가 그 기준으로 묶는다. */
  criterion?: string;
  reason?: string;
  turnRef?: string;
}

export interface PlannedBundle extends Bundle {
  questions: Question[];
}

export interface NextResult {
  bundles: PlannedBundle[];
  /** 번호 → 질문 id(예: '1' → Q-0003, '2-1' → Q-0005). */
  numbers: Record<string, string>;
  /** 버린 제안과 어긴 규칙. */
  rejected: { proposal: BundleProposal; violation: string }[];
  shown: number;
  /** 이번 턴에 못 들어가 질문함에 남은 열린 질문 수. */
  inbox: number;
  text: string;
}

// ───────────────────────── 가드레일 ─────────────────────────

const AXIS_KO: Record<string, string> = {
  timeline: '작중 순서', promise: '복선', entity: '인물·대상', relation: '관계', term: '호칭·표기', knowledge: '앎',
  rule: '규칙', structure: '구성', source: '문서', character: '인물', place: '장소', item: '물건', style: '문체', faction: '세력',
};

function axisOf(q: Question): string {
  return q.raisedBy.split('.')[0] ?? q.raisedBy;
}

function shas(q: Question): string[] {
  return (q.evidenceSet ?? []).filter((s) => !s.startsWith('basis:'));
}

function sameScene(qs: Question[]): boolean {
  const chs = qs.map((q) => chapterOfQuestion(q));
  if (chs.some((c) => c === undefined) || new Set(chs).size !== 1) return false;
  const scenes = qs.map((q) => primaryLocator(q)?.scene);
  if (scenes.every((s) => s !== undefined)) return new Set(scenes).size === 1;
  return true;
}

/** criterion의 "core가 확인하는 것"(G3). */
function criterionHolds(c: ModelCriterion, qs: Question[]): boolean {
  switch (c) {
    case 'same-evidence': {
      let common = new Set(shas(qs[0]!));
      for (const q of qs.slice(1)) common = new Set(shas(q).filter((s) => common.has(s)));
      return common.size > 0;
    }
    case 'same-entity': {
      const ids = qs.map((q) => ('entity' in q.target ? q.target.entity : null));
      return ids.every((i) => i !== null) && new Set(ids).size === 1;
    }
    case 'same-axis':
      return new Set(qs.map(axisOf)).size === 1;
    case 'same-scene':
      return sameScene(qs);
    case 'impact':
      return qs.every((q) => q.priority?.impact === true);
    case 'dependency-chain': {
      if (qs.length < 2) return false;
      for (let i = 1; i < qs.length; i++) if (!(qs[i]!.dependsOn ?? []).includes(qs[i - 1]!.id)) return false;
      return true;
    }
    case 'same-setting':
      return qs.every((q) => q.kind === 'timing');
  }
}

const CRITERION_KO: Record<ModelCriterion, string> = {
  'same-evidence': '같은 근거 인용',
  'same-entity': '같은 대상',
  'same-axis': '같은 축',
  'same-scene': '같은 화·장면',
  impact: '판정 영향도',
  'dependency-chain': '의존 관계',
  'same-setting': '작품 기준값',
};

interface CheckCtx {
  open: Map<string, Question>;
  used: Set<string>;
  /** 이후 제안 묶음에 들어 있는 질문(G6: 선행이 뒤 묶음에 있으면 위반). */
  later: Set<string>;
}

/** 묶음 하나를 G1–G6로 검사한다. 위반이면 '대체 묶음' 사유 문장, 통과하면 null. */
function checkProposal(p: BundleProposal, qs: (Question | undefined)[], ctx: CheckCtx): string | null {
  if (!p.reason || !/[가-힣]/.test(p.reason)) return 'G2 위반(한국어 이유 없음)';
  if (!(MODEL_CRITERIA as readonly string[]).includes(p.criterion)) return `G2 위반(알 수 없는 기준 '${p.criterion}')`;
  if (qs.length === 0) return 'G2 위반(질문 없음)';
  if (qs.some((q) => !q)) return 'G2 위반(없는 질문 번호)';
  const list = qs as Question[];
  if (list.some((q) => !ctx.open.has(q.id))) return 'G2 위반(열린 질문이 아님)';
  if (new Set(list.map((q) => q.id)).size !== list.length || list.some((q) => ctx.used.has(q.id))) return 'G2 위반(한 질문이 여러 묶음에 들어감)';
  if (list.length > MAX_QUESTIONS_PER_BUNDLE) return `G1 위반(묶음당 질문 ${MAX_QUESTIONS_PER_BUNDLE}개 초과)`;
  const c = p.criterion as ModelCriterion;
  if (!criterionHolds(c, list)) return `G3 위반('${CRITERION_KO[c]}' 기준에 맞지 않음)`;
  if (c !== 'same-evidence' && new Set(list.map(targetType)).size > 1) return 'G4 위반(대상 종류 혼합)';
  if (new Set(list.map(answerFormOf)).size > 1) return 'G5 위반(선택형과 자유 입력 혼합)';
  for (let i = 0; i < list.length; i++) {
    for (const dep of list[i]!.dependsOn ?? []) {
      if (!ctx.open.has(dep)) continue;
      const idx = list.findIndex((q) => q.id === dep);
      if (idx > i) return 'G6 위반(후행 질문이 선행보다 앞)';
      if (idx === -1 && ctx.later.has(dep)) return 'G6 위반(선행 질문이 뒤 묶음에 있음)';
    }
  }
  return null;
}

// ───────────────────────── 기준별 자동 묶기 ─────────────────────────

function partitionKey(q: Question, c: ModelCriterion): string {
  const form = answerFormOf(q);
  const tt = c === 'same-evidence' ? '*' : targetType(q);
  switch (c) {
    case 'same-entity': return 'entity' in q.target ? `${q.target.entity}|${form}` : '';
    case 'same-axis': return `${axisOf(q)}|${tt}|${form}`;
    case 'same-scene': {
      const ch = chapterOfQuestion(q);
      return ch === undefined ? '' : `${ch}|${primaryLocator(q)?.scene ?? ''}|${tt}|${form}`;
    }
    case 'impact': return q.priority?.impact ? `${tt}|${form}` : '';
    case 'same-setting': return q.kind === 'timing' ? `${form}` : '';
    default: return '';
  }
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** 의존 사슬: 선행(풀 안) → 후행 순으로 이어진 질문들. 답 형식·대상 종류가 같을 때만 잇는다. */
function chains(pool: Question[]): Question[][] {
  const inPool = new Map(pool.map((q) => [q.id, q]));
  const used = new Set<string>();
  const out: Question[][] = [];
  for (const q of pool) {
    if (used.has(q.id)) continue;
    let root = q;
    const seen = new Set<string>([q.id]);
    for (;;) {
      const pre = (root.dependsOn ?? []).map((d) => inPool.get(d)).find((x) => x && !used.has(x.id) && !seen.has(x.id));
      if (!pre) break;
      seen.add(pre.id);
      root = pre;
    }
    const chain = [root];
    used.add(root.id);
    let tail = root;
    while (chain.length < MAX_QUESTIONS_PER_BUNDLE) {
      const next = pool.find(
        (x) => !used.has(x.id) && (x.dependsOn ?? []).includes(tail.id) && answerFormOf(x) === answerFormOf(root) && targetType(x) === targetType(root),
      );
      if (!next) break;
      chain.push(next);
      used.add(next.id);
      tail = next;
    }
    if (chain.length >= 2) out.push(chain);
    else used.delete(root.id);
  }
  return out;
}

function entityName(index: Map<string, string>, q: Question): string | undefined {
  return 'entity' in q.target ? index.get(q.target.entity) ?? undefined : undefined;
}

function describeGroup(c: ModelCriterion, qs: Question[], names: Map<string, string>): string {
  const n = qs.length;
  const first = qs[0]!;
  switch (c) {
    case 'same-evidence': {
      const loc = primaryLocator(first);
      return loc ? `${placeLabel(loc)} “${shortText(loc.quote, 24)}”에서 나온 질문 ${n}개예요` : `같은 문장에서 나온 질문 ${n}개예요`;
    }
    case 'same-entity': return `${entityName(names, first) ?? '같은 대상'}에 대한 질문 ${n}개예요`;
    case 'same-axis': return `${AXIS_KO[axisOf(first)] ?? axisOf(first)} 질문 ${n}개예요`;
    case 'same-scene': {
      const ch = chapterOfQuestion(first);
      return `${ch}화 장면에서 나온 질문 ${n}개예요`;
    }
    case 'impact': return `답에 따라 오류 판정이 바뀌는 질문 ${n}개예요`;
    case 'dependency-chain': return `앞 질문의 답에 따라 뒤 질문이 달라져요`;
    case 'same-setting': return `검수 기준 추천 ${n}개를 한 번에 확인해 주세요`;
  }
}

function autoGroup(c: ModelCriterion, candidates: Question[], names: Map<string, string>, modelReason?: string): BundleProposal[] {
  let groups: Question[][];
  if (c === 'dependency-chain') {
    groups = chains(candidates);
  } else if (c === 'same-evidence') {
    groups = [];
    const used = new Set<string>();
    for (const q of candidates) {
      if (used.has(q.id) || shas(q).length === 0) continue;
      const g = [q];
      let common = new Set(shas(q));
      for (const o of candidates) {
        if (g.length >= MAX_QUESTIONS_PER_BUNDLE) break;
        if (o === q || used.has(o.id) || answerFormOf(o) !== answerFormOf(q)) continue;
        const inter = shas(o).filter((s) => common.has(s));
        if (inter.length === 0) continue;
        g.push(o);
        common = new Set(inter);
      }
      if (g.length >= 2) {
        for (const x of g) used.add(x.id);
        groups.push(g);
      }
    }
  } else {
    const byKey = new Map<string, Question[]>();
    for (const q of candidates) {
      const k = partitionKey(q, c);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k)!.push(q);
    }
    groups = [...byKey.values()].flatMap((g) => chunk(g, MAX_QUESTIONS_PER_BUNDLE));
  }
  return groups.map((g, i) => ({
    id: `auto-${i + 1}`,
    questionIds: g.map((q) => q.id),
    criterion: c,
    reason: groups.length === 1 && modelReason?.trim() ? modelReason.trim() : describeGroup(c, g, names),
  }));
}

// ───────────────────────── 대체 묶음 ─────────────────────────

function fallbackGroups(pool: Question[], reasonOf: (q: Question) => string): { qs: Question[]; criterion: BundleCriterion; reason: string }[] {
  const out: { qs: Question[]; criterion: BundleCriterion; reason: string }[] = [];
  const used = new Set<string>();
  const reasonFor = (qs: Question[]) => {
    const rs = [...new Set(qs.map(reasonOf))];
    return `대체 묶음: ${rs.join(', ')}`;
  };
  for (const ch of chains(pool)) {
    for (const q of ch) used.add(q.id);
    out.push({ qs: ch, criterion: 'fallback-dependency', reason: reasonFor(ch) });
  }
  const byEntity = new Map<string, Question[]>();
  for (const q of pool) {
    if (used.has(q.id) || !('entity' in q.target)) continue;
    const k = `${q.target.entity}|${answerFormOf(q)}`;
    if (!byEntity.has(k)) byEntity.set(k, []);
    byEntity.get(k)!.push(q);
  }
  for (const g of byEntity.values()) {
    if (g.length < 2) continue;
    for (const part of chunk(g, MAX_QUESTIONS_PER_BUNDLE)) {
      if (part.length < 2) continue;
      for (const q of part) used.add(q.id);
      out.push({ qs: part, criterion: 'fallback-entity', reason: reasonFor(part) });
    }
  }
  for (const q of pool) {
    if (used.has(q.id)) continue;
    used.add(q.id);
    out.push({ qs: [q], criterion: 'fallback-single', reason: reasonFor([q]) });
  }
  return out;
}

// ───────────────────────── 계획 ─────────────────────────

/** 순수 함수: 열린 질문과 제안으로 이번 턴 묶음을 정한다(저장 없음). */
export function planBundles(
  openQuestions: Question[],
  input: NextInput,
  names: Map<string, string> = new Map(),
  turnRef = `turn-${Date.now()}`,
): { bundles: PlannedBundle[]; rejected: NextResult['rejected']; inbox: number } {
  const candidates = [...openQuestions].sort(comparePriority);
  const rank = new Map(candidates.map((q, i) => [q.id, i]));
  const open = new Map(candidates.map((q) => [q.id, q]));
  const file: QuestionsFile = { version: 1, questions: openQuestions, bundles: [] };
  const resolve = (ref: string | number) => findQuestion(file, ref);

  let proposals: BundleProposal[] = [];
  let noModel = false;
  if (input.bundles && input.bundles.length > 0) proposals = input.bundles;
  else if (input.criterion && (MODEL_CRITERIA as readonly string[]).includes(input.criterion)) {
    proposals = autoGroup(input.criterion as ModelCriterion, candidates, names, input.reason);
  } else noModel = true;

  const rejected: NextResult['rejected'] = [];
  const accepted: { qs: Question[]; criterion: BundleCriterion; reason: string; chosenBy: 'model' | 'fallback'; id?: string }[] = [];
  const used = new Set<string>();
  const violationOf = new Map<string, string>();
  const stolen = new Map<string, string>();
  const resolved = proposals.map((p) => p.questionIds.map(resolve));
  for (let i = 0; i < proposals.length; i++) {
    const p = proposals[i]!;
    const later = new Set(resolved.slice(i + 1).flat().filter((q): q is Question => !!q).map((q) => q.id));
    const stolenHit = resolved[i]!.find((q) => q && stolen.has(q.id));
    const v = stolenHit ? stolen.get(stolenHit.id)! : checkProposal(p, resolved[i]!, { open, used, later });
    if (v) {
      // G6: 선행이 뒤 묶음에 있으면 그 선행도 대체 묶음으로 보내 선행 → 후행 사슬로 다시 묶는다.
      if (v.startsWith('G6')) {
        for (const q of resolved[i]!) {
          for (const dep of q?.dependsOn ?? []) if (later.has(dep) && !stolen.has(dep)) stolen.set(dep, v);
        }
      }
      rejected.push({ proposal: p, violation: v });
      for (const q of resolved[i]!) if (q && open.has(q.id) && !used.has(q.id) && !violationOf.has(q.id)) violationOf.set(q.id, v);
      continue;
    }
    const qs = resolved[i] as Question[];
    for (const q of qs) used.add(q.id);
    accepted.push({ qs, criterion: p.criterion as BundleCriterion, reason: p.reason.trim(), chosenBy: 'model', ...(p.id ? { id: p.id } : {}) });
  }
  const pool = candidates.filter((q) => !used.has(q.id));
  const defaultReason = noModel
    ? input.criterion ? `알 수 없는 기준 '${input.criterion}'` : '기준 제안 없음'
    : input.bundles && input.bundles.length > 0 ? '제안에 없던 질문' : `'${input.criterion}' 기준에 맞지 않음`;
  for (const g of fallbackGroups(pool, (q) => violationOf.get(q.id) ?? defaultReason)) {
    accepted.push({ ...g, chosenBy: 'fallback' });
  }

  // G7: 가장 높은 우선순위 순. G6: 선행이 든 묶음을 후행 묶음보다 앞으로.
  const best = (b: { qs: Question[] }) => Math.min(...b.qs.map((q) => rank.get(q.id) ?? 1e9));
  const ordered = [...accepted].sort((a, b) => best(a) - best(b));
  for (let guard = 0; guard < ordered.length * ordered.length; guard++) {
    let moved = false;
    for (let i = 0; i < ordered.length && !moved; i++) {
      for (const q of ordered[i]!.qs) {
        for (const dep of q.dependsOn ?? []) {
          const j = ordered.findIndex((b, k) => k > i && b.qs.some((x) => x.id === dep));
          if (j > i) {
            const [b] = ordered.splice(j, 1);
            ordered.splice(i, 0, b!);
            moved = true;
            break;
          }
        }
        if (moved) break;
      }
    }
    if (!moved) break;
  }

  // G1: 최대 3묶음. G6: 선행이 이번 턴에 못 들어가면 후행도 질문함에.
  const selected: PlannedBundle[] = [];
  const placed = new Set<string>();
  for (const b of ordered) {
    if (selected.length >= MAX_BUNDLES_PER_TURN) break;
    const qs = b.qs.filter((q) => (q.dependsOn ?? []).every((d) => !open.has(d) || placed.has(d) || b.qs.slice(0, b.qs.indexOf(q)).some((x) => x.id === d)));
    if (qs.length === 0) continue;
    for (const q of qs) placed.add(q.id);
    selected.push({
      id: b.id ?? `B-${turnRef}-${selected.length + 1}`,
      questionIds: qs.map((q) => q.id),
      criterion: b.criterion,
      reason: b.reason,
      chosenBy: b.chosenBy,
      turnRef,
      order: selected.length,
      questions: qs,
    });
  }
  // G7: 우선순위 ① 질문이 있는데 모두 밀려났으면 마지막 묶음을 그 질문으로 바꾼다.
  const impact = candidates.filter((q) => q.priority?.impact);
  if (impact.length > 0 && !impact.some((q) => placed.has(q.id)) && selected.length > 0) {
    const q = impact[0]!;
    const last = selected[selected.length - 1]!;
    for (const x of last.questions) placed.delete(x.id);
    selected[selected.length - 1] = {
      ...last,
      questionIds: [q.id],
      questions: [q],
      criterion: 'fallback-single',
      reason: '대체 묶음: G7(판정 영향 질문 우선)',
      chosenBy: 'fallback',
    };
    placed.add(q.id);
  }
  return { bundles: selected, rejected, inbox: candidates.length - placed.size };
}

// ───────────────────────── 렌더링 ─────────────────────────

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

function recText(q: Question): string | undefined {
  const r = q.recommendation;
  if (!r) return undefined;
  let v: string | undefined;
  if (r.window) v = r.window.from === r.window.to ? `${r.window.from}화 무렵` : `${r.window.from}~${r.window.to}화 무렵`;
  else if (r.value !== undefined) v = formatSettingValue(r.value, r.unit ?? '');
  if (!v) return undefined;
  return `추천: ${v} — ${r.reason}${r.status === 'draft' && q.kind === 'timing' ? ' (확인 전 추천값)' : ''}`;
}

function evidenceLine(q: Question): string | undefined {
  const loc = primaryLocator(q);
  return loc ? `근거: ${placeLabel(loc)} “${shortText(loc.quote, 60)}”` : undefined;
}

function optionsLine(q: Question): string {
  if (answerFormOf(q) === 'free-text' || q.options.length === 0) return '(자유롭게 답해 주세요)';
  return q.options.map((o, i) => `${CIRCLED[i] ?? `(${i + 1})`} ${o}`).join('  ');
}

export function renderBundles(bundles: PlannedBundle[], inbox: number): { text: string; numbers: Record<string, string> } {
  const numbers: Record<string, string> = {};
  const total = bundles.reduce((s, b) => s + b.questions.length, 0);
  if (total === 0) {
    return { text: inbox > 0 ? `지금 바로 여쭐 질문은 없어요. (질문함에 ${inbox}개)` : '지금 확인할 질문이 없어요.', numbers };
  }
  const lines: string[] = [];
  const onlyTiming = bundles.every((b) => b.questions.every((q) => q.kind === 'timing'));
  lines.push(onlyTiming
    ? '검수 기준 몇 가지를 이 작품에 맞춰 추천했어요. 확인되기 전에는 참고·질문에만 쓸게요.'
    : `확인할 게 ${total}가지 있어요.${inbox > 0 ? ` (나머지 ${inbox}개는 질문함에)` : ''}`);
  lines.push('');
  bundles.forEach((b, bi) => {
    const no = `${bi + 1}`;
    if (b.questions.length === 1) {
      const q = b.questions[0]!;
      numbers[no] = q.id;
      lines.push(`${no}. ${q.question}`);
      const ev = evidenceLine(q);
      if (ev) lines.push(`   ${ev}`);
      const rt = recText(q);
      if (rt) lines.push(`   ${rt}`);
      for (const t of timingTableLines(q)) lines.push(`   ${t}`);
      lines.push(`   ${optionsLine(q)}`);
    } else {
      lines.push(`${no}. ${b.reason}`);
      const evs = new Set(b.questions.map(evidenceLine).filter((x): x is string => !!x));
      if (evs.size === 1) lines.push(`   ${[...evs][0]}`);
      b.questions.forEach((q, qi) => {
        const sub = `${no}-${qi + 1}`;
        numbers[sub] = q.id;
        lines.push(`   ${sub}. ${q.question}`);
        if (evs.size > 1) {
          const ev = evidenceLine(q);
          if (ev) lines.push(`        ${ev}`);
        }
        const rt = recText(q);
        if (rt) lines.push(`        ${rt}`);
        for (const t of timingTableLines(q)) lines.push(`        ${t}`);
        lines.push(`        ${optionsLine(q)}`);
      });
    }
  });
  lines.push('');
  const firstNo = Object.keys(numbers)[0] ?? '1';
  const hasPayoff = bundles.some((b) => b.questions.some((q) => q.kind === 'payoff-plan' || q.kind === 'stale-thread'));
  const timingNo = Object.entries(numbers).find(([, id]) => bundles.some((b) => b.questions.some((q) => q.id === id && q.settingRows?.length)))?.[0];
  lines.push(`번호와 함께 답하면 돼요. 예: "${firstNo}번 ①, 나머지는 나중에" 선택지에 없는 답은 말로 써 주셔도 괜찮아요.${hasPayoff ? ' (기한은 안 정해도 괜찮아요)' : ''}`);
  if (timingNo) lines.push(`진행 기준은 "추천대로 좋아"라고 하면 표대로 한 번에 정하고, "${timingNo}번 방치 알림만 8화로"처럼 바꿀 줄만 말해도 돼요.`);
  return { text: lines.join('\n'), numbers };
}

// ───────────────────────── 진입점 ─────────────────────────

async function entityNames(ws: Workspace): Promise<Map<string, string>> {
  const idx = await computeIndex(ws);
  const m = new Map<string, string>();
  for (const o of idx.observations) {
    if (o.axis === 'entity') m.set(o.id, o.name);
    else if (o.axis === 'promise') m.set(o.id, `'${o.label}'`);
  }
  return m;
}

/**
 * 이번 턴에 보여 줄 질문 묶음을 정하고 기록한다(nh_questions_next).
 * 근거가 사라진 질문을 먼저 정리하고, 다시 물을 때가 된 보류 질문을 연다.
 */
export async function nextBundles(ws: Workspace, input: NextInput): Promise<NextResult> {
  await expireQuestions(ws);
  const names = await entityNames(ws);
  const turnRef = input.turnRef ?? `turn-${Date.now().toString(36)}`;
  return mutateQuestions(ws, (file) => {
    const open = file.questions.filter((q) => q.status === 'open');
    const plan = planBundles(open, input, names, turnRef);
    const { text, numbers } = renderBundles(plan.bundles, plan.inbox);
    const records: Bundle[] = plan.bundles.map(({ questions: _q, ...b }) => b);
    file.bundles = [...file.bundles, ...records].slice(-BUNDLE_HISTORY_KEEP);
    const shown = plan.bundles.reduce((s, b) => s + b.questions.length, 0);
    return {
      save: records.length > 0,
      result: { bundles: plan.bundles, numbers, rejected: plan.rejected, shown, inbox: plan.inbox, text },
    };
  });
}
