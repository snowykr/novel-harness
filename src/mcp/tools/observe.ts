import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildIndex } from '../../core/index-build.js';
import { ingestObservations } from '../../core/observe.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const SHAPE_HELP = [
  '공통: {axis, id?, evidence:[{doc, quote, paragraph?}], note?}. quote는 nh_source_get 본문에서 글자 그대로(앞의 [n]은 빼고 paragraph=n으로).',
  'id는 영문자로 시작하는 ASCII. 한글 금지. 보통은 생략(자동 부여)하고, 다른 관찰이 가리킬 사건(event)에만 직접 붙인다. 사건 id는 nh_extract_plan이 준 맡은 묶음의 eventIdPrefix를 앞에 붙인다(예 c03-hajunDeath, s1-founding). 다른 사건이 이미 쓰는 id는 거부되니 접두어를 붙여 새 id로 낸다. id가 다르면 라벨이 같아도 다른 사건이다.',
  '등장 요소 이름은 nh_roster의 기준 이름을 글자 그대로 쓴다. 이름이나 별칭이 기존 등장 요소의 이름·별칭과 같으면 그쪽에 합쳐지고(accepted[].canonicalName), 둘 이상과 겹치면 따로 받고 warnings로 알린다.',
  '사건 참조(validFrom·validTo·learnedAt·orderConstraint의 a/b)는 같은 묶음이나 이전에 제출한 event의 id만 쓴다. 사건 이름(한글)을 넣지 않는다. 인물·장소 참조(a, b, subject, from, to, participants)는 이름 그대로 쓴다.',
  'entity {entityType: character|faction|place|rule|item|term, name, aliases[], summary?, attributes?}',
  'fact {subject, predicate, value, kind: 사실|믿음|소문|추론, validFrom?, validTo?(사건 id), confidence?}',
  'relation {a, b, type, directed, symmetricRule: symmetric|asymmetric, inverseType?, validFrom?, validTo?}',
  'event {label, storyLabel?, participants[], place?, chapter?, scene?, anchor?}',
  'orderConstraint {a, b(사건 id), relation: before|after|same-time|overlaps|during, gap?{min?,max?,unit: 시간|일|주|달|년, approx}, expression?, source:{doc,quote}}',
  'knowledge {who(인물 id|reader), fact, learnedAt?(사건 id), learnedIn:{doc,quote}, revealedAt?{chapter,scene?,paragraph?}}',
  'promise {label, plantedIn:{doc,quote}, progress:[{doc,quote}], paidIn?, state: planted|active|paid|dropped|미끼, plan?, softTarget?}: plantedIn·progress·paidIn은 원고 문장(몇 화인지가 여기서 정해진다). 줄거리/복선 문서 문장은 evidence와 plan에.',
  'chapterCard {chapterNo, title?, arc?, pov?, goal?, conflict?, turn?, result?, hook?, tension?(1-5), length?, scenes[], source: plan|observed}',
  'arc {label, chapters?{from,to}, goal?, conflict?, startState?, endState?, turningPoints[]}',
  'premise {protagonist?, desire?, obstacle?, stakes?} · styleSample {label?}',
  'honorific {from, to, term, since?{chapter}}: 설정집의 허용 호칭(근거=설정집)과 원고에서 실제로 부른 곳(근거=원고, 화마다 처음 부른 문장 하나, 같은 호칭이 여러 화면 화마다)을 따로 낸다. 근거 인용에 term이 들어 있어야 한다.',
  '"의도적으로 없음"은 {"none": true}, 모르면 필드를 비운다.',
].join('\n');

/** 검사가 읽는 fact 관례. 이 모양이 아니면 해당 검사가 사실을 못 읽어 "못 본 칸"이나 엉뚱한 질문이 된다. */
const FACT_VOCAB = [
  'fact 관례(검사가 이 모양만 읽는다. subject·predicate를 아래 글자 그대로):',
  '- 이동 시간: subject=출발 장소, predicate="이동:<도착 장소>", value="말로 닷새"(수단+기간). 방위: predicate="방위:<다른 장소>". 포함: predicate="포함".',
  '- 생사·파괴: subject=인물·장소·물건, predicate="상태", value="사망"/"파괴", validFrom=그 사건 id. 회상 장면: subject=사건 id, predicate="회상".',
  '- 세계 규칙·물건 조건: subject=규칙 이름, predicate="조건:<항목>", value=필요한 값(예 조건:빛=달빛). "예외"(없으면 "(없음)"), "대가", "적용 대상", "주기".',
  '  규칙·물건을 쓰는 사건은 participants에 그 규칙·물건 이름을 넣고, 사건 사실 subject=사건 id, predicate=<항목>(예 "빛"), value=그 장면의 값(예 "햇살"). 조건 값과 같은 말 체계의 짧은 단어로.',
  '  쓴 뒤 대가가 드러나면(같은 장면이든 그 뒤 문단이든): subject=그 사용 사건 id, predicate="대가", value=드러난 대가(예 "손끝의 한기"), 근거=대가가 나오는 원고 문장.',
  '- 지식 사용: subject=그 정보를 쓰는 사건 id, predicate="사용 지식", value=knowledge.fact와 글자까지 같은 문장. 이미 아는 사실: subject=인물, predicate="앎", validFrom=사건 id.',
  '- 인과: subject=결과 사건 id, predicate="선행 조건", value=선행 사건 id.',
  '- 표기: subject=바른 표기, predicate="틀린 표기", value=틀린 표기. 말투: subject=말하는 인물, predicate="말투:<듣는 인물>", value=존댓말|반말. 피할 표현: predicate="금지 표현".',
  '- 인물: "나이", "혈통", "소속"(value=세력), "수장", "상관", "소유자", "동기", "원하는 것", "두려워하는 것". 시간에 따라 바뀌면 validFrom/validTo.',
].join('\n');

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_observe_submit',
    {
      title: '관찰 제출 / Submit observations',
      description:
        '원문에서 뽑은 관찰(인물·관계·사건·순서·지식·복선·화 카드 등) 묶음을 제출한다. core가 인용을 원문과 글자 그대로 대조하고, ' +
        '대조되지 않은 관찰은 거부 사유(가장 가까운 원문 포함)와 함께 돌려준다. 통과한 관찰은 미확정으로 저장된다. ' +
        `/ Submit a batch of observations; every quote is verified against source text.\n${SHAPE_HELP}\n${FACT_VOCAB}`,
      inputSchema: {
        workspace: workspaceArg,
        extractedBy: z.string().min(1).describe('추출한 모델·에이전트 이름 / Extractor id'),
        observations: z.array(z.record(z.string(), z.unknown())).min(1).max(500).describe('관찰 목록 / Observation inputs'),
      },
    },
    guarded(async ({ workspace, extractedBy, observations }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const res = await ingestObservations(ws, observations, extractedBy);
      const idx = await buildIndex(ws);
      const merged = res.accepted.filter((a) => a.merged).length;
      const summary =
        `관찰 ${observations.length}건 중 ${res.accepted.length}건을 미확정으로 저장했어요` +
        (merged ? `(기존과 합침 ${merged}건)` : '') +
        (res.rejected.length ? `. ${res.rejected.length}건은 인용이나 형식이 맞지 않아 뺐어요.` : '.') +
        (res.warnings.length ? ` 확인할 것 ${res.warnings.length}건이 있어요.` : '');
      return okResult(summary, { ...res, counts: idx.counts });
    }),
  );
}
