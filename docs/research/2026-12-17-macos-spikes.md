# macOS 실기기 스파이크 결과 (2026-12-17)

> 대상 문서: `docs/design/platform-support.md` §7(S1–S10). Windows 결과(`2026-12-17-windows-spikes.md`)와 비교할 수 있게 같은 실험 도구, 같은 서버·훅 구성, 같은 모델 호출 예산(호스트당 실제 실행 3회 이하)으로 했다. S9는 isomorphic-git이 아니라 "Git 필수" 경로를 확인했다.
> 실제로 관찰한 것만 적었다. 관찰하지 못한 것은 **수동 확인 필요** 또는 **미검증**으로 표시했다.

## 0. 환경과 방법

| 항목 | 값 |
|---|---|
| 기기 | macOS 27.2.1(빌드 26B131), Apple Silicon arm64, APFS(데이터 볼륨 `/System/Volumes/Data`, 대소문자 비구분) |
| 로캘 | `AppleLocale=en_JP`, 언어 `en-US, ko-JP`, 터미널 `LANG=en_US.UTF-8`. 한국어가 기본 언어인 macOS는 아니다 |
| 세션 | 로컬 GUI 세션에 로그인한 상태에서 터미널(비-PTY 셸)로 실행했다. Windows와 달리 GUI 대화상자를 System Events로 읽을 수 있었다(화면 녹화 권한은 없어 `screencapture`는 실패) |
| Codex 앱 | `/Applications/ChatGPT.app` 26.1212.42035. 실행 중이던 앱 서버: `…/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex … app-server` |
| Codex CLI(앱 번들) | `…/Resources/codex-cli/bin/codex`(sh 래퍼 → `CodexCLI.app/Contents/MacOS/codex`) = `codex-cli 0.178.0-alpha.5`(`codex-package.json` target `aarch64-apple-darwin`). 대부분의 실험은 이 바이너리로 했다 |
| Codex CLI(npm) | `~/.nvm/versions/node/v22.22.2/bin/codex` = `codex-cli 0.146.0`(`#!/usr/bin/env node` 스크립트 → `@openai/codex-darwin-arm64` 바이너리). 비교용 |
| Claude Code | `~/.local/bin/claude` 2.1.347 |
| Node | PATH의 `node` v22.23.5(nvm). 앱 번들 Node는 S2 참고 |
| Git | `/usr/bin/git` → `xcrun` → `/Library/Developer/CommandLineTools/usr/bin/git` 2.54.0(Apple Git-157). `xcode-select -p` = `/Library/Developer/CommandLineTools`(CLT 27.2.0.0.1792721180). Homebrew 7.0.18은 있지만 Homebrew git은 없다 |
| bun | 1.4.0 |

작업 위치는 `/tmp/nh-spike`(`/tmp`는 `/private/tmp`의 심볼릭 링크)였다. 그 아래 플러그인 흉내 폴더 `플러그인 폴더/novel harness/`(한글과 공백)와 작품 폴더 `달의 성/`을 만들었다. 끝난 뒤 `/tmp/nh-spike` 전체를 지웠고 `GONE`으로 확인했다.

실험 도구(Windows와 같은 설계, 의존성 없음):
- `cli.mjs`: `mcp <label>`은 줄 단위 JSON-RPC stdio MCP 서버(`initialize`, `tools/list`, `tools/call`, 도구 `hello` → `안녕 달의 성 (server=…, echo=…)`, 그 밖의 메서드는 -32601). `hook <label>`은 stdin 이벤트 JSON을 읽고 `{"hookSpecificOutput":{"additionalContext":"NH-SPIKE(<label>): 비밀단어는 …"}}`를 출력. 시작할 때 argv, `execPath`, Node 버전, cwd, 부모·조부모 프로세스 명령줄(`ps`), 환경변수 키, `~/.zshenv`·`~/.zprofile`이 각각 export하는 표식 변수의 존재 여부를 로그로 남기고, 쓰기 프로브 세 곳(서버 cwd의 `.nh/`, 작품 폴더 절대 경로의 `.nh/`, 작업 폴더 밖 `/tmp/nh-spike/outside/`)을 써 본다.
- `bin/nh`: 확장자 없는 sh 런처(LF, 실행 비트). OpenAI `launch_codex_app_tools_mcp`와 같은 심볼릭 링크 해석 뒤 `NH_NODE` → `CODEX_MCP_NODE_PATH` → `$CODEX_ELECTRON_RESOURCES_PATH/cua_node/bin/node` → `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node` → `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` → `command -v node` 순서로 Node를 고르고, 고른 경로를 `NH_LAUNCH_PICK`로 남긴다.
- `bin/nh.cmd`: Windows용 cmd 런처(CRLF, 실행 비트 없음). macOS에서 함께 있을 때의 영향만 본다.

Codex 구성(모든 실행 공통): `exec --skip-git-repo-check [--ephemeral] --ignore-user-config --json -s read-only --dangerously-bypass-hook-trust -C "/tmp/nh-spike/달의 성"`. 프로젝트 신뢰는 주지 않았다(미신뢰). `--trust`는 "Persists even with --ephemeral"이라 쓰지 않았다.
- MCP 서버 5개(`-c mcp_servers.*`): `nh_bare`(`command=<절대 경로>/bin/nh`), `nh_rel`(`command='./bin/nh'`, `cwd=<플러그인 루트>`), `nh_cmd`(`command=<…>/bin/nh.cmd`), `nh_node`(`command=<node>`, `args=[<cli.mjs>, …]`, 기준선), `nh_envv`(`bin/nh` + `env_vars=["NH_ROOT"]`).
- 훅(`-c hooks.*`): SessionStart에 command 훅 4개(`"$NH_ROOT/bin/nh" hook …`, 한글·공백 절대 경로를 큰따옴표로 감싼 것, 따옴표 없는 `${NH_ROOT}/bin/nh hook …`, 셸이 exec 최적화를 못 하도록 `; :`를 붙인 것)와 `mcp_tool` 훅 1개(`server="nh_bare"`, `tool="hello"`, `input={text="hook:${hook_event_name}"}`). UserPromptSubmit에 command 1개 + `mcp_tool` 1개(`input={text="ups:${prompt}"}`). Stop에 command 1개. Codex 프로세스에는 `NH_ROOT=<플러그인 루트>`를 줬다.

