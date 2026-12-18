<div align="center">
  <img src="./docs/assets/app-icon.png" alt="Novel Harness 아이콘" width="120" height="120" />
  <h1>Novel Harness</h1>
  <p>
    <strong>소설 원고를 대신 쓰지 않고, 원문 인용을 근거로 설정·타임라인·복선·이야기 흐름을 검수하고 시각화하는 Codex 플러그인</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-3B5BDB?style=flat-square" alt="macOS | Windows" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-2F9E5B?style=flat-square" alt="Node.js >= 22" />
    <img src="https://img.shields.io/badge/Codex%20Plugin-MCP%20%2B%20Skills%20%2B%20Hooks-6B4BC9?style=flat-square" alt="Codex Plugin" />
    <img src="https://img.shields.io/badge/Review%20Catalog-14%20Axes%20%C2%B7%2078%20Checks-C77700?style=flat-square" alt="14 Axes · 78 Checks" />
  </p>
</div>

---

**Novel Harness**(`nh`)는 Codex(ChatGPT 데스크톱 앱 · Codex CLI) 안에서 동작하는 **소설 설정 검수 · 구조화 · 시각화 하네스**입니다.

원고는 작가가 씁니다. Novel Harness는 작가가 쓴 원고·설정집·줄거리를 읽고 **원문 그대로의 인용**을 근거로 서로 어긋나는 지점을 찾아 보여 주며, 애매한 설정은 작가에게 직접 물은 뒤 답변을 기록하고 문서 반영 전에는 별도로 승인을 요청합니다. 개발 지식이 없는 작가도 자연어 한국어 채팅만으로 사용할 수 있도록 설계했습니다.

---

## 핵심 원칙

| 합니다 | 하지 않습니다 (기본값) |
|---|---|
| 인물·관계·세력·장소·세계 규칙·물건·상대 순서 타임라인·시점 지식·복선·화 흐름·문체 **14개 축 78개 항목 검수** | 원고 자동 집필 및 **원고 파일 수정** |
| 관찰과 지적에 제출된 **원문 인용 대조** (원문에 없는 근거는 시스템이 거부) | 작가 확인 없는 임의 설정 확정 |
| 관계도·타임라인·스토리 흐름·복선 지도 **오프라인 HTML 대시보드 & 채팅 Mermaid 시각화** | 원격 저장소(GitHub, Google Docs) 몰래 쓰기 |
| 애매한 점을 **질문 창**으로 확인 후 승인된 내용만 설정 문서에 반영 | 작가에게 YAML, 내부 ID, 해시, Git 브랜치 노출 |
| 로컬 Git · 스냅샷 이력 보존 및 **로컬 문서 단위 되돌리기** | 검사하지 못한 항목을 "통과"로 숨기기 |

> **3계층 분리 아키텍처**: 작가가 자연어로 쓰는 **근거 원문**(설정집·줄거리·원고), 무엇이 확정인지 정하는 추가 전용 **승인 원장**(`.nh/decisions.jsonl`), 언제든 다시 만들 수 있는 **파생 색인**(`.nh/index/`)을 엄격하게 분리합니다.

---

## 검수 대시보드 미리보기 (`검수/한눈에.html`)

검수를 실행하면 인터넷 연결 없이 열리는 단일 오프라인 HTML 대시보드(`검수/한눈에.html`)와 Markdown 리포트(`검수/리포트.md`)가 함께 생성됩니다. Codex 앱에서는 링크를 눌러 내장 브라우저 패널에서 바로 열어 볼 수 있습니다.

| 설정 연결 그래프 (화 시점 슬라이더 · 지적 표시) | 작중 상대 순서 타임라인 & 서술 공개 표 |
| :---: | :---: |
| ![설정 연결 그래프](./plugin/assets/screenshots/graph.png) | ![타임라인](./plugin/assets/screenshots/timeline.png) |
| **스토리 흐름 (긴장도 곡선 · 분량 막대 · 화 카드)** | **복선 지도 & 상태별 보드** |
| ![스토리 흐름](./plugin/assets/screenshots/flow.png) | ![복선 지도](./plugin/assets/screenshots/promises.png) |

<details>
<summary>세계 설정 분류 트리 화면 더 보기</summary>

![세계 설정 분류](./plugin/assets/screenshots/world.png)

