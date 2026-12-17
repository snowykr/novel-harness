# novel-harness 설계 계획 (초안 v0)

## 0. 목표와 비목표

목표
- Codex를 주 호스트로 하되 Claude Code 등 다른 에이전트 하네스에서도 같은 규칙과 같은 데이터로 동작한다.
- 설정 수립, 스토리 흐름 설계, 대안 제안 같은 기획 단계부터 집필, 검수까지 지원한다.
- 환각 억제와 문장 밀도 관리를 **프롬프트 지침이 아니라 코드 게이트**로 강제한다. 판정할 수 없는 영역은 "검사하지 않음"으로 명시한다.
- 사용자가 신경 쓰지 않아도 작업이 GitHub 커밋으로 보존된다.

비목표(MVP 단계)
- 자체 LLM 오케스트레이터, 벡터 DB, RAG 서버, 웹 UI. 실제로 필요해질 때 추가한다.
- 완전 자동 장편 생성. 이 하네스는 작가가 판단하고 AI가 보조하는 도구다.

## 1. 핵심 원칙

1. **단일 권한 지점(core CLI `nh`).** 정본(canon/ledger)을 바꾸는 경로는 `nh`뿐이다. Codex·Claude 어댑터, MCP, 훅은 모두 `nh`를 호출하는 얇은 껍데기다. 조사한 모든 프로젝트에서 반복된 결론이다.
2. **창작은 자유롭게, 확정은 엄격하게.** `ideas/`와 `proposals/`는 아무 검사 없이 쓸 수 있다. `canon/`과 `ledger/`로 승격할 때만 게이트를 통과해야 한다.
3. **정본은 원장, 나머지는 투영.** YAML 원장이 원본이다. 인물 요약, 연표 Markdown, 검색 인덱스는 `nh build`로 다시 만들 수 있는 파생물이다.
4. **증거가 없으면 미설정이다.** NovelClaw처럼 증거가 없을 때 "일관됨"으로 처리하지 않는다. 근거 없는 주장은 게이트를 통과하지 못한다.
5. **승인은 해시에 결합한다.** 리뷰 영수증(receipt)은 원고, 정본, 정책 파일의 해시에 묶인다. 승인 뒤 내용이 바뀌면 승인이 자동으로 무효화된다(novel_agent, chinese-novelist).
6. **훅은 조기 경보, 최종 판정은 Git과 CI.** 호스트 훅은 fail-open일 수 있으므로 pre-commit과 GitHub Actions가 같은 `nh check`를 다시 실행한다.

## 2. 구성 요소와 형태

```
┌──────────── 호스트 어댑터 (얇음, 생성물) ────────────┐
│ Codex plugin: skills/ + .mcp.json + hooks + AGENTS.md │
│ Claude Code plugin: skills/ + .mcp.json + hooks       │
│ (그 외: AGENTS.md + MCP만으로 동작하는 일반 호스트)     │
└───────────────┬──────────────────────────────┘
                │ MCP(stdio) 또는 shell
┌───────────────▼──────────────────────────────┐
│ nh core (TypeScript, Node 22)                         │
│  schema · ledger · query · check · style · propose    │
│  promote · receipt · git(checkpoint/commit/sync)      │
│  nh mcp  ← 같은 core를 MCP 도구로 노출                  │
└───────────────┬──────────────────────────────┘
                │
┌───────────────▼──────────────────────────────┐
│ 작품 저장소 (작품당 Git repo, GitHub private remote)    │
│ pre-commit: nh check --staged                          │
│ GitHub Actions: nh check --all + 브랜치 보호             │
└──────────────────────────────────────────────┘
```

형태별 역할

