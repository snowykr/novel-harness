import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { codexHome, REPO_ROOT } from './codex-cli.mjs';

const run = promisify(execFile);

function xml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// Windows 경로에는 큰따옴표가 없지만 끝의 역슬래시는 닫는 따옴표 앞에서 두 배로 쓴다.
function quoteWindows(value) {
  return `"${value.replace(/\\+$/, '$&$&')}"`;
}

export function scheduleConfig(platform, userHome, home, node, root) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const identity = `${userHome}\0${home}`;
  const suffix = createHash('sha256').update(windows ? identity.toLowerCase() : identity).digest('hex').slice(0, 20);
  const name = `io.github.snowykr.novel-harness.update.${suffix}`;
  const script = paths.join(root, 'scripts', 'update.mjs');
  if (windows) {
    const command = `${quoteWindows(node)} ${quoteWindows(script)} auto --home ${quoteWindows(home)}`;
    return {
      name,
      create: ['/Create', '/TN', name, '/SC', 'DAILY', '/ST', '10:00', '/IT', '/RL', 'LIMITED', '/TR', command, '/F'],
      remove: ['/Delete', '/TN', name, '/F'],
    };
  }
  if (platform !== 'darwin') throw new Error('자동 업데이트 예약은 macOS와 Windows에서만 지원해요.');
  const args = [node, script, 'auto', '--home', home].map((arg) => `    <string>${xml(arg)}</string>`).join('\n');
  return {
    name,
    file: paths.join(userHome, 'Library', 'LaunchAgents', `${name}.plist`),
    plist: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${name}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>10</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
</dict>
</plist>
`,
  };
}

export function isScheduled(platform, name, listing) {
  return listing.split(/\r?\n/).some((line) =>
    platform === 'win32' ? line.startsWith(`"\\${name}",`) : line.trim().split(/\s+/)[2] === name,
  );
}

export async function schedule(enable, root = REPO_ROOT) {
  if (!enable && !['darwin', 'win32'].includes(process.platform)) return;
  const config = scheduleConfig(process.platform, os.homedir(), codexHome(), process.execPath, root);
  if (process.platform === 'win32') {
    const options = { windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
    if (enable) {
      await run('schtasks.exe', config.create, options);
    } else {
      // 지역화된 오류 문자열에 의존하지 않고 목록에서 정확한 작업 이름을 확인한다.
      const { stdout } = await run('schtasks.exe', ['/Query', '/FO', 'CSV', '/NH'], options);
      if (isScheduled('win32', config.name, stdout)) {
        await run('schtasks.exe', config.remove, options);
      }
    }
    return;
  }

  const domain = `gui/${process.getuid()}`;
  const { stdout } = await run('/bin/launchctl', ['list']);
  if (isScheduled('darwin', config.name, stdout)) {
    await run('/bin/launchctl', ['bootout', `${domain}/${config.name}`]);
  }
  if (!enable) {
    await rm(config.file, { force: true });
    return;
  }
  await mkdir(path.dirname(config.file), { recursive: true });
  await writeFile(config.file, config.plist, { mode: 0o600 });
  await run('/bin/launchctl', ['bootstrap', domain, config.file]);
}
