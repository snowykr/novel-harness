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
  },
});
