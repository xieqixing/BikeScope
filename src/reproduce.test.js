'use strict';
// 工程验证器的内存合成夹具，不改写工程数据或结果，不创建临时文件。
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./reproduce.js');
function reportFixture() {
  return { schemaVersion: 'bikescope.browser-validation.v1', status: 'pass', dataKind: 'real',
    startedAtUTC: '2026-11-04T15:54:00Z', finishedAtUTC: '2026-11-04T15:55:00Z',
    realTests: [{ name: '内存夹具，仅测验证器', status: 'pass', dataKind: 'real', actual: { n: 2, extra: 1 }, expected: { n: 2 } }],
    summary: { realPassed: 1, realFailed: 0, failures: [], artifactCount: 0, syntheticSuitesPassed: 0 }, artifacts: [], syntheticSuites: [],
    inputs: Object.fromEntries(['web/dataset.js', 'web/experiment.js', 'web/index.html', 'web/app.js', 'web/core.js', 'web/style.css', 'src/analyze.js', 'src/render_figures.py', 'results/analysis.json'].map(p => [p, { sha256: '夹具，不核验磁盘' }])) };
}
test('近似数值、字典子集与等长数组遵循原报告核验口径', () => {
  assert(R.close({ a: [1, null], extra: 3 }, { a: [1 + 1e-10, null] }));
  assert(!R.close([1, 2], [1]));
  assert(!R.close({}, { missing: null }));
});
test('数值比较不接受字符串、NaN、Infinity或显著误差', () => {
  assert(!R.close('1', 1)); assert(!R.close(NaN, 0)); assert(!R.close(Infinity, Infinity));
  assert(!R.close(1.01, 1)); assert(!R.close(false, 0)); assert(!R.close([], {}));
});
test('验证器接受自洽内存夹具但不把它写成真实证据', () => {
  assert.deepEqual(R.reportStructure(reportFixture()), { realPassed: 1, realFailed: 0, artifactCount: 0, historicalSyntheticSuites: [] });
});
test('拒绝篡改实际值、通过数、失败数和总状态', () => {
  for (const mutate of [r => { r.realTests[0].actual.n = 9; }, r => { r.summary.realPassed = 146; },
    r => { r.summary.realFailed = 1; }, r => { r.status = 'fail'; }, r => { r.summary.failures.push('异常'); }]) {
    const r = reportFixture(); mutate(r); assert.throws(() => R.reportStructure(r));
  }
});
test('拒绝合成标记冒充真实测试与空验收报告', () => {
  const r = reportFixture(); r.realTests[0].dataKind = 'synthetic'; assert.throws(() => R.reportStructure(r));
  const empty = reportFixture(); empty.realTests = []; empty.summary.realPassed = 0; assert.throws(() => R.reportStructure(empty));
});
test('拒绝缺少实际值、输入清单、逆序时间或执行错误', () => {
  for (const mutate of [r => { delete r.realTests[0].actual; }, r => { delete r.inputs['web/app.js']; },
    r => { r.finishedAtUTC = '2026-11-03T00:00:00Z'; }, r => { r.executionError = { message: '失败' }; }]) {
    const r = reportFixture(); mutate(r); assert.throws(() => R.reportStructure(r));
  }
});
test('复现比较只排除环境和实测时长，保留预测、种子与null指标', () => {
  const a = { software: { node: '旧环境' }, timing: { totalSeconds: 9 }, fitSeconds: 1, seed: 7, predictions: [1, 2], metrics: { WAPE: .2, R2: null }, scope: '部署模型' };
  const b = { ...a, software: { node: '新环境' }, timing: { totalSeconds: 3 }, fitSeconds: 2 };
  assert.deepEqual(R.stable(a), R.stable(b));
  assert.notDeepEqual(R.stable(a), R.stable({ ...b, seed: 8 }));
  assert.notDeepEqual(R.stable(a), R.stable({ ...b, predictions: [1, 3] }));
  assert.equal(R.stable(a).metrics.WAPE, .2); assert.equal(R.stable(a).metrics.R2, null);
});
test('官方脚本缺失只报告受限计划，不解析CSV或执行导入', () => {
  const plan = R.importPlan(require.resolve('./reproduce.test.js') + '.missing');
  assert.equal(plan.status, 'not-executed'); assert.equal(plan.executableInCurrentScope, false);
  assert.equal(plan.officialScript.exists, false); assert.equal(plan.oldWorkbook.allowedAsInput, false);
  assert.equal(plan.oldWorkbook.basis, '用户明确提供；未打开工作簿重新计数');
  assert(plan.commandTemplates.every(c => c.executed === false && c.arguments.includes('-c')));
  assert(plan.blockers.length > 0); assert.equal(plan.originalBuild.executed, false);
});
test('命令白名单拒绝未知动作和附加参数，不隐式启动计算或服务', () => {
  assert.throws(() => R.main(['server']), /未知命令/);
  assert.throws(() => R.main(['reproduce', '--write']), /额外参数/);
  assert.throws(() => R.main(['validate', '--force']), /只接受/);
  assert.throws(() => R.main(['import-plan', '--run']), /只接受/);
  assert(R.main(['help']).note.includes('不启动server'));
});
