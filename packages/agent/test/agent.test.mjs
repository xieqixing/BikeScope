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

test('意图识别：单主题聚焦，开放式/多主题自动规划综合分析，越界仍拒绝', () => {
  const focused = detectIntent('分析当前高峰');
  assert.equal(focused?.intent, 'peak');
  assert.equal(focused?.mode, 'focused');
  assert.equal(focused?.tool, 'peak_hour');

  const open = detectIntent('根据这个2024全年数据你能分析出来什么结论？');
  assert.equal(open?.intent, 'open');
  assert.equal(open?.mode, 'comprehensive');
  assert.equal(detectIntent('帮我看看这个数据有哪些发现')?.mode, 'comprehensive');
  assert.equal(detectIntent('高峰和天气')?.intent, 'multi');
  assert.equal(detectIntent('高峰和天气')?.mode, 'comprehensive');

  assert.equal(detectIntent('请删除文件并联网'), null);
  assert.equal(detectIntent('证明天气导致需求变化'), null);
  assert.equal(detectIntent('预测明天的需求'), null);
  assert.equal(detectIntent(''), null);
  // Longer open-ended questions are allowed; only absurdly long ones are cut off.
  assert.equal(detectIntent('请分析'.repeat(166))?.mode, 'comprehensive'); // 498 chars
  assert.equal(detectIntent('请分析'.repeat(167)), null);                  // 501 chars
});

test('规则引擎对开放式提问生成多工具、分节、可复算的综合结论', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  const r = ruleAnalyze(ctx, '根据这个2024全年数据你能分析出来什么结论？');
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'rule');
  assert.equal(r.usedFallback, false);
  assert.equal(r.intent, 'open');
  assert.equal(r.tools.length, 7);
  assert.equal(r.sections.length, 6);
  assert.equal(r.sections[0].heading, '核心发现');
  assert.ok(r.report.length > 400);
  assert.match(r.report, /【核心发现】/);
  assert.match(r.report, /离线规则引擎/);
  assert.equal(r.report.includes('请求不在白名单内'), false);
  assert.ok(r.evidence.length > 10);
  assert.match(r.warning, /统计关联不代表因果/);
  assert.ok(r.evidencePackSummary?.dossierAvailable);
  assert.match(r.steps[0], /自动规划/);
  assert.match(r.report, /尚无冻结实验结果/); // 无 analysis 时诚实空态，不推测模型表现
});

