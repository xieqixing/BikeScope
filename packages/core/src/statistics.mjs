/** Shared statistics for the browser and the Node engine. Zero dependencies, no hard-coded years. */
import { WEEKDAYS, isValidDate, rowsToObjects } from './schema.mjs';
import { weatherLabel } from './dictionary.mjs';

export const CATEGORIES = { cnt: '全部用户', casual: '临时用户', registered: '注册用户' };
export const DEFAULT_FILTERS = Object.freeze({
  start: '', end: '', workingday: 'all', weather: 'all', weekday: 'all',
  category: 'cnt', hourStart: 0, hourEnd: 23
});
const num = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;

export function sanitizeFilters(input, extent, capabilities) {
  const f = { ...DEFAULT_FILTERS, ...(input || {}) };
  f.start = isValidDate(f.start) ? f.start : (extent?.[0] || '');
  f.end = isValidDate(f.end) ? f.end : (extent?.[1] || '');
  if (f.start && f.end && f.start > f.end) [f.start, f.end] = [f.end, f.start];
  f.workingday = ['all', '0', '1'].includes(String(f.workingday)) ? String(f.workingday) : 'all';
  f.weekday = ['all', '0', '1', '2', '3', '4', '5', '6'].includes(String(f.weekday)) ? String(f.weekday) : 'all';
  // A source without weather columns must not silently produce an empty sample.
  f.weather = capabilities?.hasWeather && ['1', '2', '3', '4'].includes(String(f.weather)) ? String(f.weather) : 'all';
  f.category = Object.hasOwn(CATEGORIES, f.category) && (f.category === 'cnt' || capabilities?.hasUserSplit) ? f.category : 'cnt';
  const bounded = v => num(v) ? Math.min(23, Math.max(0, Math.round(Number(v)))) : null;
  f.hourStart = bounded(f.hourStart) ?? 0;
  f.hourEnd = bounded(f.hourEnd) ?? 23;
  if (f.hourStart > f.hourEnd) [f.hourStart, f.hourEnd] = [f.hourEnd, f.hourStart];
  return f;
}

export function filterRows(rows, filters) {
  const f = { ...DEFAULT_FILTERS, ...filters };
  return rows.filter(r =>
    (!f.start || r.dteday >= f.start) &&
    (!f.end || r.dteday <= f.end) &&
    (f.workingday === 'all' || Number(r.workingday) === Number(f.workingday)) &&
    (f.weekday === 'all' || Number(r.weekday) === Number(f.weekday)) &&
    (f.weather === 'all' || Number(r.weathersit) === Number(f.weather)) &&
    Number(r.hr) >= f.hourStart && Number(r.hr) <= f.hourEnd
  );
}

export function summarize(rows, category = 'cnt') {
  const key = CATEGORIES[category] ? category : 'cnt';
  const total = rows.reduce((s, r) => s + Number(r[key] ?? 0), 0);
  const casual = rows.reduce((s, r) => s + Number(r.casual ?? 0), 0);
  const registered = rows.reduce((s, r) => s + Number(r.registered ?? 0), 0);
  return {
    n: rows.length,
    total,
    mean: rows.length ? total / rows.length : null,
    days: new Set(rows.map(r => r.dteday)).size,
    casual, registered,
    registeredShare: casual + registered > 0 ? registered / (casual + registered) : null,
    hasUserSplit: rows.some(r => r.casual !== null && r.registered !== null)
  };
}

export function groupMean(rows, keys, category = 'cnt') {
  const map = new Map();
  for (const r of rows) {
    const value = Number(r[category]);
    if (!num(value)) continue;
    const key = keys.map(k => String(r[k])).join('|');
    if (!map.has(key)) {
      map.set(key, { ...Object.fromEntries(keys.map(k => [k, r[k]])), n: 0, sum: 0 });
    }
    const g = map.get(key);
    g.n++; g.sum += value;
  }
  return [...map.values()].map(g => ({ ...g, mean: g.sum / g.n })).sort((a, b) => {
    for (const k of keys) {
      if (a[k] < b[k]) return -1;
      if (a[k] > b[k]) return 1;
    }
    return 0;
  });
}

export function pearson(rows, x, y) {
  const usable = rows.filter(r => num(r[x]) && num(r[y]));
  if (usable.length < 2) return null;
  const mx = mean(usable.map(r => Number(r[x]))), my = mean(usable.map(r => Number(r[y])));
  let sx = 0, sy = 0, sxy = 0;
  for (const r of usable) {
    const dx = Number(r[x]) - mx, dy = Number(r[y]) - my;
    sx += dx * dx; sy += dy * dy; sxy += dx * dy;
  }
  return sx && sy ? sxy / Math.sqrt(sx * sy) : null;
}

export function quantile(values, p) {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y), x = (a.length - 1) * p, i = Math.floor(x);
  return a[i] + (a[Math.min(i + 1, a.length - 1)] - a[i]) * (x - i);
}

export function eda(rows, capabilities) {
  const monthly = groupMean(rows.map(r => ({ ...r, month: r.dteday.slice(0, 7) })), ['month'], 'cnt');
  const hourly = groupMean(rows, ['workingday', 'hr'], 'cnt');
  const heatmap = groupMean(rows, ['weekday', 'hr'], 'cnt');
  const weather = capabilities?.hasWeather
    ? groupMean(rows, ['weathersit'], 'cnt').map(g => ({ ...g, label: weatherLabel(g.weathersit) }))
    : [];
  const dailyMap = groupMean(rows, ['dteday'], 'cnt');
  const daily = dailyMap.map(d => ({ date: d.dteday, actual: d.sum, n: d.n, mean: d.mean }));
  const q1 = quantile(daily.map(d => d.actual), .25), q3 = quantile(daily.map(d => d.actual), .75);
  // An empty sample yields null quartiles; comparisons against null would coerce to 0
  // and wrongly mark every date as an outlier. Keep an honest empty candidate list.
  const lower = q1 === null || q3 === null ? null : q1 - 1.5 * (q3 - q1);
  const upper = q1 === null || q3 === null ? null : q3 + 1.5 * (q3 - q1);
  const demand = rows.map(r => Number(r.cnt));
  return {
    monthly, hourly, heatmap, weather, daily,
    pearson: capabilities?.hasTemperature ? [
      { feature: 'temp', target: 'cnt', r: pearson(rows, 'temp', 'cnt'), n: rows.length },
      { feature: 'hum', target: 'cnt', r: pearson(rows, 'hum', 'cnt'), n: rows.length },
      { feature: 'windspeed', target: 'cnt', r: pearson(rows, 'windspeed', 'cnt'), n: rows.length }
    ].filter(p => p.r !== null) : [],
    quantiles: { cnt: { n: demand.length, method: '线性插值 (n-1)p', values: Object.fromEntries([0, .01, .05, .25, .5, .75, .95, .99, 1].map(p => [p, quantile(demand, p)])) } },
    dailyAnomalies: { method: '日聚合 Tukey 1.5×IQR；候选非错误或事件证明', n: daily.length, q1, q3, lower, upper,
      candidates: lower === null ? [] : daily.filter(d => d.actual < lower || d.actual > upper) },
    weatherAvailable: !!capabilities?.hasWeather,
    note: '所有均值以真实存在记录数为分母；缺失小时不补零。'
  };
}

export { rowsToObjects, WEEKDAYS, mean };
