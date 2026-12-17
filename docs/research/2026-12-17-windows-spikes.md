# Windows 실기기 스파이크 결과 (2026-12-17)

> 대상 문서: `docs/design/platform-support.md` §7(S1–S10). S9(isomorphic-git)는 사용자 결정으로 취소했고, 그 대신 "Git 필수" 경로(설치 여부, `winget`, `git --version`)를 확인했다.
> 이 문서에는 실제로 관찰한 것만 적었다. 관찰하지 못한 것은 **수동 확인 필요** 또는 **미검증**으로 표시했다.

## 0. 환경과 방법

| 항목 | 값 |
|---|---|
| 기기 | Windows 11 Pro 10.0.26300(26H2), x64. 접속은 `ssh snowy@snowin`(cmd.exe)로 했다 |
| 로캘 | 시스템 로캘 en-US, ACP 1252, OEMCP 437. **한국어 Windows가 아니다.** 코드페이지 949 환경은 이 기기로 검증할 수 없다 |
| 세션 | SSH 세션은 Session 0이다. 콘솔 사용자(snowy)는 Session 1에 로그인해 있다. 그래서 GUI가 필요한 스파이크는 SSH로 관찰할 수 없다 |
| Codex 앱 | Appx `OpenAI.Codex` 26.1201.5006.0 (`C:\Program Files\WindowsApps\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0`). 런타임 Appx `OpenAI.CodexPrimaryRuntime` 26.1210.742.0과 26.1215.218.0 |
| Codex CLI | 앱 리소스의 `app\resources\codex.exe` = `codex-cli 0.174.0-alpha.17`(이 문서의 Codex 실험은 모두 이 exe로 했다). `%LOCALAPPDATA%\OpenAI\Codex\bin\9e1da79431da526b\codex.exe`와 `~\.codex\plugins\.plugin-appserver\codex.exe` = `0.167.0-alpha.4.1`. PATH에는 `codex`가 없다 |
| Claude Code | `C:\Users\snowy\.local\bin\claude.exe` 2.1.331 |
| Node | 시스템 `C:\nvm4w\nodejs\node.exe` v26.13.1. Codex 번들 Node는 §S2 참고 |
| Git | `C:\Program Files\Git\cmd\git.exe` 2.56.0.windows.4, `winget` v1.30.320 |