모델 호출 예산과 실제 사용:

| 도구 | 실제 모델 호출 | 모델을 호출하지 않은 진단 실행 |
|---|---|---|
| Codex | 2회(r1, r2, 모두 0.178 + 사용자 인증 + `--ephemeral`). r3(0.146)은 서버가 `model_not_found`(ChatGPT 계정에서 지원하지 않는 모델)로 거절해 모델 출력이 없었다 | 6회(d1–d6). 0.178은 빈 임시 `CODEX_HOME`이면 "Not logged in"으로 MCP·훅 전에 끝났다(d1). 그래서 d2부터는 빈 임시 `CODEX_HOME` + 가짜 `CODEX_API_KEY` + `-m nh-nonexistent-model`로 실행했다. 요청이 401로 거절되기 전에 MCP 기동과 SessionStart/UserPromptSubmit 훅이 일어난다. d3·d5는 `--ephemeral` 없이 rollout 파일을 얻었다 |
| Claude | 0회 | 1회. 빈 임시 `CLAUDE_CONFIG_DIR`, 임시 `--settings`, `--mcp-config … --strict-mcp-config --no-session-persistence --debug hooks`. "Not logged in"으로 끝나기 전에 훅·MCP가 기동했다 |

영구 설정 무변경 확인: 실험 전후 SHA-256과 수정 시각이 같다. `~/.codex/config.toml` `46bcb5fd…` (2026-12-17 14:40:01, 실험 시작 전 시각), `~/.codex/hooks.json` `7eca8de2…`, `~/.claude/settings.json` `f7347bcc…`, `~/.claude.json` `d1ab0d48…`. `~/.codex/sessions`에 실험 시작(15:37) 이후 파일이 없다. 사용자 `~/.codex/hooks.json`의 훅은 모두 `PASEO_TERMINAL_ID`가 있을 때만 동작하므로 실행 환경에서 그 변수를 지웠다.

부수 효과 1건: 열린 Dia 창을 AppleScript로 조회하다가 "`sshd-keygen-wrapper` wants access to control `Dia.app`" 자동화 동의 창이 떴다. 질의 프로세스를 종료하자 창이 사라졌다. 거부나 허용이 TCC에 기록됐는지는 확인할 수 없었다(**미검증**). 남았다면 시스템 설정 → 개인정보 보호 및 보안 → 자동화에서 볼 수 있다.

---

## S1. 플러그인 MCP 기동(확장자 없는 `./bin/nh`, `nh.cmd`가 함께 있을 때)

**절차**: 앱 번들 플러그인(`…/Resources/plugins/openai-bundled/plugins/codex-app-tools/.mcp.json`, `scripts/`)을 읽었다(읽기 전용). 위 구성으로 d2–d6, r1–r3를 실행했다.

**관찰 결과**
- macOS 앱 번들 `.mcp.json`: `"command": "./scripts/launch_codex_app_tools_mcp"`, `"args": ["./server.mjs"]`, `"cwd": "."`, `"default_tools_approval_mode": "approve"`, 그리고 `"env_vars": ["CODEX_APP_TOOLS_PIPE_PATH", "CODEX_APP_TOOLS_CALLER_HOST_ID", "CODEX_MCP_NODE_PATH", "CODEX_BROWSER_USE_NODE_PATH", "CODEX_ELECTRON_RESOURCES_PATH", "CODEX_CLI_PATH", "XDG_CACHE_HOME", "HOME", "USERPROFILE", "LOCALAPPDATA", "PATH"]`. 즉 OpenAI 자신도 Node 경로 변수를 `env_vars`로 명시해야 MCP 서버에 들어간다. `scripts/`에는 sh 런처(실행 비트)와 `.cmd`가 함께 있다. Windows 번들은 `cmd.exe /d /s /c call …`이다(Windows 문서 S1).
- `nh_bare`(절대 경로)와 `nh_rel`(`./bin/nh` + `cwd`)은 0.178과 0.146 모두에서 sh 런처로 떴다. 같은 폴더의 `nh.cmd`는 영향이 없다(macOS에는 PATHEXT가 없다). `nh_rel`의 서버 cwd는 플러그인 루트, 나머지는 세션 cwd(`/private/tmp/nh-spike/달의 성`, 실제 경로로 풀림)였다.
- `nh_cmd`(실행 비트 없는 `.cmd`)는 기동하지 못했다. `exec --json` 출력과 stderr에 오류 항목이 없었고, 모델의 도구 목록에서 그 서버만 빠졌다(r1·r2에서 모델이 4개 서버만 호출). **MCP 기동 실패가 조용히 묻힌다.**
- r1(0.178, 기본 승인 정책): 모델이 4개 서버의 `hello`를 호출했지만 모두 `MCP tool call cancelled: interactive approval is unavailable in exec mode`로 실패했다. r2에서 서버마다 `default_tools_approval_mode="approve"`를 주자 4개 모두 `"status":"completed"`, 결과 `안녕 달의 성 (server=nh_bare_r2, echo=달의 성)` 등. 서버가 받은 인자는 `textHex=eb8bacec9d9820ec84b1`(UTF-8 "달의 성"). Windows 0.174 r1은 이 설정 없이 성공했다.
- MCP 서버가 받은 환경변수(0.178과 0.146이 같다): 기본 `HOME, LANG, LOGNAME, PATH, TERM, TMPDIR, USER, __CF_USER_TEXT_ENCODING` 8개(부모에 `LANG`이 없으면 7개). 부모에 `SHELL=/bin/zsh`가 있었지만 전달되지 않았다. sh 런처를 거치면 셸이 `PWD`, `SHLVL`을 더한다. `NH_ROOT`는 `env_vars=["NH_ROOT"]`일 때만 들어왔다. Windows는 21개다.
- MCP 서버의 `PATH`는 Codex 부모의 PATH 앞에 `<CODEX_HOME>/tmp/arg0-macos/codex-arg0…`와 `…/codex-cli/codex-path`를 붙인 값이다. 로그인 셸을 거치지 않는다(아래 S3의 최소 환경 실험에서 `/usr/bin:/bin:/usr/sbin:/sbin`만 남았다).
- Codex와 Claude 모두 `initialize`보다 먼저 `server/discover`를 보냈고, -32601 응답 뒤 정상 진행했다(Windows와 같다).
- Claude(인증 없음): `--mcp-config`의 확장자 없는 `bin/nh`는 기동했다. MCP 서버 환경은 101개 키로, Claude는 부모 환경을 거의 그대로 넘긴다(Codex의 화이트리스트와 다르다).

