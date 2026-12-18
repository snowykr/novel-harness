import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { backupConfig, codexHome, findCodex, MARKETPLACE, PLUGIN_ID, REPO_ROOT, runCodex, runCodexJson, samePath } from './lib/codex-cli.mjs';
import { latestRelease, stageRelease, compareVersions } from './lib/release-package.mjs';
import { schedule } from './lib/update-schedule.mjs';

async function readState(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return {}; }
}

async function client(preferred) {
  const cli = await findCodex(preferred);
  const call = (...args) => runCodex(cli, ['plugin', ...args]);
  const json = (...args) => runCodexJson(cli, ['plugin', ...args]);
  return {
    // Windows 앱 번들은 업데이트마다 경로가 바뀌므로 다시 탐색한다.
    cli: /[\\/]WindowsApps[\\/]OpenAI\.Codex_/i.test(cli) ? undefined : path.resolve(cli),
    async current() {
      const market = (await json('marketplace', 'list')).marketplaces.find(m => m.name === MARKETPLACE);
      const installed = (await json('list')).installed.find(p => p.pluginId === PLUGIN_ID);
      return { source: market?.marketplaceSource?.source ?? market?.root, type: market?.marketplaceSource?.sourceType,
        version: installed?.version, enabled: installed?.enabled };
    },
    removeMarket: () => call('marketplace', 'remove', MARKETPLACE),
    addMarket: source => call('marketplace', 'add', source),
    remove: () => call('remove', PLUGIN_ID),
    async install(version) {
      const result = await json('add', PLUGIN_ID);
      if (result.version !== version) throw new Error('설치된 버전이 일치하지 않아요.');
    },
  };
}

// Codex는 같은 이름의 마켓을 다른 경로로 덮어쓸 수 없다. 기존 소스는 복구가 끝날 때까지 보존한다.
export async function switchPackage(api, old, next, save) {
  let removed = false, added = false;
  try {
    if (old.source) { await api.removeMarket(); removed = true; }
    await api.addMarket(next.source);
    added = true;
    await api.install(next.version);
    const installed = await api.current();
    if (!installed.enabled || installed.version !== next.version || !samePath(installed.source, next.source)) {
      throw new Error('설치 후 활성화 확인에 실패했어요.');
    }
    await save();
  } catch (error) {
    try {
      if (added && !old.version && (await api.current()).version) await api.remove();
      if (added) await api.removeMarket();
      if (removed) await api.addMarket(old.source);
      if (added && old.version) await api.install(old.version);
    } catch (recovery) {
      throw new Error(`${error.message} 복구도 실패했어요: ${recovery.message}`);
    }
    throw error;
  }
}

async function copyUpdater(root) {
  await mkdir(path.join(root, 'scripts/lib'), { recursive: true });
  for (const file of ['update.mjs', 'lib/codex-cli.mjs', 'lib/release-package.mjs', 'lib/update-schedule.mjs']) {
    const from = path.join(REPO_ROOT, 'scripts', file);
    const to = path.join(root, 'scripts', file);
    if (!samePath(from, to)) await copyFile(from, to);
  }
}

export async function withUpdateLock(operation) {
  const home = codexHome();
  const base = path.join(home, 'novel-harness-updates');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const root = await realpath(base);
  const lock = path.join(root, 'running');
  await mkdir(lock);
  try {
    return await operation(root, path.join(root, 'state.json'));
  } finally {
    await rm(lock, { recursive: true });
  }
}

export async function endManagement(file) {
  const state = await readState(file);
  if (state.auto) await schedule(false);
  await rm(file, { force: true });
  return state.current?.source;
}

