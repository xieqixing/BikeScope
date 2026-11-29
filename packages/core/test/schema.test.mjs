import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DATASET_SCHEMA_VERSION, auditDataset, detectCapabilities, dateAdd, dateDiff,
  inferSplits, splitRows, sanitizeFilters, filterRows, summarize, groupMean, pearson, eda
} from '../src/index.mjs';
import { V2_HOUR_COLUMNS, V2_DAY_COLUMNS, fromMappedRows, fromCitiBikeTrips } from '../src/adapters.mjs';

function synthetic({ start = '2026-01-01', days = 180, weather = false, userSplit = true } = {}) {
  const originYear = Number(start.slice(0, 4));
  const hourRows = [], dayRows = [];
  for (let d = 0; d < days; d++) {
    const date = dateAdd(start, d);
    const t = Date.parse(date + 'T00:00:00Z'), js = new Date(t);
    const weekday = js.getUTCDay(), workingday = weekday === 0 || weekday === 6 ? 0 : 1;
    let dayCnt = 0, dayCasual = 0, dayRegistered = 0;
    for (let hr = 0; hr < 24; hr++) {
      const cnt = Math.round(20 + (workingday ? 90 : 30) * Math.exp(-Math.abs(hr - (workingday ? 8 : 13))) + (d % 7));
      const casual = Math.round(cnt * .25), registered = cnt - casual;
      hourRows.push([
        date, hr, weekday, workingday, js.getUTCMonth() + 1, js.getUTCFullYear() - originYear,
        Math.floor((t - Date.UTC(js.getUTCFullYear(), 0, 1)) / 86400000) + 1,
        Math.floor((t - Date.UTC(originYear, 0, 1)) / 86400000),
        null, 0, weather ? 1 : null, weather ? .5 : null, null, weather ? .5 : null, weather ? .2 : null,
        userSplit ? casual : null, userSplit ? registered : null, cnt
      ]);
      dayCnt += cnt; dayCasual += casual; dayRegistered += registered;
    }
    dayRows.push([
      date, weekday, workingday, js.getUTCMonth() + 1, js.getUTCFullYear() - originYear,
      Math.floor((t - Date.UTC(js.getUTCFullYear(), 0, 1)) / 86400000) + 1,
      Math.floor((t - Date.UTC(originYear, 0, 1)) / 86400000),
      null, 0, weather ? 1 : null, weather ? .5 : null, null, weather ? .5 : null, weather ? .2 : null,
      userSplit ? dayCasual : null, userSplit ? dayRegistered : null, dayCnt
    ]);
  }
  return {
    schemaVersion: DATASET_SCHEMA_VERSION, id: 'synthetic-2026', label: '合成 2026 数据',
    source: { name: '测试夹具', url: '', license: 'n/a', period: `${start}..${dateAdd(start, days - 1)}` },
    capabilities: { hasWeather: weather, hasUserSplit: userSplit, hasHoliday: false, timezone: 'unspecified' },
    extent: [start, dateAdd(start, days - 1)],
    hour: { columns: V2_HOUR_COLUMNS, rows: hourRows },
    day: { columns: V2_DAY_COLUMNS, rows: dayRows }
  };
}

test('任意年份数据集通过统一审计并推断能力', () => {
  const ds = synthetic();
  const audit = auditDataset(ds);
  assert.equal(audit.ok, true, audit.blocking.join('；'));
  assert.deepEqual(audit.extent, ['2026-01-01', '2026-06-29']);
  assert.equal(audit.hourRows, 180 * 24);
  assert.equal(audit.missingSlots, 0);
  assert.equal(audit.reconciliationMismatchDays, 0);
  assert.equal(audit.capabilities.hasWeather, false);
  assert.equal(audit.capabilities.hasUserSplit, true);
  assert.equal(audit.capabilities.hasHoliday, false);
  const withWeather = synthetic({ start: '2024-03-01', days: 120, weather: true });
  assert.equal(detectCapabilities(withWeather).hasWeather, true);
  assert.equal(detectCapabilities(synthetic({ userSplit: false })).hasUserSplit, false);
});

test('缺记录小时槽如实报告，不补零', () => {
  const ds = synthetic({ days: 5 });
  const missingDate = dateAdd('2026-01-01', 2);
  const removed = ds.hour.rows.find(r => r[0] === missingDate && r[1] === 3);
  ds.hour.rows = ds.hour.rows.filter(r => r !== removed);
  // Simulate a source whose daily total also excludes that hour; reconciliation stays honest.
  const dayCntIndex = ds.day.columns.indexOf('cnt');
  ds.day.rows.find(r => r[0] === missingDate)[dayCntIndex] -= Number(removed[ds.hour.columns.indexOf('cnt')]);
  const audit = auditDataset(ds);
  assert.equal(audit.missingSlots, 1);
  assert.equal(audit.ok, true);
  assert.match(audit.imputation, /无补零/);
});

