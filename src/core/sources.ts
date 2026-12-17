import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { NhError } from './errors.js';
import { atomicWrite, decodeUtf8Strict, readJsonOr, withLock, writeJson } from './fsx.js';
import { normalizeText, rawSha, sha256 } from './hash.js';
import { splitParagraphs } from './locator.js';
import { docIdFromRel, fromPosixRel, toPosixRel } from './paths.js';
import {
  SourceRegistrySchema,
  type ReviewAxis,
  type SourceDoc,
  type SourceDocMeta,
  type SourceKind,
  type SourceRegistry,
} from './types.js';
import { AUTHOR_DIRS, NH_PATHS, type Workspace } from './workspace.js';

const TEXT_EXT = new Set(['.md', '.markdown', '.txt']);

/**
 * 파일 이름에서 화 번호를 찾는다: `1화.md`, `03화 시작.md`, `제3화 ...md`, `제 12 화.md`.
 * 숫자만 있는 이름(`7.md`)은 원고 폴더에서만 화 번호로 본다(호출자가 판단).
 */
export function detectChapterNo(fileName: string): number | undefined {
  const base = fileName.normalize('NFC').replace(/\.[^.]+$/, '');
  const m = /^\s*(?:제\s*)?0*(\d{1,4})\s*화(?![가-힣])/.exec(base) ?? /(?:^|[\s_\-[(])제\s*0*(\d{1,4})\s*화/.exec(base);
  if (m) {
    const n = Number(m[1]);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

export function kindFromRel(rel: string): SourceKind {
  const top = rel.normalize('NFC').split('/')[0];
  if (top === '설정집' || top === '줄거리' || top === '원고' || top === '아이디어') return top;
  return '기타';
}

const AXIS_HINT_RULES: [RegExp, ReviewAxis[]][] = [
  [/인물/, ['character']],
  [/관계/, ['relation']],
  [/세력|조직/, ['faction']],
  [/장소|지리|길과 거리/, ['place']],
  [/세계 규칙|규칙|마법/, ['rule']],
  [/물건|아이템/, ['item']],
  [/사건 순서|연표|타임라인/, ['timeline']],
  [/비밀|공개/, ['knowledge']],
  [/복선|떡밥/, ['promise']],
  [/용어|호칭|말투/, ['term']],
  [/문체/, ['style']],
  [/화 카드|화별|아크|전제|진행 기준/, ['structure']],
];

export function axisHintsFromRel(rel: string): ReviewAxis[] {
  const s = rel.normalize('NFC');
  const out = new Set<ReviewAxis>();
  for (const [re, axes] of AXIS_HINT_RULES) if (re.test(s)) for (const a of axes) out.add(a);
  return [...out];
}

function emptyRegistry(): SourceRegistry {
  return { version: 1, scannedAt: new Date(0).toISOString(), docs: [] };
}

export async function loadRegistry(ws: Workspace): Promise<SourceRegistry> {
  const raw = await readJsonOr<unknown>(ws.abs(NH_PATHS.sources), null);
  if (raw === null) return emptyRegistry();
  const parsed = SourceRegistrySchema.safeParse(raw);
  if (!parsed.success) return emptyRegistry();
  return parsed.data;
}

async function saveRegistry(ws: Workspace, reg: SourceRegistry): Promise<void> {
  reg.docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  await writeJson(ws.abs(NH_PATHS.sources), reg);
}

/** 정규화 텍스트로 SourceDoc을 만든다. */
export function buildSourceDoc(args: {
  id: string;
  path?: string;
  gdocs?: SourceDoc['gdocs'];
  title?: string;
  kind: SourceKind;
  axisHints: ReviewAxis[];
  bytes: Uint8Array;
  decoded: string;
  chapterNo?: number;
}): SourceDoc {
  const text = normalizeText(args.decoded);
  const doc: SourceDoc = {
    id: args.id,
    kind: args.kind,
    axisHints: args.axisHints,
    text,
    rawSha: rawSha(args.bytes),
    normSha: sha256(text),
  };
  if (args.path !== undefined) doc.path = args.path;
  if (args.gdocs !== undefined) doc.gdocs = args.gdocs;
  if (args.title !== undefined) doc.title = args.title;
  if (args.chapterNo !== undefined) doc.chapterNo = args.chapterNo;
  return doc;
}

export function toMeta(doc: SourceDoc): SourceDocMeta {
  const { text, ...rest } = doc;
  return { ...rest, length: text.length, paragraphs: splitParagraphs(text).length };
}

async function walk(dirAbs: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = path.join(dirAbs, e.name);
    // W-10: 심볼릭 링크와 정션은 따라가지 않는다.
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) await walk(abs, out);
    else if (e.isFile() && TEXT_EXT.has(path.extname(e.name).toLowerCase())) out.push(abs);
  }
}

export interface ScanReport {
  added: string[];
  changed: string[];
  removed: string[];
  unchanged: number;
  unreadable: { id: string; reason: string }[];
  total: number;
}

/** 로컬 작가 폴더를 읽어 원문 등록 정보를 갱신한다. gdocs로 받은 문서는 그대로 둔다. 작품 락을 직접 잡으니 락 안에서 부르지 않는다. */
export async function scanSources(ws: Workspace): Promise<ScanReport> {
  if (ws.config.mode === 'gdocs') {
    throw new NhError('scan-gdocs', 'Google 문서 모드에서는 폴더를 읽지 않아요. 문서를 nh_source_put으로 넘겨 주세요.');
  }
  return withLock(ws.abs(NH_PATHS.lock), () => scanSourcesUnlocked(ws));
}

async function scanSourcesUnlocked(ws: Workspace): Promise<ScanReport> {
  const prev = await loadRegistry(ws);
  const prevById = new Map(prev.docs.map((d) => [d.id, d]));
  const files: string[] = [];
  for (const d of AUTHOR_DIRS) await walk(ws.abs(d), files);

  const report: ScanReport = { added: [], changed: [], removed: [], unchanged: 0, unreadable: [], total: 0 };
  const next: SourceDocMeta[] = prev.docs.filter((d) => d.gdocs);
  const seen = new Set<string>();
  for (const abs of files) {
    const rel = toPosixRel(ws.root, abs);
    if (!rel) continue;
    const id = docIdFromRel(rel);
    if (seen.has(id)) continue; // 같은 NFC 키의 두 이름: 첫 번째만(이름 충돌 검사는 checks 레인)
    seen.add(id);
    const kind = kindFromRel(rel);
    const chapterNo = detectChapterNo(path.basename(rel));
    const base = { id, path: rel, kind, axisHints: axisHintsFromRel(rel), ...(chapterNo ? { chapterNo } : {}) };
    let meta: SourceDocMeta;
    try {
      const bytes = await fs.readFile(abs);
      const decoded = decodeUtf8Strict(bytes);
      meta = toMeta(buildSourceDoc({ ...base, bytes, decoded }));
    } catch (err) {
      const reason = (err as { code?: string }).code === 'ERR_ENCODING_INVALID_DATA' || err instanceof TypeError
        ? 'UTF-8로 읽을 수 없는 파일이에요'
        : `파일을 열 수 없어요(${(err as { code?: string }).code ?? '알 수 없음'})`;
      meta = { ...base, rawSha: '', normSha: '', readError: reason, length: 0, paragraphs: 0 };
      report.unreadable.push({ id, reason });
    }
    const old = prevById.get(id);
    if (!old) report.added.push(id);
    else if (old.rawSha !== meta.rawSha || old.readError !== meta.readError) report.changed.push(id);
    else report.unchanged += 1;
    next.push(meta);
  }
  for (const old of prev.docs) if (!old.gdocs && !seen.has(old.id)) report.removed.push(old.id);
  report.total = next.length;
  await saveRegistry(ws, { version: 1, scannedAt: new Date().toISOString(), docs: next });
  return report;
}

export interface GdocsPutInput {
  fileId: string;
  tabId?: string;
  revisionId: string;
  title: string;
  kind: SourceKind;
  text: string;
  chapterNo?: number;
}

export function gdocsDocId(fileId: string, tabId?: string): string {
  return tabId ? `gdocs:${fileId}#${tabId}` : `gdocs:${fileId}`;
}

/** Google 문서 본문 캐시: 정규화 텍스트의 sha256(normSha)으로 주소를 정한다. 등록 정보와 본문이 어긋날 수 없다. */
function gdocsCachePath(ws: Workspace, normSha: string): string {
  return ws.abs(`${NH_PATHS.cache}/gdocs/${normSha}.txt`);
}

/** 예전 판본의 Google 문서 본문(캐시에 남아 있으면). */
export async function readGdocsCache(ws: Workspace, normSha: string): Promise<string | null> {
  try {
    return await fs.readFile(gdocsCachePath(ws, normSha), 'utf8');
  } catch {
    return null;
  }
}

/** 에이전트가 Drive 플러그인으로 읽은 Google 문서 본문을 등록한다(원격 I/O는 core가 하지 않는다). 작품 락을 직접 잡으니 락 안에서 부르지 않는다. */
export async function putGdocsDoc(ws: Workspace, input: GdocsPutInput): Promise<{ meta: SourceDocMeta; status: 'added' | 'changed' | 'unchanged' }> {
  const id = gdocsDocId(input.fileId, input.tabId);
  const bytes = new TextEncoder().encode(input.text);
  const gdocs: SourceDoc['gdocs'] = { fileId: input.fileId, revisionId: input.revisionId, ...(input.tabId ? { tabId: input.tabId } : {}) };
  const chapterNo = input.chapterNo ?? detectChapterNo(input.title);
  const doc = buildSourceDoc({
    id,
    gdocs,
    title: input.title,
    kind: input.kind,
    axisHints: axisHintsFromRel(`${input.kind}/${input.title}`),
    bytes,
    decoded: input.text,
    ...(chapterNo ? { chapterNo } : {}),
  });
  // 본문은 내용 해시 주소라 동시에 써도 같은 내용이다. 등록 정보는 작품 락 안에서 읽고 고쳐 쓴다(동시 등록이 서로를 지우지 않게).
  await atomicWrite(gdocsCachePath(ws, doc.normSha), doc.text);
  const meta = toMeta(doc);
  return withLock(ws.abs(NH_PATHS.lock), async () => {
    const reg = await loadRegistry(ws);
    const idx = reg.docs.findIndex((d) => d.id === id);
    let status: 'added' | 'changed' | 'unchanged' = 'added';
    if (idx >= 0) {
      const old = reg.docs[idx]!;
      status = old.normSha === meta.normSha && old.gdocs?.revisionId === input.revisionId ? 'unchanged' : 'changed';
      reg.docs[idx] = meta;
    } else {
      reg.docs.push(meta);
    }
    reg.scannedAt = new Date().toISOString();
    await saveRegistry(ws, reg);
    return { meta, status };
  });
}

/** 문서의 개정판 표시(Locator.version): 로컬은 normSha, gdocs는 revisionId. */
export function versionOf(meta: Pick<SourceDocMeta, 'normSha' | 'gdocs'>): string {
  return meta.gdocs ? meta.gdocs.revisionId : meta.normSha;
}

export interface LoadedSource {
  meta: SourceDocMeta;
  /** 정규화 텍스트(지금 디스크/캐시 내용). */
  text: string;
  /** 지금 내용 기준 version. 등록 뒤 파일이 바뀌었으면 meta와 다르다. */
  version: string;
}

/** 등록된 문서의 현재 본문을 읽는다. */
export async function readSource(ws: Workspace, docId: string, reg?: SourceRegistry): Promise<LoadedSource> {
  const registry = reg ?? (await loadRegistry(ws));
  const id = docId.normalize('NFC');
  const meta = registry.docs.find((d) => d.id === id);
  if (!meta) throw new NhError('doc-not-found', `등록되지 않은 문서예요: ${docId}. 먼저 문서 읽기(nh_scan / nh_source_put)를 해 주세요.`);
  if (meta.readError) throw new NhError('doc-unreadable', `${meta.id}: ${meta.readError}`);
  if (meta.gdocs) {
    let text: string | null;
    try {
      text = await fs.readFile(gdocsCachePath(ws, meta.normSha), 'utf8');
    } catch {
      text = null;
    }
    // 본문이 등록 정보의 해시와 다르면(깨진 캐시) 없는 것으로 본다.
    if (text === null || sha256(text) !== meta.normSha) {
      throw new NhError('doc-cache-missing', `Google 문서 본문이 없어요: ${meta.title ?? meta.id}. 다시 읽어서 넘겨 주세요.`);
    }
    return { meta, text, version: meta.gdocs.revisionId };
  }
  const bytes = await fs.readFile(fromPosixRel(ws.root, meta.path ?? meta.id));
  const text = normalizeText(decodeUtf8Strict(bytes));
  return { meta, text, version: sha256(text) };
}

/** 문서의 현재 version. 읽을 수 없으면 null. */
export async function currentVersion(ws: Workspace, docId: string, reg?: SourceRegistry): Promise<string | null> {
  try {
    return (await readSource(ws, docId, reg)).version;
  } catch {
    return null;
  }
}
