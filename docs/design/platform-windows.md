# Windows를 M0부터 1급으로: 배포·크로스플랫폼 규칙·CI·스파이크

> 위치: `architecture-plan.md` §2(배포), §3(저장 모드), §9(훅·패키징), §10(M0), §11-5(SEA 대상 플랫폼)를 보완한다. 함께 보는 문서: `structure-and-review-axes.md`(커버리지 사유 코드), `question-loop.md`(답을 문서에 다시 쓰는 경로), `relative-order-gate.md`.
> 조사일 2026-12-17. 출처를 붙이지 않은 문장은 설계 판단이다. Windows 실기기에서 아직 확인하지 않은 것은 **미검증**으로 적었다.

## 0. 결론

1. **M0 배포는 "JS 번들 + 호스트 Node + 런처(`bin/nh`, `bin/nh.cmd`)"로 한다.** OpenAI가 Codex 앱에 넣어 둔 플러그인도 같은 방식이다(§1 E4). 이 방식이면 코드 서명, SmartScreen, 아키텍처별 빌드가 필요 없고 macOS와 Windows에서 같은 산출물 하나로 돈다.
2. **서명된 단일 실행 파일 `nh.exe`는 M1에 만든다.** Claude Code와 Codex CLI 사용자, 호스트 Node가 없는 환경을 위해서다. 도구는 `bun build --compile`을 1순위로 검토하고, 대안은 Node SEA다. 둘 다 Windows x64/arm64 교차 빌드를 실측했다(§2.2). 그래서 architecture-plan §11-5의 "Windows 포함 시점"은 **M0(런처)·M1(exe)**로 답한다.
3. **훅은 셸 스크립트로 만들지 않는다.** 모든 훅을 `nh hook <event>` 호출 한 줄로 둔다. Codex는 Windows에서 훅을 `cmd.exe /C`로 실행하므로 `commandWindows`를 따로 적는다(§1 E6).
4. **Windows의 저장 기본값은 local-plain(Git 끔)이다.** Git 켬은 Git이 이미 있거나 작가가 고를 때만 쓴다. OneDrive로 동기화되는 폴더는 처음 열 때 한 번 경고한다(§4).
5. **CI는 M0부터 `windows-latest` + `macos-latest` + `ubuntu-latest`로 돌린다.** 픽스처에는 한글 파일명, CRLF, BOM, 260자 넘는 경로를 넣는다(§5).

## 1. 조사 결과

