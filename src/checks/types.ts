import type { CoverageUnit, Locator, Severity } from '../core/types.js';
import type { QuestionDraft } from '../questions/raise.js';
import type { CheckContext } from './context.js';

export type { QuestionDraft };

/** 검사가 내는 지적 초안. id·checkId·unit은 엔진이 채운다. */
export interface FindingDraft {
  severity: Severity;
  baseSeverity?: '오류' | '주의' | '참고';
  title: string;
  why: string;
  evidence: Locator[];
  refs?: string[];
  fixOptions?: string[];
  chapter?: number;
}

/** 셀 하나의 결과. checked / skipped(reason) / not-applicable(조건 코드). */
export interface CellOutcome {
  unit: CoverageUnit;
  status: 'checked' | 'skipped' | 'not-applicable';
  reason?: string;
  findings?: FindingDraft[];
  questions?: QuestionDraft[];
  /** 셀이 읽은 입력(관찰 id·상태·결정, 원문 version, 기준값). 셀 key에 들어간다. */
  deps?: unknown;
  /** checked 결과 문구 덧붙임(예: “장소 미상 2건 제외”). */
  note?: string;
}

export interface CheckSpec {
  id: string;
  evaluate(ctx: CheckContext): CellOutcome[] | Promise<CellOutcome[]>;
}

export type RunMode = 'whole' | 'chapter' | 'axis' | 'entity';

export interface RunScope {
  mode: RunMode;
  target?: string;
}
