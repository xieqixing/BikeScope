import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发时把 /api 同源代理到后端服务，避免前端写死端口与跨域配置。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
});
