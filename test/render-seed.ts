/**
 * 렌더 레인 테스트용 작품: 달의 성 픽스처 + 원문 그대로 인용한 관찰 + (선택) 검수 결과·질문함.
 * checks/questions 레인 출력이 없을 때도 렌더러를 끝까지 돌려 보려고 손으로 만든다.
 */
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { scanSources } from '../src/core/sources.js';
import { ingestObservations } from '../src/core/observe.js';
import { confirmObservations } from '../src/core/ledger.js';
import { computeIndex } from '../src/core/index-build.js';
import { writeJson } from '../src/core/fsx.js';
import { saveQuestions } from '../src/core/questions-file.js';
import type { CoverageCell, Finding, Locator, Question } from '../src/core/types.js';
import { REVIEW_RESULT_PATHS } from '../src/render/view-model.js';
import { copyFixture } from './helpers.js';

const M1 = '원고/1화.md';
const M2 = '원고/2화.md';
const M3 = '원고/3화.md';
const M4 = '원고/4화.md';
const M5 = '원고/5화.md';

/** 5화에만 나오는 비밀(독자용 3화 내보내기에 없어야 함). */
export const LATER_SECRETS = [
  '자객들이 왕도의 문장을 달고 있었다는군.',
  '누군가 왕실 안에서 아가씨를 노리고 있다.',
  '왕실 안의 배신자',
  '마르텐', // 4화 첫 등장
  '세아를 지키다 죽는다', // 설정집 요약(3화 사건) → 2화 내보내기에서 빠져야 함
];

