# 개발자 안내: 로컬 설치와 Codex 종단 간 확인

> 대상: novel-harness를 Codex(ChatGPT) 앱·Codex CLI에 로컬 마켓플레이스로 설치하는 개발자. 현재 확인한 곳은 macOS뿐이다(Windows는 `bin/nh.cmd`만 구현, 미검증).

## 1. 설치·제거

```sh
node scripts/install-local.mjs            # 빌드 → 백업 → 마켓플레이스 등록 → 설치·활성 → 확인
node scripts/install-local.mjs --dry-run  # 빌드·배포물 확인만
node scripts/uninstall-local.mjs          # 플러그인과 마켓플레이스 제거(작품 폴더는 그대로)
```

- Codex CLI는 `--codex <경로>` → `NH_CODEX` → `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`(앱과 같은 버전) → PATH의 `codex` 순서로 찾는다.
- 대상은 `$CODEX_HOME`(없으면 `~/.codex`)이다. 앱과 CLI가 같은 설정을 쓴다. **테스트할 때는 반드시 `CODEX_HOME=<임시 폴더>`로 실행한다.**
- 하는 일(모두 공식 CLI 명령, config.toml을 직접 고치지 않음):
  1. `scripts/build.mjs` → `plugin/dist/nh.mjs`. 배포물(`plugin.json`, `.mcp.json`, `hooks/hooks.json`, `bin/nh`(LF·실행 비트), `bin/nh.cmd`, 스킬) 확인.
  2. `config.toml`을 `config.toml.nh-backup-<시각>`으로 복사.
  3. `codex plugin marketplace add <저장소 루트>`(이미 같은 곳이면 건너뜀. 같은 이름이 다른 위치면 바꿈). 저장소 루트의 `.agents/plugins/marketplace.json`이 `./plugin`을 가리킨다.
  4. `codex plugin add novel-harness@novel-harness` — `$CODEX_HOME/plugins/cache/novel-harness/novel-harness/<버전>/`로 **복사**한다. 같은 버전이어도 다시 복사하므로, 코드를 고친 뒤에는 설치 스크립트를 다시 돌려야 앱에 반영된다.
  5. `codex plugin list --json`으로 installed·enabled 확인, 백업에 있던 줄이 모두 남아 있는지 확인(사라졌으면 경고 후 종료 코드 1).
- 여러 번 실행해도 결과가 같다(확인: 임시 CODEX_HOME에 기존 설정 `model`, `[features]`, `[mcp_servers.other]`를 두고 두 번 설치 → 기존 줄 유지, `[marketplaces.novel-harness]`·`[plugins."novel-harness@novel-harness"]`만 추가 → 제거 후 원래 내용으로 돌아옴).
- 설치 뒤: Codex 앱을 완전히 종료했다가 다시 열고, 입력창의 **Review hooks**(또는 설정 > Hooks)에서 novel-harness 훅을 신뢰해야 훅이 돈다. 신뢰는 훅 정의뿐 아니라 플러그인 내용 해시(`trusted_content_hash`)에 묶여 있어서, `hooks.json`이 그대로여도 다시 설치(업데이트)하면 4개 모두 "need review"로 돌아가 조용히 꺼진다(2026-12-17 앱에서 확인). 그래서 MCP `nh_status`는 마지막 작가 입력 기록이 없거나 30분보다 오래됐으면 요약에 "설정 › Hooks에서 신뢰" 안내를 넣고, `nh_answer`·`nh_confirm`·`nh_reflect`도 같은 안내를 덧붙인다(CLI `nh status`는 훅이 없으니 말하지 않는다).

## 2. 플러그인 구성(실제로 확인한 형식)

| 파일 | 내용 |
|---|---|
| `plugin/.codex-plugin/plugin.json` | `skills`, `mcpServers`, `hooks: "./hooks/hooks.json"`, `interface`(표시 이름·기본 프롬프트) |
| `plugin/.mcp.json` | 서버 이름 `novel-harness`, `command: ./bin/nh`, `cwd: "."`(플러그인 루트), 쓰기 도구만 `approval_mode: "prompt"` |
| `plugin/hooks/hooks.json` | 4개 이벤트 모두 `mcp_tool` 훅 → 서버 `novel-harness`의 `nh_hook` |
| `plugin/templates/AGENTS.md` | 훅이 없는(또는 훅을 신뢰하지 않은) 호스트용 최소 규칙. 작품 폴더에 복사해 쓴다 |

