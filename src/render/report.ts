/** 작가용 검수 리포트 Markdown(architecture-plan §5 형식, structure-and-review-axes §3.4). ViewModel만 읽는 순수 함수. */
import { settingCountsLine } from '../core/status.js';
import { timingTableLines } from '../questions/timing.js';
import type { Locator, ViewModel } from '../core/types.js';
import { STALE_REVIEW_TEXT, isUnresolvedQuestion, reviewSummary, skippedGroups, summaryCountsLine } from './derive.js';
import { checkTitle, mdText as md } from './util.js';

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
const SEV_ORDER = ['오류', '주의', '참고', '의심'] as const;

const QUESTION_KIND_LABEL: Record<string, string> = {
  'payoff-plan': '복선 회수 계획',
  'stale-thread': '오래 쉰 복선',
  timing: '진행 기준',
  identity: '누구인지',
  'fact-status': '사실인지',
  'relation-reading': '관계 해석',
  flashback: '회상인지',
  gap: '간격',
  'order-anchor': '순서 기준',
  'missing-setting': '빠진 설정',
  intent: '의도 확인',
  classify: '분류',
};

export function questionKindLabel(kind: string): string {
  return QUESTION_KIND_LABEL[kind] ?? kind;
}

function where(loc: Locator): string {
  const head = loc.chapter && loc.doc.startsWith('원고/') ? `${loc.chapter}화` : md(loc.doc.replace(/\.(md|txt)$/i, ''));
  return `${head}${loc.paragraph ? ` ${loc.paragraph}문단` : ''} “${md(loc.quote)}”`;
}

/** 리포트 머리줄. 범위가 작품 전체일 때만 '전체 검수'라고 한다. */
export function reportTitle(vm: ViewModel): string {
  const s = reviewSummary(vm);
  const title = `《${md(vm.project.title)}》`;
  if (!s.reviewed) return `${title} 검수 전`;
  if (s.stale) return `${title} 검수 결과 다시 필요`;
  return `${title} ${s.whole ? '전체' : md(s.scopeLabel)} 검수 — ${summaryCountsLine(s)}`;
}

export function renderReport(vm: ViewModel, opts: { dashboardLink?: string } = {}): string {
  const s = reviewSummary(vm);
  const out: string[] = [];
  out.push(`# ${reportTitle(vm)}`, '');
  if (vm.project.counts) out.push(settingCountsLine(vm.project.counts), '');
  if (!s.reviewed) {
    out.push('상태: 검수 전', '', '아직 검수 결과가 없어요. "검수해 줘"라고 말하면 시작해요.');
  } else if (s.stale) {
    out.push(`상태: ${STALE_REVIEW_TEXT}`);
  } else {
    out.push(`범위: ${md(s.scopeLabel)}`, '');
    out.push(`상태: ${s.state}${s.skipped ? `(검사하지 않은 칸 ${s.skipped}개)` : ''}`);
    if (s.allPass) out.push('', '전부 통과했어요. 지적도 질문도 없어요.');
  }
  if (opts.dashboardLink) out.push('', `한눈에 보기: ${opts.dashboardLink}`);

  for (const sev of SEV_ORDER) {
    const list = vm.issues.filter((i) => i.severity === sev).sort((a, b) => (a.chapter ?? 1e6) - (b.chapter ?? 1e6) || a.id.localeCompare(b.id));
    if (!list.length) continue;
    out.push('', `## ${sev} ${list.length}건`);
    for (const i of list) {
      const tag = sev === '의심' && i.baseSeverity ? `[의심 · 확정되면 ${i.baseSeverity}]` : `[${sev}]`;
      out.push('', `### ${tag} ${md(i.title)}`);
      const [first, ...rest] = i.evidence;
      if (first) out.push(`- 위치: ${where(first)}`);
      else if (i.chapter) out.push(`- 위치: ${i.chapter}화`);
      for (const ev of rest) out.push(`- 근거: ${where(ev)}`);
      out.push(`- 왜 문제인가요: ${md(i.why)}`);
      if (i.fixOptions.length) out.push(`- 고를 수 있는 방법: ${i.fixOptions.map((o, k) => `${CIRCLED[k] ?? `${k + 1}.`} ${md(o)}`).join(' ')}`);
      out.push(`- 검사: ${checkTitle(i.checkId)}`);
    }
  }

  const groups = skippedGroups(vm);
  if (s.reviewed && !s.stale) {
    out.push('', '## 검사하지 않음');
    if (!groups.length) out.push('', '검사하지 않은 칸이 없어요.');
    for (const g of groups) {
      const samples = g.samples.length ? `(${md(g.samples.join(', '))})` : '';
      out.push(`- ${g.text}${samples} — ${g.count}칸: ${g.checks.slice(0, 3).map(checkTitle).join(', ')}${g.checks.length > 3 ? ` 외 ${g.checks.length - 3}개` : ''}${g.fix ? ` → ${g.fix}` : ''}`);
    }
    if (s.notApplicable) out.push('', `해당 없음 ${s.notApplicable}칸은 숨겼어요.`);
  }

  const qs = vm.questions.filter(isUnresolvedQuestion);
  out.push('', '## 질문함');
  if (!qs.length) out.push('', '남은 질문이 없어요.');
  else out.push('', '답하지 않아도 돼요. 답하면 설정집·줄거리 문서에 적어 두고, 원고는 고치지 않아요.');
  qs.forEach((q, k) => {
    out.push('', `### 질문 ${q.displayNo ?? k + 1}. ${md(q.question)}${q.status === 'deferred' ? ' (미뤄 둠)' : ''}`);
    out.push(`- 종류: ${questionKindLabel(q.kind)}`);
    if (q.reason) out.push(`- 왜 묻나요: ${md(q.reason)}`);
    for (const ev of q.evidence) out.push(`- 근거: ${where(ev)}`);
    const table = timingTableLines(q);
    if (table.length) out.push('', ...table, '');
    if (q.options.length) out.push(`- 고를 수 있는 답: ${q.options.map((o, n) => `${CIRCLED[n] ?? `${n + 1}.`} ${md(o)}`).join(' ')}`);
    const r = q.recommendation;
    if (r) {
      const val = r.window ? `${r.window.from}~${r.window.to}화` : r.value !== undefined ? `${r.value}${r.unit ?? ''}` : md(r.item ?? '');
      out.push(`- 추천${val ? `(${val})` : ''}: ${md(r.reason)}`);
    }
  });
  out.push('');
  return out.join('\n');
}
