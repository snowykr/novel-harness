/**
 * 검사 카탈로그(정본: docs/design/structure-and-review-axes.md §2.2·§2.3, relative-order-gate.md §4.1).
 * 순수 데이터 — 렌더러 레인도 검사 이름(한국어)을 보이려고 이 파일을 import한다.
 */
import { CheckDefSchema, type CheckDef, type ReviewAxis, type UnitType } from '../core/types.js';

type M = CheckDef['method'];
type S = CheckDef['defaultSeverity'];

function d(id: string, axes: ReviewAxis[], unit: UnitType, method: M, title: string, defaultSeverity?: S, questionKind?: string): CheckDef {
  return CheckDefSchema.parse({
    id,
    version: '1',
    axes,
    unit,
    method,
    title,
    ...(defaultSeverity ? { defaultSeverity } : {}),
    ...(questionKind ? { questionKind } : {}),
  });
}

export const CHECK_CATALOG: CheckDef[] = [
  // source
  d('source.readable', ['source'], 'doc', '코', '문서를 끝까지 읽었는지'),
  d('source.quote-verify', ['source'], 'doc', '코', '관찰 인용이 원문에 그대로 있는지'),
  d('source.unclassified', ['source'], 'doc', '추', '어느 축인지 정하지 못한 문서', '참고', 'classify'),
  d('source.sync-conflict-copy', ['source'], 'doc', '코', '동기화 충돌 사본이 원본과 나란히 있음', undefined, 'identity'),
  d('source.name-collision', ['source'], 'doc', '코', '정규화하면 같아지는 파일 이름', '주의', 'identity'),
  d('source.canon-drift', ['source'], 'entity', '코', '설정집 문장이 확정 기록과 달라짐', '주의', 'intent'),
  // entity
  d('entity.same-name', ['entity'], 'entity', '추', '같은 이름의 다른 대상', '주의', 'identity'),
  d('entity.alias-collision', ['entity'], 'entity', '코', '별칭 하나가 둘 이상을 가리킴', '주의', 'identity'),
  d('entity.unregistered', ['entity'], 'work', '추', '원고에 자주 나오지만 설정집에 없는 대상', '참고'),
  d('entity.dangling-ref', ['entity'], 'entity', '코', '없는 대상을 가리키는 설정', '주의'),
  // character
  d('character.attribute-exclusive', ['character'], 'entity', '추', '겉모습 같은 배타값 충돌', '오류'),
  d('character.state-continuity', ['character', 'timeline'], 'entity', '추', '부상·실명·투옥 상태가 이유 없이 풀림', '주의', 'intent'),
  d('character.motivation-shift', ['character'], 'entity', '판', '동기가 계기 없이 뒤집힘', '참고', 'intent'),
  // relation
  d('relation.symmetry', ['relation'], 'pair', '코', '대칭 관계의 양쪽 기록 상충', '오류'),
  d('relation.symmetry-unclear', ['relation'], 'pair', '추', '관계 방향·대칭 해석이 갈림', undefined, 'relation-reading'),
  d('relation.exclusive-overlap', ['relation'], 'pair', '코', '배타 관계가 같은 구간에 겹침', '오류'),
  d('relation.change-unsupported', ['relation'], 'pair', '추+판', '관계 변화에 계기 장면이 없음', '주의', 'intent'),
  d('relation.ended-still-active', ['relation', 'timeline'], 'pair', '코', '끝난 관계인데 현재형 상호작용', '오류'),
  d('relation.faction-consistency', ['relation', 'faction'], 'pair', '판', '적대 세력 구성원끼리 근거 없이 협력', '참고', 'intent'),
  // faction
  d('faction.membership-conflict', ['faction', 'character'], 'entity', '코', '배타 세력에 동시에 소속', '오류', 'intent'),
  d('faction.hierarchy', ['faction'], 'entity', '코', '지휘 계통 순환·수장이 둘', '오류'),
  d('faction.stance-change-unsupported', ['faction'], 'pair', '추', '세력 간 관계가 근거 없이 바뀜', '주의', 'intent'),
  d('faction.territory-event', ['faction', 'place', 'timeline'], 'scene', '판', '적 영토에서 아군이 자유롭게 움직임', '주의', 'intent'),
  // place
  d('place.route-conflict', ['place'], 'pair', '추+코', '같은 경로의 이동 시간 기록 상충', '오류', 'intent'),
  d('place.direction', ['place'], 'entity', '코', '방위·포함 관계 모순', '오류'),
  d('place.state', ['place'], 'entity', '추', '파괴된 장소가 멀쩡히 다시 나옴', '오류', 'intent'),
  // rule
  d('rule.condition-violation', ['rule'], 'scene', '추+코', '세계 규칙의 조건 위반', '오류', 'intent'),
  d('rule.cost-missing', ['rule'], 'scene', '추', '대가가 있는 규칙을 대가 없이 씀', '주의', 'intent'),
  d('rule.application-scope', ['rule', 'character'], 'scene', '추+코', '적용 대상이 아닌 인물이 규칙을 씀', '오류'),
  d('rule.self-contradiction', ['rule'], 'entity', '추', '설정집 안의 규칙끼리 상충', '오류'),
  d('rule.institution', ['rule'], 'scene', '판', '사회 제도 위반에 대가나 반응이 없음', '주의', 'intent'),
  // item
  d('item.owner-chain', ['item'], 'entity', '추+코', '소유 이력이 끊김', '주의', 'intent'),
  d('item.duplicate-location', ['item', 'place'], 'entity', '코', '같은 물건이 같은 때 두 곳에 있음', '오류'),
  d('item.destroyed-reuse', ['item'], 'entity', '추', '파괴된 물건을 다시 씀', '오류'),
  d('item.property-violation', ['item', 'rule'], 'scene', '추+코', '물건 성질과 어긋난 반응', '오류', 'intent'),
  // structure
  d('structure.premise-gap', ['structure'], 'work', '코', '전제 4요소 중 빈 칸', '참고'),
  d('structure.arc-map', ['structure'], 'chapter', '코', '어느 아크에도 속하지 않은 화', '참고'),
  d('structure.chapter-beats', ['structure'], 'chapter', '판', '화의 목표·갈등·전환·결과', '주의'),
  d('structure.hook', ['structure'], 'chapter', '판', '다음 화로 끄는 장치', '주의'),
  d('structure.plan-vs-observed', ['structure'], 'chapter', '추', '화 카드 계획과 원고가 다름', '주의', 'intent'),
  d('structure.tension-plateau', ['structure'], 'work', '코', '긴장도 정체', '참고'),
  d('structure.length-variance', ['structure'], 'chapter', '코', '분량 편차', '참고'),
  d('structure.timing-baseline', ['structure'], 'work', '판+코', '작품 기준값 확인', undefined, 'timing'),
  // knowledge
  d('knowledge.reader-early-reveal', ['knowledge'], 'scene', '추+코', '독자 공개 화보다 앞선 노출', '오류'),
  d('knowledge.pov-leak', ['knowledge', 'structure'], 'scene', '판', '시점 인물이 모르는 정보를 서술', '주의'),
  d('knowledge.rumor-vs-fact', ['knowledge'], 'entity', '추', '사실인지 소문인지 갈림', undefined, 'fact-status'),
  d('knowledge.learn-source-missing', ['knowledge'], 'entity', '추', '아는 사실에 습득 장면이 없음', '주의', 'intent'),
  d('knowledge.relearn', ['knowledge'], 'scene', '추', '이미 아는 것을 처음 알게 된 듯 반응', '주의'),
  d('knowledge.export-leak', ['knowledge'], 'work', '코', '독자용 내보내기에 공개 범위 밖 정보', '오류'),
  // promise
  d('promise.no-payoff-plan', ['promise'], 'entity', '코', '복선을 풀 계획이 없음', undefined, 'payoff-plan'),
  d('promise.stale-thread', ['promise'], 'entity', '코', '오래 언급되지 않은 복선', undefined, 'stale-thread'),
  d('promise.soft-target-passed', ['promise'], 'entity', '코', '회수 계획 시점이 지남', '참고', 'payoff-plan'),
  d('promise.over-payoff', ['promise'], 'entity', '코', '회수된 복선을 다시 회수', '참고'),
  d('promise.paid-unplanted', ['promise'], 'scene', '추', '심은 곳 없이 회수됨', '주의', 'intent'),
  d('promise.partial-payoff', ['promise'], 'entity', '코', '복선이 일부만 풀림', '참고'),
  // term
  d('term.spelling-variant', ['term'], 'scene', '코', '용어 표기 변형', '참고', 'intent'),
  d('term.honorific-allowed', ['term', 'relation'], 'pair', '추+코', '허용 목록 밖의 호칭', '주의'),
  d('term.honorific-change', ['term', 'relation'], 'pair', '추+코', '관계 변화 없이 바뀐 호칭', undefined, 'intent'),
  d('term.speech-level', ['term', 'character'], 'entity', '추', '말투 등급 이탈', '주의', 'intent'),
  d('term.undefined', ['term'], 'scene', '판', '고유 용어가 설명 없이 처음 나옴', '참고'),
  // style
  d('style.metrics', ['style'], 'chapter', '코', '문장 길이·대사 비율 같은 문체 지표', '참고'),
  d('style.exposition-block', ['style'], 'scene', '코', '설명 문단이 길게 이어짐', '참고'),
  d('style.banned-phrase', ['style'], 'chapter', '코', '피하고 싶은 표현', '참고'),
  d('style.guide', ['style'], 'chapter', '판', '문체 가이드 준수', '참고'),
  d('style.spelling', ['style'], 'chapter', '판', '맞춤법·띄어쓰기', '참고'),
  // timeline (relative-order-gate §4.1)
  d('timeline.order-cycle', ['timeline'], 'work', '코', '작중 순서 순환', '오류'),
  d('timeline.gap-stn', ['timeline'], 'work', '코', '사건 간격끼리 모순', '오류'),
  d('timeline.approx-tension', ['timeline'], 'pair', '코', '대략 간격끼리 긴장', undefined, 'gap'),
  d('timeline.travel-time', ['timeline', 'place'], 'scene', '추+코', '이동 시간보다 짧은 간격', '오류', 'missing-setting'),
  d('timeline.co-presence', ['timeline', 'character', 'place'], 'entity', '코', '같은 때 두 곳에 있는 인물', '오류'),
  d('timeline.rule-cooldown', ['timeline', 'rule'], 'scene', '추+코', '규칙 재사용 주기 위반', '오류'),
  d('timeline.process-duration', ['timeline', 'rule', 'character'], 'scene', '추+코', '치유·수련 같은 과정 기간 위반', '오류'),
  d('timeline.age-lifespan', ['timeline', 'character'], 'entity', '추+코', '나이·수명 모순', '오류'),
  d('timeline.causal-prereq', ['timeline'], 'scene', '추+코', '선행 조건보다 앞선 사건', '오류', 'missing-setting'),
  d('timeline.death-then-act', ['timeline', 'character'], 'entity', '추+코', '죽은 뒤에 행동함', '오류'),
  d('timeline.knowledge-before-use', ['timeline', 'knowledge'], 'scene', '추+코', '알기 전에 그 정보를 씀', '오류'),
  d('timeline.flashback-marker', ['timeline'], 'scene', '코', '회상 표지 없는 순서 역전', undefined, 'flashback'),
  d('timeline.anchor-unresolved', ['timeline'], 'scene', '추', '기준 사건이 불명확한 시간 표현', undefined, 'order-anchor'),
];

