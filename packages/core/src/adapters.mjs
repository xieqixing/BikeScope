/** Source adapters. All of them emit the same schema v2 so the rest of the stack is year-agnostic. */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { DATASET_SCHEMA_VERSION, OPTIONAL_COLUMNS, dateDiff, isValidDate, auditDataset } from './schema.mjs';
import { DICTIONARY_POLICY } from './dictionary.mjs';

export const V2_HOUR_COLUMNS = [
  'dteday', 'hr', 'weekday', 'workingday', 'month', 'yearIndex', 'dayOfYear', 'elapsedDays',
  'season', 'holiday', 'weathersit', 'temp', 'atemp', 'hum', 'windspeed',
  'casual', 'registered', 'cnt'
];
export const V2_DAY_COLUMNS = V2_HOUR_COLUMNS.filter(c => c !== 'hr');

function calendar(date, originYear) {
  const t = Date.parse(date + 'T00:00:00Z');
  const d = new Date(t);
  const year = d.getUTCFullYear();
  return {
    weekday: d.getUTCDay(),
    month: d.getUTCMonth() + 1,
    yearIndex: year - originYear,
    dayOfYear: Math.floor((t - Date.UTC(year, 0, 1)) / 86400000) + 1,
    elapsedDays: Math.floor((t - Date.UTC(originYear, 0, 1)) / 86400000)
  };
}

function finish(id, label, source, capabilityOverrides, hourObjects, dayObjects, extra) {
  const hours = hourObjects.sort((a, b) => a.dteday.localeCompare(b.dteday) || a.hr - b.hr);
  const days = dayObjects.sort((a, b) => a.dteday.localeCompare(b.dteday));
  const dataset = {
    schemaVersion: DATASET_SCHEMA_VERSION,
    id, label, source,
    capabilities: {
      hasWeather: false, hasTemperature: false, hasUserSplit: false, hasWorkingday: false,
      hasHoliday: false, hasStation: false, timezone: 'unspecified',
      tzPolicy: '按源数据提供的本地日历键聚合，未做时区换算',
      normalization: null, granularity: 'hour',
      ...capabilityOverrides
    },
    extent: hours.length ? [hours[0].dteday, hours[hours.length - 1].dteday] : ['', ''],
    hour: { columns: V2_HOUR_COLUMNS, rows: hours.map(r => V2_HOUR_COLUMNS.map(c => r[c] ?? null)) },
    day: { columns: V2_DAY_COLUMNS, rows: days.map(r => V2_DAY_COLUMNS.map(c => r[c] ?? null)) },
    import: extra || {}
  };
  const audit = auditDataset(dataset);
  dataset.audit = audit;
  return { dataset, audit };
}

