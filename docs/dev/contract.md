# 개발자 안내: core 계약과 레인 확장

> 대상: checks·순서 게이트·질문 레인, 렌더링·시각화 레인, 플러그인·스킬·훅 레인.
> 정본 설계는 `docs/design/*.md`다. 이 문서는 코드가 어디에 있고 어떻게 붙이는지만 적는다.

## 1. 계약 = `src/core/types.ts`

모든 레인이 공유하는 데이터 모양은 `src/core/types.ts`의 zod 스키마와 그 `z.infer` 타입뿐이다. 다른 파일에 같은 모양을 다시 정의하지 않는다. 필드를 바꾸면 이 파일, 소비자, 이 문서를 함께 고친다.

| 이름 | 무엇 | 저장 위치 |
|---|---|---|
| `Locator` | 근거 위치 `{doc, version, chapter?, scene?, paragraph?, charStart, charEnd, quote, normSha}`. 오프셋은 정규화 텍스트(BOM 제거·LF·NFC) 기준. `version`은 로컬 문서 normSha 또는 gdocs revisionId, `normSha`는 인용문의 sha256 | 관찰·결정·지적 안 |
| `EvidenceInput` | 에이전트가 내는 근거 `{doc, quote, paragraph?}`. core가 대조해 `Locator`로 바꾼다 | 입력 전용 |
| `SourceDoc` / `SourceDocMeta` / `SourceRegistry` | 원문(본문 포함) / 등록 정보(본문 제외) | `.nh/index/sources.json` |
| `Observation` (12축 판별 유니언: `entity` `fact` `relation` `event` `orderConstraint` `knowledge` `promise` `chapterCard` `arc` `premise` `honorific` `styleSample`) | 인용 대조를 통과한 관찰. 공통 `{id, axis, evidence[], status, extractedBy, extractedAt, note?}` | `.nh/observations.json` (`ObservationStore`, 보존 대상) |
| `ObservationInput` | 같은 12축이지만 위치 필드가 `EvidenceInput`, `id`는 선택 | `nh_observe_submit` 입력 |
| `Decision` / `Approval` / `UserEvidence` | 승인 원장 한 줄 `{id: D-0001…, ts, op, targets[], payload?, basis{docVersions, policyVersion}, approval, supersedes?}`. `approval = {via, observation?, requestedApprovalMode?, evidence}`: `via`는 관찰한 증거만(작가 발화가 턴 기록과 대조되면 `hook-turn` + `observation: observed` + `evidence.userEvidence[{channel, turnRef, at, quote, sha256}]`, 아무 증거가 없을 때만 `mcp-approval` + `requested-not-observed`). 도구의 `approval_mode`는 `requestedApprovalMode`일 뿐 증거가 아니다(MCP 서버는 호스트 승인 창이 떴는지 볼 수 없다). 만들기는 `toolApproval(tool, userEvidence, extra)`(`src/core/ledger.ts`), 대조는 `turnEvidence(ws, quotes, since)`(`src/hooks/turns.ts`) | `.nh/decisions.jsonl`(추가만) |
| `CurrentIndex` | 관찰 + 결정 = 현재 상태(`candidate/confirmed/rejected/recheck`), `stale`, `indexHash` | `.nh/index/current.json`(재생성 가능) |
| `CheckDef` / `Finding` / `CoverageCell` / `Receipt` | 검사 카탈로그 항목 / 지적 / 커버리지 셀 / 검수 영수증 | `.nh/index/findings.json`·`coverage.json`·`runs/<runId>.json`(모두 파생물) |
| `Question` / `Bundle` / `QuestionsFile` | 질문(12 kind) / 묶음 / 질문함 | `.nh/questions.json` |
| `Recommendation` / `WorkSettings` / `TimingRow` | 추천 객체 / 작품 기준값 9개(고정 기본값 없음) / 묶은 '진행 기준' 질문(kind timing 하나)의 추천 표 한 줄(`Question.settingRows`, 정한 줄은 `decided`). 답은 기준값마다 `setting` 결정 1건 | 확정값은 `setting` 결정, 초안은 `.nh/settings-drafts.json`(읽기는 `loadWorkSettings`) |
| `ViewModel` | 렌더러 입력. 목업 `sample-index.json`의 상위 집합 + `coverage`·`questions`·`bundles`·`order`·근거. `project.counts`는 nh_status와 같은 설정 항목(관찰) 확정/미확정/재확인 수 + 등록된 대상(엔티티) 수(`settingCounts`·`settingCountsLine`, `src/core/status.ts`) | 렌더러가 생성 |
| `WorkspaceConfig` | `{version, title, mode, history, gdocs?, createdAt}` | `.nh/config.json` |
| `POLICY_VERSION` | 확정 basis에 묶이는 정책 버전. 검증 규칙을 바꾸면 올린다 | — |