| # | 사실 | 출처 | 상태 |
|---|---|---|---|
| E1 | Windows용 ChatGPT 데스크톱 앱(Codex 포함)은 PowerShell과 네이티브 샌드박스에서 동작하고 플러그인·스킬을 지원한다. WSL2 에이전트는 선택 사항이다. 설치는 MS Store(`winget install --id 9PLM9XGG6VKS -s msstore`)로 한다 | https://learn.chatgpt.com/docs/windows/windows-app.md | 문서 |
| E2 | 샌드박스는 `mxc`(Win11 24H2 26100.9278+ 권장), `elevated`(관리자 승인 필요), `unelevated` 세 가지다. 권장은 Windows 11이고 Windows 10 1809+는 best effort다 | https://learn.chatgpt.com/docs/windows/windows-sandbox.md | 문서 |
| E3 | 앱의 Git 기능(리뷰 패널)은 네이티브 Git이 있어야 쓸 수 있다. 문서는 `winget install Git.Git`을 안내한다. PowerShell 실행 정책 오류(`npm.ps1 cannot be loaded`)도 알려진 문제다 | E1 문서 | 문서 |
| E4 | 앱 번들 플러그인 `codex-app-tools`의 `.mcp.json`은 `"command": "./scripts/launch_codex_app_tools_mcp"`와 `"cwd": "."`를 쓴다. 같은 폴더에 확장자 없는 sh 런처와 `.cmd` 런처가 함께 있다. `.cmd`는 Node를 `CODEX_MCP_NODE_PATH` → `%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe` → `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe` → PATH 순서로 찾는다 | 로컬 `/Applications/ChatGPT.app/Contents/Resources/plugins/openai-bundled/plugins/codex-app-tools/{.mcp.json,scripts/}` | macOS에서 파일 확인. Windows 앱에 같은 Node가 들어 있는지와 확장자 없는 command가 `.cmd`로 풀리는지는 **미검증** |
| E5 | macOS 앱에는 Node 24.24.0(`cua_node`, manifest `node_version: 24.24.0-cua.1`)이 들어 있다. 공개 문서에 `CODEX_MCP_NODE_PATH`는 나오지 않는다 | 로컬 `.../Resources/cua_node/manifest.json`. `learn.chatgpt.com/docs/extend/mcp.md`에 해당 변수가 없음 | 비공개 계약이라 바뀔 수 있음 |
| E6 | Codex 훅의 `command`는 문자열이다. Windows에서는 `%COMSPEC%`(없으면 `cmd.exe`) `/C "<command>"`로 실행하고, Unix에서는 `$SHELL -lc`로 실행한다. `commandWindows`로 Windows용 명령을 따로 줄 수 있다. 플러그인 훅에는 `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT` 환경변수가 들어온다. 훅은 해시 기준으로 신뢰 승인을 받아야 하고, 앱에서는 "Review hooks"로 승인한다 | `openai/codex` `codex-rs/hooks/src/engine/command_runner.rs`(커밋 09f5a3c) `build_command`/`default_shell_program`. https://learn.chatgpt.com/docs/hooks.md. https://developers.openai.com/plugins/build/plugins.md | 소스·문서 |
| E7 | 그래서 문서 예시 `python3 ${PLUGIN_ROOT}/...`는 cmd.exe에서 변수가 펼쳐지지 않는다. Windows에서는 `%PLUGIN_ROOT%`를 써야 한다 | E6에서 추론 | **미검증**(S3) |
| E8 | Codex CLI는 `codex-x86_64-pc-windows-msvc.exe`와 `codex-aarch64-pc-windows-msvc.exe`를 네이티브로 배포한다(rust-v0.178.0, 2026-12-15) | `gh release view` openai/codex | 확인 |
| E9 | Claude Code는 Windows에서 네이티브로 돈다(Win10 1809+). Git for Windows는 선택 사항이고, 없으면 PowerShell 도구를 쓴다. 훅은 `args`가 있으면 exec form(셸 없음)으로 실행된다. 이때 `.cmd`/`.bat`은 실행할 수 없고 실제 `.exe`여야 한다. shell form은 Git Bash에서, 없으면 PowerShell에서 실행된다 | https://code.claude.com/docs/en/setup.md, https://code.claude.com/docs/en/hooks.md("Exec form and shell form") | 문서 |
| E10 | `google-drive` 플러그인 0.1.7에는 `.mcp.json`이 없다. 스킬과 `.app.json`(`connector_5f3c…`)만 있다. 원격 커넥터는 호스트가 제공하므로 OS에 의존하지 않는다 | 로컬 `~/.codex/.tmp/plugins/plugins/google-drive/` | Windows에서 실제 호출은 **미검증**(S6) |
| E11 | Node SEA는 Stability 1.1이다. CI에서 정기 테스트하는 플랫폼은 Windows, macOS arm64, Linux다. v25.5.0부터 `--build-sea`가 생겼다. 교차 빌드할 때는 `useCodeCache`/`useSnapshot`을 꺼야 한다. 네이티브 애드온(`.node`)은 asset을 임시 폴더에 풀어서 로드한다. 주입하면 원래 서명이 깨지므로 다시 서명해야 한다 | https://nodejs.org/api/single-executable-applications.md | 문서 |
| E12 | isomorphic-git(순수 JS, MIT)는 v1.45.13(2026-12-16)으로 활발히 관리된다 | GitHub API, `LICENSE.md` | 확인 |
| E13 | GitHub Actions의 `windows-latest`는 Windows Server 2025 x64다. `windows-11-arm`(arm64) 러너도 있다. `macos-latest`는 macOS 26 arm64다 | https://github.com/actions/runner-images README | 확인 |
| E14 | Windows에서 숨김 속성 파일을 `'w'`로 열면 `EPERM`. `fs.rm`의 `maxRetries`가 `EBUSY`/`EPERM`을 재시도 대상으로 둔다 | nodejs/node `doc/api/fs.md` | 문서 |
| E15 | 일반 Windows 사용자 가운데 Git for Windows 설치 비율 | 자료 없음 | **미검증**. 대부분 미설치라고 가정한다 |