**판정**: CLI 대리 검증 **통과**(앱 번들 0.178과 npm 0.146). 앱에서 로컬 마켓플레이스 플러그인으로 설치하는 경로는 **수동 확인 필요**.

**설계 영향**
- macOS는 `"command": "./bin/nh"` 하나로 sh 런처가 뜬다. `bin/nh`는 LF와 실행 비트가 반드시 있어야 하고, 배포물 검사에서 둘 다 확인한다(실행 비트를 잃으면 기동 실패가 조용히 묻힌다).
- `.mcp.json`에 `default_tools_approval_mode="approve"`(또는 도구별 `approval_mode`)를 넣는다. 0.178에서는 이것 없이 exec 모드 도구 호출이 취소됐다.
- MCP 서버가 쓰는 변수(`CODEX_MCP_NODE_PATH`, `CODEX_ELECTRON_RESOURCES_PATH`, `XDG_CACHE_HOME`, 필요하면 `PLUGIN_ROOT`)는 `env_vars`에 명시한다. 기본 8개 밖의 변수를 기대하지 않는다. `SHELL`도 없다.
- 기동 실패가 보이지 않으므로, 스킬이 첫 호출에서 `nh` 도구가 없으면 "플러그인 실행 파일을 시작하지 못했어요"라고 알리는 경로가 필요하다.

## S2. 번들 Node와 `CODEX_MCP_NODE_PATH`

**관찰 결과**

| 위치 | 버전 |
|---|---|
| `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node` | v24.24.0 (manifest `node_version: 24.24.0-cua.1`, `platform: darwin`, `arch: arm64`). Developer ID 서명(TeamIdentifier `2DC432GLL2`) |
| `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` | v24.24.0 |

- macOS sh 런처(`launch_codex_app_tools_mcp`)의 탐색 순서: `CODEX_MCP_NODE_PATH` → `CODEX_BROWSER_USE_NODE_PATH` → `$CODEX_ELECTRON_RESOURCES_PATH/cua_node/bin/node` → `$CODEX_CLI_PATH` 옆 `cua_node` → `${XDG_CACHE_HOME:-$HOME/.cache}/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` → `command -v node`. 시작할 때 `PATH`에 `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`을 덧붙인다. Windows `.cmd`의 `%LOCALAPPDATA%\…\cua_node\*` 같은 고정 사용자 경로는 없다.
- 실행 중인 앱 서버(`codex app-server`) 환경(`ps eww`)에는 `CODEX_MCP_NODE_PATH=/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node`, `CODEX_APP_RUNTIME_GIT_PATH=~/.cache/codex-runtimes/…/bin/fallback/git`, `LANG=C.UTF-8`, `SHELL=/bin/zsh`가 있었고, `PATH`는 사용자 로그인 셸의 PATH(nvm, Homebrew 포함) 앞에 `…/dependencies/bin/override`를 붙인 값이었다. `launchctl getenv PATH`는 비어 있다. 즉 GUI 앱은 시작할 때 로그인 셸 환경을 가져온다.
- CLI(`codex exec`)가 띄운 MCP 서버 환경에는 `CODEX_MCP_NODE_PATH`가 없었다(S1의 8개). 우리 런처는 고정 경로 `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node`(v24.24.0)를 골랐다. PATH에는 nvm Node v22.23.5가 있었지만 런처 순서대로 cua_node가 먼저였다.
- 런처 자체 오버헤드: `bin/nh plain` 0.05–0.07초, cua_node 직접 실행 0.04–0.05초.

**판정**: **통과**. Node 22 이상이 두 곳에 있다. 앱이 MCP 서버에 `CODEX_MCP_NODE_PATH`를 넘기는지는 앱 플러그인 설치 상태에서 **수동 확인 필요**(번들 플러그인은 `env_vars`로 명시해 받는다).

**설계 영향**: macOS 런처의 탐색 순서는 OpenAI sh 런처를 따르고, CLI 경로를 위해 `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node`(앱 위치를 옮긴 경우는 `CODEX_ELECTRON_RESOURCES_PATH`)와 `~/.cache/codex-runtimes/…/node/bin/node`를 포함한다. 버전은 하한(≥22)만 검사한다.

## S3. Codex 훅(macOS 셸, 변수 확장, 한글 경로, 출력 주입)

**절차**: d2–d6, r1, r2의 훅 구성(§0). d4는 `env -i`로 GUI에서 실행된 것과 비슷한 최소 환경(`HOME USER LOGNAME SHELL=/bin/zsh TMPDIR PATH=/usr/bin:/bin:/usr/sbin:/sbin`)을 만들었다. d6은 `SHELL=/bin/bash`로 바꿨다. 셸 명령줄은 `; :`를 붙인 훅의 부모 프로세스로 확인했다(그 밖의 훅은 zsh가 마지막 명령을 exec해서 부모가 Codex로 보인다).