보존 대상과 파생물(`src/core/workspace.ts`의 `NH_PATHS`·`DURABLE_STATE_PATHS`):

| 구분 | 경로 | 기록 |
|---|---|---|
| 보존 대상(다시 만들 수 없음) | `.nh/config.json` `.nh/.gitignore` `.nh/decisions.jsonl` `.nh/observations.json` `.nh/questions.json` `.nh/settings-drafts.json` `.nh/turns/turns.jsonl` `.nh/receipts/judgments.json` | 이력 작업(`applyWithHistory`)이 바뀐 것을 그 기록에 함께 담고, Stop 훅(`checkpointTurn`)이 턴마다 남은 변경을 `state` 기록(제목 '작업 기록 저장', 트레일러 `Nh-Op: state`) 하나로 남긴다. 바뀐 게 없으면 기록하지 않는다. Git이면 지정 경로 커밋, 스냅샷이면 manifest |
| 파생물(Git 제외) | `.nh/index/`(sources·current·findings·coverage·`runs/<runId>.json`) `.nh/cache/` `.nh/lock` `.nh/s/` `.nh/unsaved.json` | 기록하지 않는다. `index/`를 지워도 `nh scan` + `computeIndex`(관찰 + 원장)로 다시 만든다. 검수 실행 영수증은 색인으로 다시 돌리면 같은 결과라 파생물이다 |

작가용 이력 목록(`listHistory`)은 `state` 기록을 빼고 보여 준다(되돌릴 작품 문서가 없다). 되돌리기는 `.nh/` 상태를 덮어쓰지 않는다.

상태 결정 규칙(`src/core/index-build.ts`): 원장의 마지막 결정이 상태를 정한다(`confirm·revise·keep`→confirmed, `reject·withdraw`→rejected). 확정의 basis 문서 version이 지금과 다르면 `recheck`. 단 `reflect` 결정(nh_reflect가 작가 승인으로 문서에 적음, `payload.previousVersions` → `basis.docVersions`)으로만 이어진 판본 이동은 바뀐 것으로 보지 않는다(`harnessVersionChain`, 외부 변경 감지·`staleDocs`도 같음). 미확정 관찰의 근거 문서가 바뀌면 `stale=true`.

## 2. 모듈 지도

```
src/
├── cli.ts                  nh 명령(init·status·scan·confirm·history·mcp·hook·--version)
├── version.ts              빌드 때 package.json 버전 주입
├── core/
│   ├── types.ts            계약
│   ├── index.ts            공개 진입점(레인은 여기서 import)
│   ├── errors.ts           NhError(code + 한국어 메시지)
│   ├── hash.ts             rawSha·normSha·normalizeText·quoteSha·stableHash
│   ├── paths.ts            '/' 상대경로 ↔ OS 경로, NFC doc id(W-01·W-02)
│   ├── fsx.ts              원자적 쓰기(임시본→fsync→rename, EPERM/EBUSY 재시도), BOM·EOL·NFD 보존, 한 줄 추가, .nh/lock
│   ├── workspace.ts        init/open/discover, 폴더 레이아웃, NH_PATHS, applyWithHistory(미보존 기록)
│   ├── sources.ts          로컬 스캔, 화 번호 감지, gdocs 본문 등록, readSource/currentVersion
│   ├── locator.ts          문단·장면 분할, verifyQuote(정확 일치만 통과, 퍼지는 closest 보고), chunkParagraphs(toParagraph에서 멈춤 가능)
│   ├── observe.ts          관찰 수집: 형식 검증 → 모든 위치 대조 → 축+키 중복 합치기(등장 요소는 별칭까지, 사건은 id) → 저장, loadRoster
│   ├── extract-plan.ts     추출 작업 계획(글자 수 예산으로 묶음·wave·화 경계 잇기)
│   ├── ledger.ts           원장 읽기·접기, recordDecision, confirmObservations(basis 대조)
│   ├── index-build.ts      현재 색인 계산·저장
│   ├── external.ts         마지막 확정 manifest 대 지금 문서(외부 변경 감지)
│   ├── status.ts           작품 요약
│   ├── questions-file.ts   .nh/questions.json 읽기·쓰기
│   └── history/            store.ts(계약) · git.ts(GitStore) · snapshot.ts(SnapshotStore) · index.ts(미리보기·되돌리기·체크포인트)
├── mcp/
│   ├── server.ts           stdio 서버, TOOL_REGISTRARS를 차례로 등록
│   ├── context.ts          ToolContext, workspaceArg, okResult/errorResult/guarded
│   └── tools/*.ts          도구 파일마다 register(server, ctx)
└── hooks/index.ts          훅 디스패처(HOOK_HANDLERS, fail-open)
```