## 2. 배포 경로

### 2.1 후보 비교

| 경로 | Windows 동작 | 서명/SmartScreen | 크기 | 의존 | 판정 |
|---|---|---|---|---|---|
| A. JS 번들 + 호스트 Node + `bin/nh`·`bin/nh.cmd` | Codex 앱: 앱 내장 Node(E4, Windows는 미검증) | 우리 바이너리가 없어서 해당 없음 | 수 MB | 비공개 변수(E5), PATH node 폴백 | **M0 채택** |
| B. bun `--compile` exe | 한 러너에서 x64/arm64 교차 빌드 성공(§2.2) | Authenticode 서명 필요 | 79~89 MB | Node 호환성은 의존성별 확인 필요(미검증) | **M1 1순위** |
| C. Node SEA exe | 교차 주입 성공(§2.2). 정식 Node 런타임 | 주입 뒤 재서명 필수(E11) | 87 MB | `@resvg/resvg-js` 같은 네이티브 애드온은 임시 폴더에 풀어 로드 → 백신 탐지 위험 | M1 대안 |
| D. deno `compile` | x64/arm64 교차 빌드 성공 | 서명 필요 | 74~80 MB | npm 호환 계층 | 보류 |
| E. npm 패키지(`npx`) | 사용자가 Node를 설치해야 함. PowerShell 실행 정책 오류(E3) | — | — | 비개발자에게 부적합 | 기각 |
| F. pkg | `vercel/pkg`는 보관됨, `yao-pkg/pkg` 포크(GitHub API) | 서명 필요 | — | 커뮤니티 포크 | 기각 |

플러그인 하나에 모든 플랫폼 exe를 넣으면 300 MB가 넘는다. 그래서 B/C는 **플랫폼별 패키지**로 나누거나, 첫 실행 때 `PLUGIN_DATA`로 내려받아 해시를 대조하는 방식 가운데 하나를 고른다. 마켓플레이스가 플랫폼별 패키지를 지원하는지는 **미검증**(S7)이다.

### 2.2 교차 빌드 실측(macOS arm64 호스트, 한 줄짜리 hello)

| 산출물 | 결과 | 크기 |
|---|---|---|
| `node --experimental-sea-config` + `node-v22.23.5-win-x64/node.exe` + postject | PE32+ x86-64. "signature seems corrupted" 경고(서명 무효화) | 87.2 MB |
| `bun build --compile --target=bun-windows-x64` (bun 1.4.0) | PE32+ x86-64 | 88.8 MB |
| `--target=bun-windows-arm64` | PE32+ Aarch64 | 78.6 MB |
| `deno compile --target x86_64-pc-windows-msvc` (2.9.8) | PE32+ x86-64 | 80.4 MB |
| `--target aarch64-pc-windows-msvc` | PE32+ Aarch64 | 73.6 MB |

`file` 명령으로 형식만 확인했다. **Windows에서 실행하는 것은 미검증**이다(S8).

### 2.3 M0 패키지 선언

```
novel-harness/
├── dist/nh.mjs                 # esbuild 단일 번들. 런타임 의존은 node: 내장 모듈만
├── bin/nh                      # sh 런처(LF, 실행 비트)
├── bin/nh.cmd                  # cmd 런처(ASCII 전용, CRLF)
├── .mcp.json                   # {"mcpServers":{"novel-harness":{"command":"./bin/nh","args":["mcp"],"cwd":"."}}}
├── hooks/codex.json            # .codex-plugin/plugin.json의 "hooks"로 지정(command + commandWindows)
└── hooks/hooks.json            # Claude Code용(exec form, M1부터 nh.exe)
```