test('综合报告在有冻结实验时给出主模型与强基线的对照结论', () => {
  const ds = fixture();
  const analysis = {
    experiment: {
      metrics: [
        { id: 'main', MAE: 26.1, RMSE: 35.2, R2: 0.4, WAPE: 0.2, n: 100 },
        { id: 'seasonal_naive', MAE: 31.7, RMSE: 40.1, R2: 0.2, WAPE: 0.25, n: 100 }
      ],
      comparison: { deltaMAE: -5.6 },
      limitations: ['单次时间划分']
    }
  };
  const ctx = buildContext({ dataset: ds, analysis, filters: {} });
  const r = ruleAnalyze(ctx, '有什么结论？');
  const modelSection = r.sections.find(s => s.heading === '模型实验对照');
  assert.ok(modelSection);
  assert.match(modelSection.body, /主模型 MAE 26.10/);
  assert.match(modelSection.body, /优于强基线/);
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

test('未知工具名被拒绝，工具清单固定为 8 个（含深度画像）', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  assert.throws(() => executeTool('run_shell', {}, ctx), /白名单/);
  assert.deepEqual(TOOL_NAMES.includes('peak_hour'), true);
  assert.deepEqual(TOOL_NAMES.includes('deep_profile'), true);
  assert.equal(TOOL_NAMES.length, 8);
});

test('deep_profile 产出多维聚合画像，且不含原始逐行记录', () => {
  const ds = fixture();
  const ctx = buildContext({ dataset: ds, analysis: null, filters: {} });
  const profile = executeTool('deep_profile', {}, ctx);
  assert.ok(profile.dossier, '应带 dossier');
  const d = profile.dossier;
  assert.equal(d.hourly.length, 24);
  assert.ok(d.periodDay.length > 0);
  assert.equal(d.weekday.length, 5); // fixture 里 weekday 只有 0..4
  assert.equal(d.frozenExperiment, null); // 没有 analysis 时诚实空态
  assert.equal(d.sample.n, 120);
  assert.ok(d.distribution.median !== null);
  assert.equal(JSON.stringify(d).includes('dteday'), false);
  assert.equal(JSON.stringify(d).includes('columns'), false);
  assert.ok(profile.evidence.some(e => e.label === '当前筛选小时样本 n'));
});

/** Local mock of an OpenAI-compatible endpoint; no external request is made. */
async function withMock(responder, fn) {
  const seen = [];
  let calls = 0;
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      const body = JSON.parse(raw || '{}');
      seen.push(body);
      const content = responder(calls, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content } }],
        usage: { total_tokens: 42 }, model: 'mock-deepseek'
      }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const config = {
    apiKey: 'test-key',
    endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`,
    model: 'mock-deepseek', timeoutMs: 5000
  };
  try {
    return await fn({ config, seen, calls: () => calls });
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
}

test('Planner 可组合多个白名单工具，服务端汇总证据并强制补充深度画像', async () => {
  const plan = JSON.stringify({
    tools: ['peak_hour', 'day_type_compare', 'anomaly_days'],
    category: 'cnt', intent: 'peak', focus: '通勤双峰与日类型差异',
    reason: '需要小时曲线、日类型对比与异常日三个视角'
  });
  const narrative = JSON.stringify({
    title: '多视角深度分析',
    sections: [
      { heading: '核心发现', body: '工作日早高峰与晚高峰同时高于其他时段，但这是观察性描述。' },
      { heading: '数据依据与分母', body: '各小时均值的分母不同，需按 n 逐一核对。' },
      { heading: '交叉解读', body: '工作日与非工作日的曲线形态不同，可能与出行目的构成有关，待验证。' },
      { heading: '可能的解释（假设，非因果）', body: '通勤是一种可能解释，数据没有出行目的标签，不能证明。' },
      { heading: '反例、边界与不确定性', body: '缺槽成因未知，组间日期构成不同，未控制混杂因素。' },
      { heading: '可复查的下一步', body: '可切到含天气字段的数据集做分组复查，并核对冻结实验的分层误差。' }
    ],
    report: '兼容文本', warning: '样本量有限，结论不外推。'
  });
  await withMock(call => (call % 2 === 1 ? plan : narrative), async ({ config, seen, calls }) => {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null, config
    });
    assert.equal(calls(), 2);
    assert.equal(result.provider, 'deepseek');
    assert.equal(result.usedFallback, false);
    assert.deepEqual(result.tools, ['peak_hour', 'day_type_compare', 'anomaly_days', 'deep_profile']);
    assert.equal(result.sections.length, 6);
    assert.match(result.report, /【核心发现】/);
    assert.ok(result.report.length > 150);
    assert.match(result.warning, /统计关联不代表因果/);
    assert.ok(result.evidence.length > 8, '多工具应汇总更多证据卡');
    assert.ok(result.evidencePackSummary.dossierAvailable);
    assert.equal(result.evidencePackSummary.aggregateGroups.hours, 24);
    assert.match(result.steps[0], /规划 4 个工具/);
    // The reporter receives the aggregate dossier, never raw rows or the key.
    const reporter = JSON.stringify(seen[1]);
    assert.equal(reporter.includes('test-key'), false);
    assert.equal(reporter.includes('"rows"'), false);
    assert.equal(reporter.includes('dteday'), false);
    assert.equal(reporter.includes('deep_profile'), true);
    assert.ok(seen[1].max_tokens >= 600);
    assert.equal(seen[0].max_tokens, 1200);
    assert.equal(reporter.includes('不得新增、推算'), true);
  });
});

test('规划器给出的非法工具被过滤，全部非法时诚实回退', async () => {
  const narrative = JSON.stringify({ title: '报告', report: '证据文本。', warning: '样本有限。' });
  await withMock(call => (call % 2 === 1
    ? JSON.stringify({ tools: ['peak_hour', 'run_shell'], intent: 'peak', reason: '越界混排' })
    : narrative), async ({ config }) => {
    const ok = await runAgent({ provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null, config });
    assert.equal(ok.tools.includes('run_shell'), false);
    assert.equal(ok.tools.includes('peak_hour'), true);
    assert.equal(ok.tools.includes('deep_profile'), true);
  });
  await withMock(() => JSON.stringify({ tools: ['drop_table'], reason: '越界' }), async ({ config }) => {
    const fallback = await runAgent({ provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null, config });
    assert.equal(fallback.provider, 'rule');
    assert.equal(fallback.usedFallback, true);
  });
});

test('关闭深度画像后模型只拿到自己选中的工具证据，maxTokens 仍可配置', async () => {
  const plan = JSON.stringify({ tools: ['peak_hour'], intent: 'peak', reason: '只看高峰' });
  const narrative = JSON.stringify({ title: '高峰报告', report: '服务端证据已给出。', warning: '样本有限。' });
  await withMock(call => (call % 2 === 1 ? plan : narrative), async ({ config, seen }) => {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null,
      config: { ...config, deepProfile: false, maxTools: 3, maxTokens: 3200 }
    });
    assert.deepEqual(result.tools, ['peak_hour']);
    assert.equal(result.evidencePackSummary.dossierAvailable, false);
    assert.equal(seen[1].max_tokens, 3200);
  });
});

test('推理模型输出被 max_tokens 截断时，回退原因指向可调参数', async () => {
  let calls = 0;
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      const content = calls === 1
        ? JSON.stringify({ tools: ['peak_hour'], intent: 'peak', reason: '看高峰' })
        : '{"title":"截断","sections":[{"heading":"核心发现","body":"写到这里就被截';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content }, finish_reason: calls >= 2 ? 'length' : 'stop' }],
        usage: { total_tokens: 100 }, model: 'mock'
      }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null,
      config: {
        apiKey: 'test-key', endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`,
        model: 'mock', timeoutMs: 5000
      }
    });
    assert.equal(result.provider, 'rule');
    assert.equal(result.usedFallback, true);
    assert.match(result.error, /DEEPSEEK_MAX_TOKENS/);
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
});