질문 레인(`src/questions/`, 정본 `question-loop.md`): `raise.ts`(`raiseQuestions(ws, drafts)`·`expireQuestions(ws)`, dedup·재질문·만료, 둘 다 작품 락을 직접 잡으니 락 안에서 부르지 않는다) · `settings.ts`(`loadWorkSettings`·`isDraft`·`capSeverityForDraft`, 시점 추천·검증) · `timing.ts`(기준값 확인 질문) · `bundle.ts`(묶음 G1–G7, 한국어 번호 질문) · `answer.ts`(답 기록, 보류·기각) · `reflect.ts`(미리보기·반영·앵커 찾기·gdocs 편집 계획). 도구는 `src/mcp/tools/questions.ts`.

빌드: `npm run build` → `plugin/dist/nh.mjs` 한 파일(esbuild, 의존성 전부 포함, 런타임 의존은 `node:` 내장 모듈만). `plugin/dist/`는 커밋하지 않는다.

추출(`novel-organize`): `nh_extract_plan`(`src/mcp/tools/extract.ts` → `buildExtractPlan`/순수 `planExtraction`, 읽기 전용·자동 승인)이 문서 개수가 아니라 일의 양으로 묶음을 나눈다(기준은 아래 "하위 에이전트 나누기"). 같은 입력이면 같은 계획이다. 입력 `docs`가 없으면 관찰이 지금 판본을 하나도 가리키지 않는 문서(추출한 적 없으면 전부, 아이디어 메모는 직접 고를 때만). `waves`는 순서대로, 한 wave 안의 묶음만 동시에(`maxParallel` 기본 6, 최대 8): 인물표(`roster`, 경로나 위쪽 제목이 인물·세력·장소·용어인 설정 구간: entity·호칭과 그 구간의 fact·relation) → 설정(`settings`)·줄거리(`plan`) → 원고(`manuscript`, 화 순서로 이어진 범위, 끼어들기 없음, 범위마다 `family` `flow`·`cast` 두 묶음이 같은 wave). 큰 문서는 가장 높은 제목 → 장면 → 문단 순으로 자르고, 작은 문서는 순서대로 예산까지 채운다. 묶음 `{unitId, kind, family?, axes, focus?, ranges[{doc, fromParagraph, toParagraph, chapter?, context?}], chars, eventIdPrefix?, chapters?}`의 `axes` 밖 관찰은 내지 않고, 원고 묶음은 `focus`가 두 family가 나눠 내는 축(fact)의 몫을 적는다. `eventIdPrefix`는 사건(event)을 내는 묶음에만 있다. 원고 문서에 화 번호가 없으면 `# 3화` 같은 제목 줄로 화를 나눈다. `stitches[{after, before, chapters?, units, eventIdPrefixes, chars, group}]`는 flow 묶음 경계마다 앞 묶음 끝·다음 묶음 처음(문단 2개 이상, 약 400자)이고 묶음 사이 `orderConstraint`만 낸다. 잇기는 글자 수(약 6000자)로 `group`을 나눠 group 하나 = 서브에이전트 하나로 원고 wave 뒤에 돈다. `summary {units, agents, waves, perWave[], stitchAgents, totalChars}`가 띄울 서브에이전트 총수와 차례별 수다(`perWave`는 `waves` 순서 뒤에 잇기 차례). `nh_roster`는 저장된 등장 요소의 기준 이름 `{name, entityType, aliases}`(상태 무관)다.

