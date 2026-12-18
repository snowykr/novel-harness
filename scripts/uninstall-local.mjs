#!/usr/bin/env node
// install-local.mjs로 설치한 novel-harness를 Codex에서 제거한다. 작품 폴더(.nh/ 포함)는 건드리지 않는다.
//
//   node scripts/uninstall-local.mjs [--codex <codex 경로>] [--keep-marketplace]
import {
  MARKETPLACE, PLUGIN_ID, REPO_ROOT, assertPluginCommands, backupConfig, codexHome, findCodex, log, missingLines, parseFlags, runCodex,
  runCodexJson, samePath,
} from './lib/codex-cli.mjs';

import { endManagement, withUpdateLock } from './update.mjs';

const flags = parseFlags(process.argv.slice(2));

async function main(_, file) {
  const codex = await findCodex(typeof flags.get('codex') === 'string' ? flags.get('codex') : undefined);
  const home = codexHome();
  const version = (await runCodex(codex, ['--version'])).stdout.trim();
  log(`Codex: ${codex} (${version})`);
  log(`CODEX_HOME: ${home}`);
  await assertPluginCommands(codex, version);
  const backup = await backupConfig(home);
  if (backup) log(`config.toml 백업: ${backup}`);

  const managed = await endManagement(file);
  const list = await runCodexJson(codex, ['plugin', 'list']);
  if ((list.installed ?? []).some((p) => p.pluginId === PLUGIN_ID)) {
    await runCodex(codex, ['plugin', 'remove', PLUGIN_ID]);
    log('플러그인을 제거했어요.');
  } else log('설치된 플러그인이 없어요.');

  if (!flags.has('keep-marketplace')) {
    const ms = await runCodexJson(codex, ['plugin', 'marketplace', 'list']);
    const m = (ms.marketplaces ?? []).find((x) => x.name === MARKETPLACE);
    if (m && [REPO_ROOT, managed].some(root => samePath(m.marketplaceSource?.source ?? m.root, root))) {
      await runCodex(codex, ['plugin', 'marketplace', 'remove', MARKETPLACE]);
      log('마켓플레이스를 제거했어요.');
    } else if (m) log(`'${MARKETPLACE}' 마켓플레이스가 다른 위치(${m.root})를 가리켜 그대로 뒀어요.`);
  }

  // 우리 항목([marketplaces.novel-harness], [plugins."novel-harness@…"]) 말고 사라진 줄이 있으면 알린다.
  const lost = (await missingLines(backup, home)).filter((l) => !/novel-harness/.test(l) && !/^(source_type|source|enabled)\s*=/.test(l));
  if (lost.length > 0) {
    log(`경고: 백업에 있던 설정 ${lost.length}줄이 없어졌어요. 백업(${backup})과 비교해 주세요.`);
    return 1;
  }
  log('완료. 작품 폴더는 그대로예요.');
  return 0;
}

withUpdateLock(main).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`제거 실패: ${err.message}\n`);
    process.exitCode = 1;
  },
);