**관찰 결과**
- **훅 셸은 `/bin/zsh -c "<command>"`였다(0.178과 0.146 모두).** 로그인 셸(`-lc`)이 아니다. 최소 환경(d4)에서 `~/.zshenv` 표식은 있었고 `~/.zprofile` 표식은 없었다. `/etc/zprofile`의 `path_helper`도 돌지 않아 훅 PATH에 `/opt/homebrew/bin`, `/usr/local/bin`, nvm이 없었다(있던 것은 `.zshenv`가 넣은 `~/.local/bin`, `~/.cargo/bin`과 Codex가 붙인 두 경로뿐).
- 셸은 `$SHELL`이 아니라 계정 로그인 셸(`dscl … UserShell` = `/bin/zsh`)로 정해진다. d6에서 `SHELL=/bin/bash`를 줘도 `/bin/zsh -c`였다. 계정 셸이 bash인 사용자는 bash에서 실행될 것으로 추정한다(**미검증**).
- 따옴표 있는 `"$NH_ROOT/bin/nh"`, 큰따옴표로 감싼 한글·공백 절대 경로, 그리고 따옴표 없는 `${NH_ROOT}/bin/nh`까지 모두 실행됐다. 마지막은 zsh가 기본으로 단어 분리를 하지 않기 때문이고, bash/sh에서는 공백에서 깨진다.
- 훅 stdin 키: SessionStart `session_id, transcript_path, cwd, hook_event_name, model, permission_mode, source`, UserPromptSubmit은 `turn_id, prompt`가 더해진다(Windows와 같다). `cwd`는 `/tmp/nh-spike/달의 성`(UTF-8). Stop 훅은 실제 모델 실행(r1, r2)에서 실행됐다.
- 훅 프로세스는 Codex 부모 환경을 거의 다 물려받는다(일반 환경 92–95개 키, 최소 환경 15개). MCP의 8개와 대조된다.
- **주입 확인(d3 rollout, 0.178).** `developer` 메시지로 `NH-SPIKE(ss_env_d3)`, `ss_abs_d3`, `ss_unq_d3`, `ups_env_d3`의 한글 additionalContext(kind `hooks.additional_context`, provenance `harness`)와 `mcp_tool` 훅 결과 `안녕 달의 성 (server=nh_bare_d3, echo=hook:SessionStart)`(provenance `tool`)가 들어갔다. UserPromptSubmit `mcp_tool` 입력의 `${prompt}`가 실제 한국어 프롬프트로 펼쳐졌다. SessionStart 시점에 MCP 서버는 이미 연결되어 있었다.
- **`mcp_tool` 훅은 0.146에서 설정 오류였다**: `unknown variant 'mcp_tool', expected one of 'command', 'prompt', 'agent' in 'hooks'`. 그 훅을 빼고 돌려야 했다(d5). 0.174(Windows)와 0.178(macOS)은 지원한다.
- `PLUGIN_ROOT`/`PLUGIN_DATA` 주입, 신뢰 전 미실행, "Review hooks" UI는 플러그인 설치 상태에서만 볼 수 있어 **수동 확인 필요**(이번에는 같은 메커니즘인 `NH_ROOT`와 우회 플래그를 썼다).

**판정**: command 훅(sh 문법)과 `mcp_tool` 훅 **통과**. "macOS 훅은 `$SHELL -lc`"라는 기존 가정은 **틀림**(관찰은 계정 셸 `-c`, 비로그인). 플러그인 변수와 신뢰 UI는 **수동 확인 필요**.

**설계 영향**
- 1순위는 `mcp_tool` 훅이다. 셸·따옴표·PATH 문제가 없고 Windows와 같은 선언을 쓴다. 단 Codex 최소 버전이 필요하다(0.146 거부, 0.174/0.178 지원). 정확한 도입 버전은 **미검증**이다.
- command 훅을 쓸 때 macOS `command`는 POSIX sh 문법으로 쓰고 변수는 항상 큰따옴표로 감싼다(`"$PLUGIN_ROOT/bin/nh" hook stop`). zsh에서만 통하는 따옴표 없는 형식을 쓰지 않는다.
- 훅 PATH에 Homebrew나 nvm이 있다고 가정하지 않는다. 훅은 PATH 탐색 없이 런처 절대 경로를 부르고, 런처는 절대 경로 후보로 Node를 찾는다.

## S3-b. Claude Code 훅(exec form과 shell form)

**절차**: 임시 `--settings`에 SessionStart 훅 5개, UserPromptSubmit 1개.
1. exec form sh 런처: `{"command":"<…>/bin/nh","args":["hook","…"]}`
2. exec form node: `{"command":"<node>","args":["<…>/cli.mjs","hook","…"]}`
3. shell form 절대 경로: `"\"<…>/bin/nh\" hook …"`
4. shell form 변수: `"\"$NH_ROOT/bin/nh\" hook …; :"`
5. exec form `.cmd`: `{"command":"<…>/bin/nh.cmd","args":[…]}`

**관찰 결과**
- 1–4 성공(`finished with status 0`, 동시 실행이라 각 약 216–218ms, UserPromptSubmit exec sh 49ms). 모두 `provided additionalContext`로 한글 주입을 보고했다.
- shell form의 셸은 `/bin/sh -c`였다(4번의 부모 명령줄). `CLAUDE_PROJECT_DIR=/private/tmp/nh-spike/달의 성`.
- 5번은 `failed to start (27ms)`(실행 비트 없음).
- macOS에서는 exec form으로 sh 런처(셰뱅 스크립트)를 직접 실행할 수 있다. Windows에서는 `.cmd` exec form이 `spawn EINVAL`이다.

**판정**: **통과**.

**설계 영향**: macOS Claude Code는 M0부터 exec form(`command: "${CLAUDE_PLUGIN_ROOT}/bin/nh"`, `args`)도 쓸 수 있다. 다만 Windows와 같은 단계를 맞추려면 M0는 두 OS 모두 shell form, M1(서명 실행 파일)부터 exec form으로 통일한다. `${CLAUDE_PLUGIN_ROOT}` 확장은 플러그인 설치 상태에서 **미검증**.

## S4. 샌드박스와 MCP·훅 프로세스

