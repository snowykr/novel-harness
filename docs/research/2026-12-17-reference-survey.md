# 참고 프로젝트 조사 (2026-12-17)

조사 방법: `gh search repos`를 star 순으로 실행해 후보를 모았다(키워드: ai novel, novel writer, novel generator, novel agent, writing agent, novel mcp, novel codex, topic:novel-writing, topic:ai-writing, topic:story-generation, topic:creative-writing, inkos 등). 상위 16개 저장소를 shallow clone해 README와 핵심 소스를 정적으로 읽었다. 코드는 실행하지 않았다. star 수는 조사 당일 값이다.

출발점이 된 대화(ChatGPT 공유 페이지 "소설 설정 관리 추천")의 결론은 다음과 같다.
- Google Docs와 ChatGPT Projects는 다문서 원자적 변경, 롤백, 자동 검증에 약하다.
- Codex + Git + Markdown + AGENTS.md 조합을 쓰고, `canon/`과 `ideas/`를 물리적으로 분리한다.
- 근거, 추론, 신규 제안, 미설정을 구분해 표기한다.
- 설정에 ID와 YAML을 부여하고, 기계적으로 검사할 수 있는 항목은 스크립트로 검사한다.
- 지침만으로는 강제되지 않으므로 검증 스크립트와 Git 훅으로 보완한다.

## 요약표

