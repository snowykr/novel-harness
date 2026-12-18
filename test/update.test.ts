import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPO_ROOT } from './helpers.js';

function fakeServices() {
  const installed = {
    type: 'local',
    source: undefined as string | undefined,
    version: undefined as string | undefined,
    enabled: false,
  };
  const api = {
    cli: path.resolve('bin/codex'),
    current: vi.fn(async () => ({ ...installed })),
    removeMarket: vi.fn(async () => { installed.source = undefined; }),
    addMarket: vi.fn(async (source: string) => { installed.source = source; }),
    remove: vi.fn(async () => {
      installed.version = undefined;
      installed.enabled = false;
    }),
    install: vi.fn(async (version: string) => {
      installed.version = version;
      installed.enabled = true;
    }),
  };
  const services = {
    api,
    latest: vi.fn(async () => ({ version: '0.9.0' })),
    stage: vi.fn(async ({ version }: { version: string }, source: string) => {
      const dir = path.join(source, 'plugin/.codex-plugin');
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ version }));
    }),
    schedule: vi.fn(async (_enabled: boolean, _root?: string) => {}),
  };
  return { installed, services };
}

let update: (command: string, services: ReturnType<typeof fakeServices>['services']) => Promise<string>;
let home: string;
beforeAll(async () => {
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts/update.mjs')).href;
  ({ update } = await import(url));
});
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'nh-update-'));
  vi.stubEnv('CODEX_HOME', home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function state() {
  return JSON.parse(await readFile(path.join(home, 'novel-harness-updates/state.json'), 'utf8'));
}

describe('정식 릴리스 업데이트', () => {
  it('별칭 경로로 호출해도 명령을 실행한다', async () => {
    const alias = path.join(home, 'alias');
    await symlink(path.join(REPO_ROOT, 'scripts'), alias, 'junction');
    const out = execFileSync(process.execPath, [path.join(alias, 'update.mjs'), 'auto', '--home', home], { encoding: 'utf8' });
    expect(out).toContain('꺼져 있어요');
  });

  it('예약으로 새 버전을 설치하고 되돌리면 이전 원본을 복원하고 예약을 끈다', async () => {
    const { installed, services } = fakeServices();
    await update('enable', services);
    const root = await realpath(path.join(home, 'novel-harness-updates'));
    expect(services.schedule).toHaveBeenCalledWith(true, root);
    const first = { source: installed.source, version: '0.9.0' };
    expect(installed).toMatchObject({ ...first, enabled: true });
    expect(await state()).toMatchObject({ current: first, auto: true });

    services.latest.mockResolvedValue({ version: '0.10.0' });
    await update('auto', services);
    expect(installed.source).not.toBe(first.source);
    expect(installed.version).toBe('0.10.0');
    expect(await state()).toMatchObject({
      current: { source: installed.source, version: '0.10.0' }, previous: first, auto: true,
    });

    await update('rollback', services);
    expect(installed).toMatchObject({ ...first, enabled: true });
    expect(services.schedule).toHaveBeenLastCalledWith(false);
    expect(await state()).toEqual({ current: first, auto: false });
    await update('auto', services);
    expect(services.latest).toHaveBeenCalledTimes(2);
    expect(services.api.install).toHaveBeenCalledTimes(3);
  });

  it.skipIf(process.platform === 'win32')('launchd PATH에 Node가 없어도 npm CLI 런처를 실행한다', async () => {
    const cli = path.join(home, 'codex');
    await writeFile(cli, '#!/usr/bin/env node\nconsole.log(JSON.stringify({ marketplaces: [], installed: [] }));', { mode: 0o755 });
    const root = path.join(home, 'novel-harness-updates');
    await mkdir(root);
    await writeFile(path.join(root, 'state.json'), JSON.stringify({ auto: true, cli }));
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/update.mjs'), 'auto', '--home', home], {
      env: { ...process.env, PATH: home }, encoding: 'utf8',
    });
    expect(out).toContain('건너뛰');
  });

  it('예약이 셸 PATH 없이도 설치에 사용한 CLI를 찾는다', async () => {
    const { services } = fakeServices();
    await update('enable', services);
    expect((await state()).cli).toBe(services.api.cli);
    services.latest.mockResolvedValue({ version: '1.0.0' });
    await update('auto', services);
    expect((await state()).cli).toBe(services.api.cli);
  });

  it('같은 버전 개발판으로 복귀한 뒤 다시 켜면 정식 파일을 설치한다', async () => {
    const { installed, services } = fakeServices();
    const source = path.join(home, 'dev');
    await services.stage({ version: '0.9.0' }, source);
    Object.assign(installed, { source, version: '0.9.0', enabled: true });
    await update('enable', services);
    await update('rollback', services);
    expect(installed.source).toBe(source);
    await update('enable', services);
    expect(installed.source).not.toBe(source);
  });

  it('예약을 끄면 다음 예약 실행에서 설치 조회도 하지 않는다', async () => {
    const { services } = fakeServices();
    await update('enable', services);
    await update('disable', services);
    expect(services.schedule).toHaveBeenLastCalledWith(false);
    services.api.current.mockClear();
    await update('auto', services);
    expect(services.api.current).not.toHaveBeenCalled();
    expect(services.latest).toHaveBeenCalledTimes(1);
  });

  it.each(['비활성화', '같은 버전의 원본 경로 변경'])('%s 후 예약 실행은 설치를 건드리지 않는다', async (change) => {
    const { installed, services } = fakeServices();
    await update('enable', services);
    const saved = await state();
    if (change === '비활성화') installed.enabled = false;
    else installed.source = path.join(home, 'other');
    const before = { ...installed };
    await expect(update('auto', services)).resolves.toContain('건너뛰');
    expect(installed).toEqual(before);
    expect(await state()).toEqual(saved);
    expect(services.latest).toHaveBeenCalledTimes(1);
    expect(services.api.removeMarket).not.toHaveBeenCalled();
  });

  it('최신 릴리스가 설치 버전보다 낮으면 준비 전에 거절한다', async () => {
    const { installed, services } = fakeServices();
    await update('apply', services);
    const before = { ...installed };
    services.latest.mockResolvedValue({ version: '0.8.9' });
    await expect(update('apply', services)).rejects.toThrow('설치된 버전이 더 높아');
    expect(services.stage).toHaveBeenCalledTimes(1);
    expect(services.api.removeMarket).not.toHaveBeenCalled();
    expect(installed).toEqual(before);
  });

  it('부분 설치 후 실패하면 마켓과 설치를 복구하고 같은 릴리스를 다시 적용할 수 있다', async () => {
    const { installed, services } = fakeServices();
    await update('enable', services);
    const before = { ...installed };
    const saved = await state();
    services.latest.mockResolvedValue({ version: '1.0.0' });
    services.api.install.mockImplementationOnce(async (version) => {
      installed.version = version;
      installed.enabled = false;
      throw new Error('설치 중단');
    });
    await expect(update('apply', services)).rejects.toThrow('설치 중단');
    expect(installed).toEqual(before);
    expect(await state()).toEqual(saved);
    await update('apply', services);
    expect(installed).toMatchObject({ version: '1.0.0', enabled: true });
    expect(await state()).toMatchObject({ previous: saved.current, auto: true });
  });

  it('조회 중 동시 실행을 막고 조회가 끝나면 잠금을 푼다', async () => {
    const { services } = fakeServices();
    services.latest.mockImplementationOnce(async () => {
      await expect(update('disable', services)).rejects.toMatchObject({ code: 'EEXIST' });
      expect(services.schedule).not.toHaveBeenCalled();
      return { version: '0.9.0' };
    });
    await update('check', services);
    await update('disable', services);
    expect(services.schedule).toHaveBeenCalledExactlyOnceWith(false);
  });
});
