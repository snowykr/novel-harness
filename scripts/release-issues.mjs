import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function api(path, fields) {
  const args = ['api', `repos/${process.env.GITHUB_REPOSITORY}/${path}`];
  if (fields) {
    args.push('--method', path.endsWith('/comments') ? 'POST' : 'PATCH');
    for (const [key, value] of Object.entries(fields)) args.push('-f', `${key}=${value}`);
  }
  const pages = path.endsWith('?per_page=100');
  if (pages) args.push('--paginate', '--slurp');
  const data = JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  return pages ? data.flat() : data;
}

function versionOf(input) {
  const match = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(input);
  if (!match) throw new Error(`Invalid release version: ${input}`);
  return match[1];
}

function manifest(run, ref, version) {
  const path = `releases/${version}.json`;
  if (!run('ls-tree', '--name-only', ref, '--', path)) return [];
  const data = JSON.parse(run('show', `${ref}:${path}`));
  if (!Array.isArray(data?.issues) || Object.keys(data).length !== 1 ||
      data.issues.some(n => !Number.isSafeInteger(n) || n <= 0)) {
    throw new Error(`Invalid issue manifest: ${ref}:${path}`);
  }
  return [...new Set(data.issues)];
}

function targets(env, run, request) {
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main' && !env.VERSION) {
    const files = /^0{40}$/.test(env.BEFORE)
      ? run('ls-tree', '-r', '--name-only', 'HEAD', '--', 'releases/')
      : run('diff', '--no-renames', '--diff-filter=AM', '--name-only', env.BEFORE, 'HEAD', '--', 'releases/');
    return files.split('\n').flatMap(file => {
      const match = /^releases\/([0-9.]+)\.json$/.exec(file);
      if (!match) return [];
      const version = versionOf(match[1]);
      return [{ version, issues: manifest(run, 'HEAD', version) }];
    });
  }

  const version = versionOf(env.VERSION);
  const tag = `v${version}`;
  const ref = `refs/tags/${tag}`;
  const fromTag = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === ref;
  if (!fromTag && env.GITHUB_REF !== 'refs/heads/main') throw new Error('Dispatch from main only');
  const release = request('releases?per_page=100').find(r =>
    r.tag_name === tag && !r.draft && !r.prerelease && r.published_at);
  if (!release) {
    if (fromTag && env.DRY_RUN !== 'true') throw new Error(`${tag} is not published`);
    return [{ version, issues: manifest(run, 'HEAD', version) }];
  }
  // 태그의 코드는 실행하지 않고, main에 들어간 커밋의 명세만 읽는다.
  run('merge-base', '--is-ancestor', ref, 'HEAD');
  return [{ version, issues: manifest(run, ref, version), release }];
}

export function reconcile(env, run = git, request = api) {
  const dryRun = env.DRY_RUN === 'true';
  if (!dryRun && env.GITHUB_ACTIONS !== 'true') throw new Error('Writes require GitHub Actions');
  for (const { version, issues, release } of targets(env, run, request)) {
    console.log(`v${version}: ${issues.length} issues`);
    for (const number of issues) {
      const path = `issues/${number}`;
      const issue = request(path);
      if (issue.pull_request || issue.state !== 'open' || issue.labels.some(l => l.name === 'release-hold')) continue;
      const comments = request(`${path}/comments?per_page=100`);
      const marker = phase => `<!-- novel-harness:${version}:${number}:${phase} -->`;
      const sent = phase => comments.some(c => c.user?.login === 'github-actions[bot]' && c.body.includes(marker(phase)));
      const phase = release ? 'released' : 'main';
      if (!sent(phase) && (release || !sent('released'))) {
        const text = release
          ? `[v${version}](${release.html_url})에 반영되어 이 이슈를 종료합니다.`
          : `변경 사항이 \`main\`에 반영되었습니다. v${version} 릴리스가 공개될 때까지 이 이슈를 열어 둡니다.`;
        const body = `${text}\n\n${marker(phase)}`;
        console.log(`#${number}: ${body}`);
        if (!dryRun) request(`${path}/comments`, { body });
      }
      if (release) {
        console.log(`#${number}: close as completed`);
        if (!dryRun) request(path, { state: 'closed', state_reason: 'completed' });
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) reconcile(process.env);