**관찰 결과**: d2–d6, r1, r2 모두 `-s read-only`이고 프로젝트는 미신뢰였다. 모든 MCP 서버와 훅의 쓰기 프로브 세 곳(서버 cwd, 작품 폴더 `.nh/`, 작업 폴더 밖 `/tmp/nh-spike/outside/`)이 `true`였다. 0.146도 같다. rollout의 권한 프로필은 `file_system: restricted, root: read`였지만, 이는 모델이 실행하는 셸 명령에만 적용됐다. 0.178 `--trust` 도움말의 "including MCP commands outside the sandbox"라는 문구로 보아 미신뢰 프로젝트에서 MCP를 샌드박스에 넣는 동작이 있을 수 있으나, 이번 구성(`-c`로 등록한 서버)에서는 관찰되지 않았다.

**판정**: CLI **통과**(쓰기 가능). 앱의 샌드박스·승인 설정과 플러그인 설치 서버에서의 동작은 **수동 확인 필요**.

**설계 영향**: Windows와 같다. 쓰기 실패(`EACCES`/`EPERM`)는 조용히 넘기지 않고 명시적 상태로 알린다.

## S5. 콘솔 인코딩과 HTML 열기

**절차**
1. `env -i`로 로캘 변수 없이 cua_node가 한글을 stdout 파이프에 쓰게 하고 바이트를 확인했다.
2. `달의 성/검수/한눈에.html`(W-14 글꼴 스택)을 만들고 Node `spawn('open', [path], {detached:true, stdio:'ignore'}).unref()`로 한 번 열었다. 앞뒤 전면 앱을 System Events로 확인했다. 기본 연결은 LaunchServices 설정을 읽었다.
3. 렌더링과 글꼴은 ego-browser(Ego Lite, Chromium 158) TaskSpace 하나에서 `file://` URL(`url.pathToFileURL`과 같은 퍼센트 인코딩)로 열어 스크린샷을 찍고, CDP `CSS.getPlatformFontsForNode`로 실제 글꼴을 확인한 뒤 `task.finish({ keep: [] })`로 닫았다(TaskSpace 34, 사용자 공간은 건드리지 않음).

**관찰 결과**
- 로캘 변수가 없어도 Node 출력은 UTF-8 바이트 그대로였다(`ec9588 eb8595 20 eb8bac …`). macOS에는 코드페이지 문제가 없다. MCP 환경에 `LANG`이 없을 수 있지만(최소 환경) Node 입출력에는 영향이 없었다.
- `open`은 즉시 반환했고 기본 앱(Dia, `public.html`과 `https` 모두 `company.thebrowser.dia`)이 전면으로 왔다. 창 제목은 `NH 스파이크 한눈에`였다. 한글·공백 경로에 문제가 없었다.
- ego-browser: 제목 `NH 스파이크 한눈에`, h1 `달의 성 — 한눈에 (스파이크)`가 깨짐 없이 렌더링됐다. 계산된 `font-family`는 W-14 스택 그대로이고, 실제 사용 글꼴은 **Apple SD Gothic Neo(AppleSDGothicNeo-Bold)**였다(Malgun Gothic 없음 → 다음 후보). `document.fonts.check()`는 설치되지 않은 Malgun Gothic에도 `true`를 돌려줘 글꼴 판정에 쓸 수 없었다. 스크린샷: `docs/research/assets/2026-12-17-macos-spike-hanun.png`(원본 `/tmp/nh-spike/shots/hanun.png`, 정리 전에 복사).
- 연 Dia 창은 AppleScript로 닫으려 했지만, 조회 도중 자동화 동의 창이 떠서(§0 부수 효과) 닫기를 확인하지 못했다. 이후 Dia 창 목록은 비어 있었다.

**판정**: 콘솔 **통과**, `open` **통과**, 글꼴 렌더링 **통과**(Apple SD Gothic Neo). Codex 앱 인앱 브라우저로 여는 것은 **수동 확인 필요**.

**설계 영향**: W-13의 macOS 경로는 `open <경로>`를 detached로 실행하고 기다리지 않는다(Windows 11번과 같은 원칙). W-14 스택은 유지한다. 글꼴 확인 자동화가 필요하면 `document.fonts.check()`가 아니라 CDP 플랫폼 글꼴이나 스크린샷을 쓴다.

## S6. google-drive 플러그인

시도하지 않았다(계정 연결과 GUI 필요). **수동 확인 필요**.

## S7. 마켓플레이스의 플랫폼별 패키지

**관찰 결과**: 직접 확인하지 못했다. 간접 증거: macOS와 Windows 앱 번들이 같은 플러그인에 OS별로 다른 `.mcp.json`을 넣는다(S1, Windows S1). 앱 리소스에 `plugin-signatures`가 있다.

**판정**: **수동 확인 필요**.

## S8. 단일 실행 파일(bun)과 Gatekeeper

**절차**: `bun build --compile nh.ts`(arm64)와 `--target=bun-darwin-x64`로 빌드했다. 한글·공백 경로와 ASCII 경로 모두에서 실행했다. `codesign -dv`/`--verify`, `spctl --assess --type execute`로 서명 상태를 봤다. 격리는 `xattr -w com.apple.quarantine "0083;<hex time>;Safari;<uuid>"`로 흉내 낸 뒤 셸과 Node `spawnSync`(6초 제한)로 실행했다. 대화상자는 System Events로 읽고 닫았다(“Move to Trash”는 누르지 않음).

