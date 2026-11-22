'use strict';
// 合成夹具只用于断言，绝不写 results、web/experiment.js 或 figures 业务产物。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('./analyze.js');
const Core = require('../web/core.js');

function rowAt(timestamp, cnt = 20) {
  const d = new Date(timestamp), date = d.toISOString().slice(0, 10), weekday = d.getUTCDay();
  const casual = Math.floor(cnt / 4), registered = cnt - casual;
  return { instant: 1, dteday: date, season: Math.floor(d.getUTCMonth() / 3) + 1, yr: d.getUTCFullYear() - 2011,
    mnth: d.getUTCMonth() + 1, hr: d.getUTCHours(), holiday: 0, weekday,
    workingday: weekday === 0 || weekday === 6 ? 0 : 1, weathersit: 1 + (d.getUTCHours() % 3),
    temp: .2 + .02 * d.getUTCHours(), atemp: .25 + .01 * d.getUTCHours(), hum: .6, windspeed: .12,
    casual, registered, cnt, timestamp };
}
function fixture(segments = [['2011-01-01', 24]]) {
  const rows = [];
  for (const [start, n] of segments) {
    const base = Date.parse(start + 'T00:00:00Z');
    for (let h = 0; h < n; h++) {
      const r = rowAt(base + h * A.HOUR, 30 + (h % 24) * 3 + Math.floor(h / 24) % 9);
      r.instant = rows.length + 1;
      rows.push(r);
    }
  }
  const days = new Map();
  for (const r of rows) {
    if (!days.has(r.dteday)) days.set(r.dteday, { ...r, instant: days.size + 1, cnt: 0, casual: 0, registered: 0 });
    const d = days.get(r.dteday); ['cnt', 'casual', 'registered'].forEach(c => { d[c] += r[c]; });
  }
  return { source: { kind: '仅用于测试的合成夹具，禁止作为业务数据输出' },
    hour: { columns: [...Core.HOUR_COLUMNS], rows: rows.map(r => Core.HOUR_COLUMNS.map(c => r[c])) },
    day: { columns: [...Core.DAY_COLUMNS], rows: [...days.values()].map(r => Core.DAY_COLUMNS.map(c => r[c])) } };
}
const col = (data, table, name) => data[table].columns.indexOf(name);
const SMALL_CONFIGS = [
  { trees: 3, maxDepth: 5, minLeaf: 3, maxFeatures: 4, thresholds: 2 },
  { trees: 4, maxDepth: 6, minLeaf: 2, maxFeatures: 5, thresholds: 2 }
];
function experimentFixture() {
  return fixture([['2011-01-01', 24 * 10], ['2011-12-20', 24 * 10],
    ['2012-01-01', 24 * 3], ['2012-06-28', 24 * 3], ['2012-07-01', 24 * 8]]);
}
function withTempDataset(code, run) {
  assert(fs.statSync(os.tmpdir()).isDirectory());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bikescope-engine-test-'));
  const filename = path.join(directory, 'dataset.js');
  // 按本次工程验证边界保留系统临时夹具，不删除或移动任何文件。
  fs.writeFileSync(filename, code, 'utf8');
  return run(filename);
}