- **런처 탐색 순서**(sh와 cmd가 같은 순서): `NH_NODE` → `CODEX_MCP_NODE_PATH` → E4의 앱 내장 경로 → PATH의 `node`(major 22 이상) → 실패. 실패하면 stderr에 한국어 한 줄을 쓴다: "실행에 필요한 구성 요소를 찾지 못했어요. Codex 앱을 최신으로 업데이트해 주세요." 비공개 변수에 기대는 부분은 런처 한 곳에만 둔다. M1에서 exe가 생기면 런처가 exe를 먼저 찾는다.
- **`.cmd`에는 사용자 문자열을 넘기지 않는다.** `%*`로 전달하는 인자는 `mcp`, `hook session-start`처럼 고정된 ASCII만 쓴다. 경로와 원고 텍스트는 stdin JSON이나 MCP 메시지로 넘긴다. cmd는 `% ^ & "`를 망가뜨리고, 한국어 Windows의 OEM 코드페이지는 949이기 때문이다.
- **Codex 훅**: `{"type":"command","command":"\"$PLUGIN_ROOT/bin/nh\" hook stop","commandWindows":"\"%PLUGIN_ROOT%\\bin\\nh.cmd\" hook stop","timeout":30}`. `PLUGIN_ROOT`에 공백이나 한글이 있어도 동작해야 한다(S3).
- **Claude Code 훅**(M1): `{"type":"command","command":"${CLAUDE_PLUGIN_ROOT}/bin/nh.exe","args":["hook","stop"]}`. exec form이라 셸과 따옴표 문제가 없다. 단, `.cmd`는 이 형식으로 실행할 수 없으므로(E9) Claude Code의 Windows 지원은 exe가 나오는 M1부터다.

## 3. 크로스플랫폼 엔지니어링 규칙

core의 파일 I/O는 모두 `fsx` 모듈 하나를 거친다. lint로 `fs` 직접 import를 금지한다.

