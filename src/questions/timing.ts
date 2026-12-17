/**
 * 작품 기준값 확인 질문(kind `timing`, question-loop §1.1 흐름 2·6).
 * 확인 전 기준값과 재확인할 기준값을 '진행 기준' 질문 하나로 묶어 추천 표로 보여 준다.
 * 작가는 "추천대로 좋아"로 한 번에 받거나 줄마다 고칠 수 있고, 기록은 기준값마다 setting 결정 1건이다(answer.ts).
 */
import { WORK_SETTING_UNITS, type Question, type TimingRow } from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import { raiseQuestions, type QuestionDraft, type RaiseResult } from './raise.js';
import { formatSettingValue, SETTING_NAMES, type RecommendSettingsResult } from './settings.js';

export const TIMING_OPTIONS = ['추천대로 모두', '몇 개만 고치기', '나중에'];

/** 확인 전·재확인 기준값을 한 질문(추천 표)으로. 물을 것이 없으면 빈 배열. */
export function timingDrafts(res: RecommendSettingsResult): QuestionDraft[] {
  const rows: TimingRow[] = [];
  for (const row of res.settings) {
    const r = row.recommendation;
    if (!r || r.value === undefined) continue;
    if (row.status === 'draft') rows.push({ key: row.key, recommendation: r });
    else if (row.status === 'confirmed' && row.reconfirm && row.confirmedValue !== undefined) {
      rows.push({ key: row.key, recommendation: r, confirmedValue: row.confirmedValue });
    }
  }
  if (rows.length === 0) return [];
  const reconfirm = rows.filter((r) => r.confirmedValue !== undefined).length;
  return [{
    kind: 'timing',
    target: { work: true },
    question:
      `진행 기준 ${rows.length}가지를 이 작품에 맞춰 추천했어요${reconfirm ? `(작품 흐름이 바뀌어 다시 볼 것 ${reconfirm}가지 포함)` : ''}. ` +
      '표대로 쓸까요? 바꾸고 싶은 줄만 말해 주셔도 돼요.',
    options: TIMING_OPTIONS,
    reason: '복선 방치 알림·질문 다시 묻기 같은 검수 기준이에요. 확인되기 전에는 참고·질문에만 써요.',
    raisedBy: 'structure.timing-baseline',
    settingRows: rows,
    answerForm: 'choice',
  }];
}

/** '진행 기준' 추천 표(Markdown). 아직 정하지 않은 줄만. */
export function timingTableLines(q: Question): string[] {
  const rows = (q.settingRows ?? []).filter((r) => !r.decided);
  if (rows.length === 0) return [];
  const cell = (s: string) => s.replace(/\|/g, '｜').replace(/\s*\n\s*/g, ' ');
  const hasCurrent = rows.some((r) => r.confirmedValue !== undefined);
  const head = hasCurrent ? ['기준', '지금 값', 'AI 추천', '이유'] : ['기준', 'AI 추천', '이유'];
  const out = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const r of rows) {
    const unit = WORK_SETTING_UNITS[r.key];
    const rec = r.recommendation.value !== undefined ? formatSettingValue(r.recommendation.value, unit) : '—';
    const cur = r.confirmedValue !== undefined ? formatSettingValue(r.confirmedValue, unit) : '—';
    const cells = hasCurrent ? [SETTING_NAMES[r.key], cur, rec, cell(r.recommendation.reason)] : [SETTING_NAMES[r.key], rec, cell(r.recommendation.reason)];
    out.push(`| ${cells.join(' | ')} |`);
  }
  return out;
}

export async function raiseTimingQuestions(ws: Workspace, res: RecommendSettingsResult): Promise<RaiseResult> {
  return raiseQuestions(ws, timingDrafts(res));
}