| 형태 | 역할 | 이유 |
|---|---|---|
| core CLI `nh` | 유일한 쓰기·검사·커밋 권한 | 호스트 무관, 테스트 가능, CI에서 재사용 |
| MCP 서버 `nh mcp` | 에이전트가 구조화된 도구로 호출(`canon_query`, `propose`, `check`, `promote`, `checkpoint`) | shell 문자열 조합 없이 타입 있는 입출력, Codex와 Claude 모두 지원 |
| Skills | 단계별 작업 절차(설정 인터뷰, 플롯 설계, 집필, 검수, 승격) | 절차와 판단 기준은 자연어가 적합, 필요할 때만 로드 |
| AGENTS.md | 항상 적용되는 최소 규칙(정본 경로 직접 수정 금지, 근거/추론/제안/미설정 표기) | Codex가 세션 시작 시 읽음, `nh adapters build`로 생성 |
| Hooks | PreToolUse: `canon/`, `ledger/` 직접 편집 거부. Stop: 자동 checkpoint. SessionStart: 상태 요약 주입 | 조기 경보와 무의식적 보존 |
| Codex app-server | MVP에서는 쓰지 않음. 대시보드나 모바일 UI가 필요해지면 검토 | 아직 experimental, 지금 필요한 기능이 아님 |

로컬 확인 결과(codex-cli 0.146.0): `exec`, `mcp`, `mcp-server`, `plugin`, `app-server`(experimental) 서브커맨드가 있다. feature 목록에서 `hooks`, `plugins`, `skill_search`는 stable이다. `~/.codex/hooks.json`이 쓰는 이벤트는 `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`이고, 설치된 플러그인 훅 파일명으로 `SessionStart`, `PostCompact`, `SubagentStop`도 확인했다. 플러그인 동봉 훅이 신뢰 승인 없이 실행되는지, 프로젝트 로컬 hooks가 어떻게 로드되는지는 M3에서 실측한다.

## 3. 작품 저장소 레이아웃

```
my-novel/
├── AGENTS.md                 # 생성물(nh adapters build)
├── nh.toml                   # 작품 설정: 언어, 문체 프로필, 원격, 자동 커밋 정책
├── canon/                    # 확정 설정(Markdown 본문 + YAML front matter)
│   ├── characters/CHAR-001.md
│   ├── world/ factions/ locations/ rules/
├── ledger/                   # 정본 원장(스키마 검증 대상)
│   ├── entities.yaml         # ID, 별칭, 종류, 상태
│   ├── facts.yaml            # subject/predicate/object, valid_from/valid_to(화 or 작중 시각), source
│   ├── timeline.yaml         # 사건: 작중 시각, 참여자, 위치, 인과 선행 사건
│   ├── knowledge.yaml        # 누가 언제 무엇을 아는가(인물별 + 독자)
│   └── promises/PRM-001.md   # 복선: planted → active → paid | dropped
├── plot/
│   ├── premise.md            # 로그라인, 테마, 엔진
│   ├── arcs/ARC-01.yaml      # 아크: 목표, 갈등, 전환점, 관련 약속
│   └── chapters/CH-001.yaml  # 화 계약: POV, 목표, 필수 비트, 금지 공개, 문체 프로필
├── manuscript/CH-001.md
├── style/
│   ├── profile.yaml          # 밀도 대역(장면 유형별), 금지 표현, 규칙 ID
│   ├── samples/              # 작가 승인 샘플(리듬 기준, 사실 원천 아님)
│   └── rules.md              # 규칙 ID, 심각도, BAD/GOOD 예시, 예외
├── ideas/                    # 자유 구상, 검사 없음
├── proposals/PRP-0007/       # 변경 제안: delta.yaml + 근거 + 영향 분석 + 대안
├── archive/                  # 폐기 설정(참조 금지)
└── .nh/                      # receipts/(커밋 대상), cache/(gitignore)
```

## 4. 데이터 모델 핵심

