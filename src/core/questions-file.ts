import { NhError } from './errors.js';
import { readJsonOr, writeJson } from './fsx.js';
import { QuestionsFileSchema, type QuestionsFile } from './types.js';
import { NH_PATHS, type Workspace } from './workspace.js';

/** `.nh/questions.json`을 읽는다(질문 레인의 저장소). 없으면 빈 질문함. */
export async function loadQuestions(ws: Workspace): Promise<QuestionsFile> {
  const raw = await readJsonOr<unknown>(ws.abs(NH_PATHS.questions), null);
  if (raw === null) return { version: 1, questions: [], bundles: [] };
  const parsed = QuestionsFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NhError('bad-questions', `질문함(.nh/questions.json)을 읽지 못했어요: ${parsed.error.issues[0]?.message ?? ''}`);
  }
  return parsed.data;
}

/** 질문함을 쓴다. 호출자가 작품 락(withLock)을 잡고 부른다. */
export async function saveQuestions(ws: Workspace, file: QuestionsFile): Promise<void> {
  await writeJson(ws.abs(NH_PATHS.questions), QuestionsFileSchema.parse(file));
}
