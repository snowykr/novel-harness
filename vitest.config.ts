import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      // esbuild `loader: {'.html': 'text'}`와 같게: 렌더러 HTML 템플릿을 문자열 모듈로 가져온다.
      name: 'nh-html-text',
      enforce: 'pre',
      transform(code, id) {
        if (!id.split('?')[0]!.endsWith('.template.html')) return null;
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