- **ID 체계:** `CHAR-`, `LOC-`, `FAC-`, `EVT-`, `FACT-`, `PRM-`, `ARC-`, `CH-`, `PRP-`. 별칭은 `entities.yaml`에서만 해석한다.
- **사실(fact):** `{id, subject, predicate, object, valid: {from, to}, source: {file, quote, sha256}, status: canon}`. inkos의 시간 범위 사실과 AI_NovelGenerator의 증거 스팬을 결합한 형태다.
- **지식(knowledge):** `{who: CHAR-xxx | READER, fact: FACT-xxx, learned_at: CH-xxx}`. oh-story의 작가 진실/독자 인지 분리를 일반화했다. "이 시점에 이 인물이 이걸 알 수 있는가"를 코드로 검사할 수 있다.
- **약속(promise):** 상태기계. 전이 규칙은 korean-webnovel의 planted→active→paid|dropped를 따른다.
- **화 계약(chapter contract):** webnovel-writer의 contract. 필수 비트, 금지 공개, 등장 인물, 시점, 문체 프로필을 담는다. 원고는 계약을 이행해야 승격할 수 있다.
- **주장 표기(claim tag):** 에이전트 출력과 제안서의 각 주장에 `[근거:FACT-012]`, `[추론]`, `[제안]`, `[미설정]`을 단다. `nh check proposal`은 근거 태그가 실재하는 ID를 가리키는지, `[제안]`이 canon delta에 섞이지 않았는지 검사한다.

## 5. 게이트: 무엇을 코드로 강제하는가

| 계층 | 검사 | 방식 | 차단 여부 |
|---|---|---|---|
| L1 스키마 | 원장, front matter, 계약, 제안 delta | zod | 차단 |
| L2 참조 무결성 | 없는 ID 참조, ID 중복, 별칭 충돌, archive 참조 | 코드 | 차단 |
| L3 시간·논리 | 나이 계산, 사망 후 등장, 동시각 위치 충돌, 사건 인과 순서, 사실 유효구간 겹침 | 코드 | 차단 |
| L4 지식·복선 | 알 수 없는 정보 사용(knowledge), 약속 상태 전이, 금지 공개 위반 | 코드(+원고는 엔티티 언급 추출) | 차단 |
| L5 문체 밀도 | 문장·문단 길이 분포, 대사 비율, 연속 동일 어미(~다.), 상투구·AI 말투 사전, 반복 n-gram | 코드, 작품 샘플로 보정한 대역 | 결정론적 결함은 차단, 대역 이탈은 경고(사유를 적으면 통과) |
| L6 의미 리뷰 | 동기, 성격 일관성, 개연성, 계약 비트 이행 | 리뷰 서브에이전트가 구조화된 receipt 작성 | receipt가 없거나 해시가 맞지 않으면 차단. 판정 자체는 작가가 확인 |

원칙: 검사를 실행하지 못했으면 "통과"가 아니라 `skipped`로 기록한다. 프로세스 exit code가 아니라 파싱한 receipt로 판정한다(agent-style).

## 6. 워크플로우

### 6.1 기획(설정 수립)
1. `nh-seed` 스킬: 장르, 톤, 로그라인, 핵심 갈등을 인터뷰하고 결과를 `ideas/`에 쓴다.
2. `nh-world` 스킬: 세계 규칙, 세력, 장소를 제안서(`proposals/`)로 만든다. 항목마다 대안 2~3개를 둔다.
3. 작가가 고르면 `nh promote PRP-xxxx`: 게이트를 통과한 뒤 canon과 ledger에 반영하고 커밋한다.

### 6.2 스토리 흐름 설계와 제안
1. `nh-plot` 스킬: premise → 아크 → 화 계약 순으로 내려간다. WriteHERE식 재귀 분해를 쓰되 각 노드에 의존성과 종료 조건을 둔다.
2. 대안 플롯은 `proposal/<slug>` Git 브랜치에 만든다. `nh propose --compare A B`로 정본 충돌, 약속 회수율, 아크 길이를 비교한 표를 낸다.
3. 채택하지 않은 브랜치는 지우지 않는다(되살릴 수 있는 이력).

### 6.3 집필과 검수
1. `nh context CH-012`: 계약, 관련 사실(유효구간 필터), 인물 지식, 미회수 약속, 문체 프로필을 예산 안에서 묶는다. 잘린 항목은 잘렸다고 표시한다.
2. 에이전트가 `manuscript/`에 초안을 쓴다. 쓰기는 자유지만 Stop 훅이 WIP checkpoint를 남긴다.
3. `nh check CH-012` → L1~L5 결과. 리뷰 서브에이전트(`nh-review`)가 L6 receipt를 작성한다.
4. `nh accept CH-012`: 원고에서 새로 생긴 사실과 지식, 약속 전이를 delta로 추출하고 작가가 확인하면 원장에 반영한 뒤 커밋한다.

