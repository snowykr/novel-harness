// esbuild로 core를 plugin/dist/nh.mjs 한 파일로 묶는다(런타임 의존은 node: 내장 모듈뿐).
import { build } from 'esbuild';
import { readFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const outfile = path.join(root, 'plugin', 'dist', 'nh.mjs');

await build({
  entryPoints: [path.join(root, 'src', 'cli.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'warning',
  define: { __NH_VERSION__: JSON.stringify(pkg.version) },
  // 렌더러 HTML 템플릿(src/render/*.template.html)과 작품 폴더 규칙(plugin/templates/AGENTS.md)을 문자열로 가져온다.
  loader: { '.html': 'text', '.md': 'text' },
  banner: {
    // 번들 안의 CommonJS 의존성이 require를 쓸 수 있게 한다.
    js: "import { createRequire as __nhCreateRequire } from 'node:module';\nconst require = __nhCreateRequire(import.meta.url);",
  },
});
await chmod(outfile, 0o644);
console.log(`built ${path.relative(root, outfile)} (v${pkg.version})`);