test('时间划分由数据实际跨度推导，不硬编码年份', () => {
  const splits = inferSplits(['2026-01-01', '2026-06-29']);
  assert.equal(splits.spanDays, 180);
  assert.equal(splits.train[0], '2026-01-01');
  assert.equal(splits.test[1], '2026-06-29');
  assert.equal(dateDiff(splits.train[0], splits.train[1]) + 1, 108);
  assert.equal(dateDiff(splits.val[0], splits.val[1]) + 1, 36);
  assert.equal(dateDiff(splits.test[0], splits.test[1]) + 1, 36);
  assert.throws(() => inferSplits(['2026-01-01', '2026-02-01']), /少于/);
  const rows = [...Array(10)].map((_, i) => ({ dteday: dateAdd('2026-01-01', i) }));
  assert.equal(splitRows(rows, { train: ['2026-01-01', '2026-01-07'], val: ['2026-01-08', '2026-01-08'], test: ['2026-01-09', '2026-01-10'] }).test.length, 2);
});

test('筛选在无天气数据集上忽略天气条件，空组返回 null', () => {
  const ds = synthetic({ days: 10, weather: false });
  const rows = ds.hour.rows.map(raw => Object.fromEntries(ds.hour.columns.map((c, i) => [c, raw[i]])));
  const filters = sanitizeFilters({ weather: '3', hourStart: 0, hourEnd: 3 }, ds.extent, { hasWeather: false, hasUserSplit: true });
  assert.equal(filters.weather, 'all');
  const selected = filterRows(rows, filters);
  assert.equal(selected.length, 40);
  assert.equal(summarize([], 'cnt').mean, null);
  assert.equal(pearson(rows, 'temp', 'cnt'), null);
  assert.equal(groupMean([], ['hr'], 'cnt').length, 0);
});

test('通用列映射适配器产出合法 v2', () => {
  const mapped = [
    { day: '2025-05-01 00:00:00', rides: 12 }, { day: '2025-05-01 01:00:00', rides: 18 }
  ];
  const { dataset, audit } = fromMappedRows(mapped, { dteday: 'day', hr: 'day', cnt: 'rides' }, {
    id: 'mapped-test', label: '映射测试', source: { name: '夹具', url: '', license: 'n/a', period: '' }
  });
  assert.equal(dataset.schemaVersion, DATASET_SCHEMA_VERSION);
  assert.equal(dataset.hour.rows.length, 2);
  assert.equal(dataset.day.rows.length, 1);
  assert.equal(audit.ok, true, audit.blocking.join('；'));
  assert.equal(dataset.extent[0], '2025-05-01');
  // A source without a user split must stay null in the day table, not become a fake zero.
  const dayRow = dataset.day.rows[0];
  assert.equal(dayRow[dataset.day.columns.indexOf('casual')], null);
  assert.equal(dayRow[dataset.day.columns.indexOf('registered')], null);
});

test('空样本的 EDA 不把任何日期误判为离群候选', () => {
  const result = eda([], { hasWeather: false, hasTemperature: false });
  assert.equal(result.dailyAnomalies.n, 0);
  assert.equal(result.dailyAnomalies.lower, null);
  assert.equal(result.dailyAnomalies.upper, null);
  assert.deepEqual(result.dailyAnomalies.candidates, []);
});

test('行程适配器按日历排序后再推导起始年份，与输入文件顺序无关', () => {
  const trips = [
    { started_at: '2026-01-01 08:00:00', member_casual: 'member' },
    { started_at: '2025-12-31 23:00:00', member_casual: 'casual' }
  ];
  const { dataset, audit } = fromCitiBikeTrips(trips, { id: 'order-test', label: '乱序输入' });
  assert.equal(audit.ok, true, audit.blocking.join('；'));
  assert.deepEqual(audit.extent, ['2025-12-31', '2026-01-01']);
  const yearIndex = dataset.hour.columns.indexOf('yearIndex');
  assert.equal(dataset.hour.rows[0][yearIndex], 0);
  assert.equal(dataset.hour.rows[1][yearIndex], 1);
  assert.match(dataset.source.period, /^2025-12-31\.\.2026-01-01$/);
});
