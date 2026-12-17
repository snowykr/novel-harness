/**
 * novel-harness core 계약(THE CONTRACT).
 *
 * 모든 레인(검사·순서 게이트·질문, 렌더링·시각화, 플러그인·스킬·훅)은 이 파일의 zod 스키마와
 * TS 타입만 공유한다. 필드를 바꾸면 docs/dev/contract.md와 모든 소비자를 함께 고친다.
 *
 * 정본 설계: docs/design/architecture-plan.md §3·§4, structure-and-review-axes.md,
 * relative-order-gate.md §2.2, question-loop.md §1.1·§2·§2.1.
 */
import { z } from 'zod';

// ───────────────────────── 공통 ─────────────────────────

/** 상대경로는 항상 '/' 구분자 + NFC로 저장한다(platform-support W-01, W-02). gdocs 문서는 `gdocs:<fileId>[#<tabId>]`. */
export const DocIdSchema = z.string().min(1);
export type DocId = z.infer<typeof DocIdSchema>;

/** 관찰 레코드 id. 형식: `<축 접두어>-<8자 해시>` 또는 제출자가 지정한 id. */
export const ObsIdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/, 'id는 영문자로 시작하는 80자 이하 [A-Za-z0-9_.:-]예요(예: hajunDeath). 사건을 가리킬 때는 한글 이름이 아니라 event 관찰에 붙인 id를 써요');
export type ObsId = z.infer<typeof ObsIdSchema>;

/** 사건 관찰(event)의 id. 유효구간 경계 등에서 사건을 가리킬 때 쓴다. */
export const EventRefSchema = ObsIdSchema;
export type EventRef = z.infer<typeof EventRefSchema>;

/** 서술 순서 위치(narrativePos): 화 → 장면 → 문단. */
export const NarrativePosSchema = z.object({
  chapter: z.number().int().positive(),
  scene: z.number().int().positive().optional(),
  paragraph: z.number().int().positive().optional(),
});
export type NarrativePos = z.infer<typeof NarrativePosSchema>;

/** "미상"(필드 없음)과 "의도적으로 없음"({none:true})을 구분하는 텍스트 필드. */
export const TextOrNoneSchema = z.union([z.string(), z.object({ none: z.literal(true) })]);
export type TextOrNone = z.infer<typeof TextOrNoneSchema>;

// ───────────────────────── 위치(Locator) ─────────────────────────

/**
 * 근거 위치. `charStart`/`charEnd`는 정규화 텍스트(BOM 제거, LF, NFC) 기준 UTF-16 오프셋.
 * - `version`: 문서 개정판. 로컬은 문서 normSha, gdocs는 revisionId.
 * - `normSha`: 정규화한 인용문(quote)의 sha256(16진).
 */
