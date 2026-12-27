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
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('/node_modules/')) {
            if (
              normalized.includes('/node_modules/react/') ||
              normalized.includes('/node_modules/react-dom/') ||
              normalized.includes('/node_modules/scheduler/') ||
              normalized.includes('/node_modules/zustand/')
            ) {
              return 'vendor-react';
            }
            if (normalized.includes('/node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
            if (normalized.includes('/node_modules/highlight.js/')) {
              return 'vendor-highlight';
            }
            if (
              normalized.includes('/node_modules/acorn/') ||
              normalized.includes('/node_modules/esbuild-wasm/')
            ) {
              return 'vendor-sandbox-compiler';
            }
          }
          if (normalized.endsWith('/components/preview/cjkFontManifest.ts')) {
            return 'sandbox-cjk-manifest';
          }
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    // esbuild-wasm 通过独立 worker + wasmURL 加载，避免 Vite 预构建破坏路径
    exclude: ['esbuild-wasm'],
  },
});
