import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { sha256 } from '../hash.js';
import { atomicWrite } from '../fsx.js';
import { fromPosixRel } from '../paths.js';
import { NhError, errorMessage } from '../errors.js';
import { CHECKPOINT_OPS } from './store.js';
import type {
  HistoryApplyResult,
  HistoryEntry,
  HistoryOpRequest,
  HistoryQuery,
  HistoryStore,
  RestoreFilePlan,
  RestoreLabel,
  RestorePreview,
  RestoreTarget,
} from './store.js';
import { restoreDiff } from './diff.js';
import { captureBefore, readOrNull, writeOrRollback } from './rollback.js';

export interface GitInfo {
  path: string;
  version: string;
}

/** Git 실행 파일 후보(W-19: 절대 경로 후보 → PATH). Codex 런타임 비공개 git은 쓰지 않는다. */
function gitCandidates(): string[] {
  const override = process.env.NH_GIT;
  if (override) return [override];
  if (process.platform === 'win32') return ['C:\\Program Files\\Git\\cmd\\git.exe', 'git'];
  if (process.platform === 'darwin') return ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git', 'git'];
  return ['/usr/bin/git', '/usr/local/bin/git', 'git'];
}

function execVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(String(stdout).trim());
    });
  });
}

/** `git --version`이 성공하는 첫 후보. 없으면 null(존재만으로 판정하지 않는다). */
export async function findGit(): Promise<GitInfo | null> {
  for (const c of gitCandidates()) {
    const v = await execVersion(c);
    if (v && /^git version /.test(v)) return { path: c, version: v };
  }
  return null;
}

/** Git이 없을 때 작가에게 보여 줄 설치 안내(architecture-plan §8.2). */
export function gitInstallGuidance(platform: NodeJS.Platform = process.platform): string {
  const head = '자동 버전 기록은 Git이라는 프로그램으로 해요. 이 컴퓨터에는 아직 없어요.';
  const tail = '설치를 원하지 않으면 "폴더만으로 할게요"라고 말해 주세요. 내 컴퓨터 폴더만(local-plain) 모드로 시작할 수 있어요.';
  if (platform === 'darwin') {
    return `${head}\n설치 방법(둘 중 하나):\n  xcode-select --install   (Apple 명령줄 도구)\n  brew install git          (Homebrew가 이미 있다면)\n설치가 끝나면 다시 시도해 주세요. ${tail}`;
  }
  if (platform === 'win32') {
    return `${head}\n설치 방법:\n  winget install --id Git.Git -e --source winget\n설치 뒤 Git을 찾지 못하면 컴퓨터를 다시 시작해 주세요. ${tail}`;
  }
  return `${head}\n패키지 관리자로 git을 설치한 뒤 다시 시도해 주세요. ${tail}`;
}

interface RunOptions {
  encoding?: 'utf8' | 'buffer';
  allowFail?: boolean;
}

interface RunResult {
  code: number;
  stdout: string;
  stdoutBuf: Buffer;
  stderr: string;
}

/**
 * 시스템 Git 이력(local-git, gdocs ③-a). 지정한 경로만 커밋하고(`git add -A` 금지),
 * 되돌리기는 새 커밋으로 남긴다(이력 재작성 없음). 무관한 staged 파일은 그대로 둔다.
 */
export class GitStore implements HistoryStore {
  readonly kind = 'git' as const;
  private git: GitInfo | null = null;
  private prefix = '';

  constructor(private readonly root: string) {}