## 7. GitHub 자동 보존

| 이벤트 | 동작 | 브랜치 / ref |
|---|---|---|
| 에이전트 턴 종료(Stop 훅), 혹은 `nh` 쓰기 명령 실행 | `nh checkpoint`: 변경된 소유 경로만 커밋 | `wip/<session>` 브랜치(별도 index로 커밋해 작업 트리를 건드리지 않음) |
| 제안 생성 | 제안 브랜치 커밋 | `proposal/<slug>` |
| `nh promote` / `nh accept` 성공 | 정본 커밋, trailer: `Nh-Op`, `Nh-Receipt`, `Nh-Canon-Delta` | `main` |
| 모든 커밋 뒤 | `nh sync`: push를 큐에 넣고 실패하면 재시도, 상태를 `.nh/cache/sync.json`에 기록 | GitHub private remote |
| 롤백 | `git revert` 기반 `nh undo <op>`. hard reset 금지 | `main` |

안전 규칙: `git add -A`와 `git add .` 금지(경로를 명시한다). 작업 시작 시 `HEAD`를 기록하고 커밋 직전에 다시 확인한다. 작품 단위 락을 건다. push 실패가 로컬 커밋 실패로 번지지 않게 한다. 초기 설정은 `nh init --github`가 `gh repo create --private`, 브랜치 보호, Actions 워크플로우를 한 번에 만든다.

## 8. 기술 선택

- TypeScript + Node 22(Codex npm 환경과 같다), `zod`, `yaml`, `@modelcontextprotocol/sdk`, Git은 `execFile('git')`로 직접 호출한다(래퍼 의존성 없이).
- 한국어 문체 지표: 문장 분리, 종결 어미 추출, 대사 판별은 규칙 기반으로 시작한다. 형태소 분석기는 정확도가 부족하다는 근거가 나올 때 붙인다.
- 테스트: `vitest`, 원장과 원고 fixture로 각 게이트의 차단/통과/skipped를 검증한다.

## 9. 단계별 계획

| 단계 | 산출물 | 완료 기준 |
|---|---|---|
| M0 | `nh init`, 레이아웃, 스키마(L1), 참조 검사(L2), `nh check` | fixture 작품에서 깨진 참조와 스키마 위반 차단 |
| M1 | 자동 보존: checkpoint(별도 index), promote/accept 커밋, sync 큐, undo(revert), pre-commit, Actions | 의도적으로 push를 실패시켜도 로컬 이력 유지 후 재시도 성공 |
| M2 | L3/L4 시간·지식·약속 검사, `nh context` | 사망 후 등장, 미습득 정보 사용, 잘못된 약속 전이 차단 |
| M3 | MCP 서버, Codex plugin(skills + hooks + AGENTS.md 생성), Claude Code 어댑터 | Codex 세션에서 canon 직접 편집이 거부되고 Stop 시 WIP 커밋 생성 |
| M4 | 기획 스킬(seed/world/plot), 제안 브랜치와 비교표 | 로그라인 한 줄에서 세계관 제안 → 승격 → 아크/화 계약까지 진행 |
| M5 | L5 문체 밀도(샘플 보정), L6 리뷰 receipt와 해시 무효화 | 승인 뒤 원고를 수정하면 accept가 거부되고 재리뷰를 요구 |

## 10. 열린 결정

1. 작품 저장소와 하네스 저장소 분리: 이 저장소(`novel-harness`)는 도구만 두고 작품은 별도 repo로 둔다(권장). 템플릿 작품 하나를 `examples/`에 fixture로 둔다.
2. 원고 언어: 한국어 우선. 문체 지표 사전은 언어별 플러그인 구조로 둔다.
3. WIP 브랜치 정리 정책: 세션별 `wip/*`를 promote 시점에 squash할지, 그대로 남길지.
4. 작중 시각 표현: 화 번호 기반 유효구간만 쓸지, 작중 달력(연·월·일)을 1급으로 둘지.