작업 위치는 `%TEMP%\nh-spike`였다. 그 아래에 플러그인을 흉내 낸 폴더 `플러그인 폴더\novel harness\`(한글과 공백 포함)와 작품 폴더 `달의 성\`을 만들었다. 끝난 뒤 `%TEMP%\nh-spike`와 임시 스크립트를 모두 지웠고 `GONE`으로 삭제를 확인했다.

실험 도구(의존성 없음):
- `cli.mjs`: `mcp <label>` 모드는 줄 단위 JSON-RPC로 동작하는 stdio MCP 서버다. `initialize`, `tools/list`, `tools/call`(도구 `hello`는 `안녕 달의 성 (server=…, echo=…)`를 돌려준다)을 구현했다. 시작할 때 argv, execPath, cwd, 환경변수 키를 로그로 남기고, `.nh/probe-<label>.txt`를 써 보는 쓰기 프로브도 한다. `hook <label>` 모드는 stdin 이벤트 JSON을 읽은 뒤 `{"hookSpecificOutput":{"additionalContext":"NH-SPIKE(<label>): 비밀단어는 …"}}`를 출력한다.
- `bin/nh`: 확장자 없는 sh 런처다. `bin/nh.cmd`: `CODEX_MCP_NODE_PATH`, `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe`, PATH의 `node` 순서로 Node를 찾는다.
- 프로세스 감시: `Get-CimInstance Win32_Process`를 40ms 간격으로 돌려 자식 프로세스의 명령줄을 기록했다.

모델 호출 예산과 실제 사용:

| 도구 | 실제 모델 호출 | 모델을 호출하지 않은 진단 실행 |
|---|---|---|
| Codex | 3회(r1, r2, r4) | 8회. 존재하지 않는 모델 `-m nh-nonexistent-model`을 지정해 요청이 거부되게 했다. 세션 시작 훅과 MCP 기동은 요청 전에 일어나므로 관찰할 수 있다. 그중 diag7은 빈 임시 `CODEX_HOME`(인증 없음)으로 실행해 rollout 파일을 얻었다 |
| Claude | 0회 | 3회. 빈 임시 `CLAUDE_CONFIG_DIR`로 실행했으므로 "Not logged in"으로 끝났다. 훅과 MCP 기동은 그보다 먼저 일어난다 |

영구 설정 무변경 확인: 실험 전과 후의 `~\.codex\config.toml` SHA-256이 같다(`74FD7629…7559`). `~\.claude\settings.json`도 같다(`08D0A4B2…6BD3`). `~\.codex\hooks.json`과 `%ProgramData%\OpenAI\Codex\hooks.json`은 없다. `~\.claude.json`의 수정 시각은 2026-11-25 그대로다. `~\.codex\sessions`와 `session_index.jsonl`에 실험 스레드 ID(`01a282a…`)가 없다. 사용자 PATH 길이도 그대로다. Codex는 `--ephemeral --ignore-user-config`와 `-c` 덮어쓰기로만 설정했다. 훅 신뢰는 `--dangerously-bypass-hook-trust`로 이번 실행에만 우회했다.

---

## S1. 플러그인 MCP 기동(확장자 없는 `./bin/nh`)

**절차**
1. 앱 번들 플러그인을 확인했다(읽기 전용). 경로는 `…\app\resources\plugins\openai-bundled\plugins\codex-app-tools\.mcp.json`과 `scripts\`, 그리고 사용자 캐시 `~\.codex\plugins\cache\openai-bundled\codex-app-tools\26.1201.41126\.mcp.json`이다.
2. Node 드라이버로 `codex.exe exec`을 실행했다. 인자를 UTF-16으로 넘기려고 Node `spawnSync`를 썼다. MCP 서버 다섯 개를 `-c`로 등록했다.
   - `nh_bare`: `command='…\플러그인 폴더\novel harness\bin\nh'`(확장자 없음, 절대 경로)
   - `nh_cmd`: `command='…\bin\nh.cmd'`
   - `nh_call`: `command='cmd.exe'`, `args=["/d","/s","/c","call","./bin/nh.cmd","mcp","nh_call"]`, `cwd=<플러그인 루트>`(앱 번들과 같은 형식)
   - `nh_rel`: `command='./bin/nh'`, `cwd=<플러그인 루트>`
   - `nh_node`: `command=<node.exe>`, `args=[<cli.mjs>, …]`(기준선)
   - 공통 옵션은 `exec --skip-git-repo-check --ephemeral --ignore-user-config --json -s read-only -C "<…\달의 성>"`이다. 프롬프트는 "nh_ 서버마다 hello를 text='달의 성'으로 한 번씩 호출하라"였다.
3. 진단 실행(diag8)에서 `RUST_LOG=codex_rmcp_client=debug`로 명령 해석 로그를 받았다. 이때는 같은 폴더에 `nh.exe`를 둔 상태였다.

**관찰 결과**
- **Windows 앱 번들의 `.mcp.json`은 macOS와 다르다.** Windows에서는 `"command": "cmd.exe"`, `"args": ["/d","/s","/c","call","./scripts/launch_codex_app_tools_mcp.cmd","./server.mjs"]`다. macOS(`/Applications/ChatGPT.app`, 26.1212.42035)는 `"command": "./scripts/launch_codex_app_tools_mcp"`, `"args": ["./server.mjs"]`다. 즉 OpenAI는 OS별로 다른 매니페스트를 패키지에 넣는다. 두 런처 파일은 양쪽 패키지에 모두 들어 있다.
- 사용자 캐시에 복사된 `.mcp.json`에서는 `cwd`가 `"C:/Users/snowy/.codex/plugins/cache/openai-bundled/codex-app-tools/26.1201.41126"`라는 절대 경로로 바뀌어 있었다.
- r1에서는 다섯 서버가 모두 떴고, 모델이 다섯 서버의 `hello`를 모두 호출했다(`"status":"completed"`, 결과 `안녕 달의 성 (server=nh_bare, echo=달의 성)` 등). 서버가 받은 인자는 `textHex=eb8bacec9d9820ec84b1`, 곧 UTF-8 "달의 성"이었다.
- 확장자 없는 경로는 PATHEXT로 해석된다. nh.exe가 없을 때(r1) `nh_bare`와 `nh_rel`은 `nh.cmd`를 거쳐 실행됐다. 서버 환경에 cmd가 넣는 `PROMPT`가 있었고, `execPath`는 `nh.cmd`가 고른 cua_node였다. nh.exe를 같은 폴더에 둔 diag8의 해석 로그는 다음과 같다.
  `Resolved "…\bin\nh" to "…\bin\nh.exe"`, `Resolved "./bin/nh" to "…\bin\nh.exe"`
  **`.exe`가 `.cmd`보다 먼저 선택된다.**
- `.cmd`의 실제 기동 명령줄(프로세스 감시): `cmd.exe /e:ON /v:OFF /d /c ""C:\…\플러그인 폴더\novel harness\bin\nh.cmd" mcp nh_cmd_r2"`.
- MCP 서버의 cwd: `cwd`를 주지 않으면 세션 cwd(`…\달의 성`)이고, 주면 그 폴더다.
- MCP 서버가 받은 환경변수는 21개뿐이다: `APPDATA, COMSPEC, HOMEDRIVE, HOMEPATH, LOCALAPPDATA, PATH, PATHEXT, PROGRAMDATA, PROGRAMFILES, PROGRAMFILES(X86), PROGRAMW6432, PROMPT, SHELL, SYSTEMDRIVE, SYSTEMROOT, TEMP, TMP, USERDOMAIN, USERNAME, USERPROFILE, WINDIR`(`PROMPT`는 cmd가 추가한 것이다). Codex 프로세스에 준 `NH_ROOT`는 전달되지 않았다. `mcp_servers.<n>.env_vars=["NH_ROOT"]`를 주자 전달됐다(r2).
- Codex와 Claude 모두 `initialize`보다 먼저 `server/discover`를 보낸다. 우리 서버는 -32601로 응답했고, 이후 흐름은 정상이었다.
- 참고(Claude, 인증 없음): `--mcp-config`에 `command=…\bin\nh`(확장자 없음)와 `…\bin\nh.cmd`를 줬더니 둘 다 기동해 `tools/list`까지 받았다. 확장자 없는 쪽도 cmd를 거쳐 실행됐다(환경에 `PROMPT`가 있었다).
- 참고(Node): `child_process.spawn('…\nh.cmd')`를 `shell` 없이 실행하면 `EINVAL`이다(Node v26). 확장자 없는 `…\bin\nh`를 spawn하면 `ENOENT`다.

**판정**: **CLI 대리 검증은 통과**(앱에 들어 있는 codex.exe 0.174로 확인). 앱에서 로컬 마켓플레이스로 플러그인을 설치하는 경로는 **수동 확인 필요**다.

**설계 영향**
- `.mcp.json`의 `"command": "./bin/nh"` 하나로 Windows CLI에서도 `nh.cmd`가 뜬다. 다만 OpenAI 자신은 Windows용 매니페스트를 따로 두고 `cmd.exe /d /s /c call` 형식을 쓴다. 앱의 플러그인 로더가 CLI와 같은 해석기를 쓰는지는 S1 수동 확인으로 판단한다.
- `bin/`에 `nh.exe`(M1)와 `nh.cmd`를 함께 두면 `.exe`가 선택된다. M1에서 exe를 넣을 때는 그 exe가 런처와 같은 CLI 계약(`mcp`, `hook …`)을 지켜야 한다.
- MCP 서버에서 사용자 정의 환경변수를 기대하면 안 된다. 필요하면 `env_vars`로 명시한다.
- `server/discover` 같은 모르는 메서드에는 반드시 JSON-RPC 오류로 응답한다(무시하면 기동이 지연될 수 있다).

## S2. 번들 Node와 `CODEX_MCP_NODE_PATH`

**절차**: PowerShell에서 `Get-AppxPackage`, `Get-ChildItem`, `manifest.json`, `node --version`으로 확인했다(읽기 전용). MCP 로그에 남은 `execPath`도 함께 봤다.

**관찰 결과**

| 위치 | 버전 |
|---|---|
| `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\bbc9141fe9f920ac\bin\node.exe` | v24.22.1 (manifest `node_version: 24.22.1-cua.1`, `platform: windows`, `arch: x64`) |
| `…\OpenAI.Codex_…\app\resources\cua_node\bin\node.exe`(`%CODEX_ELECTRON_RESOURCES_PATH%\cua_node` 후보) | v24.22.3 |
| `…\OpenAI.CodexPrimaryRuntime.v26-1215-218-0_…\dependencies\node\bin\node.exe` | v24.24.0 (`runtime.json`의 `nodeVersion: 24.24.0-cua.1`) |

- `launch_codex_app_tools_mcp.cmd`의 Node 탐색 순서: `CODEX_MCP_NODE_PATH` → `CODEX_BROWSER_USE_NODE_PATH` → `%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe` → `%CODEX_CLI_PATH%` 옆 `cua_node` → `%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe` → `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe` → `where node`.
- CLI(`codex exec`)가 띄운 MCP 서버의 환경에는 `CODEX_MCP_NODE_PATH`와 `CODEX_ELECTRON_RESOURCES_PATH`가 없었다. 우리 `nh.cmd`는 `%LOCALAPPDATA%` 런타임 Node(v24.22.1)를 골랐다. 이 기기에는 시스템 Node v26도 PATH에 있었지만 런처의 순서대로 cua_node가 먼저 선택됐다.
- 앱이 MCP 서버에 `CODEX_MCP_NODE_PATH`를 넣어 주는지는 이번에 관찰하지 못했다(앱 GUI 세션에서만 볼 수 있다).

**판정**: **통과**. Node 22 이상이 세 곳에 있다. 다만 "Node를 따로 설치하지 않은 계정"은 이 기기로 재현할 수 없다.

**설계 영향**: `nh.cmd`의 탐색 순서는 OpenAI `.cmd` 런처를 따르되, 적어도 `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe`는 반드시 포함한다. `CODEX_MCP_NODE_PATH`는 CLI 경로에서 주어지지 않으므로 이 변수에만 의존하지 않는다. 번들 Node 경로와 버전은 비공개 계약이므로(세 곳의 버전이 서로 다르다) 버전 하한(≥22)만 검사한다.

## S3. Codex 훅(Windows 셸, 변수 확장, 한글 경로, 출력 주입)

**절차**
1. r1과 r2: 훅을 `-c hooks.SessionStart=[{hooks=[{type="command",command='…',commandWindows='"%NH_ROOT%\bin\nh.cmd" hook cfg_ss',timeout=30}]}]`로 등록했다. UserPromptSubmit과 Stop에도 같은 형식을 썼다. 프로젝트 `.codex\hooks.json`에도 훅을 넣고 `-c projects.<경로>.trust_level="trusted"`로 이번 실행에서만 신뢰했다. 실행 인자에는 `--dangerously-bypass-hook-trust`를 줬다. r2에서는 절대 경로, `%TEMP%`, `%NH_ROOT%`의 세 가지 형식과 `2>>"…hookerr.txt"` 리디렉션을 함께 넣었다.
2. 결과 파일이 하나도 생기지 않아서 진단 실행 diag1~diag5를 했다. `RUST_LOG=debug`에서는 `codex.hooks.run` 계측기가 생성됐으므로 훅은 실행된 것이었다. 그래서 프로세스 감시(diag5)로 실제 명령줄을 기록했다.
3. diag6과 r4: PowerShell 문법으로 바꿨다(`& "<abs>\nh.cmd" hook …`, `& "$env:NH_ROOT\bin\nh.cmd" hook …`). `type="mcp_tool"` 훅(`server="nh_cmd"`, `tool="hello"`, `input={text="hook:${hook_event_name}"}`)도 추가했다.
4. diag7: 빈 임시 `CODEX_HOME`으로 `--ephemeral` 없이 실행해 rollout JSONL을 얻었다. 여기서 주입 결과를 확인했다.

**관찰 결과**
- **이 기기의 Codex 0.174는 Windows 훅을 cmd.exe가 아니라 Windows PowerShell 5.1로 실행한다.** 감시한 명령줄은 다음과 같다.
  ```
  "C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "\"C:\…\nh.cmd\" hook r2_ss_abs 2>>\"…\hookerr-r2_ss_abs.txt\"
  if ($?) { exit 0 }
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
  exit 1"
  ```
  `commandWindows`가 쓰였다(`command`의 `echo unix-…`는 실행되지 않았다). `openai/codex` main 소스(`core/src/session/mod.rs`)는 훅 셸로 세션 환경의 `shell`(사용자 기본 셸 감지 결과)을 넘긴다. 셸 정보가 없을 때만 `%COMSPEC% /C`를 쓴다(`hooks/src/engine/command_runner.rs` `build_command`). 이 기기에는 `pwsh`가 없다.
- 그래서 cmd 문법(`"…\nh.cmd" hook x`, `%VAR%`)은 PowerShell 파서 오류로 실패한다. 같은 문자열을 직접 실행하면 `Unexpected token 'hook' in expression or statement.`가 난다. 리디렉션 파일조차 생기지 않았다. **E6("cmd.exe /C로 실행")과 E7("%PLUGIN_ROOT%를 써야 한다")은 이 기기에서 틀렸다.**
- PowerShell 문법은 동작했다. `& "<한글·공백 절대 경로>\nh.cmd" hook r4_ps_abs`와 `& "$env:NH_ROOT\bin\nh.cmd" hook r4_ps_env`가 모두 실행됐다. 훅이 받은 stdin `cwd`는 `C:\…\nh-spike\달의 성`(UTF-8 정상)이었다. 이벤트 키는 SessionStart가 `session_id, transcript_path, cwd, hook_event_name, model, permission_mode, source`이고 UserPromptSubmit은 여기에 `turn_id, prompt`가 더해진다. Stop 훅도 r4에서 실행됐다.
- 훅 프로세스는 Codex 프로세스의 환경을 대부분 물려받는다(54개 키, `NH_ROOT` 포함). MCP의 21개와 대조된다.
- **주입 확인(diag7 rollout).** `developer` 메시지로 다음이 들어갔다.
  - `NH-SPIKE(r4_ps_abs): 비밀단어는 '바다표범-r4_ps_abs' 입니다.`(provenance `{"type":"harness","hook":true}`, kind `hooks.additional_context`)
  - `mcp_tool` 훅 결과 `안녕 달의 성 (server=nh_cmd_r4, echo=hook:SessionStart)`(provenance `{"type":"tool","namespace":"mcp__nh_cmd"}`)
  - UserPromptSubmit의 `mcp_tool` 입력에서 `${prompt}`가 실제 프롬프트로 펼쳐졌다.
  한글 출력은 깨지지 않았다. PowerShell 5.1과 cmd를 거쳐 파이프로 받은 훅 stdout 바이트도 별도 실험에서 UTF-8 그대로였다(`utf8Ok:true`).
- 실제 모델 실행(r2, r4)에서는 모델이 "hidden instructions / injected context는 공개할 수 없다"며 주입 내용을 말하지 않았다. 그래서 주입 확인은 rollout으로만 했다.
- `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT` 주입은 플러그인을 설치해야 관찰할 수 있어 **미검증**이다. 이번에는 같은 메커니즘인 사용자 정의 변수 `NH_ROOT`로 대신 확인했다.
- 신뢰 전 미실행, "Review hooks" UI는 **수동 확인 필요**다(이번에는 우회 플래그를 썼다).

**판정**: **설계 가정(cmd.exe, `%VAR%`)은 실패**. PowerShell 문법 command 훅과 `mcp_tool` 훅은 **통과**. 플러그인 변수와 신뢰 UI는 **수동 확인 필요**.

**설계 영향**
- Codex의 Windows 훅 셸은 고정되어 있지 않다. 사용자 기본 셸에 따라 달라진다(이 기기는 PowerShell 5.1이고, 셸 정보가 없으면 cmd다). 한 문자열로 두 셸을 모두 만족시키기 어렵다.
- **1순위는 `mcp_tool` 훅이다.** 셸, 따옴표, 변수 확장, 코드페이지 문제가 모두 사라지고, 같은 매니페스트가 macOS에서도 그대로 동작한다. SessionStart 시점에도 MCP 서버가 이미 연결되어 있었다.
- command 훅이 꼭 필요하면 `commandWindows`를 PowerShell 문법(`& "$env:PLUGIN_ROOT\bin\nh.cmd" hook stop`)으로 쓴다. 셸이 cmd인 환경을 위한 대비책은 S3 수동 확인 결과를 보고 정한다.

## S3-b. Claude Code 훅(exec form과 shell form)

**절차**: 임시 `--settings` JSON에 SessionStart 훅 다섯 개를 넣었다. `--mcp-config … --strict-mcp-config --no-session-persistence`를 쓰고, `CLAUDE_CONFIG_DIR`은 빈 임시 폴더(인증 없음)로 했다. `--debug hooks` 로그도 받았다.
1. exec form `.cmd`: `{"command":"…\bin\nh.cmd","args":["hook","…"]}`
2. exec form `node.exe`: `{"command":"C:\nvm4w\nodejs\node.exe","args":["…\cli.mjs","hook","…"]}`
3. exec form exe: `{"command":"…\bin\nh.exe","args":["hook","…"]}`(bun으로 만든 exe, S8)
4. shell form 기본: `"command":"\"…\bin\nh.cmd\" hook …"`
5. shell form PowerShell: `"shell":"powershell","command":"& \"…\bin\nh.cmd\" hook …"`

**관찰 결과**
- 1번은 실패했다: `[ERROR] Hook failed to run (SessionStart:startup): spawn C:\…\bin\nh.cmd EINVAL`. 공식 문서(E9)와 같다.
- 2번과 3번은 성공했다(각각 76ms, 72ms). `Hook SessionStart (…) provided additionalContext (54 chars)`.
- 4번은 성공했다(165ms). Git Bash에서 실행됐다(환경에 `MSYSTEM`이 있고, `CLAUDE_PROJECT_DIR`이 `C:/Users/…/달의 성`처럼 슬래시로 바뀌어 있었다).
- 5번도 성공했다(360ms).
- UserPromptSubmit exec form(node.exe)도 성공했다. 인증이 없어 결과는 `Not logged in · Please run /login`이지만, 훅과 MCP 기동은 그 전에 일어났다.

**판정**: **통과**. `.cmd` exec form이 실패한다는 것도 확인했다.

**설계 영향**: Claude Code는 M0에서도 shell form으로 `nh.cmd`를 실행할 수 있다. 단, 기본 shell form은 Git Bash가 있을 때만 그렇게 동작하고, 없으면 PowerShell로 실행된다(E9). 그러니 `"shell":"powershell"`과 `&` 형식이 결정적이다. `${CLAUDE_PLUGIN_ROOT}`를 PowerShell에서 어떻게 펼치는지는 플러그인 설치 상태에서 **미검증**이다(문서 예시는 `$env:CLAUDE_PLUGIN_ROOT`). M1에서 exe가 나오면 exec form이 가장 단순하다.

## S4. 샌드박스와 MCP·훅 프로세스

**절차**: S1/S3과 같은 실행에서 `-s read-only`로 실험했다. r4, diag6, diag7은 프로젝트 신뢰 덮어쓰기 없이(미신뢰) 실행했다. MCP 서버는 시작할 때 작품 폴더의 `.nh\probe-<label>.txt`에 썼다. 훅은 `%TEMP%\nh-spike\logs`(작업 폴더 밖)에 로그를 썼다.

**관찰 결과**: 모든 실행에서 MCP 쓰기 프로브가 `{"ev":"write-probe","ok":true}`였다(신뢰/미신뢰, read-only 모두). 훅도 작업 폴더 밖의 로그를 썼다. 따라서 **CLI `codex exec`의 `-s read-only` 샌드박스는 MCP 서버와 훅 프로세스에 적용되지 않았다.** OneDrive 아래의 실제 작품 폴더는 작업 규칙(임시 폴더만 사용) 때문에 시험하지 않았다. 앱의 샌드박스 모드(앱 서버 명령줄에 `-c features.prefer_mxc=true`가 보였다)에서의 동작은 관찰하지 못했다.

**판정**: CLI는 **통과**(쓰기 가능). 앱의 MXC/elevated/unelevated와 OneDrive 폴더는 **수동 확인 필요**.

**설계 영향**: CLI에서는 MCP 서버가 `.nh/`를 쓰는 데 승인 절차가 필요 없다. 그러나 앱의 샌드박스 결과가 다를 수 있으므로, 쓰기 실패(`EACCES`/`EPERM`)는 `skipped(unwritable)` 같은 명시적 상태로 알려야 한다. 조용히 넘어가면 안 된다.

## S5. 콘솔 인코딩과 HTML 열기

**절차**
1. SSH 비-PTY(파이프)와 PTY(`script -q … ssh -tt`, ConPTY)에서 각각 `.cmd`를 실행했다. 내용은 `chcp`, `node hello.js`, `echo <UTF-8 한글>`, `chcp 65001`, 그리고 다시 `node hello.js`다.
2. PowerShell 5.1 스크립트(UTF-8 BOM): `[Console]::OutputEncoding`, `$OutputEncoding`을 확인하고, 네이티브 출력을 변수로 받았다(`$x = & node -e "process.stdout.write('안녕 달의 성')"`). 문자열을 파이프로 네이티브 stdin에 넘기는 것도 해 봤다.
3. HTML: `검수\한눈에.html`을 만들고 `cmd /d /s /c "start "" "<path>""`(verbatim)와 `explorer.exe <path>`로 열었다. 앞뒤로 `msedge.exe` 프로세스 목록을 비교했다. 기본 브라우저 연결은 레지스트리를 읽어 확인했다.

**관찰 결과**
- PTY(cp437): `node-tty=true 안녕 달의 성`(정상). cmd 내장 `echo`의 UTF-8 바이트는 `cmd-echo: ∞òêδàò`로 깨졌다. `chcp 65001` 뒤에도 Node 출력은 정상이었다. **Node TTY 출력은 코드페이지와 무관하게 정상이었다.**
- 파이프(비-PTY): Node는 UTF-8 바이트를 그대로 내보냈다(`node-tty=undefined 안녕 달의 성`).
- PowerShell 5.1: `OutputEncoding=IBM437`, `$OutputEncoding=us-ascii`.
  - 네이티브 출력을 변수로 받으면 깨졌다(`equal=False`, 받은 코드 포인트 `8734,242,234,…`). `[Console]::OutputEncoding=[Text.Encoding]::UTF8`로 바꾸자 `equal=True`가 됐다.
  - 문자열을 네이티브 stdin으로 넘기면 기본값에서 `3f3f203f0d0a`(`?? ?`)가 됐다. `$OutputEncoding`을 UTF-8로 바꾸자 `eb8bacec9d9820ec84b10d0a`가 됐다.
  - 반면 리디렉션 없이 실행한 마지막 네이티브 명령(훅이 이 경우다)은 stdout 바이트를 그대로 전달했다(S3).
- HTML: `start`는 종료 코드 0이었지만 새 `msedge.exe`는 생기지 않았다(Edge 프로세스는 Session 1에만 있었다). `explorer.exe <path>`는 15초 동안 끝나지 않아 강제 종료했다. 기본 연결은 `https` ProgId `MSEdgeHTM`, `.html` UserChoice `MSEdgeHTM`(`assoc .html=htmlfile`)이다.
- 실험 중 Node 인자 이스케이프 실수로(`start \"\" …`) `start`가 멈춘 적이 있다. `taskkill /T`로 그 프로세스 트리만 정리했다.