수집 규칙(`ingestObservations`): 등장 요소는 같은 종류에서 들어온 이름이 기존 이름·별칭과 같거나 들어온 별칭이 기존 이름과 같으면(NFC·대소문자·앞뒤 공백 무시) 기존 항목에 합친다(별칭 합집합, 근거 합침, `accepted[].canonicalName`). 별칭끼리만 같은 것(‘단장’ 같은 직함)은 합치지 않고, 둘 이상과 겹치면 따로 받고 `warnings[{index, message}]`로 알린다. id를 붙인 사건은 id가 정체다: 같은 id·같은 라벨·화면 합치고, 다른 사건이 쓰는 id는 묶음 접두어(`eventIdPrefix`, 예 `c03-hajunDeath`)를 붙이라는 사유로 거부한다(id를 몰래 바꾸지 않는다). id가 다르면 라벨이 같아도 다른 사건이다.

### 하위 에이전트 나누기

추출 계획(`src/core/extract-plan.ts`)과 판단 묶음(`src/checks/judgment-tasks.ts`)이 같은 기준을 쓴다. 목표는 에이전트 수를 줄이는 것도 문서마다 하나씩 늘리는 것도 아니라, 일의 양과 축에 맞는 수와 범위다. 스킬(`novel-organize`·`novel-review`·`novel-gdocs`)의 "## 하위 에이전트 나누기"가 이 계획을 그대로 띄우라고 지시한다.

- 묶음 = (문단 범위) × (축 묶음). 크기는 파일이 아니라 일의 양(NFC 글자 수)으로 정한다. 종류별 예산 `DEFAULT_BUDGETS`(인물표·설정·줄거리·원고 각 약 6000자), 원고는 추가로 묶음당 최대 3화(`MAX_CHAPTERS_PER_UNIT`). 예산을 넘는 화는 장면 경계에서 이어진 하위 구간으로 나뉘고 접두어는 `c07`, `c07a`처럼 겹치지 않는다. `budgetChars`를 주면 모든 종류의 예산을 그 값으로 바꾼다.
- 원고 범위 하나는 두 축 묶음이 같은 범위를 나눠 읽는다. (A) `flow` 흐름: event·orderConstraint·knowledge·promise(심기·진행·회수)·chapterCard·relation(시작·끝 validFrom/validTo)·상태가 바뀌는 fact(생사·소유·위치). (B) `cast` 인물·표현: entity(인물표에 없는 새 이름만)·honorific(실제로 부른 곳)·styleSample·속성 fact(외모·나이·말투·능력 쓰는 모습·용어 쓰임). 사건 id는 A만 만든다(범위별 접두어 `c03`). B는 사건 id를 전혀 쓰지 않는다(validFrom·validTo 없는 사실만, 사건에 매인 상태 변화는 A 몫). 그래서 B는 A의 결과를 기다릴 필요가 없고 같은 wave에서 함께 돈다. B가 사건 id를 읽어 쓰게 하는 방식(A 뒤 wave에서 `nh_observations`로 조회)은 wave를 하나 늘리고 이름 어긋남만 늘려 택하지 않았다.
- 설정 묶음이 3000자(`SETTINGS_SPLIT_CHARS`)를 넘고 제목 힌트 갈래가 둘 이상(세계 규칙·연표·문체…)이면 축이 아니라 제목 묶음으로 다시 나눈다(갈래가 바뀌는 제목에서 끊고 3000자 예산으로 묶음). 인물·세력·장소·용어 구간은 이미 인물표 묶음으로 빠져 있다.
- 아래 한계: 에이전트를 아끼려고 예산보다 많이 담지 않는다. 대신 800자(`MIN_UNIT_CHARS`)보다 작은 묶음은 만들지 않는다: 작은 문서는 순서대로 모아 담고, 그래도 남은 작은 묶음은 앞(안 되면 뒤) 이웃에 붙인다(붙인 결과가 예산 + 800자 안이고 3화 한도를 지킬 때만). 그 종류의 글 전체가 작으면(예 설정 383자) 그대로 한 묶음이다.
- 위 한계: 한 차례(wave)에 `maxParallel`(기본 6, 최대 8)개까지. 더 많으면 차례를 늘린다. `summary.agents`(총수)·`summary.perWave`(차례별 수)를 그대로 띄운다.
- 판단 패스(`listJudgmentTasks`의 `groups`): 대기 칸을 화 범위로 묶는다(최대 3화 `JUDGMENT_GROUP_CHAPTERS`, 읽을 원문 약 6000자 `JUDGMENT_GROUP_CHARS`, 겹치는 문단은 한 번만 셈, 묶음당 과제 최대 24개). 맞춤법(`style.spelling`)은 같은 기준의 따로 묶음이고, 화가 없는 칸(인물·쌍)은 읽을 글이 겹치는 것끼리 묶는다(새로 읽을 글이 없으면 예산을 넘어도 같은 묶음). 묶음 `{group, kind, label, chapters?, count, chars, wave}`, 과제마다 `group`, 목록에 `agents`·`waves`·`maxParallel`. 묶음 하나 = 서브에이전트 하나, wave 순서로. 책 전체를 한 에이전트에, 칸마다 한 에이전트에 맡기지 않는다.
- 달의 성 기준값(테스트로 고정): 추출은 인물표 1(1469자)·설정 1(383자)·줄거리 1(1532자)·원고 2구간(1~3화 3918자, 4~5화 2534자)×2 = 7묶음 + 잇기 1 = 8개, 4차례 `[1, 2, 4, 1]`. 합친 7문서판도 원고 묶음이 같다. 5000자 30화 원고는 30구간×2 = 60묶음 + 잇기 6 = 66개, 6개씩 11차례. 판단 패스(대기 22칸)는 1~3화 10 · 4~5화 7 · 1~3화 맞춤법 3 · 4~5화 맞춤법 2 = 4묶음 1차례.

