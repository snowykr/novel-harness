# macOS·Windows 동등 지원: 배포·크로스플랫폼 규칙·CI·스파이크

> 위치: `architecture-plan.md` §2(배포), §3(저장 모드), §8.2(Git 설치), §9(훅·패키징), §10(M0), §11-5(실행 파일 대상 플랫폼)를 보완한다. 함께 보는 문서: `structure-and-review-axes.md`(커버리지 사유 코드), `question-loop.md`(답을 문서에 다시 쓰는 경로), `relative-order-gate.md`.
> 실측 근거: `docs/research/2026-12-17-macos-spikes.md`(이하 **[mac]**, macOS 27.2.1 arm64, Codex 0.178.0-alpha.5·0.146.0, Claude Code 2.1.347), `docs/research/2026-12-17-windows-spikes.md`(이하 **[win]**, Windows 11 26H2 x64, Codex 0.174.0-alpha.17, Claude Code 2.1.331).
> 조사일 2026-12-17. 출처를 붙이지 않은 문장은 설계 판단이다. 실기기에서 확인하지 않은 것은 **미검증**, 사용자가 GUI에서 해야 하는 것은 **수동 확인 필요**로 적었다.

## 0. 결론과 배포

macOS와 Windows는 M0부터 동등한 1급 대상이다. 어느 쪽도 먼저가 아니다. 모든 단계의 기능과 완료 기준은 두 OS에서 같고, 두 OS 실기기와 CI에서 모두 통과해야 다음 단계로 간다.

1. **M0는 두 OS 모두 런처 방식이다.** "JS 번들 + Codex 앱 내장 Node + 런처(macOS `bin/nh`, Windows `bin/nh.cmd`)". OpenAI가 앱에 넣은 `codex-app-tools` 플러그인도 같은 구조다(E4). 우리 바이너리가 없으므로 코드 서명, 공증, SmartScreen, Gatekeeper, 아키텍처별 빌드가 필요 없다. 격리 속성이 붙은 sh 런처와 `.mjs`도 대화상자 없이 실행됐다([mac] S8).
2. **M1에서 플랫폼별 서명 실행 파일(Windows `nh.exe` x64·arm64, macOS 서명·공증 `nh` arm64·x64)을 만든다.** Claude Code exec form 훅, Codex CLI, 앱 밖 실행을 위해서다. 1순위 도구는 `bun build --compile`, 대안은 Node SEA다(§2). macOS는 Developer ID 서명 + 공증이 없으면 격리된 바이너리가 대화상자에서 멈추고([mac] S8), bun 1.4.0 산출물은 재서명하지 않으면 실행 즉시 SIGKILL이다(E18). architecture-plan §11-5의 답은 **두 OS 모두 M0(런처)·M1(서명 실행 파일)**이다.
3. **훅은 `mcp_tool` 훅을 1순위로 한다.** 셸이 끼지 않으므로 두 OS가 같은 선언을 쓴다(E6, E19). command 훅은 OS마다 셸이 다르므로(macOS 계정 셸 `zsh -c`, Windows는 세션 기본 셸, 관찰은 PowerShell 5.1) OS별 문법으로 따로 적는다. 훅이 없어도 core 경로의 기록 무결성은 유지된다.
4. **저장 모드 기본값은 OS와 무관하다.** 첫 대화에서 작가에게 묻고(architecture-plan §8.2), Git 모드는 시스템 Git이 필수다. 없으면 승인을 받아 설치한다(Windows `winget install --id Git.Git -e --source winget`, macOS `xcode-select --install` 또는 Homebrew가 있으면 `brew install git`). Git을 대신하는 내장 구현(isomorphic-git)은 쓰지 않는다. 동기화 폴더(OneDrive, iCloud Drive 등)는 처음 열 때 한 번 경고한다(§4).
5. **CI는 M0부터 `windows-latest` + `macos-latest` + `ubuntu-latest`를 같은 등급의 필수 게이트로 돌린다.** 픽스처에는 한글·NFD 파일명, CRLF, BOM, OS별 경로 길이 한계, 충돌 사본 이름을 넣는다(§5).

## 1. 조사 결과