/** v1 UCI Bike Sharing (2011-2012, CC BY 4.0) → schema v2. Read-only, sandboxed. */
export function fromUciV1(datasetJsPath) {
  const code = fs.readFileSync(datasetJsPath, 'utf8');
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  new vm.Script('globalThis.window = Object.create(null);').runInContext(context, { timeout: 1000 });
  new vm.Script(code, { filename: datasetJsPath }).runInContext(context, { timeout: 3000 });
  const raw = JSON.parse(new vm.Script('JSON.stringify(window.BIKE_DATA)').runInContext(context, { timeout: 3000 }));
  const originYear = Number(raw.hour.rows[0][raw.hour.columns.indexOf('dteday')].slice(0, 4));
  const toHour = row => {
    const r = Object.fromEntries(raw.hour.columns.map((c, i) => [c, row[i]]));
    const cal = calendar(r.dteday, originYear);
    return {
      dteday: r.dteday, hr: Number(r.hr),
      ...cal,
      workingday: r.workingday,
      season: r.season, holiday: r.holiday,
      weathersit: r.weathersit, temp: r.temp, atemp: r.atemp, hum: r.hum, windspeed: r.windspeed,
      casual: r.casual, registered: r.registered, cnt: r.cnt
    };
  };
  const hours = raw.hour.rows.map(toHour);
  // Keep the official day.csv as an independent reconciliation target.
  const dayObjects = raw.day.rows.map(row => {
    const r = Object.fromEntries(raw.day.columns.map((c, i) => [c, row[i]]));
    return {
      dteday: r.dteday, ...calendar(r.dteday, originYear),
      workingday: r.workingday, season: r.season, holiday: r.holiday,
      weathersit: r.weathersit, temp: r.temp, atemp: r.atemp, hum: r.hum, windspeed: r.windspeed,
      casual: r.casual, registered: r.registered, cnt: r.cnt
    };
  });
  const result = finish('uci-2011-2012', 'UCI Bike Sharing 2011—2012（历史对照）', {
    name: 'UCI Bike Sharing Dataset', url: 'https://archive.ics.uci.edu/dataset/275/bike+sharing+dataset',
    license: 'CC BY 4.0', doi: '10.24432/C5W894', period: '2011-01-01..2012-12-31',
    note: '系统级小时/日汇总；底层保留原始归一化值，展示层按随包 Readme.txt 的分母换算为摄氏度、百分比与 km/h。'
  }, {
    hasWeather: true, hasTemperature: true, hasUserSplit: true, hasWorkingday: true,
    hasHoliday: true, timezone: 'unspecified',
    tzPolicy: '逻辑日历键，不能据此推断源数据真实时区',
    normalization: {
      temp: 'source-normalized 0..1；Readme.txt：°C/41',
      atemp: 'source-normalized 0..1；Readme.txt：°C/50',
      hum: 'source-normalized 0..1；Readme.txt：%/100',
      windspeed: 'source-normalized 0..1；Readme.txt：km·h⁻¹/67',
      policy: '字段字典采用随包 Readme.txt；UCI 网页的 (t−t_min)/(t_max−t_min) 公式未采用'
    }
  }, hours, dayObjects, { adapter: 'uci-v1', inputFile: path.basename(datasetJsPath), dayTable: 'official day.csv (independent reconciliation)' });
  // Keep the adopted dictionary on the dataset itself so the API and paper can cite it.
  result.dataset.dictionary = DICTIONARY_POLICY;
  return result;
}

/**
 * Citi Bike trip rows → hourly system demand. Accepts the 2023+ column names.
 * Only started_at and member_casual are used; no personal or station identity is retained.
 */
export function fromCitiBikeTrips(tripRows, options = {}) {
  const startIdx = options.startedAtColumn ?? 'started_at';
  const memberIdx = options.memberColumn ?? 'member_casual';
  const hours = new Map();
  let rawRecords = 0, rejected = 0;
  for (const row of tripRows) {
    rawRecords++;
    const stamp = String(row[startIdx] ?? '').trim();
    const date = stamp.slice(0, 10);
    const hr = Number(stamp.slice(11, 13));
    if (!isValidDate(date) || !Number.isInteger(hr) || hr < 0 || hr > 23) { rejected++; continue; }
    const key = date + '/' + hr;
    if (!hours.has(key)) hours.set(key, { dteday: date, hr, cnt: 0, casual: 0, registered: 0, season: null, holiday: 0, weathersit: null, temp: null, atemp: null, hum: null, windspeed: null });
    const g = hours.get(key);
    g.cnt++;
    const kind = String(row[memberIdx] ?? '').toLowerCase();
    if (kind === 'casual') g.casual++;
    else if (kind === 'member') g.registered++;
  }
  // Map iteration follows CSV order, not calendar order. Sort before deriving the
  // origin year / period so the result never depends on the input file order.
  const list = [...hours.values()].sort((a, b) => a.dteday.localeCompare(b.dteday) || a.hr - b.hr);
  if (!list.length) throw new Error('没有可聚合的有效行程');
  const originYear = Number(list[0].dteday.slice(0, 4));
  for (const r of list) {
    const cal = calendar(r.dteday, originYear);
    Object.assign(r, cal);
    // No official holiday table in the trip extract: weekend-only approximation.
    r.workingday = (cal.weekday === 0 || cal.weekday === 6) ? 0 : 1;
  }
  const dayMap = new Map();
  for (const r of list) {
    if (!dayMap.has(r.dteday)) dayMap.set(r.dteday, { dteday: r.dteday, ...calendar(r.dteday, originYear), workingday: r.workingday, cnt: 0, casual: 0, registered: 0, season: null, holiday: 0, weathersit: null, temp: null, atemp: null, hum: null, windspeed: null });
    const g = dayMap.get(r.dteday);
    g.cnt += r.cnt; g.casual += r.casual; g.registered += r.registered;
  }
  return finish(options.id || 'citibike-recent', options.label || 'Citi Bike 近年数据', {
    name: 'Citi Bike System Data', url: 'https://citibikenyc.com/system-data',
    license: 'https://citibikenyc.com/data-sharing-policy',
    period: options.period || `${list[0].dteday}..${list[list.length - 1].dteday}`,
    note: '按 started_at 聚合的系统级小时出发次数；member_casual 中 member 映射为 registered。原始行程明细不随项目分发。'
  }, {
    hasWeather: false, hasTemperature: false, hasUserSplit: true, hasWorkingday: true,
    hasHoliday: false, hasStation: false, timezone: 'America/New_York',
    tzPolicy: '按行程记录中的本地日历日期与小时聚合，不转换为 UTC',
    normalization: null
  }, list, [...dayMap.values()], {
    adapter: 'citibike-trips', rawRecords, rejected,
    aggregation: 'count of trips by started_at local hour',
    workingdayNote: '仅按周末近似，未使用官方法定假日表',
    userSplitNote: 'member 视作注册用户，与 UCI registered 语义不完全等同'
  });
}