## 3. MCP 도구 추가하기

1. `src/mcp/tools/<이름>.ts`를 만든다.

```ts
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool('nh_check_run', {
    title: '검수 실행 / Run checks',
    description: '한국어 설명. / English description.',
    inputSchema: { workspace: workspaceArg, chapter: z.number().int().positive().optional() },
    annotations: { readOnlyHint: true },
  }, guarded(async ({ workspace, chapter }) => {
    const ws = await ctx.resolveWorkspace(workspace);
    // … core 함수 호출 …
    return okResult('작가에게 보일 한국어 요약 한 줄', { /* JSON 데이터 */ });
  }));
}
```

2. `src/mcp/tools/index.ts`의 `TOOL_REGISTRARS`에 한 줄 추가한다.
3. 쓰기 도구면 `plugin/.mcp.json`의 `tools.<이름>.approval_mode`를 `"prompt"`로 둔다(기본은 `approve`, 읽기 전용용). `nh_reflect`·`nh_answer`·`nh_question_dismiss`·`nh_reflect_ack`는 prompt로 선언돼 있다. prompt는 요청일 뿐이라(작가가 전체 접근이면 창이 안 뜬다) 원장에 쓰는 도구는 작가 발화 원문(`userQuote`)을 받아 `turnEvidence` → `toolApproval`로 승인을 기록한다.
4. 규칙: 설명은 한국어+영어, 입력은 zod, 모든 도구가 `workspace`(선택)를 받는다. 오류는 `NhError`(한국어 메시지)로 던지면 `guarded`가 도구 오류로 바꾼다. stdout에는 아무것도 직접 쓰지 않는다(stdio JSON-RPC 전용).

## 4. 검사(checks) 추가하기