export const CHECK_BY_ID: Map<string, CheckDef> = new Map(CHECK_CATALOG.map((c) => [c.id, c]));

/** skipped 사유 코드 → 작가에게 보이는 문구와 해결 안내(structure-and-review-axes §3.1 + 이 레인의 추가 코드). */
export const SKIP_REASON_LABELS: Record<string, { label: string; fix: string }> = {
  unreadable: { label: '문서를 열 수 없거나 잘렸어요', fix: '파일·권한을 확인한 뒤 "이어서 검수"라고 말해 주세요' },
  'no-permission': { label: '열 권한이 없어요(Docs)', fix: '문서 공유 권한을 요청해 주세요' },
  'answer-pending': { label: '작가 답변 대기', fix: '질문함의 관련 질문에 답해 주세요' },
  'missing-input': { label: '비교할 설정이나 기록이 없어요', fix: '설정집에 해당 내용을 적거나 관찰을 추출해 주세요' },
  budget: { label: '이번에는 분량 한도 때문에 못 봤어요', fix: '"이어서 검수"라고 말해 주세요' },
  'upstream-failed': { label: '앞 단계(추출·인용 대조·순서 계산)가 실패했어요', fix: '다시 추출하거나 앞 단계 지적을 먼저 정리해 주세요' },
  'needs-model-judgment': { label: 'AI가 원문을 읽고 판단해야 하는 칸인데 아직 판단하지 않았어요', fix: '"이어서 검수"라고 말하면 AI가 원문을 읽고 판단해요' },
  'recheck-pending': { label: '근거 문서가 바뀌어 재확인 대기', fix: '바뀐 설정을 다시 확인(확정)해 주세요' },
};

