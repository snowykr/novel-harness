import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanSources } from '../src/core/sources.js';
import { initWorkspace, type Workspace } from '../src/core/workspace.js';
import { detectProtectedWrite, dialectsFor, looksLikeWindowsShell, shellWriteTargets, splitShell } from '../src/hooks/guard.js';
import { copyFixture, makeTmp, rmTmp } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmTmp(dirs.pop()!);
});

async function plainWorkspace(): Promise<Workspace> {
  const dir = await copyFixture();
  dirs.push(dir);
  const ws = (await initWorkspace(dir, { mode: 'local-plain', title: '달의 성' })).workspace;
  await scanSources(ws);
  return ws;
}

/** Windows 문법으로 읽은 쓰기 대상. 비교하기 쉽게 구분자를 '/'로 맞춘다. */
function win(command: string): string[] {
  return shellWriteTargets(command, ['windows']).paths.map((p) => p.replace(/\\/g, '/'));
}

describe('Windows 셸(PowerShell·cmd) 쓰기 대상', () => {
  it('백슬래시를 지우지 않고 경로 구분자로 둔다. 백틱이 이스케이프다', () => {
    expect(splitShell('Set-Content -Path 원고\\3화.md -Value "a`"b"', 'windows')[0]!.words).toEqual(['Set-Content', '-Path', '원고\\3화.md', '-Value', 'a"b']);
    expect(splitShell("Remove-Item 'C:\\작품\\원고\\it''s.md'", 'windows')[0]!.words).toEqual(['Remove-Item', "C:\\작품\\원고\\it's.md"]);
    expect(splitShell('Get-Item x; del 원고\\a.md && echo ok | Out-File 설정집\\b.md', 'windows').map((s) => s.words[0])).toEqual(['Get-Item', 'del', 'echo', 'Out-File']);
  });

  it('PowerShell 명령·별칭의 -Path/-LiteralPath/-Destination/-FilePath와 위치 인자를 쓰기 대상으로 본다', () => {
    expect(win('Set-Content -Path 원고\\3화.md -Value x')).toEqual(['원고/3화.md']);
    expect(win('Set-Content -LiteralPath:원고\\3화.md -Encoding utf8 -Value x')).toEqual(['원고/3화.md']);
    expect(win('"x" | Out-File -FilePath 원고\\3화.md -Encoding utf8')).toEqual(['원고/3화.md']);
    expect(win('Add-Content 설정집\\인물.md "한 줄"')).toContain('설정집/인물.md');
    expect(win('Remove-Item -Recurse -Force .nh')).toEqual(['.nh']);
    expect(win('Move-Item 원고\\1화.md 원고\\01화.md')).toEqual(['원고/1화.md', '원고/01화.md']);
    expect(win('Copy-Item 원고\\1화.md -Destination 줄거리\\사본.md')).toEqual(['줄거리/사본.md']);
    expect(win('Copy-Item -Path C:\\tmp\\a.md 원고\\a.md')).toEqual(['원고/a.md']);
    expect(win('Copy-Item 원고\\1화.md C:\\tmp\\copy.md')).toEqual(['C:/tmp/copy.md']);
    expect(win('ni 원고\\새 화.md')).toContain('원고/새');
    expect(win('ni -Path 원고 -Name 새화.md -ItemType File')).toEqual(expect.arrayContaining(['원고', '원고/새화.md']));
    expect(win('REMOVE-ITEM 원고\\a.md')).toEqual(['원고/a.md']);
  });

  it('cmd 명령(del·copy·move·md·rd)과 리다이렉트를 본다. 스위치와 nul은 대상이 아니다', () => {
    expect(win('del /q 원고\\a.md')).toEqual(['원고/a.md']);
    expect(win('copy C:\\tmp\\a.md 원고\\a.md')).toEqual(['원고/a.md']);
    expect(win('move 원고\\a.md C:\\tmp\\a.md')).toEqual(['원고/a.md', 'C:/tmp/a.md']);
    expect(win('echo x > 원고\\a.md')).toEqual(['원고/a.md']);
    expect(win('echo x >> "설정집\\세계 규칙\\달빛.md"')).toEqual(['설정집/세계 규칙/달빛.md']);
    expect(win('type 원고\\1화.md > nul 2>&1')).toEqual([]);
    expect(win('Get-Content 원고\\1화.md *> $null')).toEqual([]);
    expect(win('type 원고\\1화.md | findstr 서하')).toEqual([]);
    expect(win('Get-Content 원고\\1화.md | Select-String 서하')).toEqual([]);
  });

  it('powershell -Command·-EncodedCommand와 cmd /c 안의 스크립트, Set-Location을 따라간다', () => {
    expect(win('powershell -NoProfile -Command "Remove-Item 원고\\a.md"')).toEqual(['원고/a.md']);
    expect(win('cmd /c del 원고\\a.md')).toEqual(['원고/a.md']);
    const encoded = Buffer.from('Set-Content 원고\\b.md x', 'utf16le').toString('base64');
    expect(win(`pwsh -EncodedCommand ${encoded}`)).toContain('원고/b.md');
    expect(win('Set-Location 원고; Remove-Item 1화.md')).toEqual(['원고/1화.md']);
    expect(win('cd /d 설정집 & del 인물.md')).toEqual(['설정집/인물.md']);
    expect(win('Get-ChildItem 원고 | ForEach-Object { Remove-Item 원고\\$_ }')).toContain('원고/$_');
    expect(shellWriteTargets("[IO.File]::WriteAllText('원고\\a.md', 'x')", ['windows']).opaque).toBe(true);
  });

  it('문법 고르기: Windows 호스트는 두 문법을, 그 밖에서는 PowerShell처럼 보일 때만 Windows 문법을 더한다', () => {
    expect(dialectsFor('echo x > a', 'win32')).toEqual(['windows', 'posix']);
    expect(dialectsFor('echo x > a', 'darwin')).toEqual(['posix']);
    expect(dialectsFor('Set-Content -Path a -Value b', 'darwin')).toEqual(['posix', 'windows']);
    expect(looksLikeWindowsShell('pwsh -c "ls"')).toBe(true);
    expect(looksLikeWindowsShell('cat a.md')).toBe(false);
  });

  it('도구 호출 전체에서 PowerShell 쓰기를 거부한다(이 호스트에서도)', async () => {
    const ws = await plainWorkspace();
    const hit = (toolInput: unknown, cwd = ws.root) => detectProtectedWrite({ toolName: 'shell', toolInput, cwd });
    expect(await hit({ command: ['powershell.exe', '-NoProfile', '-Command', 'Set-Content -Path 원고\\3화.md -Value x'] })).toMatchObject({ dir: '원고', rel: '원고/3화.md' });
    expect(await hit({ command: ['cmd.exe', '/c', 'del 설정집\\인물\\이서하.md'] })).toMatchObject({ dir: '설정집' });
    expect(await hit({ command: 'pwsh -Command "Remove-Item -LiteralPath .NH\\questions.json"' })).toMatchObject({ dir: '.nh' });
    expect(await hit({ command: 'Copy-Item 원고\\1화.md -Destination 줄거리\\사본.md' })).toMatchObject({ dir: '줄거리' });
    expect(await hit({ command: 'Get-Content 원고\\1화.md | Select-String 서하' })).toBeNull();
    const outside = await makeTmp('밖');
    dirs.push(outside);
    expect(await hit({ command: ['pwsh', '-Command', `Set-Location '${ws.root}'; Remove-Item 원고\\1화.md`] }, outside)).toMatchObject({ dir: '원고', rel: '원고/1화.md' });
    expect(await hit({ command: ['pwsh', '-Command', 'Remove-Item 원고\\1화.md'], workdir: ws.root }, outside)).toMatchObject({ dir: '원고' });
    expect(await hit({ command: ['pwsh', '-Command', 'Remove-Item 원고\\1화.md'] }, outside)).toBeNull();
  });

  it('이 호스트의 기본 문법으로 Windows 경로가 든 큰따옴표 인자를 잃지 않는다', async () => {
    const ws = await plainWorkspace();
    const outside = await makeTmp('밖');
    dirs.push(outside);
    const target = path.join(ws.root, '설정집', '새 문서.md');
    expect(await detectProtectedWrite({ toolName: 'Bash', toolInput: { command: `touch "${target}"` }, cwd: outside })).toMatchObject({ dir: '설정집' });
    if (process.platform === 'win32') {
      expect(await detectProtectedWrite({ toolName: 'shell', toolInput: { command: `echo x > ${path.join('원고', 'a.md')}` }, cwd: ws.root })).toMatchObject({ dir: '원고' });
    }
  });
});