| ID | 규칙 | 이유·예 | 테스트 |
|---|---|---|---|
| W-01 | 경로는 `node:path`(플랫폼 기본)로만 합친다. 문자열 `'/'` 연결과 `startsWith('/')` 판정을 금지한다. 저장하는 상대경로는 `/` 구분자로 정규화하고, 열 때 `path.join`으로 바꾼다 | `decisions.jsonl`의 `doc`이 `원고\3화.md`면 macOS에서 못 찾는다 | 양 OS에서 같은 원장으로 열기 |
| W-02 | **NFC**: 색인 키, locator `doc`, `dedupKey`, 별칭 비교는 모두 `normalize('NFC')`로 한다. 디스크 접근은 디렉터리를 나열해서 얻은 실제 이름으로 한다 | macOS에서 만든 zip이나 동기화 폴더에서 `이서하.md`가 NFD로 들어오면 같은 인물이 둘로 갈린다 | NFD 파일명 픽스처 |
| W-03 | **텍스트 정규화 해시**: `normSha` = BOM 제거 → CRLF/CR을 LF로 → NFC → sha256. `charStart`/`charEnd`는 정규화된 텍스트 기준이다. 원고가 바뀌었는지는 별도의 `rawSha`(바이트 그대로)로 판단한다 | 같은 원고를 Windows와 macOS에서 열어도 `question-loop.md`의 `doc + quote sha256`과 승인 결합이 깨지지 않아야 한다 | CRLF·BOM 원고 → 같은 normSha |
| W-04 | 작가 문서에 다시 쓸 때(`question-loop.md` §3)는 원래 파일의 BOM 유무, 줄바꿈 종류, NFC/NFD를 그대로 지킨다. core가 새로 만드는 파일은 UTF-8, BOM 없음, LF다. 예외: CSV 내보내기는 Excel 때문에 BOM을 붙인다 | 메모장으로 저장한 BOM+CRLF 파일에 LF 줄이 섞이면 diff가 전부 바뀐다 | 반영 전후 바이트 비교 |
| W-05 | **파일명 생성 규칙**: `<>:"/\|?*`와 제어문자를 바꾸고, 끝의 점과 공백을 없앤다. `CON PRN AUX NUL COM1-9 LPT1-9`(확장자가 붙어도)를 피하고, 한 구성요소는 UTF-16 기준 255 이하로 자른다 | 화 제목 "1화: 시작?"으로 리포트 파일을 만들면 Windows에서 실패한다 | 예약어·콜론 픽스처 |
| W-06 | **긴 경로**: 스냅샷은 원래 디렉터리 구조를 따라 만들지 않는다. `.nh/s/<op8자>/<sha 앞 2자>/<sha>` 형식의 내용 주소로 저장하고 원래 경로는 manifest에 적는다. 그 밖에 260자를 넘는 경로가 생기면 쓰기 전에 경고한다 | `C:\Users\홍길동\OneDrive - 회사\문서\달의 성\.nh\snapshots\…`는 금방 260자를 넘는다. Node 자체가 긴 경로를 처리하는지는 미검증이고, 탐색기·Git은 기본 설정에서 실패한다 | 300자 경로 픽스처 |
| W-07 | **원자적 교체**: 같은 폴더의 임시 파일에 쓴다 → fsync → rename. Windows에서 `EPERM`/`EACCES`/`EBUSY`가 나면 지수 백오프로 최대 10회(합계 약 3초) 재시도한다. 그래도 실패하면 임시본을 남기고 `미보존`으로 표시한 뒤, 다음 쓰기 전에 복구한다 | 백신, OneDrive, 검색 색인기가 파일을 잠깐 연다 | 파일을 열어 둔 채 쓰기 |
| W-08 | **락**: `.nh/lock`을 `wx`(배타 생성)로 만들고 pid·시작 시각·호스트명을 적는다. 오래된 락은 pid가 살아 있는지로 판정한다. `flock`이나 advisory 락에 기대지 않는다. `decisions.jsonl`에는 락 안에서 한 줄을 한 번의 `write`로 추가한다 | Windows에는 POSIX advisory 락이 없다 | 두 프로세스 동시 확정 |
| W-09 | **대소문자**: 색인 키 충돌은 `NFC + toLowerCase`로 검사한다. `3화.md`와 `3화.MD`처럼 이것만 다른 두 문서는 같은 문서로 합치지 않고 묻는다 | NTFS와 APFS는 기본으로 대소문자를 구분하지 않는다 | 대소문자 쌍 픽스처 |
| W-10 | 심볼릭 링크와 정션을 만들지 않고, 탐색할 때 따라가지 않는다 | Windows에서 링크를 만들려면 개발자 모드나 권한이 필요하다 | 정션 포함 폴더 |
| W-11 | 숨김 속성을 설정하지 않는다. `.nh`는 이름이 점으로 시작하는 것만으로 충분하다 | 숨김 파일을 `'w'`로 열면 EPERM이 난다(E14) | — |
| W-12 | **프로세스 실행**: `shell: true`와 `.sh`/`.ps1` 스크립트를 금지한다. 자식 프로세스는 `execFile`에 인자 배열로만 실행한다. Git은 `-c core.quotepath=false -z`를 붙여 호출하고, 출력은 UTF-8로 읽는다 | PowerShell 실행 정책(E3)과 따옴표 문제 | 한글·공백 경로로 Git 호출 |
| W-13 | **HTML 열기**: Codex 앱에서는 인앱 브라우저를 쓴다. 그 밖에는 Windows `explorer.exe <경로>`, macOS `open`을 쓴다. `start`를 꼭 써야 하면 `cmd /c start "" "<경로>"`처럼 빈 제목 인자를 넣는다. 링크는 `url.pathToFileURL`로 만든다(한글을 퍼센트 인코딩) | `file:///C:/…/달의 성/검수/한눈에.html` | 양 OS에서 열기 |
| W-14 | **글꼴**: CSS는 `"Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans KR",sans-serif`로 지정한다. SVG의 `font-family`도 같다. PNG는 글꼴을 동봉한 뒤(M4)에 만든다 | 시스템 글꼴 차이로 레이아웃이 깨진다 | 스크린샷 비교(수동) |
| W-15 | **콘솔 인코딩**: MCP stdio와 훅 stdout은 파이프이므로 UTF-8 JSON만 쓴다. 작가가 직접 실행하는 `nh confirm` 같은 TTY 출력은 Node에 맡긴다. 코드페이지를 바꾸는 `chcp`를 실행하지 않는다 | cmd 기본 코드페이지 949 | 한국어 출력 확인(S5) |
| W-16 | 클라우드 자리표시자 파일(OneDrive "온라인 전용")을 읽다가 실패하면 재시도하지 않는다. `source.readable` 실패, 곧 `skipped(unreadable)`로 처리하고 사유 상세에 "OneDrive에서 아직 내려받지 않은 파일"이라고 적는다(`structure-and-review-axes.md` §3.1) | 오프라인일 때 4화만 비어도 검수 결과가 조용히 통과처럼 보이면 안 된다 | 모의 오류 주입 |