/**
 * 판(모델 판단) 검사의 판단 기준. 판단 과제(nh_judgment_tasks)에 그대로 실려 모델이 읽는다.
 * - question: 칸마다 답할 물음
 * - pass / finding / askAuthor: 통과·지적·작가 질문으로 낼 조건
 * 판단 지적은 확정 근거끼리의 충돌이 아니므로 등급이 `주의`를 넘지 않는다(JUDGMENT_SEVERITY_CAP).
 */
export interface JudgmentRubric {
  question: string;
  pass: string;
  finding: string;
  askAuthor?: string;
}

export const JUDGMENT_RUBRICS: Record<string, JudgmentRubric> = {
  'structure.chapter-beats': {
    question: '이 화에 목표·갈등·전환·결과가 원고에서 드러나는가?',
    pass: '네 요소가 모두 보인다. 각 요소를 보여 주는 문장을 인용한다.',
    finding: '하나 이상이 빠지거나 흐리다. 빠진 요소를 why에 적고, 그 요소가 있어야 할 자리의 문장을 인용한다.',
    askAuthor: '화 카드(계획)와 원고가 달라 어느 쪽이 의도인지 모를 때.',
  },
  'structure.hook': {
    question: '화 끝(마지막 문단들)에 다음 화로 끄는 장치(풀리지 않은 물음·위기·반전·예고)가 있는가?',
    pass: '장치가 있다. 그 문장을 인용한다.',
    finding: '이야기가 닫힌 채 끝나 다음 화로 끄는 힘이 없다. 마지막 문장을 인용한다.',
    askAuthor: '일부러 닫은 결말(아크 끝 등)인지 알 수 없을 때.',
  },
  'knowledge.pov-leak': {
    question: '시점 인물이 아직 알 수 없는 정보(다른 인물의 속마음, 자리에 없던 일, 나중에 알게 될 사실)를 서술이 시점 인물의 앎처럼 드러내는가?',
    pass: '시점 인물이 보고 듣고 아는 범위 안에서만 서술한다. 대표 문장 하나를 인용한다.',
    finding: '시점 밖 정보가 새어 나온다. 새어 나온 문장을 인용하고 왜 시점 인물이 알 수 없는지 적는다.',
    askAuthor: '전지적 서술로 바꾼 의도인지 알 수 없을 때.',
  },
  'character.motivation-shift': {
    question: '이 인물의 동기(원하는 것·두려움·목표)가 원고에서 계기 장면 없이 뒤집히는가?',
    pass: '동기가 유지되거나, 바뀌는 곳에 계기 장면이 있다. 동기를 보여 주는 문장을 인용한다.',
    finding: '계기 없이 반대로 행동하거나 동기가 바뀐다. 기록된 동기 문장과 어긋나는 원고 문장을 함께 인용한다.',
    askAuthor: '숨은 계기(뒤에서 밝힐 반전)일 수 있을 때.',
  },
  'term.undefined': {
    question: '이 장면에서 처음 나오는 고유 용어가 독자가 뜻을 짐작할 단서(설명·문맥) 없이 쓰이는가?',
    pass: '처음 나올 때 설명이나 문맥 단서가 있다. 그 문장을 인용한다.',
    finding: '단서 없이 쓰인다. 용어가 처음 나오는 문장을 인용한다.',
  },
  'relation.faction-consistency': {
    question: '적대 세력에 속한 두 인물이 근거(배신·밀약·개인 사정) 없이 협력하는가?',
    pass: '협력에 근거가 있거나 협력하지 않는다. 근거 문장을 인용한다.',
    finding: '근거 없이 협력한다. 협력 장면 문장을 인용한다.',
    askAuthor: '숨은 관계일 수 있을 때.',
  },
  'faction.territory-event': {
    question: '적 세력이 다스리는 곳에서 아군이 아무 제약·위험 없이 움직이는가?',
    pass: '제약·위험·변장 같은 대응이 보인다. 그 문장을 인용한다.',
    finding: '아무 제약 없이 움직인다. 그 장면 문장을 인용한다.',
  },
  'rule.institution': {
    question: '사회 제도(법·신분·계급)를 어긴 행동에 대가나 주변 반응이 없는가?',
    pass: '대가나 반응이 있다. 그 문장을 인용한다.',
    finding: '대가도 반응도 없다. 위반 장면 문장을 인용한다.',
  },
  'style.guide': {
    question: '이 화가 문체 가이드(지키고 싶은 문체·피하고 싶은 표현)를 따르는가?',
    pass: '따른다. 가이드에 맞는 대표 문장을 인용한다.',
    finding: '어긋난다. 어긋난 문장을 인용하고 가이드의 어느 항목인지 적는다.',
  },
  'style.spelling': {
    question: '이 화에 맞춤법·띄어쓰기 오류로 보이는 곳이 있는가? 대사의 입말·의도한 사투리·작품 고유 용어는 오류가 아니다.',
    pass: '끝까지 읽었고 오류가 없다. 아무 문장 하나를 인용한다.',
    finding: '오류마다 findings 한 항목: 틀린 곳이 든 원문 문장을 글자 그대로 인용하고, suggestion에 고친 표기, why에 어떤 규칙인지 적는다. 확신이 없으면 넣지 않는다.',
  },
};
