import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDataset, runExperiment, metrics, makeFeatures, buildFigures } from '../src/engine.mjs';
import { auditDataset, dateAdd, DATASET_SCHEMA_VERSION, V2_HOUR_COLUMNS, V2_DAY_COLUMNS, WEATHER_LABELS } from '../../core/src/index.mjs';

function synthetic({ days = 200, weather = false, start = '2026-01-01' } = {}) {
  const originYear = Number(start.slice(0, 4));
  const hourRows = [], dayRows = [];
  for (let d = 0; d < days; d++) {
    const date = dateAdd(start, d);
    const t = Date.parse(date + 'T00:00:00Z'), js = new Date(t);
    const weekday = js.getUTCDay(), workingday = weekday === 0 || weekday === 6 ? 0 : 1;
    let dayTotal = 0;
    for (let hr = 0; hr < 24; hr++) {
      const cnt = Math.round(30 + (workingday ? 120 : 40) * Math.exp(-Math.abs(hr - (workingday ? 8 : 13))) + (d % 11));
      hourRows.push([date, hr, weekday, workingday, js.getUTCMonth() + 1, js.getUTCFullYear() - originYear,
        Math.floor((t - Date.UTC(js.getUTCFullYear(), 0, 1)) / 86400000) + 1,
        Math.floor((t - Date.UTC(originYear, 0, 1)) / 86400000),
        null, 0, weather ? 1 : null, weather ? .5 : null, null, weather ? .5 : null, weather ? .2 : null,
        Math.round(cnt * .25), cnt - Math.round(cnt * .25), cnt]);
      dayTotal += cnt;
    }
    dayRows.push([date, weekday, workingday, js.getUTCMonth() + 1, js.getUTCFullYear() - originYear,
      Math.floor((t - Date.UTC(js.getUTCFullYear(), 0, 1)) / 86400000) + 1,
      Math.floor((t - Date.UTC(originYear, 0, 1)) / 86400000),
      null, 0, weather ? 1 : null, weather ? .5 : null, null, weather ? .5 : null, weather ? .2 : null,
      null, null, dayTotal]);
  }
  return {
    schemaVersion: DATASET_SCHEMA_VERSION, id: 'engine-fixture', label: '引擎测试夹具',
    source: { name: '合成夹具', url: '', license: 'n/a', period: '' },
    capabilities: { hasWeather: weather, hasUserSplit: false, hasHoliday: false, timezone: 'unspecified' },
    extent: [start, dateAdd(start, days - 1)],
    hour: { columns: V2_HOUR_COLUMNS, rows: hourRows },
    day: { columns: V2_DAY_COLUMNS, rows: dayRows }
  };
}

test('指标定义可复算且空集合返回 null', () => {
  const m = metrics([10, 20, 30], [12, 18, 33]);
  assert.equal(m.MAE, 7 / 3);
  assert.equal(m.RMSE.toFixed(4), Math.sqrt((4 + 4 + 9) / 3).toFixed(4));
  assert.equal(m.n, 3);
  assert.equal(metrics([], []).MAE, null);
});

test('引擎对 2026 合成数据完整运行，不依赖硬编码年份', () => {
  const ds = synthetic();
  const result = analyzeDataset(ds);
  assert.equal(result.status, 'complete');
  assert.equal(result.audit.ok, true);
  assert.equal(result.dataset.extent[0], '2026-01-01');
  assert.equal(result.experiment.split.test.requestedStart >= '2026-01-01', true);
  assert.equal(result.experiment.metrics.length, 4); // 无天气字段时不构造回顾天气模型
  assert.equal(result.figures.length, 7);
  assert.equal(result.experiment.leakageAssertions.passed, true);
  assert.equal(result.experiment.leakageAssertions.identicalTestRowsAssertion, true);
  assert.equal(result.experiment.leakageAssertions.mainUsesCurrentWeather, false);
});

test('含天气字段时才增加回顾性天气模型与天气分层', () => {
  const withWeather = analyzeDataset(synthetic({ days: 200, weather: true, start: '2024-01-01' }));
  assert.equal(withWeather.experiment.metrics.length, 5);
  assert.ok(withWeather.experiment.metrics.some(m => m.id === 'retrospective_weather'));
  assert.ok(withWeather.experiment.stratified.main.weather.length === 4);
  assert.equal(withWeather.experiment.stratified.main.weather[0].label, '晴／少云');
  assert.equal(withWeather.eda.weather[0].label, WEATHER_LABELS[Number(withWeather.eda.weather[0].weathersit)]);
  const without = analyzeDataset(synthetic({ days: 200, weather: false }));
  assert.equal(without.experiment.stratified.main.weather.length, 0);
});

test('动态特征与泄漏断言：无目标分量、无未来读取', () => {
  const ds = synthetic({ days: 120, weather: true });
  const audit = auditDataset(ds);
  const built = makeFeatures(ds.hour.rows.map(raw => Object.fromEntries(ds.hour.columns.map((c, i) => [c, raw[i]]))), audit.capabilities);
  assert.ok(built.calNames.includes('hr'));
  assert.ok(built.lagNames.includes('lag168'));
  assert.ok(built.weatherNames.includes('temp'));
  assert.ok(built.mainNames.includes('lag24'));
  assert.ok(!built.mainNames.some(n => ['cnt', 'casual', 'registered'].includes(n)));
  const experiment = runExperiment(ds, audit);
  assert.equal(experiment.leakageAssertions.targetExcludedFromFeatures, true);
  assert.equal(experiment.leakageAssertions.testUsedForParameterSelection, false);
  assert.match(experiment.leakageAssertions.rollingProtocol, /滚动一步/);
});

test('图形中的外部标签经 XML 转义，不会注入脚本', () => {
  const stubEda = { monthly: [{ month: '2026-01', sum: 12 }], hourly: [], heatmap: [] };
  const figures = buildFigures(stubEda, null, { label: '<script>alert(1)</script>' });
  const svg = figures['01-monthly-trend.svg'];
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.equal(svg.includes('<script>'), false);
});

test('分析引擎可一次返回图形源码，避免 CLI 重复渲染', () => {
  const ds = synthetic({ days: 60 });
  const result = analyzeDataset(ds, { withFigureSources: true });
  assert.equal(result.status, 'complete');
  assert.equal(result.figures.length, 7);
  assert.equal(Object.keys(result.figureSources).length, 7);
  assert.match(result.figureSources[result.figures[0]], /^<svg /);
});

test('冻结实验提供逐条日误差数组与按模型分组的日预测映射', () => {
  // The frontend error chart consumes `errors`; `dailyPredictions` is a map, not an array.
  const result = analyzeDataset(synthetic({ days: 60 }));
  assert.ok(Array.isArray(result.experiment.errors), 'errors 必须是逐条数组');
  assert.ok(result.experiment.errors.length > 0);
  assert.match(result.experiment.errors[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeof result.experiment.errors[0].error, 'number');
  assert.equal(Array.isArray(result.experiment.dailyPredictions), false);
  assert.ok(Array.isArray(result.experiment.dailyPredictions.main));
});

test('审计阻断时不产生实验指标', () => {
  const ds = synthetic({ days: 200 });
  ds.hour.rows[0][ds.hour.columns.indexOf('cnt')] = -5;
  const result = analyzeDataset(ds);
  assert.equal(result.status, 'blocked');
  assert.equal(result.experiment, null);
  assert.ok(result.audit.blocking.length > 0);
});
