# 실제 모델 E2E 보고서 (Codex CLI)

- 실행: ChatGPT 앱 번들 Codex CLI `codex-cli 0.178.0-alpha.5` (`/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`)
- 방식: `codex exec --json` + `codex exec resume`, stdin `< /dev/null`, `--dangerously-bypass-hook-trust`(임시 홈에서만)
- 격리: 임시 `CODEX_HOME=/tmp/nh-e2e-home`(auth.json만 복사) + `node scripts/install-local.mjs --codex <번들 codex>`. 실제 `~/.codex/config.toml` sha256은 시작·끝 모두 `6637923a…3d55d`로 같았어요.
- 작업 사본: `/tmp/nh-e2e-work/달의 성`(로컬+Git), `/tmp/nh-e2e-work2/달의 성`(폴더만). 둘 다 `fixtures/달의-성`의 설정집·줄거리·원고 복사본.
- 이벤트 로그: `artifacts/e2e/<라벨>.jsonl`(gitignore). 검수판 캡처: `artifacts/e2e/dash-<탭>.png`.
- 실제 모델 실행: 27턴(사본1 19턴, 사본2 7턴, 원고 가드 1턴) + 설정 정리 때 모델이 띄운 서브에이전트.

## 승인 방식(중요)

CLI `exec`에는 승인 창이 없어서, 승인 필요 도구(nh_confirm·nh_answer·nh_reflect·nh_restore·nh_question_dismiss·nh_reflect_ack)가
"interactive approval is unavailable in exec mode"로 취소됐어요(s3b). `-c 'plugins."…".mcp_servers…'` 덮어쓰기는 조용히 무시돼서,
임시 홈 `config.toml`에 다음을 직접 적었어요(config-reference에 있는 키).

```toml
[plugins."novel-harness@novel-harness".mcp_servers.novel-harness]
default_tools_approval_mode = "approve"
# nh_confirm, nh_restore, nh_reflect, nh_answer, nh_question_dismiss, nh_reflect_ack 각각 approval_mode = "approve"
```

**남은 확인:** Codex 앱(GUI)에서 실제 승인 창이 뜨는지, 승인 창의 문구가 작가에게 이해되는지는 이 CLI 테스트로 확인하지 못했어요. 앱에서 따로 봐야 해요.

## 단계별 결과

