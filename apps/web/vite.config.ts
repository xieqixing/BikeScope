import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The root .env is the single source of truth for PORT / HOST. Only these two
// non-secret values are used here; nothing is injected into browser bundles.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ROOT, '');
  const configuredHost = env.HOST || '127.0.0.1';
  const bindAll = ['0.0.0.0', '::', '[::]'].includes(configuredHost);
  const proxyHost = bindAll ? '127.0.0.1' : configuredHost;
  const proxyPort = Number(env.PORT) > 0 && Number(env.PORT) <= 65535 ? Number(env.PORT) : 8787;

  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        '/api': {
          target: `http://${proxyHost}:${proxyPort}`,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: 'dist',
    },
  };
});
