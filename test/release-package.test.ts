import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32 } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REPO_ROOT } from './helpers.js';

type Release = { version: string };
let latestRelease: () => Promise<Release>;
let stageRelease: (release: Release, dir: string) => Promise<void>;
let compareVersions: (a: string, b: string) => number;
beforeAll(async () => {
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts/lib/release-package.mjs')).href;
  ({ latestRelease, stageRelease, compareVersions } = await import(url));
});

let dir: string | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

// Windows에서도 zip 생성 도구 없이 동일한 무압축 ZIP을 사용한다.
function zip(files: Record<string, string>) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, Buffer.from(name), data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    central.push(record, Buffer.from(name));
    offset += header.length + name.length + data.length;
  }
  const index = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, index, end]);
}

const name = 'novel-harness';
const version = '0.1.0';
const file = 'novel-harness-v0.1.0.zip';
const base = 'https://github.com/snowykr/novel-harness/releases/download/v0.1.0/';
const latest = 'https://api.github.com/repos/snowykr/novel-harness/releases/latest';
const metadata = {
  draft: false, prerelease: false, published_at: '2026-12-18', tag_name: `v${version}`,
  assets: [file, 'SHA256SUMS'].map((name) => ({ name, browser_download_url: base + name })),
};

async function fixture(changes: Record<string, string> = {}, checksum?: string) {
  dir = await mkdtemp(path.join(os.tmpdir(), 'nh-stage-'));
  const archive = zip({
    '.agents/plugins/marketplace.json': JSON.stringify({ name, plugins: [{ name, source: { source: 'local', path: './plugin' } }] }),
    'plugin/.codex-plugin/plugin.json': JSON.stringify({ name, version }),
    'plugin/bin/nh': '#!/bin/sh\nexit 0',
    'plugin/bin/nh.cmd': '@exit /b 0',
    'plugin/dist/nh.mjs': `if (process.argv[2] !== '--version') process.exit(1); console.log('${version}');`,
    ...changes,
  });
  const digest = createHash('sha256').update(archive).digest('hex');
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    expect(options.signal).toBeInstanceOf(AbortSignal);
    if (url === latest) return Response.json(metadata);
    if (url === base + 'SHA256SUMS') return new Response(checksum ?? `${digest}  ${file}\n`);
    if (url === base + file) return new Response(new Uint8Array(archive));
    throw new Error(url);
  });
  return dir;
}

describe('정식 릴리스 패키지', () => {
  it('버전 구성요소를 숫자로 비교하고 비정식 표기를 거부한다', () => {
    expect(compareVersions('0.10.0', '0.9.99')).toBeGreaterThan(0);
    expect(compareVersions('0.9.99', '1.0.0')).toBeLessThan(0);
    expect(compareVersions(version, version)).toBe(0);
    for (const invalid of ['1.02.3', '0.1', '0.1.0-rc', '../1.2.3']) expect(() => compareVersions(invalid, version)).toThrow();
  });

  it.each([{ draft: true }, { prerelease: true }, { tag_name: 'v0.1.0-beta' }, { assets: metadata.assets.slice(1) }])('정식 배포 조건 위반 거부: %j', async (change) => {
    vi.stubGlobal('fetch', async () => Response.json({ ...metadata, ...change }));
    await expect(latestRelease()).rejects.toThrow();
  });

  it('latest 공식 파일을 검증하고 준비 폴더 바로 아래에 설치 가능한 트리를 둔다', async () => {
    const dest = await fixture();
    const release = await latestRelease();
    expect(release.version).toBe(version);
    await stageRelease(release, dest);
    expect((await readdir(dest)).sort()).toEqual(['.agents', 'plugin']);
    await expect(stageRelease(release, dest)).rejects.toThrow('빈 준비');
  });

  it('손상된 ZIP은 풀기 전에 거부한다', async () => {
    const dest = await fixture({}, `${'0'.repeat(64)}  ${file}`);
    await expect(stageRelease({ version }, dest)).rejects.toThrow('SHA256SUMS');
    expect(await readdir(dest)).toEqual([]);
  });

  it('체크섬이 맞아도 상위 경로는 거부한다', async () => {
    const dest = await fixture({ 'plugin/../outside': 'invalid' });
    await expect(stageRelease({ version }, dest)).rejects.toThrow('ZIP 경로');
    expect(await readdir(dest)).toEqual([]);
  });

  it.each([
    ['plugin/.codex-plugin/plugin.json', JSON.stringify({ name, version: '0.0.9' }), '플러그인 버전'],
    ['plugin/dist/nh.mjs', `console.log('0.0.9')`, 'CLI 버전'],
    ['plugin/dist/nh.mjs', `process.exit(1)`, 'Command failed'],
  ])('메타데이터 및 실행 검증 실패: %s %s', async (key, content, message) => {
    const dest = await fixture({ [key]: content });
    await expect(stageRelease({ version }, dest)).rejects.toThrow(message);
  });
});