**관찰 결과**
- 산출물: arm64 Mach-O 63.9 MB, x86_64 Mach-O 70.7 MB.
- **bun 1.4.0이 만든 arm64 실행 파일은 서명이 깨져 있었다.** `codesign -dv`는 `Signature=adhoc, flags=adhoc,linker-signed`이지만 `codesign --verify`는 `invalid signature (code or signature have been modified)`였다. 격리 속성이 없어도 실행하면 즉시 SIGKILL(종료 코드 137)이고 출력이 없다. 경로(한글/ASCII)와 무관했다.
- `codesign --sign - --force`로 ad-hoc 재서명하자 `valid on disk`가 되고 실행됐다(첫 실행 0.61초, 이후 0.01초, 한글 argv와 stdin JSON → JSON 정상). `spctl --assess`는 `rejected`(공증 없음)지만 격리 속성이 없으면 CLI 실행에는 영향이 없다.
- x86_64 산출물은 Rosetta(`arch -x86_64`)로 실행됐다.
- **격리 속성이 붙은 재서명 사본**을 실행하면 프로세스가 끝나지 않고 대화상자 "“nh-bun-q2” Not Opened — Apple could not verify … is free of malware"(버튼 Move to Trash / Done)가 떴다. Node `spawnSync`는 6초 제한에 걸렸다(`ETIMEDOUT`). 서명이 깨진 사본은 "… is damaged and can’t be opened. You should move it to the Trash."였다. 즉 MCP/훅 호스트가 격리된 미공증 바이너리를 띄우면 **사용자가 대화상자를 닫을 때까지 기동이 멈춘다**.
- 대조: 격리 속성을 붙인 sh 런처(`bin/nh`)와 `.mjs`는 셸과 `spawnSync`에서 대화상자 없이 실행됐다(440ms). M0 런처 방식은 격리 영향을 받지 않았다.

**판정**: 실행은 재서명 뒤 **통과**. 격리된 미공증 바이너리는 **차단(대화상자 대기)**. Developer ID 서명 + 공증 뒤 비교, 그리고 앱이 플러그인 파일에 격리 속성을 붙이는지는 **수동 확인 필요**.

**설계 영향**
- M1 macOS 바이너리는 Developer ID 서명 + Hardened Runtime + 공증(notarytool)이 필수다. bun 산출물은 빌드 뒤 반드시 다시 서명하고, CI에서 `codesign --verify --strict`와 `spctl --assess`를 검사한다.
- 런처는 바이너리를 실행하기 전에 서명·격리 상태를 확인하지 않는다(대화상자는 런처가 막을 수 없다). 대신 배포 경로에서 격리 속성이 붙지 않게 하거나, 붙어도 공증으로 통과하게 한다. 바이너리 기동이 시간 안에 응답하지 않으면 JS 번들 경로로 폴백한다.
- M0는 sh 런처 + 앱 번들 Node라 이 문제가 없다.

## S9(대체). Git 필수 경로

**절차**: `git --version`, `xcode-select -p`, `xcrun --find git`, `pkgutil --pkg-info=com.apple.pkg.CLTools_Executables`, `git config --show-origin --get core.{autocrlf,precomposeunicode,quotepath,ignorecase,longpaths}`(새 임시 저장소 기준). NFD 파일명과 BOM+CRLF 파일을 커밋해 인덱스 이름과 블롭 바이트를 봤다.

**관찰 결과**
- `git version 2.54.0 (Apple Git-157)`, `/usr/bin/git` → `/Library/Developer/CommandLineTools/usr/bin/git`. CLT가 설치돼 있어 `/usr/bin/git`이 설치 창을 띄우는 shim으로 동작하는 경우는 관찰할 수 없었다(**미검증**).
- 새 저장소 `.git/config`: `core.precomposeunicode=true`, `core.ignorecase=true`. `core.autocrlf`, `core.longpaths`, `core.quotepath`는 설정 없음.
- NFD로 만든 `이서하.md`는 디스크에서 NFD 그대로이고, `git ls-files`에서는 NFC로 기록됐다(precomposeunicode).
- BOM+CRLF 파일의 블롭은 `efbbbf … 0d0a`로 CR과 BOM이 모두 남았다. Windows(시스템 `autocrlf=true`)에서는 CR이 빠졌다. **같은 파일이 OS에 따라 다른 블롭이 된다.**
- Codex 런타임에 비공개 Git이 있다(`~/.cache/codex-runtimes/…/dependencies/native/git`, 앱 서버의 `CODEX_APP_RUNTIME_GIT_PATH`). 계약이 아니다.
- 설치 흐름(`xcode-select --install`, `brew install git`)은 Git이 있어 실행하지 않았다.

**판정**: **통과**(설치 흐름 미실행).

**설계 영향**: Git 판정은 `git --version` 성공(종료 코드 0과 출력 형식)으로 한다. `/usr/bin/git`의 존재만으로 판정하지 않는다. 해시·locator는 EOL 정규화 내용 기준(W-03)이어야 OS 간에 같다. Git 호출에는 Windows와 같은 `-c core.quotepath=false -z`를 쓰고, 파일명은 NFC로 비교한다.

## S10. 파일 시스템(동기화 폴더 경합의 사전 조건)

**절차**: 작품 폴더 아래 `fs/`에서 Node 스크립트로 NFC/NFD, 대소문자, BOM/CRLF, 열린 파일 위 rename, 숨김 플래그(`chflags hidden`), Windows 금지 이름, 경로·구성요소 길이, `wx` 배타 생성을 시험했다. iCloud Drive는 설정과 경로만 읽었다(경합 시험 없음).

**관찰 결과**
- NFD로 만든 `이서하.md`(UTF-16 길이 9)는 이름이 NFD로 보존된다. NFC 이름(길이 6)으로 열면 같은 파일이 열린다. NFC 이름으로 `wx` 생성하면 `EEXIST`. NFC 이름으로 덮어써도 디렉터리 항목은 NFD 그대로다. **APFS는 정규화를 구분하지 않고 보존한다.** Windows NTFS는 NFD 파일을 NFC 이름으로 열면 `ENOENT`였다.
- 대소문자: `CASE.TXT`로 `case.txt`가 보인다. `case.txt` → `Case.txt` rename은 성공하고 새 표기가 보존된다.
- BOM+CRLF 바이트는 그대로 보존되고, W-03 normSha는 LF·BOM 없는 판과 같았다.
- 다른 fd가 읽기용 또는 `r+`로 연 대상에 `rename(tmp→대상)`이 즉시 성공했다. 열린 fd는 옛 내용(`old`)을, 경로는 새 내용(`new`)을 본다. Windows는 공유 모드와 무관하게 `EPERM`이었다.
- `chflags hidden` 파일도 `'w'`로 쓸 수 있다(Windows는 `EPERM`).
- `1화: 시작?.md`, `CON.md`, `a<b>.md`, `trail. `(끝 점·공백)이 모두 만들어진다. macOS에서 만든 이 이름들은 Windows로 옮기면 실패한다(W-05).
- 경로 길이: 전체 경로는 **UTF-8 1,022바이트까지 성공, 1,023바이트부터 `ENAMETOOLONG`**(PATH_MAX 1024, 바이트 기준). 한글은 3바이트라 약 340자에서 막힌다. 구성요소는 **UTF-16 255단위까지**(한글 255자 = 759바이트 성공, ASCII 256자 실패).
- iCloud Drive는 켜져 있다(`FXICloudDriveEnabled=1`, `~/Library/Mobile Documents/com~apple~CloudDocs/` 존재). "데스크탑 및 문서 폴더"는 꺼져 있다(`FXICloudDriveDesktop=0`, `FXICloudDriveDocuments=0`). `~/Documents`와 iCloud의 `Documents`는 inode와 내용이 다르다. 즉 이 기기에서 `~/Documents`는 동기화되지 않는다. 충돌 사본 이름 규칙은 시험하지 않았다(**미검증**).