</details>

---

## 작가가 사용하는 방법

작품 폴더를 Codex 앱에서 연 뒤(또는 Google 문서 링크를 붙여 넣은 뒤) 평소 말투로 요청하면 됩니다. 작가에게 보이는 모든 응답은 해요체 한국어로 출력되며 내부 스킬·도구 이름이나 기술 용어를 노출하지 않습니다.

| 작가가 하는 말 | 일어나는 일 |
|---|---|
| `"이 폴더를 새 작품으로 시작해줘"` | 저장 방식(로컬 Git / 로컬 폴더만 / Google Docs) 선택, 작품 등록 및 첫 버전 기록 |
| `"내 소설은 구글 문서로 쓰고 있어. [홈 문서 링크]"` | 공식 Google Drive 플러그인으로 문서 수집, 판본 ID(`revisionId`) 기준 등록 |
| `"설정 정리해줘"` | 하위 에이전트들이 인물·관계·사건·규칙·복선·화 카드를 인용과 함께 추출하고 미확정 후보로 저장 |
| `"전체 검수해줘"` / `"3화 검수해줘"` | 14개 축 78개 항목 중 요청 범위에 해당하는 항목 검사, 근거를 담은 리포트와 `검수/한눈에.html` 생성 |
| `"남은 질문 보여줘"` | 모호한 설정·복선·이동 시간·호칭 등을 **질문 창**(선택지 + 자유 입력)에 최대 3문항씩 제시 |
| `"기록하고 설정집에도 반영해줘"` | 해석을 되읽어 확인 → 원장 기록 → 반영 위치 미리보기 승인 후 설정 문서의 알맞은 절에 한 줄 반영 |
| `"5화까지 관계도 보여줘"` / `"타임라인 보여줘"` | 공개 범위가 적용된 관계도, 달력 없는 상대 순서 타임라인, 긴장도·화 흐름 그림 생성 |
| `"복선 문서만 원래대로 돌려줘"` | 변경 이력 조회 후 선택한 로컬 문서만 해당 기록 직전 판본으로 되돌리기 (원고 제외) |

---

## 빠른 시작 및 설치 (macOS · Windows)

macOS와 Windows 11을 동등하게 지원합니다.

### 요구 사항

- **Codex 데스크톱 앱(ChatGPT 앱)** 또는 **Codex CLI 0.174 이상** (`mcp_tool` 훅 지원 버전)
- **Node.js 22 이상** (로컬 빌드 및 설치 스크립트 실행용; 플러그인 런타임 `bin/nh` · `bin/nh.cmd`는 Codex 앱 내장 Node도 자동 탐색합니다)
- **Git** *(선택)*: 아래 `git clone` 명령과 Git 이력 보존에 필요합니다. 저장소를 압축 파일로 받아 스냅샷 모드를 쓰면 Git이 필요 없습니다.
- **공식 Google Drive 플러그인** *(선택)*: Google Docs 모드를 사용할 때 Codex에 연결해 두면 별도 Google 인증 없이 바로 연동됩니다.

### 1. 플러그인 설치

