import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers.js';

type Config = { name: string; file?: string; plist?: string; create?: string[]; remove?: string[] };
let scheduleConfig: (platform: string, userHome: string, home: string, node: string, root: string) => Config;
let isScheduled: (platform: string, name: string, listing: string) => boolean;
beforeAll(async () => {
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts/lib/update-schedule.mjs')).href;
  ({ scheduleConfig, isScheduled } = await import(url));
});

describe('자동 업데이트 예약 구성', () => {
  it('launchd는 사용자 LaunchAgents에 매일 실행할 인수를 개별 XML 문자열로 넣는다', () => {
    const user = '/Users/홍 길동';
    const config = scheduleConfig('darwin', user, `${user}/집필 & <자료>`, '/Node JS/node', '/내 소설');
    expect(config.file).toBe(`${user}/Library/LaunchAgents/${config.name}.plist`);
    expect(config.plist).toContain(`<key>Label</key><string>${config.name}</string>`);
    expect(config.plist?.match(/<string>.*?<\/string>/g)?.slice(1)).toEqual([
      '<string>/Node JS/node</string>',
      '<string>/내 소설/scripts/update.mjs</string>',
      '<string>auto</string>',
      '<string>--home</string>',
      '<string>/Users/홍 길동/집필 &amp; &lt;자료&gt;</string>',
    ]);
    expect(config.plist).toContain('<key>StartCalendarInterval</key>');
    expect(config.plist).toContain('<key>Hour</key><integer>10</integer>');
    expect(config.plist).toContain('<key>Minute</key><integer>0</integer>');
    expect(isScheduled('darwin', config.name, `PID\tStatus\tLabel\n-\t0\t${config.name}\n`)).toBe(true);
    expect(isScheduled('darwin', config.name, `-\t0\tother.${config.name}\n`)).toBe(false);
  });

  it('schtasks는 현재 사용자 권한으로 같은 작업을 덮어쓰고 경로를 인용한다', () => {
    const user = 'C:\\Users\\홍 길동';
    const config = scheduleConfig('win32', user, `${user}\\코덱스 홈`, 'C:\\Program Files\\node.exe', 'D:\\내 소설');
    expect(config.create).toEqual([
      '/Create', '/TN', config.name, '/SC', 'DAILY', '/ST', '10:00', '/IT', '/RL', 'LIMITED', '/TR',
      '"C:\\Program Files\\node.exe" "D:\\내 소설\\scripts\\update.mjs" auto --home "C:\\Users\\홍 길동\\코덱스 홈"', '/F',
    ]);
    expect(config.remove).toEqual(['/Delete', '/TN', config.name, '/F']);
    expect(isScheduled('win32', config.name, `"\\${config.name}","내일","준비"\r\n`)).toBe(true);
    expect(isScheduled('win32', config.name, `"\\${config.name}2","내일","준비"\r\n`)).toBe(false);
  });

  it('Windows 작업 이름은 실행 경로와 대소문자에 무관하고 사용자·CODEX_HOME별로 분리한다', () => {
    const name = (user: string, home: string, root: string) => scheduleConfig('win32', user, home, 'C:\\node.exe', root).name;
    const original = name('C:\\User', 'D:\\Home', 'D:\\old');
    expect(name('C:\\user', 'D:\\home', 'D:\\new')).toBe(original);
    expect(name('C:\\Other', 'D:\\Home', 'D:\\old')).not.toBe(original);
    expect(name('C:\\User', 'D:\\Other', 'D:\\old')).not.toBe(original);
  });
});