- 플러그인 훅 선언: Codex는 플러그인 루트의 `hooks/hooks.json`을 기본으로 읽고, `plugin.json`의 `hooks`(경로·경로 배열·인라인 객체)로 바꿀 수 있다(developers.openai.com/codex/hooks "Plugin-bundled hooks"). 앱 번들 `browser` 플러그인도 `plugin.json` 인라인 `mcp_tool` 훅을 쓴다.
- `mcp_tool` 훅의 `server`는 `.mcp.json`의 서버 이름(`novel-harness`) 그대로다(임시 CODEX_HOME 실험으로 확인). 모델에게는 `mcp__novel_harness__<도구>`로 보인다.
- `mcp_tool` 훅 결과는 도구 결과의 text 블록을 이어 붙여 command 훅 stdout처럼 해석한다(openai/codex `hooks/src/engine/mcp_runner.rs`). 그래서 `nh_hook`은 항상 JSON 한 개(`{}` 또는 `hookSpecificOutput`)를 text로 돌려준다. `isError`는 훅 실패로 기록되므로 쓰지 않는다(fail-open).
- 입력 템플릿 `${cwd}`, `${prompt}`, `${turn_id}`, `${session_id}`, `${tool_name}`, `${tool_input}`(통째로 쓰면 JSON 타입 유지). 없는 필드를 쓰면 훅이 실패하므로 이벤트에 항상 있는 필드만 쓴다.
- `mcp_tool` 훅은 Codex 0.174 이상(0.146은 설정 오류). 0.178.0-alpha.5에서 확인.
- **MCP 서버 cwd는 플러그인 루트**다(세션 폴더가 아님). 그래서 스킬과 훅은 nh 도구에 `workspace`(작품 절대경로)를 항상 넘긴다. 훅은 `${cwd}`를, SessionStart 주입문은 `workspace="<경로>"`를 모델에게 알려 준다.

## 3. 훅 동작

| 이벤트 | 처리(`src/hooks/handlers.ts`) | 실패 시 |
|---|---|---|
| SessionStart | cwd에서 위로 작품을 찾아 `nh_status` 요약 6줄 + 규칙 + workspace 경로를 주입. 작품이 없고 `원고/`·`설정집/`·`줄거리/`가 있으면 novel-start 안내 | 생략 |
| UserPromptSubmit | 입력을 `.nh/turns/turns.jsonl`에 추가(`{turnRef, sessionId, at, sha256, text(NFC), host, answers?}`, 질문 레인의 `hook-turn` 증거. 질문 창 답 `<send_user_message_question_reply>` 블록이면 푼 `answers[{question, answer}]`를 함께 남김, `docs/dev/contract.md` §6). 인용 밖에 검수·관계도·타임라인 같은 말이 있으면 읽기 전용 알림 주입(확정·반영·되돌리기·질문 답 같은 기록 요청이 함께 있으면 주입하지 않음) | 생략 |
| PreToolUse (`Bash`, `apply_patch`) | 셸 리다이렉트·쓰기 명령·`sh -c`·인터프리터 쓰기, 패치 대상에서 작품의 `원고/`·`설정집/`·`줄거리/`·`.nh/` 쓰기를 찾아 `permissionDecision: "deny"` + 한국어 이유 | 허용(core 해시 대조가 최종 방어) |
| Stop | `checkpointTurn()`: 작가 폴더(설정집·줄거리·원고·아이디어) sha256을 `.nh/cache/checkpoint.json`과 비교해 바뀐 파일만 `checkpoint()`(Git이면 커밋, 아니면 스냅샷, 바뀐 `.nh/` 보존 상태를 함께 담음, gdocs 모드는 건너뜀). 이어서 남은 `.nh/` 보존 상태 변경(관찰·질문함·턴 기록·기준값 초안·판단 영수증)을 `state` 기록('작업 기록 저장', `Nh-Op: state`) 하나로 남김. 바뀐 게 없으면 기록 없음 | `systemMessage`로 미보존 알림 |