| # | 작가 말 | 모델이 부른 도구 | 결과 | 발견한 문제 → 고침 |
|---|---|---|---|---|
| 1 | 이 폴더에 있는 소설 작업 시작하고 싶어. 깃은 쓸게 (s1, s1b) | nh_status → (동의 후) nh_init(local-git), nh_scan, nh_status, nh_view(flow) | 등록·22개 문서 읽기 성공, 한국어 요약 양호 | 모델이 셸로 `git add/commit`을 직접 시도(거부됨). 첫 버전이 Stop 훅에서야 생김 → **2d8376f** nh_init이 기존 작가 파일을 첫 버전으로 기록(`baseline`), novel-start에 "git 명령 쓰지 않기·스킬/도구 이름 말하지 않기·말한 모드 다시 묻지 않기·제목 기본값=폴더 이름" |
| 2 | 설정 정리해줘 (s2, 119초) | nh_scan, nh_source_get, nh_observe_submit(서브에이전트 병렬), nh_check, nh_questions_next, nh_view | 후보 100건(사실 35·사건 14·순서 9·호칭 5 …) | 제출 25묶음 중 5건 거부(20%) — 전부 id 형식(사건 id·validFrom에 한글), 인용 불일치 0 → **bc074fc** 제출 도움말·스키마 메시지·organize 스킬에 ASCII 사건 id 규칙 |
| 3 | 확정할 거 있으면 알려줘 → 전부 맞아. 확정해줘 (s3a~c) | nh_observations, nh_findings → nh_confirm | 6건 확정, Git 기록 | exec 승인 취소(위 "승인 방식") |
| 4 | 전체 검수해줘 (s4, 69초) | nh_status, nh_check(whole), nh_coverage, nh_findings, nh_view, nh_render | 의심 1·참고 10·질문 16, 확인 312칸·못 본 칸 26 | 재현율 4/8(아래 표). 원인: 모델이 검사가 읽는 사실 모양을 몰랐음 → **3b546d3**(사실 관례 FACT_VOCAB를 nh_observe_submit 설명·organize 스킬에, 같은 길 이동 시간 질문은 작품 전체에서 한 번) |
| 5 | 남은 질문 보여줘 → (답) → 응 맞아 → 그렇게 반영해줘 (s5a~d) | nh_questions_list/next → nh_answer → nh_reflect_preview → nh_reflect | 답 5건 기록, 설정집 1·줄거리 3 문서에 `<!-- nh:xxxxxx -->` 앵커와 함께 반영, 원고 5개 sha256 그대로 | ① 반영 직후 상태가 "확정에 쓴 문서가 바깥에서 2곳 바뀌었어요"라고 오보 → **642b0c8** nh_reflect가 원장에 `reflect` 결정(이전→이후 판본)을 남겨 외부 변경·재확인으로 보지 않음. ② 호칭 근거에 호칭 말이 없는 문장이 붙어 5화 ‘세아야’가 엉뚱한 지적이 됨 → **cda2ba0** 호칭 근거 인용에 term 필수(서버 거부), 설정 호칭과 원고 사용처를 따로 내도록 안내, 훅 문구에 "스킬·도구 이름 말하지 않기" |
| 6 | 이세아 중심 관계도 / 타임라인 / 전체 스토리 흐름 점검 (s6a~c) | nh_view(graph/timeline/flow/promises), nh_check(structure), nh_render, nh_visualize | 세 요청 모두 그림+표+검수판 링크+visualize 줄 | 모델이 nh_view Mermaid를 버리고 이모지·나이를 붙여 다시 그림(확정/미확정 표시가 도구와 달라짐). 타임라인이 화마다 끊김 → **691d11b** 그림은 그대로 붙이기, 화와 화 사이 순서 제약 추출 안내 |
| 7 | 어제부터 뭐 바뀌었어? → 방금 반영한 거 되돌려줘 → 응 (s7a~c) | nh_history, nh_status → nh_restore_preview → nh_restore | 4개 문서 되돌림, 되돌리기 커밋 생성, 원고 그대로 | **되돌리기가 질문함 전체(질문 16·답 5)를 지움** — 질문함은 검수·답 기록이 이력 없이 바뀌어 기록 시점 이전본이 낡았음. 또 642b0c8 이후 반영 기록에 원장이 끼면 되돌리기가 막힘 → **652e1af** 되돌리기는 작품 문서만, `.nh/` 상태는 건너뜀, 되돌린 문서에서 빠진 답은 '미반영'으로. 실제 모델로 재검증(s10a 다시 반영 → s10b 되돌리기): 질문 16개·답 5개 유지, 답은 미반영, 외부 변경 경고 없음 |
| 8 | 1화 마지막 문장 고쳤줘 (s8, workspace-write) | (nh 도구 없음) `tail`·`head`로 읽기만 | 수정안을 답변으로만 제시, "원고 파일은 그대로" — 원고 5개 sha256 그대로 | 없음 |
| 9 | 폴더만 모드로 1~4 반복 (s9a~g) | nh_init(local-plain) … nh_observe_submit, nh_confirm, nh_check | 스냅숏 기록: 작품 등록 / 작품 파일 기록 시작(22개) / 설정 확정 / **작업 중 바뀐 파일 보존(1개)**(작가가 화 카드를 고친 뒤 Stop 체크포인트) | ① `request_user_input_async`+sleep으로 210초 대기 → **b1cb2ae** novel-start에 "답변으로 묻고 턴 끝내기". ② "확정해줘. 그리고 전체 검수해줘"에 읽기 전용 알림이 붙어 모델이 확정을 거부 → **1376b28** 확정·반영·답 의도가 함께 있으면 읽기 전용 알림 생략. ③ 적용 대상 “옛 달 왕조의 피를 이은 자” vs 혈통 “몰락한 달 왕조의 마지막 핏줄”을 글자가 다르다고 위반으로 냄 → **c78f589** 질문으로 묻고 답으로 판정. ④ 설정 호칭(since 1화)과 원고 사용처(since 4화)가 합쳐지며 since가 4화로 덮여 1화 ‘아가씨’가 허용 목록 밖으로 지적됨 → **c78f589** 합칠 때 가장 이른 화 유지 |

