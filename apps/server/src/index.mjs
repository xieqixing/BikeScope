#!/usr/bin/env node
/** BikeScope v2 API server. Node built-ins only; also serves the built React frontend. */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  PROCESSED, RESULTS, WEB_DIST, serverConfig, deepseekConfig,
  ENV_FILES, AGENT_QUERY_LIMIT, REQUEST_BODY_LIMIT
} from './config.mjs';
import { runAgent, agentStatus, TOOL_NAMES } from '../../../packages/agent/src/index.mjs';
import { datasetMeta } from '../../../packages/core/src/index.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.webp': 'image/webp'
};
// Deliberately no CSP: chart SVGs use inline style attributes and blob: downloads.
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
};

class ClientError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

let datasets = new Map();
let datasetList = [];
async function loadDatasets() {
  const files = (await fs.readdir(PROCESSED)).filter(f => f.endsWith('.json') && f !== 'catalog.json').sort();
  const map = new Map(), list = [];
  for (const file of files) {
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(path.join(PROCESSED, file), 'utf8'));
      if (!raw?.hour?.rows || !raw?.day?.rows) throw new Error('缺少 hour/day 表');
    } catch (error) {
      // One broken file must not take the whole API offline.
      console.warn(`[server] 跳过损坏的数据集 ${file}：${error.message}`);
      continue;
    }
    const id = raw.id || file.replace(/\.json$/, '');
    const audit = raw.audit || {};
    map.set(id, raw);
    list.push(datasetMeta(raw, id, raw.label || id, {
      extent: audit.extent || raw.extent || ['', ''],
      hourRows: audit.hourRows ?? raw.hour.rows.length,
      dayRows: audit.dayRows ?? raw.day.rows.length,
      capabilities: audit.capabilities || raw.capabilities || {}
    }));
  }
  datasets = map;
  datasetList = list;
}
await loadDatasets();

const analysisCache = new Map();
async function loadAnalysis(id) {
  if (analysisCache.has(id)) return analysisCache.get(id);
  const file = path.join(RESULTS, `${id}.analysis.json`);
  let value;
  try {
    value = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    value = {
      schemaVersion: 'bikescope.analysis.v2', status: 'not-ready',
      audit: {}, eda: {}, experiment: null,
      limitations: ['尚未运行 npm run analyze，未生成冻结实验。']
    };
  }
  analysisCache.set(id, value);
  return value;
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit = REQUEST_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type && type !== 'application/json') {
      finish(reject, new ClientError('仅支持 application/json 请求体'));
      req.resume();
      return;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      finish(reject, new ClientError('请求体过大', 413));
      req.resume();
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        finish(reject, new ClientError('请求体过大', 413));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        finish(resolve, chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        finish(reject, new ClientError('请求体不是合法 JSON'));
      }
    });
    req.on('error', error => finish(reject, error));
  });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json(res, 405, { error: '静态资源仅支持 GET / HEAD' });
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    return json(res, 400, { error: '路径编码非法' });
  }
  if (relative === '/' || relative === '') relative = '/index.html';
  const distRoot = path.resolve(WEB_DIST);
  const target = path.resolve(distRoot, '.' + relative);
  // Prefix check must include the separator, otherwise a sibling directory could match.
  if (target !== distRoot && !target.startsWith(distRoot + path.sep)) {
    return json(res, 403, { error: '禁止访问' });
  }
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error('not a file');
    const body = await fs.readFile(target);
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': path.extname(target).toLowerCase() === '.html' ? 'no-store' : 'public, max-age=3600',
      'Content-Length': body.length
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    // SPA fallback only for navigation requests; never fake a missing API response.
    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'API 路径不存在' });
    try {
      const body = await fs.readFile(path.join(WEB_DIST, 'index.html'));
      res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      const text = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>BikeScope v2</title><body style="font-family:system-ui;padding:2rem"><h1>BikeScope v2 API 已启动</h1><p>前端尚未构建。请运行 <code>npm run build</code>，或另开终端运行 <code>npm run dev:web</code> 后访问 Vite 的 5173 端口。</p><p>可用接口：<code>/api/health</code>、<code>/api/datasets</code>、<code>/api/dataset/:id</code>、<code>/api/analysis/:id</code>、<code>/api/agent/query</code>。</p></body></html>';
      res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    }
  }
}