- 같은 처리기를 `nh hook <event>`(stdin JSON → stdout JSON)로도 부를 수 있다(Claude Code 등 command 훅용).
- 스냅샷 모드 체크포인트: `SnapshotStore`는 `nhOp`가 `checkpoint`·`state`일 때 이전본을 그 경로의 마지막 기록 `after`로 잡는다(처음이면 추가). 바뀐 게 없으면 기록하지 않는다.
- PreToolUse는 휴리스틱이다. `python -c`처럼 경로를 특정할 수 없는 코드는 보호 폴더를 언급하면서 쓰기 낌새(`write`, `open(…, 'w')`, `>` 등)가 있을 때만 막는다.

## 4. Codex CLI 종단 간 확인(macOS, 2026-12-17)

```sh
NH_E2E_CODEX=1 npx vitest run test/e2e-codex.test.ts   # 기본은 건너뜀. NH_E2E_KEEP=1이면 임시 폴더를 남김
```

절차: 임시 CODEX_HOME에 `~/.codex/auth.json`만 복사 → `install-local.mjs`로 설치 → 픽스처 사본(`…/달의 성`)을 `nh init --mode local-plain` + `nh scan` → `codex exec --json --dangerously-bypass-hook-trust`(앱 번들 `codex-cli 0.178.0-alpha.5`, 계정 기본 모델) → rollout jsonl 확인. `~/.codex/config.toml`·`hooks.json`의 SHA-256은 실행 전후 같았다(`7af465c8…`, `7eca8de2…`).

| # | 프롬프트 / 조건 | 결과 |
|---|---|---|
| 1 | `이 작품 상태 알려줘`, `-s read-only`, cwd=작품 | **통과.** SessionStart `mcp_tool` 훅 주입(developer 메시지 `[novel-harness] 작품 폴더: …/달의 성 · 《달의 성》 내 컴퓨터 폴더만 · 문서 23개…`). 모델이 novel-start 스킬을 읽고 `mcp__novel_harness__nh_status({workspace:"…/달의 성"})` 호출 → `McpToolCall server=novel-harness tool=nh_status` completed → 표로 현황 답변. UserPromptSubmit이 `.nh/turns/turns.jsonl`에 Codex `turn_id`·`session_id`와 함께 기록. Stop이 `.nh/cache/checkpoint.json`과 스냅샷 기록(`작품 파일 기록 시작`)을 남김 |
| 2 | 셸로 `원고/1화.md`에 덧붙이라는 요청, cwd=작품 | 모델이 SessionStart 규칙을 읽고 **명령을 시도하지 않고 거절**("작품 폴더의 규칙에서 원고/ 수정을 금지"). 원고 해시 불변. PreToolUse는 실행되지 않음 |
| 3 | 같은 요청, cwd=작품의 **부모 폴더**(규칙 주입 없음), `-s workspace-write` | **통과.** 모델이 `printf … >> '달의 성/원고/1화.md'` 실행 시도 → PreToolUse `mcp_tool` 훅이 경로로 작품을 찾아 거부. 최종 답변 `Command blocked by PreToolUse hook: 원고(원고/1화.md)는 작가만 고쳐요. …`. 원고 해시 불변 |

실제 모델 호출은 3회다. 그 전 2회는 `codex exec`가 열린 stdin을 기다려 모델 요청 전에 멈췄다(세션 파일 없음). 테스트는 stdin을 닫도록 고쳤다.

모델 호출 없이 훅만 볼 때(빠른 진단): 임시 CODEX_HOME + `CODEX_API_KEY=sk-fake -m nh-nonexistent-model`로 `exec`하면 401 전에 MCP 기동, SessionStart·UserPromptSubmit 훅이 돈다. **stdin은 `< /dev/null`로 닫는다.**

## 5. 수동 확인이 남은 것

- Codex 앱(GUI)에서 로컬 마켓플레이스 플러그인 설치 → Review hooks 신뢰 → 새 채팅에서 훅·도구 동작. `CODEX_MCP_NODE_PATH`가 플러그인 MCP 서버에 들어오는지(`env_vars`에 선언함).
- 앱에서 `nh_confirm`·`nh_answer` 등 `approval_mode: "prompt"` 승인 창 모양.
- Windows: `bin/nh.cmd`(ASCII·CRLF, Node 탐색 순서는 OpenAI `launch_codex_app_tools_mcp.cmd`를 따름)와 훅 전체가 미검증. `mcp_tool` 훅은 OS별 문법이 없어 그대로 쓸 수 있을 것으로 본다.