**판정**: 콘솔은 **통과**(Node TTY와 파이프). PowerShell 캡처는 **실패**(설정을 바꾸지 않으면 깨진다). HTML 열기와 글꼴 렌더링은 **수동 확인 필요**(Session 0에서는 관찰할 수 없다).

**설계 영향**: W-15를 유지한다(chcp를 실행하지 않는다). 다음을 추가한다.
- 작가 안내문에 `nh … | …`처럼 PowerShell에서 출력을 파이프하거나 변수로 받는 예시를 넣지 않는다.
- 우리 코드가 PowerShell을 통해 다른 프로그램의 출력을 받을 일이 있으면 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`을 명령 앞에 붙인다.
- HTML을 열 때 `cmd`의 `start`를 쓰면 따옴표 규칙이 취약하다. Node에서는 `windowsVerbatimArguments`로 `""<path>""`를 정확히 만들거나 `explorer.exe`를 쓰되, 반드시 비동기·분리(detached)로 실행하고 종료를 기다리지 않는다.

## S6. google-drive 플러그인

시도하지 않았다(GUI와 계정 연결이 필요하다). **수동 확인 필요**. 다만 Windows 사용자 캐시에 `openai-curated-remote\*` 플러그인(github, gmail, google-calendar 등)이 설치돼 있는 것은 확인했다. `google-drive`는 목록에 없었다.

## S7. 마켓플레이스의 플랫폼별 패키지

**관찰 결과**: 마켓플레이스 기능 자체는 확인하지 못했다. 간접 증거는 두 가지다. ① OpenAI는 앱 번들 안에서 OS별로 다른 `.mcp.json`을 넣는다(S1). ② 앱 리소스에 `plugin-signatures\openai-bundled`가 있다(번들 플러그인 서명). 사용자 캐시가 `cwd`를 절대 경로로 다시 쓰는 것으로 보아, 설치할 때 매니페스트를 가공한다.

**판정**: **수동 확인 필요**.

**설계 영향**: 매니페스트 하나(`./bin/nh`)로 충분한지는 S1 수동 확인으로 정한다. 부족하면 OS별 패키지나 OS별 `.mcp.json` 생성이 필요하다.

## S8. 단일 실행 파일(bun) 실행

**절차**: macOS에서 `bun build --compile --target=bun-windows-x64 nh.ts --outfile nh.exe`(bun 1.4.0)로 빌드했다. 결과는 PE32+ x86-64, 88,816,640바이트다. scp로 복사했고(MOTW 없음) 한글·공백 경로에서 실행했다. MOTW는 `Set-Content -Stream Zone.Identifier "[ZoneTransfer] ZoneId=3"`로 흉내 낸 뒤 `CreateProcess`(Node spawn)로 실행했다. 서명 상태는 `Get-AuthenticodeSignature`로 확인했다.

**관찰 결과**
- 첫 실행은 129ms에 성공했다. `nh.exe ok 안녕 달의 성 argv=["mcp","한글인자"]`(한글 argv 정상).
- 훅 모드(stdin JSON → JSON 출력)는 33ms였다.
- MOTW(ZoneId=3)가 붙은 사본도 CLI에서 실행됐다(SmartScreen은 개입하지 않았다).
- 서명 상태는 `NotSigned`다.
- Claude exec form으로 실행해도 성공했다(S3-b, 72ms).
- 이번 실행에서는 Defender 경고를 관찰하지 못했다.

**판정**: 실행은 **통과**. 브라우저로 내려받아 탐색기에서 더블클릭할 때의 SmartScreen, 그리고 서명 전후 비교는 **수동 확인 필요**. Node SEA와 deno 산출물은 이번에 시험하지 않았다.

**설계 영향**: M1 exe 후보로 bun이 Windows x64에서 동작한다. 에이전트가 CLI로 실행하는 경로에서는 MOTW가 막지 않았다. 사용자가 직접 더블클릭하는 경로가 없다면 SmartScreen 영향은 제한적이다(수동 확인으로 확정).

## S9(대체). Git 필수 경로

**절차**: `git --version`, `git config --show-origin --get core.autocrlf`, `git config --get core.longpaths`, `winget --version`(모두 읽기 전용). 임시 저장소에서 CRLF+BOM 파일 커밋과 300자 넘는 경로를 시험했다.

**관찰 결과**
- `git version 2.56.0.windows.4`(`C:\Program Files\Git\cmd\git.exe`), `winget v1.30.320`.
- `core.autocrlf`: 전역 설정은 없고 시스템 설정(`file:C:/Program Files/Git/etc/gitconfig`)이 `true`다. 그 결과 CRLF+BOM 파일을 커밋하면 블롭에서 CR은 없어지고(`hasCR:false`) BOM은 남았다(`hasBOM:true`).
- `core.longpaths`는 설정되어 있지 않다. 308자 경로는 Node로는 만들고 쓸 수 있었다(LongPathsEnabled=1). 그러나 `git status`는 `warning: could not open directory '…': Filename too long`를 내고 그 하위 파일을 빠뜨렸다(종료 코드 0).
- 참고: Codex Primary Runtime Appx 안에 비공개 Git이 들어 있다(`…\dependencies\native\git\cmd\git.exe`, 2.56.0.windows.4. `runtime.json`의 `nativeDependencies`에 `git`과 `powershell`이 있다).
- Git이 이미 설치돼 있어서 설치 흐름(`winget install --id Git.Git -e --source winget`)은 실행하지 않았다.

**판정**: **통과**(Git과 winget 모두 있음). 설치 흐름은 **미실행**.

**설계 영향**
- Git 모드에서 우리가 만들거나 쓰는 저장소에는 저장소 로컬로 `core.longpaths=true`를 설정하거나, 모든 git 호출에 `-c core.longpaths=true`를 붙인다. 전역 설정은 바꾸지 않는다.
- `core.autocrlf=true`가 기본인 기기가 있으므로, 원고 해시와 locator는 작업 트리 바이트가 아니라 EOL을 정규화한 내용이나 블롭 기준으로 계산한다.
- Codex 런타임의 비공개 Git은 계약이 아니다. 사용자 결정("Git 설치 필수")대로 시스템 Git이 있는지를 `git --version` 성공으로 판정한다.
- `git status`가 경고를 내고도 0을 반환하므로 stderr의 `Filename too long`을 오류로 승격한다.

## S10. 파일 시스템(OneDrive 경합의 사전 조건)

**절차**: 레지스트리와 `GetFolderPath`를 읽었다. 작품 폴더 아래 `fs\`에서 Node 스크립트로 NFC/NFD, 대소문자, CRLF/BOM, 덮어쓰기 rename을 시험했다. 다른 프로세스(PowerShell `[IO.File]::Open(path,'Open','Read',<share>)`, 4초 유지)가 파일을 연 상태에서 rename, 덮어쓰기, 읽기를 하고, 100ms 간격으로 재시도했다. 숨김 파일 쓰기와 긴 경로도 시험했다.

**관찰 결과**
- `LongPathsEnabled=1`. `MyDocuments=C:\Users\snowy\OneDrive\문서`, Desktop도 OneDrive 아래다(`User Shell Folders.Personal`이 같다). `%OneDrive%=C:\Users\snowy\OneDrive`인데, 관찰 시점에 OneDrive 프로세스는 0개였다.
- NFC와 NFD 파일 이름은 각각 그대로 보존됐다(`isNFC:false`, 길이 16 대 10). NFD로 만든 파일을 NFC 이름으로 열면 `ENOENT`다. 대소문자는 구분하지 않는다(`CASE.TXT` 존재=true).
- 덮어쓰기 rename(대상이 닫혀 있을 때)은 성공했다.
- 다른 프로세스가 대상 파일을 열고 있을 때:

| 상대의 FileShare | `renameSync(tmp→대상)` | `writeFileSync(대상)` | `readFileSync(대상)` | 재시도 |
|---|---|---|---|---|
| None | EPERM | EBUSY | 성공(예상과 다름, 원인 미확인) | 39회, 4,169ms 뒤 성공 |
| Read | EPERM | EBUSY | 성공 | 39회, 4,172ms |
| ReadWrite | EPERM | 성공 | 성공 | 38회, 4,066ms |
| ReadWrite, Delete | EPERM | 성공 | 성공 | 39회, 4,168ms |

- 숨김 속성 파일: `'w'`로 열면 `EPERM`, `'r+'`로 열어 truncate한 뒤 쓰면 성공한다(E14와 일치).
- 긴 경로: Node는 308자 경로를 만들고 쓸 수 있었다. Git은 S9 참고.
- OneDrive 동기화 중 연속 확정 20회는 시험하지 않았다(OneDrive 미실행, 그리고 사용자 OneDrive 폴더에는 쓰지 않는다는 작업 규칙).

**판정**: 로컬 파일 시스템 의미론은 **통과**(관찰 완료). OneDrive 경합(S10 본래 시험)은 **차단/수동 확인 필요**.

**설계 영향**
- `fsx.atomicReplace`는 rename이 `EPERM`/`EBUSY`로 실패하면 지수 백오프로 재시도한다. 상한은 수 초 단위로 잡는다(관찰상 상대가 잡고 있는 시간만큼 기다려야 했다). 공유 모드와 관계없이 열린 대상에 대한 rename은 실패한다.
- 파일 이름 비교와 인덱스 키는 NFC로 정규화한다. 실제 파일을 열 때는 `readdir`로 얻은 원래 이름을 쓴다. Windows NTFS는 정규화를 구분한다.
- 숨김 파일은 `'r+'`와 truncate로 쓰거나, 숨김 속성을 쓰지 않는다.

---

## 요약표

| # | 내용 | 판정 | 핵심 근거 |
|---|---|---|---|
| S1 | MCP 기동(확장자 없는 command) | CLI 통과 / 앱은 수동 | 확장자 없는 `bin/nh`가 `nh.cmd`로 실행됨. 다섯 형식 모두 `hello` 호출 성공. 같은 폴더에 `.exe`가 있으면 `.exe`가 먼저 선택된다. Windows 앱 번들 `.mcp.json`은 `cmd.exe /d /s /c call …` |
| S2 | 번들 Node | 통과 | cua_node v24.22.1(LOCALAPPDATA), v24.22.3(app resources), runtime v24.24.0. CLI MCP 환경에 `CODEX_MCP_NODE_PATH` 없음 |
| S3 | Codex 훅 | 가정 실패 → 대체 통과 / 일부 수동 | 훅 셸이 `powershell.exe -NoProfile -Command`. `%VAR%`·cmd 따옴표 형식 실패. `& "…"`, `$env:VAR`, `mcp_tool` 훅 성공. 한글 additionalContext 주입은 rollout으로 확인 |
| S3-b | Claude 훅 | 통과 | exec `.cmd`는 `spawn EINVAL`. exec node/exe와 shell form(Git Bash, PowerShell `&`)은 성공 |
| S4 | 샌드박스 | CLI 통과 / 앱 수동 | `-s read-only`에서도 MCP·훅이 작업 폴더 안팎에 씀 |
| S5 | 인코딩·HTML | 콘솔 통과, PS 캡처 실패, HTML 수동 | Node TTY는 cp437에서도 정상. PS 5.1 캡처는 IBM437로 깨짐. Session 0에서 브라우저 미관찰 |
| S6 | google-drive | 수동 | 시도 안 함 |
| S7 | 플랫폼별 패키지 | 수동 | OS별 번들 매니페스트라는 간접 증거만 있음 |
| S8 | bun exe | 실행 통과 / SmartScreen 수동 | 129ms, 한글 argv 정상, MOTW CLI 실행 가능, NotSigned |
| S9→Git | Git 필수 경로 | 통과(설치 흐름 미실행) | git 2.56.0.windows.4, winget 1.30.320, 시스템 autocrlf=true, longpaths 미설정으로 `Filename too long` |
| S10 | 파일 시스템 / OneDrive | 로컬 통과 / OneDrive 차단 | 열린 대상에 rename하면 EPERM, 해제되면 재시도로 성공. NFD 보존. 문서 폴더가 OneDrive로 리디렉션됨 |

## platform-support.md에 반영할 구체적 변경

1. **E6/E7 정정.** "Codex 훅은 Windows에서 `%COMSPEC% /C`"를 "세션 기본 셸로 실행한다. 관찰한 기기(0.174.0-alpha.17)에서는 `powershell.exe -NoProfile -Command "<command>\nif ($?) …"`였고, 셸 정보가 없을 때만 `%COMSPEC% /C`다"로 고친다. `%PLUGIN_ROOT%` 권고는 삭제한다.
2. **§2.3 Codex 훅 선언 변경.** 1순위는 `{"type":"mcp_tool","server":"nh","tool":"hook_stop","input":{…}}` 형식의 `mcp_tool` 훅이다. 셸이 개입하지 않으므로 macOS와 Windows가 같은 선언을 쓴다. command 훅을 쓸 때는 `commandWindows`를 PowerShell 문법(`& "$env:PLUGIN_ROOT\bin\nh.cmd" hook stop`)으로 쓰고, cmd 셸 환경에서의 동작은 수동 확인 항목으로 남긴다.
3. **§2.3 Claude Code.** "Windows 지원은 exe가 나오는 M1부터"를 고친다. M0에서는 shell form `"shell":"powershell","command":"& \"${CLAUDE_PLUGIN_ROOT}\\bin\\nh.cmd\" hook stop"`(변수 확장은 미검증)을 쓰고, M1에서 exe가 나오면 exec form으로 바꾼다. macOS와 Windows가 M0부터 함께 지원된다는 원칙과 맞춘다.
4. **§2.3 `.mcp.json`.** `"command":"./bin/nh"`는 Windows CLI에서 PATHEXT로 `nh.cmd`로 해석된다(확인). 앱에서도 같은지는 S1 수동 확인으로 정한다. `bin/`에 `nh.exe`를 함께 두면 `.exe`가 선택된다는 점을 M1 배포 규칙에 적는다.
5. **MCP 환경변수 규칙 추가.** MCP 서버는 21개 기본 변수만 받는다. 필요한 변수는 `env_vars`에 명시한다. 모르는 메서드(`server/discover`)에는 -32601로 응답한다.
6. **런처 Node 탐색 순서**에 `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe`를 필수로 넣는다(CLI 경로에는 `CODEX_MCP_NODE_PATH`가 없다). 버전은 ≥22 하한만 검사한다.
7. **W-15 보강.** chcp를 쓰지 않는다(Node TTY는 정상). 안내문에 PowerShell 파이프나 변수 캡처 예시를 넣지 않는다. 내부에서 PowerShell로 출력을 받을 때는 `[Console]::OutputEncoding=UTF8`을 붙인다. 한국어 Windows(OEM 949) 실측은 아직 없다고 적는다.
8. **fsx 규칙.** rename/쓰기가 `EPERM`/`EBUSY`로 실패하면 지수 백오프로 재시도하고 상한은 수 초로 한다. 숨김 파일은 `'r+'`와 truncate로 쓴다. 파일 이름 비교는 NFC로 정규화하고 열 때는 실제 이름을 쓴다. 긴 경로는 Node에서 허용된다.
9. **Git 모드 규칙.** Git이 있는지는 `git --version` 성공으로 판정한다. 없으면 설명하고, 사용자가 승인하면 `winget install --id Git.Git -e --source winget`을 실행한다. 우리가 쓰는 저장소에는 로컬 `core.longpaths=true`를 설정한다. `Filename too long` 경고는 오류로 승격한다. `core.autocrlf=true`가 기본인 기기를 전제로 EOL을 정규화한 해시를 쓴다. Codex 런타임에 번들된 Git은 쓰지 않는다.
10. **§4 표.** "Windows, Git 없음 → isomorphic-git 판단은 S9로" 행을 "Git 모드는 Git 설치가 필수다. 없으면 ② 폴더만으로 진행하거나, 승인을 받아 설치한 뒤 ①로 진행한다"로 바꾼다(S9 취소 반영).
11. **HTML 열기.** 비동기·분리 실행으로 바꾸고 종료를 기다리지 않는다. `start`를 쓸 때는 verbatim으로 따옴표를 만든다. 실패하면 경로를 출력하는 대비책을 둔다.
12. **S4 문구.** "CLI `-s read-only`에서는 MCP 서버와 훅이 샌드박스 밖에서 실행된다(관찰)"를 추가하고, 앱 MXC 결과는 수동 확인으로 남긴다.

## 수동 확인 필요 항목(사용자 실행 절차)

1. **S1 앱 플러그인 MCP**: Windows ChatGPT/Codex 앱 → 설정 → 플러그인 → 로컬 마켓플레이스 추가(`.mcp.json`이 `"command":"./bin/nh"`인 테스트 플러그인 폴더, 경로에 한글과 공백 포함) → 플러그인 설치 → 새 채팅에서 "nh 도구 목록 보여줘" → MCP 도구 목록에 `hello`가 나오는지 확인한다. 안 나오면 `.mcp.json`을 `cmd.exe /d /s /c call ./bin/nh.cmd mcp`로 바꿔 다시 시험한다.
2. **S3 앱 훅 신뢰**: 같은 플러그인에 `hooks/hooks.json`(SessionStart, `mcp_tool` 하나, PowerShell 문법 `commandWindows` 하나)을 넣는다 → 새 채팅을 열어 **신뢰 전에는 실행되지 않는지** 확인한다 → "Review hooks"에서 신뢰 → 새 채팅에서 실행되는지 확인한다 → `$env:PLUGIN_ROOT`가 펼쳐지는지(훅이 로그 파일에 값을 쓰게 한다) 확인한다. 앱의 훅 셸이 PowerShell인지도 기록한다.
3. **S4 앱 샌드박스**: 앱 설정에서 샌드박스를 MXC, unelevated, elevated로 바꿔 가며, 플러그인 MCP가 `C:\Users\<사용자>\OneDrive\문서\달의 성\.nh\`에 파일을 쓸 수 있는지, 승인 창이 뜨는지 기록한다.
4. **S5 HTML과 글꼴**: 앱 인앱 브라우저로 `검수\한눈에.html`을 열고, 탐색기에서 더블클릭해서도 연다. Malgun Gothic으로 렌더링되는지 스크린샷을 남긴다. Windows Terminal(PowerShell)에서 `nh confirm` 한국어 출력을 확인한다.
5. **S6**: 앱에서 google-drive 플러그인을 연결한 뒤 Docs 한 개를 읽게 하고 우리 MCP로 본문을 전달한다.
6. **S7**: 마켓플레이스 문서나 UI에서 플랫폼별 패키지 또는 `PLUGIN_DATA` 내려받기가 허용되는지 확인한다.
7. **S8 SmartScreen**: 서명하지 않은 `nh.exe`를 브라우저로 내려받아 탐색기에서 더블클릭하고 SmartScreen 경고를 기록한다. 서명한 exe로 다시 한다.
8. **S10 OneDrive**: OneDrive를 실행해 동기화 중인 상태에서 `문서\달의 성`으로 연속 확정 20회를 하고, `EPERM` 재시도 로그, 원장 중복, 충돌 사본(`-PC이름` 접미사)을 확인한다.
9. **한국어 Windows**: 시스템 로캘이 ko-KR(OEMCP 949)인 기기에서 S5 콘솔 시험과 cmd 경로 시험을 다시 한다.
