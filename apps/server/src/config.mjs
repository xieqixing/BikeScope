/** Server configuration. Secrets never leave this module and never reach the browser. */
import { fileURLToPath } from 'node:url';
import { loadEnv, PROJECT_ROOT } from './env.mjs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Load the root .env once at startup. Shell/CI environment variables take precedence.
export const ENV_FILES = loadEnv();

export const ROOT = PROJECT_ROOT;
export const PROCESSED = path.join(ROOT, 'data', 'processed');
export const RESULTS = path.join(ROOT, 'v2-results');
export const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');

export const DEFAULT_ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const AGENT_QUERY_LIMIT = 200;
export const REQUEST_BODY_LIMIT = 65536;

function intInRange(raw, fallback, min, max, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.warn(`[config] ${label} 取值非法，已回退为 ${fallback}`);
    return fallback;
  }
  return n;
}

function safeEndpoint(raw) {
  const value = String(raw || DEFAULT_ENDPOINT).trim();
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return value;
  } catch { /* fall through */ }
  console.warn('[config] DEEPSEEK_ENDPOINT 必须是 http/https URL，已回退为官方端点');
  return DEFAULT_ENDPOINT;
}

export const serverConfig = {
  port: intInRange(process.env.PORT, 8787, 1, 65535, 'PORT'),
  host: String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1'
};

export function deepseekConfig() {
  return {
    apiKey: process.env.DEEPSEEK_API_KEY || '',
    model: String(process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim() || 'deepseek-chat',
    endpoint: safeEndpoint(process.env.DEEPSEEK_ENDPOINT),
    timeoutMs: intInRange(process.env.DEEPSEEK_TIMEOUT_MS, 20000, 1000, 120000, 'DEEPSEEK_TIMEOUT_MS')
  };
}