## 4. 저장 모드의 OS별 기본값과 동기화 폴더

| 상황 | 첫 질문(architecture-plan §8.2)에서의 기본값 | 비고 |
|---|---|---|
| Windows, Git 없음 | ② 폴더만(스냅샷). ①은 "고급"에 둔다 | isomorphic-git(E12)을 채택하면 Git 설치 없이 ①을 제공할 수 있다. 판단은 S9 결과로 |
| Windows/macOS, Git 있음, 일반 폴더 | ② 기본, ① 선택 가능 | macOS의 `/usr/bin/git`은 CLT 설치를 띄우는 shim일 수 있으므로 `git --version`이 성공해야 "있음"이다 |
| 이미 Git 저장소 안 | ① 기본 | 기존 저장소를 존중한다. 허용 경로만 커밋 |
| OneDrive/Dropbox/iCloud/Google Drive 데스크톱 폴더 안 | 모드와 관계없이 경고 1회 | 아래 |

- **감지**: 작품 경로가 `%OneDrive%`, `%OneDriveConsumer%`, `%OneDriveCommercial%` 아래에 있거나 경로 구성요소에 `Dropbox`, `Google Drive`, `iCloudDrive`가 있으면 동기화 폴더로 본다. 휴리스틱이라 **미검증**이다. Windows 11은 "문서" 폴더를 OneDrive로 백업하는 설정을 흔히 권하므로 `C:\Users\…\OneDrive\문서`는 흔한 경우로 본다.
- **경고 문구**: "이 작품 폴더는 OneDrive와 동기화되고 있어요. 두 컴퓨터에서 동시에 고치면 사본이 생길 수 있어요. 한 번에 한 컴퓨터에서만 작업해 주세요." 작가가 이 폴더를 계속 쓰기로 하면 그대로 쓴다. 폴더를 강제로 옮기지 않는다.
- **충돌 사본**: `원고/`와 `설정집/`에서 `3화-DESKTOP-AB12.md`처럼 생긴 파일을 찾는다. 정확한 이름 패턴은 **미검증**이다. 찾으면 `question-loop.md`의 Question으로 "어느 쪽이 최신인가요?"라고 묻고, 답하기 전까지 그 문서의 셀은 `skipped(answer-pending)`로 둔다. check id는 `source.sync-conflict-copy`, 이름만 다른 동명 파일(W-02, W-09)은 `source.name-collision`이다. 두 항목 모두 `structure-and-review-axes.md` 카탈로그에 있다.
- **스냅샷 위치**: 기본은 작품 폴더 안 `.nh/s/`다. 동기화 폴더라면 `.nh/s/`도 함께 동기화되는데, 이는 원격 사본이 생기는 이점이 있다. 대신 잦은 쓰기가 충돌을 늘린다. 그래서 스냅샷은 내용 주소(W-06)라 같은 파일을 다시 쓰지 않는다. `.nh/cache/`는 `%LOCALAPPDATA%\novel-harness\cache\<작품 id>`(macOS는 `~/Library/Caches/novel-harness/…`)로 옮겨 동기화 대상에서 뺀다.