| ★ | 저장소 | 형태 | 정본 저장 | 코드로 강제하는 것 | Git | 가져올 것 / 피할 것 |
|---|---|---|---|---|---|---|
| 81.5k | blader/humanizer | 스킬(Claude/Codex plugin manifest) | 없음 | 없음(프롬프트) | 없음 | 사실·인용·숫자를 문체보다 우선하는 보존 규칙, 보이스 샘플은 리듬만 차용 |
| 11.8k | Narcooo/inkos | 자체 agent harness + Studio/TUI/CLI | `story/state/*.json`(Zod), 사실=주어/술어/목적어+출처 화+유효구간, SQLite FTS는 투영 | 스키마, 중복 훅 검사, delta reducer, 원자적 파일 쓰기, 검증 실패 시 이전 정본 유지 | 자체 스냅샷, Git 없음 | **시간 범위가 있는 사실**, 마지막 검증된 정본 보존 / 롤백이 이후 화를 삭제 |
| 9.5k | zenstory-ai/oh-story-claudecode | 14개 스킬 + Node core, Claude/Codex/OpenCode 등 | `追踪/_tracking-state.json`: 인물 지식, 작가 진실 타임라인과 독자 인지 타임라인 분리 | Codex PreToolUse 훅이 개요 없는 신규 화를 거부, `storyctl` 문체 검사 차단 | 없음(tracking commit ≠ git) | **얇은 호스트 어댑터 + 공통 core**, 작가/독자 지식 분리 / 훅 오류 시 fail-open |
| 8.2k | lingfengQAQ/webnovel-writer | Claude Code plugin + Python CLI | `.story-system/commits/chapter_XXX.commit.json`이 정본, 인덱스·벡터는 파생 | Pydantic 커밋 빌더: 차단 리뷰·누락 노드·미해결 모호성이 있으면 거부 | 실제 git commit + `chNNNN` 태그(에이전트가 호출해야 실행) | **화 단위 계약(contract)과 재생 가능한 투영** / `git add .`, 가변 태그, 에이전트 호출에 의존하는 백업 |
| 6.7k | YILING0013/AI_NovelGenerator | 로컬 웹앱(Python + MongoDB) | 권→아크→씬→화, 복선에 화 revision·오프셋·인용·SHA-256 결합 | 근거 인용 결합 | 없음 | **증거 스팬(인용+해시)에 결합된 후보** |
| 6.5k | PenglongHuang/chinese-novelist-skill | 이식형 스킬 + Node 스크립트 | Markdown 요약 + `02-写作计划.json` | 락, 상태 전이 가드, 내용/요약 해시로 완료된 화 변경 감지 시 완료 상태 강등 | `.state-backups/`만 | **해시 결합 완료 상태**, 1화 문체 보정 / 범용 문장 길이 비율을 일부러 쓰지 않음 |
| 3.7k | ExplosiveCoderflome/AI-Novel-Writing-Assistant | 데스크톱/웹(Prisma) | World/Character/Timeline/Foreshadow 테이블 | 범위 승인형 Director, 문장 진단 | 없음 | 승인 범위가 있는 자동 집필 / 비트랜잭션 복원 |
| 1.3k | RhythmicWave/NovelForge | Electron + FastAPI | JSON Schema 카드 트리 | 스키마 기반 생성 | 없음 | 카드별 스키마와 컨텍스트 템플릿 / 빈 fan-out이 데이터를 잃음 |
| 965 | wordflowlab/novel-writer | npm 스캐폴더 + slash command(13개 호스트, `.codex/prompts`) | `.specify/memory/constitution.md`, spec/plan/tasks | bash 검사 스크립트 | 없음 | **Spec-kit식 constitution → spec → plan → tasks** / 연대 검사를 정렬 후에 수행 |
| 917 | modoojunko/awesome-novel-agent | 멀티호스트 스킬 팩 | Markdown 설정 + `.agent/` 상태 마커 | `check-prose.py`, `check-chapter.py`(잠금 줄, 회귀 문자열) | 없음 | **단일 원본 → Codex TOML 등으로 변환하는 어댑터 생성기**, 회귀 목록 / 텍스트로만 넣은 도구 제한 |
| 765 | yzhao062/agent-style | 규칙 팩 + CLI | 없음 | JSON 감사 스키마 | 없음 | **규칙 ID·심각도·BAD/GOOD 예시·예외** 구조 |
| 1.2k | Tomsawyerhu/Chinese-WebNovel-Skill | Codex 스킬 | 없음 | 없음 | 없음 | 결함 유형별 수리 경로, 간결한 씬 카드 |
| 983 | principia-ai/WriteHERE | 재귀 계획 프레임워크 | 작업 그래프 | 의존성 준비 상태 확인 | 없음 | 대안 플롯 생성에 쓸 재귀 분해 / 재개 시 메모리 유실 |
| 379 | iLearn-Lab/NovelClaw | CLI + FastAPI | 16개 메모리 뱅크 | 반복 횟수 제한 | 없음 | 화 경계 개입 / **증거가 없으면 일관됨(0.5)으로 처리**하는 안티패턴 |
| 91 | blackzhanzhan/novel_agent | Flask + Dify, 작품별 Git 저장소 | `world_model.md`(고정 규칙과 가설 분리) | ETag 검사, 저장 시 리뷰 무효화, 오래된 리뷰로는 확정 불가 | 경로 지정 커밋, draft 브랜치 → merge | **커밋 결합 리뷰 무효화**, draft 브랜치 / hard reset 롤백 |
| 0 | hanariago/korean-webnovel-ai-writer | 한국어 Claude Code plugin + stdlib Python | `ledger/{entities,facts,timeline,episode-meta}.yaml`, 약속(복선) 문서 | 화 순서, 별칭 충돌, 참조, 약속 상태기계(planted→active→paid/dropped), Write/Edit 경로 가드, 한국어 가독성(M1)과 말투(M2) 검사 | staging → 한 번의 로컬 커밋 | **한국어 원장과 검사 스크립트** / `add -A` 후 롤백이 HEAD를 복원하지 못함 |

## 추가 조사 (v1 방향 전환: 검수·시각화·비개발자 UX)

