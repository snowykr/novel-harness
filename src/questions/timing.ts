/**
 * 작품 기준값 확인 질문(kind `timing`, question-loop §1.1 흐름 2·6).
 * 확인 전 키는 추천과 함께 묻고, 확인된 키는 근거가 바뀌어 새 추천이 다를 때만 재확인을 한 번 묻는다.
 */
import { WORK_SETTING_UNITS, type WorkSettingKey } from '../core/types.js';
import type { Workspace } from '../core/workspace.js';
import { raiseQuestions, type QuestionDraft, type RaiseResult } from './raise.js';
import { formatSettingValue, SETTING_NAMES, type RecommendSettingsResult } from './settings.js';

export const TIMING_OPTIONS = ['추천대로', '다른 값(직접 입력)', '나중에'];

export function timingDrafts(res: RecommendSettingsResult): QuestionDraft[] {
  const out: QuestionDraft[] = [];
  for (const row of res.settings) {
    const r = row.recommendation;
    if (!r || r.value === undefined) continue;
    const key = row.key as WorkSettingKey;
    const unit = WORK_SETTING_UNITS[key];
    const name = SETTING_NAMES[key];
    if (row.status === 'draft') {
      out.push({
        kind: 'timing',
        target: { work: true },
        question: `'${name}' 기준을 이 작품에 맞춰 추천했어요. 추천: ${formatSettingValue(r.value, unit)}. 이대로 쓸까요?`,
        options: TIMING_OPTIONS,
        reason: r.reason,
        raisedBy: 'structure.timing-baseline',
        recommendation: r,
        answerForm: 'choice',
      });
    } else if (row.status === 'confirmed' && row.reconfirm && row.confirmedValue !== undefined) {
      out.push({
        kind: 'timing',
        target: { work: true },
        question: `작품 흐름이 바뀌었어요. '${name}' ${formatSettingValue(row.confirmedValue, unit)}를 유지할까요? 추천: ${formatSettingValue(r.value, unit)}`,
        options: ['지금 값 유지', '추천대로', '다른 값(직접 입력)'],
        reason: r.reason,
        raisedBy: 'structure.timing-baseline',
        recommendation: r,
        answerForm: 'choice',
      });
    }
  }
  return out;
}

export async function raiseTimingQuestions(ws: Workspace, res: RecommendSettingsResult): Promise<RaiseResult> {
  return raiseQuestions(ws, timingDrafts(res));
}
