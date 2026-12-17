import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { sha256 } from '../hash.js';
import { atomicWrite, ensureDir, exists, readJsonOr, writeJson } from '../fsx.js';
import { fromPosixRel } from '../paths.js';
import { NhError } from '../errors.js';
import {
  CHECKPOINT_OPS,
  type HistoryApplyResult,
  type HistoryEntry,
  type HistoryOpRequest,
  type HistoryQuery,
  type HistoryStore,
  type RestoreFilePlan,
  type RestoreLabel,
  type RestorePreview,
  type RestoreTarget,
} from './store.js';
import { restoreDiff } from './diff.js';
import { captureBefore, readOrNull, writeOrRollback } from './rollback.js';

interface ManifestFile {
  path: string;
  before: string | null;
  after: string | null;
}

interface Manifest {
  id: string;
  ts: string;
  title: string;
  nhOp: string;
  trailers?: Record<string, string>;
  files: ManifestFile[];
  /** 쓰는 도중 중단돼 다음 작업에서 복구한 기록. */
  interrupted?: boolean;
}

interface PendingFile {
  id: string;
  ts: string;
  title: string;
  nhOp: string;
  trailers?: Record<string, string>;
  files: { path: string; before: string | null }[];
}

/** op id: `YYYYMMDDTHHMMSSmmmZ-<hex>`. 이름순 = 시간순이 되도록 직전 op보다 항상 뒤 시각을 쓴다. */
function opStamp(d: Date): string {
  return d.toISOString().replace(/[-:.]/g, '');
}

function stampToMs(stamp: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(stamp);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +m[7]!) : 0;
}

/**
 * Git 끔 모드 이력(local-plain, gdocs ③-b). 이전본·이후본을 `.nh/s/objects/<sha256>`에 내용 주소로 두고
 * 작업마다 `.nh/s/ops/<op>.json` manifest(상대경로, 전후 해시, 작업명)를 남긴다(W-06).
 */
export class SnapshotStore implements HistoryStore {
  readonly kind = 'snapshot' as const;
  private readonly sDir: string;

  constructor(private readonly root: string) {
    this.sDir = path.join(root, '.nh', 's');
  }

  private get objectsDir(): string {
    return path.join(this.sDir, 'objects');
  }

  private get opsDir(): string {
    return path.join(this.sDir, 'ops');
  }

  private get pendingFile(): string {
    return path.join(this.sDir, 'pending.json');
  }

  async ensureReady(): Promise<void> {
    await ensureDir(this.objectsDir);
    await ensureDir(this.opsDir);
  }