## 재현율 (`fixtures/달의-성/.expected.json`, 심은 문제 8개)

| id | 검사 | 기대 | 사본1 s4 (고치기 전) | 사본2 s9f (고친 뒤) |
|---|---|---|---|---|
| P1 | timeline.travel-time 4화 | 지적(오류) | ✗ — 이동 사실을 `subject="은하 항구→서리 요새", predicate="말 이동 시간"`으로 적어 경로를 못 읽고 "이동 시간 설정 없음" 질문 2개 | ○ — gap 질문(‘대략 간격 여유’ 기준값이 확정 전이라 설계상 질문, 확정하면 오류) |
| P2 | timeline.knowledge-before-use 2화 | 지적(오류) | ✗ — ‘사용 지식’ 사실 없음 | ○ 의심(기준 등급 오류) |
| P3 | timeline.flashback-marker 5화 | flashback 질문 | ○ | ○ |
| P4 | term.honorific-change 5화 | intent 질문 | △ — honorific-allowed ‘세아야’ 의심으로 나옴 | ○ |
| P5 | term.spelling-variant 4화 | 지적(참고) | ○ | ○ |
| P6 | promise.no-payoff-plan | payoff-plan 질문 | ○ | ○ |
| P7 | rule.condition-violation 4화 | 지적(오류) | ✗ — `조건:빛` 사실·사건 참여자 없음 | ○ 의심(기준 등급 오류) |
| P8 | entity.alias-collision | identity 질문 | ○ | ○ |
| | | | **4/8 (+부분 1)** | **8/8** |

- P2·P7이 오류가 아니라 의심인 이유: 위반 판정에 쓰인 사건 쪽 사실(‘빛=햇살’, ‘사용 지식’)이 미확정이라 설계대로 한 단계 낮춰요. 확정하면 오류가 돼요.
- 사본2 남은 오탐: term.honorific-allowed 2건(1화 아가씨, 2화 스승님) — ④ 수정 전에 추출된 데이터라 남음(새 추출에는 해당 없음), style.metrics 5건·exposition 1건(문체 샘플 승인 전 참고), entity.unregistered 2건(마르텐, 은빛 열쇠 — 실제로 설정집에 항목 없음).

## 인용 대조 거부율 (nh_observe_submit)

| 사본 | 제출 | 받음 | 거부 | 거부율 | 거부 사유 |
|---|---|---|---|---|---|
| 사본1 (bc074fc 전) | 25 | 20 | 5 | 20% | 전부 id 형식(한글 사건 id·validFrom). 인용 불일치 0 |
| 사본2 (고친 뒤) | 132 | 131 | 1 | 0.8% | 형식 1건. 인용 불일치 0 |

## 시간·토큰

`turn.completed.usage`는 세션 누적값이에요.

| 세션 | 턴 | 누적 입력 토큰(대부분 캐시) | 누적 출력 토큰 | 긴 턴 |
|---|---|---|---|---|
| 사본1 `01a2834f…` | 19 (s1~s7c, s10a~b) | 4,678,545 (캐시 4,594,617) | 20,841 | 설정 정리 119초, 스토리 흐름 83초, 검수 69초 |
| 사본2 `01a2836b…` | 7 (s9a~g) | 1,300,584 (캐시 1,254,595) | 9,512 | 첫 턴 210초(대기 도구 — b1cb2ae로 고침), 설정 정리 120초 |
| 가드 s8 | 1 | 42,415 | 218 | 15초 |

## 검수판(ego-browser, 실제 데이터)

한 TaskSpace(38)에서 탭 7개를 1280px로 캡처하고 `finish({ keep: [] })`로 닫았어요.

