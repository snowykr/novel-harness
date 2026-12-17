/**
 * 질문 레인 공통 도우미(question-loop.md §2). 질문함 읽기·쓰기는 core `loadQuestions`/`saveQuestions`를
 * 작품 락 안에서 쓴다.
 */
import path from 'node:path';
import { withLock } from '../core/fsx.js';
import { loadQuestions, saveQuestions } from '../core/questions-file.js';
import { loadRegistry } from '../core/sources.js';
import type { Locator, Question, QuestionsFile, SourceRegistry } from '../core/types.js';
import { NH_PATHS, type Workspace } from '../core/workspace.js';

/** 작품 락 안에서 질문함을 읽고, fn이 true를 돌려주면 저장한다. */
export async function mutateQuestions<T>(
  ws: Workspace,
  fn: (file: QuestionsFile) => Promise<{ save: boolean; result: T }> | { save: boolean; result: T },
): Promise<T> {
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const file = await loadQuestions(ws);
    const { save, result } = await fn(file);
    if (save) await saveQuestions(ws, file);
    return result;
  });
}

/** 지금 원고의 마지막 화(등록된 원고 문서의 가장 큰 화 번호). 원고가 없으면 0. */
export function currentChapterOf(reg: SourceRegistry): number {
  let max = 0;
  for (const d of reg.docs) {
    if (d.kind !== '원고' || d.readError || !d.chapterNo) continue;
    max = Math.max(max, d.chapterNo);
  }
  return max;
}

export async function currentChapter(ws: Workspace): Promise<number> {
  return currentChapterOf(await loadRegistry(ws));
}

export function nextQuestionId(file: QuestionsFile): string {
  let max = 0;
  for (const q of file.questions) {
    const m = /^Q-(\d+)$/.exec(q.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Q-${String(max + 1).padStart(4, '0')}`;
}

export function nextDisplayNo(file: QuestionsFile): number {
  let max = 0;
  for (const q of file.questions) max = Math.max(max, q.displayNo ?? 0);
  return max + 1;
}

/** 질문 id('Q-0003') 또는 작가에게 보인 번호('7', '질문 7번', 7)로 질문을 찾는다. */
export function findQuestion(file: QuestionsFile, ref: string | number): Question | undefined {
  if (typeof ref === 'number') return file.questions.find((q) => q.displayNo === ref);
  const s = ref.trim();
  const byId = file.questions.find((q) => q.id === s);
  if (byId) return byId;
  const m = /(\d+)/.exec(s);
  if (m && !/^Q-/.test(s)) return file.questions.find((q) => q.displayNo === Number(m[1]));
  return undefined;
}

/** 질문의 대표 위치(우선순위 ④, 같은 화 판정): 대상 locator, 없으면 화 번호가 있는 첫 근거. */
export function primaryLocator(q: Pick<Question, 'target' | 'evidence'>): Locator | undefined {
  if ('locator' in q.target) return q.target.locator;
  return q.evidence.find((l) => l.chapter !== undefined) ?? q.evidence[0];
}

export function chapterOfQuestion(q: Pick<Question, 'target' | 'evidence'>): number | undefined {
  if ('locator' in q.target && q.target.locator.chapter !== undefined) return q.target.locator.chapter;
  const chs = q.evidence.map((l) => l.chapter).filter((c): c is number => c !== undefined);
  return chs.length > 0 ? Math.max(...chs) : undefined;
}

export function targetType(q: Pick<Question, 'target'>): 'entity' | 'locator' | 'work' {
  if ('entity' in q.target) return 'entity';
  if ('locator' in q.target) return 'locator';
  return 'work';
}

export function answerFormOf(q: Pick<Question, 'answerForm' | 'options'>): 'choice' | 'free-text' {
  return q.answerForm ?? (q.options.length > 0 ? 'choice' : 'free-text');
}

/**
 * 우선순위 비교(question-loop §2): ① 답에 따라 오류·확정 차단이 바뀜 ② 답 대기로 skipped된 check 수
 * ③ 열린 의심 수 ④ 앞선 서술 위치. 마지막으로 질문 번호.
 */
export function comparePriority(a: Question, b: Question): number {
  const ia = a.priority?.impact ? 1 : 0;
  const ib = b.priority?.impact ? 1 : 0;
  if (ia !== ib) return ib - ia;
  const sa = a.priority?.skipped ?? 0;
  const sb = b.priority?.skipped ?? 0;
  if (sa !== sb) return sb - sa;
  const da = a.priority?.suspects ?? 0;
  const db = b.priority?.suspects ?? 0;
  if (da !== db) return db - da;
  const la = primaryLocator(a);
  const lb = primaryLocator(b);
  const ca = la?.chapter ?? Number.MAX_SAFE_INTEGER;
  const cb = lb?.chapter ?? Number.MAX_SAFE_INTEGER;
  if (ca !== cb) return ca - cb;
  const pa = la?.paragraph ?? Number.MAX_SAFE_INTEGER;
  const pb = lb?.paragraph ?? Number.MAX_SAFE_INTEGER;
  if (pa !== pb) return pa - pb;
  return (a.displayNo ?? 0) - (b.displayNo ?? 0);
}

/** 근거 위치를 작가용 짧은 이름으로: '4화' 또는 문서 이름. */
export function placeLabel(loc: Locator): string {
  if (loc.chapter !== undefined) return `${loc.chapter}화`;
  return path.posix.basename(loc.doc).replace(/\.(md|markdown|txt)$/i, '');
}

export function shortText(s: string, max = 40): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** 작가 답변 꼬리표 날짜(월/일, 로컬 시간대). */
export function monthDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const STATUS_KO: Record<Question['status'], string> = {
  open: '열림',
  deferred: '보류',
  answered: '답함',
  dismissed: '닫힘',
};

/** 작가 문서 중 질문 답을 적어도 되는 곳(원고/는 절대 아님). */
export function isReflectableDoc(doc: string): boolean {
  return doc.startsWith('설정집/') || doc.startsWith('줄거리/');
}
