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
| `Decision` / `Approval` / `UserEvidence` | 승인 원장 한 줄 `{id: D-0001…, ts, op, targets[], payload?, basis{docVersions, policyVersion}, approval, supersedes?}`. `approval = {via, observation?, requestedApprovalMode?, evidence}`: `via`는 관찰한 증거만(작가 발화가 턴 기록과 대조되면 `hook-turn` + `observation: observed` + `evidence.userEvidence[{channel, turnRef, at, quote, sha256}]`, 아무 증거가 없을 때만 `mcp-approval` + `requested-not-observed`). 도구의 `approval_mode`는 `requestedApprovalMode`일 뿐 증거가 아니다(MCP 서버는 호스트 승인 창이 떴는지 볼 수 없다). 만들기는 `toolApproval(tool, userEvidence, extra)`(`src/core/ledger.ts`), 대조는 `turnEvidence(ws, quotes, since)`(`src/hooks/turns.ts`). 확정류(`confirm·revise·keep`) 결정은 대상마다 뜻 지문 `payload.fingerprints {obsId: semanticFingerprint}`를 담는다 | `.nh/decisions.jsonl`(추가만) |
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
| 파생물(Git 제외, `NH_GITIGNORE`) | `.nh/index/`(sources·current·findings·coverage·`runs/<runId>.json`) `.nh/cache/`(Google 문서 본문은 내용 해시 주소 `cache/gdocs/<normSha>.txt`) `.nh/lock` `.nh/lock.reclaim` `.nh/s/` `.nh/unsaved.json` | 기록하지 않는다. `index/`를 지워도 `nh scan` + `computeIndex`(관찰 + 원장)로 다시 만든다. 검수 실행 영수증은 색인으로 다시 돌리면 같은 결과라 파생물이다 |

작가용 이력 목록(`listHistory`)은 `state` 기록을 빼고 보여 준다(되돌릴 작품 문서가 없다). `nh_history`의 `entries[].at`은 이 컴퓨터의 현지 시각(`localStamp`, 'YYYY-MM-DD HH:mm')이고 표시와 날짜 거르기에 쓴다. 작품 등록 뒤 첫 작가 파일 체크포인트는 `Nh-Op: baseline`(제목 '작품 파일 기록 시작(N개)', `BASELINE_OP`, `CHECKPOINT_OPS`에 포함)이다. 뒤 체크포인트의 비교 기준으로만 쓰고 되돌리지 않는다(미리보기가 막는다). 되돌리기는 `.nh/` 상태와 원고(`원고/`)를 덮어쓰지 않는다(§7).

작품 락(`.nh/lock`, W-08): 락 내용에 잡을 때마다 다른 `token`이 있고, 풀 때는 token이 내 것일 때만 지운다. 낡은 락 회수는 보조 락 `.nh/lock.reclaim`(`wx`)을 잡은 채, 락 내용이 낡았다고 본 그대로이고 여전히 낡았을 때만 지운다. `scanSources`(로컬 폴더 스캔)·`putGdocsDoc`(Google 문서 등록)은 등록 정보를 고칠 때 작품 락을 직접 잡으니 락 안에서 부르지 않는다.