export const LocatorSchema = z.object({
  doc: DocIdSchema,
  version: z.string().min(1),
  chapter: z.number().int().positive().optional(),
  scene: z.number().int().positive().optional(),
  paragraph: z.number().int().positive().optional(),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().nonnegative(),
  quote: z.string().min(1),
  normSha: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Locator = z.infer<typeof LocatorSchema>;

/** 에이전트가 제출하는 근거. core가 원문과 대조해 Locator로 바꾼다. */
export const EvidenceInputSchema = z.object({
  doc: DocIdSchema,
  quote: z.string().min(1),
  /** 같은 인용이 여러 번 나오면 이 문단 번호(1부터)로 고른다. */
  paragraph: z.number().int().positive().optional(),
});
export type EvidenceInput = z.infer<typeof EvidenceInputSchema>;

// ───────────────────────── 원문(SourceDoc) ─────────────────────────

export const SOURCE_KINDS = ['설정집', '줄거리', '원고', '아이디어', '기타'] as const;
export const SourceKindSchema = z.enum(SOURCE_KINDS);
export type SourceKind = z.infer<typeof SourceKindSchema>;

/** 12개 구조화 축(structure-and-review-axes §1.2) + 공통 접두어. */
export const REVIEW_AXES = [
  'character', 'relation', 'faction', 'place', 'rule', 'item', 'timeline',
  'knowledge', 'promise', 'term', 'style', 'structure', 'entity', 'source',
] as const;
export const ReviewAxisSchema = z.enum(REVIEW_AXES);
export type ReviewAxis = z.infer<typeof ReviewAxisSchema>;

export const GdocsRefSchema = z.object({
  fileId: z.string().min(1),
  tabId: z.string().min(1).optional(),
  revisionId: z.string().min(1),
});
export type GdocsRef = z.infer<typeof GdocsRefSchema>;

export const SourceDocSchema = z.object({
  id: DocIdSchema,
  /** 로컬 문서의 상대경로('/' 구분, NFC). gdocs 문서는 없음. */
  path: z.string().optional(),
  gdocs: GdocsRefSchema.optional(),
  title: z.string().optional(),
  kind: SourceKindSchema,
  axisHints: z.array(ReviewAxisSchema),
  text: z.string(),
  /** 바이트 그대로의 sha256. 원고가 바뀌었는지 판정(W-03). gdocs는 제출된 텍스트의 UTF-8 바이트. */
  rawSha: z.string(),
  /** BOM 제거 → LF → NFC 텍스트의 sha256. 로컬 문서의 version. */
  normSha: z.string(),
  chapterNo: z.number().int().positive().optional(),
  /** 읽지 못한 경우 사유(source.readable). 있으면 text는 빈 문자열. */
  readError: z.string().optional(),
});
export type SourceDoc = z.infer<typeof SourceDocSchema>;

/** `.nh/index/sources.json`에 저장되는 등록 정보(본문 제외). */
export const SourceDocMetaSchema = SourceDocSchema.omit({ text: true }).extend({
  /** 정규화 텍스트 길이(UTF-16). */
  length: z.number().int().nonnegative(),
  paragraphs: z.number().int().nonnegative(),
});
export type SourceDocMeta = z.infer<typeof SourceDocMetaSchema>;

export const SourceRegistrySchema = z.object({
  version: z.literal(1),
  scannedAt: z.string(),
  docs: z.array(SourceDocMetaSchema),
});
export type SourceRegistry = z.infer<typeof SourceRegistrySchema>;

// ───────────────────────── 관찰(Observation) ─────────────────────────

export const OBSERVATION_AXES = [
  'entity', 'fact', 'relation', 'event', 'orderConstraint', 'knowledge',
  'promise', 'chapterCard', 'arc', 'premise', 'honorific', 'styleSample',
] as const;
export const ObservationAxisSchema = z.enum(OBSERVATION_AXES);
export type ObservationAxis = z.infer<typeof ObservationAxisSchema>;

/** relative-order-gate §2.2의 status와 같은 값. 승인 원장으로 정한다. */
export const ObservationStatusSchema = z.enum(['candidate', 'confirmed', 'rejected', 'recheck']);
export type ObservationStatus = z.infer<typeof ObservationStatusSchema>;

export const EntityTypeSchema = z.enum(['character', 'faction', 'place', 'rule', 'item', 'term']);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const FactKindSchema = z.enum(['사실', '믿음', '소문', '추론']);
export type FactKind = z.infer<typeof FactKindSchema>;

export const OrderRelationSchema = z.enum(['before', 'after', 'same-time', 'overlaps', 'during']);
export type OrderRelation = z.infer<typeof OrderRelationSchema>;

export const GapUnitSchema = z.enum(['시간', '일', '주', '달', '년']);
export type GapUnit = z.infer<typeof GapUnitSchema>;

export const GapSchema = z.object({
  min: z.number().nonnegative().optional(),
  max: z.number().nonnegative().optional(),
  unit: GapUnitSchema,
  approx: z.boolean(),
});
export type Gap = z.infer<typeof GapSchema>;

export const PromiseStateSchema = z.enum(['planted', 'active', 'paid', 'dropped', '미끼']);
export type PromiseState = z.infer<typeof PromiseStateSchema>;

export const SoftTargetSchema = z.object({
  from: z.number().int().positive(),
  to: z.number().int().positive(),
  approx: z.boolean(),
  source: z.enum(['author', 'recommended']),
});
export type SoftTarget = z.infer<typeof SoftTargetSchema>;

export const SceneCardSchema = z.object({
  no: z.number().int().positive(),
  pov: TextOrNoneSchema.optional(),
  characters: z.array(z.string()).default([]),
  place: TextOrNoneSchema.optional(),
  /** 작중 상대 순서 메모(예: "축제 사흘째 밤"). */
  order: z.string().optional(),
  learns: z.array(z.string()).default([]),
  reveals: z.array(z.string()).default([]),
  forbidden: z.array(z.string()).default([]),
  promiseProgress: z.array(z.string()).default([]),
});
export type SceneCard = z.infer<typeof SceneCardSchema>;

export const TurningPointSchema = z.object({
  label: z.string().min(1),
  chapter: z.number().int().positive().optional(),
  cause: z.string().optional(),
  choice: z.string().optional(),
  outcome: z.string().optional(),
  promises: z.array(z.string()).default([]),
});
export type TurningPoint = z.infer<typeof TurningPointSchema>;

/**
 * 축별 관찰 스키마를 만든다. `loc`는 저장형(Locator) 또는 입력형(EvidenceInput) 위치 스키마.
 * 같은 모양을 두 번 정의하지 않으려고 팩토리로 둔다.
 */
function makeObservationSchemas<L extends z.ZodType, B extends z.ZodRawShape>(loc: L, b: B) {
  const entity = z.object({
    ...b,
    axis: z.literal('entity'),
    entityType: EntityTypeSchema,
    name: z.string().min(1),
    aliases: z.array(z.string()).default([]),
    summary: z.string().optional(),
    attributes: z.record(z.string(), z.string()).optional(),
  });
  const fact = z.object({
    ...b,
    axis: z.literal('fact'),
    subject: z.string().min(1),
    predicate: z.string().min(1),
    value: z.string(),
    kind: FactKindSchema,
    validFrom: EventRefSchema.optional(),
    validTo: EventRefSchema.optional(),
    confidence: z.number().min(0).max(1).optional(),
  });
  const relation = z.object({
    ...b,
    axis: z.literal('relation'),
    a: z.string().min(1),
    b: z.string().min(1),
    type: z.string().min(1),
    directed: z.boolean(),
    symmetricRule: z.enum(['symmetric', 'asymmetric']),
    inverseType: z.string().optional(),
    validFrom: EventRefSchema.optional(),
    validTo: EventRefSchema.optional(),
  });
  const event = z.object({
    ...b,
    axis: z.literal('event'),
    label: z.string().min(1),
    storyLabel: z.string().optional(),
    participants: z.array(z.string()).default([]),
    place: z.string().optional(),
    chapter: z.number().int().positive().optional(),
    scene: z.number().int().positive().optional(),
    /** 기준점(이정표) 사건이면 true. 계산상 특별 취급은 없다(relative-order-gate §2.1). */
    anchor: z.boolean().optional(),
  });
  /** relative-order-gate §2.2 제약 원시형. status는 관찰 status와 같다. */
  const orderConstraint = z.object({
    ...b,
    axis: z.literal('orderConstraint'),
    a: EventRefSchema,
    b: EventRefSchema,
    relation: OrderRelationSchema,
    gap: GapSchema.optional(),
    /** 원문 표현(예: "그로부터 사흘 뒤"). gap 정규화는 core 사전이 한다. */
    expression: z.string().optional(),
    source: loc,
  });
  const knowledge = z.object({
    ...b,
    axis: z.literal('knowledge'),
    /** 인물 엔티티 id 또는 'reader'(독자 공개). */
    who: z.string().min(1),
    /** 사실 관찰 id 또는 사실 문장. */
    fact: z.string().min(1),
    learnedAt: EventRefSchema.optional(),
    learnedIn: loc,
    revealedAt: NarrativePosSchema.optional(),
  });
  const promise = z.object({
    ...b,
    axis: z.literal('promise'),
    label: z.string().min(1),
    plantedIn: loc,
    progress: z.array(loc).default([]),
    paidIn: loc.optional(),
    state: PromiseStateSchema,
    plan: z.string().optional(),
    softTarget: SoftTargetSchema.optional(),
  });
  const chapterCard = z.object({
    ...b,
    axis: z.literal('chapterCard'),
    chapterNo: z.number().int().positive(),
    title: z.string().optional(),
    arc: TextOrNoneSchema.optional(),
    pov: TextOrNoneSchema.optional(),
    goal: TextOrNoneSchema.optional(),
    conflict: TextOrNoneSchema.optional(),
    turn: TextOrNoneSchema.optional(),
    result: TextOrNoneSchema.optional(),
    hook: TextOrNoneSchema.optional(),
    tension: z.number().int().min(1).max(5).optional(),
    tensionReason: z.string().optional(),
    length: z.number().int().nonnegative().optional(),
    scenes: z.array(SceneCardSchema).default([]),
    /** 계획(줄거리/화 카드)인지 원고에서 관찰한 것인지. */
    source: z.enum(['plan', 'observed']).default('plan'),
  });
  const arc = z.object({
    ...b,
    axis: z.literal('arc'),
    label: z.string().min(1),
    chapters: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).optional(),
    goal: z.string().optional(),
    conflict: z.string().optional(),
    startState: z.string().optional(),
    endState: z.string().optional(),
    turningPoints: z.array(TurningPointSchema).default([]),
  });
  const premise = z.object({
    ...b,
    axis: z.literal('premise'),
    protagonist: TextOrNoneSchema.optional(),
    desire: TextOrNoneSchema.optional(),
    obstacle: TextOrNoneSchema.optional(),
    stakes: TextOrNoneSchema.optional(),
  });
  const honorific = z.object({
    ...b,
    axis: z.literal('honorific'),
    from: z.string().min(1),
    to: z.string().min(1),
    term: z.string().min(1),
    since: NarrativePosSchema.optional(),
  });
  const styleSample = z.object({
    ...b,
    axis: z.literal('styleSample'),
    label: z.string().optional(),
  });

  const union = z.discriminatedUnion('axis', [
    entity, fact, relation, event, orderConstraint, knowledge,
    promise, chapterCard, arc, premise, honorific, styleSample,
  ]);
  return { union, entity, fact, relation, event, orderConstraint, knowledge, promise, chapterCard, arc, premise, honorific, styleSample };
}

const storedObs = makeObservationSchemas(LocatorSchema, {
  id: ObsIdSchema,
  evidence: z.array(LocatorSchema).min(1, '근거 인용이 하나 이상 필요해요'),
  note: z.string().optional(),
  status: ObservationStatusSchema,
  extractedBy: z.string().min(1),
  extractedAt: z.string(),
});
const inputObs = makeObservationSchemas(EvidenceInputSchema, {
  id: ObsIdSchema.optional(),
  evidence: z.array(EvidenceInputSchema).min(1, '근거 인용이 하나 이상 필요해요'),
  note: z.string().optional(),
});

export const ObservationSchema = storedObs.union;
export type Observation = z.infer<typeof ObservationSchema>;
export const ObservationInputSchema = inputObs.union;
export type ObservationInput = z.infer<typeof ObservationInputSchema>;

export const EntityObsSchema = storedObs.entity;
export type EntityObs = z.infer<typeof EntityObsSchema>;
export const FactObsSchema = storedObs.fact;
export type FactObs = z.infer<typeof FactObsSchema>;
export const RelationObsSchema = storedObs.relation;
export type RelationObs = z.infer<typeof RelationObsSchema>;
export const EventObsSchema = storedObs.event;
export type EventObs = z.infer<typeof EventObsSchema>;
export const OrderConstraintObsSchema = storedObs.orderConstraint;
export type OrderConstraintObs = z.infer<typeof OrderConstraintObsSchema>;
export const KnowledgeObsSchema = storedObs.knowledge;
export type KnowledgeObs = z.infer<typeof KnowledgeObsSchema>;
export const PromiseObsSchema = storedObs.promise;
export type PromiseObs = z.infer<typeof PromiseObsSchema>;
export const ChapterCardObsSchema = storedObs.chapterCard;
export type ChapterCardObs = z.infer<typeof ChapterCardObsSchema>;
export const ArcObsSchema = storedObs.arc;
export type ArcObs = z.infer<typeof ArcObsSchema>;
export const PremiseObsSchema = storedObs.premise;
export type PremiseObs = z.infer<typeof PremiseObsSchema>;
export const HonorificObsSchema = storedObs.honorific;
export type HonorificObs = z.infer<typeof HonorificObsSchema>;
export const StyleSampleObsSchema = storedObs.styleSample;
export type StyleSampleObs = z.infer<typeof StyleSampleObsSchema>;

/** `.nh/observations.json`: 인용 대조를 통과한 미확정 관찰 저장소(status는 항상 candidate). */
export const ObservationStoreSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  observations: z.array(ObservationSchema),
});
export type ObservationStore = z.infer<typeof ObservationStoreSchema>;