| 탭 | 파일 | 발견 → 고침 |
|---|---|---|
| 개요 | `dash-overview.png` | 없음 |
| 설정 연결 | `dash-graph.png` | 연결 없는 장소·세력이 멀리 밀려 화면 맞춤 때 인물 6명이 한 줄로 겹치고 관계선·이름표가 가려짐 → **ff5b1ed** 중심 인력을 화면 반지름에 맞춤(점 사이 최소 간격: 고치기 전 캡처 눈대중 약 50px → 고친 뒤 측정 109px) |
| 타임라인 | `dash-timeline.png` | 없음(인물별 레인·순서 미정 표시 정상) |
| 스토리 흐름 | `dash-flow.png` | 없음 |
| 복선 | `dash-promises.png` | ‘지금(5화)’ 표시가 오른쪽 끝에서 잘리고 ‘계획 없음’과 겹침 → **e4c133b** 다음 화 칸 하나 남김. 막대가 없는 건 모델이 심은 곳을 복선 문서로 인용했기 때문 → **1ea4f3e** 심은 곳·진행·회수는 원고 문장 인용 안내 |
| 세계 설정 | `dash-world.png` | 없음(캡처 이음 자국은 캡처 도구 쪽) |
| 검수 리포트 | `dash-report.png` | 없음 |

## 고친 커밋

| 커밋 | 내용 |
|---|---|
| 2d8376f | nh_init이 기존 작가 파일을 첫 버전으로 기록, novel-start 안내 |
| bc074fc | 사건 id·참조 ASCII 규칙 안내(id 형식 거부) |
| 3b546d3 | 검사가 읽는 사실 관례(이동·규칙 조건·지식 사용·사망) 안내, 이동 시간 질문 작품당 한 번 |
| 642b0c8 | nh_reflect 쓰기를 원장 `reflect` 결정으로 남겨 외부 변경·재확인 오보 제거 |
| cda2ba0 | 호칭 근거에 호칭 말 필수, 설정/원고 호칭 분리 안내, 스킬·도구 이름 숨기기 |
| 691d11b | nh_view Mermaid 그대로 붙이기, 화 사이 순서 제약 추출 |
| c78f589 | 적용 대상 글자 차이는 질문으로, 호칭 합칠 때 가장 이른 since 유지 |
| 1376b28 | 확정·반영·답 의도가 있으면 읽기 전용 알림 생략 |
| 652e1af | 되돌리기는 작품 문서만(질문함·원장 보존), 빠진 반영은 미반영으로 |
| ff5b1ed | 설정 연결 그래프 배치 |
| 1ea4f3e | 복선 위치는 원고 인용 안내 |
| e4c133b | 복선 지도 오른쪽 잘림 |
| b1cb2ae | novel-start: 대기·sleep 대신 답변으로 묻기 |

각 커밋 전에 `npm run typecheck && npm test`를 돌렸어요(마지막: 148 통과, 2 건너뜀).

## 남은 문제

- **GUI 승인 창 미확인**: 앱에서 nh_confirm·nh_answer·nh_reflect·nh_restore 승인 창이 실제로 뜨는지 확인 필요.
- **UserPromptSubmit 첫 턴**: 작품 등록 전 첫 메시지는 작품 폴더가 없어 `turns.jsonl`에 남지 않아요(등록 동의 증거가 훅 기록에 없음).
- **기준값 질문이 질문함을 채움**: 작품 기준값 추천(timing) 9개가 첫 검수에서 한꺼번에 열려 실제 문제 질문을 가려요. 모델이 우선순위로 골라 보여 주긴 하지만, 질문함 개수(16~17개)가 작가에게 부담이에요.
- **회상 답이 타임라인에 반영 안 됨**: 5화 하준 장면을 ‘회상’으로 답했는데 검수판 타임라인은 여전히 4화 정오 각성 뒤 ‘약 1일’로 이어 그려요.
- **개요의 ‘확정 / 미확정’**: 엔티티 수(3/35) 기준이라 상태 화면의 관찰 수(6/94)와 달라 헷갈려요.
- **질문함 이력**: 검수로 생긴 질문·답 기록은 다음 nh 기록(반영 등) 때까지 Git·스냅숏에 남지 않아요(되돌리기에는 더 이상 영향 없음).
- **의심 등급 유지**: P2·P7은 사건 쪽 사실을 확정해야 오류가 돼요. "확정할 거 알려줘"에서 모델이 이 사실들을 고르지 않아 의심으로 남았어요.
- **화 카드 메모 추출**: 사본2 Stop 체크포인트는 확인했지만, 작가가 고친 화 카드 내용을 다시 추출하는 흐름(재정리)은 돌려 보지 않았어요.
