import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { NhError } from './errors.js';

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** W-07: 상대가 파일을 잡은 시간만큼 기다려야 한다. 내부 상수. */
const RENAME_RETRY_TOTAL_MS = 6000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function errCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(p: string): Promise<void> {
  await fs.mkdir(p, { recursive: true });
}

/**
 * 원자적 쓰기(W-07): 같은 폴더 임시 파일 → fsync → rename.
 * rename이 EPERM/EACCES/EBUSY면 지수 백오프로 재시도한다. 끝내 실패하면 임시본을 지우고 오류를 낸다.
 */
export async function atomicWrite(file: string, data: string | Uint8Array): Promise<void> {
  const dir = path.dirname(file);
  await ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.nh-tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  const handle = await fs.open(tmp, 'wx');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  let delay = 50;
  const deadline = Date.now() + RENAME_RETRY_TOTAL_MS;
  for (;;) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (err) {
      const code = errCode(err);
      if (code && RETRY_CODES.has(code) && Date.now() < deadline) {
        await sleep(delay);
        delay = Math.min(delay * 2, 1000);
        continue;
      }
      await fs.rm(tmp, { force: true });
      throw new NhError('write-failed', `파일을 저장하지 못했어요(${code ?? '알 수 없음'}): ${file}`, { code });
    }
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readJson<T>(file: string): Promise<T> {
  const raw = await fs.readFile(file, 'utf8');
  return JSON.parse(raw) as T;
}

export async function readJsonOr<T>(file: string, fallback: T): Promise<T> {
  try {
    return await readJson<T>(file);
  } catch (err) {
    if (errCode(err) === 'ENOENT') return fallback;
    throw err;
  }
}

/** 작가 문서의 원래 형식(W-04). 다시 쓸 때 그대로 지킨다. */
export interface TextFormat {
  bom: boolean;
  eol: '\n' | '\r\n';
  unicode: 'NFC' | 'NFD';
}

export function detectFormat(decoded: string): TextFormat {
  const bom = decoded.startsWith('\uFEFF');
  const eol = /\r\n/.test(decoded) ? '\r\n' : '\n';
  const body = bom ? decoded.slice(1) : decoded;
  const unicode = body !== body.normalize('NFC') && body === body.normalize('NFD') ? 'NFD' : 'NFC';
  return { bom, eol, unicode };
}

/** 정규화(LF) 텍스트를 원래 형식으로 되돌린다. */
export function applyFormat(lfText: string, format: TextFormat): string {
  let t = lfText.replace(/\r\n?/g, '\n');
  t = format.unicode === 'NFD' ? t.normalize('NFD') : t.normalize('NFC');
  if (format.eol === '\r\n') t = t.replace(/\n/g, '\r\n');
  return (format.bom ? '\uFEFF' : '') + t;
}

/** UTF-8 엄격 디코딩. 잘못된 바이트면 오류. */
export function decodeUtf8Strict(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** 작가 문서를 읽어 원래 형식과 함께 돌려준다. */
export async function readAuthorFile(file: string): Promise<{ bytes: Buffer; decoded: string; format: TextFormat }> {
  const bytes = await fs.readFile(file);
  const decoded = decodeUtf8Strict(bytes);
  return { bytes, decoded, format: detectFormat(decoded) };
}

/** 작가 문서를 원래 BOM·줄바꿈·정규화 형식을 지켜 원자적으로 쓴다(W-04). */
export async function writeAuthorFile(file: string, lfText: string, format: TextFormat): Promise<void> {
  await atomicWrite(file, applyFormat(lfText, format));
}

/** 한 줄을 한 번의 write로 추가한다(W-08, 락 안에서 호출). */
export async function appendLine(file: string, line: string): Promise<void> {
  if (line.includes('\n')) throw new Error('appendLine: 줄바꿈이 들어간 줄은 추가할 수 없어요');
  await ensureDir(path.dirname(file));
  const handle = await fs.open(file, 'a');
  try {
    await handle.write(`${line}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// ───────────────────────── 락(W-08) ─────────────────────────

interface LockInfo {
  pid: number;
  startedAt: string;
  host: string;
  /** 이 락을 잡은 호출마다 다른 값. 풀 때 내 락인지 확인한다. */
  token: string;
}

/** 다른 컴퓨터가 잡은 락은 pid로 판정할 수 없어 이 시간이 지나면 낡은 것으로 본다. 내부 상수. */
const FOREIGN_LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 10_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errCode(err) === 'EPERM';
  }
}

/** 락 파일 내용. 없으면 null. 읽지 못하거나 깨졌으면(막 만들어 아직 내용을 쓰는 중일 수도 있다) info가 null. */
async function readLock(lockFile: string): Promise<{ raw: string; info: LockInfo | null } | null> {
  let raw: string;
  try {
    raw = await fs.readFile(lockFile, 'utf8');
  } catch (err) {
    if (errCode(err) === 'ENOENT') return null;
    return { raw: '', info: null };
  }
  try {
    return { raw, info: JSON.parse(raw) as LockInfo };
  } catch {
    return { raw, info: null };
  }
}

async function lockIsStale(lockFile: string, info: LockInfo | null): Promise<boolean> {
  if (info) {
    if (info.host === os.hostname()) return !pidAlive(info.pid);
    return Date.now() - Date.parse(info.startedAt) > FOREIGN_LOCK_STALE_MS;
  }
  // 내용이 깨진 락: 만든 지 오래됐으면 낡은 것으로 본다.
  try {
    const st = await fs.stat(lockFile);
    return Date.now() - st.mtimeMs > 5000;
  } catch {
    return false;
  }
}

/** 낡은 락 회수 자체를 한 번에 하나만 하게 하는 보조 락. 밀리초 동안만 잡히므로 이 시간이 지나면 죽은 회수자의 것이다. */
const RECLAIM_STALE_MS = 10_000;

/**
 * 낡은 락을 치운다. 두 대기자가 모두 '낡음'을 보고 서로의 새 락을 지우는 경주를 막기 위해,
 * 회수는 보조 락(`<lock>.reclaim`, `wx`) 안에서만 하고, 그 안에서 락 내용이 낡았다고 본 그대로인지 다시 확인한 뒤 지운다.
 */
async function reclaimStaleLock(lockFile: string, seenRaw: string): Promise<void> {
  const guard = `${lockFile}.reclaim`;
  let handle;
  try {
    handle = await fs.open(guard, 'wx');
  } catch (err) {
    if (errCode(err) !== 'EEXIST') throw err;
    try {
      const st = await fs.stat(guard);
      if (Date.now() - st.mtimeMs > RECLAIM_STALE_MS) await fs.rm(guard, { force: true });
    } catch {
      // 다른 회수자가 방금 끝냈다.
    }
    return;
  }
  try {
    await handle.close();
    const now = await readLock(lockFile);
    if (now && now.raw === seenRaw && (await lockIsStale(lockFile, now.info))) await fs.rm(lockFile, { force: true });
  } finally {
    await fs.rm(guard, { force: true });
  }
}

/** 내 락(token 일치)일 때만 푼다. 낡았다고 회수돼 다른 작업이 잡은 락은 지우지 않는다. */
async function releaseLock(lockFile: string, token: string): Promise<void> {
  const now = await readLock(lockFile);
  if (now?.info?.token === token) await fs.rm(lockFile, { force: true });
}

/** `.nh/lock`을 `wx`로 만들어 작품 락을 잡고 fn을 실행한다. */
export async function withLock<T>(lockFile: string, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const info: LockInfo = { pid: process.pid, startedAt: new Date().toISOString(), host: os.hostname(), token: randomBytes(8).toString('hex') };
  for (;;) {
    try {
      const handle = await fs.open(lockFile, 'wx');
      try {
        await handle.writeFile(JSON.stringify(info));
      } finally {
        await handle.close();
      }
      break;
    } catch (err) {
      if (errCode(err) !== 'EEXIST') throw err;
      const seen = await readLock(lockFile);
      if (!seen) continue;
      if (await lockIsStale(lockFile, seen.info)) {
        await reclaimStaleLock(lockFile, seen.raw);
        if (Date.now() > deadline) {
          throw new NhError('locked', '다른 작업이 이 작품을 쓰고 있어요. 잠시 뒤 다시 해 주세요.');
        }
        await sleep(5);
        continue;
      }
      if (Date.now() > deadline) {
        throw new NhError('locked', '다른 작업이 이 작품을 쓰고 있어요. 잠시 뒤 다시 해 주세요.');
      }
      await sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    await releaseLock(lockFile, info.token);
  }
}