export const OBSERVATIONS: unknown[] = [
  { id: 'CHAR-sea', axis: 'entity', entityType: 'character', name: '이세아', aliases: ['세아', '아가씨'], summary: '몰락한 달 왕조의 마지막 핏줄.',
    evidence: [{ doc: M1, quote: '어머니의 기일이었다.' }, { doc: '설정집/인물/이세아.md', quote: '몰락한 달 왕조의 마지막 핏줄.' }] },
  { id: 'CHAR-doyun', axis: 'entity', entityType: 'character', name: '강도윤', aliases: ['도윤', '단장'], summary: '은월기사단 단장.',
    evidence: [{ doc: M1, quote: '"물러나십시오, 아가씨."' }] },
  { id: 'CHAR-rian', axis: 'entity', entityType: 'character', name: '리안', aliases: [], evidence: [{ doc: M2, quote: '리안은 횃불도 없이 기사단 숙소의 뒷계단을 내려갔다.' }] },
  { id: 'CHAR-hajun', axis: 'entity', entityType: 'character', name: '하준', aliases: ['스승님'], summary: '은월기사단 고참 기사. 3화 은하 항구 습격 때 세아를 지키다 죽는다.',
    evidence: [{ doc: M2, quote: '서고에서 돌아온 리안에게 하준이 낮은 목소리로 말했다.' }, { doc: '설정집/인물/하준.md', quote: '3화 은하 항구 습격 때 세아를 지키다 죽는다.' }] },
  { id: 'CHAR-kael', axis: 'entity', entityType: 'character', name: '카엘', aliases: ['검은 늑대', '단장'], evidence: [{ doc: M3, quote: '용병단을 이끄는 사내는 카엘이라고 했다.' }] },
  { id: 'CHAR-marten', axis: 'entity', entityType: 'character', name: '마르텐', aliases: [], evidence: [{ doc: M4, quote: '요새 사령관 마르텐은 백발이 성성한 노인이었다.' }] },
  { id: 'FAC-silver', axis: 'entity', entityType: 'faction', name: '은월기사단', aliases: ['기사단'], evidence: [{ doc: M1, quote: '은월기사단의 푸른 망토가 세아의 앞을 가로막았다.' }] },
  { id: 'FAC-wolf', axis: 'entity', entityType: 'faction', name: '흑랑 용병단', aliases: ['용병단'], evidence: [{ doc: M3, quote: '그날 밤, 일행은 부두 끝 술집에서 흑랑 용병단을 만났다.' }] },
  { id: 'LOC-harbor', axis: 'entity', entityType: 'place', name: '은하 항구', aliases: [], evidence: [{ doc: M3, quote: '축제 사흘째 밤, 은하 항구는 등불로 가득했다.' }] },
  { id: 'LOC-fort', axis: 'entity', entityType: 'place', name: '서리 요새', aliases: [], evidence: [{ doc: M4, quote: '서리 요새는 산허리를 깎아 만든 회색 성채였다.' }] },
  { id: 'RULE-moon', axis: 'entity', entityType: 'rule', name: '달빛 각인', aliases: ['각인'], evidence: [{ doc: '설정집/세계 규칙/달빛 각인.md', quote: '각인은 달빛 아래에서만 깨어난다.' }, { doc: M1, quote: '창으로 스며든 달빛이 손등에 닿자, 은색 문양이 천천히 떠올랐다.' }] },
  { id: 'ITEM-key', axis: 'entity', entityType: 'item', name: '은빛 열쇠', aliases: ['열쇠'], evidence: [{ doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }] },

  { id: 'REL-guard', axis: 'relation', a: '강도윤', b: '이세아', type: '호위 기사', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M1, quote: '"물러나십시오, 아가씨."' }] },
  { id: 'REL-master', axis: 'relation', a: '리안', b: '하준', type: '제자와 스승', directed: false, symmetricRule: 'symmetric', validTo: 'EV-death', evidence: [{ doc: M2, quote: '서고에서 돌아온 리안에게 하준이 낮은 목소리로 말했다.' }] },
  { id: 'REL-contract', axis: 'relation', a: '카엘', b: '강도윤', type: '고용 계약', directed: false, symmetricRule: 'symmetric', validFrom: 'EV-festival', evidence: [{ doc: M3, quote: '"값은 기사단이 치르겠다. 대신 아가씨의 일은 아무에게도 말하지 마라."' }] },
  { id: 'REL-doyun-silver', axis: 'relation', a: '강도윤', b: '은월기사단', type: '소속', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M1, quote: '은월기사단의 푸른 망토가 세아의 앞을 가로막았다.' }] },
  { id: 'REL-kael-wolf', axis: 'relation', a: '카엘', b: '흑랑 용병단', type: '단장', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M3, quote: '용병단을 이끄는 사내는 카엘이라고 했다.' }] },
  { id: 'REL-key-owner', axis: 'relation', a: '이세아', b: '은빛 열쇠', type: '소유', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }] },
  { id: 'REL-rule-sea', axis: 'relation', a: '달빛 각인', b: '이세아', type: '적용 대상', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M1, quote: '창으로 스며든 달빛이 손등에 닿자, 은색 문양이 천천히 떠올랐다.' }] },
  { id: 'REL-fort-silver', axis: 'relation', a: '은월기사단', b: '서리 요새', type: '지킴', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M4, quote: '서리 요새는 산허리를 깎아 만든 회색 성채였다.' }] },
  { id: 'REL-marten-secret', axis: 'relation', a: '마르텐', b: '이세아', type: '왕실 안의 배신자', directed: true, symmetricRule: 'asymmetric', evidence: [{ doc: M5, quote: '누군가 왕실 안에서 아가씨를 노리고 있다.' }] },

  { id: 'EV-attack', axis: 'event', label: '북쪽 탑 습격', participants: ['이세아', '강도윤'], chapter: 1, evidence: [{ doc: M1, quote: '얼굴을 천으로 가린 자객이었다.' }] },
  { id: 'EV-password', axis: 'event', label: '비밀 서고 잠입', participants: ['리안'], chapter: 2, evidence: [{ doc: M2, quote: '리안은 문 앞에서 숨을 고른 뒤 암호를 속삭였다. "물안개." 자물쇠가 딸깍 풀렸다.' }] },
  { id: 'EV-festival', axis: 'event', label: '축제 사흘째 밤', participants: ['이세아', '강도윤', '리안'], place: '은하 항구', chapter: 3, evidence: [{ doc: M3, quote: '축제 사흘째 밤, 은하 항구는 등불로 가득했다.' }] },
  { id: 'EV-death', axis: 'event', label: '하준의 죽음', participants: ['하준', '리안'], place: '은하 항구', chapter: 3, evidence: [{ doc: M3, quote: '하준의 숨이 멎었다.' }] },
  { id: 'EV-dawn', axis: 'event', label: '서리 요새의 새벽', participants: ['이세아'], place: '서리 요새', chapter: 4, evidence: [{ doc: M4, quote: '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.' }] },
  { id: 'EV-letter', axis: 'event', label: '왕실 안의 배신자 소식', participants: ['강도윤'], chapter: 5, note: '자객들이 왕도의 문장을 달고 있었다는군.', evidence: [{ doc: M5, quote: '"자객들이 왕도의 문장을 달고 있었다는군." 편지를 태운 사람이 말했다.' }] },

  { id: 'ORD-1', axis: 'orderConstraint', a: 'EV-attack', b: 'EV-festival', relation: 'before', expression: '이윽고', source: { doc: M3, quote: '축제 사흘째 밤, 은하 항구는 등불로 가득했다.' }, evidence: [{ doc: M3, quote: '축제 사흘째 밤, 은하 항구는 등불로 가득했다.' }] },
  { id: 'ORD-2', axis: 'orderConstraint', a: 'EV-festival', b: 'EV-death', relation: 'before', expression: '자정 무렵', source: { doc: M3, quote: '자정이 가까웠을 때였다.' }, evidence: [{ doc: M3, quote: '자정이 가까웠을 때였다.' }] },
  { id: 'ORD-3', axis: 'orderConstraint', a: 'EV-festival', b: 'EV-dawn', relation: 'before', gap: { min: 0, max: 1, unit: '일', approx: false }, expression: '다음 날 새벽', source: { doc: M4, quote: '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.' }, evidence: [{ doc: M4, quote: '다음 날 새벽, 서리 요새의 성벽 위에서 세아는 차가운 바람을 맞았다.' }] },

  { id: 'KN-reader-traitor', axis: 'knowledge', who: 'reader', fact: '강도윤은 왕실 안의 배신자가 아가씨를 노린다는 것을 안다', learnedIn: { doc: M5, quote: '누군가 왕실 안에서 아가씨를 노리고 있다.' }, revealedAt: { chapter: 5 }, evidence: [{ doc: M5, quote: '누군가 왕실 안에서 아가씨를 노리고 있다.' }] },
  { id: 'KN-reader-key', axis: 'knowledge', who: 'reader', fact: '이세아는 어머니에게서 은빛 열쇠를 받았다', learnedIn: { doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }, revealedAt: { chapter: 1 }, evidence: [{ doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }] },

  { id: 'PRM-key', axis: 'promise', label: '은빛 열쇠', state: 'active', plantedIn: { doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }, progress: [{ doc: M4, quote: '크기가 맞지 않았다.' }], evidence: [{ doc: M1, quote: '상자 안에는 편지 한 장과 손가락만 한 열쇠가 들어 있었다.' }] },
  { id: 'PRM-words', axis: 'promise', label: '하준의 마지막 말', state: 'active', plan: '2부 끝에서 리안이 힘을 빼고 검을 쥐며 스승을 넘어선다.', softTarget: { from: 8, to: 12, approx: true, source: 'author' }, plantedIn: { doc: M3, quote: '하준의 숨이 멎었다.' }, evidence: [{ doc: '줄거리/복선.md', quote: '2부 끝에서 리안이 힘을 빼고 검을 쥐며 스승을 넘어선다.' }] },

  { id: 'ARC-1', axis: 'arc', label: '1부 각성', chapters: { from: 1, to: 5 }, goal: '세아가 각인을 깨우고 서리 요새에 닿는다.', evidence: [{ doc: '줄거리/아크/1부 각성.md', quote: '세아가 각인을 깨우고 서리 요새에 닿는다.' }] },
  { id: 'CARD-1', axis: 'chapterCard', chapterNo: 1, title: '은빛 열쇠', arc: '1부 각성', pov: '이세아', goal: '어머니의 유품을 확인한다.', conflict: '각인이 깨어나자 자객이 들이닥친다.', turn: '도윤이 자객을 막고, 성을 떠나기로 한다.', result: '세아가 은빛 열쇠를 목에 건다.', hook: '탑 아래에서 누군가 길을 막고 있다.', tension: 3, evidence: [{ doc: '줄거리/화 카드/1화.md', quote: '- 목표: 어머니의 유품을 확인한다.' }] },
  { id: 'CARD-3', axis: 'chapterCard', chapterNo: 3, title: '축제의 밤', arc: '1부 각성', tension: 5, evidence: [{ doc: M3, quote: '# 3화 축제의 밤' }] },
  { id: 'CARD-5', axis: 'chapterCard', chapterNo: 5, title: '남겨진 말', arc: '1부 각성', pov: '리안', goal: '지하 서고로 내려간다.', conflict: '왕실 안에 배신자가 있다는 소식.', hook: '철문 너머의 숨소리.', tension: 4, evidence: [{ doc: '줄거리/화 카드/5화.md', quote: '- 목표: 지하 서고로 내려간다.' }] },
];

