/**
 * Zero-dependency .env loader shared by the API server (and reusable by scripts).
 *
 * Rules:
 *  - `process.env` always wins: values exported by the shell / CI are never overwritten.
 *  - Files are merged in order, later files win over earlier ones (`.env.local` > `.env`).
 *  - Values are never logged. Only file names are reported.
 *  - No dotenv-style expansion, no `eval`, no command execution.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, '..', '..', '..');
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parse dotenv syntax into a plain object. Exported for unit tests. */
export function parseEnv(source) {
  const out = {};
  for (const rawLine of String(source ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.replace(/^export\s+/, '');
    const eq = body.indexOf('=');
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!KEY_RE.test(key)) continue;
    let value = body.slice(eq + 1).trim();
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    } else {
      const inlineComment = value.search(/\s+#/);
      if (inlineComment >= 0) value = value.slice(0, inlineComment).trim();
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load `.env` files into `process.env`. Returns the names of files actually read.
 * Missing files are silently skipped; unreadable files produce a warning only.
 */
export function loadEnv({ root = PROJECT_ROOT, files = ['.env', '.env.local'], override = false } = {}) {
  const merged = {};
  const loaded = [];
  for (const name of files) {
    const file = path.join(root, name);
    let content;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`[config] 跳过无法读取的 ${name}：${error.message}`);
      continue;
    }
    Object.assign(merged, parseEnv(content));
    loaded.push(name);
  }
  for (const [key, value] of Object.entries(merged)) {
    if (override || process.env[key] === undefined) process.env[key] = value;
  }
  return loaded;
}