| # | 사실 | 출처 | 상태 |
|---|---|---|---|
| E1 | Windows용 ChatGPT 데스크톱 앱(Codex 포함)은 PowerShell과 네이티브 샌드박스에서 동작하고 플러그인·스킬을 지원한다. WSL2 에이전트는 선택. 설치는 MS Store(`winget install --id 9PLM9XGG6VKS -s msstore`) | https://learn.chatgpt.com/docs/windows/windows-app.md | 문서 |
| E2 | Windows 샌드박스는 `mxc`(Win11 24H2 26100.9278+ 권장), `elevated`, `unelevated`. Windows 10 1809+는 best effort | https://learn.chatgpt.com/docs/windows/windows-sandbox.md | 문서 |
| E3 | 앱의 Git 기능은 네이티브 Git이 있어야 한다(문서는 `winget install Git.Git` 안내). PowerShell 실행 정책 오류(`npm.ps1 cannot be loaded`)가 알려진 문제다 | E1 문서 | 문서 |
| E4 | 앱 번들 플러그인 `codex-app-tools`는 같은 폴더에 확장자 없는 sh 런처와 `.cmd` 런처를 둔다. **`.mcp.json`은 OS별로 다르다**: macOS `"command":"./scripts/launch_codex_app_tools_mcp"`, Windows `"command":"cmd.exe","args":["/d","/s","/c","call","./scripts/launch_codex_app_tools_mcp.cmd",…]`. macOS 번들은 `default_tools_approval_mode:"approve"`와 `env_vars`(`CODEX_MCP_NODE_PATH`, `CODEX_ELECTRON_RESOURCES_PATH`, `CODEX_CLI_PATH`, `XDG_CACHE_HOME`, `HOME`, `LOCALAPPDATA`, `PATH` 등)를 명시한다 | 로컬 앱 번들 `…/plugins/openai-bundled/plugins/codex-app-tools/` | 확인([mac] S1, [win] S1) |
| E5 | 번들 Node: macOS `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node` v24.24.0(Developer ID 서명)와 `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` v24.24.0. Windows `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\<hash>\bin\node.exe` v24.22.1, 앱 리소스 v24.22.3, 런타임 Appx v24.24.0. 공개 문서에 `CODEX_MCP_NODE_PATH`는 없다. 앱 서버 환경에는 있고(macOS 관찰), CLI가 띄운 MCP 환경에는 두 OS 모두 없다 | [mac] S2, [win] S2. `learn.chatgpt.com/docs/extend/mcp.md` | 확인. 비공개 계약이라 바뀔 수 있음 |
| E6 | Codex 훅 `command`는 문자열이고 **세션의 사용자 기본 셸로 실행된다.** 관찰: macOS(0.178·0.146)는 계정 로그인 셸의 비로그인 `-c`(`/bin/zsh -c "<command>"`, `$SHELL`을 바꿔도 같음, `~/.zshenv`만 적용되고 `~/.zprofile`·`path_helper`는 돌지 않음). Windows(0.174.0-alpha.17)는 `powershell.exe -NoProfile -Command "<command>\nif ($?) { exit 0 } …"`. 셸 정보가 없을 때만 `%COMSPEC% /C`다. `commandWindows`가 있으면 Windows에서 그것을 쓴다. 플러그인 훅에는 `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT`가 들어온다고 문서화돼 있다. 훅은 해시 기준 신뢰 승인이 필요하다("Review hooks") | 관찰 [mac] S3, [win] S3. 소스 `openai/codex` `core/src/session/mod.rs`, `hooks/src/engine/command_runner.rs` `build_command`. 문서 https://learn.chatgpt.com/docs/hooks.md, https://developers.openai.com/plugins/build/plugins.md | 확인. 플러그인 변수 주입과 신뢰 UI는 **수동 확인 필요** |
| E7 | 그래서 한 문자열로 두 OS를 만족시킬 수 없다. Windows에서 cmd 문법(`"%PLUGIN_ROOT%\…" hook x`)은 PowerShell 파서 오류로 실패했고, PowerShell 문법(`& "$env:VAR\bin\nh.cmd" hook x`)은 성공했다. macOS에서는 sh 문법(`"$VAR/bin/nh" hook x`)이 성공했다. 따옴표 없는 `${VAR}/bin/nh`도 zsh에서는 됐지만 bash/sh에서는 공백에서 깨지므로 쓰지 않는다. 이전 판의 "`%PLUGIN_ROOT%`를 써야 한다"는 틀렸다 | [mac] S3, [win] S3 | 확인 |
| E8 | Codex CLI는 `codex-x86_64-pc-windows-msvc.exe`, `codex-aarch64-pc-windows-msvc.exe`를 네이티브로 배포한다(rust-v0.178.0, 2026-12-15). 앱에도 CLI가 들어 있다(macOS `…/Resources/codex-cli/bin/codex` 0.178.0-alpha.5, Windows `app\resources\codex.exe` 0.174.0-alpha.17) | `gh release view` openai/codex, [mac] §0, [win] §0 | 확인 |
| E9 | Claude Code 훅은 `args`가 있으면 exec form(셸 없음), 없으면 shell form이다. Windows exec form은 실제 `.exe`만 된다(`.cmd`는 `spawn EINVAL`). Windows shell form은 Git Bash, 없으면 PowerShell이고 `"shell":"powershell"`로 고정할 수 있다. macOS shell form은 `/bin/sh -c`, exec form으로 셰뱅 sh 런처를 직접 실행할 수 있다 | https://code.claude.com/docs/en/hooks.md("Exec form and shell form"), [mac] S3-b, [win] S3-b | 확인 |
| E10 | `google-drive` 플러그인 0.1.7에는 `.mcp.json`이 없고 스킬과 `.app.json`만 있다. 원격 커넥터라 OS에 의존하지 않는다 | 로컬 `~/.codex/.tmp/plugins/plugins/google-drive/` | 실제 호출은 두 OS 모두 **수동 확인 필요**(S6) |
| E11 | Node SEA는 Stability 1.1. 교차 빌드 시 `useCodeCache`/`useSnapshot`을 끈다. 네이티브 애드온은 임시 폴더에 풀어 로드한다. 주입하면 원래 서명이 깨지므로 다시 서명해야 한다 | https://nodejs.org/api/single-executable-applications.md | 문서 |
| E12 | isomorphic-git(v1.45.13)은 사용자 결정으로 **채택하지 않는다.** Git 모드는 시스템 Git을 요구한다 | 사용자 결정(2026-12-17) | 결정 |
| E13 | GitHub Actions `windows-latest`는 Windows Server 2025 x64, `windows-11-arm`(arm64) 러너가 있다. `macos-latest`는 macOS 26 arm64다 | https://github.com/actions/runner-images README | 확인 |
| E14 | Windows에서 숨김 속성 파일을 `'w'`로 열면 `EPERM`. `fs.rm`의 `maxRetries`가 `EBUSY`/`EPERM`을 재시도 대상으로 둔다 | nodejs/node `doc/api/fs.md`, [win] S10 | 확인 |
| E15 | 일반 사용자 가운데 Git 설치 비율(Windows Git for Windows, macOS CLT) | 자료 없음 | **미검증**. 두 OS 모두 "없을 수 있다"로 설계한다 |
| E16 | **Codex는 MCP 서버에 기본 변수만 넘긴다.** macOS 8개(`HOME, LANG, LOGNAME, PATH, TERM, TMPDIR, USER, __CF_USER_TEXT_ENCODING`, `SHELL` 없음), Windows 21개. 그 밖의 변수는 `mcp_servers.<n>.env_vars`에 적어야 들어온다. 훅 프로세스는 부모 환경을 거의 다 물려받는다. Claude Code는 MCP에도 부모 환경을 거의 그대로 넘긴다 | [mac] S1, [win] S1 | 확인 |
| E17 | macOS Gatekeeper: 격리 속성(`com.apple.quarantine`)이 붙은 미공증 실행 파일은 "Apple could not verify … is free of malware" 대화상자를 띄우고, 닫힐 때까지 `spawn`이 반환하지 않는다. Developer ID로 서명하고 Apple 공증을 받은 소프트웨어는 이 검사를 통과하도록 설계돼 있다 | [mac] S8. https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution | 대화상자는 확인. 공증 후 통과는 **수동 확인 필요** |
| E18 | bun 1.4.0 `--compile` arm64 산출물은 `codesign --verify`에서 `invalid signature`이고 실행 즉시 SIGKILL(137)이다. `codesign --sign - --force`로 재서명하면 실행된다 | [mac] S8 | 확인(이 기기, bun 1.4.0) |
| E19 | `mcp_tool` 훅(`{"type":"mcp_tool","server":…,"tool":…,"input":{…}}`)은 0.174(Windows)와 0.178(macOS)에서 동작하고, 결과가 `developer` 메시지로 주입된다. `input`의 `${hook_event_name}`, `${prompt}`가 펼쳐진다. 0.146은 `unknown variant 'mcp_tool'` 설정 오류다 | [mac] S3, [win] S3 | 확인. 도입 버전은 **미검증** |
| E20 | Codex 0.178 `exec`에서는 MCP 서버에 `default_tools_approval_mode="approve"`가 없으면 모델의 도구 호출이 "interactive approval is unavailable in exec mode"로 취소됐다. 0.174(Windows)는 이 설정 없이 성공했다 | [mac] S1, [win] S1 | 확인 |
| E21 | Windows Codex 앱은 MSIX 패키지 `OpenAI.Codex`(26.1201.5006.0, `C:\Program Files\WindowsApps\OpenAI.Codex_<버전>_x64__2p2nqsd0c76g0`)다. 앱 프로세스 `app\ChatGPT.exe`, 앱 서버 `app\resources\codex.exe`(`codex-cli 0.174.0-alpha.17`), Node `app\resources\cua_node\bin\node.exe` v24.22.3. 런타임 패키지 `OpenAI.CodexPrimaryRuntime.v26-1210-742-0`·`v26-1215-218-0`에 `dependencies\node\bin\node.exe` v24.24.0. `codex`는 PATH에 없다. 앱 서버는 사용자 폴더의 `.codex`를 "신뢰하지 않은 프로젝트 설정"으로도 본다(cwd가 `%USERPROFILE%`일 때) | `Get-AppxPackage OpenAI.Codex*`, 프로세스 목록, `codex.exe app-server` 로그(2026-12-17, ssh) | 확인 |

