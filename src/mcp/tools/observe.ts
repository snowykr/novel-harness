import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildIndex } from '../../core/index-build.js';
import { ingestObservations } from '../../core/observe.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const SHAPE_HELP = [
  '공통: {axis, id?, evidence:[{doc, quote, paragraph?}], note?}. quote는 nh_source_get 본문에서 글자 그대로(앞의 [n]은 빼고 paragraph=n으로).',
  'id는 영문자로 시작하는 ASCII(예 hajunDeath, EV-3-harbor). 한글 금지. 보통은 생략(자동 부여)하고, 다른 관찰이 가리킬 사건(event)에만 직접 붙인다.',
  '사건 참조(validFrom·validTo·learnedAt·orderConstraint의 a/b)는 같은 묶음이나 이전에 제출한 event의 id만 쓴다. 사건 이름(한글)을 넣지 않는다. 인물·장소 참조(a, b, subject, from, to, participants)는 이름 그대로 쓴다.',
  'entity {entityType: character|faction|place|rule|item|term, name, aliases[], summary?, attributes?}',
  'fact {subject, predicate, value, kind: 사실|믿음|소문|추론, validFrom?, validTo?(사건 id), confidence?}',
  'relation {a, b, type, directed, symmetricRule: symmetric|asymmetric, inverseType?, validFrom?, validTo?}',
  'event {label, storyLabel?, participants[], place?, chapter?, scene?, anchor?}',
  'orderConstraint {a, b(사건 id), relation: before|after|same-time|overlaps|during, gap?{min?,max?,unit: 시간|일|주|달|년, approx}, expression?, source:{doc,quote}}',
  'knowledge {who(인물 id|reader), fact, learnedAt?(사건 id), learnedIn:{doc,quote}, revealedAt?{chapter,scene?,paragraph?}}',
  'promise {label, plantedIn:{doc,quote}, progress:[{doc,quote}], paidIn?, state: planted|active|paid|dropped|미끼, plan?, softTarget?}',
  'chapterCard {chapterNo, title?, arc?, pov?, goal?, conflict?, turn?, result?, hook?, tension?(1-5), length?, scenes[], source: plan|observed}',
  'arc {label, chapters?{from,to}, goal?, conflict?, startState?, endState?, turningPoints[]}',
  'premise {protagonist?, desire?, obstacle?, stakes?} · honorific {from, to, term, since?{chapter}} · styleSample {label?}',
  '"의도적으로 없음"은 {"none": true}, 모르면 필드를 비운다.',
].join('\n');

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_observe_submit',
    {
      title: '관찰 제출 / Submit observations',
      description:
        '원문에서 뽑은 관찰(인물·관계·사건·순서·지식·복선·화 카드 등) 묶음을 제출한다. core가 인용을 원문과 글자 그대로 대조하고, ' +
        '대조되지 않은 관찰은 거부 사유(가장 가까운 원문 포함)와 함께 돌려준다. 통과한 관찰은 미확정으로 저장된다. ' +
        `/ Submit a batch of observations; every quote is verified against source text.\n${SHAPE_HELP}`,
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
        (res.rejected.length ? `. ${res.rejected.length}건은 인용이나 형식이 맞지 않아 뺐어요.` : '.');
      return okResult(summary, { ...res, counts: idx.counts });
    }),
  );
}
