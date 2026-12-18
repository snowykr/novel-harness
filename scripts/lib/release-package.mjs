import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repo = 'snowykr/novel-harness';
const windows = process.platform === 'win32';

function parts(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`정식 버전 형식이 아닙니다: ${version}`);
  }
  return version.split('.').map(BigInt);
}

export function compareVersions(a, b) {
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new Error(`릴리스 다운로드 실패: HTTP ${response.status} (${url})`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(`릴리스 다운로드 크기 초과: ${url}`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function assets(version) {
  parts(version);
  const base = `https://github.com/${repo}/releases/download/v${version}/`;
  const name = `novel-harness-v${version}.zip`;
  return { name, zip: base + name, sums: base + 'SHA256SUMS' };
}

export async function latestRelease() {
  const data = await download(`https://api.github.com/repos/${repo}/releases/latest`, 1024 * 1024);
  const release = JSON.parse(data.toString());
  if (release.draft !== false || release.prerelease !== false || !release.published_at || !release.tag_name?.startsWith('v')) {
    throw new Error('공개된 정식 릴리스가 아닙니다.');
  }
  const version = release.tag_name.slice(1);
  const { name, zip, sums } = assets(version);
  for (const [file, url] of [[name, zip], ['SHA256SUMS', sums]]) {
    if (!release.assets?.some((asset) => asset.name === file && asset.browser_download_url === url)) {
      throw new Error(`공식 릴리스 파일이 없습니다: ${file}`);
    }
  }
  return { version };
}

function safeName(name) {
  if (!name.startsWith('plugin/') && name !== '.agents/plugins/marketplace.json') return false;
  return name.split('/').every((part) => /^[a-zA-Z0-9._-]+$/.test(part) && !part.endsWith('.') &&
    !/^(con|prn|aux|nul|com\d|lpt\d|\.git)(\.|$)/i.test(part));
}

async function extract(file, dir) {
  // ZIP의 경로·링크·권한을 도구가 직접 복원하지 않도록 파일 내용만 stdout으로 받는다.
  const tool = windows ? 'tar.exe' : 'unzip';
  const env = { ...process.env, UNZIP: '', UNZIPOPT: '', ZIPINFO: '', ZIPINFOOPT: '' };
  const options = { env, timeout: 15_000, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 };
  const { stdout } = await run(tool, [windows ? '-tf' : '-Z1', file], options);
  const names = stdout.toString().replace(/\r?\n$/, '').split(/\r?\n/);
  if (names.length > 512 || names.some((name) => !safeName(name)) || new Set(names.map((s) => s.toLowerCase())).size !== names.length) {
    throw new Error('안전하지 않은 ZIP 경로입니다.');
  }
  for (const required of ['plugin/bin/nh', 'plugin/bin/nh.cmd', 'plugin/dist/nh.mjs']) {
    if (!names.includes(required)) throw new Error(`릴리스 실행 파일 누락: ${required}`);
  }
  let size = 0;
  for (const name of names) {
    const { stdout: data } = await run(tool, [windows ? '-xOf' : '-p', file, name], options);
    size += data.length;
    if (size > 128 * 1024 * 1024) throw new Error('ZIP 압축 해제 크기 초과');
    const target = path.join(dir, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data, { flag: 'wx', mode: name === 'plugin/bin/nh' ? 0o755 : 0o644 });
  }
}

async function verify(dir, version) {
  const json = async (file) => JSON.parse(await readFile(path.join(dir, file), 'utf8'));
  const market = await json('.agents/plugins/marketplace.json');
  const plugin = await json('plugin/.codex-plugin/plugin.json');
  const entry = market.plugins?.[0];
  if (market.name !== 'novel-harness' || market.plugins?.length !== 1 || entry?.name !== market.name ||
      entry.source?.source !== 'local' || entry.source.path !== './plugin' || plugin.name !== market.name || plugin.version !== version) {
    throw new Error('릴리스 마켓플레이스 또는 플러그인 버전 불일치');
  }
  await access(path.join(dir, 'plugin/bin/nh'), constants.X_OK);

  const { stdout } = await run(process.execPath, ['plugin/dist/nh.mjs', '--version'], { cwd: dir, timeout: 15_000 });
  if (stdout.trim() !== version) throw new Error('릴리스 CLI 버전 불일치');
}

export async function stageRelease({ version }, dir) {
  const { name, zip, sums } = assets(version);
  if ((await readdir(dir)).length) throw new Error('빈 준비 폴더가 필요합니다.');
  const checksum = (await download(sums, 4096)).toString().trimEnd();
  const archive = await download(zip, 64 * 1024 * 1024);
  const digest = createHash('sha256').update(archive).digest('hex');
  if (checksum !== `${digest}  ${name}`) throw new Error(`SHA256SUMS 불일치: ${name}`);
  const temp = await mkdtemp(path.join(os.tmpdir(), 'nh-release-'));
  try {
    const file = path.join(temp, name);
    await writeFile(file, archive);
    await extract(file, dir);
    await verify(dir, version);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
