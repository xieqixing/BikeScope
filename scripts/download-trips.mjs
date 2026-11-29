#!/usr/bin/env node
/**
 * Download official Citi Bike monthly trip extracts used by the v2 dataset.
 *
 * The operator's Data Sharing Policy allows using the data as source material for
 * non-commercial analysis but forbids redistributing it as a stand-alone dataset.
 * Therefore the raw ZIP files are kept locally (data/raw is gitignored) and only
 * aggregated hourly counts are committed under data/processed.
 *
 * Usage:
 *   node scripts/download-trips.mjs                    # default 2024-01..2026-10, JC partition
 *   node scripts/download-trips.mjs --start 2025-01 --end 2025-12
 *   node scripts/download-trips.mjs --region nyc --start 2025-01 --end 2025-01
 */
import { mkdir, stat, writeFile, readFile, rename, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'data', 'raw', 'citibike');
const BASE = 'https://tripdata.s3.amazonaws.com/';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const start = arg('--start', '2024-01');
const end = arg('--end', '2026-10');
const region = arg('--region', 'jc');
const concurrency = Number(arg('--concurrency', '3'));
const timeoutMs = Number(arg('--timeout', '600000'));

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
if (!MONTH_RE.test(start) || !MONTH_RE.test(end) || start > end) {
  console.error('参数错误：--start / --end 必须是 YYYY-MM，且 --start 不晚于 --end');
  process.exit(2);
}
if (!['jc', 'nyc'].includes(region)) {
  console.error('参数错误：--region 只能是 jc 或 nyc');
  process.exit(2);
}
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
  console.error('参数错误：--concurrency 必须是 1—8 的整数');
  process.exit(2);
}
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error('参数错误：--timeout 必须是正数毫秒');
  process.exit(2);
}

function monthsBetween(start, end) {
  const out = [];
  let [y, m] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

function candidates(ym) {
  if (region === 'nyc') {
    return [`${ym}-citibike-tripdata.zip`, `${ym}-citibike-tripdata.csv.zip`];
  }
  // The JC archive mixes two naming conventions across months.
  return [`JC-${ym}-citibike-tripdata.csv.zip`, `JC-${ym}-citibike-tripdata.zip`];
}

/** Stream with the built-in https module (no undici fetch buffering, no child process). */
function streamDownload(url, target, redirects = 0) {
  return new Promise(resolve => {
    if (redirects > 5) return resolve(null);
    const tmp = target + '.part';
    let settled = false;
    const cleanup = () => unlink(tmp).catch(() => {});
    const finish = async (value, removeTmp = false) => {
      if (settled) return;
      settled = true;
      if (removeTmp) await cleanup();
      resolve(value);
    };
    const request = https.get(url, { timeout: timeoutMs }, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        return streamDownload(new URL(response.headers.location, url).href, target, redirects + 1).then(v => finish(v));
      }
      if (response.statusCode !== 200) { response.resume(); return void finish(null); }
      const file = createWriteStream(tmp);
      response.pipe(file);
      file.on('finish', async () => {
        try {
          const bytes = await readFile(tmp);
          if (bytes.length < 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
            await finish(null, true);
            return;
          }
          await rename(tmp, target);
          finish({ bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), url });
        } catch {
          finish(null, true);
        }
      });
      file.on('error', () => finish(null, true));
    });
    request.on('timeout', () => { request.destroy(); finish(null, true); });
    request.on('error', () => finish(null, true));
  });
}

async function downloadMonth(ym) {
  const target = path.join(OUT, `${region}-${ym}.zip`);
  let existing = null;
  try {
    const info = await stat(target);
    if (info.size > 1024) existing = { bytes: info.size, sha256: crypto.createHash('sha256').update(await readFile(target)).digest('hex'), url: 'existing', cached: true };
  } catch { /* not downloaded yet */ }
  if (existing) return { ym, ...existing };

  for (const name of candidates(ym)) {
    const result = await streamDownload(BASE + name, target);
    if (!result) continue;
    return { ym, ...result, cached: false };
  }
  return { ym, error: 'no candidate URL returned a ZIP' };
}

const months = monthsBetween(start, end);
await mkdir(OUT, { recursive: true });
const results = [];
let cursor = 0;
async function worker() {
  while (cursor < months.length) {
    const ym = months[cursor++];
    const item = await downloadMonth(ym);
    results.push(item);
    console.log(item.error ? `FAIL ${ym}: ${item.error}` : `${item.cached ? 'CACHED' : 'OK'} ${ym} ${(item.bytes / 1048576).toFixed(2)} MiB`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
results.sort((a, b) => a.ym.localeCompare(b.ym));
const manifest = {
  schemaVersion: 'bikescope.raw-download.v1',
  region,
  requested: { start, end },
  baseUrl: BASE,
  license: 'https://citibikenyc.com/data-sharing-policy',
  policyNote: 'Raw trip records must not be redistributed as a stand-alone dataset. Only aggregated hourly counts are committed.',
  downloadedAt: new Date().toISOString(),
  files: results,
};
await writeFile(path.join(OUT, `manifest-${region}-${start}-${end}.json`), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
const failed = results.filter(r => r.error);
console.log(JSON.stringify({ total: results.length, ok: results.length - failed.length, failed: failed.map(f => f.ym), bytes: results.reduce((s, r) => s + (r.bytes || 0), 0) }, null, 2));
if (failed.length) process.exitCode = 1;