## 2. 배포 경로

### 2.1 후보 비교

| 경로 | macOS | Windows | 서명 | 크기 | 판정 |
|---|---|---|---|---|---|
| A. JS 번들 + 앱 내장 Node + `bin/nh`·`bin/nh.cmd` | sh 런처가 cua_node로 기동(S1·S2 CLI 통과). 격리 속성 무영향 | 확장자 없는 command가 PATHEXT로 `nh.cmd`(S1 CLI 통과) | 해당 없음 | 수 MB | **M0 채택(양 OS)** |
| B. bun `--compile` | arm64·x64 빌드, 재서명 뒤 실행(E18) | x64 실행 129ms, 한글 argv 정상([win] S8) | macOS Developer ID + 공증, Windows Authenticode | 64~89 MB | **M1 1순위** |
| C. Node SEA | 미시험 | 교차 주입만 확인 | 주입 뒤 재서명 필수(E11) | 87 MB | M1 대안 |
| D. deno `compile` | 미시험 | 교차 빌드만 확인 | 서명 필요 | 74~80 MB | 보류 |
| E. npm 패키지(`npx`) | 사용자가 Node 설치 필요 | 같음 + 실행 정책 오류(E3) | — | — | 기각 |
| F. pkg | `vercel/pkg` 보관됨 | 같음 | — | — | 기각 |

모든 플랫폼 실행 파일을 한 플러그인에 넣으면 300 MB가 넘는다. B/C는 **플랫폼별 패키지**나 첫 실행 때 `PLUGIN_DATA`로 내려받아 해시를 대조하는 방식 중 하나를 고른다. 마켓플레이스가 이를 허용하는지는 **수동 확인 필요**(S7). OpenAI도 OS별 `.mcp.json`을 따로 넣는다(E4).

### 2.2 빌드 실측(macOS arm64 호스트, 한 줄짜리 hello)

| 산출물 | 결과 | 크기 | 실행 |
|---|---|---|---|
| `bun build --compile`(arm64, bun 1.4.0) | Mach-O arm64, linker ad-hoc 서명이 깨짐 | 63.9 MB | 재서명 전 SIGKILL, 재서명 뒤 성공 [mac] |
| `--target=bun-darwin-x64` | Mach-O x86_64 | 70.7 MB | Rosetta로 성공 [mac] |
| `--target=bun-windows-x64` | PE32+ x86-64 | 88.8 MB | 성공 [win] S8 |
| `--target=bun-windows-arm64` | PE32+ Aarch64 | 78.6 MB | **미검증** |
| `node --experimental-sea-config` + win-x64 node.exe + postject | PE32+ x86-64, "signature seems corrupted" | 87.2 MB | **미검증** |
| `deno compile` x64 / arm64 (2.9.8) | PE32+ | 80.4 / 73.6 MB | **미검증** |

### 2.3 M0 패키지 선언

```
novel-harness/
├── dist/nh.mjs                 # esbuild 단일 번들. 런타임 의존은 node: 내장 모듈만
├── bin/nh                      # sh 런처(LF, 실행 비트 필수)
├── bin/nh.cmd                  # cmd 런처(ASCII 전용, CRLF)
├── .mcp.json                   # 아래
├── hooks/codex.json            # .codex-plugin/plugin.json의 "hooks". mcp_tool 1순위
└── hooks/hooks.json            # Claude Code용. M0 shell form, M1 exec form
```

- **`.mcp.json`**: 두 OS 공용 파일 하나, `{"mcpServers":{"novel-harness":{"command":"./bin/nh","args":["mcp"],"cwd":".","default_tools_approval_mode":"approve","env_vars":[…]}}}`(실제 내용은 `plugin/.mcp.json`). macOS는 sh 런처를, Windows는 PATHEXT로 `bin/nh.cmd`를 실행한다. **Windows 앱의 로더로 확인했다(2026-12-17)**: 앱이 실제로 띄우는 MSIX 패키지 안 `codex.exe`(0.174.0-alpha.17)로 임시 CODEX_HOME에 로컬 마켓플레이스 설치 → `codex.exe app-server`에 `mcpServerStatus/list` → `novel-harness` 서버가 도구 33개로 떴다. 고치기 전 `nh.cmd`가 문법 오류로 바로 끝나자 같은 시험이 `connection closed: initialize response`로 실패했으므로, 실행된 것은 `nh.cmd`다. OpenAI 번들 플러그인의 OS별 `.mcp.json`(E4)은 앱 패키지를 OS마다 따로 만들어 넣은 결과다. Codex에는 플러그인이 OS별 MCP 설정을 고르는 장치가 없다(Windows 앱 리소스 `plugins/openai-bundled/`에 Windows용만 들어 있고, CLI 바이너리 문자열에도 `.mcp.json` 하나만 있다). 그래서 설치 스크립트가 OS별 파일을 만들지 않는다. `default_tools_approval_mode`(E20)는 읽기 전용 도구에만 `approve`를 주고, 확정·복원 같은 쓰기 도구는 도구별 `approval_mode:"prompt"`로 둔다. MCP 기동 실패는 호스트가 조용히 묻으므로([mac] S1) 스킬은 첫 호출에서 `nh` 도구가 없으면 "플러그인 실행 파일을 시작하지 못했어요"라고 알린다.
- **M1 배포 규칙**: Windows `bin/`에 `nh.exe`와 `nh.cmd`가 함께 있으면 `.exe`가 먼저 선택된다([win] S1). macOS에서는 런처가 서명된 `nh`를 찾으면 그것을 exec한다. 두 경우 모두 실행 파일은 런처와 같은 CLI 계약(`mcp`, `hook <event>`)을 지킨다. 실행 파일이 제한 시간 안에 `initialize`에 응답하지 않으면(Gatekeeper 대화상자 대기 등) JS 번들 경로로 폴백한다.
- **런처 Node 탐색 순서**(두 런처가 같은 원칙, ≥22 하한만 검사):
  - macOS `bin/nh`: `NH_NODE` → `CODEX_MCP_NODE_PATH` → `$CODEX_ELECTRON_RESOURCES_PATH/cua_node/bin/node` → `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node` → `${XDG_CACHE_HOME:-$HOME/.cache}/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` → `command -v node`. 훅·MCP의 PATH에 Homebrew·nvm이 없을 수 있으므로(W-19) PATH는 마지막 수단이다.
  - Windows `bin/nh.cmd`: `NH_NODE` → `CODEX_MCP_NODE_PATH` → `CODEX_BROWSER_USE_NODE_PATH` → `%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe` → `%CODEX_CLI_PATH%` 옆 `cua_node` → `%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe` → `%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe` → 가장 최근에 설치된 런타임 패키지 `%ProgramFiles%\WindowsApps\OpenAI.CodexPrimaryRuntime*\dependencies\node\bin\node.exe` → 가장 최근 앱 패키지 `%ProgramFiles%\WindowsApps\OpenAI.Codex_*\app\resources\cua_node\bin\node.exe` → `where node`. `WindowsApps` 폴더는 `BUILTIN\Users`에 목록 읽기(RD) 권한이 있어 관리자가 아니어도 `dir`로 패키지 폴더를 찾을 수 있다(icacls 확인). 버전 확인 `for /f`는 지연 확장(`!NH_CAND!`)으로 경로를 넣는다. 집합 안의 괄호(예전 `split('.')[0]`, `Program Files (x86)` 같은 경로)가 FOR를 일찍 끝내 `… was unexpected at this time`으로 런처 전체가 죽었기 때문이다.
  - 모두 실패하면 stderr에 "실행에 필요한 구성 요소를 찾지 못했어요. Codex 앱을 최신으로 업데이트해 주세요." 비공개 경로·변수는 런처 두 파일에만 둔다.