## 5. CI 매트릭스

| 잡 | 러너 | M0 | 내용 |
|---|---|---|---|
| unit | `windows-latest`, `macos-latest`, `ubuntu-latest` | 필수 | 아래 픽스처 전부, Node 22·24 |
| e2e-mcp | `windows-latest`, `macos-latest` | 필수 | 런처(`bin/nh.cmd`, `bin/nh`)로 `nh mcp` stdio를 띄우고 `tools/list`·검수 1회 실행. `PLUGIN_ROOT`에 공백과 한글을 넣은 경로로 |
| e2e-hook | `windows-latest` | 필수 | `cmd.exe /C "\"%PLUGIN_ROOT%\bin\nh.cmd\" hook session-start"`로 stdin JSON을 넣고 결과 JSON 확인(E6 재현) |
| arm64 | `windows-11-arm` | M1 | exe 스모크 |
| exe-build | `ubuntu-latest`에서 교차 빌드 → 각 OS에서 실행 | M1 | 서명(Azure Artifact Signing 등, 비용·절차는 **미검증**) 뒤 `Get-AuthenticodeSignature` 확인 |

**픽스처 `fixtures/달의 성-win/`**

| 파일 | 특징 | 기대 |
|---|---|---|
| `원고/1화.md` | UTF-8 BOM + CRLF(메모장으로 저장) | normSha가 LF판과 같다. 반영해도 BOM과 CRLF가 유지된다 |
| `원고/2화.md` | NFD 파일명 | 색인 키가 NFC. 1화와 같은 인물 `이서하`로 묶인다 |
| `설정집/인물/강도윤.md`, `강도윤.MD` | 대소문자만 다름(Linux 잡에서 생성) | 질문 1건 |
| `원고/1화: 시작?.md` | Windows에서 만들 수 없는 이름(Linux 잡에서만) | 리포트 파일명이 W-05로 바뀐다 |
| 깊은 폴더 | 전체 경로 300자 이상 | 스냅샷·복원 성공, 또는 쓰기 전 경고 |
| `원고/3화.md` | 테스트 중 다른 핸들로 열어 둠 | 재시도 뒤 성공, 또는 `미보존`. 원장 중복 없음 |
| `원고/4화.md` | 읽기 오류 주입(EIO) | `skipped(unreadable)`. 4화 의존 셀 전파 |
| `원고/3화-DESKTOP-AB12.md` | 충돌 사본 모양 | `source.sync-conflict-copy` 질문 |

## 6. 마일스톤 영향

| 단계 | Windows 항목 |
|---|---|
| M0 | Codex 앱(Windows, macOS) 한 곳. 런처 방식 배포, W-01~W-16 전부, CI 3 OS, HTML 열기. "원고 해시 불변"은 `rawSha`로 검사 |
| M1 | 서명된 `nh.exe`(x64, arm64), Claude Code(exec form 훅), Codex CLI, isomorphic-git 채택 여부 결정, OneDrive 충돌 사본 질문 |
| M2 | Codex 훅 전체(`commandWindows`), 훅 신뢰 안내 문구 |
| M3 | gdocs on Windows(E10 실측) |
| M4 | PNG 글꼴 동봉 |

architecture-plan에 반영함(2026-12-17): §10 M4 "전 플랫폼 SEA"를 M1로, §2 "Node SEA"를 S8 결과에 따라 "단일 실행 파일(bun 또는 SEA)"로, §3 스냅샷 경로 `.nh/snapshots/<UTC>-<id>/`(원래 구조 복제)를 W-06의 내용 주소 `.nh/s/`로.

## 7. 스파이크(Windows 11 x64 실기기 1대, 가능하면 arm64 1대)