/** Generic CSV mapping. `mapping` maps v2 column names to source column names. */
export function fromMappedRows(rows, mapping, options = {}) {
  const hours = rows.map(raw => {
    const get = name => mapping[name] ? raw[mapping[name]] : null;
    const date = String(get('dteday') ?? '').slice(0, 10);
    const hrRaw = get('hr');
    const hr = typeof hrRaw === 'string' && hrRaw.length > 13 ? Number(hrRaw.slice(11, 13)) : Number(hrRaw);
    return {
      dteday: date, hr,
      cnt: Number(get('cnt')),
      casual: get('casual') === null ? null : Number(get('casual')),
      registered: get('registered') === null ? null : Number(get('registered')),
      weekday: get('weekday') === null ? null : Number(get('weekday')),
      workingday: get('workingday') === null ? null : Number(get('workingday')),
      season: get('season') ?? null, holiday: get('holiday') ?? null,
      weathersit: get('weathersit') ?? null, temp: get('temp') ?? null,
      atemp: get('atemp') ?? null, hum: get('hum') ?? null, windspeed: get('windspeed') ?? null
    };
  }).filter(r => isValidDate(r.dteday) && Number.isInteger(r.hr) && Number.isInteger(r.cnt) && r.cnt >= 0)
    .sort((a, b) => a.dteday.localeCompare(b.dteday) || a.hr - b.hr);
  if (!hours.length) throw new Error('映射后没有有效小时记录');
  const originYear = Number(hours[0].dteday.slice(0, 4));
  for (const r of hours) {
    const cal = calendar(r.dteday, originYear);
    for (const [k, v] of Object.entries(cal)) if (r[k] === null || r[k] === undefined) r[k] = v;
    if (r.workingday === null || r.workingday === undefined) r.workingday = (cal.weekday === 0 || cal.weekday === 6) ? 0 : 1;
  }
  const dayMap = new Map();
  for (const r of hours) {
    // A source without a user split must keep null in the day table too; writing 0
    // would silently invent a category that does not exist in the hour rows.
    if (!dayMap.has(r.dteday)) dayMap.set(r.dteday, {
      ...r, hr: undefined, cnt: 0,
      casual: r.casual === null || r.casual === undefined ? null : 0,
      registered: r.registered === null || r.registered === undefined ? null : 0
    });
    const g = dayMap.get(r.dteday);
    g.cnt += r.cnt;
    if (g.casual !== null) g.casual += (r.casual ?? 0);
    if (g.registered !== null) g.registered += (r.registered ?? 0);
  }
  return finish(options.id || 'generic', options.label || '自定义数据集', options.source || {
    name: '自定义来源', url: '', license: '由使用者提供', period: '', note: ''
  }, options.capabilities || {}, hours, [...dayMap.values()], { adapter: 'mapped-rows', mapping });
}

export { OPTIONAL_COLUMNS, dateDiff };
