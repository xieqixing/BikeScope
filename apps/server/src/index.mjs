#!/usr/bin/env node
/** BikeScope v2 API server. Node built-ins only; also serves the built React frontend. */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PROCESSED, RESULTS, WEB_DIST, ROOT, serverConfig, deepseekConfig } from './config.mjs';
import { runAgent, agentStatus, TOOL_NAMES } from '../../../packages/agent/src/index.mjs';
import { datasetMeta } from '../../../packages/core/src/index.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
};

let datasets = new Map();
let datasetList = [];
async function loadDatasets() {
  const files = (await fs.readdir(PROCESSED)).filter(f => f.endsWith('.json') && f !== 'catalog.json').sort();
  const map = new Map(), list = [];
  for (const file of files) {
    const raw = JSON.parse(await fs.readFile(path.join(PROCESSED, file), 'utf8'));
    const id = raw.id || file.replace(/\.json$/, '');
    map.set(id, raw);
    const audit = raw.audit || {};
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
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  let relative = decodeURIComponent(pathname);
  if (relative === '/' || relative === '') relative = '/index.html';
  const target = path.resolve(WEB_DIST, '.' + relative);
  if (!target.startsWith(path.resolve(WEB_DIST))) { json(res, 403, { error: '禁止访问' }); return; }
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error('not a file');
    const body = await fs.readFile(target);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream', 'Content-Length': body.length });
    res.end(body);
  } catch {
    // SPA fallback only for navigation requests; never fake a missing API response.
    if (pathname.startsWith('/api/')) { json(res, 404, { error: 'API 路径不存在' }); return; }
    try {
      const body = await fs.readFile(path.join(WEB_DIST, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(body);
    } catch {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>BikeScope v2</title><body style="font-family:system-ui;padding:2rem"><h1>BikeScope v2 API 已启动</h1><p>前端尚未构建。请运行 <code>npm run build</code>，或另开终端运行 <code>npm run dev:web</code> 后访问 Vite 的 5173 端口。</p><p>可用接口：<code>/api/health</code>、<code>/api/datasets</code>、<code>/api/dataset/:id</code>、<code>/api/analysis/:id</code>、<code>/api/agent/query</code>。</p></body></html>');
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      const status = agentStatus(deepseekConfig());
      return json(res, 200, {
        status: 'ok', datasets: [...datasets.keys()],
        agentProviders: status.providers, deepseekConfigured: status.deepseek.configured,
        root: ROOT, node: process.version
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
    if (req.method === 'POST' && pathname === '/api/agent/query') {
      const body = await readBody(req);
      const provider = body.provider === 'deepseek' ? 'deepseek' : 'rule';
      const query = typeof body.query === 'string' ? body.query.slice(0, 200) : '';
      const dataset = datasets.get(String(body.datasetId || ''));
      if (!dataset) return json(res, 400, { error: '未知 datasetId' });
      const analysis = await loadAnalysis(dataset.id);
      const result = await runAgent({
        provider, query, filters: body.filters || {}, dataset, analysis,
        config: deepseekConfig()
      });
      return json(res, 200, result);
    }
    if (req.method === 'GET' && pathname === '/api/reload') {
      await loadDatasets(); analysisCache.clear();
      return json(res, 200, { reloaded: true, datasets: datasetList.length });
    }
    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'API 路径不存在' });
    return await serveStatic(req, res, pathname);
  } catch (error) {
    const message = String(error?.message || error);
    // Never return secrets or raw upstream bodies to the browser.
    return json(res, 500, { error: message.includes('DEEPSEEK_API_KEY') ? '服务端配置错误' : message.slice(0, 200) });
  }
});

server.listen(serverConfig.port, serverConfig.host, () => {
  const status = agentStatus(deepseekConfig());
  console.log(JSON.stringify({
    message: 'BikeScope v2 服务已启动',
    url: `http://${serverConfig.host}:${serverConfig.port}`,
    datasets: datasetList.map(d => ({ id: d.id, extent: d.extent, hourRows: d.hourRows })),
    deepseekConfigured: status.deepseek.configured,
    tools: TOOL_NAMES
  }, null, 2));
});