test('vm 读取 window.BIKE_DATA，保留原始 schema 并记录 SHA-256', () => {
  const data = fixture();
  withTempDataset('window.BIKE_DATA=' + JSON.stringify(data) + ';', filename => {
    const loaded = A.loadDataset(filename);
    assert.deepEqual(loaded.data, data);
    assert.match(loaded.sha256, /^[a-f0-9]{64}$/);
    assert(loaded.bytes > 0);
  });
});
test('vm 不开放 process、require 或动态代码生成', () => {
  withTempDataset('window.BIKE_DATA={processType:typeof process,requireType:typeof require};', filename => {
    assert.deepEqual(A.loadDataset(filename).data, { processType: 'undefined', requireType: 'undefined' });
  });
  withTempDataset('eval("window.BIKE_DATA={}")', filename => assert.throws(() => A.loadDataset(filename)));
  withTempDataset('window.BIKE_DATA={};while(true){}', filename => assert.throws(() => A.loadDataset(filename), /timed out/));
});
test('vm 缺少数据赋值时明确报错', () => {
  withTempDataset('window.other={};', filename => assert.throws(() => A.loadDataset(filename), /BIKE_DATA/));
});
test('完整一天三度量逐项勾稽与记录数审计', () => {
  const p = A.auditDataset(fixture());
  assert.equal(p.audit.hour.rawRows, 24);
  assert.equal(p.audit.day.rawRows, 1);
  assert.equal(p.audit.missingHourlySlots, 0);
  assert.equal(p.audit.reconciliation.n, 1);
  assert.equal(p.audit.reconciliation.matchedDays, 1);
  for (const c of ['cnt', 'casual', 'registered']) assert.equal(p.audit.dailyReconciliation[0].checks[c].delta, 0);
  assert(p.audit.experimentAllowed);
  assert.equal(p.audit.expectedReference.matches.dailyRows, false);
});
test('731日逐项三度量勾稽与165真实时间槽空洞算法（内存合成夹具）', () => {
  const data = fixture([['2011-01-01', 731 * 24]]);
  const hi = Object.fromEntries(data.hour.columns.map((c, i) => [c, i])), di = Object.fromEntries(data.day.columns.map((c, i) => [c, i]));
  const days = new Map(data.day.rows.map(r => [r[di.dteday], r]));
  for (let i = 164; i >= 0; i--) {
    const removed = data.hour.rows.splice(i * 97 + 5, 1)[0], day = days.get(removed[hi.dteday]);
    for (const c of ['cnt', 'casual', 'registered']) day[di[c]] -= removed[hi[c]];
  }
  const p = A.auditDataset(data);
  assert.equal(p.audit.hour.rawRows, 17379);
  assert.equal(p.audit.day.rawRows, 731);
  assert.equal(p.audit.calendarDays, 731);
  assert.equal(p.audit.missingHourlySlots, 165);
  assert.equal(p.audit.missingHourlyTimestamps.length, 165);
  assert.equal(p.audit.reconciliation.matchedDays, 731);
  assert.deepEqual(p.audit.reconciliation.mismatchesByMeasure, { cnt: 0, casual: 0, registered: 0 });
  assert(p.audit.experimentAllowed);
});
test('时间空洞明确列出 timestamp，无补零或造行', () => {
  const data = fixture();
  const removed = data.hour.rows.splice(5, 1)[0];
  for (const c of ['cnt', 'casual', 'registered']) data.day.rows[0][col(data, 'day', c)] -= removed[col(data, 'hour', c)];
  const p = A.auditDataset(data);
  assert.equal(p.rows.length, 23);
  assert.deepEqual(p.audit.missingHourlyTimestamps, ['2011-01-01T05:00:00Z']);
  assert.deepEqual(p.audit.gapRuns, [{ start: '2011-01-01T05:00:00Z', end: '2011-01-01T05:00:00Z', n: 1 }]);
  assert(p.audit.experimentAllowed);
});
test('缺失、非数值、重复行与重复时间键分别报告并阻断', () => {
  const data = fixture();
  data.hour.rows.push([...data.hour.rows[0]]);
  data.hour.rows[1][col(data, 'hour', 'temp')] = null;
  data.hour.rows[2][col(data, 'hour', 'hum')] = '0.6';
  const p = A.auditDataset(data);
  assert.equal(p.audit.hour.missingByColumn.temp, 1);
  assert.equal(p.audit.hour.invalidNumericCells.length, 1);
  assert.equal(p.audit.hour.rejectedRows, 2);
  assert.equal(p.audit.hour.duplicateRows, 1);
  assert.equal(p.audit.hour.duplicateKeys, 1);
  assert.equal(p.audit.experimentAllowed, false);
});
test('instant 标识重复与工作日假日编码矛盾分别审计', () => {
  const data = fixture([['2011-01-03', 24]]);
  data.hour.rows[1][col(data, 'hour', 'instant')] = 1;
  data.hour.rows[2][col(data, 'hour', 'holiday')] = 1;
  const p = A.auditDataset(data);
  assert.equal(p.audit.hour.duplicateRows, 0);
  assert.equal(p.audit.hour.duplicateKeys, 0);
  assert.equal(p.audit.hour.duplicateIdentifiers, 1);
  assert.equal(p.audit.hour.dictionaryConflicts[0].type, 'workingdayEncoding');
  assert.equal(p.audit.experimentAllowed, false);
});
test('日期非法、行宽错误、字段重复拒绝', () => {
  const data = fixture();
  data.hour.rows[0][col(data, 'hour', 'dteday')] = '2011-02-30';
  data.hour.rows[1].pop();
  assert.equal(A.auditDataset(data).audit.hour.rejectedRows, 2);
  data.hour.columns.push('cnt');
  assert.throws(() => A.auditDataset(data), /字段/);
});
test('cnt 恒等式错误与三度量交叉核对互补', () => {
  const data = fixture();
  data.day.rows[0][col(data, 'day', 'casual')]++;
  data.day.rows[0][col(data, 'day', 'registered')]--;
  const p = A.auditDataset(data);
  assert.equal(p.audit.day.identityFailures, 0);
  assert.equal(p.audit.reconciliation.mismatchesByMeasure.cnt, 0);
  assert.equal(p.audit.reconciliation.mismatchesByMeasure.casual, 1);
  assert.equal(p.audit.reconciliation.mismatchesByMeasure.registered, 1);
  assert.equal(p.audit.experimentAllowed, false);
  data.hour.rows[0][col(data, 'hour', 'cnt')]++;
  assert.equal(A.auditDataset(data).audit.hour.identityFailures, 1);
});
test('字典冲突只报告，不换算摄氏温度、不猜自然季节', () => {
  const data = fixture();
  const p = A.auditDataset(data);
  assert(p.audit.dictionary.policy.includes('不推断摄氏温度'));
  assert.equal(p.audit.dictionary.seasons[0].label, '季节编码 1');
  data.hour.rows[0][col(data, 'hour', 'temp')] = 32;
  data.hour.rows[1][col(data, 'hour', 'weekday')] = 0;
  const bad = A.auditDataset(data);
  assert.equal(bad.rows[0].temp, 32);
  assert.equal(bad.audit.hour.dictionaryConflicts.length, 2);
  assert.equal(bad.audit.experimentAllowed, false);
});
test('EDA 固定24月、48小时工作日组、168热图单元，空组为 null', () => {
  const p = A.auditDataset(fixture()), e = A.eda(p);
  assert.equal(e.monthly.length, 24);
  assert.equal(e.hourly.length, 48);
  assert.equal(e.heatmap.length, 168);
  assert.equal(e.weather.length, 4);
  assert.equal(e.monthly[0].n, 24);
  assert.equal(e.monthly[1].n, 0);
  assert.equal(e.monthly[1].sums.cnt, null);
  assert.equal(e.weather[3].n, 0);
  assert.equal(e.weather[3].means.cnt, null);
  assert.equal(e.hourly.find(g => g.workingday === 0 && g.hr === 7).means.cnt, 51);
  assert.equal(e.pearson.find(p => p.feature === 'hum').r, null);
});
test('分位数线性插值、Pearson 和空指标定义', () => {
  assert.equal(A.quantile([0, 10, 20, 30], .25), 7.5);
  assert.equal(A.quantile([], .5), null);
  assert.equal(Core.correlation([{ x: 1, y: 3 }, { x: 2, y: 6 }, { x: 3, y: 9 }], 'x', 'y'), 1);
  assert.deepEqual(A.metrics([], []), { n: 0, MAE: null, RMSE: null, R2: null, WAPE: null });
  const m = A.metrics([1, 2, 3], [2, 2, 2]);
  assert.equal(m.MAE, 2 / 3);
  assert.equal(m.RMSE, Math.sqrt(2 / 3));
  assert.equal(m.R2, 0);
  assert.equal(m.WAPE, 1 / 3);
  assert.equal(A.metrics([0, 0], [1, 1]).WAPE, null);
  assert.equal(A.metrics([1, 1], [2, 2]).R2, null);
});
test('固定时间边界分割，不按数组比例切分', () => {
  const p = A.auditDataset(experimentFixture()), s = A.splitRows(p.rows);
  assert.equal(s.train.length, 480);
  assert.equal(s.val.length, 144);
  assert.equal(s.test.length, 192);
  assert(s.train.every(r => r.dteday.startsWith('2011')));
  assert.equal(s.test[0].dteday, '2012-07-01');
  assert.throws(() => A.splitRows(A.auditDataset(fixture()).rows), /均须/);
});
test('真实 t−24/t−168 滞后，前24小时实际 n，绝不取前24行', () => {
  const base = Date.parse('2011-01-01T00:00:00Z');
  const rows = [rowAt(base, 5), rowAt(base + A.HOUR, 9), rowAt(base + 24 * A.HOUR, 13), rowAt(base + 168 * A.HOUR, 40)];
  const f = A.makeFeatures(rows, 99);
  assert.equal(f.features[2].main[8], 5);
  assert.equal(f.features[2].main[10], 7);
  assert.equal(f.features[2].main[13], 2);
  assert.equal(f.features[3].main[8], 99);
  assert.equal(f.features[3].main[9], 5);
  assert.equal(f.features[3].seasonal, 5);
  assert.equal(f.features[3].main[10], 99);
  assert.equal(f.features[3].main[13], 0);
  assert(f.provenance.maxHistoryOffsetHours < 0);
});
test('改变当前/未来需求不会改变当前主特征，改变过去值会改变合法滞后', () => {
  const base = Date.parse('2012-07-01T00:00:00Z');
  const rows = Array.from({ length: 200 }, (_, h) => rowAt(base + h * A.HOUR, 10 + h));
  const before = A.makeFeatures(rows, 30).features[175].main;
  const changed = rows.map((r, i) => i >= 175 ? { ...r, cnt: r.cnt + 99999, casual: 50000, registered: 50000 } : { ...r });
  assert.deepEqual(A.makeFeatures(changed, 30).features[175].main, before);
  changed[151].cnt += 7;
  assert.equal(A.makeFeatures(changed, 30).features[175].main[8], before[8] + 7);
});
test('主特征不受当前天气、casual、registered 和 instant 影响', () => {
  const base = Date.parse('2012-07-01T00:00:00Z');
  const rows = Array.from({ length: 180 }, (_, h) => rowAt(base + h * A.HOUR));
  const before = A.makeFeatures(rows, 20).features[175];
  const changed = rows.map(r => ({ ...r }));
  Object.assign(changed[175], { casual: 99999, registered: 88888, instant: 77777, temp: .9, atemp: .85, hum: .4, windspeed: .5, weathersit: 4 });
  const after = A.makeFeatures(changed, 20).features[175];
  assert.deepEqual(after.main, before.main);
  assert.notDeepEqual(after.weather, before.weather);
  assert(!A.CALENDAR_FEATURES.includes('casual') && !A.LAG_FEATURES.includes('cnt'));
});
test('calendar baseline 只拟合训练均值，未知组回退训练均值', () => {
  const base = Date.parse('2011-01-01T00:00:00Z'), train = [rowAt(base, 10), rowAt(base + A.DAY, 30)];
  const model = A.calendarBaseline(train);
  assert.equal(model.trainingMean, 20);
  const future = { ...rowAt(Date.parse('2012-07-01T00:00:00Z'), 999999), hr: 0, workingday: 0 };
  assert.deepEqual(model.predict([future]), [20]);
  assert.deepEqual(model.predict([{ ...future, hr: 22 }]), [20]);
});
test('Extra-Trees 可复现，预测有限非负，能学习非恒定模式', () => {
  const X = Array.from({ length: 80 }, (_, i) => [i % 20, Math.floor(i / 20)]), y = X.map(x => 2 * x[0] + 10 * x[1]);
  const model = A.trainForest(X, y, SMALL_CONFIGS[1], 7), same = A.trainForest(X, y, SMALL_CONFIGS[1], 7);
  const p = A.predictForest(model, X);
  assert.deepEqual(model, same);
  assert(p.every(x => Number.isFinite(x) && x >= 0));
  assert(A.metrics(y, p).MAE < A.metrics(y, y.map(() => y.reduce((s, a) => s + a, 0) / y.length)).MAE);
  assert(model.nodes > model.trees.length);
});
let cached;
function getExperiment() {
  if (!cached) {
    const p = A.auditDataset(experimentFixture());
    cached = { p, e: A.runExperiment(p, { configs: SMALL_CONFIGS, seed: 123, permutationRepeats: 3 }) };
  }
  return cached;
}
test('六次验证候选、选择冻结、五模型完全相同测试集合', () => {
  const { e } = getExperiment();
  assert.equal(e.tuning.trials.length, 6);
  assert.equal(e.tuning.candidates.length, 2);
  assert.equal(e.tuning.selected.length, 3);
  assert.equal(e.metrics.length, 5);
  assert.equal(e.tuning.refitTrainPlusValidation, false);
  assert(e.tuning.frozenBeforeTest);
  for (const selected of e.tuning.selected) {
    const trials = e.tuning.trials.filter(t => t.model === selected.model);
    assert.equal(trials[selected.candidate].validation.MAE, Math.min(...trials.map(t => t.validation.MAE)));
  }
  assert(e.metrics.every(m => m.n === 192 && m.testRowHash === e.metrics[0].testRowHash));
  assert(e.leakageAssertions.passed && e.leakageAssertions.identicalTestRowsAssertion);
  assert.equal(e.leakageAssertions.testUsedForParameterSelection, false);
  assert.equal(e.leakageAssertions.currentWeatherInMain, false);
  assert(e.leakageAssertions.history.maxHistoryOffsetHours < 0);
});
test('改测试实际需求不会改变验证指标与冻结超参数', () => {
  const original = experimentFixture(), altered = structuredClone(original);
  const hi = Object.fromEntries(altered.hour.columns.map((c, i) => [c, i])), di = Object.fromEntries(altered.day.columns.map((c, i) => [c, i]));
  for (const r of altered.hour.rows) if (r[hi.dteday] >= '2012-07-01') { r[hi.cnt] += 1000; r[hi.registered] += 1000; }
  for (const r of altered.day.rows) if (r[di.dteday] >= '2012-07-01') { r[di.cnt] += 24000; r[di.registered] += 24000; }
  const other = A.runExperiment(A.auditDataset(altered), { configs: SMALL_CONFIGS, seed: 123, permutationRepeats: 1 });
  const { e } = getExperiment();
  assert.deepEqual(other.tuning.selected, e.tuning.selected);
  assert.deepEqual(other.tuning.trials.map(t => t.validation), e.tuning.trials.map(t => t.validation));
  // 后续测试预测变化是合法滚动真实历史，不把它误判为未来泄漏。
  assert.equal(other.predictions[0].predicted, e.predictions[0].predicted);
  assert.notEqual(other.predictions[30].predicted, e.predictions[30].predicted);
});
test('分层含空天气组，逐日实际预测与小时误差准确勾稽', () => {
  const { e } = getExperiment();
  assert.equal(e.stratified.main.weather.length, 4);
  assert.equal(e.stratified.main.hr.length, 24);
  assert.equal(e.stratified.main.weekType.length, 2);
  assert.equal(e.stratified.main.weekday.length, 7);
  assert.equal(e.stratified.main.weather[3].n, 0);
  assert.equal(e.stratified.main.weather[3].MAE, null);
  const d = e.dailyPredictions.main[0], rows = e.predictions.filter(r => r.date === d.date);
  assert.equal(d.n, 24);
  assert.equal(d.actual, rows.reduce((s, r) => s + r.actual, 0));
  assert.equal(d.predicted, rows.reduce((s, r) => s + r.predicted, 0));
  assert.equal(d.error, d.predicted - d.actual);
  assert.equal(e.dailyMetrics.main.n, 8);
  assert.equal(e.errors.length, 8);
});
test('置换重要性明确不是 SHAP；随机种子与指标可以复现', () => {
  const { p, e } = getExperiment(), other = A.runExperiment(p, { configs: SMALL_CONFIGS, seed: 123, permutationRepeats: 3 });
  assert.equal(e.permutationImportance.features.length, 14);
  assert.equal(e.permutationImportance.repeatCount, 3);
  assert(e.permutationImportance.method.includes('不是 SHAP'));
  assert.deepEqual(other.predictions, e.predictions);
  assert.deepEqual(other.permutationImportance, e.permutationImportance);
  assert(e.timing.experimentSeconds > 0 && e.timing.permutationSeconds > 0);
  assert(e.tuning.trials.every(t => t.fitSeconds > 0));
});
test('schema 可 JSON 序列化并兼容 web/core.js 实验读取', () => {
  const { e } = getExperiment(), serialized = JSON.parse(JSON.stringify(e));
  assert.equal(serialized.schemaVersion, 'bikescope.experiment.v1');
  assert.equal(Core.modelMetrics(serialized).length, 5);
  assert.equal(Core.errorSeries(serialized).length, 8);
  assert.deepEqual(serialized.metrics.map(m => m.MAE), e.metrics.map(m => m.MAE));
});
test('至少六幅明底暗字中文 SVG，只在内存检查，不发布夹具图', () => {
  const { p, e } = getExperiment(), analysis = { audit: p.audit, eda: A.eda(p), input: { sha256: '测试夹具' }, timing: { computeSeconds: .1 } };
  const graphics = A.figures(analysis, e);
  assert.equal(Object.keys(graphics).length, 9);
  for (const [name, code] of Object.entries(graphics)) {
    assert(name.endsWith('.svg'));
    assert(code.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert(code.includes('fill="#fff"'));
    assert(code.includes('fill:#172536'));
    assert(code.includes('图'));
    assert(!code.includes('NaN') && !code.includes('undefined') && !code.includes('Infinity'));
  }
  const summary = A.summaryText(analysis, e);
  assert(summary.includes('只引用本次输入计算值'));
  assert(summary.includes('不代表因果'));
  assert(summary.includes('随机种子 123'));
});
test('审计阻断不训练，不生成合成业务数据', () => {
  const data = fixture(); data.hour.rows[0][col(data, 'hour', 'cnt')]++;
  const result = A.analyzeData(data, { configs: SMALL_CONFIGS });
  assert.equal(result.experiment, null);
  assert.equal(result.analysis.schemaVersion, 'bikescope.analysis.v1');
  assert(result.analysis.audit.blocking.length);
  assert.throws(() => A.runExperiment(A.auditDataset(data)), /审计阻断/);
});