// ───────────────────────── 승인 원장(Decision) ─────────────────────────

/** reflect: 작가가 승인한 답을 nh가 설정집·줄거리에 적은 기록(payload.previousVersions → basis.docVersions). 바깥 변경으로 보지 않는다. */
export const DecisionOpSchema = z.enum(['confirm', 'reject', 'revise', 'keep', 'withdraw', 'answer', 'setting', 'reflect']);
export type DecisionOp = z.infer<typeof DecisionOpSchema>;

export const ApprovalViaSchema = z.enum(['mcp-approval', 'elicitation', 'cli', 'hook-turn', 'none']);
export type ApprovalVia = z.infer<typeof ApprovalViaSchema>;

/** 작가 발화 증거: UserPromptSubmit 훅이 남긴 턴(.nh/turns/turns.jsonl)에 인용이 그대로 들어 있음을 대조한 결과. */
export const UserEvidenceSchema = z.object({
  channel: z.literal('hook-turn'),
  turnRef: z.string(),
  at: z.string(),
  quote: z.string().min(1),
  sha256: z.string(),
});
export type UserEvidence = z.infer<typeof UserEvidenceSchema>;

/**
 * 승인 기록. `via`는 harness가 실제로 확인한 경로만 적는다.
 * - `hook-turn`: 작가 입력 턴 기록과 대조한 `evidence.userEvidence`가 있음(observed).
 * - `mcp-approval`: 호스트 승인 창을 요청했지만 떴는지는 볼 수 없음(requested-not-observed). 다른 증거가 없을 때만.
 * - `cli`: 터미널에서 작가가 직접 실행(observed).
 * `requestedApprovalMode`는 도구 설정(plugin/.mcp.json approval_mode)일 뿐 승인 증거가 아니다.
 */
