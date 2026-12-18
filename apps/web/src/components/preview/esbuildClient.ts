import * as esbuild from 'esbuild-wasm';

let initPromise: Promise<typeof esbuild> | null = null;

/**
 * 模块级单例锁初始化 esbuild-wasm，防止 React StrictMode 二次挂载触发重复初始化错误。
 * 初始化失败时自动释放锁，允许用户点击重试再次初始化。
 */
export function getEsbuild(): Promise<typeof esbuild> {
  if (!initPromise) {
    initPromise = esbuild
      .initialize({
        wasmURL: '/sandbox/esbuild.wasm',
        worker: true,
      })
      .then(() => esbuild)
      .catch((err: unknown) => {
        if (err instanceof Error && err.message.includes('more than once')) {
          return esbuild;
        }
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}
