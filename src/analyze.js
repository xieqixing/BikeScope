'use strict';
// 仅使用 Node.js 内置模块；输入仅为 web/dataset.js，不读取 CSV 或表格文件。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const Core = require('../web/core.js');

const HOUR = 3600000, DAY = 24 * HOUR, SEED = 20261104;
const TARGETS = ['cnt', 'casual', 'registered'];
const LABELS = { cnt: '全部用户', casual: '临时用户', registered: '注册用户' };
const SPLITS = {
  train: ['2011-01-01', '2011-12-31'],
  val: ['2012-01-01', '2012-06-30'],
  test: ['2012-07-01', '2012-12-31']
};
const CONFIGS = [
  { trees: 32, maxDepth: 10, minLeaf: 10, maxFeatures: 7, thresholds: 3 },
  { trees: 48, maxDepth: 14, minLeaf: 6, maxFeatures: 7, thresholds: 3 }
];
const CALENDAR_FEATURES = ['hr', 'workingday', 'weekday', 'month', 'holiday', 'yearIndex', 'dayOfYear', 'elapsedDays'];
const LAG_FEATURES = ['lag24', 'lag168', 'past24Mean', 'lag24Missing', 'lag168Missing', 'past24N'];
const WEATHER_FEATURES = ['temp', 'atemp', 'hum', 'windspeed', 'weathersit'];
const FORBIDDEN = ['cnt', 'casual', 'registered', 'instant'];
const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
const sum = xs => xs.reduce((s, x) => s + x, 0);
const stamp = r => Date.parse(r.dteday + 'T00:00:00Z') + r.hr * HOUR;
const iso = t => new Date(t).toISOString().slice(0, 19) + 'Z';
const round = x => x === null ? '不可定义' : Number(x).toFixed(3);
const plainJSON = data => JSON.stringify(data, null, 2) + '\n';
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function quantile(values, p) {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y), x = (a.length - 1) * p, i = Math.floor(x);
  return a[i] + (a[Math.min(i + 1, a.length - 1)] - a[i]) * (x - i);
}
function loadDataset(filename) {
  const size = fs.statSync(filename).size;
  if (size > 32 * 1024 * 1024) throw new Error('dataset.js 超过 32 MiB 输入上限。');
  const code = fs.readFileSync(filename, 'utf8');
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  // 沙箱没有 require、process、文件或网络接口；仅接受本项目生成的可信数据脚本。
  new vm.Script('globalThis.window = Object.create(null);').runInContext(context, { timeout: 1000 });
  new vm.Script(code, { filename }).runInContext(context, { timeout: 3000 });
  const serialized = new vm.Script('JSON.stringify(window.BIKE_DATA)').runInContext(context, { timeout: 3000 });
  if (typeof serialized !== 'string') throw new Error('dataset.js 未提供 window.BIKE_DATA。');
  return { data: JSON.parse(serialized), sha256: crypto.createHash('sha256').update(code).digest('hex'), bytes: size };
}
function auditTable(table, required, kind) {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) throw new Error(kind + ' 需要 columns 与 rows 数组。');
  if (table.columns.some(c => typeof c !== 'string') || new Set(table.columns).size !== table.columns.length || required.some(c => !table.columns.includes(c))) throw new Error(kind + ' 字段缺失、非法或重名。');
  const missingByColumn = Object.fromEntries(table.columns.map(c => [c, 0]));
  const badCells = [], rejected = [], identityFailures = [], duplicates = [], keyDuplicates = [], idDuplicates = [], dictionaryConflicts = [];
  const rawSeen = new Map(), keySeen = new Map(), idSeen = new Map(), accepted = [];
  const numeric = x => typeof x === 'number' && Number.isFinite(x);
  table.rows.forEach((raw, index) => {
    const line = index + 1;
    const rawKey = JSON.stringify(raw);
    if (rawSeen.has(rawKey)) duplicates.push({ row: line, firstRow: rawSeen.get(rawKey) });
    else rawSeen.set(rawKey, line);
    if (!Array.isArray(raw)) { rejected.push({ row: line, reason: '行不是数组' }); return; }
    const r = {};
    let bad = false;
    table.columns.forEach((c, j) => {
      const v = raw[j];
      r[c] = v;
      if (v === null || v === undefined || v === '') { missingByColumn[c]++; if (required.includes(c)) bad = true; }
      else if (required.includes(c) && c !== 'dteday' && !numeric(v)) { badCells.push({ row: line, column: c, value: v }); bad = true; }
    });
    const fail = reason => { rejected.push({ row: line, reason }); };
    if (raw.length !== table.columns.length) { fail('行宽错误'); return; }
    if (bad || !Core.validDate(r.dteday)) { fail('必需值缺失、非数值或非法日期'); return; }
    const key = r.dteday + (kind === 'hour' ? '/' + r.hr : '');
    if (keySeen.has(key)) keyDuplicates.push({ row: line, firstRow: keySeen.get(key), key });
    else keySeen.set(key, line);
    if (TARGETS.some(c => !Number.isInteger(r[c]) || r[c] < 0)
      || !Number.isInteger(r.instant) || r.instant < 1
      || ![0, 1].includes(r.workingday) || ![0, 1].includes(r.holiday) || ![0, 1].includes(r.yr)
      || !Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6
      || !Number.isInteger(r.mnth) || r.mnth < 1 || r.mnth > 12
      || !Number.isInteger(r.weathersit) || r.weathersit < 1 || r.weathersit > 4
      || ![1, 2, 3, 4].includes(r.season)
      || (kind === 'hour' && (!Number.isInteger(r.hr) || r.hr < 0 || r.hr > 23))) {
      fail('需求、标识或分类编码越界'); return;
    }
    if (idSeen.has(r.instant)) idDuplicates.push({ row: line, firstRow: idSeen.get(r.instant), instant: r.instant });
    else idSeen.set(r.instant, line);
    if (['temp', 'atemp', 'hum', 'windspeed'].some(c => r[c] < 0 || r[c] > 1)) {
      dictionaryConflicts.push({ row: line, type: 'normalizedRange', fields: ['temp', 'atemp', 'hum', 'windspeed'].filter(c => r[c] < 0 || r[c] > 1) });
    }
    const d = new Date(r.dteday + 'T00:00:00Z');
    if (r.yr !== d.getUTCFullYear() - 2011 || r.mnth !== d.getUTCMonth() + 1 || r.weekday !== d.getUTCDay()) {
      dictionaryConflicts.push({ row: line, type: 'calendarEncoding', date: r.dteday });
    }
    const expectedWorkingday = ![0, 6].includes(d.getUTCDay()) && r.holiday === 0 ? 1 : 0;
    if (r.workingday !== expectedWorkingday) dictionaryConflicts.push({ row: line, type: 'workingdayEncoding', date: r.dteday, expected: expectedWorkingday, actual: r.workingday });
    if (r.cnt !== r.casual + r.registered) identityFailures.push({ row: line, key, cnt: r.cnt, casual: r.casual, registered: r.registered });
    accepted.push({ ...r, ...(kind === 'hour' ? { timestamp: stamp(r) } : {}) });
  });
  accepted.sort((a, b) => a.dteday.localeCompare(b.dteday) || (a.hr || 0) - (b.hr || 0));
  return {
    rows: accepted,
    audit: { rawRows: table.rows.length, acceptedRows: accepted.length, rejectedRows: rejected.length, rejected,
      missingCells: sum(Object.values(missingByColumn)), missingByColumn, invalidNumericCells: badCells,
      duplicateRows: duplicates.length, duplicateRowDetails: duplicates,
      duplicateKeys: keyDuplicates.length, duplicateKeyDetails: keyDuplicates,
      duplicateIdentifiers: idDuplicates.length, duplicateIdentifierDetails: idDuplicates,
      identityFailures: identityFailures.length, identityDetails: identityFailures, dictionaryConflicts }
  };
}
function auditDataset(data) {
  if (!data || !data.hour || !data.day) throw new Error('BIKE_DATA 必须包含 source、hour 和 day。');
  const hour = auditTable(data.hour, Core.HOUR_COLUMNS, 'hour'), day = auditTable(data.day, Core.DAY_COLUMNS, 'day');
  const rows = hour.rows, days = day.rows;
  const start = rows.length ? rows[0].dteday : null, end = rows.length ? rows[rows.length - 1].dteday : null;
  const calendarDays = start ? (Date.parse(end) - Date.parse(start)) / DAY + 1 : 0;
  const observed = new Set(rows.map(r => r.timestamp)), missing = [], gapRuns = [];
  if (start) {
    for (let t = Date.parse(start + 'T00:00:00Z'); t < Date.parse(end + 'T00:00:00Z') + DAY; t += HOUR) {
      if (!observed.has(t)) missing.push(iso(t));
    }
    missing.forEach(value => {
      const t = Date.parse(value), last = gapRuns[gapRuns.length - 1];
      if (last && t === Date.parse(last.end) + HOUR) { last.end = value; last.n++; }
      else gapRuns.push({ start: value, end: value, n: 1 });
    });
  }
  const grouped = new Map();
  rows.forEach(r => {
    if (!grouped.has(r.dteday)) grouped.set(r.dteday, { n: 0, cnt: 0, casual: 0, registered: 0 });
    const g = grouped.get(r.dteday); g.n++; TARGETS.forEach(c => { g[c] += r[c]; });
  });
  const dailyReconciliation = days.map(d => {
    const g = grouped.get(d.dteday);
    const checks = Object.fromEntries(TARGETS.map(c => [c, { day: d[c], hourSum: g ? g[c] : null, delta: g ? g[c] - d[c] : null, match: !!g && g[c] === d[c] }]));
    return { date: d.dteday, hourlyN: g ? g.n : 0, checks, match: TARGETS.every(c => checks[c].match) };
  });
  const daySet = new Set(days.map(r => r.dteday));
  const hourlyDatesWithoutDay = [...grouped.keys()].filter(d => !daySet.has(d));
  const dictionary = {
    policy: '保留原始数值；温度只称归一化 temp/atemp，不推断摄氏温度换算公式；季节只称季节编码 1–4，不猜测自然季节名称。不重编码其他字段。',
    sourceMetadata: data.source || null,
    tempObserved: rows.length ? { min: Math.min(...rows.map(r => r.temp)), max: Math.max(...rows.map(r => r.temp)) } : null,
    seasons: [1, 2, 3, 4].map(code => ({ code, label: '季节编码 ' + code, n: rows.filter(r => r.season === code).length })),
    semanticConflictStatus: '代码仅能检查范围和日期编码；源数据字典文字冲突由源数据审核确认，此处不虚构审核结论。'
  };
  const audit = { hour: hour.audit, day: day.audit, extent: [start, end], calendarDays,
    observedDates: grouped.size, observedSlots: observed.size, missingHourlySlots: missing.length,
    missingHourlyTimestamps: missing, gapRuns, imputation: '无补零、无造行、无自动去重；未记录时间槽不等于零需求。',
    dailyReconciliation, reconciliation: { n: dailyReconciliation.length, measures: TARGETS,
      matchedDays: dailyReconciliation.filter(r => r.match).length,
      mismatchDays: dailyReconciliation.filter(r => !r.match).length,
      mismatchesByMeasure: Object.fromEntries(TARGETS.map(c => [c, dailyReconciliation.filter(r => !r.checks[c].match).length])), hourlyDatesWithoutDay },
    expectedReference: { hourlyRows: 17379, dailyRows: 731, calendarDays: 731, missingHourlySlots: 165,
      note: '参考期望仅用于核对，不作为计算结果或强行补足的依据。',
      matches: { hourlyRows: hour.audit.rawRows === 17379, dailyRows: day.audit.rawRows === 731,
        calendarDays: calendarDays === 731, missingHourlySlots: missing.length === 165 } }, dictionary };
  const blocking = [];
  ['hour', 'day'].forEach(k => {
    const a = audit[k];
    if (a.rejectedRows) blocking.push(k + ' 存在拒绝行');
    if (a.duplicateRows || a.duplicateKeys || a.duplicateIdentifiers) blocking.push(k + ' 存在重复记录、时间键或 instant 标识');
    if (a.identityFailures) blocking.push(k + ' cnt 恒等式违例');
    if (a.dictionaryConflicts.length) blocking.push(k + ' 数值范围或日历编码冲突');
  });
  if (audit.reconciliation.mismatchDays || hourlyDatesWithoutDay.length) blocking.push('日小时三度量勾稽未通过');
  if (!rows.length || !days.length) blocking.push('输入没有可用记录');
  audit.blocking = blocking; audit.experimentAllowed = blocking.length === 0;
  return { source: data.source || null, rows, days, audit };
}
function groupThree(rows, keys) {
  const groups = new Map();
  rows.forEach(r => {
    const key = keys.map(k => r[k]).join('|');
    if (!groups.has(key)) groups.set(key, { ...Object.fromEntries(keys.map(k => [k, r[k]])), n: 0, sums: { cnt: 0, casual: 0, registered: 0 } });
    const g = groups.get(key); g.n++; TARGETS.forEach(c => { g.sums[c] += r[c]; });
  });
  return [...groups.values()].map(g => ({ ...g, means: Object.fromEntries(TARGETS.map(c => [c, g.sums[c] / g.n])) }));
}
function pearson(rows, feature, target) {
  if (rows.length < 2 || rows.every(r => r[feature] === rows[0][feature]) || rows.every(r => r[target] === rows[0][target])) return null;
  return Core.correlation(rows, feature, target);
}
function eda(prepared) {
  const rows = prepared.rows, monthlyMap = new Map(groupThree(rows.map(r => ({ ...r, month: r.dteday.slice(0, 7) })), ['month']).map(g => [g.month, g]));
  const monthly = [];
  for (let year = 2011; year <= 2012; year++) for (let m = 1; m <= 12; m++) {
    const key = year + '-' + String(m).padStart(2, '0');
    monthly.push(monthlyMap.get(key) || { month: key, n: 0, sums: { cnt: null, casual: null, registered: null }, means: { cnt: null, casual: null, registered: null } });
  }
  const hourMap = new Map(groupThree(rows, ['workingday', 'hr']).map(g => [g.workingday + '|' + g.hr, g]));
  const hourly = [];
  for (const w of [0, 1]) for (let hr = 0; hr < 24; hr++) hourly.push(hourMap.get(w + '|' + hr) || { workingday: w, hr, n: 0, sums: { cnt: null, casual: null, registered: null }, means: { cnt: null, casual: null, registered: null } });
  const weatherGroups = groupThree(rows, ['weathersit']);
  const weather = [1, 2, 3, 4].map(code => weatherGroups.find(g => g.weathersit === code) || { weathersit: code, n: 0, sums: { cnt: null, casual: null, registered: null }, means: { cnt: null, casual: null, registered: null } });
  const heatMap = new Map(groupThree(rows, ['weekday', 'hr']).map(g => [g.weekday + '|' + g.hr, g]));
  const heatmap = [];
  for (let w = 0; w < 7; w++) for (let hr = 0; hr < 24; hr++) heatmap.push(heatMap.get(w + '|' + hr) || { weekday: w, hr, n: 0, means: { cnt: null, casual: null, registered: null } });
  const daily = prepared.days.map(d => ({ date: d.dteday, actual: d.cnt, casual: d.casual, registered: d.registered, observedHours: rows.filter(r => r.dteday === d.dteday).length }));
  const q1 = quantile(daily.map(d => d.actual), .25), q3 = quantile(daily.map(d => d.actual), .75);
  const lower = q1 === null ? null : q1 - 1.5 * (q3 - q1), upper = q3 === null ? null : q3 + 1.5 * (q3 - q1);
  return { monthly, hourly, weather, heatmap, daily,
    pearson: ['temp', 'hum', 'windspeed'].map(feature => ({ feature, target: 'cnt', n: rows.length, r: pearson(rows, feature, 'cnt'), interpretation: '观察性相关，不代表因果。' })),
    quantiles: Object.fromEntries(TARGETS.map(c => [c, { n: rows.length, method: '线性插值 (n-1)p', values: Object.fromEntries([0, .01, .05, .25, .5, .75, .95, .99, 1].map(p => [p, quantile(rows.map(r => r[c]), p)])) }])),
    dailyAnomalies: { method: '日表真实总量 Tukey 1.5×IQR；候选非错误或事件证明', n: daily.length, q1, q3, lower, upper,
      candidates: daily.filter(d => d.actual < lower || d.actual > upper) } };
}
function metrics(actual, predicted) {
  assert.equal(actual.length, predicted.length);
  if (!actual.length) return { n: 0, MAE: null, RMSE: null, R2: null, WAPE: null };
  assert(actual.every(Number.isFinite) && predicted.every(Number.isFinite));
  const m = mean(actual), residuals = actual.map((y, i) => predicted[i] - y);
  const abs = sum(residuals.map(Math.abs)), sq = sum(residuals.map(e => e * e));
  const sst = sum(actual.map(y => (y - m) ** 2)), demand = sum(actual.map(Math.abs));
  return { n: actual.length, MAE: abs / actual.length, RMSE: Math.sqrt(sq / actual.length), R2: sst ? 1 - sq / sst : null, WAPE: demand ? abs / demand : null };
}
function splitRows(rows) {
  const result = {};
  for (const [key, [start, end]] of Object.entries(SPLITS)) result[key] = rows.filter(r => r.dteday >= start && r.dteday <= end);
  assert(result.train.every(r => r.timestamp < Date.parse('2012-01-01T00:00:00Z')));
  assert(result.val.every(r => r.timestamp < Date.parse('2012-07-01T00:00:00Z')));
  assert.equal(result.train.length + result.val.length + result.test.length, rows.length, '存在 2011–2012 以外记录');
  if (Object.values(result).some(a => !a.length)) throw new Error('训练、验证、测试三个固定时间段均须有真实记录。');
  return result;
}
function makeFeatures(rows, trainMean) {
  assert(Number.isFinite(trainMean));
  const history = new Map(rows.map(r => [r.timestamp, r]));
  assert.equal(history.size, rows.length, '时间戳不能重复');
  const provenance = { checkedRows: 0, historyReads: 0, maxHistoryOffsetHours: null, missing24: 0, missing168: 0,
    partialPast24: 0, zeroPast24: 0, rejectedFutureReads: 0, perSplit: {} };
  const reads = (t, requested) => {
    assert(requested < t, '未来/当小时目标泄漏');
    const value = history.get(requested);
    if (value) {
      assert(value.timestamp < t);
      provenance.historyReads++;
      const offset = (requested - t) / HOUR;
      provenance.maxHistoryOffsetHours = provenance.maxHistoryOffsetHours === null ? offset : Math.max(provenance.maxHistoryOffsetHours, offset);
    }
    return value;
  };
  const features = rows.map(r => {
    const t = r.timestamp, d = new Date(t), year = d.getUTCFullYear();
    const dateOrigin = Date.UTC(year, 0, 1), ordinal = Math.floor((t - dateOrigin) / DAY) + 1;
    const prev24 = reads(t, t - 24 * HOUR), prev168 = reads(t, t - 168 * HOUR), previous = [];
    for (let h = 1; h <= 24; h++) { const p = reads(t, t - h * HOUR); if (p) previous.push(p.cnt); }
    const calendar = [r.hr, r.workingday, d.getUTCDay(), d.getUTCMonth() + 1, r.holiday, year - 2011, ordinal, (t - Date.UTC(2011, 0, 1)) / DAY];
    const lags = [prev24 ? prev24.cnt : trainMean, prev168 ? prev168.cnt : trainMean,
      previous.length ? mean(previous) : trainMean, prev24 ? 0 : 1, prev168 ? 0 : 1, previous.length];
    const weather = WEATHER_FEATURES.map(c => r[c]);
    if (!prev24) provenance.missing24++;
    if (!prev168) provenance.missing168++;
    if (previous.length < 24) provenance.partialPast24++;
    if (!previous.length) provenance.zeroPast24++;
    provenance.checkedRows++;
    const split = Object.keys(SPLITS).find(k => r.dteday >= SPLITS[k][0] && r.dteday <= SPLITS[k][1]);
    if (!provenance.perSplit[split]) provenance.perSplit[split] = { n: 0, missing24: 0, missing168: 0, partialPast24: 0 };
    const counts = provenance.perSplit[split]; counts.n++; counts.missing24 += !prev24 ? 1 : 0; counts.missing168 += !prev168 ? 1 : 0; counts.partialPast24 += previous.length < 24 ? 1 : 0;
    return { row: r, calendar, main: [...calendar, ...lags], weather: [...calendar, ...lags, ...weather], seasonal: prev168 ? prev168.cnt : trainMean };
  });
  for (const f of features) assert([...f.main, ...f.weather].every(Number.isFinite));
  for (const name of [...CALENDAR_FEATURES, ...LAG_FEATURES, ...WEATHER_FEATURES]) assert(!FORBIDDEN.includes(name));
  return { features, provenance };
}
// Extra-Trees 回归：全训练样本、无 bootstrap；每节点随机特征和阈值，以平方误差降幅选分裂。
function trainForest(X, y, config, seed = SEED) {
  assert(X.length && X.length === y.length && X.every(x => x.length === X[0].length && x.every(Number.isFinite)) && y.every(Number.isFinite));
  const random = rng(seed), width = X[0].length, trees = [], indexes = Array.from({ length: y.length }, (_, i) => i);
  let nodes = 0;
  function build(ids, depth) {
    nodes++;
    let total = 0, squares = 0;
    for (const i of ids) { total += y[i]; squares += y[i] * y[i]; }
    const value = total / ids.length, loss = squares - total * total / ids.length;
    if (depth >= config.maxDepth || ids.length < 2 * config.minLeaf || loss < 1e-9) return { value, n: ids.length };
    const chosen = Array.from({ length: width }, (_, i) => i);
    for (let j = 0; j < Math.min(width, config.maxFeatures); j++) {
      const k = j + Math.floor(random() * (width - j)); [chosen[j], chosen[k]] = [chosen[k], chosen[j]];
    }
    let best = null, bestLoss = loss;
    for (const feature of chosen.slice(0, config.maxFeatures)) {
      let low = Infinity, high = -Infinity;
      for (const i of ids) { const v = X[i][feature]; if (v < low) low = v; if (v > high) high = v; }
      if (low === high) continue;
      for (let trial = 0; trial < config.thresholds; trial++) {
        const threshold = low + random() * (high - low);
        let nl = 0, sl = 0, ql = 0;
        for (const i of ids) if (X[i][feature] <= threshold) { nl++; sl += y[i]; ql += y[i] * y[i]; }
        const nr = ids.length - nl;
        if (nl < config.minLeaf || nr < config.minLeaf) continue;
        const sr = total - sl, qr = squares - ql;
        const nextLoss = ql - sl * sl / nl + qr - sr * sr / nr;
        if (nextLoss < bestLoss - 1e-9) { bestLoss = nextLoss; best = { feature, threshold }; }
      }
    }
    if (!best) return { value, n: ids.length };
    const left = [], right = [];
    for (const i of ids) (X[i][best.feature] <= best.threshold ? left : right).push(i);
    return { ...best, value, n: ids.length, left: build(left, depth + 1), right: build(right, depth + 1) };
  }
  for (let i = 0; i < config.trees; i++) trees.push(build(indexes, 0));
  return { algorithm: '自行实现 Extra-Trees 平方误差回归', seed, config: { ...config }, trees, nodes, width };
}
function predictForest(model, X) {
  return X.map(x => {
    let total = 0;
    for (const tree of model.trees) {
      let node = tree;
      while (node.left) node = x[node.feature] <= node.threshold ? node.left : node.right;
      total += node.value;
    }
    return Math.max(0, total / model.trees.length);
  });
}
function calendarBaseline(train) {
  const globalMean = mean(train.map(r => r.cnt)), groups = new Map();
  train.forEach(r => {
    const key = r.hr + '|' + r.workingday;
    if (!groups.has(key)) groups.set(key, { sum: 0, n: 0 });
    const g = groups.get(key); g.sum += r.cnt; g.n++;
  });
  return { trainingMean: globalMean, groups: [...groups.entries()].map(([key, g]) => ({ key, ...g, mean: g.sum / g.n })),
    predict: rows => rows.map(r => { const g = groups.get(r.hr + '|' + r.workingday); return g ? g.sum / g.n : globalMean; }) };
}
function summarizeSplit(rows, requested) {
  return { requestedStart: requested[0], requestedEnd: requested[1], n: rows.length,
    observedStart: rows.length ? iso(rows[0].timestamp) : null, observedEnd: rows.length ? iso(rows[rows.length - 1].timestamp) : null,
    observedDays: new Set(rows.map(r => r.dteday)).size };
}
function stratified(test, predicted) {
  const group = (name, keyFn, levels) => {
    const map = new Map(levels.map(key => [key, { actual: [], predicted: [] }]));
    test.forEach((r, i) => { const g = map.get(keyFn(r)); g.actual.push(r.cnt); g.predicted.push(predicted[i]); });
    return [...map].map(([level, g]) => ({ level, ...metrics(g.actual, g.predicted) }));
  };
  return { weather: group('weather', r => r.weathersit, [1, 2, 3, 4]),
    hr: group('hr', r => r.hr, Array.from({ length: 24 }, (_, i) => i)),
    weekType: group('weekType', r => r.workingday, [0, 1]),
    weekday: group('weekday', r => r.weekday, Array.from({ length: 7 }, (_, i) => i)),
    note: 'weekType=workingday 0/1（含节假日），weekday=周日 0 至周六 6；空组 n=0、指标 null。' };
}
function dailyPredictions(test, predicted) {
  const map = new Map();
  test.forEach((r, i) => {
    if (!map.has(r.dteday)) map.set(r.dteday, { date: r.dteday, n: 0, actual: 0, predicted: 0, hourlyAbsoluteError: 0 });
    const g = map.get(r.dteday); g.n++; g.actual += r.cnt; g.predicted += predicted[i]; g.hourlyAbsoluteError += Math.abs(predicted[i] - r.cnt);
  });
  return [...map.values()].map(g => ({ ...g, error: g.predicted - g.actual, absoluteError: Math.abs(g.predicted - g.actual), relativeError: g.actual ? (g.predicted - g.actual) / g.actual : null }));
}
function permutationImportance(model, X, actual, names, seed, repeats = 3) {
  const random = rng(seed), base = metrics(actual, predictForest(model, X)), out = [];
  for (let feature = 0; feature < names.length; feature++) {
    const changes = [];
    for (let repeat = 0; repeat < repeats; repeat++) {
      const order = Array.from({ length: X.length }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      const swapped = X.map((x, i) => { const row = [...x]; row[feature] = X[order[i]][feature]; return row; });
      const m = metrics(actual, predictForest(model, swapped)); changes.push({ deltaMAE: m.MAE - base.MAE, deltaRMSE: m.RMSE - base.RMSE });
    }
    out.push({ feature: names[feature], deltaMAE: mean(changes.map(c => c.deltaMAE)), deltaRMSE: mean(changes.map(c => c.deltaRMSE)), repeats: changes });
  }
  return { method: `逐列测试集置换，${repeats} 次；误差增量，不是 SHAP，不是因果解释；相关特征会共享重要性，置换可能破坏联合分布。`,
    seed, n: X.length, baseline: base, repeatCount: repeats, features: out.sort((a, b) => b.deltaMAE - a.deltaMAE) };
}
function runExperiment(prepared, options = {}) {
  const begin = performance.now();
  assert(prepared.audit.experimentAllowed, '审计阻断，不运行实验');
  const seed = options.seed === undefined ? SEED : options.seed;
  const configs = options.configs || CONFIGS;
  assert.equal(configs.length, 2, '必须只使用两组预先指定超参数');
  const splits = splitRows(prepared.rows), baseline = calendarBaseline(splits.train);
  const { features, provenance } = makeFeatures(prepared.rows, baseline.trainingMean);
  const bySplit = Object.fromEntries(Object.keys(SPLITS).map(k => [k, features.filter(f => f.row.dteday >= SPLITS[k][0] && f.row.dteday <= SPLITS[k][1])]));
  const yTrain = splits.train.map(r => r.cnt), yVal = splits.val.map(r => r.cnt), yTest = splits.test.map(r => r.cnt);
  const definitions = [
    { id: 'main', name: '主模型：日历＋过去需求 Extra-Trees', key: 'main', features: [...CALENDAR_FEATURES, ...LAG_FEATURES], scope: '部署模型；不含当前天气' },
    { id: 'calendar_only', name: '消融：仅日历 Extra-Trees', key: 'calendar', features: CALENDAR_FEATURES, scope: '无天气、无滞后' },
    { id: 'retrospective_weather', name: '回顾性：主特征＋当时实测天气', key: 'weather', features: [...CALENDAR_FEATURES, ...LAG_FEATURES, ...WEATHER_FEATURES], scope: '回顾性条件估计，不作为主部署模型' }
  ];
  const trials = [], selected = [];
  for (let d = 0; d < definitions.length; d++) {
    const definition = definitions[d], X = bySplit.train.map(f => f[definition.key]), V = bySplit.val.map(f => f[definition.key]);
    let winner = null;
    for (let c = 0; c < configs.length; c++) {
      const trialSeed = (seed + d * 1000 + c * 100) >>> 0, start = performance.now();
      const model = trainForest(X, yTrain, configs[c], trialSeed), fitSeconds = (performance.now() - start) / 1000;
      const pvStart = performance.now(), predicted = predictForest(model, V), validation = metrics(yVal, predicted);
      const trial = { model: definition.id, candidate: c, seed: trialSeed, config: { ...configs[c] }, validation,
        fitSeconds, validationPredictSeconds: (performance.now() - pvStart) / 1000, nodes: model.nodes };
      trials.push(trial);
      if (!winner || validation.MAE < winner.trial.validation.MAE) winner = { definition, model, trial };
    }
    selected.push(winner);
  }
  // 到这里选参已冻结；测试标签仅用于评估和滚动历史，不参与拟合或超参数选择。
  const freezeSeconds = (performance.now() - begin) / 1000;
  const testRowHash = crypto.createHash('sha256').update(splits.test.map(r => iso(r.timestamp)).join('\n')).digest('hex');
  const outputs = [], predictionMap = new Map();
  const add = (id, name, scope, predict, detail) => {
    const start = performance.now(), predicted = predict();
    const predictSeconds = (performance.now() - start) / 1000;
    assert.equal(predicted.length, splits.test.length);
    predictionMap.set(id, predicted);
    outputs.push({ id, model: name, scope, split: 'test', ...metrics(yTest, predicted), testRowHash, predictSeconds, ...detail });
  };
  add('calendar_mean', '日历时段×工作日训练历史均值', '仅 2011 训练目标拟合，缺组回退训练均值', () => baseline.predict(splits.test), { fitN: splits.train.length });
  add('seasonal_naive', '同小时上周季节 naive', '真实 t−168h；缺失回退训练均值；滚动一步', () => bySplit.test.map(f => f.seasonal), { fallbackN: provenance.perSplit.test.missing168 });
  for (const s of selected) add(s.definition.id, s.definition.name, s.definition.scope,
    () => predictForest(s.model, bySplit.test.map(f => f[s.definition.key])),
    { selectedCandidate: s.trial.candidate, config: s.trial.config, seed: s.trial.seed, features: s.definition.features,
      fitN: splits.train.length, fitSeconds: s.trial.fitSeconds, validation: s.trial.validation });
  const main = outputs.find(m => m.id === 'main'), naive = outputs.find(m => m.id === 'seasonal_naive');
  const permutationStart = performance.now(), mainSelected = selected.find(s => s.definition.id === 'main');
  const importance = permutationImportance(mainSelected.model, bySplit.test.map(f => f.main), yTest, mainSelected.definition.features, seed + 9000, options.permutationRepeats === undefined ? 3 : options.permutationRepeats);
  const permutationSeconds = (performance.now() - permutationStart) / 1000;
  const errors = dailyPredictions(splits.test, predictionMap.get('main')).map(g => ({ ...g, model: main.model }));
  const predictions = splits.test.map((r, i) => ({ timestamp: iso(r.timestamp), date: r.dteday, hr: r.hr, weather: r.weathersit,
    workingday: r.workingday, actual: r.cnt, predicted: predictionMap.get('main')[i], error: predictionMap.get('main')[i] - r.cnt,
    models: Object.fromEntries([...predictionMap].map(([id, p]) => [id, p[i]])) }));
  const dailyByModel = Object.fromEntries([...predictionMap].map(([id, p]) => [id, dailyPredictions(splits.test, p)]));
  const currentWeatherInMain = mainSelected.definition.features.some(name => WEATHER_FEATURES.includes(name));
  const targetExcludedFromFeatures = definitions.every(d => d.features.every(name => !FORBIDDEN.includes(name)));
  assert(!currentWeatherInMain && targetExcludedFromFeatures);
  const leakage = {
    passed: true, forbiddenPredictors: FORBIDDEN, currentWeatherInMain, trainingOnlyFallbackMean: baseline.trainingMean,
    targetExcludedFromFeatures, timestampStrictlyPastAssertion: true, history: provenance,
    fitRange: SPLITS.train, fitN: splits.train.length, parameterSelectionRange: SPLITS.val, testUsedForParameterSelection: false,
    selectedBeforeTestScoring: true, identicalTestRowsAssertion: outputs.every(m => m.n === splits.test.length && m.testRowHash === testRowHash),
    rollingProtocol: '按小时滚动一步：t 的预测可使用 timestamp<t 的真实需求，包括更早验证/测试真实值；无年初多步预测或递归全年预测声称。',
    availabilityAssumptions: 'workingday/holiday 视为预先已知日历；过去小时真实需求在下一小时开始前已可获取。时间戳按 UTC 无夏令时的逻辑小时轴解析（非当地时区换算）。',
    missingHistory: 't−24h/t−168h 精确时间查询，前24h均值只用 t−24h…t−1h 真实记录；缺失点不补零；全部缺失时回退仅训练期均值并附缺失标志/实际 n。',
    preprocessing: '无目标标准化、无全量拟合预处理；训练期起始缺滞后使用训练集均值常数，这是训练拟合参数，不使用验证/测试目标。',
    weatherProtocol: 'retrospective_weather 使用当小时实测天气，属于回顾性条件估计；主部署模型不使用当前天气或当前 casual/registered。'
  };
  assert(leakage.identicalTestRowsAssertion && !leakage.currentWeatherInMain && !leakage.testUsedForParameterSelection);
  return { schemaVersion: 'bikescope.experiment.v1', status: 'complete', seed, algorithm: '自行实现 Extra-Trees 回归；平方误差分裂、随机特征/连续随机阈值、全样本无 bootstrap、叶均值、树均值',
    software: { node: process.version, dependencies: '仅 Node.js 内置模块及项目 web/core.js' },
    split: Object.fromEntries(Object.entries(splits).map(([k, r]) => [k, summarizeSplit(r, SPLITS[k])])),
    tuning: { objective: '验证 MAE 最小；并列取候选 0；三种特征集各两组预设参数', candidates: configs, trials,
      selected: selected.map(s => ({ model: s.definition.id, candidate: s.trial.candidate, config: s.trial.config, seed: s.trial.seed })),
      frozenBeforeTest: true, refitTrainPlusValidation: false, note: '验证只选参，最终模型仍仅拟合 2011 年；不使用测试指标筛选部署模型。' },
    metrics: outputs, metricDefinitions: { MAE: '平均绝对误差，次/小时记录', RMSE: '均方根误差，次/小时记录', R2: '1−SSE/SST；SST=0 时 null', WAPE: 'Σ|误差|/Σ|实际|，比例非百分数；总量=0 时 null', residual: 'predicted−actual' },
    comparison: { main: 'main', naive: 'seasonal_naive', n: yTest.length, deltaMAE: main.MAE - naive.MAE,
      relativeMAEImprovement: naive.MAE ? (naive.MAE - main.MAE) / naive.MAE : null, deltaRMSE: main.RMSE - naive.RMSE,
      note: '负 delta 表示主模型误差更低；提升可为负，不隐瞒劣化。' },
    stratified: Object.fromEntries([...predictionMap].map(([id, p]) => [id, stratified(splits.test, p)])),
    permutationImportance: importance, predictions, errors, dailyPredictions: dailyByModel,
    dailyMetrics: Object.fromEntries(Object.entries(dailyByModel).map(([id, values]) => [id, metrics(values.map(v => v.actual), values.map(v => v.predicted))])),
    dailyAggregationNote: '仅聚合相同测试小时记录；n<24 时不得称完整24小时预测。实际小时总量与日表勾稽结果见 analysis.json。',
    leakageAssertions: leakage,
    timing: { selectionAndFeatureSeconds: freezeSeconds, permutationSeconds, experimentSeconds: (performance.now() - begin) / 1000,
      note: 'performance.now 实测秒数；包含特征、6 次拟合、预测、置换与汇总；不含数据读入/审计/图形文件写出。时间可变，随机预测可复现。' },
    limitations: ['固定一次时间划分，未做多窗口统计显著性检验。', '树模型不能可靠外推超出训练区间的时间趋势。', '天气组样本量不均衡，稀有组误差需结合 n 阅读。', '置换重要性不是 SHAP，也不是因果解释。', '缺失记录不是零需求；日聚合仍只覆盖已观测小时。'] };
}
const COLORS = ['#164f86', '#b04424', '#287747', '#70549a', '#8a6313'];
const escapeXML = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const text = (x, y, value, opts = '') => `<text x="${x}" y="${y}" ${opts}>${escapeXML(value)}</text>`;
function svgFrame(title, subtitle, body, height = 560) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="${height}" viewBox="0 0 1120 ${height}"><rect width="1120" height="${height}" fill="#fff"/><style>text{font-family:'Microsoft YaHei','Noto Sans CJK SC',sans-serif;font-size:15px;fill:#172536}.grid{stroke:#dce2e8;stroke-width:1}.axis{stroke:#526273;stroke-width:1.2}</style>${text(44, 38, title, 'style="font-size:24px;font-weight:700"')}${text(44, 67, subtitle, 'style="font-size:14px"')}${body}</svg>\n`;
}
function lineChart(title, subtitle, labels, series, options = {}) {
  const left = 98, top = 102, width = 962, height = 302;
  const values = series.flatMap(s => s.values.filter(Number.isFinite));
  const min = options.signed ? Math.min(0, ...values) : 0, max = Math.max(1, ...values), span = max - min || 1;
  const x = i => left + i * width / Math.max(1, labels.length - 1), y = v => top + height - (v - min) / span * height;
  let body = text(left, 91, options.yLabel || '需求量（次）');
  for (let i = 0; i <= 5; i++) {
    const value = min + span * i / 5, yy = y(value);
    body += `<line class="grid" x1="${left}" y1="${yy}" x2="${left + width}" y2="${yy}"/>` + text(left - 12, yy + 5, Math.round(value), 'text-anchor="end"');
  }
  if (options.signed) body += `<line class="axis" x1="${left}" y1="${y(0)}" x2="${left + width}" y2="${y(0)}"/>`;
  labels.forEach((label, i) => { if (i % Math.max(1, Math.ceil(labels.length / 12)) === 0 || i === labels.length - 1) body += text(x(i), top + height + 29, label, 'text-anchor="end" transform="rotate(-28 ' + x(i) + ' ' + (top + height + 29) + ')"'); });
  series.forEach((s, j) => {
    let segment = [];
    const flush = () => { if (segment.length) body += `<polyline points="${segment.join(' ')}" fill="none" stroke="${COLORS[j % COLORS.length]}" stroke-width="2.4"/>`; segment = []; };
    s.values.forEach((value, i) => { if (Number.isFinite(value)) segment.push(x(i) + ',' + y(value)); else flush(); }); flush();
    const ly = 510 + Math.floor(j / 3) * 25, lx = 80 + (j % 3) * 345;
    body += `<line x1="${lx}" y1="${ly - 5}" x2="${lx + 22}" y2="${ly - 5}" stroke="${COLORS[j % COLORS.length]}" stroke-width="3"/>` + text(lx + 30, ly, s.name);
  });
  return svgFrame(title, subtitle, body, series.length > 3 ? 590 : 560);
}
function barChart(title, subtitle, items, yLabel) {
  const left = 100, top = 116, width = 970, height = 282, max = Math.max(1, ...items.map(i => i.value || 0));
  let body = text(left, 92, yLabel);
  for (let tick = 0; tick <= 4; tick++) { const yy = top + height - height * tick / 4; body += `<line class="grid" x1="${left}" y1="${yy}" x2="${left + width}" y2="${yy}"/>` + text(left - 12, yy + 5, round(max * tick / 4), 'text-anchor="end"'); }
  items.forEach((item, i) => {
    const bw = width / items.length, x = left + (i + .18) * bw, h = (item.value || 0) / max * height;
    body += `<rect x="${x}" y="${top + height - h}" width="${bw * .64}" height="${h}" fill="${COLORS[i % COLORS.length]}"/>`;
    body += text(x + bw * .32, top + height - h - 12, item.value === null ? 'n=0 / 不可定义' : round(item.value), 'text-anchor="middle"');
    body += text(x + bw * .32, top + height + 30, item.label, 'text-anchor="middle" style="font-size:14px"');
    if (item.note) body += text(x + bw * .32, top + height + 57, item.note, 'text-anchor="middle" style="font-size:13px"');
  });
  return svgFrame(title, subtitle, body);
}
function figures(analysis, experiment) {
  const e = analysis.eda, out = {};
  out['01-monthly-trend.svg'] = lineChart('图1　24个月骑行用户总量', '按真实小时记录汇总；无观测月份留空，不补零；蓝=全部，橙=临时，绿=注册', e.monthly.map(g => g.month), TARGETS.map(c => ({ name: LABELS[c], values: e.monthly.map(g => g.sums[c]) })));
  for (const w of [0, 1]) out[`0${w + 2}-hourly-workingday-${w}.svg`] = lineChart(`图${w + 2}　${w ? '工作日' : '非工作日'}三类用户小时均值`, 'workingday=' + w + '；各小时以真实样本 n 为分母，详细 n 见 analysis.json；无观测留空', Array.from({ length: 24 }, (_, i) => String(i)), TARGETS.map(c => ({ name: LABELS[c], values: e.hourly.filter(g => g.workingday === w).map(g => g.means[c]) })), { yLabel: '平均需求（次/记录）' });
  let heat = '';
  const max = Math.max(1, ...e.heatmap.map(g => g.means.cnt || 0)), left = 95, top = 119, cw = 39, ch = 47;
  e.heatmap.forEach(g => {
    const f = g.means.cnt === null ? null : g.means.cnt / max;
    const color = f === null ? '#eceff2' : `rgb(${Math.round(239 - f * 168)},${Math.round(246 - f * 113)},${Math.round(253 - f * 54)})`;
    const x = left + g.hr * cw, y = top + g.weekday * ch;
    heat += `<rect x="${x}" y="${y}" width="${cw - 1}" height="${ch - 1}" fill="${color}"><title>${escapeXML(Core.WEEKDAYS[g.weekday] + ' ' + g.hr + ':00；均值=' + round(g.means.cnt) + '；n=' + g.n)}</title></rect>`;
  });
  for (let h = 0; h < 24; h++) heat += text(left + h * cw + cw / 2, top - 14, h, 'text-anchor="middle"');
  Core.WEEKDAYS.forEach((name, i) => { heat += text(left - 12, top + i * ch + 29, name, 'text-anchor="end"'); });
  for (let k = 0; k < 10; k++) { const f = k / 9; heat += `<rect x="${left + k * 28}" y="477" width="28" height="16" fill="rgb(${Math.round(239 - f * 168)},${Math.round(246 - f * 113)},${Math.round(253 - f * 54)})"/>`; }
  heat += text(left, 520, '0') + text(left + 280, 520, round(max)) + text(left + 340, 492, '色阶：全部用户小时均值（次/记录）；灰色为未观测');
  out['04-weekday-hour-heatmap.svg'] = svgFrame('图4　星期×小时需求热图', '每格均值=真实需求和/实际记录数；鼠标提示含 n，完整均值与 n 见 analysis.json', heat);
  out['05-weather-samples.svg'] = barChart('图5　天气编码样本量与观察均值', '不猜测天气语义；组间样本与时间构成不同，不作因果结论', e.weather.map(g => ({ label: '天气编码 ' + g.weathersit, value: g.n, note: '需求均值=' + round(g.means.cnt) })), '真实小时记录数 n');
  out['06-model-errors.svg'] = barChart('图6　同一测试小时集合的模型 MAE', '2012年7–12月；均为 n=' + experiment.split.test.n + '；天气条件估计与部署模型明确分离', experiment.metrics.map(m => ({ label: ({ calendar_mean: '时段均值', seasonal_naive: '上周 naive', main: '部署主模型', calendar_only: '无滞后消融', retrospective_weather: '回顾性实测天气' })[m.id], value: m.MAE, note: 'RMSE=' + round(m.RMSE) })), 'MAE（次/小时记录）');
  const daily = experiment.dailyPredictions.main;
  out['07-test-daily-demand.svg'] = lineChart('图7　测试期日聚合实际与预测需求', '只聚合相同已观测小时；缺小时不补零；蓝色实际，橙色部署主模型预测', daily.map(g => g.date.slice(5)), [{ name: '实际日聚合', values: daily.map(g => g.actual) }, { name: '主模型预测日聚合', values: daily.map(g => g.predicted) }]);
  out['08-test-daily-residual.svg'] = lineChart('图8　测试期日聚合残差', '残差=预测−实际；正值高估、负值低估；仅覆盖各日实际观测小时', daily.map(g => g.date.slice(5)), [{ name: '主模型日聚合残差', values: daily.map(g => g.error) }], { signed: true, yLabel: '残差（次）' });
  const residuals = experiment.predictions.map(p => p.error), lo = Math.min(...residuals), hi = Math.max(...residuals), span = hi - lo || 1;
  const bins = Array.from({ length: 12 }, (_, i) => ({ start: lo + span * i / 12, end: lo + span * (i + 1) / 12, n: 0 }));
  residuals.forEach(r => { bins[Math.min(11, Math.floor((r - lo) / span * 12))].n++; });
  out['09-hourly-residual-histogram.svg'] = barChart('图9　测试小时残差直方图', '12个等宽区间，端点与计数由脚本计算；残差=预测−实际', bins.map(b => ({ label: Math.round(b.start) + '…' + Math.round(b.end), value: b.n })), '小时记录数 n');
  return out;
}
function summaryText(analysis, experiment) {
  const a = analysis.audit, e = analysis.eda;
  const lines = ['BikeScope 可复算计算摘要（只引用本次输入计算值）', `输入 SHA-256：${analysis.input.sha256}`,
    `审计：小时记录 ${a.hour.rawRows}；日记录 ${a.day.rawRows}；日期覆盖 ${a.calendarDays} 日；未记录小时槽 ${a.missingHourlySlots}（绝不补零）。`,
    `缺失单元格：小时 ${a.hour.missingCells}，日 ${a.day.missingCells}；重复行：小时 ${a.hour.duplicateRows}，日 ${a.day.duplicateRows}；重复时间键：小时 ${a.hour.duplicateKeys}，日 ${a.day.duplicateKeys}。`,
    `cnt 恒等式违例：小时 ${a.hour.identityFailures}，日 ${a.day.identityFailures}。三度量日小时勾稽：逐项检查 ${a.reconciliation.n} 日，全部通过 ${a.reconciliation.matchedDays} 日，违例 ${a.reconciliation.mismatchDays} 日。`,
    a.dictionary.policy,
    ...e.pearson.map(p => `Pearson ${p.feature} 对 cnt：r=${round(p.r)}，n=${p.n}；不代表因果。`),
    `日表 Tukey 异常候选 ${e.dailyAnomalies.candidates.length} 日，下界 ${round(e.dailyAnomalies.lower)}、上界 ${round(e.dailyAnomalies.upper)}；不等于数据错误。`,
    `算法：${experiment.algorithm}；随机种子 ${experiment.seed}。`,
    ...Object.entries(experiment.split).map(([k, s]) => `${k}：${s.requestedStart} 至 ${s.requestedEnd}；实际 ${s.observedStart} 至 ${s.observedEnd}；n=${s.n}。`),
    '验证 MAE 在两组预设超参数中选优后冻结；最终只拟合 2011 年，不重拟合验证期；全部模型相同测试小时行。',
    ...experiment.metrics.map(m => `${m.model}：MAE=${round(m.MAE)}；RMSE=${round(m.RMSE)}；R²=${round(m.R2)}；WAPE=${m.WAPE === null ? '不可定义' : (m.WAPE * 100).toFixed(3) + '%'}；n=${m.n}；${m.scope}。`),
    `主模型相对上周 naive 的 MAE 改善=${experiment.comparison.relativeMAEImprovement === null ? '不可定义' : (experiment.comparison.relativeMAEImprovement * 100).toFixed(3) + '%'}（可以为负）；MAE差=${round(experiment.comparison.deltaMAE)}。`,
    ...experiment.tuning.selected.map(s => `冻结参数 ${s.model}：候选 ${s.candidate}，种子 ${s.seed}，${JSON.stringify(s.config)}。`),
    `特征无泄漏断言：${experiment.leakageAssertions.passed ? '通过' : '未通过'}；${experiment.leakageAssertions.rollingProtocol}`,
    experiment.leakageAssertions.missingHistory, experiment.leakageAssertions.weatherProtocol,
    `置换重要性：${experiment.permutationImportance.method}`,
    `实验实测秒数=${experiment.timing.experimentSeconds.toFixed(6)}；置换秒数=${experiment.timing.permutationSeconds.toFixed(6)}；全计算（含读取/审计、绘图构造）秒数=${analysis.timing.computeSeconds.toFixed(6)}；写盘秒数见 analysis.json。`,
    ...experiment.tuning.trials.map(t => `拟合 ${t.model} 候选${t.candidate}：${t.fitSeconds.toFixed(6)}秒；验证 MAE=${round(t.validation.MAE)}。`),
    '24月总量（缺记录不补零）：', ...e.monthly.map(g => `${g.month}：n=${g.n}；全部=${g.sums.cnt}；临时=${g.sums.casual}；注册=${g.sums.registered}`),
    '工作日×小时三用户均值及样本量：', ...e.hourly.map(g => `workingday=${g.workingday}，hr=${g.hr}，n=${g.n}；全部=${round(g.means.cnt)}；临时=${round(g.means.casual)}；注册=${round(g.means.registered)}`),
    '天气样本量与均值：', ...e.weather.map(g => `天气编码 ${g.weathersit}：n=${g.n}；全部=${round(g.means.cnt)}；临时=${round(g.means.casual)}；注册=${round(g.means.registered)}`),
    '局限：', ...experiment.limitations, '完整分层误差、逐时预测与逐日聚合、空洞时间戳及逐项勾稽分别见 experiment.json 和 analysis.json。'];
  return lines.join('\n') + '\n';
}
function analyzeData(data, options = {}) {
  const prepared = auditDataset(data);
  const analysis = { schemaVersion: 'bikescope.analysis.v1', source: prepared.source, audit: prepared.audit, eda: eda(prepared) };
  return { analysis, experiment: prepared.audit.experimentAllowed ? runExperiment(prepared, options) : null };
}
function ensureDirectory(directory) {
  if (!fs.existsSync(path.dirname(directory))) throw new Error('父目录不存在：' + path.dirname(directory));
  if (fs.existsSync(directory)) { if (!fs.statSync(directory).isDirectory()) throw new Error('输出路径不是目录：' + directory); }
  else fs.mkdirSync(directory);
}
function writeOutput(filename, content) {
  // 覆盖前读取现有内容；仅改本引擎固定产物，不清空目录或删除其他代理文件。
  if (fs.existsSync(filename)) fs.readFileSync(filename, 'utf8');
  fs.writeFileSync(filename, content, 'utf8');
}
function main() {
  const root = path.resolve(__dirname, '..'), input = path.join(root, 'web', 'dataset.js');
  if (!fs.existsSync(input)) {
    console.log('等待 web/dataset.js：未读取真实数据，未输出任何合成业务数据。可运行 node src/analyze.test.js 验证合成夹具。');
    return { status: 'waiting-for-dataset' };
  }
  const start = performance.now(), loaded = loadDataset(input), prepared = auditDataset(loaded.data);
  const resultDir = path.join(root, 'results'), figureDir = path.join(root, 'figures');
  ensureDirectory(resultDir);
  const analysis = { schemaVersion: 'bikescope.analysis.v1', status: prepared.audit.experimentAllowed ? 'complete' : 'blocked',
    input: { file: 'web/dataset.js', sha256: loaded.sha256, bytes: loaded.bytes }, source: prepared.source, audit: prepared.audit,
    eda: eda(prepared), timing: {} };
  let experiment;
  if (prepared.audit.experimentAllowed) {
    try { experiment = runExperiment(prepared); }
    catch (error) {
      prepared.audit.blocking.push(error.message);
      prepared.audit.experimentAllowed = false;
      analysis.status = 'blocked';
    }
  }
  if (!prepared.audit.experimentAllowed) {
    analysis.timing.computeSeconds = (performance.now() - start) / 1000;
    writeOutput(path.join(resultDir, 'analysis.json'), plainJSON(analysis));
    const blocked = { schemaVersion: 'bikescope.experiment.v1', status: 'blocked', input: analysis.input, metrics: [], predictions: [], errors: [], reasons: prepared.audit.blocking };
    writeOutput(path.join(resultDir, 'experiment.json'), plainJSON(blocked));
    writeOutput(path.join(root, 'web', 'experiment.js'), 'window.BIKE_EXPERIMENT=' + JSON.stringify(blocked).replace(/</g, '\\u003c') + ';\n');
    writeOutput(path.join(resultDir, 'calc-summary.txt'), '审计阻断：' + prepared.audit.blocking.join('；') + '\n未运行实验，未生成本次图。现有 figures 可能来自旧输入，禁止当作本次结果引用。\n');
    throw new Error('已写审计报告，实验停止：' + prepared.audit.blocking.join('；'));
  }
  experiment.input = analysis.input;
  const graphics = figures(analysis, experiment);
  analysis.figures = Object.keys(graphics).map(name => 'figures/' + name);
  analysis.timing.computeSeconds = (performance.now() - start) / 1000;
  ensureDirectory(figureDir);
  const writeStart = performance.now();
  writeOutput(path.join(resultDir, 'experiment.json'), plainJSON(experiment));
  writeOutput(path.join(root, 'web', 'experiment.js'), 'window.BIKE_EXPERIMENT=' + JSON.stringify(experiment).replace(/</g, '\\u003c') + ';\n');
  writeOutput(path.join(resultDir, 'calc-summary.txt'), summaryText(analysis, experiment));
  Object.entries(graphics).forEach(([name, code]) => writeOutput(path.join(figureDir, name), code));
  analysis.timing.artifactWriteSeconds = (performance.now() - writeStart) / 1000;
  analysis.timing.totalBeforeFinalManifestSeconds = (performance.now() - start) / 1000;
  analysis.timing.note = '最后 analysis.json 清单写盘不计入；运行秒数真实测量，不作为随机复现断言。';
  writeOutput(path.join(resultDir, 'analysis.json'), plainJSON(analysis));
  console.log(`真实 dataset.js 已分析；train/val/test=${experiment.split.train.n}/${experiment.split.val.n}/${experiment.split.test.n}；主模型 MAE=${round(experiment.metrics.find(m => m.id === 'main').MAE)}；生成 ${Object.keys(graphics).length} 幅 SVG。`);
  return { analysis, experiment };
}
module.exports = { SEED, HOUR, DAY, SPLITS, CONFIGS, CALENDAR_FEATURES, LAG_FEATURES, WEATHER_FEATURES, loadDataset,
  rng, stamp, quantile, auditTable, auditDataset, eda, metrics, splitRows, makeFeatures, trainForest, predictForest,
  calendarBaseline, stratified, dailyPredictions, permutationImportance, runExperiment, analyzeData, figures, summaryText, main };
if (require.main === module) {
  try { main(); } catch (error) { console.error('计算失败：' + error.message); process.exitCode = 1; }
}