아래처럼 복제하거나 [소스 ZIP](https://github.com/snowykr/novel-harness/archive/refs/heads/main.zip)을 받아 압축을 풀고 `package.json`이 있는 폴더에서 `npm ci`부터 실행합니다.

```sh
git clone https://github.com/snowykr/novel-harness.git
cd novel-harness
npm ci
node scripts/install-local.mjs
```

`install-local.mjs`는 다음 작업을 공식 `codex plugin` CLI로 안전하게 수행합니다(`config.toml`을 직접 수정하지 않습니다):

1. `scripts/build.mjs`로 `nh` 코어를 단일 번들(`plugin/dist/nh.mjs`)로 빌드
2. 플러그인 배포물(매니페스트, MCP 설정, 훅, 아이콘·스크린샷, OS별 런처, 스킬 파일) 누락 여부와 런처 줄바꿈 확인
3. 기존 `$CODEX_HOME/config.toml` 자동 백업 (`config.toml.nh-backup-<시각>`)
4. 저장소를 로컬 마켓플레이스(`novel-harness`)로 등록하고 `novel-harness@novel-harness` 설치·활성화
5. 기존 사용자 설정이 유실되지 않았는지 검증

```sh
# 빌드와 배포물 확인만 하고 설정은 바꾸지 않기
node scripts/install-local.mjs --dry-run

# 플러그인 제거 (작품 폴더와 .nh/ 기록은 그대로 보존)
node scripts/uninstall-local.mjs
```

### 정식 릴리스 자동 업데이트 (선택)

macOS와 Windows에서 **소스 저장소**의 `scripts/update.mjs`를 사용합니다. 배포 ZIP에는 관리 스크립트가 없습니다. Node.js 22 이상과 Codex가 필요합니다. `enable`은 로컬 개발판 대신 최신 공개 릴리스를 설치하고 매일 현지 시각 오전 10시에 새 버전을 확인하도록 사용자 계정에 예약합니다. 같은 버전이라도 관리 설치로 처음 전환할 때는 정식 파일로 교체합니다. 이후에는 더 높은 정식 버전만 자동 설치합니다.

```sh
node scripts/update.mjs check     # 설치 버전과 최신 정식 버전 확인
node scripts/update.mjs enable    # 정식 버전 설치 및 예약 켜기
node scripts/update.mjs apply     # 예약을 새로 만들지 않고 지금 설치·갱신
node scripts/update.mjs disable   # 설치를 유지하고 예약만 끄기
node scripts/update.mjs rollback  # 직전 설치 원본으로 한 번 복귀하고 예약 끄기
```

- 꺼져 있거나 로그아웃한 컴퓨터에서는 예약 시각에 실행되지 않을 수 있습니다. `apply`로 바로 확인할 수 있습니다. 예약은 플러그인을 제거하거나 비활성화하면 다시 설치하지 않습니다.
- 릴리스 ZIP과 SHA256SUMS는 같은 GitHub 저장소에서 받습니다. 체크섬은 전송 오류를 검출하며 별도 서명은 아닙니다. 기존 로컬 설치로 되돌리려면 해당 소스와 빌드를 유지하세요. 다른 Git 마켓플레이스 설치는 자동 전환하지 않습니다.
- Node.js 실행 경로가 바뀌거나 관리 스크립트 자체를 갱신할 때는 새 소스에서 `enable`을 다시 실행합니다. `install-local.mjs`는 개발판으로 전환하며 예약을 해제합니다. `uninstall-local.mjs`는 예약과 설치를 제거합니다.
- 자동 설치는 Codex를 강제로 재시작하지 않습니다. **업데이트 뒤에는 아래 절차로 훅을 다시 신뢰해야 합니다.**

### 2. 설치 후 필수: Codex 앱에서 훅 신뢰

1. Codex(ChatGPT) 앱을 **완전히 종료했다가 다시 엽니다.**
2. 입력창의 **Review hooks** 버튼(또는 **설정 › Hooks**)에서 `Novel Harness` 훅 4개를 **신뢰**(Trust)합니다.

> **참고**: Codex는 훅 신뢰를 플러그인 내용 해시(`trusted_content_hash`)에 묶어 관리합니다. 플러그인을 업데이트(재설치)한 뒤에는 Hooks 화면에서 다시 신뢰해야 원고 보호와 자동 보존 훅이 활성화됩니다. 마지막 작가 입력 기록이 없거나 30분보다 오래되면 MCP 상태 요약 등에 훅 신뢰 안내가 표시됩니다.

---

## 저장 방식 3가지

원문 위치와 이력 보존 방식을 작품에 맞게 선택할 수 있습니다.

| 모드 | 원문 위치 | 이력 보존 방식 | 특징 및 필요 조건 |
|---|---|---|---|
| **로컬 + Git** (`local-git`) | 내 컴퓨터 폴더 | 시스템 `git` 커밋 (`Nh-Op:` 트레일러로 작업 구분) | Git 설치 필요. 선택적으로 GitHub 비공개 백업 가능 |
| **로컬 폴더만** (`local-plain`) | 내 컴퓨터 폴더 | `.nh/s/` 내용 주소 방식 스냅샷 + manifest | Git 불필요. `Stop` 훅 실행 시 바뀐 문서 자동 스냅샷 |
| **Google Docs** (`gdocs`) | Google 문서 (홈 문서 링크 1개) | Drive 버전 기록 + 로컬 기록(Git 또는 스냅샷) | 공식 `google-drive` 플러그인 연동. 기본 읽기 전용, 쓰기 시 `requiredRevisionId` 검증 |

### 로컬 작품 폴더 구조

작가에게 보이는 폴더와 파일은 한국어 이름을 사용하며, 하네스 내부 데이터는 숨김 폴더 `.nh/`에만 저장됩니다.

```text
달의 성/
├── 설정집/                 # 인물, 세계 규칙, 장소·세력, 물건, 용어 (자연어 Markdown)
├── 줄거리/                 # 전체 스토리라인, 아크, 화별 구성 카드, 복선
├── 원고/                   # 1화.md, 2화.md … (설정 반영·되돌리기 대상에서 제외)
├── 아이디어/               # 미확정 메모 (검수 대상에서 제외)
├── 검수/                   # 생성물: 리포트.md, 한눈에.html, 그림/
├── AGENTS.md               # 훅이 없는 호스트에서도 지켜야 할 작품 폴더 최소 규칙
└── .nh/                    # 숨김 상태 디렉터리
    ├── decisions.jsonl     # 추가 전용 승인 원장 (승인 요청·관찰 여부와 기준 판본)
    ├── observations.json   # 추출된 관찰 및 인용 위치
    ├── questions.json      # 질문함 및 답변·반영 상태
    ├── index/              # 파생 색인 (언제든 재생성 가능)
    ├── receipts/           # 모델 판단 영수증 (검수 영수증은 index/runs/)
    ├── turns/              # 작가 발화 기록 (turns.jsonl)
    └── s/                  # 스냅샷 모드 이전본 보관 (Windows 260자 경로 제한 대비 짧은 경로)
```

---

## 처리 파이프라인과 78개 검수 카탈로그

```mermaid
flowchart LR
  Author["작가 (자연어 / 질문 창)"] --> Host["Codex 앱 · CLI<br/>스킬 10개 · 훅 4개"]
  Host --> Src["원문 어댑터<br/>로컬 파일 / Google Drive"]
  Src -->|"본문 + 위치 + 판본"| Core["nh Core (MCP + CLI)"]
  subgraph Pipeline["추출 → 검증 → 확인 → 검사"]
    direction TB
    P1["1. 분량·의존성 기반 추출 계획<br/>(명단 → 설정·줄거리 → 연속 화)"]
    P2["2. 원문 인용 엄격 대조<br/>(지어낸 근거 차단)"]
    P3["3. 작가 확인 · 질문 루프<br/>(승인 원장 decisions.jsonl)"]
    P4["4. 14개 축 78개 항목 검수<br/>(코드 + 모델 판단 패스)"]
    P1 --> P2 --> P3 --> P4
  end
  Core --> Pipeline
  Pipeline --> Out["검수 리포트 · 한눈에.html<br/>관계도 · 타임라인 · 흐름 · 복선"]
```

### 판정 원칙

- **오류**: 관련된 사실과 규칙이 **모두 작가가 확정한 근거**일 때만 붙입니다.
- **의심**: 미확정 관찰이 하나라도 섞여 있는 충돌은 단정하지 않고 `의심`으로 표시합니다.
- **주의 / 참고**: 의도 확인이 필요한 항목이나 문체·호흡·분량 개선 제안입니다.
- **검사하지 않음**: 문서를 못 읽었거나 선행 답변·모델 판단이 빠진 칸은 절대 통과로 집계하지 않고 사유와 해결 방법을 함께 보여 줍니다.

### 14개 검수 축 · 78개 검사 요약

검사 방식은 **코**(결정론적 코드), **추**(모델 추출 → 인용 대조 → 코드 판정), **판**(원문 대조 모델 판단 + 영수증)으로 역할을 나눕니다.

| 축 | 개수 | 주요 검사 항목 |
|---|---:|---|
| **원문 무결성** (`source`) | 6 | 읽기 완료 여부, 인용 원문 일치, 미분류 문서, 동기화 충돌 사본, 정규화 이름 충돌, 확정 설정 이탈 |
| **대상·엔티티** (`entity`) | 4 | 동명이인 구분, 별칭 충돌, 설정집 미등록 빈출 대상, 없는 대상 참조 |
| **인물** (`character`) | 3 | 외형 배타값 충돌, 부상·실명·투옥 상태 연속성, 계기 없는 동기 반전 |
| **관계** (`relation`) | 6 | 대칭 관계 상충, 방향·대칭 모호, 배타 관계 중첩, 계기 없는 관계 변화, 종료된 관계의 현재형 상호작용, 적대 세력 간 무근거 협력 |
| **세력** (`faction`) | 4 | 배타 세력 동시 소속, 지휘 계통 순환·수장 중복, 세력 간 입장 변화 근거, 적 영토 내 자유 이동 |
| **장소** (`place`) | 3 | 경로 이동 시간 상충, 방위·포함 관계 모순, 파괴된 장소 재등장 |
| **세계 규칙** (`rule`) | 5 | 규칙 조건 위반, 대가 누락(같은 화 뒤쪽 묘사 포함), 적용 대상 이탈, 설정집 내부 규칙 자가 모순, 사회 제도 위반 반응 |
| **물건** (`item`) | 4 | 소유 이력 단절, 동시 두 장소 존재, 파괴된 물건 재사용, 물건 성질 위반 |
| **스토리 구조** (`structure`) | 8 | 전제 4요소 공백, 아크 미배정 화, 화별 목표·갈등·전환·결과, 다음 화 훅, 화 카드 계획 대비 원고, 긴장도 정체, 분량 편차, 작품 기준값 |
| **지식·공개** (`knowledge`) | 6 | 독자 조기 공개, POV 시점 누수, 사실 vs 소문 구분, 습득 장면 누락, 이미 아는 정보 재학습, 독자용 내보내기 스포일러 누출 |
| **복선** (`promise`) | 6 | 회수 계획 없음, 장기 방치(작품 맞춤 기준), 계획 시점 경과, 과회수, 심지 않은 회수, 부분 회수 |
| **용어·호칭** (`term`) | 5 | 용어 표기 변형(예: 월령석/월영석), 허용 밖 호칭, 관계 변화 없는 호칭 변경, 말투 등급 이탈, 미설명 고유 용어 |
| **문체** (`style`) | 5 | 문장 길이·대사 비율 지표(작가 확정 견본 기반), 긴 설명 문단, 금지 표현, 문체 가이드, 맞춤법·띄어쓰기 |
| **상대 순서 타임라인** (`timeline`) | 13 | 달력 없는 상대 순서 순환, 사건 간격 모순(STN), 대략 간격 긴장, 이동 시간 위반, 동시 두 곳 존재, 규칙 재사용 주기, 치유·수련 과정 기간, 나이·수명 모순, 인과 선행, 사망 후 행동, 습득 전 정보 사용, 회상 표지 누락, 기준 사건 불명확 |

---

## 질문 루프와 설정집 반영

검수나 정리 도중 판정을 바꾸는 애매한 지점이 나오면 추측해서 단정 짓지 않고 **질문함**에 모읍니다.

1. **묶음 질문**: 같은 근거·인물·축끼리 묶어 한 번에 최대 3문항씩 앱의 **질문 창**(추천 선택지 + 자유 입력)으로 묻고, 질문 창이 없으면 채팅으로 묻습니다.
2. **되읽기 확인 & 원장 기록**: 작가가 답하면 해석을 한 번 되읽어 확인한 뒤, `.nh/decisions.jsonl`에 기록합니다. 턴 기록과 대조된 작가 발화는 증거로 함께 남깁니다. 답변은 즉시 다음 검수 판정에 반영됩니다(예: 이동 시간 질문에서 *"표현 그대로예요"* → 지적 확정, *"설정 쪽이 틀렸어요"* → 정리).
3. **정확한 위치에 미리보기 반영**: 설정집·줄거리 반영 전 어느 문서의 어느 절에 무슨 문장이 들어갈지 미리보기를 보여 주고 승인을 받습니다.
   - 인물 질문 → 해당 인물 제목 아래 소제목(`부르는 말`, `지금 상태` 등)
   - 이동·순서 질문 → 주제 절(`가는 길과 걸리는 시간` 등) 끝
4. **재추적 마커 & 판본 보호**: 로컬 문서에는 HTML 주석(`<!-- nh:... -->`), Google Docs에는 `createNamedRange`와 `requiredRevisionId`를 걸어 반영한 뒤 다시 읽어 검증합니다. 같은 문서에 두 번째 답을 이어서 반영할 때도 방금 추가한 줄로 인한 판본 이동은 자동으로 추적하며, 작가가 다른 곳을 고쳤을 때만 다시 질문합니다.

---

## 플러그인 구성 및 아키텍처

모든 실제 동작(읽기·인용 검증·색인·검사·질문·반영·시각화·이력)은 TypeScript(Node 22)로 작성해 한 파일(`plugin/dist/nh.mjs`)로 번들한 **`nh` 코어**가 담당합니다. 플러그인의 스킬·훅·MCP 서버는 모두 이 코어를 호출하는 얇은 어댑터입니다.

### 스킬 10개 (`plugin/skills/`)

| 스킬 | 역할 | 쓰기 여부 |
|---|---|---|
| `novel-start` | 새 작품 등록, 저장 방식 선택, 첫 스캔 및 기준 버전 기록 | 등록·초기 기록 |
| `novel-organize` | 분량·의존성 기반 추출 계획 실행, 후보 저장 및 핵심 질문 | 후보 저장 |
| `novel-review` | 14개 축 78개 항목 검수, 모델 판단 패스, 리포트·대시보드 생성 | 읽기 전용(생성물 출력) |
| `novel-questions` | 질문함 묶음 질문, 답변 기록, 작품 기준값 추천, 설정집·줄거리 반영 | 승인 시 기록·반영 |
| `novel-confirm` | 미확정 후보 및 재확인 항목의 근거·영향 안내 후 확정·기각 | 승인 시 확정·기각 |
| `novel-graph` | 인물·세력·장소·물건·규칙 설정 연결 그래프 및 N화 시점 관계도 | 읽기 전용 |
| `novel-timeline` | 달력 없는 작중 상대 순서 타임라인 및 서술 공개 시점 정리 | 읽기 전용 |
| `novel-flow` | 아크·화 카드·긴장도 곡선·분량 점검 및 화 순서 재배치 시뮬레이션 | 읽기 전용 |
| `novel-history` | 변경 이력 조회, 되돌리기 미리보기, 전체/문서 단위 되돌리기 | 승인 시 되돌리기 |
| `novel-gdocs` | 공식 Google Drive 플러그인 연동 읽기·검수·승인 댓글·반영 | 기본 읽기 전용 |

### 훅 4개 (`plugin/hooks/hooks.json`)

| 이벤트 | 표시 이름 | 동작 |
|---|---|---|
| `SessionStart` | 작품 상태 확인 중 | 현재 폴더에서 작품을 찾아 상태 요약·규칙·경로를 주입 |
| `UserPromptSubmit` | 요청 기록 중 | 작가 발화 및 질문 창 응답 블록을 `.nh/turns/turns.jsonl`에 기록 |
| `PreToolUse` (`Bash`, `apply_patch`) | 원고 보호 확인 중 | 셸 리다이렉트·인터프리터·패치로 `원고/`·`설정집/`·`줄거리/`·`.nh/`에 직접 쓰는 시도를 차단 |
| `Stop` | 바뀐 파일 보존 중 | 바뀐 작가 문서와 `.nh/` 보존 상태를 자동 체크포인트 + 미응답 질문 창이 있으면 턴 종료를 한 번 막아 창 유지 |

### MCP 도구 33개 (`plugin/.mcp.json`)

MCP 서버 `novel-harness`는 `./bin/nh mcp`(Windows는 `PATHEXT`로 `./bin/nh.cmd`)로 기동하며 33개 도구를 제공합니다. **6개 도구**는 `approval_mode: "prompt"`로 호스트에 승인을 요청합니다.

- **등록·상태·원문 (5)**: `nh_init`, `nh_status`, `nh_scan`, `nh_source_put`, `nh_source_get`
- **추출·관찰·확정 (5)**: `nh_extract_plan`, `nh_roster`, `nh_observe_submit`, `nh_observations`, `nh_confirm` *(승인 요청)*
- **검수·판단 (5)**: `nh_check`, `nh_findings`, `nh_coverage`, `nh_judgment_tasks`, `nh_judgment_submit`
- **질문·기준값·반영 (10)**: `nh_questions_list`, `nh_questions_next`, `nh_answer` *(승인 요청)*, `nh_question_defer`, `nh_question_dismiss` *(승인 요청)*, `nh_settings_recommend`, `nh_recommendation_submit`, `nh_reflect_preview`, `nh_reflect` *(승인 요청)*, `nh_reflect_ack` *(승인 요청)*
- **시각화·내보내기 (4)**: `nh_render`, `nh_view`, `nh_export_reader`, `nh_visualize`
- **이력·되돌리기·훅 (4)**: `nh_history`, `nh_restore_preview`, `nh_restore` *(승인 요청)*, `nh_hook`

### 플러그인 아이콘 및 시각 에셋 (`plugin/assets/`)

Codex 플러그인 카탈로그와 입력창(Composer), 오프라인 대시보드에서 일관된 비주얼로 표시되도록 아이콘과 스크린샷을 포함합니다.

| 파일 | 용도 |
|---|---|
| `plugin/assets/logo.png` | Codex 플러그인 대표 앱 아이콘 (512×512 RGBA PNG, 라이트·다크 공용) |
| `plugin/assets/logo.svg`, `logo-dark.svg` | 벡터 브랜드 마크 (라이트·다크 테마) |
| `plugin/assets/composer-icon.svg`, `composer-icon-dark.svg` | Codex 입력창용 단색 벡터 아이콘 (라이트·다크 테마) |
| `plugin/assets/screenshots/*.png` | 플러그인 카탈로그 미리보기용 실제 검수 대시보드 스크린샷 5종 |
| `docs/assets/app-icon.png` | README 및 문서용 앱 아이콘 |

---

## 안전장치

1. **원고 보호**: `PreToolUse` 훅은 `Bash`·`apply_patch`에서 감지한 보호 폴더 쓰기를 차단합니다. 훅이 꺼지거나 실패하면 차단하지 않으며, 변수로 지정한 경로 등은 놓칠 수 있습니다. `AGENTS.md`는 행동 지침이지 쓰기 잠금이 아닙니다. 설정 반영과 되돌리기에서 원고는 제외됩니다.
2. **승인 요청과 증거**: MCP 서버는 호스트가 승인 창을 표시했는지 확인할 수 없습니다. 원장에는 턴 기록(`turns.jsonl`)과 대조한 작가 발화와, 증거 없이 승인만 요청한 경우(`requested-not-observed`)를 구분해 기록합니다. `nh_reflect_ack`는 Google Docs 반영 확인이지 추가 승인 증거가 아닙니다.
3. **Google Docs 낙관적 잠금**: 기본 읽기 전용이며, 작가가 승인한 반영만 `requiredRevisionId`를 걸어 실행한 뒤 문서를 다시 읽어 반영 여부를 확인합니다.

---

## CLI 사용법 및 개발

플러그인 없이 터미널에서도 `nh` 코어의 기본 명령을 직접 실행할 수 있습니다.

```sh
# 빌드 (plugin/dist/nh.mjs 생성)
npm run build

# CLI 도움말 및 주요 명령
./plugin/bin/nh --help
./plugin/bin/nh init "달의 성" --mode local-git --title "달의 성"
./plugin/bin/nh status --workspace "달의 성"
./plugin/bin/nh scan --workspace "달의 성"
# scan은 관찰을 만들지 않습니다. 설정 정리 후 obs-001을 실제 관찰 ID로 바꾸세요.
./plugin/bin/nh confirm obs-001 --workspace "달의 성"
./plugin/bin/nh history --limit 20 --workspace "달의 성"
```

### 타입 검사 및 테스트

```sh
npm run typecheck
npm test

# 실제 Codex CLI 종단 간 검증 (임시 CODEX_HOME 사용, 기본 테스트에서는 건너뜀)
NH_E2E_CODEX=1 npx vitest run test/e2e-codex.test.ts
```

---

### GitHub Actions와 릴리스

- [CI](https://github.com/snowykr/novel-harness/actions/workflows/ci.yml)는 PR의 최신 커밋과 `main`·`develop` 푸시를 검사합니다. Node.js 22에서 워크플로 문법, 타입, 빌드를 확인하고 Linux(x64·arm64), macOS, Windows에서 테스트와 CLI 실행을 검증합니다.
- 릴리스 준비 시 `package.json`, `package-lock.json`, `plugin/.codex-plugin/plugin.json`의 버전을 맞춥니다. 해결한 이슈가 있으면 `releases/X.Y.Z.json`에 `{"issues":[12,34]}`처럼 번호를 적습니다. `main` 반영 시 댓글이 달리고 공개 릴리스 이후 종료됩니다. PR과 `release-hold` 라벨이 붙은 이슈는 제외합니다. 자동 종료를 릴리스까지 미루려면 PR에는 `Fixes` 대신 `Refs`를 사용합니다.
- `main` 푸시 CI가 통과한 뒤 [Release](https://github.com/snowykr/novel-harness/actions/workflows/release.yml)를 `main`에서 `version=X.Y.Z`, `dry_run=true`로 실행하면 발행 없이 ZIP과 SHA256SUMS를 확인할 수 있습니다. 태그가 없으면 해당 `main` 커밋을 사용합니다. ZIP에는 빌드된 로컬 마켓플레이스와 플러그인이 들어갑니다. 위 소스 설치용 ZIP과 다릅니다.
- 검증한 커밋에 `vX.Y.Z` 태그를 붙여 푸시하면 GitHub Release를 발행합니다. 복구는 `main`에서 같은 버전과 `dry_run=false`로 실행합니다. 기존 공개 파일은 덮어쓰지 않습니다. `develop`이 있고 동기화가 필요할 때만 `backmerge/X.Y.Z` 브랜치를 준비합니다. PR은 직접 열어 검토합니다.
- 릴리스 공개 및 파일 검증 후 최신 정식 버전의 마켓플레이스만 `stable` 브랜치로 동기화합니다. Git 마켓플레이스용이고 위 자동 업데이트는 Git 없이 같은 릴리스의 ZIP을 사용합니다.
- [Release issues](https://github.com/snowykr/novel-harness/actions/workflows/release-issues.yml)는 `main`에서 같은 버전으로 미리보기 또는 재실행할 수 있습니다. 공개 후에는 태그에 포함된 이슈 목록을 사용합니다.

## 검증 현황 및 알려진 한계

- **실제 Codex(ChatGPT) 앱 종단 간 검증** (픽스처 `fixtures/달의-성` 기준):
  - **macOS**: 로컬 Git 모드, Google Docs 모드, 기본 권한 승인 창(Allow/Deny) 검증 완료
  - **Windows 11**: 로컬 모드, 호스트 동시 실행 슬롯(4슬롯) 분할 판단, Google Docs 모드 전체 루프(시작 → 검수 → 질문 창 → 답변 → 설정집 구글 문서 반영 → 재읽기 검증) 완료
- **알려진 한계**:
  - `Stop` 훅의 미응답 질문 창 턴 유지 막기는 단위 테스트와 실제 세션 로그 재생으로 검증했으며, 실제 앱 실행에서는 모델이 스스로 턴을 열어 두어 발동할 상황이 아직 발생하지 않았습니다.
  - 일부 모델은 질문 창 응답을 기다릴 때 긴 `sleep` 한 번 대신 60초 단위로 나누어 대기해 대기 중 호출이 반복될 수 있습니다.
  - MVP 범위에서는 자체 LLM 오케스트레이터, 벡터 DB/RAG, 별도 전용 데스크톱 앱을 의도적으로 제외했습니다.

---

## 관련 문서

### 설계 문서 (`docs/design/`)
- [전체 아키텍처 설계 계획](./docs/design/architecture-plan.md)
- [문서 구조화 축 & 78개 검수 카탈로그](./docs/design/structure-and-review-axes.md)
- [달력 없는 상대 순서 모델 & 설정 정합 게이트](./docs/design/relative-order-gate.md)
- [질문 → 답변 → 문서 반영 루프](./docs/design/question-loop.md)
- [macOS · Windows 동등 지원 및 배포](./docs/design/platform-support.md)

### 개발 · 검증 문서 (`docs/dev/`)
- [로컬 설치 및 Codex 종단 간 안내](./docs/dev/install.md)
- [코어 · MCP · 훅 상세 계약](./docs/dev/contract.md)
- [Codex 데스크톱 앱 실사용 검증 리포트 (macOS · Windows)](./docs/dev/e2e-app-report.md)
- [Codex CLI 종단 간 검증 리포트](./docs/dev/e2e-cli-report.md)