**판정**: 로컬 파일 시스템 의미론 **통과**. iCloud 경합(S10 본래 시험)은 **수동 확인 필요**.

**설계 영향**
- W-02(NFC 비교, 실제 이름으로 열기)는 macOS에서도 필요하다. APFS가 정규화를 구분하지 않으므로 NFC/NFD 두 이름이 한 폴더에 공존하지 않는다. 반대로 NTFS에서는 공존할 수 있으므로 "이름만 다른 동명 파일" 검사는 NFC 키로 한다.
- W-06의 길이 검사는 OS별로 단위가 다르다: Windows는 UTF-16 260자(긴 경로 비활성 시), macOS는 전체 UTF-8 1,023바이트와 구성요소 255(UTF-16). 둘 중 엄한 쪽을 공통 경고 기준으로 쓴다.
- W-07 재시도는 macOS에서 필요 없지만 공통 코드로 둔다(재시도가 없으면 즉시 성공).
- iCloud 감지: 작품 경로가 `~/Library/Mobile Documents/` 아래이거나, `~/Desktop`·`~/Documents` 아래이면서 `FXICloudDriveDesktop`/`FXICloudDriveDocuments`가 1이면 동기화 폴더로 본다(휴리스틱, **미검증**).

---

## 요약표

| # | 내용 | 판정 | 핵심 근거 |
|---|---|---|---|
| S1 | MCP 기동(확장자 없는 command) | CLI 통과 / 앱은 수동 | `./bin/nh`·절대 경로 모두 sh 런처로 기동(0.178·0.146). `nh.cmd` 동거 무영향, `.cmd` 서버는 조용히 실패. 0.178은 `default_tools_approval_mode="approve"` 없으면 exec 도구 호출 취소. MCP 환경 8개 변수 |
| S2 | 번들 Node | 통과 | cua_node v24.24.0(앱), codex-runtimes v24.24.0. CLI MCP 환경에 `CODEX_MCP_NODE_PATH` 없음, 앱 서버 환경엔 있음. 번들 플러그인은 `env_vars`로 받음 |
| S3 | Codex 훅 | 통과(가정 정정) / 일부 수동 | 훅 셸 `/bin/zsh -c`(계정 셸, 비로그인, `$SHELL` 무시). `.zshenv`만 적용, Homebrew/nvm PATH 없음. sh 문법·`mcp_tool` 훅 성공, 한글 주입 rollout 확인. 0.146은 `mcp_tool` 미지원 |
| S3-b | Claude 훅 | 통과 | exec form sh 런처·node 성공, shell form은 `/bin/sh -c`로 성공, `.cmd` exec 실패 |
| S4 | 샌드박스 | CLI 통과 / 앱 수동 | `-s read-only`·미신뢰에서도 MCP·훅이 작업 폴더 안팎에 씀 |
| S5 | 인코딩·HTML | 통과 / 인앱 수동 | 로캘 없이도 UTF-8. `open` 즉시 반환. ego-browser 렌더링 Apple SD Gothic Neo, 스크린샷 `assets/2026-12-17-macos-spike-hanun.png` |
| S6 | google-drive | 수동 | 시도 안 함 |
| S7 | 플랫폼별 패키지 | 수동 | OS별 번들 매니페스트라는 간접 증거만 |
| S8 | bun 실행 파일·Gatekeeper | 재서명 뒤 통과 / 격리 시 차단 | bun 1.4.0 arm64 산출물 서명 깨짐 → SIGKILL. ad-hoc 재서명 뒤 실행. 격리+미공증은 대화상자에서 무기한 대기. 격리된 sh 런처·`.mjs`는 무영향 |
| S9→Git | Git 필수 경로 | 통과(설치 흐름 미실행) | git 2.54.0 Apple Git-157(CLT). `precomposeunicode=true`, `autocrlf` 없음 → CRLF가 블롭에 남음(Windows와 블롭 다름) |
| S10 | 파일 시스템 / iCloud | 로컬 통과 / iCloud 수동 | APFS 정규화 비구분·보존, 열린 파일 위 rename 즉시 성공, PATH_MAX 1,023바이트, 구성요소 255(UTF-16). 이 기기 `~/Documents`는 iCloud 비동기화 |

## Windows와의 차이(설계에 영향 있는 것만)

