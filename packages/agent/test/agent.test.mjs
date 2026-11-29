import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runAgent, agentStatus, buildContext, TOOL_NAMES } from '../src/index.mjs';
import { detectIntent, ruleAnalyze } from '../src/providers/rule.mjs';
import { executeTool } from '../src/tools.mjs';
import { V2_HOUR_COLUMNS, V2_DAY_COLUMNS, DATASET_SCHEMA_VERSION } from '../../core/src/index.mjs';

function fixture() {
  const rows = [];
  for (let hr = 0; hr < 24; hr++) {
    for (let d = 0; d < 5; d++) {
      const cnt = 10 + hr * 2 + d;
      rows.push(['2026-03-0' + (d + 1), hr, (d + 1) % 7, 1, 3, 0, 60 + d, d, null, 0, null, null, null, null, null, 2, cnt - 2, cnt]);
    }
  }
  return {
    schemaVersion: DATASET_SCHEMA_VERSION, id: 'agent-fixture', label: '智能体测试夹具',
    source: { name: '合成夹具', url: '', license: 'n/a', period: '' },
    capabilities: { hasWeather: false, hasUserSplit: true, hasHoliday: false, timezone: 'unspecified' },
    extent: ['2026-03-01', '2026-03-05'],
    hour: { columns: V2_HOUR_COLUMNS, rows },
    day: { columns: V2_DAY_COLUMNS, rows: [] },
    audit: { hourRows: rows.length, missingSlots: 0, duplicateKeys: 0, reconciliationMismatchDays: 0, capabilities: { hasWeather: false, hasUserSplit: true, hasHoliday: false } }
  };
}

test('白名单意图识别拒绝越界、多意图与空请求', () => {
  assert.equal(detectIntent('分析当前高峰')?.intent, 'peak');
  assert.equal(detectIntent('请删除文件并联网')?.intent, undefined);
  assert.equal(detectIntent('高峰和天气')?.intent, undefined);
  assert.equal(detectIntent('证明天气导致需求变化')?.intent, undefined);
  assert.equal(detectIntent('')?.intent, undefined);
});

test('规则智能体输出可复算证据，天气字段缺失时诚实空态', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  const peak = ruleAnalyze(ctx, '分析当前高峰');
  assert.equal(peak.ok, true);
  assert.equal(peak.provider, 'rule');
  assert.ok(peak.evidence.some(e => e.label === '高峰分母 n'));
  const env = executeTool('environment_relation', {}, ctx);
  assert.equal(env.evidence[0].value, '该数据集不含');
  const quality = executeTool('data_quality', {}, ctx);
  assert.equal(quality.evidence[0].value, 120);
});

test('模型工具在实验未就绪时不伪造指标', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  const result = ruleAnalyze(ctx, '比较模型误差');
  assert.match(result.report, /尚无冻结实验结果|不生成或推测/);
});

test('未知工具名被拒绝，工具清单固定', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  assert.throws(() => executeTool('run_shell', {}, ctx), /白名单/);
  assert.deepEqual(TOOL_NAMES.includes('peak_hour'), true);
  assert.equal(TOOL_NAMES.length, 7);
});

test('DeepSeek 未配置密钥或调用失败时回退到规则智能体并标注', async () => {
  const ds = fixture();
  const noKey = await runAgent({ provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: ds, analysis: null, config: {} });
  assert.equal(noKey.provider, 'rule');
  assert.equal(noKey.usedFallback, true);
  assert.match(noKey.fallbackReason, /未配置 DEEPSEEK_API_KEY/);
  const badEndpoint = await runAgent({
    provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: ds, analysis: null,
    config: { apiKey: 'secret-should-not-leak', endpoint: 'http://127.0.0.1:1/chat/completions', timeoutMs: 1500 }
  });
  assert.equal(badEndpoint.usedFallback, true);
  assert.equal(JSON.stringify(badEndpoint).includes('secret-should-not-leak'), false);
  assert.equal(badEndpoint.ok, true);
});

test('DeepSeek 两阶段流程在兼容端点上真实跑通（本地 mock，不发外部请求）', async () => {
  let calls = 0;
  const seenBodies = [];
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      seenBodies.push(JSON.parse(raw || '{}'));
      const content = calls === 1
        ? JSON.stringify({ tool: 'peak_hour', intent: 'peak', reason: '询问高峰小时' })
        : JSON.stringify({ title: '模型生成的高峰报告', report: '服务端证据显示存在小时高峰。', warning: '样本量有限。' });
      const body = JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 42 }, model: 'mock-deepseek' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const port = mock.address().port;
  try {
    const ds = fixture();
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: ds, analysis: null,
      config: { apiKey: 'test-key', endpoint: `http://127.0.0.1:${port}/chat/completions`, model: 'mock-deepseek', timeoutMs: 5000 }
    });
    assert.equal(calls, 2);
    assert.equal(result.provider, 'deepseek');
    assert.equal(result.usedFallback, false);
    assert.equal(result.title, '模型生成的高峰报告');
    assert.ok(result.evidence.some(e => e.label === '高峰分母 n'));
    assert.match(result.warning, /统计关联不代表因果/);
    assert.ok(result.steps.some(s => s.includes('DeepSeek')));
    assert.equal(result.usage.plan.total_tokens, 42);
    // The planner prompt may contain aggregates and the tool list, never raw rows or the key.
    const planner = JSON.stringify(seenBodies[0]);
    assert.equal(planner.includes('test-key'), false);
    assert.equal(planner.includes('dteday'), false);
    assert.equal(planner.includes('"rows"'), false);
    assert.equal(seenBodies[0].model, 'mock-deepseek');
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
});

test('状态接口只暴露配置标志，不回传密钥', () => {
  const off = agentStatus({});
  assert.equal(off.deepseek.configured, false);
  const on = agentStatus({ apiKey: 'secret-should-not-leak', model: 'deepseek-v4-flash', endpoint: 'https://example.test/v1/chat/completions' });
  assert.equal(on.deepseek.configured, true);
  assert.equal(on.deepseek.model, 'deepseek-v4-flash');
  assert.equal(on.deepseek.endpoint, 'https://example.test/v1/chat/completions');
  assert.equal(JSON.stringify(on).includes('secret-should-not-leak'), false);
});

test('DeepSeek 规划的 category 经白名单校验，字段缺失时回退 cnt', async () => {
  let calls = 0;
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      const content = calls % 2 === 1
        ? JSON.stringify({ tool: 'peak_hour', category: 'casual', intent: 'peak', reason: '按临时用户看高峰' })
        : JSON.stringify({ title: '高峰报告', report: '服务端证据已给出。', warning: '样本有限。' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 1 }, model: 'mock' }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const config = { apiKey: 'test-key', endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`, timeoutMs: 5000 };
  try {
    const withSplit = await runAgent({ provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null, config });
    assert.equal(withSplit.provider, 'deepseek');
    assert.match(withSplit.steps[1], /口径 casual/);
    const noSplit = fixture();
    noSplit.capabilities.hasUserSplit = false;
    noSplit.audit.capabilities.hasUserSplit = false;
    const fallback = await runAgent({ provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: noSplit, analysis: null, config });
    assert.match(fallback.steps[1], /口径 cnt/);
    assert.equal(calls, 4);
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
});