export interface Seeded {
  dir: string;
  ws: Workspace;
}

/** 작품을 만들고 관찰을 넣는다. confirm=true면 일부를 확정한다. review=true면 검수 결과·질문함도 쓴다. */
export async function seedWorkspace(opts: { review?: boolean; confirm?: boolean } = {}): Promise<Seeded> {
  const dir = await copyFixture();
  const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  const res = await ingestObservations(ws, OBSERVATIONS, 'test');
  if (res.rejected.length) throw new Error(`관찰 거부: ${JSON.stringify(res.rejected, null, 1)}`);
  if (opts.confirm) {
    await confirmObservations(ws, {
      ids: ['CHAR-sea', 'CHAR-doyun', 'REL-guard', 'EV-festival', 'EV-dawn', 'ORD-3', 'LOC-harbor', 'LOC-fort', 'FAC-silver', 'REL-doyun-silver'],
      op: 'confirm',
      approval: { via: 'cli', evidence: 'test' },
    });
  }
  if (opts.review) await writeReview(ws);
  return { dir, ws };
}

function loc(index: Awaited<ReturnType<typeof computeIndex>>, obsId: string, n = 0): Locator {
  const o = index.observations.find((x) => x.id === obsId);
  if (!o) throw new Error(`no obs ${obsId}`);
  return o.evidence[n]!;
}

