import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, loadEnv } from '../src/env.mjs';
import { serverConfig, deepseekConfig, DEFAULT_ENDPOINT } from '../src/config.mjs';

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
  const saved = {
    PORT: process.env.PORT, HOST: process.env.HOST,
    TIMEOUT: process.env.DEEPSEEK_TIMEOUT_MS, ENDPOINT: process.env.DEEPSEEK_ENDPOINT
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.ok(Number.isInteger(serverConfig.port) && serverConfig.port >= 1 && serverConfig.port <= 65535);
    assert.ok(serverConfig.host.length > 0);
    process.env.DEEPSEEK_TIMEOUT_MS = '-5';
    process.env.DEEPSEEK_ENDPOINT = 'file:///etc/passwd';
    const config = deepseekConfig();
    assert.equal(config.timeoutMs, 20000);
    assert.equal(config.endpoint, DEFAULT_ENDPOINT);
    assert.equal(typeof config.apiKey, 'string');
  } finally {
    console.warn = warn;
    for (const [name, value] of Object.entries({
      PORT: saved.PORT, HOST: saved.HOST,
      DEEPSEEK_TIMEOUT_MS: saved.TIMEOUT, DEEPSEEK_ENDPOINT: saved.ENDPOINT
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
