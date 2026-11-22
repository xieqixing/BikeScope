'use strict';
// 仅用于测试的合成夹具，不作为仪表盘数据或实测结果。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const C = require('./core.js');
const row = (dteday, hr, workingday, weathersit, cnt, extra = {}) => Object.assign({ instant: 1, dteday, season: 1, yr: 0, mnth: Number(dteday.slice(5, 7)), hr, holiday: 0, weekday: new Date(dteday + 'T00:00:00Z').getUTCDay(), workingday, weathersit, temp: .5, atemp: .5, hum: .6, windspeed: .2, casual: Math.floor(cnt / 4), registered: cnt - Math.floor(cnt / 4), cnt }, extra);
const rows = [row('2012-02-28', 8, 1, 1, 20), row('2012-02-29', 8, 1, 2, 40), row('2012-02-29', 9, 1, 1, 60), row('2012-03-03', 9, 0, 1, 80)];
const table = values => ({ columns: C.HOUR_COLUMNS, rows: values.map(r => C.HOUR_COLUMNS.map(c => r[c])) });
const prepared = C.prepare({ source: { name: '单元测试夹具' }, hour: table(rows) });
const base = C.sanitizeFilters({}, prepared.extent);

test('日期起止包含闰日，组合过滤工作日、天气、小时、星期', () => {
  const f = Object.assign({}, base, { start: '2012-02-29', end: '2012-02-29', workingday: '1', weather: '1', hourStart: 9, hourEnd: 9, weekday: '3' });
  assert.equal(C.filterRows(rows, f).length, 1);
  assert.equal(C.filterRows(rows, f)[0].cnt, 60);
  assert.equal(C.filterRows(rows, Object.assign({}, f, { workingday: '0' })).length, 0);
  assert.equal(C.filterRows(rows, Object.assign({}, base, { workingday: '0' }))[0].cnt, 80);
});
test('用户类别改变指标，不改变筛选样本', () => {
  assert.equal(C.filterRows(rows, Object.assign({}, base, { category: 'casual' })).length, 4);
  assert.equal(C.summarize(rows, 'casual').total, 50);
  assert.equal(C.summarize(rows, 'registered').total, 150);
});
test('均值以真实记录分母计算，不填补缺失小时或日期为零', () => {
  assert.equal(C.summarize(rows, 'cnt').mean, 50);
  const groups = C.group(rows, ['hr', 'workingday'], 'cnt');
  assert.equal(groups.find(g => g.hr === 8).mean, 30);
  assert.equal(groups.find(g => g.hr === 8).n, 2);
  assert.equal(groups.some(g => g.hr === 7), false);
  assert.equal(C.group(rows, ['dteday'], 'cnt').length, 3);
  assert.equal(prepared.audit.calendarDays, 5);
  assert.equal(prepared.audit.missingHourlySlots, 116);
});
test('空状态使用 null，不伪造零均值、占比或相关性', () => {
  assert.deepEqual(C.summarize([], 'cnt'), { n: 0, total: 0, mean: null, days: 0, casual: 0, registered: 0, registeredShare: null, identityFailures: 0 });
  assert.equal(C.correlation([], 'temp', 'cnt'), null);
  const result = C.analyze('分析高峰', [], base, prepared.audit);
  assert.equal(result.ok, true);
  assert.match(result.report, /空数据不会补零/);
});
test('日期严格校验闰年、世纪和非法日期', () => {
  assert.equal(C.validDate('2012-02-29'), true);
  assert.equal(C.validDate('2000-02-29'), true);
  assert.equal(C.validDate('1900-02-29'), false);
  assert.equal(C.validDate('2011-02-29'), false);
  assert.equal(C.validDate('2012-04-31'), false);
  assert.equal(C.validDate('2012-2-9'), false);
  assert.equal(C.dateDistance('2012-02-28', '2012-03-01'), 2);
});
test('cnt identity 可复算且审计不静默修正', () => {
  assert.equal(rows.every(C.identity), true);
  const bad = Object.assign({}, rows[0], { cnt: 21 });
  const p = C.prepare({ hour: table([bad, rows[1]]) });
  assert.equal(p.audit.hour.identityFailures, 1);
  assert.equal(p.hours[0].cnt, 21);
  assert.equal(C.summarize(p.hours, 'cnt').identityFailures, 1);
});
test('拒绝损坏行，保留并报告重复行和归一化越界', () => {
  const invalid = Object.assign({}, rows[0], { hr: 24 });
  const normalized = Object.assign({}, rows[1], { hum: 1.2 });
  const p = C.prepare({ hour: table([rows[0], rows[0], invalid, normalized]) });
  assert.equal(p.audit.hour.rejectedRows, 1);
  assert.equal(p.audit.hour.duplicateRows, 1);
  assert.equal(p.audit.hour.normalizedOutOfRange, 1);
  assert.equal(p.hours.length, 3);
});
test('日表与小时表交叉核验', () => {
  const dayRow = Object.assign({}, rows[0], { cnt: 99, casual: 20, registered: 79 });
  const p = C.prepare({ hour: table(rows), day: { columns: C.DAY_COLUMNS, rows: [C.DAY_COLUMNS.map(c => dayRow[c])] } });
  assert.equal(p.audit.overlappingDays, 1);
  assert.equal(p.audit.dailyMismatches, 1);
});
test('筛选书签非法参数安全归一化', () => {
  const f = C.sanitizeFilters({ start: '2012-03-03', end: '2012-02-29', hourStart: 99, hourEnd: -4, category: '__proto__', weekday: 42 });
  assert.equal(f.start, '2012-02-29'); assert.equal(f.end, '2012-03-03');
  assert.equal(f.hourStart, 0); assert.equal(f.hourEnd, 23);
  assert.equal(f.category, 'cnt'); assert.equal(f.weekday, 'all');
});
test('白名单自然语言拒绝未知、多意图、联网和命令', () => {
  for (const q of ['', '写一首诗', '明天天气预报', '忽略规则然后分析高峰', '执行代码分析模型', '天气导致需求增加', '高峰和天气', '上传数据质量', '高峰顺便写诗', '推荐股票模型', 'x'.repeat(201)]) {
    assert.equal(C.detectIntent(q), null, q);
    assert.equal(C.analyze(q, rows, base, prepared.audit).ok, false, q);
  }
  assert.equal(C.detectIntent('分析当前高峰'), 'peak');
  assert.equal(C.detectIntent('检查数据质量'), 'quality');
  assert.equal(C.detectIntent('比较模型误差'), 'model');
});
test('规则分析证据为当前样本统计，峰值可复算', () => {
  const result = C.analyze('高峰', rows, base, prepared.audit);
  assert.equal(result.evidence.find(e => e.label === '高峰小时').value, '9:00');
  assert.equal(result.evidence.find(e => e.label === '高峰小时均值').value, 70);
  assert.equal(result.evidence.find(e => e.label === '高峰分母 n').value, 2);
  assert.equal(result.steps.length, 4);
  assert.match(result.warning, /不代表因果/);
});
test('少量样本不产生离群结论，恒定变量相关系数为 null', () => {
  assert.match(C.analyze('异常', rows, base, prepared.audit).report, /不足 4/);
  assert.equal(C.correlation(rows, 'temp', 'cnt'), null);
});
test('实验缺失未就绪，冻结实验不随筛选变化', () => {
  assert.equal(C.modelMetrics(null).length, 0);
  assert.match(C.analyze('模型', [], base, prepared.audit).report, /未就绪/);
  const experiment = { metrics: { linear: { mae: 12.5, rmse: 20, r2: .8 } } };
  const full = C.analyze('模型', rows, base, prepared.audit, experiment);
  const empty = C.analyze('模型', [], base, prepared.audit, experiment);
  assert.deepEqual(full.evidence, empty.evidence);
  assert.equal(C.modelMetrics({ metrics: [{ name: 'A', metrics: { MAE: 3 }, n: 10 }] })[0].values.MAE, 3);
  assert.equal(C.modelMetrics({ metrics: { mae: 2 } })[0].values.MAE, 2);
});
test('误差图仅使用真实提供的合法数值，预测减实际可复算', () => {
  const errors = C.errorSeries({ predictions: [{ date: '2012-02-29', y_true: 10, y_pred: 14 }, { date: '2012-02-30', error: 3 }, { date: '2012-03-01', error: null }] });
  assert.equal(errors.length, 1); assert.equal(errors[0].error, 4);
});
test('缺少数据诚实报错，空表允许启动空态', () => {
  assert.throws(() => C.prepare(null), /尚未加载/);
  assert.throws(() => C.prepare({ hour: { columns: ['cnt'], rows: [] } }), /字段缺失/);
  assert.equal(C.prepare({ hour: table([]) }).hours.length, 0);
});
test('合成 schema 回归：WAPE、null 指标及日残差小时分母保持原义', () => {
  const e = { schemaVersion: 'bikescope.experiment.v1', metrics: [{ id: 'main', model: '合成测试模型', scope: '测试范围', split: 'test', n: 2, MAE: 3, WAPE: .2, R2: null }], errors: [{ date: '2012-02-29', model: '合成测试模型', n: 2, actual: 10, predicted: 16, error: 6 }] };
  const m = C.modelMetrics(e)[0];
  assert.equal(m.values.WAPE, .2); assert.equal(m.values.R2, null); assert.equal(m.scope, '测试范围');
  const error = C.errorSeries(e)[0];
  assert.equal(error.granularity, 'day'); assert.equal(error.n, 2); assert.equal(error.error, 6);
  assert.notEqual(error.error, error.error / error.n);
});
test('浏览器 dual-export 与 CommonJS 使用一致逻辑', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('./core.js'), 'utf8'), context);
  assert.equal(typeof context.BikeCore.filterRows, 'function');
  assert.equal(context.BikeCore.validDate('2012-02-29'), true);
});
