declare const __NH_VERSION__: string | undefined;

/** 빌드 때 esbuild define으로 package.json 버전이 들어간다. 테스트·타입 검사에서는 dev 표시. */
export const NH_VERSION: string = typeof __NH_VERSION__ === 'string' ? __NH_VERSION__ : '0.0.0-dev';