| ★ | 대상 | 확인한 것 | 가져올 것 / 주의 |
|---|---|---|---|
| 219 | goat-si/goat (MIT) | 자체 데스크톱/모바일 앱. Codex는 `codex app-server` JSON-RPC, Claude Code는 `stream-json`으로 구동. 에이전트 지침에서 표 → `mermaid` → `chart-json` → `live-html` 순서를 권장(`crates/goat2-host-core/src/core/instructions.rs:181`). Mermaid는 Pele로 SVG 렌더링하고 DOMPurify를 적용. `live-html`은 `sandbox="allow-scripts allow-forms"`, CSP `default-src 'none'`. `artifact.*`로 버전 관리(`expectedVersion`) | **가장 가벼운 표현부터**, 다시 볼 결과물만 보존, 고정 템플릿에 이스케이프한 텍스트만 넣기. 단, goat의 렌더러가 Codex·Claude 기본 UI에서도 동작하는 것은 아님 |
| 71.5k | code-yeongyu/oh-my-openagent (SUL 1.0) | OpenCode, Codex Light, Native가 별도 배포물. Codex 훅: PreToolUse `permissionDecision: deny`, PostToolUse `decision:block`, Stop 재개, SubagentStop 증거 영수증 검사, SessionStart/PostCompact 규칙 재주입. 설치기가 훅 정의 SHA-256으로 `trusted_hash` 기록 | 훅 패턴(조기 거부, 증거 검사, 멱등 체크포인트, 상태 주입). **라이선스 때문에 코드 재사용 불가, 패턴만 독립 구현** |
| - | ChatGPT.app 번들 `visualize` 1.0.132 | `$visualize` 스킬: HTML 조각(1MB 미만, fetch 금지)을 쓰고 최종 응답에 `visualize{"path":"/abs/..html"}` 한 줄 출력. 기본 폭 736px, `"mode":"wide"`는 최대 1024px. `plan` 스킬의 diagrams 레퍼런스는 "Mermaid 렌더링 여부는 뷰어 확인 후"라고 명시 | Codex 앱 전용 대화형 그림 경로. 플러그인 간 의존성 필드가 없으므로 가용할 때만 사용 |
| - | Codex 공식 `google-drive` 플러그인 0.1.7 | `skills`(Drive/Docs/Sheets/Slides/댓글) + `apps` 커넥터. Docs `_batch_update_document`(직접 수정, 제안 모드 아님), `write_control.requiredRevisionId`, 댓글 `bulk_update_file_comments`, Sheets `get_range`/`batch_update_spreadsheet`, `list_file_revisions`/`fetch_file_revision` | Docs 모드의 원격 I/O 전담. 우리 MCP는 넘겨받은 본문만 검사. 버전 이름 지정과 이전 버전 복원 도구는 확인하지 못함 |
| - | Codex CLI 렌더링 | 로컬 0.146.0. Mermaid TUI 렌더링은 0.156.0(PR #46054)부터, 미지원·오류 도형은 원문 표시 | CLI에서는 표·화살표와 파일 경로를 기본으로 |

## 공통 관찰

1. **정본 판정을 코드로 하는 프로젝트는 소수다.** 대부분 "필수 검사"를 프롬프트에 적어 두는 수준이다. 코드 게이트가 있는 곳(webnovel-writer, inkos, korean-webnovel, novel_agent)도 의미 판단은 모델에 맡긴다. 강제 가능한 것은 스키마, 참조 무결성, 상태기계, 시간 순서, 해시 결합, 경로 권한이다.
2. **훅은 강제 수단이 아니라 조기 경보다.** oh-story의 Codex 훅은 fail-open이다. korean-webnovel의 경로 가드는 shell 쓰기를 막지 못한다. 최종 판정은 호스트와 무관한 core와 Git/CI 쪽에 있어야 한다.
3. **GitHub까지 자동 보존하는 프로젝트는 없다.** Git을 쓰는 곳도 에이전트가 백업 명령을 호출해야 하거나, `git add -A`·hard reset처럼 위험한 경로를 쓴다.
4. **정본과 파생물을 분리하는 패턴이 수렴하고 있다.** 승인된 화 delta나 사실 원장이 원본이고, Markdown 요약·SQLite FTS·벡터 인덱스는 언제든 다시 만들 수 있는 투영이다.
5. **문체 밀도 관리**는 결정론적 지표(문장·문단 길이 분포, 대사 비율, 반복 어미, 상투구)와 작품별 승인 샘플 보정, 의미 리뷰의 3단 구조가 가장 설득력 있다. 범용 고정 비율은 chinese-novelist처럼 의도적으로 피하는 편이 맞다.
6. **멀티호스트 지원**은 단일 원본(스킬·에이전트 정의)에서 Codex/Claude용 얇은 어댑터를 생성하는 방식이 가장 유지보수하기 쉽다(oh-story, awesome-novel-agent, wordflowlab).
