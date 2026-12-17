import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      // esbuild `loader: {'.html': 'text', '.md': 'text'}`와 같게: 렌더러 HTML 템플릿·작품 폴더 규칙(AGENTS.md)을 문자열 모듈로 가져온다.
      name: 'nh-html-text',
      enforce: 'pre',
      transform(code, id) {
        const file = id.split('?')[0]!;
        if (!file.endsWith('.template.html') && !file.endsWith('/templates/AGENTS.md')) return null;
        return { code: `export default ${JSON.stringify(code)};`, map: null };
      },
    },
  ],
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // git commit은 끝난 뒤 `git maintenance run --auto --detach`를 띄워 .git/objects에 잠금 파일을 쓴다.
    // 테스트가 임시 폴더를 바로 지우면 그 프로세스와 겹쳐 ENOTEMPTY가 난다. 테스트에서만 자동 유지보수를 끈다.
    env: { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0' },
  },
});