async function reloadData() {
  await loadDatasets();
  analysisCache.clear();
  return { reloaded: true, datasets: datasetList.length };
}

const server = http.createServer(async (req, res) => {
  // WHATWG URL normalises `/../x` to `/x`; reject dot segments before that happens
  // so a traversal never silently falls through to the SPA index page.
  const rawPath = String(req.url || '').split('?')[0];
  if (rawPath.includes('..')) return json(res, 400, { error: '路径非法' });
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      const status = agentStatus(deepseekConfig());
      return json(res, 200, {
        status: 'ok', datasets: [...datasets.keys()],
        agentProviders: status.providers, deepseekConfigured: status.deepseek.configured,
        envFiles: ENV_FILES, node: process.version
      });
    }
    if (req.method === 'GET' && pathname === '/api/datasets') return json(res, 200, datasetList);
    if (req.method === 'GET' && pathname === '/api/agent/status') return json(res, 200, agentStatus(deepseekConfig()));
    if (req.method === 'GET' && pathname.startsWith('/api/dataset/')) {
      const id = decodeURIComponent(pathname.slice('/api/dataset/'.length));
      const dataset = datasets.get(id);
      if (!dataset) return json(res, 404, { error: '数据集不存在：' + id });
      return json(res, 200, dataset);
    }
    if (req.method === 'GET' && pathname.startsWith('/api/analysis/')) {
      const id = decodeURIComponent(pathname.slice('/api/analysis/'.length));
      if (!datasets.has(id)) return json(res, 404, { error: '数据集不存在：' + id });
      return json(res, 200, await loadAnalysis(id));
    }
    if (pathname === '/api/agent/query' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ClientError('请求体必须是 JSON 对象');
      const provider = body.provider === 'deepseek' ? 'deepseek' : 'rule';
      const query = typeof body.query === 'string' ? body.query.slice(0, AGENT_QUERY_LIMIT) : '';
      const dataset = datasets.get(String(body.datasetId || ''));
      if (!dataset) return json(res, 400, { error: '未知 datasetId' });
      const analysis = await loadAnalysis(dataset.id);
      const result = await runAgent({
        provider, query, filters: body.filters && typeof body.filters === 'object' ? body.filters : {},
        dataset, analysis, config: deepseekConfig()
      });
      return json(res, 200, result);
    }
    // GET is kept for backward compatibility; POST is the correct verb for a state change.
    if (pathname === '/api/reload' && (req.method === 'GET' || req.method === 'POST')) {
      return json(res, 200, await reloadData());
    }
    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'API 路径不存在' });
    return await serveStatic(req, res, pathname);
  } catch (error) {
    if (error instanceof ClientError) return json(res, error.status, { error: error.message });
    // Never return secrets, stack traces, absolute paths or raw upstream bodies to the browser.
    console.error('[server] 请求处理失败：', error);
    return json(res, 500, { error: '服务端内部错误' });
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[server] 端口 ${serverConfig.port} 已被占用；请修改 .env 中的 PORT 后重试。`);
  } else {
    console.error('[server] 启动失败：', error);
  }
  process.exitCode = 1;
});

server.listen(serverConfig.port, serverConfig.host, () => {
  const status = agentStatus(deepseekConfig());
  console.log(JSON.stringify({
    message: 'BikeScope v2 服务已启动',
    url: `http://${serverConfig.host}:${serverConfig.port}`,
    envFiles: ENV_FILES,
    datasets: datasetList.map(d => ({ id: d.id, extent: d.extent, hourRows: d.hourRows })),
    deepseekConfigured: status.deepseek.configured,
    tools: TOOL_NAMES
  }, null, 2));
});
