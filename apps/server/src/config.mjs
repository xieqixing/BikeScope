/** Server configuration. Secrets never leave this module and never reach the browser. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..', '..');
export const PROCESSED = path.join(ROOT, 'data', 'processed');
export const RESULTS = path.join(ROOT, 'v2-results');
export const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');

export const serverConfig = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '127.0.0.1'
};

export function deepseekConfig() {
  return {
    apiKey: process.env.DEEPSEEK_API_KEY || '',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    endpoint: process.env.DEEPSEEK_ENDPOINT || 'https://api.deepseek.com/chat/completions',
    timeoutMs: Number(process.env.DEEPSEEK_TIMEOUT_MS || 20000)
  };
}