- **`.cmd`에는 사용자 문자열을 넘기지 않는다.** `%*`는 `mcp`, `hook session-start` 같은 고정 ASCII만. 경로와 원고 텍스트는 stdin JSON이나 MCP 메시지로 넘긴다.
- **Codex 훅**(두 OS 공통 1순위): `{"type":"mcp_tool","server":"novel-harness","tool":"hook_stop","input":{"event":"${hook_event_name}"}}`. Codex 최소 버전이 필요하다(E19, 0.146 거부). 이보다 낮은 호스트에서는 훅 없이 core 경로로 동작한다.
- **Codex command 훅**(mcp_tool을 쓸 수 없는 이벤트만): `{"type":"command","command":"\"$PLUGIN_ROOT/bin/nh\" hook stop","commandWindows":"& \"$env:PLUGIN_ROOT\\bin\\nh.cmd\" hook stop","timeout":30}`. macOS는 POSIX sh 문법에 변수를 큰따옴표로, Windows는 PowerShell 문법이다(E6·E7). Windows 셸이 cmd로 잡히는 환경에서의 동작과 플러그인 설치 시 `PLUGIN_ROOT` 확장은 **수동 확인 필요**.
- **Claude Code 훅**: M0는 두 OS 모두 shell form. macOS `"command":"\"${CLAUDE_PLUGIN_ROOT}/bin/nh\" hook stop"`(셸 `/bin/sh -c`), Windows `"shell":"powershell","command":"& \"${CLAUDE_PLUGIN_ROOT}\\bin\\nh.cmd\" hook stop"`. 두 OS에서 `${CLAUDE_PLUGIN_ROOT}` 확장은 플러그인 설치 상태에서 **미검증**(문서 예시는 PowerShell `$env:CLAUDE_PLUGIN_ROOT`). M1부터 두 OS 모두 exec form `{"command":"${CLAUDE_PLUGIN_ROOT}/bin/nh(.exe)","args":["hook","stop"]}`으로 바꾼다(E9).

## 3. 크로스플랫폼 엔지니어링 규칙

core의 파일 I/O는 모두 `fsx` 모듈 하나를 거친다. lint로 `fs` 직접 import를 금지한다. 규칙 ID의 `W`는 과거 "Windows" 표기에서 남은 것이며, 이제 **크로스플랫폼 규칙**을 뜻한다. W-01~W-16은 두 OS 모두에 적용되고, W-17부터는 macOS에서 발견된 규칙이다(역시 공통 코드로 구현).