/** checks·questions 레인 출력 모양 그대로 손으로 쓴다(22·23 레인 계약). */
export async function writeReview(ws: Workspace): Promise<void> {
  const index = await computeIndex(ws);
  const findings: Finding[] = [
    {
      id: 'F-travel', checkId: 'timeline.travel-time', severity: '오류', title: '하룻밤 사이에 닷새 길을 간 세아',
      why: '3화 축제 밤에 은하 항구에 있던 세아가 다음 날 새벽 서리 요새에 있어요. 설정상 말로 닷새 거리예요.',
      evidence: [loc(index, 'EV-dawn'), loc(index, 'EV-festival')], refs: ['CHAR-sea', 'EV-festival', 'EV-dawn', 'ORD-3', 'LOC-harbor', 'LOC-fort'],
      fixOptions: ['두 장면 사이에 시간 경과를 넣기', '‘다음 날 새벽’을 ‘엿새 뒤 새벽’으로', '빠른 이동 수단을 설정에 추가'],
      unit: { type: 'chapter', id: '4' }, chapter: 4,
    },
    {
      id: 'F-rule', checkId: 'rule.condition-violation', severity: '의심', baseSeverity: '오류', title: '해가 떠 있을 때 깨운 각인 <script>alert(1)</script>',
      why: '달빛 각인은 달빛 아래에서만 깨어나는데 정오에 깨웠어요.', evidence: [loc(index, 'RULE-moon')], refs: ['RULE-moon', 'CHAR-sea'],
      fixOptions: ['예외를 설정에 추가', '시간을 밤으로'], unit: { type: 'scene', id: '4-2' }, chapter: 4,
    },
  ];
  const cells: CoverageCell[] = [
    { checkId: 'timeline.travel-time', checkVersion: '1', unit: { type: 'chapter', id: '4' }, status: 'checked', result: '지적 1', inputHash: 'h1' },
    { checkId: 'timeline.travel-time', checkVersion: '1', unit: { type: 'chapter', id: '3' }, status: 'checked', result: '통과', inputHash: 'h2' },
    { checkId: 'rule.condition-violation', checkVersion: '1', unit: { type: 'scene', id: '4-2' }, status: 'checked', result: '지적 1', inputHash: 'h3' },
    { checkId: 'rule.condition-violation', checkVersion: '1', unit: { type: 'scene', id: '1-1' }, status: 'not-applicable', reason: 'no-rule-target', inputHash: 'h4' },
    { checkId: 'promise.no-payoff-plan', checkVersion: '1', unit: { type: 'entity', id: 'PRM-key' }, status: 'checked', result: '질문 1', inputHash: 'h5' },
    { checkId: 'structure.hook-presence', checkVersion: '1', unit: { type: 'chapter', id: '2' }, status: 'skipped', reason: 'needs-model-judgment', inputHash: 'h6' },
    { checkId: 'structure.hook-presence', checkVersion: '1', unit: { type: 'chapter', id: '3' }, status: 'skipped', reason: 'needs-model-judgment', inputHash: 'h7' },
    { checkId: 'style.spelling', checkVersion: '1', unit: { type: 'doc', id: '원고/1화.md' }, status: 'skipped', reason: 'tool-unavailable', inputHash: 'h8' },
  ];
  const meta = { version: 1, runId: 'R-test', ts: '2026-12-17T08:00:00.000Z', indexHash: index.indexHash, scope: { mode: 'whole' }, state: '완료(누락 있음)' };
  await writeJson(ws.abs(REVIEW_RESULT_PATHS.findings), { ...meta, findings });
  await writeJson(ws.abs(REVIEW_RESULT_PATHS.coverage), { ...meta, cells });
  const questions: Question[] = [
    {
      id: 'Q-key', kind: 'payoff-plan', target: { entity: 'PRM-key' }, question: '은빛 열쇠는 어떻게 풀 생각인가요?',
      options: ['지하 철문을 여는 열쇠', '다른 문의 열쇠', '아직 정하지 않음'], reason: '‘어떻게 풀 생각인지’가 비어 있어요.', raisedBy: 'promise.no-payoff-plan',
      status: 'open', reflectedTo: [], evidence: [loc(index, 'ITEM-key')], displayNo: 1,
      recommendation: { window: { from: 6, to: 9 }, unit: '화', reason: '아크가 5화 단위라 2부 초반에 진전을 보여 주면 좋아요.', confidence: 'medium', basis: [], status: 'draft' },
    },
    {
      id: 'Q-who', kind: 'identity', target: { entity: 'CHAR-kael' }, question: '5화의 ‘단장’은 누구인가요?', options: ['강도윤', '카엘'],
      reason: '‘단장’이 두 사람을 가리켜요.', raisedBy: 'entity.alias-collision', status: 'open', reflectedTo: [], evidence: [], displayNo: 2,
    },
  ];
  await saveQuestions(ws, { version: 1, questions, bundles: [{ id: 'B-1', questionIds: ['Q-key'], criterion: 'fallback-single', reason: '혼자 묻는 질문' }] });
}