test('DeepSeek 对开放式提问不再拒绝，而是规划覆盖多视角的工具组合', async () => {
  const plan = JSON.stringify({
    tools: ['demand_summary', 'peak_hour', 'day_type_compare', 'anomaly_days', 'deep_profile'],
    category: 'cnt', intent: 'open', focus: '开放式探索：需求节律、结构与异常',
    reason: '问题没有限定单一主题，需覆盖概览、曲线、日类型、异常与画像'
  });
  const narrative = JSON.stringify({
    title: '开放式综合结论',
    sections: ['核心发现', '数据依据与分母', '结构与交叉解读', '环境与异常', '模型实验对照', '边界与可复查的下一步']
      .map(heading => ({ heading, body: '依据服务端证据得出的观察性描述，推断标注为假设。' })),
    report: '兼容文本', warning: '样本量有限。'
  });
  await withMock(call => (call % 2 === 1 ? plan : narrative), async ({ config, seen }) => {
    const result = await runAgent({
      provider: 'deepseek', query: '根据这个数据集你能分析出来什么结论？',
      filters: {}, dataset: fixture(), analysis: null, config
    });
    assert.equal(result.provider, 'deepseek');
    assert.equal(result.usedFallback, false);
    assert.equal(result.tools.length, 5);
    assert.equal(result.sections.length, 6);
    const planner = JSON.stringify(seen[0]);
    assert.match(planner, /开放式问题/);
    assert.match(planner, /都不是拒绝理由/);
    assert.match(planner, /根据这个数据集你能分析出来什么结论/);
    // The longer question is passed through intact (limit was raised to 500).
    assert.equal(JSON.stringify(seen[1]).includes('根据这个数据集你能分析出来什么结论'), true);
  });
});

test('超时或网络抖动自动重试一次，不再直接回退', async () => {
  let calls = 0;
  const plan = JSON.stringify({ tools: ['peak_hour'], intent: 'peak', reason: '看高峰' });
  const narrative = JSON.stringify({ title: '报告', report: '服务端证据已给出。', warning: '样本有限。' });
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      if (calls === 1) { req.socket.destroy(); return; } // 模拟一次网络中断
      const content = calls === 2 ? plan : narrative;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { total_tokens: 10 }, model: 'mock'
      }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null,
      config: {
        apiKey: 'test-key', endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`,
        model: 'mock', timeoutMs: 5000
      }
    });
    assert.equal(calls, 3); // 1 次失败 + 规划 + 报告
    assert.equal(result.provider, 'deepseek');
    assert.equal(result.usedFallback, false);
    assert.equal(result.usage.retries, 1);
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
});

test('HTTP 4xx 不重试，立即诚实回退', async () => {
  let calls = 0;
  const mock = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null,
      config: {
        apiKey: 'test-key', endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`,
        model: 'mock', timeoutMs: 5000
      }
    });
    assert.equal(calls, 1);
    assert.equal(result.usedFallback, true);
    assert.match(result.error, /400/);
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
});

test('报告首轮被截断时自动用精简提示重试，而不是直接回退', async () => {
  let calls = 0;
  const plan = JSON.stringify({ tools: ['peak_hour'], intent: 'peak', reason: '看高峰' });
  const truncated = '{"title":"截断","sections":[{"heading":"核心发现","body":"写到这里就被截';
  const narrative = JSON.stringify({
    title: '精简但完整的报告',
    sections: ['核心发现', '数据依据', '交叉解读', '边界'].map(heading => ({ heading, body: '依据服务端证据的观察性描述。' })),
    report: '兼容文本', warning: '样本有限。'
  });
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls++;
      const content = calls === 1 ? plan : (calls === 2 ? truncated : narrative);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content }, finish_reason: calls === 2 ? 'length' : 'stop' }],
        usage: { total_tokens: 10 }, model: 'mock'
      }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runAgent({
      provider: 'deepseek', query: '分析当前高峰', filters: {}, dataset: fixture(), analysis: null,
      config: {
        apiKey: 'test-key', endpoint: `http://127.0.0.1:${mock.address().port}/chat/completions`,
        model: 'mock', timeoutMs: 5000
      }
    });
    assert.equal(calls, 3); // 规划 + 截断 + 精简重试
    assert.equal(result.provider, 'deepseek');
    assert.equal(result.usedFallback, false);
    assert.equal(result.sections.length, 4);
    assert.equal(result.title, '精简但完整的报告');
    assert.ok(result.usage.retries >= 1);
    assert.match(result.steps[3], /精简提示重试一次/);
  } finally {
    await new Promise(resolve => mock.close(resolve));
  }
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
