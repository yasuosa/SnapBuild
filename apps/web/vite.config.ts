import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: {
      // 隔离 iframe (null origin) 需要跨域拉取本地 /sandbox/ 离线底座脚本
      'Access-Control-Allow-Origin': '*',
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      '/__snap_asset__': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      '/placeholder.svg': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      '/share-assets': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      '/preview': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  optimizeDeps: {
    // esbuild-wasm 通过独立 worker + wasmURL 加载，避免 Vite 预构建破坏路径
    exclude: ['esbuild-wasm'],
  },
});