export const ApprovalSchema = z.object({
  via: ApprovalViaSchema,
  observation: z.enum(['observed', 'requested-not-observed']).optional(),
  requestedApprovalMode: z.enum(['prompt', 'approve']).optional(),
  evidence: z.unknown(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const DecisionSchema = z.object({
  id: z.string().regex(/^D-\d{4,}$/),
  ts: z.string(),
  op: DecisionOpSchema,
  /** 대상 관찰·질문 id들. setting은 작품 기준값 키. */
  targets: z.array(z.string().min(1)).min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
  basis: z.object({
    /** doc id → 확정 시점의 version(로컬 normSha, gdocs revisionId). */
    docVersions: z.record(z.string(), z.string()),
    policyVersion: z.string(),
  }),
  approval: ApprovalSchema,
  supersedes: z.array(z.string()).optional(),
});
export type Decision = z.infer<typeof DecisionSchema>;

// ───────────────────────── 검수 결과(Finding, Coverage) ─────────────────────────

export const SeveritySchema = z.enum(['오류', '주의', '참고', '의심']);
export type Severity = z.infer<typeof SeveritySchema>;

export const UnitTypeSchema = z.enum(['doc', 'chapter', 'scene', 'entity', 'pair', 'work']);
export type UnitType = z.infer<typeof UnitTypeSchema>;

export const CoverageUnitSchema = z.object({ type: UnitTypeSchema, id: z.string().min(1) });
export type CoverageUnit = z.infer<typeof CoverageUnitSchema>;

export const FindingSchema = z.object({
  id: z.string().min(1),
  checkId: z.string().min(1),
  severity: SeveritySchema,
  /** severity가 '의심'일 때 확정되면 붙을 기본 등급. */
  baseSeverity: z.enum(['오류', '주의', '참고']).optional(),
  title: z.string().min(1),
  why: z.string().min(1),
  evidence: z.array(LocatorSchema),
  refs: z.array(z.string()).default([]),
  fixOptions: z.array(z.string()).default([]),
  unit: CoverageUnitSchema,
  chapter: z.number().int().positive().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

/** structure-and-review-axes §3.1 skipped 사유 코드. */
export const SkipReasonSchema = z.enum([
  'unreadable', 'no-permission', 'answer-pending', 'missing-input', 'budget', 'upstream-failed',
]);
export type SkipReason = z.infer<typeof SkipReasonSchema>;

export const CoverageCellSchema = z.object({
  checkId: z.string().min(1),
  checkVersion: z.string().min(1),
  unit: CoverageUnitSchema,
  status: z.enum(['checked', 'skipped', 'not-applicable']),
  /** skipped면 SkipReason, not-applicable이면 조건 코드. */
  reason: z.string().optional(),
  /** checked 결과: '통과' | '지적 n' | '질문 n'. */
  result: z.string().optional(),
  inputHash: z.string().min(1),
});
export type CoverageCell = z.infer<typeof CoverageCellSchema>;

/** 검사 카탈로그 항목(checks 레인이 채운다). */
export const CheckDefSchema = z.object({
  id: z.string().regex(/^[a-z]+\.[a-z0-9-]+$/),
  version: z.string().min(1),
  axes: z.array(ReviewAxisSchema).min(1),
  unit: UnitTypeSchema,
  method: z.enum(['코', '추', '판', '추+코', '추+판', '판+코']),
  defaultSeverity: z.enum(['오류', '주의', '참고']).optional(),
  questionKind: z.string().optional(),
  title: z.string().min(1),
});
export type CheckDef = z.infer<typeof CheckDefSchema>;

/** `.nh/index/runs/<runId>.json` 검수 영수증(파생물). */
export const ReceiptSchema = z.object({
  runId: z.string().min(1),
  ts: z.string(),
  scope: z.record(z.string(), z.unknown()),
  indexHash: z.string(),
  cells: z.array(CoverageCellSchema),
  findings: z.array(FindingSchema),
  questionIds: z.array(z.string()).default([]),
  state: z.enum(['완전', '완료(누락 있음)', '미완']),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

// ───────────────────────── 질문(Question, Bundle) ─────────────────────────

export const QUESTION_KINDS = [
  'payoff-plan', 'stale-thread', 'timing', 'identity', 'fact-status', 'relation-reading',
  'flashback', 'gap', 'order-anchor', 'missing-setting', 'intent', 'classify',
] as const;
export const QuestionKindSchema = z.enum(QUESTION_KINDS);
export type QuestionKind = z.infer<typeof QuestionKindSchema>;

export const QuestionStatusSchema = z.enum(['open', 'answered', 'deferred', 'dismissed']);
export type QuestionStatus = z.infer<typeof QuestionStatusSchema>;

export const QuestionTargetSchema = z.union([
  z.object({ entity: z.string().min(1) }),
  z.object({ locator: LocatorSchema }),
  z.object({ work: z.literal(true) }),
]);
export type QuestionTarget = z.infer<typeof QuestionTargetSchema>;

export const BasisRefSchema = z.object({ doc: DocIdSchema, quote: z.string() });
export type BasisRef = z.infer<typeof BasisRefSchema>;

/** question-loop §1.1 추천 객체. */
export const RecommendationSchema = z.object({
  item: z.string().optional(),
  scope: z.enum(['work', 'target']).optional(),
  window: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).optional(),
  value: z.number().optional(),
  unit: z.enum(['화', '회', '%', '자', '배']).optional(),
  /** 한국어 한두 문장(설계 문서의 rationale). */
  reason: z.string().min(1),
  confidence: z.enum(['high', 'medium', 'low']),
  basis: z.array(BasisRefSchema).default([]),
  basisHash: z.string().optional(),
  status: z.enum(['draft', 'confirmed', 'edited', 'superseded']).default('draft'),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

/** 작품 기준값 키(question-loop §1.1). */
export const WORK_SETTING_KEYS = [
  'staleGap', 'resurfaceGap', 'deferCap', 'softTargetMargin', 'tensionWindow',
  'lengthBand', 'expositionChars', 'unregisteredMentions', 'approxWidening',
] as const;
export const WorkSettingKeySchema = z.enum(WORK_SETTING_KEYS);
export type WorkSettingKey = z.infer<typeof WorkSettingKeySchema>;

/** 묶은 '진행 기준' 질문(kind timing)의 기준값 한 줄: 추천, 재확인이면 지금 확인값, 답했으면 기록한 값. */
export const TimingRowSchema = z.object({
  key: WorkSettingKeySchema,
  recommendation: RecommendationSchema,
  /** 이미 확인된 값(근거가 바뀌어 다시 묻는 경우). */
  confirmedValue: z.number().optional(),
  /** 작가가 정한 값과 그 setting 결정. 모든 줄이 정해지면 질문이 답함이 된다. */
  decided: z.object({ value: z.number(), decisionId: z.string() }).optional(),
});
export type TimingRow = z.infer<typeof TimingRowSchema>;

export const ReflectedToSchema = z.object({
  doc: DocIdSchema,
  quote: z.string(),
  anchor: z.string().optional(),
});
export type ReflectedTo = z.infer<typeof ReflectedToSchema>;

export const QuestionSchema = z.object({
  id: z.string().min(1),
  kind: QuestionKindSchema,
  target: QuestionTargetSchema,
  question: z.string().min(1),
  options: z.array(z.string()),
  reason: z.string(),
  raisedBy: z.string().min(1),
  status: QuestionStatusSchema,
  answer: z.object({ text: z.string(), choice: z.number().int().positive().optional(), value: z.unknown().optional() }).nullable().optional(),
  reflectedTo: z.array(ReflectedToSchema).default([]),
  decisionId: z.string().nullable().optional(),
  recommendation: RecommendationSchema.optional(),
  /** 묶은 '진행 기준' 질문(kind timing)의 기준값 표. */
  settingRows: z.array(TimingRowSchema).optional(),
  // core 내부 보조 필드(계약 밖, question-loop §2)
  evidence: z.array(LocatorSchema).default([]),
  displayNo: z.number().int().positive().optional(),
  dedupKey: z.string().optional(),
  evidenceSet: z.array(z.string()).optional(),
  deferCount: z.number().int().nonnegative().optional(),
  resurfaceAt: z.number().int().positive().optional(),
  answerForm: z.enum(['choice', 'free-text']).optional(),
  closedBy: z.enum(['user', 'evidence-removed']).optional(),
  createdAt: z.string().optional(),
  // 질문 레인 보조 필드(question-loop §2 우선순위·§2.1 의존·§3.4 반영 상태)
  /** 우선순위 입력: ① 답에 따라 오류·확정 차단이 바뀜 ② 답 대기로 skipped된 check 수 ③ 열린 의심 수. */
  priority: z.object({
    impact: z.boolean().optional(),
    skipped: z.number().int().nonnegative().optional(),
    suspects: z.number().int().nonnegative().optional(),
  }).optional(),
  /** 선행 질문 id(그 답이 이 질문의 필요 여부·선택지를 바꿈). */
  dependsOn: z.array(z.string()).optional(),
  /** 다른 check id들이 같은 질문을 냈으면 합친 목록(raisedBy 포함). */
  raisedByAll: z.array(z.string()).optional(),
  answeredAt: z.string().optional(),
  deferredAt: z.string().optional(),
  closedAt: z.string().optional(),
  /** 답의 문서 반영 상태. */
  reflection: z.enum(['미반영', '반영됨', 'Docs에 반영 대기', '기록만', '재확인 필요']).optional(),
  /** gdocs 반영 대기 중인 편집 계획. */
  reflectionPending: z.object({
    doc: z.string(),
    anchorText: z.string().optional(),
    insertText: z.string(),
    requiredRevisionId: z.string().optional(),
    namedRange: z.string().optional(),
    /** 계획을 만든 판본 본문의 normSha(반영 뒤 nh가 넣은 줄만 늘었는지 확인할 때 쓴다). */
    baseNormSha: z.string().optional(),
  }).optional(),
});
export type Question = z.infer<typeof QuestionSchema>;

export const BUNDLE_CRITERIA = [
  'same-evidence', 'same-entity', 'same-axis', 'same-scene', 'impact', 'dependency-chain', 'same-setting',
  'fallback-dependency', 'fallback-entity', 'fallback-single',
] as const;
export const BundleCriterionSchema = z.enum(BUNDLE_CRITERIA);
export type BundleCriterion = z.infer<typeof BundleCriterionSchema>;

export const BundleSchema = z.object({
  id: z.string().min(1),
  questionIds: z.array(z.string().min(1)).min(1),
  criterion: BundleCriterionSchema,
  reason: z.string().min(1),
  chosenBy: z.enum(['model', 'fallback']).optional(),
  turnRef: z.string().optional(),
  order: z.number().int().nonnegative().optional(),
});
export type Bundle = z.infer<typeof BundleSchema>;

/** `.nh/questions.json` */
export const QuestionsFileSchema = z.object({
  version: z.literal(1),
  questions: z.array(QuestionSchema),
  bundles: z.array(BundleSchema),
});
export type QuestionsFile = z.infer<typeof QuestionsFileSchema>;

// ───────────────────────── 작품 기준값(WorkSettings) ─────────────────────────


/** 기준값 키별 단위(question-loop §1.1). 추천 검증의 unit 대조에 쓴다. */
export const WORK_SETTING_UNITS: Record<WorkSettingKey, NonNullable<Recommendation['unit']>> = {
  staleGap: '화',
  resurfaceGap: '화',
  deferCap: '회',
  softTargetMargin: '화',
  tensionWindow: '화',
  lengthBand: '%',
  expositionChars: '자',
  unregisteredMentions: '회',
  approxWidening: '배',
};

export const WorkSettingValueSchema = z.object({
  /** 값이 없으면 그 값에 기대는 셀은 skipped(answer-pending). core는 기본값을 채우지 않는다. */
  value: z.number().optional(),
  status: z.enum(['draft', 'confirmed']),
  recommendation: RecommendationSchema.optional(),
  decisionId: z.string().optional(),
});
export type WorkSettingValue = z.infer<typeof WorkSettingValueSchema>;

export const WorkSettingsSchema = z.object(
  Object.fromEntries(WORK_SETTING_KEYS.map((k) => [k, WorkSettingValueSchema.optional()])) as Record<
    WorkSettingKey,
    z.ZodOptional<typeof WorkSettingValueSchema>
  >,
);
export type WorkSettings = z.infer<typeof WorkSettingsSchema>;

// ───────────────────────── 색인(Index) ─────────────────────────

export const IndexedObservationSchema = z.object({
  observation: ObservationSchema,
  /** 이 관찰의 상태를 정한 마지막 결정. */
  decisionId: z.string().optional(),
  /** 근거 문서가 관찰 이후 바뀌었는지(미확정 관찰이면 stale, 확정이면 status=recheck). */
  stale: z.boolean(),
});
export type IndexedObservation = z.infer<typeof IndexedObservationSchema>;

/** `.nh/index/current.json`: 관찰 + 결정을 합친 현재 색인(재생성 가능). */
export const CurrentIndexSchema = z.object({
  version: z.literal(1),
  builtAt: z.string(),
  policyVersion: z.string(),
  /** 정렬된 (doc id, version) 쌍과 결정 수로 만든 해시. 렌더러·검사의 입력 버전. */
  indexHash: z.string(),
  docVersions: z.record(z.string(), z.string()),
  observations: z.array(ObservationSchema),
  meta: z.record(z.string(), z.object({ decisionId: z.string().optional(), stale: z.boolean() })),
  counts: z.object({
    candidate: z.number().int(),
    confirmed: z.number().int(),
    rejected: z.number().int(),
    recheck: z.number().int(),
  }),
});
export type CurrentIndex = z.infer<typeof CurrentIndexSchema>;

// ───────────────────────── 뷰 모델(ViewModel) ─────────────────────────
// docs/design/mockups/sample-index.json 모양의 상위 집합 + 근거·상태·커버리지·질문·순서.

export const VMStatusSchema = z.enum(['candidate', 'confirmed', 'rejected', 'recheck']);

export const ViewModelSchema = z.object({
  project: z.object({
    title: z.string(),
    updatedAt: z.string(),
    mode: z.enum(['local-git', 'local-plain', 'gdocs']).optional(),
    indexHash: z.string().optional(),
    /** 독자용 내보내기면 공개 범위 마지막 화. 작가용이면 없음. */
    revealedThrough: z.number().int().positive().optional(),
    /** 설정 항목(관찰) 상태별 수 + 등록된 대상(엔티티) 수. nh_status와 같은 값(작가용만). */
    counts: z.object({
      confirmed: z.number().int(),
      candidate: z.number().int(),
      recheck: z.number().int(),
      entities: z.number().int(),
    }).optional(),
    /**
     * 마지막 검수 실행 상태(.nh/index/findings.json·coverage.json). 없으면 '검수 전'.
     * '오래됨' = 두 파일의 runId·indexHash가 서로 또는 지금 색인과 다르거나 파일이 깨짐(결과를 보여 주지 않는다).
     */
    review: z.object({
      state: z.enum(['완전', '완료(누락 있음)', '미완', '오래됨']),
      scope: z.object({ mode: z.string(), target: z.string().optional(), label: z.string().optional() }),
      runId: z.string().optional(),
      indexHash: z.string().optional(),
      ts: z.string().optional(),
    }).optional(),
  }),
  entities: z.array(z.object({
    id: z.string(),
    type: EntityTypeSchema,
    name: z.string(),
    aliases: z.array(z.string()),
    summary: z.string().optional(),
    status: VMStatusSchema,
    faction: z.string().optional(),
    firstChapter: z.number().int().positive().optional(),
    evidence: z.array(LocatorSchema).default([]),
  })),
  relations: z.array(z.object({
    id: z.string(),
    from: z.string(),
    to: z.string(),
    label: z.string(),
    kind: z.string(),
    validFrom: z.number().int().positive().nullable().optional(),
    validTo: z.number().int().positive().nullable().optional(),
    directed: z.boolean(),
    status: VMStatusSchema,
    evidence: z.array(LocatorSchema).default([]),
  })),
  events: z.array(z.object({
    id: z.string(),
    title: z.string(),
    storyLabel: z.string().optional(),
    phase: z.string().optional(),
    chapter: z.number().int().positive().optional(),
    participants: z.array(z.string()),
    location: z.string().optional(),
    summary: z.string().optional(),
    causes: z.array(z.string()).default([]),
    status: VMStatusSchema.optional(),
    /** 작가가 회상(또는 꿈)으로 정한 장면. 작중 순서로 놓는다. */
    flashback: z.boolean().optional(),
    evidence: z.array(LocatorSchema).default([]),
  })),
  order: z.array(z.object({
    id: z.string(),
    a: z.string(),
    b: z.string(),
    relation: OrderRelationSchema,
    gap: GapSchema.optional(),
    label: z.string().optional(),
    source: LocatorSchema,
    status: VMStatusSchema,
  })),
  arcs: z.array(z.object({
    id: z.string(),
    title: z.string(),
    chapters: z.array(z.number().int().positive()),
    goal: z.string().optional(),
  })),
  chapters: z.array(z.object({
    no: z.number().int().positive(),
    title: z.string().optional(),
    arc: z.string().optional(),
    pov: z.string().optional(),
    goal: z.string().optional(),
    conflict: z.string().optional(),
    turn: z.string().optional(),
    result: z.string().optional(),
    hook: z.string().optional(),
    tension: z.number().int().min(1).max(5).optional(),
    characters: z.array(z.string()).default([]),
    reveals: z.array(z.string()).default([]),
    wordCount: z.number().int().nonnegative().optional(),
    /** 이 화의 등록된 원고 문서 id(지금 읽을 수 있는 것만, 작가용만). 비어 있으면 원고가 아직 없는 계획 화. */
    docs: z.array(z.string()).optional(),
  })),
  promises: z.array(z.object({
    id: z.string(),
    title: z.string(),
    planted: z.number().int().positive().optional(),
    payoff: z.number().int().positive().nullable().optional(),
    state: PromiseStateSchema,
    plan: z.string().optional(),
    softTarget: SoftTargetSchema.optional(),
    status: VMStatusSchema.optional(),
  })),
  questions: z.array(QuestionSchema),
  bundles: z.array(BundleSchema).default([]),
  issues: z.array(FindingSchema),
  coverage: z.array(CoverageCellSchema),
  baselines: z.array(z.object({
    key: WorkSettingKeySchema,
    name: z.string(),
    value: z.number().optional(),
    unit: z.string(),
    status: z.enum(['draft', 'confirmed']),
    rationale: z.string().optional(),
  })),
});
export type ViewModel = z.infer<typeof ViewModelSchema>;

// ───────────────────────── 작품 설정(.nh/config.json) ─────────────────────────

export const WorkspaceModeSchema = z.enum(['local-git', 'local-plain', 'gdocs']);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const HistoryKindSchema = z.enum(['git', 'snapshot']);
export type HistoryKind = z.infer<typeof HistoryKindSchema>;

export const WorkspaceConfigSchema = z.object({
  version: z.literal(1),
  title: z.string().min(1),
  mode: WorkspaceModeSchema,
  history: HistoryKindSchema,
  gdocs: z.object({ homeDocId: z.string().min(1) }).optional(),
  createdAt: z.string(),
});
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

/** 정책(검증 규칙) 버전. 확정 basis에 묶인다. 규칙을 바꾸면 올린다. */
export const POLICY_VERSION = 'nh-policy-1';
