#!/usr/bin/env node
// novel-harness를 로컬 마켓플레이스로 Codex(앱·CLI 공통 CODEX_HOME)에 설치·활성화한다. 여러 번 실행해도 된다.
//
//   node scripts/install-local.mjs [--codex <codex 경로>] [--skip-build] [--dry-run]
//
// 하는 일: 빌드 → 배포물 확인 → $CODEX_HOME/config.toml 백업 → `codex plugin marketplace add <repo>`
//          → `codex plugin add novel-harness@novel-harness`(캐시 갱신 겸) → 설치·활성 확인 → 다른 설정이 사라지지 않았는지 확인.
// config.toml을 직접 고치지 않는다. 테스트는 CODEX_HOME=<임시 폴더>로 한다.
import { execFile } from 'node:child_process';
import { access, chmod, constants, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  MARKETPLACE, PLUGIN_ID, REPO_ROOT, assertPluginCommands, backupConfig, codexHome, findCodex, log, missingLines, parseFlags, runCodex,
  runCodexJson, samePath,
} from './lib/codex-cli.mjs';

import { endManagement, withUpdateLock } from './update.mjs';

const flags = parseFlags(process.argv.slice(2));
const pluginDir = path.join(REPO_ROOT, 'plugin');

function build() {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build.mjs')], { cwd: REPO_ROOT, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(new Error(`빌드 실패: ${(stderr || stdout).trim()}`));
      else resolve(stdout.trim());
    });
  });
}

async function checkPackage() {
  const manifest = JSON.parse(await readFile(path.join(pluginDir, '.codex-plugin/plugin.json'), 'utf8'));
  const { logo, logoDark, composerIcon, composerIconDark, screenshots } = manifest.interface;
  const must = [
    '.codex-plugin/plugin.json',
    '.mcp.json',
    'hooks/hooks.json',
    ...new Set([logo, logoDark, composerIcon, composerIconDark, ...screenshots]),
    'bin/nh',
    'bin/nh.cmd',
    'dist/nh.mjs',
  ];
  for (const rel of must) {
    try {
      await access(path.join(pluginDir, rel), constants.F_OK);
    } catch {
      throw new Error(`배포물에 ${rel}이(가) 없어요.`);
    }
  }
  const market = JSON.parse(await readFile(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  if (manifest.name !== 'novel-harness' || market.name !== MARKETPLACE) throw new Error('플러그인·마켓플레이스 이름이 예상과 달라요.');
  const launcher = path.join(pluginDir, 'bin', 'nh');
  if ((await readFile(launcher, 'utf8')).includes('\r')) throw new Error('bin/nh에 CRLF가 있어요(LF여야 해요).');
  const cmd = await readFile(path.join(pluginDir, 'bin', 'nh.cmd'));
  if (cmd.some((b) => b > 0x7f)) throw new Error('bin/nh.cmd에 ASCII가 아닌 글자가 있어요.');
  if (cmd.toString('latin1').replace(/\r\n/g, '').includes('\n')) throw new Error('bin/nh.cmd 줄 끝이 CRLF가 아니에요.');
  if (process.platform !== 'win32') {
    const mode = (await stat(launcher)).mode;
    if ((mode & 0o111) === 0) await chmod(launcher, 0o755);
  }
  const skills = (await readdir(path.join(pluginDir, 'skills'))).filter((n) => n.startsWith('novel-'));
  for (const s of skills) await access(path.join(pluginDir, 'skills', s, 'SKILL.md'), constants.F_OK);
  return { version: manifest.version, skills: skills.length };
}

async function main() {
  const dry = flags.has('dry-run');
  const codex = await findCodex(typeof flags.get('codex') === 'string' ? flags.get('codex') : undefined);
  const home = codexHome();
  const version = (await runCodex(codex, ['--version'])).stdout.trim();
  log(`Codex: ${codex} (${version})`);
  log(`CODEX_HOME: ${home}`);
  await assertPluginCommands(codex, version);
  log('플러그인 명령 지원 확인');

  if (!flags.has('skip-build')) log(await build());
  const pkg = await checkPackage();
  log(`플러그인 novel-harness ${pkg.version} · 스킬 ${pkg.skills}개 확인`);
  if (dry) {
    log('(dry-run) 여기서 멈춰요. 설정은 바꾸지 않았어요.');
    return 0;
  }

  return withUpdateLock((_, file) => install(codex, home, file));
}

async function install(codex, home, file) {
  const backup = await backupConfig(home);
  await endManagement(file);
  log(backup ? `config.toml 백업: ${backup}` : 'config.toml이 아직 없어요(새로 만들어져요).');

  const before = await runCodexJson(codex, ['plugin', 'marketplace', 'list']);
  const existing = (before.marketplaces ?? []).find((m) => m.name === MARKETPLACE);
  const sameRoot = existing && samePath(existing.marketplaceSource?.source ?? existing.root, REPO_ROOT);
  if (existing && !sameRoot) {
    log(`다른 위치의 '${MARKETPLACE}' 마켓플레이스(${existing.root})를 이 저장소로 바꿔요.`);
    await runCodex(codex, ['plugin', 'remove', PLUGIN_ID], { allowFail: true });
    await runCodex(codex, ['plugin', 'marketplace', 'remove', MARKETPLACE]);
  }
  if (!sameRoot) {
    await runCodex(codex, ['plugin', 'marketplace', 'add', REPO_ROOT]);
    log(`마켓플레이스 추가: ${REPO_ROOT}`);
  } else {
    log('마켓플레이스는 이미 이 저장소를 가리켜요.');
  }

  // 같은 버전이어도 add가 캐시를 다시 복사한다(빌드 결과 반영).
  const added = await runCodexJson(codex, ['plugin', 'add', PLUGIN_ID]);
  log(`설치: ${added.installedPath ?? '(경로 정보 없음)'}`);

  const list = await runCodexJson(codex, ['plugin', 'list']);
  const entry = (list.installed ?? []).find((p) => p.pluginId === PLUGIN_ID);
  if (!entry?.installed || !entry?.enabled) throw new Error('설치 뒤 플러그인이 installed·enabled 상태가 아니에요.');
  log(`상태: installed, enabled (v${entry.version})`);

  const oldRoot = existing?.marketplaceSource?.source ?? existing?.root;
  const lost = (await missingLines(backup, home)).filter(line => {
    if (!oldRoot || sameRoot) return true;
    return line !== `source = ${JSON.stringify(oldRoot)}` && line !== `source = '${oldRoot}'`;
  });
  if (lost.length > 0) {
    log(`경고: 백업에 있던 설정 ${lost.length}줄이 지금 config.toml에 없어요. 백업(${backup})과 비교해 주세요:`);
    for (const l of lost.slice(0, 20)) log(`  - ${l}`);
    return 1;
  }
  log('다른 설정은 그대로예요.');
  log('');
  log('다음 단계: Codex 앱을 완전히 종료했다가 다시 열고, 입력창의 "Review hooks"(또는 설정 > Hooks)에서 novel-harness 훅을 신뢰해 주세요.');
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`설치 실패: ${err.message}\n`);
    process.exitCode = 1;
  },
);