| ID | 규칙 | 이유·예 | 테스트 |
|---|---|---|---|
| W-01 | 경로는 `node:path`(플랫폼 기본)로만 합친다. 문자열 `'/'` 연결과 `startsWith('/')` 판정을 금지한다. 저장하는 상대경로는 `/` 구분자로 정규화하고, 열 때 `path.join`으로 바꾼다 | `decisions.jsonl`의 `doc`이 `원고\3화.md`면 macOS에서 못 찾는다 | 양 OS에서 같은 원장으로 열기 |
| W-02 | **NFC**: 색인 키, locator `doc`, `dedupKey`, 별칭 비교는 모두 `normalize('NFC')`로 한다. 디스크 접근은 디렉터리를 나열해서 얻은 실제 이름으로 한다 | NTFS는 NFD 파일을 NFC 이름으로 열면 `ENOENT`([win] S10). APFS는 정규화를 구분하지 않고 NFD 이름을 보존한다([mac] S10). 그래서 macOS에서 만든 NFD 이름이 Windows로 가면 같은 인물이 둘로 갈린다 | NFD 파일명 픽스처 |
| W-03 | **텍스트 정규화 해시**: `normSha` = BOM 제거 → CRLF/CR을 LF로 → NFC → sha256. `charStart`/`charEnd`는 정규화된 텍스트 기준. 원고가 바뀌었는지는 `rawSha`(바이트 그대로)로 판단한다. Git 블롭 해시는 비교 키로 쓰지 않는다 | Git 블롭은 OS마다 다르다: Windows 시스템 `autocrlf=true`는 CR을 지우고, macOS는 CR을 남긴다([win] S9, [mac] S9) | CRLF·BOM 원고 → 같은 normSha |
| W-04 | 작가 문서에 다시 쓸 때(`question-loop.md` §3)는 원래 파일의 BOM 유무, 줄바꿈 종류, NFC/NFD를 그대로 지킨다. core가 새로 만드는 파일은 UTF-8, BOM 없음, LF. 예외: CSV 내보내기는 BOM | 메모장으로 저장한 BOM+CRLF 파일에 LF 줄이 섞이면 diff가 전부 바뀐다 | 반영 전후 바이트 비교 |
| W-05 | **파일명 생성 규칙**(두 OS 공통 최소집합): `<>:"/\|?*`와 제어문자를 바꾸고, 끝의 점과 공백을 없앤다. `CON PRN AUX NUL COM1-9 LPT1-9`(확장자가 붙어도)를 피하고, 한 구성요소는 UTF-16 기준 255 이하로 자른다 | macOS는 `1화: 시작?.md`, `CON.md`, 끝 점·공백 이름을 모두 만든다([mac] S10). 그 작품 폴더를 Windows로 옮기면 실패한다. APFS 구성요소 한도도 UTF-16 255다 | 예약어·콜론 픽스처 |
| W-06 | **긴 경로**: 스냅샷은 원래 디렉터리 구조를 따르지 않고 `.nh/s/<op8자>/<sha 앞 2자>/<sha>` 내용 주소로 저장하고 원래 경로는 manifest에 적는다. 쓰기 전에 OS별 한계 중 **엄한 쪽**을 공통 경고 기준으로 쓴다: Windows 전체 260 UTF-16(긴 경로 미설정 시), macOS 전체 1,023 UTF-8바이트(한글 약 340자), 구성요소 255 UTF-16 | Windows: Node는 `LongPathsEnabled=1`에서 308자 허용, Git은 `core.longpaths` 없으면 하위 파일을 빠뜨림([win] S9·S10). macOS: 1,023바이트부터 `ENAMETOOLONG`([mac] S10) | OS별 한계 경로 픽스처 |
| W-07 | **원자적 교체**: 같은 폴더 임시 파일에 쓰기 → fsync → rename. `EPERM`/`EACCES`/`EBUSY`면 지수 백오프로 재시도하고 상한은 수 초 단위(관찰상 상대가 잡은 시간만큼 기다려야 했다)로 둔다. 그래도 실패하면 임시본을 남기고 `미보존`으로 표시한 뒤 다음 쓰기 전에 복구한다 | Windows는 대상이 열려 있으면 공유 모드와 관계없이 rename이 `EPERM`, 해제 뒤 재시도로 성공(약 4초)([win] S10). macOS는 열린 대상 위 rename이 즉시 성공하고 열린 fd는 옛 내용을 본다([mac] S10). 같은 코드가 두 OS에서 동작한다 | 파일을 열어 둔 채 쓰기 |
| W-08 | **락**: `.nh/lock`을 `wx`(배타 생성)로 만들고 pid·시작 시각·호스트명을 적는다. 오래된 락은 pid 생존으로 판정한다. `flock`·advisory 락에 기대지 않는다. `decisions.jsonl`에는 락 안에서 한 줄을 한 번의 `write`로 추가한다 | Windows에는 POSIX advisory 락이 없다. `wx`는 두 OS에서 `EEXIST`([mac] S10) | 두 프로세스 동시 확정 |
| W-09 | **대소문자**: 색인 키 충돌은 `NFC + toLowerCase`로 검사한다. 이것만 다른 두 문서는 합치지 않고 묻는다 | NTFS와 APFS 모두 기본으로 대소문자 비구분(두 문서 관찰) | 대소문자 쌍 픽스처 |
| W-10 | 심볼릭 링크와 정션을 만들지 않고, 탐색할 때 따라가지 않는다 | Windows는 링크 생성에 권한 필요. macOS `/tmp` 같은 링크 경로는 `realpath` 결과와 달라진다(MCP cwd가 `/private/tmp/…`로 보고됨, [mac] S1) | 정션·링크 포함 폴더 |
| W-11 | 숨김 속성(Windows `+H`, macOS `chflags hidden`)을 설정하지 않는다. `.nh`는 점으로 시작하는 이름이면 충분하다. 이미 숨김인 파일은 `'r+'` + truncate로 쓴다 | Windows 숨김 파일 `'w'`는 `EPERM`(E14). macOS는 `'w'` 가능([mac] S10) | 숨김 파일 쓰기 |
| W-12 | **프로세스 실행**: `shell: true`와 `.sh`/`.ps1` 스크립트를 금지한다(런처 `bin/nh`, `bin/nh.cmd`만 예외). 자식 프로세스는 `execFile`에 인자 배열로만 실행한다. Git은 `-c core.quotepath=false -z`로 호출하고 UTF-8로 읽는다. Windows의 Git 호출에는 `-c core.longpaths=true`를 붙이고 stderr의 `Filename too long`을 오류로 승격한다 | PowerShell 실행 정책(E3), 따옴표 문제. Node에서 `.cmd`를 `shell` 없이 spawn하면 `EINVAL`([win] S1) | 한글·공백 경로로 Git 호출 |
| W-13 | **HTML 열기**: Codex 앱에서는 인앱 브라우저. 그 밖에는 macOS `open <경로>`, Windows `explorer.exe <경로>` 또는 `cmd /d /s /c start "" "<경로>"`(Node `windowsVerbatimArguments`로 따옴표를 정확히 만든다). **반드시 detached로 실행하고 종료를 기다리지 않는다.** 실패하면 경로를 출력한다. 링크는 `url.pathToFileURL`로 만든다 | `explorer.exe`는 15초간 끝나지 않았고 이스케이프 실수로 `start`가 멈췄다([win] S5). macOS `open`은 즉시 반환([mac] S5) | 양 OS에서 열기 |
| W-14 | **글꼴**: CSS·SVG `"Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans KR",sans-serif`. PNG는 글꼴 동봉 뒤(M4). 글꼴 판정 자동화에 `document.fonts.check()`를 쓰지 않는다(미설치 글꼴에도 `true`) | macOS 렌더링은 Apple SD Gothic Neo로 확인([mac] S5, 스크린샷 `docs/research/assets/2026-12-17-macos-spike-hanun.png`). Windows Malgun Gothic은 **수동 확인 필요** | 스크린샷 비교 |
| W-15 | **콘솔 인코딩**: MCP stdio와 훅 stdout은 UTF-8 JSON만 쓴다. TTY 출력은 Node에 맡긴다. `chcp`를 실행하지 않는다. 작가 안내문에 PowerShell에서 출력을 파이프하거나 변수로 받는 예시를 넣지 않는다. 우리 코드가 PowerShell로 다른 프로그램 출력을 받을 때는 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`을 앞에 붙인다 | Windows Node TTY는 cp437에서도 정상, PowerShell 5.1 캡처는 IBM437로 깨짐([win] S5). macOS는 로캘 변수가 없어도 UTF-8([mac] S5). 한국어 Windows(OEM 949) 실측은 아직 없다(**미검증**) | 한국어 출력 확인(S5) |
| W-16 | 클라우드 자리표시자 파일(OneDrive "온라인 전용", iCloud Drive에서 아직 내려받지 않은 파일)을 읽다가 실패하면 재시도하지 않는다. `source.readable` 실패, 곧 `skipped(unreadable)`로 처리하고 사유 상세에 "OneDrive/iCloud에서 아직 내려받지 않은 파일"이라고 적는다(`structure-and-review-axes.md` §3.1). 쓰기 실패(`EACCES`/`EPERM`, 샌드박스 포함)도 명시적 상태로 알린다 | 오프라인일 때 4화만 비어도 결과가 통과처럼 보이면 안 된다. 오류 코드는 두 OS 모두 **미검증** | 모의 오류 주입 |
| W-17 | **macOS 실행 파일 서명·공증**(M1): 배포하는 Mach-O는 Developer ID 서명 + Hardened Runtime + 공증(notarytool)을 거친다. bun 산출물은 빌드 뒤 반드시 다시 서명한다. CI에서 `codesign --verify --strict`와 `spctl --assess --type execute`가 통과해야 한다 | bun 1.4.0 산출물은 재서명 전 SIGKILL(E18). 미공증은 `spctl` rejected([mac] S8) | exe-build 잡 |
| W-18 | **격리 속성(quarantine)**: 런처가 실행 파일을 띄울 때 제한 시간(예: 5초) 안에 응답이 없으면 JS 번들로 폴백하고 "보안 확인 창이 떠 있으면 닫아 주세요"라고 알린다. 우리가 `xattr -d`로 격리 속성을 지우지 않는다(사용자 보안 설정 우회) | 격리된 미공증 바이너리는 대화상자가 닫힐 때까지 `spawn`이 멈춘다(E17). 격리된 sh 런처·`.mjs`는 무영향([mac] S8) | 격리 속성 픽스처(macOS 잡) |
| W-19 | **GUI·로그인 셸 PATH**: 훅과 MCP 서버의 PATH에 Homebrew(`/opt/homebrew/bin`), nvm, `/usr/local/bin`이 있다고 가정하지 않는다. 외부 프로그램(Git 포함)은 절대 경로 후보 → PATH 순으로 찾고, 찾은 경로를 진단에 남긴다 | macOS 훅은 비로그인 `zsh -c`라 `.zprofile`·`path_helper`가 돌지 않았고, MCP PATH는 부모 PATH 그대로였다([mac] S3). GUI 앱 서버는 로그인 셸 PATH를 가져오지만 CLI·다른 호스트는 다를 수 있다([mac] S2) | 최소 PATH(`/usr/bin:/bin:/usr/sbin:/sbin`)로 e2e |
| W-20 | **APFS 정규화·길이**: 같은 폴더에 NFC/NFD 두 이름이 공존할 수 없으므로(APFS는 정규화 비구분) 생성 전 NFC 키로 충돌을 검사한다. 경로 길이는 UTF-8 바이트로 센다(W-06) | NFC 이름으로 `wx` 생성 → `EEXIST`, NFC로 덮어써도 NFD 이름 유지([mac] S10) | NFC/NFD 쌍 픽스처 |
| W-21 | **환경변수 의존 금지**: MCP 서버는 Codex 기본 화이트리스트(macOS 8개, Windows 21개) 밖의 변수를 기대하지 않는다. 필요한 변수는 `.mcp.json` `env_vars`에 적는다. `SHELL`도 macOS MCP 환경에 없다 | E16 | 최소 환경 e2e |

## 4. 저장 모드 기본값과 OneDrive·iCloud Drive 동기화 폴더와 충돌 사본

저장 모드의 기본값과 질문 순서는 **두 OS에서 같다.** OS에 따라 기본값을 바꿀 측정 근거가 없다.

| 상황 | 첫 질문(architecture-plan §8.2)에서의 처리 | 비고 |
|---|---|---|
| ① Git 모드 선택, Git 있음 | 그대로 진행 | "있음"은 `git --version` 성공으로 판정한다. macOS `/usr/bin/git`은 CLT가 없으면 설치 창을 띄우는 shim일 수 있어 존재만으로 판정하지 않는다(shim 동작은 **미검증**, [mac] S9) |
| ① Git 모드 선택, Git 없음 | Git 모드는 Git 설치가 필수다. 설명하고, 승인을 받아 설치한 뒤 ①로 진행하거나, 거절·실패 시 ② 폴더만으로 진행한다 | 설치 명령: Windows `winget install --id Git.Git -e --source winget`, macOS `xcode-select --install`(Homebrew가 있으면 `brew install git`도 제안). Windows는 새 PATH가 현재 세션에 없을 수 있어 `C:\Program Files\Git\cmd\git.exe`를 확인한다. 설치 흐름은 두 OS 모두 **미실행**(수동 확인) |
| 이미 Git 저장소 안 | ① 기본 | 기존 저장소를 존중한다. 허용 경로만 커밋. Windows는 저장소 로컬 `core.longpaths=true`(또는 호출마다 `-c`), 전역 설정은 바꾸지 않는다 |
| 동기화 폴더 안(OneDrive, iCloud Drive, Dropbox, Google Drive 데스크톱) | 모드와 관계없이 경고 1회 | 아래 |

- Codex 런타임에 들어 있는 비공개 Git(Windows `…\dependencies\native\git`, macOS `~/.cache/codex-runtimes/…/native/git`, `CODEX_APP_RUNTIME_GIT_PATH`)은 계약이 아니므로 쓰지 않는다([win] S9, [mac] S2).
- **감지**(휴리스틱, **미검증**):
  - Windows: 작품 경로가 `%OneDrive%`, `%OneDriveConsumer%`, `%OneDriveCommercial%` 아래. Windows 11은 "문서"를 OneDrive로 리디렉션하는 경우가 흔하다(관찰 기기도 `MyDocuments=C:\Users\…\OneDrive\문서`, [win] S10).
  - macOS: 작품 경로가 `~/Library/Mobile Documents/` 아래이거나, `~/Desktop`·`~/Documents` 아래이면서 `defaults read com.apple.finder FXICloudDriveDesktop`/`FXICloudDriveDocuments`가 1. 관찰 기기는 iCloud Drive는 켜져 있지만 "데스크탑 및 문서 폴더"는 꺼져 있어 `~/Documents`가 동기화되지 않았다([mac] S10).
  - 공통: 경로 구성요소에 `Dropbox`, `Google Drive`, `CloudStorage`가 있으면 동기화 폴더로 본다.
- **경고 문구**: "이 작품 폴더는 OneDrive(또는 iCloud Drive)와 동기화되고 있어요. 두 컴퓨터에서 동시에 고치면 사본이 생길 수 있어요. 한 번에 한 컴퓨터에서만 작업해 주세요." 폴더를 강제로 옮기지 않는다.
- **충돌 사본**: `원고/`와 `설정집/`에서 충돌 사본 모양 파일을 찾는다. OneDrive는 `3화-DESKTOP-AB12.md`처럼 PC 이름 접미사, iCloud Drive는 `3화 2.md`처럼 숫자 접미사로 추정한다. 두 패턴 모두 **미검증**(S10 수동 확인). 찾으면 `question-loop.md`의 Question으로 "어느 쪽이 최신인가요?"라고 묻고, 답하기 전까지 그 문서의 셀은 `skipped(answer-pending)`로 둔다. check id는 `source.sync-conflict-copy`, 이름만 다른 동명 파일(W-02, W-09, W-20)은 `source.name-collision`이다. 두 항목 모두 `structure-and-review-axes.md` 카탈로그에 있다.
- **스냅샷 위치**: 기본은 작품 폴더 안 `.nh/s/`다. 동기화 폴더라면 원격 사본이 생기는 이점이 있지만 잦은 쓰기가 충돌을 늘리므로, 스냅샷은 내용 주소(W-06)라 같은 파일을 다시 쓰지 않는다. `.nh/cache/`는 Windows `%LOCALAPPDATA%\novel-harness\cache\<작품 id>`, macOS `~/Library/Caches/novel-harness/<작품 id>`로 옮겨 동기화 대상에서 뺀다.

## 5. CI 매트릭스

macOS와 Windows 잡은 같은 등급의 필수 게이트다. 한쪽만 통과한 변경은 병합하지 않는다.

| 잡 | 러너 | M0 | 내용 |
|---|---|---|---|
| unit | `windows-latest`, `macos-latest`, `ubuntu-latest` | 필수 | 아래 픽스처 전부, Node 22·24 |
| e2e-mcp | `windows-latest`, `macos-latest` | 필수 | 런처(`bin/nh.cmd`, `bin/nh`)로 `nh mcp` stdio를 띄우고 `server/discover`(-32601)·`initialize`·`tools/list`·검수 1회. `PLUGIN_ROOT`에 공백과 한글. 환경은 Codex 화이트리스트만(W-21), macOS는 최소 PATH(W-19) |
| e2e-hook | `windows-latest`, `macos-latest` | 필수 | 관찰한 셸 형식 그대로 재현해 stdin JSON → 결과 JSON 확인. Windows `powershell.exe -NoProfile -Command "& \"$env:PLUGIN_ROOT\bin\nh.cmd\" hook session-start"`, macOS `/bin/zsh -c "\"$PLUGIN_ROOT/bin/nh\" hook session-start"`(E6) |
| package-lint | `ubuntu-latest` | 필수 | `bin/nh` LF·실행 비트, `bin/nh.cmd` ASCII·CRLF, `.mcp.json` `env_vars`·승인 모드, 산출물에 `.sh`/`.ps1`/`shell: true` 없음 |
| arm64 | `windows-11-arm`, `macos-latest`(arm64) | M1 | 실행 파일 스모크 |
| exe-build | 플랫폼별 빌드 → 각 OS에서 실행 | M1 | Windows Authenticode 서명 뒤 `Get-AuthenticodeSignature`, macOS Developer ID 서명·공증 뒤 `codesign --verify --strict`·`spctl --assess`(W-17), 격리 속성 사본 기동이 대화상자 없이 끝나는지(W-18). 서명·공증 비용과 절차는 **미검증** |

**픽스처 `fixtures/달의 성-xplat/`**

| 파일 | 특징 | 기대 |
|---|---|---|
| `원고/1화.md` | UTF-8 BOM + CRLF | normSha가 LF판과 같다. 반영해도 BOM과 CRLF 유지 |
| `원고/2화.md` | NFD 파일명 | 색인 키 NFC. 1화와 같은 인물 `이서하`로 묶인다 |
| `설정집/인물/강도윤.md`, `강도윤.MD` | 대소문자만 다름(Linux 잡에서 생성) | 질문 1건 |
| `설정집/인물/이서하.md`(NFC)와 NFD 쌍 | Linux 잡에서 생성 | `source.name-collision` 질문(W-20) |
| `원고/1화: 시작?.md` | Windows 금지 이름(Linux·macOS 잡에서 생성) | 리포트 파일명이 W-05로 바뀐다 |
| 깊은 폴더 | Windows 260 UTF-16 초과, macOS 1,023 UTF-8바이트 근접 | 스냅샷·복원 성공, 또는 쓰기 전 경고(W-06) |
| `원고/3화.md` | 테스트 중 다른 핸들로 열어 둠 | 재시도 뒤 성공 또는 `미보존`. 원장 중복 없음 |
| `원고/4화.md` | 읽기 오류 주입(EIO) | `skipped(unreadable)`. 4화 의존 셀 전파 |
| `원고/3화-DESKTOP-AB12.md`, `원고/3화 2.md` | OneDrive·iCloud 충돌 사본 모양 | `source.sync-conflict-copy` 질문 |

## 6. 마일스톤 영향

| 단계 | macOS·Windows 공통 항목 |
|---|---|
| M0 | Codex 앱(macOS, Windows) 한 곳. 두 OS 모두 런처 방식, W-01~W-21 중 실행 파일 규칙(W-17, W-18)을 뺀 전부, CI 3 OS, HTML 열기. "원고 해시 불변"은 `rawSha`로 검사 |
| M1 | 플랫폼별 서명 실행 파일(Windows `nh.exe` x64·arm64, macOS 서명·공증 `nh` arm64·x64), Claude Code(exec form 훅), Codex CLI, Git 모드 설치 흐름(양 OS 실기기), 충돌 사본 질문 |
| M2 | Codex 훅 전체(`mcp_tool` 1순위, command 훅은 OS별 문법), 훅 신뢰 안내 문구 |
| M3 | gdocs(E10 실측, 양 OS) |
| M4 | PNG 글꼴 동봉 |

architecture-plan에 반영함(2026-12-17): §10 M4 "전 플랫폼 SEA"를 M1로, §2 "Node SEA"를 "단일 실행 파일(bun 또는 SEA)"로, §3 스냅샷 경로를 W-06의 내용 주소 `.nh/s/`로, §9 패키징의 훅 주석을 `mcp_tool` 1순위로.

## 7. 스파이크 S1~S10(macOS·Windows 실기기)

상태 약어: **통과**(CLI 등 대리 경로 포함), **수동**(사용자 GUI 확인 필요), **차단**. 근거 링크: [mac] = `../research/2026-12-17-macos-spikes.md`, [win] = `../research/2026-12-17-windows-spikes.md`.

| # | 절차 | 통과 기준 | macOS 실측 | Windows 실측 |
|---|---|---|---|---|
| S1 | 로컬 마켓플레이스로 플러그인 설치 → 새 채팅에서 "달의 성 검수해줘" | `.mcp.json`의 `./bin/nh` 하나로 MCP가 뜬다. 안 되면 OS별 `.mcp.json` | CLI 통과 / 앱 수동. sh 런처 기동(0.178·0.146), `nh.cmd` 동거 무영향, 0.178은 `default_tools_approval_mode` 필요, 기동 실패는 조용히 묻힘 ([mac] S1) | CLI 통과 / 앱 로더 통과(GUI 수동). PATHEXT로 `nh.cmd`, `.exe`가 있으면 `.exe` 우선. 앱 번들은 `cmd.exe /d /s /c call`. 앱 패키지 `codex.exe app-server`(임시 CODEX_HOME)에서 `./bin/nh` 하나로 도구 33개 확인, `mcp_tool` 훅 `${cwd}`(한글·공백 경로) 기록 확인(§2.3, `docs/dev/install.md` §6) ([win] S1) |
| S2 | 번들 Node 위치·버전, MCP 환경의 `CODEX_MCP_NODE_PATH` | Node ≥22가 있다. 없으면 M0를 실행 파일로 전환 | 통과. cua_node v24.24.0, codex-runtimes v24.24.0. CLI MCP 환경엔 변수 없음, 앱 서버엔 있음 ([mac] S2) | 통과. v24.22.1/v24.22.3/v24.24.0 세 곳. CLI MCP 환경엔 변수 없음 ([win] S2) |
| S3 | SessionStart 훅을 command·`mcp_tool`로 등록 → 신뢰 → 공백·한글 경로 | OS별 문법으로 변수가 펼쳐지고 출력이 주입된다. 신뢰 전 미실행 | 통과(가정 정정) / 신뢰 UI 수동. `/bin/zsh -c`(비로그인), sh 문법·`mcp_tool` 성공, 0.146은 `mcp_tool` 미지원 ([mac] S3) | 가정 실패 → 대체 통과 / 신뢰 UI 수동. `powershell.exe -NoProfile -Command`, cmd 문법 실패, PowerShell 문법·`mcp_tool` 성공 ([win] S3) |
| S3-b | Claude Code exec form·shell form | 한 형식 이상이 결정적으로 동작 | 통과. exec sh 런처·node, shell form `/bin/sh -c` 성공 ([mac] S3-b) | 통과. exec `.cmd` 실패(EINVAL), exec exe·node, shell form(Git Bash, PowerShell) 성공 ([win] S3-b) |
| S4 | 샌드박스에서 MCP가 작품 폴더를 읽고 `.nh/`에 쓰기 | 샌드박스가 MCP에 적용되는지 기록, 쓰기가 막히면 승인 경로 기록 | CLI 통과 / 앱 수동. `-s read-only`·미신뢰에서도 MCP·훅이 안팎에 씀 ([mac] S4) | CLI 통과 / 앱 수동(MXC 등). 같은 관찰 ([win] S4) |
| S5 | `검수/한눈에.html`을 인앱 브라우저와 OS 기본 방법으로 열기, 글꼴, 터미널 한국어 출력 | 깨진 글자 없음, OS 한글 글꼴로 렌더링 | 통과 / 인앱 수동. `open` 즉시 반환, Apple SD Gothic Neo 렌더링(ego-browser 스크린샷), 로캘 없이 UTF-8 ([mac] S5) | 콘솔 통과, PS 캡처 실패, HTML 수동(Session 0) ([win] S5) |
| S6 | `google-drive` 플러그인으로 Docs 읽기 → 우리 MCP에 전달 | 양 OS 같은 결과(E10) | 수동 ([mac] S6) | 수동 ([win] S6) |
| S7 | 마켓플레이스의 플랫폼별 패키지·`PLUGIN_DATA` 내려받기 허용 여부 | M1 배포 방식 확정 | 수동. OS별 번들 매니페스트라는 간접 증거 ([mac] S7) | 수동. 같은 간접 증거 ([win] S7) |
| S8 | 실행 파일을 내려받아(격리/MOTW 있음) 실행, 플러그인 폴더 안 실행, 서명 전후 비교 | 서명(·공증) 뒤 경고 없음 | 재서명 뒤 통과 / 격리 시 차단. bun 산출물 서명 깨짐 → SIGKILL, 격리+미공증은 대화상자 대기. 공증 비교 수동 ([mac] S8) | 실행 통과 / SmartScreen 수동. MOTW가 CLI 실행을 막지 않음, NotSigned ([win] S8) |
| S9 | **Git 설치 요구 확인**: `git --version`, 설치 경로, 기본 설정, CRLF·긴 경로·NFD 커밋 | Git 판정·설치 안내·설치 후 재확인이 동작. 블롭 차이와 긴 경로 대응 확인 | 통과(설치 흐름 미실행). Apple Git 2.54.0(CLT), `precomposeunicode=true`, `autocrlf` 없음 → CR 보존 ([mac] S9) | 통과(설치 흐름 미실행). Git 2.56.0.windows.4, winget 1.30.320, 시스템 `autocrlf=true`, `longpaths` 없으면 `Filename too long` ([win] S9) |
| S10 | 동기화 폴더(OneDrive/iCloud)에서 연속 확정 20회, 동기화 중 열기 경합, 충돌 사본 이름 | 재시도 로그, 원장 중복 0, 충돌 사본 0(또는 질문) | 로컬 통과 / iCloud 수동. APFS 정규화 비구분, 열린 파일 위 rename 즉시 성공, PATH_MAX 1,023바이트 ([mac] S10) | 로컬 통과 / OneDrive 차단. 열린 대상 rename `EPERM` → 재시도 성공, NFD 보존·NFC로 못 엶 ([win] S10) |

## 8. 수용 기준

1. macOS(arm64)와 Windows 11 x64의 Codex 앱에서, Node를 따로 설치하지 않은 계정으로 M0 종단 간 검수가 동작한다. 근거 두 곳이 붙은 지적 1건과 HTML 열기까지 된다. 한쪽 OS만 통과하면 미달이다.
2. 같은 작품 폴더를 한 OS에서 확정하고 다른 OS에서 열어도 승인 결합, 질문 중복 제거, locator가 유지된다(W-01~W-03, 양방향).
3. BOM+CRLF 설정집에 답을 반영해도 BOM과 줄바꿈이 바뀌지 않는다(W-04).
4. 읽지 못한 파일(잠김, 클라우드 전용, 인코딩 오류)은 모두 `skipped(unreadable)`로 보이고 통과로 집계되지 않는다(W-16).
5. CI 3 OS가 §5 픽스처를 전부 통과한다. 플러그인 산출물에 `.sh`, `.ps1`, `shell: true`가 없고 `bin/nh`는 LF·실행 비트를 가진다(W-12, package-lint).
6. 훅을 신뢰하지 않았거나 실패해도, 또는 `mcp_tool`을 지원하지 않는 Codex 버전이어도 core 경로의 기록 무결성은 유지된다(architecture-plan §3.1).
7. M1: 두 OS의 서명 실행 파일이 격리/MOTW가 붙은 상태에서도 대화상자 없이 MCP를 기동한다(W-17, W-18).

## 9. 남은 수동 확인

자세한 절차는 각 연구 문서의 "수동 확인 필요 항목"에 있다.

**양 OS 공통**
1. S1 앱 GUI에서 플러그인 MCP: 로컬 마켓플레이스로 설치한 뒤 새 채팅에서 nh 도구가 보이는지. Windows는 앱 패키지 `codex.exe app-server`로 같은 로더를 확인했으니(§2.3) GUI 확인만 남았다. macOS는 설치 뒤 실행 비트 유지도 확인.
2. S3 앱 훅 신뢰: 신뢰 전 미실행 → "Review hooks"에서 신뢰 → 실행, `PLUGIN_ROOT` 확장, 앱의 훅 셸(macOS `ps`, Windows 프로세스 명령줄) 기록. `mcp_tool` 훅 포함.
3. S4 앱 샌드박스·승인 설정별로 플러그인 MCP가 동기화 폴더 아래 `달의 성/.nh/`에 쓸 수 있는지, 승인 창이 뜨는지.
4. S5 인앱 브라우저로 `검수/한눈에.html` 열기와 글꼴(Windows Malgun Gothic, macOS Apple SD Gothic Neo).
5. S6 google-drive 플러그인 연결 → Docs 읽기 → 우리 MCP 전달.
6. S7 마켓플레이스의 플랫폼별 패키지·`PLUGIN_DATA` 허용 여부. macOS는 설치 파일의 `com.apple.quarantine` 유무(`xattr -l`).
7. S9 Git 없는 계정에서 설치 흐름: Windows `winget install --id Git.Git -e --source winget` 뒤 같은 세션 PATH, macOS `git --version`이 shim 설치 창을 띄우는지·종료 코드, `xcode-select --install` 완료 뒤 재확인.
8. S10 동기화 중 연속 확정 20회와 충돌 사본 이름(OneDrive `-PC이름`, iCloud 숫자 접미사 추정), 클라우드 전용 파일 읽기 오류 코드.

**Windows만**
9. S8 SmartScreen: 미서명 `nh.exe`를 브라우저로 내려받아 탐색기에서 더블클릭, 서명 뒤 재시험.
10. S5 탐색기 더블클릭으로 HTML 열기, Windows Terminal(PowerShell) `nh confirm` 한국어 출력.
11. 한국어 Windows(ko-KR, OEMCP 949)에서 S5 콘솔 시험과 cmd 경로 시험.
12. 훅 셸이 cmd로 잡히는 환경(기본 셸 감지 실패)에서 command 훅 동작.

**macOS만**
13. S8 공증: Developer ID 서명 + 공증한 `nh`를 브라우저로 내려받아(격리 속성) 셸·플러그인 MCP로 실행 → 대화상자 없음 확인.
14. S3 계정 셸이 bash인 계정에서 훅 셸과 따옴표 동작.
15. S10 "데스크탑 및 문서 폴더" iCloud 동기화를 켠 계정에서 `~/Documents/달의 성` 경합과 dataless 파일 읽기.
16. Finder 더블클릭으로 HTML 열기, 한국어가 기본 언어인 macOS에서 S5 재확인.