export async function update(command, services = {}) {
  if (command === 'enable' && !services.schedule && !['darwin', 'win32'].includes(process.platform)) {
    throw new Error('자동 업데이트 예약은 macOS와 Windows에서만 지원해요.');
  }
  return withUpdateLock(async (root, file) => {
    const state = await readState(file);
    const save = async value => {
      await writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    };
    const setSchedule = services.schedule ?? schedule;
    const disable = async () => {
      state.auto = false;
      await save(state);
      await setSchedule(false);
    };
    if (command === 'disable') { await disable(); return '자동 업데이트를 껐어요.'; }
    if (command === 'auto' && !state.auto) return '자동 업데이트가 꺼져 있어요.';
    const api = services.api ?? await client(command === 'auto' ? state.cli : undefined);
    const old = await api.current();
    const managed = old.version && old.version === state.current?.version && samePath(old.source, state.current.source);
    if (command === 'check') {
      const latest = await (services.latest ?? latestRelease)();
      return `설치: ${old.version ?? '없음'} · 최신: ${latest.version} · 자동 업데이트: ${managed && state.auto ? '켜짐' : '꺼짐'}`;
    }
    if (command === 'auto' && (!managed || !old.enabled)) return '관리 중인 활성 설치가 없어 건너뛰었어요.';
    if (old.type && old.type !== 'local') throw new Error('다른 Git 마켓플레이스는 자동으로 바꾸지 않아요.');
    if (old.version && (!old.source || !old.enabled)) throw new Error('기존 설치의 경로와 활성화 상태를 확인해 주세요.');
    if (old.version) {
      const manifest = JSON.parse(await readFile(path.join(old.source, 'plugin/.codex-plugin/plugin.json'), 'utf8'));
      if (manifest.version !== old.version) throw new Error('기존 설치와 원본 버전이 달라요. 기존 설치를 먼저 확인해 주세요.');
    }
    let next;
    if (command === 'rollback') {
      if (!managed || !state.previous) throw new Error('되돌릴 이전 설치가 없어요.');
      next = state.previous;
      const manifest = JSON.parse(await readFile(path.join(next.source, 'plugin/.codex-plugin/plugin.json'), 'utf8'));
      if (manifest.version !== next.version) throw new Error('이전 설치 원본이 바뀌었어요.');
      await disable();
    } else {
      const release = await (services.latest ?? latestRelease)();
      const order = old.version ? compareVersions(release.version, old.version) : 1;
      if (order < 0) throw new Error('설치된 버전이 더 높아 유지했어요.');
      if (!managed || order > 0) {
        const source = await mkdtemp(path.join(root, 'release-'));
        try { await (services.stage ?? stageRelease)(release, source); }
        catch (error) { await rm(source, { recursive: true, force: true }); throw error; }
        next = { source, version: release.version };
      }
    }
    if (next) {
      const backup = await backupConfig(codexHome());
      if (backup) console.log(`config.toml 백업: ${backup}`);
      const previous = command !== 'rollback' && old.version ? { source: old.source, version: old.version } : undefined;
      const auto = Boolean(managed && state.auto);
      const current = command === 'rollback' && state.previousLocal ? undefined : next;
      await switchPackage(api, old, next, () => save({
        current, previous, previousLocal: previous && !managed ? true : undefined,
        auto, cli: auto ? state.cli : undefined,
      }));
      console.log(`v${next.version} 설치 완료. Codex를 다시 열고 설정 › Hooks에서 Novel Harness 훅을 다시 신뢰해 주세요.`);
    }
    if (command === 'enable') {
      await copyUpdater(root);
      const current = await readState(file);
      await save({ ...current, auto: false });
      await setSchedule(true, root);
      await save({ ...current, auto: true, cli: api.cli });
      return '매일 오전 10시에 정식 릴리스를 확인해요.';
    }
    return next ? '설치를 전환했어요.' : '이미 최신 버전이에요.';
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  const [command, flag, home, ...rest] = process.argv.slice(2);
  if (!['check', 'apply', 'enable', 'disable', 'rollback', 'auto'].includes(command) || rest.length ||
      (flag !== undefined && (flag !== '--home' || !home || !path.isAbsolute(home)))) {
    console.error('node scripts/update.mjs check|apply|enable|disable|rollback [--home 절대경로]');
    process.exitCode = 1;
  } else {
    if (home) process.env.CODEX_HOME = home;
    // npm Codex의 /usr/bin/env node 런처도 예약 작업의 Node를 찾을 수 있게 한다.
    if (command === 'auto') process.env.PATH = [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);
    try { console.log(await update(command)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