  /** 파일 내용을 객체로 보관하고 sha를 돌려준다. 파일이 없으면 null. */
  private async storeFile(rel: string): Promise<string | null> {
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(fromPosixRel(this.root, rel));
    } catch (err) {
      if ((err as { code?: string }).code === 'ENOENT') return null;
      throw err;
    }
    const sha = sha256(bytes);
    const obj = path.join(this.objectsDir, sha);
    if (!(await exists(obj))) await atomicWrite(obj, bytes);
    return sha;
  }

  private async currentBytes(rel: string): Promise<Buffer | null> {
    return readOrNull(fromPosixRel(this.root, rel));
  }

  private async currentSha(rel: string): Promise<string | null> {
    const bytes = await this.currentBytes(rel);
    return bytes ? sha256(bytes) : null;
  }

  /** 객체를 읽고 내용 해시가 이름과 같은지 확인한다. */
  private async readObject(sha: string): Promise<Buffer> {
    const bytes = await fs.readFile(path.join(this.objectsDir, sha)).catch(() => {
      throw new NhError('snapshot-missing', '보관된 이전본을 찾지 못했어요. 되돌릴 수 없어요.', { sha });
    });
    if (sha256(bytes) !== sha) {
      throw new NhError('snapshot-corrupt', '보관된 이전본이 손상됐어요. 되돌릴 수 없어요.', { sha });
    }
    return bytes;
  }

  /** 지난 작업이 쓰는 도중 중단됐으면 그 시점 상태를 기록으로 남긴다. */
  private async recoverPending(): Promise<void> {
    const pending = await readJsonOr<PendingFile | null>(this.pendingFile, null);
    if (!pending) return;
    const files: ManifestFile[] = [];
    for (const f of pending.files) files.push({ path: f.path, before: f.before, after: await this.storeFile(f.path) });
    const manifest: Manifest = { ...pending, files, interrupted: true };
    await writeJson(path.join(this.opsDir, `${pending.id}.json`), manifest);
    await fs.rm(this.pendingFile, { force: true });
  }

  async apply(op: HistoryOpRequest, write: () => Promise<void>): Promise<HistoryApplyResult> {
    await this.ensureReady();
    await this.recoverPending();
    const latest = (await this.listOpNames())[0];
    const latestMs = latest ? stampToMs(latest.split('-')[0]!) : 0;
    const now = new Date(Math.max(Date.now(), latestMs + 1));
    const id = `${opStamp(now)}-${randomBytes(3).toString('hex')}`;
    const paths = [...new Set(op.paths)];
    const befores: { path: string; before: string | null }[] = [];
    if (CHECKPOINT_OPS.has(op.nhOp)) {
      // 체크포인트(작가 파일·보존 상태)는 쓰기 없이 "마지막 기록 이후 바뀐 것"을 남긴다. 이전본은 그 경로의 마지막 기록 after(없으면 null=추가).
      const last = await this.lastRecordedAfter(paths);
      for (const p of paths) befores.push({ path: p, before: last.get(p) ?? null });
    } else {
      for (const p of paths) befores.push({ path: p, before: await this.storeFile(p) });
    }
    const pending: PendingFile = { id, ts: now.toISOString(), title: op.title, nhOp: op.nhOp, files: befores };
    if (op.trailers) pending.trailers = op.trailers;
    const images = CHECKPOINT_OPS.has(op.nhOp) ? new Map<string, Buffer | null>() : await captureBefore(this.root, paths);
    await writeJson(this.pendingFile, pending);
    // 쓰기 도중 실패하면 쓰기 전 내용으로 되돌린다. 되돌리기까지 실패하면 pending을 남겨 다음 작업이 '중단된 기록'으로 남긴다.
    try {
      await writeOrRollback(this.root, images, write);
    } catch (err) {
      if (!(err instanceof NhError && err.code === 'write-rollback-failed')) await fs.rm(this.pendingFile, { force: true });
      throw err;
    }
    try {
      const files: ManifestFile[] = [];
      for (const b of befores) files.push({ path: b.path, before: b.before, after: await this.storeFile(b.path) });
      const changed = files.filter((f) => f.before !== f.after);
      if (changed.length === 0) {
        await fs.rm(this.pendingFile, { force: true });
        return { entry: null, preserved: true };
      }
      const manifest: Manifest = { id, ts: pending.ts, title: op.title, nhOp: op.nhOp, files: changed };
      if (op.trailers) manifest.trailers = op.trailers;
      await writeJson(path.join(this.opsDir, `${id}.json`), manifest);
      await fs.rm(this.pendingFile, { force: true });
      return { entry: toEntry(manifest), preserved: true };
    } catch (err) {
      return { entry: null, preserved: false, error: `이전본을 보관하지 못했어요: ${(err as Error).message}` };
    }
  }

  /** 경로별로 그 경로를 담은 가장 최근 manifest의 after sha. 한 번도 기록되지 않은 경로는 빠진다. */
  private async lastRecordedAfter(paths: string[]): Promise<Map<string, string | null>> {
    const want = new Set(paths);
    const out = new Map<string, string | null>();
    for (const n of await this.listOpNames()) {
      if (out.size === want.size) break;
      const m = await readJsonOr<Manifest | null>(path.join(this.opsDir, n), null);
      if (!m) continue;
      for (const f of m.files) if (want.has(f.path) && !out.has(f.path)) out.set(f.path, f.after);
    }
    return out;
  }

  private async loadManifest(opId: string): Promise<Manifest> {
    if (!/^[0-9TZ]+-[0-9a-f]+$/.test(opId)) throw new NhError('op-not-found', `기록을 찾지 못했어요: ${opId}`);
    const m = await readJsonOr<Manifest | null>(path.join(this.opsDir, `${opId}.json`), null);
    if (!m) throw new NhError('op-not-found', `기록을 찾지 못했어요: ${opId}`);
    return m;
  }

  /** op manifest 파일 이름, 최신 순. */
  private async listOpNames(): Promise<string[]> {
    try {
      return (await fs.readdir(this.opsDir)).filter((n) => n.endsWith('.json')).sort().reverse();
    } catch {
      return [];
    }
  }

  async history({ limit = 20, hideOps, until }: HistoryQuery = {}): Promise<HistoryEntry[]> {
    const out: HistoryEntry[] = [];
    for (const n of await this.listOpNames()) {
      if (out.length >= limit) break;
      if (until && n === `${until}.json`) break;
      const m = await readJsonOr<Manifest | null>(path.join(this.opsDir, n), null);
      if (m && !hideOps?.has(m.nhOp)) out.push(toEntry(m));
    }
    return out;
  }

  async previewRestore(opId: string): Promise<RestorePreview> {
    const m = await this.loadManifest(opId);
    const files: RestoreFilePlan[] = [];
    for (const f of m.files) {
      const current = await this.currentBytes(f.path);
      const currentSha = current ? sha256(current) : null;
      const plan: RestoreFilePlan = {
        path: f.path,
        currentSha,
        afterSha: f.after,
        restoreToSha: f.before,
        changedSinceOp: currentSha !== f.after,
      };
      // 이전본이 사라졌거나 손상됐으면 요약을 빼고, restore가 그 사유로 거부한다.
      const before = f.before ? await this.readObject(f.before).catch(() => undefined) : null;
      if (before !== undefined) plan.diff = restoreDiff(current, before);
      files.push(plan);
    }
    return { opId, title: m.title, nhOp: m.nhOp, files };
  }

  async unrecorded(paths: string[]): Promise<string[]> {
    const unique = [...new Set(paths)];
    const last = await this.lastRecordedAfter(unique);
    const out: string[] = [];
    for (const p of unique) if ((await this.currentSha(p)) !== (last.get(p) ?? null)) out.push(p);
    return out;
  }

  async restore(opId: string, targets: Record<string, RestoreTarget>, label: RestoreLabel = {}): Promise<HistoryApplyResult> {
    const m = await this.loadManifest(opId);
    const byPath = new Map(m.files.map((f) => [f.path, f]));
    // 쓰기 전에 모든 확인값과 이전본을 검증한다(일부만 되돌리는 일을 막는다).
    const contents = new Map<string, Buffer | null>();
    for (const [rel, t] of Object.entries(targets)) {
      const f = byPath.get(rel);
      if (!f) throw new NhError('restore-path-not-in-op', `이 기록에서 바뀐 문서가 아니에요: ${rel}.`, { missing: [rel] });
      if ((await this.currentSha(rel)) !== t.current) {
        throw new NhError('restore-stale', `미리보기 뒤에 파일이 바뀌어 되돌리기를 멈췄어요: ${rel}. 미리보기부터 다시 해 주세요.`, { path: rel });
      }
      if (f.before !== t.restoreTo) {
        throw new NhError('restore-target-changed', `되돌릴 내용이 미리보기와 달라 멈췄어요: ${rel}. 미리보기부터 다시 해 주세요.`, { path: rel });
      }
      contents.set(rel, f.before ? await this.readObject(f.before) : null);
    }
    return this.apply(
      {
        title: label.title ?? `되돌리기: ${m.title}`,
        nhOp: 'restore',
        paths: [...contents.keys()],
        trailers: { 'Nh-Restores': opId, ...(label.trailers ?? {}) },
      },
      async () => {
        for (const [rel, bytes] of contents) {
          const abs = fromPosixRel(this.root, rel);
          if (bytes === null) await fs.rm(abs, { force: true });
          else await atomicWrite(abs, bytes);
        }
      },
    );
  }
}

function toEntry(m: Manifest): HistoryEntry {
  return { id: m.id, ts: m.ts, title: m.title, nhOp: m.nhOp, paths: m.files.map((f) => f.path) };
}
