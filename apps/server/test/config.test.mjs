import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, loadEnv } from '../src/env.mjs';
import { serverConfig, deepseekConfig, DEFAULT_ENDPOINT, AGENT_QUERY_LIMIT } from '../src/config.mjs';

test('parseEnv 支持注释、export、引号、行内注释与非法键过滤', () => {
  const parsed = parseEnv([
    '# 注释',
    'PORT=8899 # 行内注释',
    'export MODEL="deepseek-chat"',
    "LABEL='共享单车'",
    'EMPTY=',
    'BAD-KEY=ignored',
    'NO_EQUALS',
    ''
  ].join('\n'));
  assert.equal(parsed.PORT, '8899');
  assert.equal(parsed.MODEL, 'deepseek-chat');
  assert.equal(parsed.LABEL, '共享单车');
  assert.equal(parsed.EMPTY, '');
  assert.equal(Object.hasOwn(parsed, 'BAD-KEY'), false);
  assert.equal(Object.hasOwn(parsed, 'NO_EQUALS'), false);
});

test('loadEnv 不覆盖外部变量，且 .env.local 优先于 .env', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bikescope-env-'));
  try {
    await fs.writeFile(path.join(dir, '.env'), 'BIKESCOPE_TEST_SHARED=base\nBIKESCOPE_TEST_EXTERNAL=from-file\n', 'utf8');
    await fs.writeFile(path.join(dir, '.env.local'), 'BIKESCOPE_TEST_SHARED=override\n', 'utf8');
    process.env.BIKESCOPE_TEST_EXTERNAL = 'from-shell';
    const loaded = loadEnv({ root: dir, files: ['.env', '.env.local'] });
    assert.deepEqual(loaded, ['.env', '.env.local']);
    assert.equal(process.env.BIKESCOPE_TEST_EXTERNAL, 'from-shell');
    assert.equal(process.env.BIKESCOPE_TEST_SHARED, 'override');
  } finally {
    delete process.env.BIKESCOPE_TEST_EXTERNAL;
    delete process.env.BIKESCOPE_TEST_SHARED;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('无效端口/超时/端点回退到安全默认值，不把密钥写入配置以外', () => {
  const keys = ['PORT', 'HOST', 'DEEPSEEK_TIMEOUT_MS', 'DEEPSEEK_ENDPOINT',
    'DEEPSEEK_MAX_TOOLS', 'DEEPSEEK_MAX_TOKENS', 'DEEPSEEK_TEMPERATURE', 'DEEPSEEK_DEEP_PROFILE'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.ok(Number.isInteger(serverConfig.port) && serverConfig.port >= 1 && serverConfig.port <= 65535);
    assert.ok(serverConfig.host.length > 0);
    process.env.DEEPSEEK_TIMEOUT_MS = '-5';
    process.env.DEEPSEEK_ENDPOINT = 'file:///etc/passwd';
    process.env.DEEPSEEK_MAX_TOOLS = '99';
    process.env.DEEPSEEK_MAX_TOKENS = '99999';
    process.env.DEEPSEEK_TEMPERATURE = '5';
    process.env.DEEPSEEK_DEEP_PROFILE = 'maybe';
    const config = deepseekConfig();
    assert.equal(config.timeoutMs, 120000);
    assert.equal(config.endpoint, DEFAULT_ENDPOINT);
    assert.equal(config.maxTools, 5);
    assert.equal(config.maxTokens, 8000);
    assert.equal(config.temperature, 0.3);
    assert.equal(config.deepProfile, true);
    assert.equal(typeof config.apiKey, 'string');
    assert.equal(AGENT_QUERY_LIMIT, 500); // 开放式提问需要更长的输入上限
    process.env.DEEPSEEK_TIMEOUT_MS = '20000';
    assert.equal(deepseekConfig().timeoutMs, 60000); // 过短值被提升，避免长报告误判超时
  } finally {
    console.warn = warn;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('分析深度参数可配置，关闭深度画像后仍保留结构校验', () => {
  const keys = ['DEEPSEEK_MAX_TOOLS', 'DEEPSEEK_MAX_TOKENS', 'DEEPSEEK_TEMPERATURE', 'DEEPSEEK_DEEP_PROFILE'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    process.env.DEEPSEEK_MAX_TOOLS = '8';
    process.env.DEEPSEEK_MAX_TOKENS = '4000';
    process.env.DEEPSEEK_TEMPERATURE = '0.7';
    process.env.DEEPSEEK_DEEP_PROFILE = 'false';
    const config = deepseekConfig();
    assert.equal(config.maxTools, 8);
    assert.equal(config.maxTokens, 4000);
    assert.equal(config.temperature, 0.7);
    assert.equal(config.deepProfile, false);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