  private run(args: string[], opts: RunOptions = {}): Promise<RunResult> {
    const git = this.git;
    if (!git) throw new NhError('git-missing', gitInstallGuidance());
    // 바이트 그대로 기록·복원한다(autocrlf가 켜진 Windows에서도 CRLF 파일이 바뀐 것처럼 보이거나 LF로 되돌아오지 않게).
    const base = ['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
    if (process.platform === 'win32') base.push('-c', 'core.longpaths=true');
    return new Promise((resolve, reject) => {
      execFile(
        git.path,
        [...base, ...args],
        {
          cwd: this.root,
          encoding: 'buffer',
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
        },
        (err, stdoutBuf, stderrBuf) => {
          const stdout = stdoutBuf.toString('utf8');
          const stderr = stderrBuf.toString('utf8');
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
          if (process.platform === 'win32' && /Filename too long/.test(stderr)) {
            reject(new NhError('git-longpath', '경로가 너무 길어 Git이 파일을 기록하지 못했어요.', { stderr }));
            return;
          }
          if (err && !opts.allowFail) {
            reject(new NhError('git-failed', `Git 명령이 실패했어요: git ${args[0]}\n${stderr.trim()}`, { args, stderr }));
            return;
          }
          resolve({ code, stdout, stdoutBuf, stderr });
        },
      );
    });
  }

  async ensureReady(): Promise<void> {
    if (!this.git) {
      this.git = await findGit();
      if (!this.git) {
        throw new NhError('git-missing', `Git을 찾지 못해 기록을 멈췄어요(미보존).\n${gitInstallGuidance()}`);
      }
    }
    const top = await this.run(['rev-parse', '--show-toplevel'], { allowFail: true });
    if (top.code !== 0) {
      await this.run(['init', '-q']);
    }
    this.prefix = (await this.run(['rev-parse', '--show-prefix'])).stdout.trim();
  }

  get gitInfo(): GitInfo | null {
    return this.git;
  }

  private async identityArgs(): Promise<string[]> {
    const email = await this.run(['config', 'user.email'], { allowFail: true });
    const name = await this.run(['config', 'user.name'], { allowFail: true });
    const args: string[] = [];
    if (name.code !== 0 || !name.stdout.trim()) args.push('-c', 'user.name=novel-harness');
    if (email.code !== 0 || !email.stdout.trim()) args.push('-c', 'user.email=novel-harness@localhost');
    return args;
  }

  /** 저장소 루트 기준 경로 → 작업 폴더 기준 경로. 작업 폴더 밖이면 null. */
  private fromTop(p: string): string | null {
    if (!this.prefix) return p;
    return p.startsWith(this.prefix) ? p.slice(this.prefix.length) : null;
  }

  private async stagedTopPaths(): Promise<string[]> {
    const r = await this.run(['diff', '--cached', '--name-only', '-z']);
    return r.stdout.split('\0').filter(Boolean);
  }

  /** 지정한 경로 중 변경된 것(작업 폴더 기준). Git이 무시하는 파일은 나오지 않는다. */
  private async changedPaths(paths: string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const r = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', ...paths]);
    const changed = new Set<string>();
    for (const entry of r.stdout.split('\0')) {
      if (entry.length < 4) continue;
      const rel = this.fromTop(entry.slice(3));
      if (rel !== null) changed.add(rel);
    }
    return paths.filter((p) => changed.has(p));
  }

  /** 지정한 경로 중 Git이 무시해서 기록할 수 없는(추적되지 않은) 파일. */
  private async ignoredPaths(paths: string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const r = await this.run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...paths]);
    const ignored = new Set(r.stdout.split('\0').filter(Boolean));
    return paths.filter((p) => ignored.has(p));
  }

  async unrecorded(paths: string[]): Promise<string[]> {
    await this.ensureReady();
    const unique = [...new Set(paths)];
    const dirty = new Set([...(await this.changedPaths(unique)), ...(await this.ignoredPaths(unique))]);
    return unique.filter((p) => dirty.has(p));
  }

  private async commitPaths(op: HistoryOpRequest): Promise<HistoryApplyResult> {
    const paths = [...new Set(op.paths)];
    const ignored = await this.ignoredPaths(paths);
    const ours = await this.changedPaths(paths);
    const oursTop = new Set(paths.map((p) => this.prefix + p));
    const unrelatedStaged = (await this.stagedTopPaths()).filter((p) => !oursTop.has(p));
    const unrecordable: Partial<HistoryApplyResult> = ignored.length > 0
      ? {
          preserved: false,
          unsavedPaths: ignored,
          error: `Git이 무시하도록 설정된 파일이라 기록하지 못했어요(미보존): ${ignored.map((p) => p.split('/').pop()).join(', ')}`,
        }
      : {};
    if (ours.length === 0) return { entry: null, preserved: true, unrelatedStaged, ...unrecordable };
    const trailers = { 'Nh-Op': op.nhOp, ...(op.trailers ?? {}) };
    const message = `${op.title}\n\n${Object.entries(trailers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n`;
    await this.run(['add', '--', ...ours]);
    await this.run([...(await this.identityArgs()), 'commit', '-q', '--only', '-m', message, '--', ...ours]);
    const sha = (await this.run(['rev-parse', 'HEAD'])).stdout.trim();
    const ts = (await this.run(['log', '-1', '--format=%aI', sha])).stdout.trim();
    return {
      entry: { id: sha.slice(0, 12), ts, title: op.title, nhOp: op.nhOp, paths: ours },
      preserved: true,
      unrelatedStaged,
      ...unrecordable,
    };
  }

  async apply(op: HistoryOpRequest, write: () => Promise<void>): Promise<HistoryApplyResult> {
    // Git이 사라졌으면 쓰기 전에 멈춘다(스냅샷으로 조용히 바꾸지 않는다).
    await this.ensureReady();
    // 쓰기 도중 실패하면 이미 바뀐 파일을 쓰기 전 내용으로 되돌린다(일부만 바뀐 채 기록 없이 남지 않게).
    const before = CHECKPOINT_OPS.has(op.nhOp) ? new Map<string, Buffer | null>() : await captureBefore(this.root, [...new Set(op.paths)]);
    await writeOrRollback(this.root, before, write);
    try {
      return await this.commitPaths(op);
    } catch (err) {
      return { entry: null, preserved: false, error: `Git에 기록하지 못했어요(미보존): ${errorMessage(err)}` };
    }
  }

  async history({ limit = 20, hideOps, until }: HistoryQuery = {}): Promise<HistoryEntry[]> {
    await this.ensureReady();
    const head = await this.run(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true });
    if (head.code !== 0) return [];
    // 걸러낼 작업이 있으면 -n으로 자르지 않고 걸러낸 뒤 limit건만 파일 목록을 읽는다.
    const r = await this.run([
      'log', ...(hideOps?.size || until ? [] : [`-n${limit}`]), '--grep=^Nh-Op:', '-E',
      '--format=%H%x1f%aI%x1f%s%x1f%(trailers:key=Nh-Op,valueonly,separator=%x2c)%x1e', '--', '.',
    ]);
    const out: HistoryEntry[] = [];
    for (const rec of r.stdout.split('\x1e')) {
      if (out.length >= limit) break;
      const line = rec.trim();
      if (!line) continue;
      const [sha = '', ts = '', title = '', rawOp = ''] = line.split('\x1f');
      const nhOp = rawOp.trim();
      if (until && sha.startsWith(until)) break;
      if (hideOps?.has(nhOp)) continue;
      out.push({ id: sha.slice(0, 12), ts, title, nhOp, paths: await this.commitFiles(sha) });
    }
    return out;
  }

  private async commitFiles(sha: string): Promise<string[]> {
    const r = await this.run(['show', '--name-only', '--relative', '--no-renames', '--format=', '-z', sha, '--', '.']);
    return r.stdout.split('\0').filter(Boolean);
  }

  private async resolveOp(opId: string): Promise<{ sha: string; title: string; nhOp: string; hasParent: boolean }> {
    if (!/^[0-9a-f]{7,40}$/.test(opId)) throw new NhError('op-not-found', `기록을 찾지 못했어요: ${opId}`);
    const r = await this.run(['rev-parse', '--verify', '-q', `${opId}^{commit}`], { allowFail: true });
    if (r.code !== 0) throw new NhError('op-not-found', `기록을 찾지 못했어요: ${opId}`);
    const sha = r.stdout.trim();
    const [title = '', nhOp = ''] = (await this.run(['log', '-1', '--format=%s%x1f%(trailers:key=Nh-Op,valueonly,separator=%x2c)', sha])).stdout
      .trim()
      .split('\x1f')
      .map((x) => x.trim());
    const parent = await this.run(['rev-parse', '--verify', '-q', `${sha}^`], { allowFail: true });
    return { sha, title, nhOp, hasParent: parent.code === 0 };
  }

  /**
   * rev의 rel 내용. 그 시점에 파일이 없었으면 null. 읽기 실패는 던진다(실패를 '없음'으로 보고 지우지 않게).
   */
  private async blob(rev: string, rel: string): Promise<Buffer | null> {
    const ls = await this.run(['ls-tree', '-z', rev, '--', rel]);
    const entry = ls.stdout.split('\0').find((e) => e.split('\t')[1] === rel);
    if (!entry) return null;
    const [, type] = entry.split('\t')[0]!.split(' ');
    if (type !== 'blob') throw new NhError('git-not-file', `기록 속 ${rel}이(가) 파일이 아니라 되돌릴 수 없어요.`, { rel });
    return (await this.run(['cat-file', 'blob', `${rev}:./${rel}`], { encoding: 'buffer' })).stdoutBuf;
  }

  private async currentBytes(rel: string): Promise<Buffer | null> {
    return readOrNull(fromPosixRel(this.root, rel));
  }

  private async currentSha(rel: string): Promise<string | null> {
    const bytes = await this.currentBytes(rel);
    return bytes ? sha256(bytes) : null;
  }

  async previewRestore(opId: string): Promise<RestorePreview> {
    await this.ensureReady();
    const { sha, title, nhOp, hasParent } = await this.resolveOp(opId);
    const files: RestoreFilePlan[] = [];
    for (const rel of await this.commitFiles(sha)) {
      const after = await this.blob(sha, rel);
      const before = hasParent ? await this.blob(`${sha}^`, rel) : null;
      const afterSha = after ? sha256(after) : null;
      const current = await this.currentBytes(rel);
      const currentSha = current ? sha256(current) : null;
      files.push({
        path: rel,
        currentSha,
        afterSha,
        restoreToSha: before ? sha256(before) : null,
        changedSinceOp: currentSha !== afterSha,
        diff: restoreDiff(current, before),
      });
    }
    return { opId: sha.slice(0, 12), title, nhOp, files };
  }

  async restore(opId: string, targets: Record<string, RestoreTarget>, label: RestoreLabel = {}): Promise<HistoryApplyResult> {
    await this.ensureReady();
    const { sha, title, hasParent } = await this.resolveOp(opId);
    const opFiles = new Set(await this.commitFiles(sha));
    const contents = new Map<string, Buffer | null>();
    for (const [rel, t] of Object.entries(targets)) {
      if (!opFiles.has(rel)) throw new NhError('restore-path-not-in-op', `이 기록에서 바뀐 문서가 아니에요: ${rel}.`, { missing: [rel] });
      if ((await this.currentSha(rel)) !== t.current) {
        throw new NhError('restore-stale', `미리보기 뒤에 파일이 바뀌어 되돌리기를 멈췄어요: ${rel}. 미리보기부터 다시 해 주세요.`, { path: rel });
      }
      const bytes = hasParent ? await this.blob(`${sha}^`, rel) : null;
      if ((bytes ? sha256(bytes) : null) !== t.restoreTo) {
        throw new NhError('restore-target-changed', `되돌릴 내용이 미리보기와 달라 멈췄어요: ${rel}. 미리보기부터 다시 해 주세요.`, { path: rel });
      }
      contents.set(rel, bytes);
    }
    return this.apply(
      { title: label.title ?? `되돌리기: ${title}`, nhOp: 'restore', paths: [...contents.keys()], trailers: { 'Nh-Restores': sha, ...(label.trailers ?? {}) } },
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
