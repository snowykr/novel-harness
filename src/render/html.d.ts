/** esbuild `loader: {'.html': 'text'}` / vitest html-text 플러그인: HTML 템플릿을 문자열로 가져온다. */
declare module '*.html' {
  const text: string;
  export default text;
}