- 카탈로그 항목은 `CheckDef`(`id`, `version`, `axes`, `unit`, `method`, `defaultSeverity?`, `questionKind?`, `title`)로 정의한다. id는 `structure-and-review-axes.md`·`relative-order-gate.md`의 것을 그대로 쓴다.
- 입력은 `computeIndex(ws)`/`buildIndex(ws)`의 `CurrentIndex`(상태가 반영된 관찰)와 `readSource`로 읽은 원문이다. 판정 결과는 `Finding`, 칸은 `CoverageCell`(`inputHash`는 `stableHash`로), 실행 단위는 `Receipt`로 `.nh/index/runs/`에 쓴다(`writeJson`, 파생물).
- 질문은 `QuestionDraft`로 만들어 질문 레인의 `raiseQuestions(ws, drafts)`(중복 합치기·재질문 정책 포함, 스스로 작품 락을 잡으므로 락 밖에서)로 넣는다.
- 작가 답·작품 기준값 확정은 `recordDecision(ws, {op: 'answer' | 'setting', targets, payload, docVersions, approval, title})`. `docVersions`가 지금 문서와 다르면 core가 거부한다. 작가 문서에 되돌려 쓸 때는 `readAuthorFile` → 수정 → `writeAuthorFile`(BOM·CRLF·NFD 보존)을 `applyWithHistory` 안에서 한다.
- 근거 문장 확인은 반드시 `verifyQuote` → `makeLocator`. 퍼지 결과(`fuzzy-only`)는 통과가 아니다.
- 구현 위치: 카탈로그 `src/checks/catalog.ts`(`CHECK_CATALOG`·`CHECK_BY_ID`·`SKIP_REASON_LABELS`), 축별 구현 `src/checks/<축>.ts`가 `CheckSpec {id, evaluate(ctx) → CellOutcome[]}` 배열을 내보낸다. 새 검사는 카탈로그 항목 + 구현을 함께 넣고 `src/checks/engine.ts`의 `CHECK_SPECS`에 묶는다(`assertRegistry`가 1:1을 확인). 셀 결과는 `util.ts`의 `checked`/`skipped`/`na`, 등급은 `severityFor`(모두 확정이면 기본 등급, 후보가 끼면 의심, recheck면 `skipped(recheck-pending)`), 셀 입력은 `deps`(관찰은 `obsDeps`)로 넘기면 엔진이 `inputHash`를 만든다. 판(모델 판단) 검사는 `judgmentCheck(id, units)`로 만들고 판단 기준을 `catalog.ts`의 `JUDGMENT_RUBRICS`에 넣는다. 영수증(`.nh/receipts/judgments.json`, 보존 대상, `nh_judgment_submit`)이 지금 칸 입력과 맞지 않으면 `skipped(needs-model-judgment)`이다. 판단 과제는 `src/checks/judgment-tasks.ts`의 `listJudgmentTasks(ctx, {checkId?, chapters?})`(`nh_judgment_tasks`): 영수증 없는 칸마다 `{checkId, title, unit, unitLabel, chapter?, rubric, read[{doc, fromParagraph?, toParagraph?, why}], context[], severityCap}`와 판단 묶음 `groups`("하위 에이전트 나누기"), 과제마다 `group`, 제출 형식 `JUDGMENT_OUTPUT_SCHEMA`. 제출 인용은 전부 `verifyQuote`를 통과해야 하고 하나라도 틀리면 전체를 거절한다(인용 없으면 지적 없음). 한 칸 지적 여러 건은 `findings[{evidence, why, suggestion?, severity?}]`(영수증 `items`), `suggestion`은 `fixOptions`가 된다. 판단 지적 등급은 `capJudgmentSeverity`로 `주의`를 넘지 않는다. `style.spelling`도 판 검사다(외부 맞춤법 검사기 없음, `tool-unavailable` 사유 없음).
- 상대 순서 계산은 `src/order/`(`OrderGate`: 기본망·순환·STN·템플릿 T1~T7)이고, `src/checks/timeline.ts`가 13개 `timeline.*` 칸으로 옮긴다. 게이트가 읽는 사실 관례(이동 `이동:<도착>`, 주기 `주기`, 과정 `…기간`, 사망 `상태`+validFrom, 선행 `선행 조건`, 지식 사용 `사용 지식`, 회상 `회상`, 기준 미상 `기준 미상`)는 `src/order/gate.ts` 주석에 있다. 작가가 회상으로 정한 장면(`회상` 사실 또는 회상 질문 답)은 `src/order/flashback.ts`의 `planFlashbacks`가 서술 흐름으로 이어 붙인 제약을 빼고 등장인물 사망 앞에 놓는다. 게이트와 뷰 모델(`events[].flashback`, `order`)이 같은 계획을 쓴다.
- 실행은 `runChecks(ws, {scope})`(범위 whole·chapter·axis·entity). 결과: `.nh/index/findings.json` `{version, runId, ts, indexHash, scope, state, findings}`, `.nh/index/coverage.json` `{…, cells}`(부분 실행은 같은 검사·단위 칸만 교체), `.nh/index/runs/<runId>.json`(`Receipt`). 질문은 `raiseQuestions`(질문 레인, 락 밖)로 넣고 끝에 `expireQuestions`를 한 번 부른다. 도구는 `src/mcp/tools/check.ts`(`nh_check`·`nh_findings`·`nh_coverage`·`nh_judgment_tasks`·`nh_judgment_submit`, 작가 문서·원장을 쓰지 않아 자동 승인). `nh_check` 요약의 `judgmentPending{count, byCheck, next}`가 판단 패스(과제 → 판단 → 제출 → 다시 검사)를 에이전트에게 알린다. 미확정 후보가 refs에 끼어 `의심`으로 남은 지적은 `src/checks/blocked.ts`(`blockedByUnconfirmed`)가 영향 큰 순으로 모아 `nh_observations`가 먼저 보여 준다(`blockedFindings`, `items[].unblocks`).

