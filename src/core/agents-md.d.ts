/** esbuild `loader: {'.md': 'text'}` / vitest 플러그인: 작품 폴더 규칙 템플릿(plugin/templates/AGENTS.md)을 문자열로 가져온다. */
declare module '*/AGENTS.md' {
  const text: string;
  export default text;
}