| # | 절차 | 통과 기준 |
|---|---|---|
| S1 | MS Store로 ChatGPT 앱 설치 → 로컬 마켓플레이스로 플러그인 추가 → 새 채팅에서 "달의 성 검수해줘" | `.mcp.json`의 `./bin/nh`가 `nh.cmd`로 풀려 MCP가 뜬다. 안 되면 `command`를 `bin/nh.cmd`로 OS별 분기할 수 있는지 확인 |
| S2 | S1 상태에서 `CODEX_MCP_NODE_PATH`와 `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\` 존재 여부, `node --version` 기록 | Node 22 이상이 있다(E4·E5 확인). 없으면 M0를 exe로 전환 |
| S3 | 훅 하나(`SessionStart`)를 `commandWindows`로 등록 → 앱 "Review hooks"에서 신뢰 → 플러그인 경로에 공백·한글이 있는 경우 포함 | `%PLUGIN_ROOT%`가 펼쳐지고 출력 JSON이 주입된다. 신뢰 전에는 실행되지 않는다 |
| S4 | MXC/elevated/unelevated 샌드박스에서 MCP 서버가 작품 폴더(`C:\Users\…\OneDrive\문서\달의 성`)를 읽고 `.nh/`에 쓰기 | 샌드박스가 MCP 서버 프로세스에도 적용되는지 기록(**미검증**). 쓰기가 막히면 승인 경로를 기록 |
| S5 | `검수/한눈에.html`을 인앱 브라우저와 `explorer.exe`로 열기. 한글 글꼴 확인. 작가가 PowerShell에서 `nh confirm`을 실행해 한국어 출력 확인 | 깨진 글자 없음. Malgun Gothic으로 렌더링 |
| S6 | `google-drive` 플러그인으로 Docs 하나 읽기 → 우리 MCP에 본문 전달 | macOS와 같은 결과(E10) |
| S7 | 마켓플레이스가 플랫폼별 패키지를 지원하는지, 또는 `PLUGIN_DATA`에 내려받기를 허용하는지 확인 | M1 exe 배포 방식 확정 |
| S8 | §2.2의 bun/SEA exe를 브라우저로 내려받아 실행(MOTW 있음), 플러그인 폴더 안에서 실행(MOTW 없음 추정). 서명 전후 비교 | SmartScreen과 Defender 반응 기록. 서명 뒤 경고 없음 |
| S9 | isomorphic-git으로 사용자 저장소에 허용 경로만 커밋. 미리 staged된 무관 파일, CRLF 파일, 시스템 Git이 동시에 쓰는 상황 포함 | 무관 staged 유지(architecture-plan §10.1-4), `git status`가 깨끗하고 시스템 Git과 상호 운용. 실패하면 Windows ①은 시스템 Git이 있을 때만 제공 |
| S10 | OneDrive 폴더에서 연속 확정 20회. 동기화 중 파일 열기 경합 | `EPERM` 재시도 로그, 원장 중복 0, 충돌 사본 0 |

## 8. 수용 기준

1. Windows 11 x64의 Codex 앱에서 Node를 따로 설치하지 않은 계정으로 M0 종단 간 검수가 동작한다. 근거 두 곳이 붙은 지적 1건과 HTML 열기까지 된다.
2. 같은 작품 폴더를 Windows에서 확정하고 macOS에서 열어도 승인 결합, 질문 중복 제거, locator가 유지된다(W-01~W-03).
3. BOM+CRLF 설정집에 답을 반영해도 BOM과 줄바꿈이 바뀌지 않는다(W-04).
4. 읽지 못한 파일(잠김, 클라우드 전용, 인코딩 오류)은 모두 `skipped(unreadable)`로 보이고, 통과로 집계되지 않는다(W-16).
5. CI 3 OS가 §5 픽스처를 전부 통과한다. 플러그인 산출물에 `.sh`, `.ps1`, `shell: true`가 없다(W-12).
6. 훅을 신뢰하지 않았거나 실패해도 core 경로의 기록 무결성은 유지된다(architecture-plan §3.1).
