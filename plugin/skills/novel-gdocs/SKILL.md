---
name: novel-gdocs
description: 원고·설정집·줄거리가 Google 문서에 있을 때 공식 Google Drive 플러그인으로 문서를 읽어 하네스에 넘기고(검수·정리·그림은 하네스가), 작가가 승인한 경우에만 댓글이나 반영 편집을 하는 스킬. 기본은 읽기 전용. 트리거 예시 "(Docs 링크와 함께) 이 문서로 작업해줘", "구글 문서로 쓰고 있어", "Google Docs 작품 등록", "Docs 다시 읽어줘", "Docs에 반영 대기 거 반영해", "검수 결과를 댓글로 달아줘".
---

# novel-gdocs — Google 문서 모드

원격 읽기·쓰기는 **공식 Google Drive 플러그인**(스킬 `google-drive`, `google-docs`, `google-drive-comments`)이 맡아요. 하네스(nh 도구)는 넘겨받은 본문·위치·revisionId만 검사하고 기록해요. 별도의 Google 로그인은 없어요.

## 지켜야 할 것

- **기본은 읽기 전용**이에요. Google 문서에 쓰기(본문 편집, 댓글, 사본 만들기, 공유 변경)는 작가가 그 내용을 보고 **명시적으로 승인한 경우에만** 해요.
- 원고 본문은 절대 고치지 않아요. 반영 편집은 설정집·줄거리 문서의 승인된 줄만이에요.
- `.nh/`를 직접 고치지 않아요. **모든 nh 도구에 `workspace`=로컬 작품 폴더 절대경로**(설정 기록은 로컬에 남아요).
- 읽지 못한 탭·문서·권한 오류·잘림은 숨기지 말고 `부분 검수`로 알려요. 못 읽은 것을 통과로 말하지 않아요.
- Drive 플러그인 도구가 안 보이면: "Google Drive 플러그인이 연결돼 있지 않아요. Codex 앱의 플러그인에서 Google Drive를 연결한 뒤 다시 말해 주세요."라고 하고 멈춰요.

## 쓰는 Drive 도구(이름은 호스트에 보이는 것을 확인해 쓰기)

- 찾기·메타데이터: `mcp__codex_apps__google_drive_search`(또는 Drive 검색·최근 파일), `mcp__codex_apps__google_drive_fetch`
- 문서 읽기: `mcp__codex_apps__google_drive_get_document` — 탭(`tabId`)별 본문과 **revisionId**를 받아요. 링크 하나는 탭 하나만 가리킬 수 있으니 모든 탭을 확인해요.
- 개정 이력: `list_file_revisions` / `fetch_file_revision`(바뀐 내용 비교가 필요할 때)
- 편집: `mcp__codex_apps__google_drive_batch_update_document` + `write_control.requiredRevisionId`
- 댓글: `bulk_update_file_comments`(google-drive-comments 스킬 규칙대로, 정확한 인용 `quoted_text` 필수)

## 절차 A — 등록과 읽기

1. 작가가 준 **작품 홈 문서 링크 하나**에서 시작해요. 링크가 없으면 Drive 검색으로 후보를 보여 주고 고르게 해요(이름이 같은 문서가 여럿이면 반드시 확인).
2. 로컬 작품 폴더가 없으면 `nh_init`(dir=작업 폴더, mode=`gdocs`, title, gdocsHomeDocId=홈 문서 ID, history=`git`|`snapshot`). 로컬 기록 방식은 `novel-start`의 Git 확인 절차를 따라요(없으면 snapshot).
3. 홈 문서를 읽어 설정집·줄거리·화별 원고 링크(또는 탭)를 모아요. `아이디어`·`변경 제안`·`검수 결과`·`보관` 폴더/문서는 빼요.
4. 문서(또는 탭)마다 `get_document`로 본문 텍스트와 revisionId를 받고 `nh_source_put`(workspace, fileId, tabId?, revisionId, title, kind=`설정집`|`줄거리`|`원고`|`아이디어`|`기타`, text=탭 본문 텍스트 그대로, chapterNo=원고면 화 번호)으로 넘겨요. 본문을 요약하거나 다듬지 않아요.
5. 다 넘기면 "문서 N개(탭 M개)를 읽었어요. 못 읽은 것: …"으로 보고하고 `nh_status`로 요약해요.
6. 이후 정리·검수·그림은 `novel-organize`, `novel-review`, `novel-graph` 등을 그대로 써요(doc id는 `gdocs:<fileId>` 형식으로 돌아와요).
7. "Docs 다시 읽어줘"면 revisionId가 바뀐 문서만 다시 `nh_source_put` 해요.

## 절차 B — 검수 지적을 댓글로(작가 동의 시만)

1. "검수 결과를 문서에 댓글로 남길까요? 남기면 공동 작업자도 볼 수 있어요." — 동의를 받아요.
2. 남길 댓글 목록(문서 · 정확한 인용 · 댓글 내용)을 먼저 보여 주고 확인받아요.
3. google-drive-comments 스킬 규칙대로 `bulk_update_file_comments` 한 번에. 인용이 없는 모호한 댓글은 만들지 않아요.
4. 몇 개 남겼는지 보고해요.

## 절차 C — 작가 답 반영(`nh_reflect` 편집 계획)

`novel-questions`에서 `nh_reflect`가 gdocs 편집 계획을 돌려주면(상태 'Docs에 반영 대기'):
1. 편집 계획(문서 · 넣을 줄 · 위치 · 기준 revisionId)을 작가에게 보여 주고 "Google 문서에 이 줄을 넣을까요?" 승인을 받아요.
2. 대상 문서를 다시 읽어 revisionId를 확인해요. 계획의 revisionId와 다르면 대상 문단이 바뀌었는지 보고, 바뀌었으면 미리보기부터 다시 해요.
3. (작가가 원하면) 보관 폴더에 사본을 만들어요.
4. `batch_update_document`에 `write_control: { requiredRevisionId: <확인한 revisionId> }`를 넣어 **최소한으로** 편집해요(삽입 위치 인덱스는 UTF-16 기준, 같은 배치 안에서 앞 편집이 뒤 인덱스를 바꿔요). 가능하면 `createNamedRange`로 `nh-…` 이름 범위를 같이 만들어요(안 되면 생략).
5. 다시 읽어 줄이 들어갔는지 확인한 뒤 `nh_reflect_ack`(questionId, revisionId=편집 후 revisionId) — 승인 창이 떠요.
6. 실패(revision 불일치·권한 없음)하면 `nh_reflect_ack`(failed=true)로 남기고, 작가가 동의하면 같은 내용을 댓글로 남겨요. 아니면 'Docs에 반영 대기'로 두고 다음에 다시 제안해요.

## 출력 형식

- 읽기 결과: 문서/탭 수 · 못 읽은 것 · 다음 할 일.
- 쓰기 전: 항상 "무엇을 · 어느 문서 · 어디에"를 보여 주고 예/아니요.
- 결과에 Google 문서 링크를 붙일 때는 도구가 돌려준 URL만 써요(주소를 지어내지 않기).