## 5. 렌더러 추가하기

- 렌더러는 `ViewModel` 하나만 입력으로 받는 순수 함수로 만든다(`(vm: ViewModel) => string`). 원문·원장을 직접 읽지 않는다.
- 뷰 모델 생성기는 `CurrentIndex` + 영수증 + 질문함에서 `ViewModel`을 만들고 `ViewModelSchema.parse`로 검증한다. 독자용 내보내기는 직렬화 전에 `revealedThrough`까지 자른다.
- 생성물은 `검수/` 아래(`REVIEW_DIR`)에 `atomicWrite`로 쓴다. 파일명은 W-05 규칙으로 만든다.
- `src/render/` 구성: `view-model.ts`(생성기 `buildViewModel`·순수 `viewModelFromInputs`·독자용 `cutToReveal`), `derive.ts`(그래프 배치·상대 순서 Kahn 층·히트맵·검사하지 않음 묶음), `svg.ts`(인라인 SVG), `mermaid.ts`, `report.ts`, `dashboard.ts` + `dashboard.template.html`(esbuild `loader: {'.html': 'text'}`, vitest는 같은 변환 플러그인), `visualize.ts`(Codex `$visualize` 조각), `index.ts`(파일 쓰기). 도구는 `src/mcp/tools/render.ts`(`nh_render`·`nh_view`·`nh_export_reader`·`nh_visualize`, 모두 `검수/`에만 쓰므로 자동 승인).
- 그림은 줄여서 맞추지 않는다(실제 화면에서 글자 10px 이상). 대시보드는 넓은 화면(1000, 관계도 880)·좁은 화면(640)용 SVG를 둘 다 넣고 CSS 너비 조건으로 하나만 보이며(`responsive`), 작중 상대 순서는 칸 최소 너비(`TIMELINE_MIN_COL_W`)로 실제 크기 SVG + 가로 스크롤 + 왼쪽에 붙는 인물 이름 칸으로 그린다. visualize(736/1024)는 같은 타임라인을 `timelinePages`로 쪽을 나눠 쌓고, 채팅 Mermaid는 사건이 12개를 넘으면 이어진 단계를 묶음 노드로 요약한다(노드 ≤12·간선 ≤15).
- 등급 개수는 `summaryCounts`/`summaryCountsLine` 하나로 대시보드 칩·리포트 머리줄·대화 요약에 똑같이 쓴다(의심은 있을 때만).
- 조사가 앞 낱말에 따라 바뀌는 문구(이/가·은/는·을/를·과/와·으로/로)는 `src/core/josa.ts`의 `josa`/`withJosa`로 만든다. '이(가)' 같은 짝 표기는 한글로 끝나지 않을 때만 나온다.
- 검수 결과 입력은 `.nh/index/findings.json`·`coverage.json`(checks 레인 형식, 감싼 객체나 배열). 없으면 빈 목록이고 `ViewModel.project.review`가 없어 화면에 '검수 전'으로 나온다. ‘전부 통과’는 `review.state === '완전'`이고 지적·질문이 0일 때만.

## 6. 훅 추가하기

