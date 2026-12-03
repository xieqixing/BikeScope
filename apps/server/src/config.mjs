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
export const AGENT_QUERY_LIMIT = 500;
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

function floatInRange(raw, fallback, min, max, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    console.warn(`[config] ${label} 取值非法，已回退为 ${fallback}`);
    return fallback;
  }
  return n;
}

/**
 * A six-section report from a reasoning model routinely takes 20–60 s, sometimes
 * longer under load. A short timeout would always fall back to the rule engine,
 * so values below 60 s are raised instead of being honoured silently.
 */
function safeTimeout(raw) {
  const value = intInRange(raw, 120000, 1000, 180000, 'DEEPSEEK_TIMEOUT_MS');
  if (value < 60000) {
    console.warn('[config] DEEPSEEK_TIMEOUT_MS 低于 60000 ms，已提升为 60000，避免长报告误判超时');
    return 60000;
  }
  return value;
}

function boolFlag(raw, fallback, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  console.warn(`[config] ${label} 取值非法，已回退为 ${fallback}`);
  return fallback;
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
    timeoutMs: safeTimeout(process.env.DEEPSEEK_TIMEOUT_MS),
    maxTools: intInRange(process.env.DEEPSEEK_MAX_TOOLS, 5, 1, 8, 'DEEPSEEK_MAX_TOOLS'),
    // Reasoning models spend a large share of max_tokens on hidden thinking before
    // emitting any JSON. 8 000 leaves room for both the reasoning and a 6-section report.
    maxTokens: intInRange(process.env.DEEPSEEK_MAX_TOKENS, 8000, 600, 12000, 'DEEPSEEK_MAX_TOKENS'),
    temperature: floatInRange(process.env.DEEPSEEK_TEMPERATURE, 0.3, 0, 2, 'DEEPSEEK_TEMPERATURE'),
    deepProfile: boolFlag(process.env.DEEPSEEK_DEEP_PROFILE, true, 'DEEPSEEK_DEEP_PROFILE')
  };
}