| 항목 | macOS(이 문서) | Windows(`2026-12-17-windows-spikes.md`) | 공통 설계 |
|---|---|---|---|
| Codex 훅 셸 | `/bin/zsh -c`(계정 셸, 비로그인) | `powershell.exe -NoProfile -Command`(세션 기본 셸) | `mcp_tool` 훅 1순위. command 훅은 OS별 문법 |
| MCP 기본 환경 | 8개(`SHELL` 없음) | 21개 | 필요한 변수는 `env_vars` |
| 확장자 없는 `./bin/nh` | sh 런처 직접 실행 | PATHEXT로 `nh.cmd`(같은 폴더에 `.exe`가 있으면 `.exe`) | `.mcp.json` 하나로 양쪽 CLI 동작, 앱은 수동 확인 |
| exec 모드 MCP 도구 승인 | 0.178은 `default_tools_approval_mode` 필요 | 0.174는 없이 성공 | 매니페스트에 명시 |
| 열린 파일 위 rename | 즉시 성공 | `EPERM`, 해제될 때까지 재시도 | W-07 재시도는 공통 코드 |
| NFD 파일을 NFC 이름으로 열기 | 열림(정규화 비구분) | `ENOENT` | W-02 |
| 긴 경로 | 전체 1,023 UTF-8바이트, 구성요소 255 UTF-16 | Node는 308자 허용, Git은 `core.longpaths` 없으면 누락 | W-06을 OS별 한계 중 엄한 쪽으로 |
| Git 기본 | `precomposeunicode=true`, `autocrlf` 없음 | 시스템 `autocrlf=true`, `longpaths` 없음 | EOL 정규화 해시 |
| 미서명/격리 바이너리 | bun 산출물 서명 깨짐 → SIGKILL. 격리+미공증 → 대화상자 대기 | MOTW가 CLI 실행을 막지 않음 | M1은 서명(양쪽)+공증(macOS) 필수 |
| 콘솔 인코딩 | 문제 없음 | PowerShell 캡처가 IBM437로 깨짐 | W-15 |

## platform-support.md에 반영할 구체적 변경

1. **E6 정정(macOS)**: "Unix에서는 `$SHELL -lc`"를 "계정 로그인 셸의 `-c`(관찰: 0.178/0.146 `/bin/zsh -c`, 비로그인, `$SHELL`과 무관)"로 고친다.
2. **훅 선언**: `mcp_tool` 훅 1순위 + Codex 최소 버전 요구(0.146 거부)를 적는다. macOS command 훅은 POSIX sh 문법, 변수는 큰따옴표로.
3. **GUI·CLI PATH 규칙(W-19 신설)**: 훅과 MCP는 로그인 셸 PATH를 받지 못할 수 있다. 런처는 절대 경로 후보로 Node를 찾는다.
4. **`.mcp.json`**: `default_tools_approval_mode="approve"`와 `env_vars`(Node 경로 변수 포함) 명시. `bin/nh` LF·실행 비트 검사.
5. **런처 Node 탐색 순서(macOS)**: `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node`와 `~/.cache/codex-runtimes/…/node/bin/node` 포함.
6. **M1 macOS 바이너리(W-17, W-18 신설)**: Developer ID 서명 + 공증 필수, bun 산출물 재서명, 격리 속성 대화상자 대기 위험과 JS 번들 폴백.
7. **APFS·경로 길이(W-20 신설, W-06 보강)**: 정규화 비구분, PATH_MAX 1,023바이트.
8. **Git**: `precomposeunicode=true`, `autocrlf` 없음 → OS별 블롭 차이. `git --version` 성공으로 판정.
9. **§4 iCloud**: 감지 휴리스틱과 "데스크탑 및 문서 폴더" 설정 확인, 충돌 사본 이름은 미검증.
10. **HTML 열기**: `open`을 detached로, 글꼴 판정에 `document.fonts.check()`를 쓰지 않는다.

## 수동 확인 필요 항목(macOS, 사용자 실행 절차)

1. **S1 앱 플러그인 MCP**: ChatGPT 앱 → 플러그인 → 로컬 마켓플레이스 추가(`.mcp.json` `"command":"./bin/nh"`, 경로에 한글·공백) → 설치 → 새 채팅에서 "nh 도구 목록 보여줘" → `hello`가 보이는지, 실행 비트가 설치 뒤에도 유지되는지(`ls -l`) 확인한다.
2. **S2**: 같은 플러그인의 MCP 서버가 받은 환경에 `CODEX_MCP_NODE_PATH`가 있는지(`env_vars`에 넣은 경우와 뺀 경우) 기록한다.
3. **S3 앱 훅 신뢰**: `hooks/hooks.json`(SessionStart, `mcp_tool` 하나, sh 문법 command 하나) → 신뢰 전 미실행 확인 → "Review hooks"에서 신뢰 → 실행 확인 → `$PLUGIN_ROOT` 확장과 훅 셸(`ps`)·PATH 기록. 계정 셸이 bash인 계정에서도 한 번.
4. **S4 앱 샌드박스**: 앱의 샌드박스·승인 설정별로 플러그인 MCP가 `~/Documents/달의 성/.nh/`에 쓸 수 있는지, 승인 창이 뜨는지 기록한다.
5. **S5**: Codex 앱 인앱 브라우저로 `검수/한눈에.html`을 열어 글꼴을 확인한다. Finder 더블클릭도 확인한다.
6. **S6**: google-drive 플러그인으로 Docs 하나를 읽고 우리 MCP에 본문을 전달한다.
7. **S7**: 마켓플레이스가 플랫폼별 패키지나 `PLUGIN_DATA` 내려받기를 허용하는지 확인한다. 설치된 플러그인 파일에 `com.apple.quarantine`이 붙는지(`xattr -l`) 확인한다.
8. **S8 공증**: Developer ID 서명 + 공증한 `nh`를 브라우저로 내려받아(격리 속성 있음) 셸과 플러그인 MCP로 실행해 대화상자가 없는지 확인한다.
9. **S9 Git 없음**: CLT와 Git이 없는 계정(또는 새 사용자)에서 `git --version`이 설치 창을 띄우는지, 종료 코드가 무엇인지, `xcode-select --install` 승인 흐름이 끝난 뒤 같은 세션에서 `git`이 보이는지 기록한다.
10. **S10 iCloud**: "데스크탑 및 문서 폴더"를 켠 계정에서 `~/Documents/달의 성`으로 연속 확정 20회, 두 번째 Mac에서 동시 편집 시 충돌 사본 이름과 "iCloud에서 아직 내려받지 않은 파일"(dataless) 읽기 오류 코드를 기록한다.