- `src/hooks/index.ts`의 `HOOK_HANDLERS['<event>']`에 처리기를 넣는다. 이벤트 이름은 kebab-case(`session-start`, `user-prompt-submit`, `pre-tool-use`, `subagent-stop`, `stop`).
- 처리기는 stdin JSON 객체를 받고 JSON 객체를 돌려준다. 예외는 fail-open(`{}` + stderr 한 줄)으로 처리된다. 체크포인트는 `checkpoint(ws, title, paths)`(바뀐 `.nh/` 보존 상태를 함께 담음), 턴 끝 기록은 `checkpointTurn(ws)`(작가 파일 + `state`).
- 기본 처리기는 `src/hooks/handlers.ts`(SessionStart·UserPromptSubmit·PreToolUse·Stop), 쓰기 가드 휴리스틱은 `src/hooks/guard.ts`, 작가 입력 턴 기록은 `src/hooks/turns.ts`(`readTurns(ws)`). 작품 등록 전 입력은 OS 임시 폴더 `novel-harness-pending-turns/<폴더 실제 경로 sha256 앞 16자>.jsonl`(0600, 최근 20개·24시간)에 보류됐다가 `nh_init`·`nh init`이 `flushPendingTurns`로 `.nh/turns/turns.jsonl`에 옮긴다.
- 질문 창: 스킬은 작가에게 묻거나 고르게 할 때 호스트 질문 창 도구(Codex 앱 `request_user_input_async` `{questions:[{title, options?}]}`, 추천을 첫 선택지로, 최대 3문항)를 쓰고 없으면 채팅으로 묻는다. 앱은 `{"accepted":true}`만 돌려주고, 답은 같은 턴에 작가 메시지 `<send_user_message_question_reply>[{questionItemId, question, answer}]</send_user_message_question_reply>`로 와서 UserPromptSubmit 훅이 턴으로 기록한다(2026-12-17 실측). `recordTurn`은 `text`를 그대로 두고 블록을 풀어 `answers[{question, answer}]`(빈 답 제외)를 더하며, 풀리지 않는 블록은 원문만 남긴다(`parseQuestionReplies`). `turnEvidence`는 풀린 블록을 뺀 원문과 각 `answer`에 인용을 대조해, 고른 선택지나 직접 쓴 답(JSON 이스케이프 포함)을 그대로 넘긴 `userQuote`·`confirmQuote`를 `hook-turn` 증거로 인정한다. 블록 안 `question`은 모델이 쓴 문장이라 증거가 아니다. 건너뛰기(Skip)로 오는 모양은 아직 못 봤고 빈 답은 답 없음으로 다룬다.
- Codex는 `plugin/hooks/hooks.json`의 `mcp_tool` 훅으로 MCP 도구 `nh_hook`(`src/mcp/tools/hooks.ts`)을 부르고, 다른 호스트는 `nh hook <event>`를 부른다. 둘 다 `dispatchHook`을 쓴다. 자세한 형식과 실측은 `docs/dev/install.md`.

## 7. 지켜야 할 것

- 경로는 `node:path`와 `fromPosixRel`/`toPosixRel`만 쓴다. 저장 경로는 '/' 구분, doc id는 NFC.
- 셸 스크립트·`shell: true` 금지. 외부 프로그램은 `execFile` + 인자 배열(Git은 `GitStore` 안에서만).
- Git 커밋은 지정 경로만(`git add -A`·`git add .` 금지). 되돌리기는 새 커밋. 무관한 staged 파일은 건드리지 않는다.
- 승인 원장(`decisions.jsonl`)은 추가만 한다. 되돌리기는 작품 문서만 다루고 `.nh/` 상태(원장·설정·질문함)는 건너뛴다. 작품 문서가 없는 기록(확정만 있는 기록 등)은 되돌리기가 막힌다. `nh_restore`는 되돌린 문서에서 빠진 반영을 `미반영`으로 돌린다(`unreflectRestored`).
- 되돌리기는 기록 단위 또는 그 기록의 작품 문서 일부(`paths`, 기록에 없는 문서면 거부)다. 일부 되돌리기는 그 문서의 이전본만 쓰고 제목 `되돌리기: <제목> — <문서> 문서만`, 트레일러 `Nh-Op: restore`·`Nh-Restores`·`Nh-Restore-Paths`로 남긴다. 미리보기(`previewRestore`)는 문서별 줄 요약(`diff`)과 그 기록 뒤에 같은 문서를 또 바꾼 기록(`laterOps`, `conflicts`)을 담고, `conflicts`가 있으면 `restoreOp`는 `confirmLater` 없이 거부한다. 이력 목록은 기록마다 작품 문서(`docs`)를 보여 준다.
- 작가에게 보이는 문자열은 한국어. ID·해시·YAML을 작가 문장에 넣지 않는다.