상태 결정 규칙(`src/core/index-build.ts`): 원장의 마지막 결정이 상태를 정한다(`confirm·revise·keep`→confirmed, `reject·withdraw`→rejected). 확정의 basis 문서 version이 지금과 다르면 `recheck`. 단 `reflect` 결정(nh_reflect가 작가 승인으로 문서에 적음, `payload.previousVersions` → `basis.docVersions`)으로만 이어진 판본 이동은 바뀐 것으로 보지 않는다(`harnessVersionChain`, 외부 변경 감지·`staleDocs`도 같음). 확정 결정의 `payload.fingerprints[id]`가 지금 관찰의 `semanticFingerprint`(`src/core/observe.ts`: id·status·추출 기록·evidence·note·summary·confidence·tensionReason을 빼고, 위치 필드는 doc·화·인용 sha만, 문자열 목록은 NFC 정렬)와 다르거나 없어도 `recheck`다. 같은 id에 다른 해석(참여자·장소·값)이 합쳐지면 다시 확정해야 하고, 지문이 없는 옛 원장의 확정은 모두 recheck로 보인다(이전 없음). 미확정 관찰의 근거 문서가 바뀌면 `stale=true`. 확정 때 근거 문서가 바뀌었으면 `basis-stale`로 멈추고, 안내는 모드에 따라 로컬은 `nh_scan`, gdocs는 바뀐 문서를 다시 읽어 `nh_source_put`으로 넘기라고 한다.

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
│   └── history/            store.ts(계약) · git.ts(GitStore) · snapshot.ts(SnapshotStore) · rollback.ts(쓰기 실패 시 이전본으로 되돌림) · index.ts(미리보기·되돌리기·체크포인트)
├── mcp/
│   ├── server.ts           stdio 서버, TOOL_REGISTRARS를 차례로 등록
│   ├── context.ts          ToolContext, workspaceArg, okResult/errorResult/guarded
│   └── tools/*.ts          도구 파일마다 register(server, ctx)
└── hooks/index.ts          훅 디스패처(HOOK_HANDLERS, fail-open)
```

질문 레인(`src/questions/`, 정본 `question-loop.md`): `raise.ts`(`raiseQuestions(ws, drafts)`·`expireQuestions(ws)`, dedup·재질문·만료, 둘 다 작품 락을 직접 잡으니 락 안에서 부르지 않는다) · `settings.ts`(`loadWorkSettings`·`isDraft`·`capSeverityForDraft`, 시점 추천·검증) · `timing.ts`(기준값 확인 질문) · `bundle.ts`(묶음 G1–G7, 한국어 번호 질문) · `answer.ts`(답 기록, 보류·기각) · `reflect.ts`(미리보기·반영·앵커 찾기·gdocs 편집 계획). 도구는 `src/mcp/tools/questions.ts`.

- 답 기록의 근거 확인: `nh_answer`는 작가에게 보여 준 위치(근거와 대상 위치)가 모두 지금 판본(또는 nh 반영으로만 이어진 판본, `harnessVersionChain`)일 때만 기록한다. 아니면 결과가 `stale`이고 아무것도 기록하지 않으며 질문을 다시 보여 줘야 한다. 진행 기준 줄은 추천 근거 인용이 지금 본문에서 다시 맞아야 한다. 회상 질문(kind `flashback`)은 선택지 번호 없이 말로만 답하면 기록하지 않고 되묻는다(`clarify`). 묻지 마·다시 열기(`nh_question_dismiss`, `nh_answer`의 dismiss)는 `userQuote`가 필수이고, 상태를 바꾸기 전에 `turnEvidence` → `toolApproval` 증거와 함께 `op: 'answer'` 결정(`payload {questionId, kind, action: 'dismiss' | 'reopen'}`, `docVersions {}`)을 남긴다.
- 반영 경로: `assertReflectablePath`(`src/questions/common.ts`)가 미리보기 때와 쓰기 직전(새 문서면 폴더를 만든 뒤 한 번 더) 경로를 확인한다. 구분자 '/'·'\\'를 맞추고, 첫 조각이 `설정집/`·`줄거리/`여야 하며, 작업 폴더 아래 어느 조각이든 링크(심볼릭 링크·정션, `lstat`)면 거부하고, 실제 경로가 `realpath(root)/<설정집|줄거리>` 안이어야 한다. `fromPosixRel`도 '/'와 '\\' 둘 다로 조각을 나누고 Windows 절대·드라이브 경로를 거부한다. gdocs 모드에서는 대상이 카탈로그 전체에서 하나로 정해지는 `설정집`·`줄거리` 문서여야 한다(같은 제목이 여럿이면 되묻는다, 원고는 거부).
- 반영 시점의 근거 확인: 답 결정의 `basis.docVersions`(진행 기준은 줄마다의 `setting` 결정)가 지금과 다르면 `previewReflections`는 상태 `stale`, `applyReflections`는 결과 `stale`로 거부한다. 같은 로컬 문서에 답이 둘 이상이면 질문 id 순으로 한 번에 적는 묶음(`ReflectPlan.batch {questionIds, added}`)이 되고 묶음 전체에 `previewHash` 하나를 쓴다. 모든 답이 그 해시를 가져와야 쓰며 일부만 승인하면 거부한다.
- gdocs 반영: 기본 미리보기는 `Docs에 반영 대기` 답도 다시 낸다. 등록 판본이 `requiredRevisionId`와 같으면 저장된 편집 계획을, 판본이 바뀌었으면 문장이 이미 있을 때 완료 확인을, 없으면 새 해시의 계획을 낸다. `nh_reflect_ack`는 확인 단계일 뿐 새 승인 증거가 아니다: 알려 준 revisionId의 본문이 등록돼 있고 반영 문장이 들어 있을 때만 `반영됨`으로 바꾼다(결과 `verified` | `cache-unavailable` | `not-found` | `failed`, `verified`가 아니면 `Docs에 반영 대기` 그대로). 스킬은 ack 전에 문서를 다시 읽어 `nh_source_put`으로 넘긴다. `verified`이고 새 판본이 계획 판본(`reflectionPending.baseNormSha`의 캐시 본문)에 같은 판본에서 대기 중인 반영 줄(과 빈 줄)만 더한 것이면 `reflect` 결정(`previousVersions` → `basis.docVersions`)을 남겨, 같은 문서를 근거로 한 다른 답이 `stale`이 되지 않게 한다. 작가가 다른 곳도 고쳤으면 남기지 않는다(그 답은 다시 묻는다).

빌드: `npm run build` → `plugin/dist/nh.mjs` 한 파일(esbuild, 의존성 전부 포함, 런타임 의존은 `node:` 내장 모듈만). `plugin/dist/`는 커밋하지 않는다.

추출(`novel-organize`): `nh_extract_plan`(`src/mcp/tools/extract.ts` → `buildExtractPlan`/순수 `planExtraction`, 읽기 전용·자동 승인)이 문서 개수가 아니라 일의 양으로 묶음을 나눈다(기준은 아래 "하위 에이전트 나누기"). 같은 입력이면 같은 계획이다. 입력 `docs`가 없으면 관찰이 지금 판본을 하나도 가리키지 않는 문서(추출한 적 없으면 전부, 아이디어 메모는 직접 고를 때만). `waves`는 순서대로, 한 wave 안의 묶음만 동시에(`maxParallel` 기본 6, 최대 8): 인물표(`roster`, 경로나 위쪽 제목이 인물·세력·장소·용어인 설정 구간: entity·호칭과 그 구간의 fact·relation) → 설정(`settings`)·줄거리(`plan`) → 원고(`manuscript`, 화 순서로 이어진 범위, 끼어들기 없음, 범위마다 `family` `flow`·`cast` 두 묶음이 같은 wave). 큰 문서는 가장 높은 제목 → 장면 → 문단 순으로 자르고, 작은 문서는 순서대로 예산까지 채운다. 묶음 `{unitId, kind, family?, axes, focus?, ranges[{doc, fromParagraph, toParagraph, chapter?, context?}], chars, eventIdPrefix?, chapters?}`의 `axes` 밖 관찰은 내지 않고, 원고 묶음은 `focus`가 두 family가 나눠 내는 축(fact)의 몫을 적는다. `eventIdPrefix`는 사건(event)을 내는 묶음에만 있다. 원고 문서에 화 번호가 없으면 `# 3화` 같은 제목 줄로 화를 나눈다. `stitches[{after, before, chapters?, units, eventIdPrefixes, chars, group}]`는 flow 묶음 경계마다 앞 묶음 끝·다음 묶음 처음(문단 2개 이상, 약 400자)이고 묶음 사이 `orderConstraint`만 낸다. 잇기는 글자 수(약 6000자)로 `group`을 나눠 group 하나 = 서브에이전트 하나로 원고 wave 뒤에 돈다. `summary {units, agents, waves, perWave[], stitchAgents, totalChars}`가 띄울 서브에이전트 총수와 차례별 수다(`perWave`는 `waves` 순서 뒤에 잇기 차례). `nh_roster`는 저장된 등장 요소의 기준 이름 `{name, entityType, aliases}`(상태 무관)다.

수집 규칙(`ingestObservations`): 등장 요소는 같은 종류에서 들어온 이름이 기존 이름·별칭과 같거나 들어온 별칭이 기존 이름과 같으면(NFC·대소문자·앞뒤 공백 무시) 기존 항목에 합친다(별칭 합집합, 근거 합침, `accepted[].canonicalName`). 별칭끼리만 같은 것(‘단장’ 같은 직함)은 합치지 않고, 둘 이상과 겹치면 따로 받고 `warnings[{index, message}]`로 알린다. id를 붙인 사건은 id가 정체다: 같은 id·같은 라벨·화면 합치고, 다른 사건이 쓰는 id는 묶음 접두어(`eventIdPrefix`, 예 `c03-hajunDeath`)를 붙이라는 사유로 거부한다(id를 몰래 바꾸지 않는다). id가 다르면 라벨이 같아도 다른 사건이다. 합칠 때(축+키 중복·사건 id·등장 요소 별칭 세 경로 모두) 기존 근거 중 등록된 판본이 지금과 다른 문서의 위치는 버리고 새로 낸 인용으로 바꾼다. 다른 문서의 근거는 그대로 둔다.

### 하위 에이전트 나누기

추출 계획(`src/core/extract-plan.ts`)과 판단 묶음(`src/checks/judgment-tasks.ts`)이 같은 기준을 쓴다. 목표는 에이전트 수를 줄이는 것도 문서마다 하나씩 늘리는 것도 아니라, 일의 양과 축에 맞는 수와 범위다. 스킬(`novel-organize`·`novel-review`·`novel-gdocs`)의 "## 하위 에이전트 나누기"가 이 계획을 그대로 띄우라고 지시한다.

- 묶음 = (문단 범위) × (축 묶음). 크기는 파일이 아니라 일의 양(NFC 글자 수)으로 정한다. 종류별 예산 `DEFAULT_BUDGETS`(인물표·설정·줄거리·원고 각 약 6000자), 원고는 추가로 묶음당 최대 3화(`MAX_CHAPTERS_PER_UNIT`). 예산을 넘는 화는 장면 경계에서 이어진 하위 구간으로 나뉘고 접두어는 `c07`, `c07a`처럼 겹치지 않는다. `budgetChars`를 주면 모든 종류의 예산을 그 값으로 바꾼다.
- 원고 범위 하나는 두 축 묶음이 같은 범위를 나눠 읽는다. (A) `flow` 흐름: event·orderConstraint·knowledge·promise(심기·진행·회수)·chapterCard·relation(시작·끝 validFrom/validTo)·상태가 바뀌는 fact(생사·소유·위치). (B) `cast` 인물·표현: entity(인물표에 없는 새 이름만)·honorific(실제로 부른 곳)·styleSample·속성 fact(외모·나이·말투·능력 쓰는 모습·용어 쓰임). 사건 id는 A만 만든다(범위별 접두어 `c03`). B는 사건 id를 전혀 쓰지 않는다(validFrom·validTo 없는 사실만, 사건에 매인 상태 변화는 A 몫). 그래서 B는 A의 결과를 기다릴 필요가 없고 같은 wave에서 함께 돈다. B가 사건 id를 읽어 쓰게 하는 방식(A 뒤 wave에서 `nh_observations`로 조회)은 wave를 하나 늘리고 이름 어긋남만 늘려 택하지 않았다.
- 설정 묶음이 3000자(`SETTINGS_SPLIT_CHARS`)를 넘고 제목 힌트 갈래가 둘 이상(세계 규칙·연표·문체…)이면 축이 아니라 제목 묶음으로 다시 나눈다(갈래가 바뀌는 제목에서 끊고 3000자 예산으로 묶음). 인물·세력·장소·용어 구간은 이미 인물표 묶음으로 빠져 있다.
- 아래 한계: 에이전트를 아끼려고 예산보다 많이 담지 않는다. 대신 800자(`MIN_UNIT_CHARS`)보다 작은 묶음은 만들지 않는다: 작은 문서는 순서대로 모아 담고, 그래도 남은 작은 묶음은 앞(안 되면 뒤) 이웃에 붙인다(붙인 결과가 예산 + 800자 안이고 3화 한도를 지킬 때만). 그 종류의 글 전체가 작으면(예 설정 383자) 그대로 한 묶음이다.
- 위 한계: 한 차례(wave)에 `maxParallel`(기본 6, 최대 8, 호스트 동시 실행 한도가 더 작으면 그 값)개까지. 더 많으면 차례를 늘린다. `summary.agents`(총수)·`summary.perWave`(차례별 수)를 그대로 띄운다.
- 판단 패스(`listJudgmentTasks`의 `groups`): 대기 칸을 화 범위로 묶는다(최대 3화 `JUDGMENT_GROUP_CHAPTERS`, 읽을 원문 약 6000자 `JUDGMENT_GROUP_CHARS`, 겹치는 문단은 한 번만 셈, 묶음당 과제 최대 24개). 맞춤법(`style.spelling`)은 같은 기준의 따로 묶음이고, 화가 없는 칸(인물·쌍)은 읽을 글이 겹치는 것끼리 묶는다(새로 읽을 글이 없으면 예산을 넘어도 같은 묶음). 묶음 `{group, kind, label, chapters?, count, chars, wave}`, 과제마다 `group`, 목록에 `agents`·`waves`·`maxParallel`(필터 `maxParallel`로 받으며 1~8로 자른다. 묶음은 그대로, 차례만 다시 나눈다). 묶음 하나 = 서브에이전트 하나, wave 순서로. 호스트가 동시 실행 수를 알려 주면(메인 포함 N) 스킬이 `maxParallel`=N−1로 계획을 받고, 차례가 끝난 뒤 다음 차례를 띄운다(Windows Codex 앱: 메인 포함 4슬롯, 한도를 넘긴 `spawn_agent`는 `agent thread limit reached`로 거절된다). 책 전체를 한 에이전트에, 칸마다 한 에이전트에 맡기지 않는다.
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
3. 쓰기 도구면 `plugin/.mcp.json`의 `tools.<이름>.approval_mode`를 `"prompt"`로 둔다(기본은 `approve`, 읽기 전용용). `nh_confirm`·`nh_restore`·`nh_reflect`·`nh_answer`·`nh_question_dismiss`·`nh_reflect_ack`는 prompt로 선언돼 있다. prompt는 요청일 뿐이라(작가가 전체 접근이면 창이 안 뜬다) 도구 설명과 스킬은 승인 창을 약속하지 않는다. 원장에 쓰는 도구는 작가 발화 원문(`userQuote`)을 받아 `turnEvidence` → `toolApproval`로 승인을 기록한다(`nh_question_dismiss`도 `userQuote` 필수). `nh_reflect_ack`는 반영 확인만 하고 새 증거를 남기지 않는다.
4. 규칙: 설명은 한국어+영어, 입력은 zod, 모든 도구가 `workspace`(선택)를 받는다. 오류는 `NhError`(한국어 메시지)로 던지면 `guarded`가 도구 오류로 바꾼다. stdout에는 아무것도 직접 쓰지 않는다(stdio JSON-RPC 전용).

## 4. 검사(checks) 추가하기

- 카탈로그 항목은 `CheckDef`(`id`, `version`, `axes`, `unit`, `method`, `defaultSeverity?`, `questionKind?`, `title`)로 정의한다. id는 `structure-and-review-axes.md`·`relative-order-gate.md`의 것을 그대로 쓴다.
- 입력은 `computeIndex(ws)`/`buildIndex(ws)`의 `CurrentIndex`(상태가 반영된 관찰)와 `readSource`로 읽은 원문이다. 판정 결과는 `Finding`, 칸은 `CoverageCell`(`inputHash`는 `stableHash`로), 실행 단위는 `Receipt`로 `.nh/index/runs/`에 쓴다(`writeJson`, 파생물).
- 질문은 `QuestionDraft`로 만들어 질문 레인의 `raiseQuestions(ws, drafts)`(중복 합치기·재질문 정책 포함, 스스로 작품 락을 잡으므로 락 밖에서)로 넣는다.
- 작가 답·작품 기준값 확정은 `recordDecision(ws, {op: 'answer' | 'setting', targets, payload, docVersions, approval, title})`. `docVersions`가 지금 문서와 다르면 core가 거부한다. 작가 문서에 되돌려 쓸 때는 `readAuthorFile` → 수정 → `writeAuthorFile`(BOM·CRLF·NFD 보존)을 `applyWithHistory` 안에서 한다.
- 근거 문장 확인은 반드시 `verifyQuote` → `makeLocator`. 퍼지 결과(`fuzzy-only`)는 통과가 아니다.
- 구현 위치: 카탈로그 `src/checks/catalog.ts`(`CHECK_CATALOG`·`CHECK_BY_ID`·`SKIP_REASON_LABELS`), 축별 구현 `src/checks/<축>.ts`가 `CheckSpec {id, evaluate(ctx) → CellOutcome[]}` 배열을 내보낸다. 새 검사는 카탈로그 항목 + 구현을 함께 넣고 `src/checks/engine.ts`의 `CHECK_SPECS`에 묶는다(`assertRegistry`가 1:1을 확인). 셀 결과는 `util.ts`의 `checked`/`skipped`/`na`, 등급은 `severityFor`(모두 확정이면 기본 등급, 후보가 끼면 의심, recheck면 null → `skipped(recheck-pending)`. 칸 안에서 null을 건너뛰고 지적이 없으면 통과가 아니라 `skipped(recheck-pending)`로 끝낸다), 셀 입력은 `deps`(관찰은 `obsDeps`)로 넘기면 엔진이 `inputHash`를 만든다. 판(모델 판단) 검사는 `judgmentCheck(id, units)`로 만들고 판단 기준을 `catalog.ts`의 `JUDGMENT_RUBRICS`에 넣는다. 영수증(`.nh/receipts/judgments.json`, 보존 대상, `nh_judgment_submit`)이 지금 칸 입력과 맞지 않으면 `skipped(needs-model-judgment)`이다. 판단 과제는 `src/checks/judgment-tasks.ts`의 `listJudgmentTasks(ctx, {checkId?, chapters?})`(`nh_judgment_tasks`): 영수증 없는 칸마다 `{checkId, title, unit, unitLabel, chapter?, rubric, read[{doc, fromParagraph?, toParagraph?, why}], context[], severityCap}`와 판단 묶음 `groups`("하위 에이전트 나누기"), 과제마다 `group`, 제출 형식 `JUDGMENT_OUTPUT_SCHEMA`. 제출 인용은 전부 `verifyQuote`를 통과하고 그 칸의 범위(`judgments.ts`의 `evidenceScope`: 화 단위는 그 화 원고(`structure.hook`은 마지막 3문단, `style.guide`는 문체 설정집도)와 칸 입력 관찰의 원고 아닌 근거 문서, 장면은 그 장면 문단, 인물·쌍은 등장한 화와 관련 관찰의 근거 문서, 문서 단위는 그 문서, 작품 단위는 제한 없음) 안이어야 하며, 하나라도 틀리거나 범위 밖이면 전체를 거절한다(인용 없으면 지적 없음). 영수증은 `depsHash`가 맞고, 인용마다 범위 안이며 같은 판본이거나 지금 본문에서 그대로 다시 맞을 때만 지금 것으로 쓴다. 한 칸 지적 여러 건은 `findings[{evidence, why, suggestion?, severity?}]`(영수증 `items`), `suggestion`은 `fixOptions`가 된다. 판단 지적 등급은 `capJudgmentSeverity`로 `주의`를 넘지 않는다. `style.spelling`도 판 검사다(외부 맞춤법 검사기 없음, `tool-unavailable` 사유 없음).
- 상대 순서 계산은 `src/order/`(`OrderGate`: 기본망·순환·STN·템플릿 T1~T7)이고, `src/checks/timeline.ts`가 13개 `timeline.*` 칸으로 옮긴다. 게이트가 읽는 사실 관례(이동 `이동:<도착>`, 주기 `주기`, 과정 `…기간`, 사망 `상태`+validFrom, 선행 `선행 조건`, 지식 사용 `사용 지식`, 회상 `회상`, 기준 미상 `기준 미상`)는 `src/order/gate.ts` 주석에 있다. 작가가 회상으로 정한 장면(`회상` 사실 또는 회상 질문 답)은 `src/order/flashback.ts`의 `planFlashbacks`가 서술 흐름으로 이어 붙인 제약을 빼고 등장인물 사망 앞에 놓는다. 게이트와 뷰 모델(`events[].flashback`, `order`)이 같은 계획을 쓴다. 회상으로 보는 것은 확정된 `회상` 사실(값이 아님·현재 등이면 현재, 후보 사실은 보지 않음)과 회상 질문 선택지 1(회상)·2(꿈·환영)뿐이고 3은 현재다(`flashbackFactState`·`flashbackAnswerState`). 말로만 적힌 답은 `unclear`라 제약을 빼지 않고, 기대는 검사는 `skipped(answer-pending)`으로 기다리며 `timeline.flashback-marker`도 통과가 아니다.
- 순서 판정의 상태 합치기: 템플릿 판정(동시 존재·이동·주기·사망 후 행동·지식 사용·나이·파괴된 물건·장소·끝난 관계)은 관련 사건의 상태까지 담고, timeline 밖 검사는 `mapVerdict(…, {involved})`(`src/checks/timeline.ts`)를 거친다. 미확정 사실·사건·순서 근거가 하나라도 끼면 의심, recheck면 판정하지 않음(`recheck-pending`), 간격 부족 판정은 지적이 아니라 질문(kind `gap`, 선택지 `GAP_OPTIONS`)이다. `mapVerdict(ctx, …)`는 같은 위치의 gap 답을 읽어 ① ‘표현 그대로’면 넓혀 보지 않고 지적(확정 상태면 기본 등급, 아니면 의심), ② ‘대략이라 더 길 수 있어요’·③ ‘설정 쪽이 틀렸어요’(설정집 반영으로 고침)면 지적도 질문도 내지 않는다. 쓴 답은 `Mapped.answers`로 셀 의존값에 들어가 답이 바뀌면 범위 밖 칸도 이어 받지 않는다. 동시 존재와 이동 사전 확인은 엄격한 분리(최소 1분)를 요구해 같은 시각은 모순이다.
- 유효 구간 겹침은 `overlapState`(`src/checks/relation.ts`)의 세 상태 `overlap`·`disjoint`·`unknown`이다. 빈 경계는 열린 끝, 찾을 수 없는 사건을 가리키는 경계는 unknown, 유효 구간이 없는 관계는 항상 유효로 본다. unknown은 통과가 아니라 질문(`skipped(missing-input)`)이다(`relation.exclusive-overlap`·`faction.membership-conflict`). 둘 이상을 가리키는 이름(`ctx.ambiguousIds(name)`)은 비교하지 않는다: 관계·호칭·말씨 칸은 `identityQuestions`로 '누구인가요?' 질문(선택지는 후보 이름 + '직접 알려 주기', 문장에 id 없음)을 내고 `skipped(answer-pending)`으로 기다린다.
- 실행은 `runChecks(ws, {scope})`(범위 whole·chapter·axis·entity). 결과: `.nh/index/findings.json` `{version, runId, ts, indexHash, scope, state, findings}`, `.nh/index/coverage.json` `{…, cells}`(두 파일은 한 락 안에서 같은 runId·ts·indexHash·scope·state로 함께 쓴다. 부분 실행(chapter·axis·entity)도 모든 검사를 평가해 범위 밖 칸의 지금 `inputHash`를 구하고, `carryOver`가 이전 칸과 그 지적을 inputHash가 같을 때만 이어 받는다. 사라진 단위는 버리고, 바뀌었거나 돌린 적 없는 범위 밖 칸은 선택 필드 `stale`(두 파일 모두)로 세고 그때 state는 `미완`), `.nh/index/runs/<runId>.json`(`Receipt`). 질문은 `raiseQuestions`(질문 레인, 락 밖)로 넣고 끝에 `expireQuestions`를 한 번 부른다. 도구는 `src/mcp/tools/check.ts`(`nh_check`·`nh_findings`·`nh_coverage`·`nh_judgment_tasks`·`nh_judgment_submit`, 작가 문서·원장을 쓰지 않아 자동 승인). `nh_check` 요약의 `judgmentPending{count, byCheck, next}`가 판단 패스(과제 → 판단 → 제출 → 다시 검사)를 에이전트에게 알린다. 미확정 후보가 refs에 끼어 `의심`으로 남은 지적은 `src/checks/blocked.ts`(`blockedByUnconfirmed`)가 영향 큰 순으로 모아 `nh_observations`가 먼저 보여 준다(`blockedFindings`, `items[].unblocks`).

## 5. 렌더러 추가하기

- 렌더러는 `ViewModel` 하나만 입력으로 받는 순수 함수로 만든다(`(vm: ViewModel) => string`). 원문·원장을 직접 읽지 않는다.
- 뷰 모델 생성기는 `CurrentIndex` + 영수증 + 질문함에서 `ViewModel`을 만들고 `ViewModelSchema.parse`로 검증한다. `chapters[].docs?`는 그 화의 등록된, 지금 읽을 수 있는 원고 doc id(작가용만, 화면에 글로 내지 않음)다. 히트맵의 문서 → 화 대응은 이것으로 하고, 복선 방치 계산의 진행 화는 계획 화가 아니라 원고 진행(`manuscriptProgress`)이다.
- 공개 범위 투영은 하나다: `viewModelAt(ws, upto?)`(`src/render/index.ts`) → `loadRevealContext` + `cutToReveal`. `nh_view`(모든 kind)·`nh_visualize`·`nh_export_reader`가 모두 이것을 쓰고, 렌더러(`egoNetwork`·`graphMermaid`·`renderVisualizeFragment`)는 따로 upto를 받지 않는다. 근거는 등록된 지금 원고의 지금 판본이고 화가 upto 이하여야 보인다. 이름은 upto까지의 원고 본문이나 보이는 인용에 나온 이름(`[name, ...aliases]` 중 첫 번째)만 쓰고, 그런 이름이 없는 등장 요소는 빼며 숨은 이름은 바꿔 쓰거나 그 문장을 뺀다. 계획 화 카드·계획 아크는 빼고(아크는 보이는 원고 근거가 하나 이상 필요), id는 불투명한 값(`e1`·`v1`·`r1`…)으로 바꾼다. upto 보기에는 전체 대시보드 링크를 주지 않는다. `nh_view`의 focus는 관계도·타임라인(`focusTimeline`, 층은 전체 순서 유지)·흐름(`focusChapters`)에 모두 적용된다.
- 생성물은 `검수/` 아래(`REVIEW_DIR`)에 `atomicWrite`로 쓴다. 파일명은 W-05 규칙으로 만든다.
- `src/render/` 구성: `view-model.ts`(생성기 `buildViewModel`·순수 `viewModelFromInputs`·독자용 `cutToReveal`), `derive.ts`(그래프 배치·상대 순서 Kahn 층·히트맵·검사하지 않음 묶음), `svg.ts`(인라인 SVG), `mermaid.ts`, `report.ts`, `dashboard.ts` + `dashboard.template.html`(esbuild `loader: {'.html': 'text'}`, vitest는 같은 변환 플러그인), `visualize.ts`(Codex `$visualize` 조각), `index.ts`(파일 쓰기). 도구는 `src/mcp/tools/render.ts`(`nh_render`·`nh_view`·`nh_export_reader`·`nh_visualize`, 모두 `검수/`에만 쓰므로 자동 승인).
- 그림은 줄여서 맞추지 않는다(실제 화면에서 글자 10px 이상). 대시보드는 넓은 화면(1000, 관계도 880)·좁은 화면(640)용 SVG를 둘 다 넣고 CSS 너비 조건으로 하나만 보이며(`responsive`), 작중 상대 순서는 칸 최소 너비(`TIMELINE_MIN_COL_W`)로 실제 크기 SVG + 가로 스크롤 + 왼쪽에 붙는 인물 이름 칸으로 그린다. visualize(736/1024)는 같은 타임라인을 `timelinePages`로 쪽을 나눠 쌓고, 채팅 Mermaid는 사건이 12개를 넘으면 이어진 단계를 묶음 노드로 요약한다(노드 ≤12·간선 ≤15).
- 등급 개수는 `summaryCounts`/`summaryCountsLine` 하나로 대시보드 칩·리포트 머리줄·대화 요약에 똑같이 쓴다(의심은 있을 때만).
- 조사가 앞 낱말에 따라 바뀌는 문구(이/가·은/는·을/를·과/와·으로/로)는 `src/core/josa.ts`의 `josa`/`withJosa`로 만든다. '이(가)' 같은 짝 표기는 한글로 끝나지 않을 때만 나온다.
- 검수 결과 입력은 `.nh/index/findings.json`·`coverage.json`(checks 레인의 감싼 객체만, 배열만 있는 파일은 받지 않음). 둘 다 없으면 빈 목록이고 `ViewModel.project.review`가 없어 화면에 '검수 전'으로 나온다. `pairReviewFiles`가 두 파일을 짝짓는다: 둘 다 온전히 읽히고 runId·indexHash·state가 서로 같고 indexHash가 지금 `computeIndex`와 같아야 하며, 아니면 `review.state = '오래됨'`이고 지적·칸을 비워 `STALE_REVIEW_TEXT`(id·해시 없음)로 보여 준다. `review = {state: 완전|완료(누락 있음)|미완|오래됨, scope{mode, target?, label?}(필수, label은 `reviewScopeLabel`), runId?, indexHash?, ts?}`. checks의 `stale` 개수는 오래됨으로 바꾸지 않는다(그 실행은 이미 `미완`). 리포트 제목은 작품 전체 범위일 때만 '전체 검수'다.
- ‘전부 통과’(`reviewSummary().allPass`)는 오래됨이 아니고, 작품 전체 범위, state `완전`, 비지 않은 커버리지의 모든 칸이 검사함·해당 없음, 건너뛴 칸·지적·남은 질문이 모두 0일 때만이다. 남은 질문은 어디서나 `isUnresolvedQuestion`(open·deferred) 하나로 센다.
- 히트맵 칸 상태에 `suspect`(지적(의심), 오류와 주의 사이 순위)가 있다. 작중 상대 순서 층은 사건 묶음의 강연결 요소(Tarjan SCC)를 묶은 뒤 Kahn으로 나누고, 둘 이상 묶음인 SCC만 순환으로 표시한다.
- 링크: `fileLink`는 경로 조각마다 퍼센트 인코딩하고(한글·'/'·드라이브 문자는 그대로) Windows는 `/C:/Users/…` 한 모양이다. `리포트.md`는 `relativeLink`로 `한눈에.html`을 상대 링크한다. 리포트와 Mermaid 표 칸의 동적 문장은 `mdText`(`src/render/util.ts`)로 Markdown·HTML을 이스케이프한다.

## 6. 훅 추가하기

- `src/hooks/index.ts`의 `HOOK_HANDLERS['<event>']`에 처리기를 넣는다. 이벤트 이름은 kebab-case(`session-start`, `user-prompt-submit`, `pre-tool-use`, `subagent-stop`, `stop`).
- 처리기는 stdin JSON 객체를 받고 JSON 객체를 돌려준다. 예외는 fail-open(`{}` + stderr 한 줄)으로 처리된다. 체크포인트는 `checkpoint(ws, title, paths)`(바뀐 `.nh/` 보존 상태를 함께 담음), 턴 끝 기록은 `checkpointTurn(ws)`(작가 파일 + `state`). Stop에서 `checkpointTurn`이 예외를 내도 턴은 막지 않는다: `.nh/unsaved.json`에 `{title: '턴 기록 저장', paths: []}`를 더하고(락 없이) 경로·영문 오류 없는 짧은 한국어 `systemMessage`를 돌려준다. `dispatchHook`도 stop 처리기가 던지면 `{}` 대신 한국어 `systemMessage`를 돌려준다(stderr 한 줄은 그대로). SessionStart는 미보존 경고를 폴더 줄 바로 다음, 요약보다 먼저 보여 준다. Stop은 기록과 별개로 질문 창 대기를 확인한다(`questionWaitBlock`): 훅 입력 `transcript_path`(rollout JSONL, 끝 8MB만 읽음)의 현재 턴에 답이 오지 않은 `request_user_input_async` 호출이 있고 `stop_hook_active`가 아니면 `{decision: "block", reason}`을 더해 턴을 한 번 이어 간다(Codex 앱은 턴이 끝나면 질문 창이 사라진다. 2026-12-17 Windows에서 모델이 1분씩 다섯 번 잔 뒤 턴을 끝낸 것을 실측).
- 기본 처리기는 `src/hooks/handlers.ts`(SessionStart·UserPromptSubmit·PreToolUse·Stop), 쓰기 가드 휴리스틱은 `src/hooks/guard.ts`(아래), 작가 입력 턴 기록은 `src/hooks/turns.ts`(`readTurns(ws)`). 작품 등록 전 입력은 OS 임시 폴더 `novel-harness-pending-turns/<폴더 실제 경로 sha256 앞 16자>.jsonl`(0600, 최근 20개·24시간)에 보류됐다가 `nh_init`·`nh init`이 `flushPendingTurns`로 `.nh/turns/turns.jsonl`에 옮긴다.
- 쓰기 가드(PreToolUse): 대상 경로를 글자 그대로의 경로와 실제 경로(가장 가까운 있는 조상의 `realpath`, 링크·정션 풀어 봄) 둘 다로 작품 폴더와 대조한다(NFC). 기준 폴더는 도구 입력의 `workdir`·`cwd`·`working_directory`(상대면 세션 cwd 기준)이고, 같은 명령 안의 `cd`·`pushd`·`popd`·`Set-Location`(중첩 `bash -c`·`pwsh -Command` 포함)을 따라간다. cd 대상을 알 수 없게 된 뒤(변수·`-`·명령 치환 등) 쓰기가 있고 명령이 보호 폴더를 언급하면 막는다. 명령은 POSIX 규칙(큰따옴표 안에서는 `\\` `\"` `\$` `` \` ``와 줄바꿈만 이스케이프)과 PowerShell·cmd 규칙(역슬래시는 글자, 백틱 이스케이프)로 읽는다. Windows에서는 둘 다, 다른 호스트에서는 PowerShell·cmd처럼 보일 때만 Windows 규칙을 더한다. PowerShell 쓰기 cmdlet과 별칭, cmd 내장 명령, `[IO.File]` 쓰기, `powershell -Command`/`-EncodedCommand`·`cmd /c` 안쪽 스크립트를 읽고, 명령 이름과 `.nh`는 대소문자를 가리지 않는다. 대상이 변수인 쓰기(`rm "$f"` 등)는 막지 않는다.
- 질문 창: 스킬은 작가에게 묻거나 고르게 할 때 호스트 질문 창 도구(Codex 앱 `request_user_input_async` `{questions:[{title, options?}]}`, 추천을 첫 선택지로, 최대 3문항)를 쓰고 없으면 채팅으로 묻는다. 앱은 `{"accepted":true}`만 돌려주고, 답은 같은 턴에 작가 메시지 `<send_user_message_question_reply>[{questionItemId, question, answer}]</send_user_message_question_reply>`로 와서 UserPromptSubmit 훅이 턴으로 기록한다(2026-12-17 실측). `recordTurn`은 `text`를 그대로 두고 블록을 풀어 `answers[{question, answer}]`(빈 답 제외)를 더하며, 풀리지 않는 블록(깨진 JSON, 닫는 태그 없음)은 `text`에만 남고 답도 증거도 만들지 않는다(`parseQuestionReplies`). `turnEvidence`는 답 블록을 모두(풀린 것·풀리지 않는 것) 뺀 원문과 각 `answer`에만 인용을 대조해, 고른 선택지나 직접 쓴 답(JSON 이스케이프 포함)을 그대로 넘긴 `userQuote`·`confirmQuote`를 `hook-turn` 증거로 인정한다. 블록 안 `question`은 모델이 쓴 문장이라 증거가 아니다. 질문 창을 쓰면 번호 붙은 질문 문장을 채팅에 따로 찍지 않고, `nh_answer`의 `choice`는 고른 선택지가 그 질문의 원래 `options`에서 몇 번째인지다(창에서 추천을 앞으로 옮긴 순서가 아니다). 답·미루기·닫기는 확인 뒤 한 번씩만 보낸다(`nh_answer` action `answer`, `nh_question_defer`, `nh_question_dismiss`). 건너뛰기(Skip)로 오는 모양은 아직 못 봤고 빈 답은 답 없음으로 다룬다.
- Codex는 `plugin/hooks/hooks.json`의 `mcp_tool` 훅으로 MCP 도구 `nh_hook`(`src/mcp/tools/hooks.ts`)을 부르고, 다른 호스트는 `nh hook <event>`를 부른다. 둘 다 `dispatchHook`을 쓴다. 자세한 형식과 실측은 `docs/dev/install.md`.
- 설치·MCP 실행(자세한 것은 `docs/dev/install.md`·`docs/design/platform-support.md`): `plugin/.mcp.json`은 두 OS가 같은 `"command": "./bin/nh", "args": ["mcp"]` 하나이고 Windows는 PATHEXT로 `bin\nh.cmd`를 실행한다(OS별 `.mcp.json`을 만들지 않는다). `nh.cmd`는 ASCII + CRLF여야 하고(`install-local`이 확인), Node를 `NH_NODE` → `CODEX_MCP_NODE_PATH` → `CODEX_BROWSER_USE_NODE_PATH` → `CODEX_ELECTRON_RESOURCES_PATH`의 cua_node → `CODEX_CLI_PATH`의 cua_node → codex-runtimes → `LOCALAPPDATA` cua_node → 가장 새 `OpenAI.CodexPrimaryRuntime*` node → 가장 새 `OpenAI.Codex_*` 앱 cua_node → `where node` 순으로 찾는다. `scripts/install-local.mjs`·`uninstall-local.mjs`는 Codex CLI를 `--codex` → `NH_CODEX`(지정한 경로가 없으면 오류) → (Windows) 가장 높은 버전 Appx `OpenAI.Codex`의 `app\resources\codex.exe` → PATH 순으로 찾고, 설정을 바꾸기 전(`--dry-run` 포함)에 `plugin marketplace add/list/remove`·`plugin add/list/remove`와 출력을 파싱하는 곳의 `--json`이 있는지 확인한다(`assertPluginCommands`). 마켓플레이스 경로 비교는 `samePath`(Windows는 대소문자와 `\\?\` 접두어 무시)다.

## 7. 지켜야 할 것

- 경로는 `node:path`와 `fromPosixRel`/`toPosixRel`만 쓴다. 저장 경로는 '/' 구분, doc id는 NFC.
- 셸 스크립트·`shell: true` 금지. 외부 프로그램은 `execFile` + 인자 배열(Git은 `GitStore` 안에서만).
- Git 커밋은 지정 경로만(`git add -A`·`git add .` 금지). 되돌리기는 새 커밋. 무관한 staged 파일은 건드리지 않는다. nh의 모든 git 호출은 `-c core.autocrlf=false -c core.safecrlf=false`로 바이트를 그대로 기록·복원한다(작가 저장소의 `.gitattributes` text/eol 규칙은 막지 못한다). Git이 무시하는 파일은 기록되지 않고 `preserved=false`·`unsavedPaths`로 알린다.
- 쓰기 전 보존: 쓰기 작업(`applyWithHistory`, `CHECKPOINT_OPS`(checkpoint·state·baseline) 제외)과 되돌리기 전에, 작품 락 안에서 쓸 작가 문서 중 마지막 기록 뒤 바뀐 것(`store.unrecorded`)을 따로 `Nh-Op: checkpoint` 기록 '작업 전 바뀐 파일 보존(N개)'으로 먼저 남긴다(`preserveAuthorChanges`). 남기지 못하면 쓰지 않고 `history-unpreserved`로 멈추며 `.nh/unsaved.json`에 남긴다.
- 쓰기 실패: 두 저장소 모두 쓰기 전 내용을 메모리에 두었다가 실패하면 되돌리고 기록을 남기지 않는다(`src/core/history/rollback.ts`). 되돌리기도 실패하면 `write-rollback-failed`(details.paths)를 내고 호출자(`applyWithHistory`·`restoreOp`)가 `unsaved.json`에 남긴다(스냅샷은 `pending.json`을 남겨 다음에 중단 기록으로 복구). `HistoryApplyResult.unsavedPaths`는 요청했지만 기록되지 않은 경로이고(`recordedPaths`), 체크포인트 기준값은 그 경로만큼 옮기지 않는다(다음 Stop이 다시 시도). 기준값의 키는 NFC 이름이고 디스크 이름이 다르면 `disk` 맵에 두며, 기록·읽기는 디스크 이름으로 한다. 작가 폴더·파일 읽기 실패(ENOENT 제외)는 `author-scan-failed`다.
- 승인 원장(`decisions.jsonl`)은 추가만 한다. 되돌리기는 작가 폴더(`AUTHOR_DIRS`) 아래 작품 문서만 다루고 `.nh/` 상태(원장·설정·질문함)와 루트 `AGENTS.md`는 건너뛴다. `AGENTS.md`(`plugin/templates/AGENTS.md`, 빌드 때 문자열로 들어감)는 `initWorkspace`가 루트에 없을 때만 등록 기록(`init`)과 함께 쓴다. 원고(`원고/`)는 되돌리지 않는다: 기록과 `opDocs`에는 남고 미리보기에 그대로 둘 문서(`untouched`, 한국어 안내)로 나오며, `paths`로 원고를 지정하면 `restore-manuscript`로 거부한다. 작품 문서가 없는 기록(확정만 있는 기록 등), 원고만 있는 기록, 기준 기록(`baseline`)은 되돌리기가 막힌다(`blocked`). `nh_restore`는 되돌린 문서에서 빠진 반영을 같은 락 안에서 `미반영`으로 돌린다(`afterRestore` → `unreflectRestoredUnlocked`).
- 되돌리기는 기록 단위 또는 그 기록의 작품 문서 일부(`paths`, NFC로 대조, 기록에 없는 문서면 거부)다. `restoreOp`는 작품 락 하나 안에서 미리보기 다시 확인 → 작가 미기록 변경 먼저 보존 → 쓰기·기록 → 체크포인트 기준값 → 미보존 기록 → `afterRestore` 순으로 한다(`afterRestore`에는 락을 다시 잡지 않는 함수만). 저장소의 `restore(opId, targets{current, restoreTo}, label)`은 쓰기 전에 지금 파일 해시(`restore-stale`)와 되돌릴 이전본 해시(`restore-target-changed`)를 미리보기와 다시 대조해 다르면 거부한다. Git에서 이전본이 있는지는 `ls-tree`로 정하고 읽기 실패는 삭제가 아니라 오류다. 일부 되돌리기는 그 문서의 이전본만 쓰고 제목 `되돌리기: <제목> — <문서> 문서만`, 트레일러 `Nh-Op: restore`·`Nh-Restores`·`Nh-Restore-Paths`로 남긴다. 미리보기(`previewRestore`)는 문서별 줄 요약(`diff`)과 그 기록 뒤에 같은 문서를 또 바꾼 기록(`laterOps`, `conflicts`)을 담고, `conflicts`가 있으면 `restoreOp`는 `confirmLater` 없이 거부한다. 이력 목록은 기록마다 작품 문서(`docs`)를 보여 준다.
- 작가에게 보이는 문자열은 한국어. ID·해시·YAML을 작가 문장에 넣지 않는다.
