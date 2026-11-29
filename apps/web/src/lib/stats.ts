/* 纯前端筛选与聚合。
 * 口径：一行 hour 是一条小时记录；需求口径（cnt / casual / registered）决定求和字段。
 * 所有均值以该组真实有效样本数 n 为分母；没有样本的组不出现，绝不补零。
 * 天气、用户拆分等字段可能为 null，缺失值直接跳过，不换算、不伪造。 */

import type { Capabilities, Category, Filters, HourRow } from './api';
import { weatherTag } from './dictionary';

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export const CATEGORY_LABELS: Record<Category, string> = {
  cnt: '全部用户',
  casual: '临时用户',
  registered: '注册用户',
};

export const WEATHER_CODES = [1, 2, 3, 4] as const;

/* ---------- 格式与日期工具 ---------- */

export function fmt(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pct(value: number | null): string {
  return value === null ? '不可定义' : fmt(value * 100, 1) + '%';
}

export function hourLabel(hour: number): string {
  return String(hour).padStart(2, '0') + ':00';
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export function dateDistance(a: string, b: string): number {
  return (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000;
}

/* ---------- 筛选规整 ---------- */

const WORKINGDAY_VALUES = ['all', '0', '1'];
const WEATHER_VALUES = ['all', '1', '2', '3', '4'];
const WEEKDAY_VALUES = ['all', '0', '1', '2', '3', '4', '5', '6'];

export function defaultFilters(extent: [string, string] = ['', '']): Filters {
  return {
    start: extent[0],
    end: extent[1],
    workingday: 'all',
    weather: 'all',
    weekday: 'all',
    hourStart: 0,
    hourEnd: 23,
    category: 'cnt',
  };
}

export function sanitizeFilters(
  input: Partial<Filters> | null | undefined,
  extent: [string, string],
  caps: Capabilities,
): Filters {
  const raw = input ?? {};
  const f = defaultFilters(extent);
  f.start = typeof raw.start === 'string' && isValidDate(raw.start) ? raw.start : extent[0];
  f.end = typeof raw.end === 'string' && isValidDate(raw.end) ? raw.end : extent[1];
  if (f.start && f.end && f.start > f.end) {
    const t = f.start; f.start = f.end; f.end = t;
  }
  f.workingday = WORKINGDAY_VALUES.includes(String(raw.workingday))
    ? (String(raw.workingday) as Filters['workingday'])
    : 'all';
  f.weather = caps.hasWeather && WEATHER_VALUES.includes(String(raw.weather)) ? String(raw.weather) : 'all';
  f.weekday = WEEKDAY_VALUES.includes(String(raw.weekday)) ? String(raw.weekday) : 'all';
  const bound = (v: unknown, fallback: number): number => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.min(23, Math.max(0, Math.round(n))) : fallback;
  };
  f.hourStart = bound(raw.hourStart, 0);
  f.hourEnd = bound(raw.hourEnd, 23);
  if (f.hourStart > f.hourEnd) {
    const t = f.hourStart; f.hourStart = f.hourEnd; f.hourEnd = t;
  }
  f.category = (raw.category === 'casual' || raw.category === 'registered') && caps.hasUserSplit
    ? raw.category
    : 'cnt';
  return f;
}

export function filterRows(rows: HourRow[], f: Filters): HourRow[] {
  return rows.filter(row => {
    if (f.start && row.dteday < f.start) return false;
    if (f.end && row.dteday > f.end) return false;
    if (f.workingday !== 'all' && row.workingday !== Number(f.workingday)) return false;
    if (f.weather !== 'all' && row.weathersit !== Number(f.weather)) return false;
    if (f.weekday !== 'all' && row.weekday !== Number(f.weekday)) return false;
    if (row.hr < f.hourStart || row.hr > f.hourEnd) return false;
    return true;
  });
}

export function filterDescription(f: Filters): string {
  return [
    `${f.start || '不限'} 至 ${f.end || '不限'}`,
    f.workingday === 'all' ? '全部日类型' : f.workingday === '1' ? '工作日' : '非工作日',
    f.weather === 'all' ? '全部天气' : weatherTag(Number(f.weather)),
    f.weekday === 'all' ? '全部星期' : WEEKDAYS[Number(f.weekday)],
    `${hourLabel(f.hourStart)}–${hourLabel(f.hourEnd)}`,
    CATEGORY_LABELS[f.category],
  ].join('；');
}

/* ---------- 需求口径与样本 ---------- */

export function demandOf(row: HourRow, category: Category): number | null {
  if (category === 'cnt') return row.cnt;
  if (category === 'casual') return row.casual;
  return row.registered;
}

export interface DemandSample {
  row: HourRow;
  value: number;
}

/** 只保留该口径下真实有值的记录；null 值不补零、不计入分母。 */
export function demandSamples(rows: HourRow[], category: Category): DemandSample[] {
  const out: DemandSample[] = [];
  for (const row of rows) {
    const value = demandOf(row, category);
    if (value !== null) out.push({ row, value });
  }
  return out;
}

/* ---------- KPI ---------- */

export interface KpiSummary {
  n: number;
  totalRows: number;
  total: number;
  mean: number | null;
  days: number;
  casual: number | null;
  registered: number | null;
  registeredShare: number | null;
  identityFailures: number;
}

export function summarize(rows: HourRow[], category: Category): KpiSummary {
  const samples = demandSamples(rows, category);
  const total = samples.reduce((s, x) => s + x.value, 0);
  const days = new Set(samples.map(x => x.row.dteday)).size;
  let casualSum = 0, casualN = 0, registeredSum = 0, registeredN = 0, identityFailures = 0;
  for (const { row } of samples) {
    if (row.casual !== null) { casualSum += row.casual; casualN++; }
    if (row.registered !== null) { registeredSum += row.registered; registeredN++; }
    if (row.casual !== null && row.registered !== null && row.cnt !== row.casual + row.registered) {
      identityFailures++;
    }
  }
  const casual = casualN ? casualSum : null;
  const registered = registeredN ? registeredSum : null;
  const both = casual !== null && registered !== null ? casual + registered : null;
  return {
    n: samples.length,
    totalRows: rows.length,
    total,
    mean: samples.length ? total / samples.length : null,
    days,
    casual,
    registered,
    registeredShare: both && both > 0 && registered !== null ? registered / both : null,
    identityFailures,
  };
}

/* ---------- 各视图聚合 ---------- */

export interface DailyPoint {
  date: string;
  sum: number;
  mean: number;
  n: number;
}

/** 日序列：日内已筛选小时的需求合计；没有记录的日期不出现。 */
export function dailySeries(rows: HourRow[], category: Category): DailyPoint[] {
  const map = new Map<string, { sum: number; n: number }>();
  for (const { row, value } of demandSamples(rows, category)) {
    const cur = map.get(row.dteday);
    if (cur) { cur.sum += value; cur.n++; }
    else map.set(row.dteday, { sum: value, n: 1 });
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, v]) => ({ date, sum: v.sum, mean: v.sum / v.n, n: v.n }));
}

export interface HourPoint {
  workingday: number;
  hr: number;
  mean: number;
  n: number;
}

/** 工作日 / 非工作日 × 24 小时的独立均值；缺记录的小时不生成点，折线断开。 */
export function hourlyProfile(rows: HourRow[], category: Category): HourPoint[] {
  const map = new Map<string, { workingday: number; hr: number; sum: number; n: number }>();
  for (const { row, value } of demandSamples(rows, category)) {
    const key = `${row.workingday}|${row.hr}`;
    const cur = map.get(key);
    if (cur) { cur.sum += value; cur.n++; }
    else map.set(key, { workingday: row.workingday, hr: row.hr, sum: value, n: 1 });
  }
  return [...map.values()]
    .map(g => ({ workingday: g.workingday, hr: g.hr, mean: g.sum / g.n, n: g.n }))
    .sort((a, b) => a.workingday - b.workingday || a.hr - b.hr);
}

export function peakHour(rows: HourRow[], category: Category): { hr: number; mean: number; n: number } | null {
  const map = new Map<number, { sum: number; n: number }>();
  for (const { row, value } of demandSamples(rows, category)) {
    const cur = map.get(row.hr);
    if (cur) { cur.sum += value; cur.n++; }
    else map.set(row.hr, { sum: value, n: 1 });
  }
  let best: { hr: number; mean: number; n: number } | null = null;
  for (const [hr, v] of map) {
    const mean = v.sum / v.n;
    if (!best || mean > best.mean || (mean === best.mean && hr < best.hr)) best = { hr, mean, n: v.n };
  }
  return best;
}

export interface HeatPoint {
  weekday: number;
  hr: number;
  mean: number;
  n: number;
}

export function weekHourHeatmap(rows: HourRow[], category: Category): HeatPoint[] {
  const map = new Map<string, { weekday: number; hr: number; sum: number; n: number }>();
  for (const { row, value } of demandSamples(rows, category)) {
    const key = `${row.weekday}|${row.hr}`;
    const cur = map.get(key);
    if (cur) { cur.sum += value; cur.n++; }
    else map.set(key, { weekday: row.weekday, hr: row.hr, sum: value, n: 1 });
  }
  return [...map.values()]
    .map(g => ({ weekday: g.weekday, hr: g.hr, mean: g.sum / g.n, n: g.n }))
    .sort((a, b) => a.weekday - b.weekday || a.hr - b.hr);
}

export interface WeatherPoint {
  weathersit: number;
  mean: number;
  sum: number;
  n: number;
}

/** 天气组均值；weathersit 为 null 的记录不参与，未出现的天气组不补零。 */
export function weatherBars(rows: HourRow[], category: Category): WeatherPoint[] {
  const map = new Map<number, { sum: number; n: number }>();
  for (const { row, value } of demandSamples(rows, category)) {
    if (row.weathersit === null) continue;
    const cur = map.get(row.weathersit);
    if (cur) { cur.sum += value; cur.n++; }
    else map.set(row.weathersit, { sum: value, n: 1 });
  }
  return [...map.entries()]
    .map(([weathersit, v]) => ({ weathersit, sum: v.sum, mean: v.sum / v.n, n: v.n }))
    .sort((a, b) => a.weathersit - b.weathersit);
}

export type ScatterKey = 'temp' | 'hum';

export interface ScatterPoint {
  x: number;
  y: number;
  workingday: number;
}

export function hasEnvironmentField(rows: HourRow[], key: ScatterKey): boolean {
  return rows.some(row => row[key] !== null);
}

export function hasWeatherData(rows: HourRow[]): boolean {
  return rows.some(row => row.weathersit !== null || row.temp !== null || row.hum !== null);
}

export function hasUserSplitData(rows: HourRow[]): boolean {
  return rows.some(row => row.casual !== null && row.registered !== null);
}

/** 散点：仅绘制横轴字段与需求口径都真实有值的记录，全部绘制、不抽样。 */
export function scatterPoints(rows: HourRow[], category: Category, key: ScatterKey): ScatterPoint[] {
  const out: ScatterPoint[] = [];
  for (const { row, value } of demandSamples(rows, category)) {
    const x = row[key];
    if (x === null) continue;
    out.push({ x, y: value, workingday: row.workingday });
  }
  return out;
}

export interface Composition {
  casual: number;
  registered: number;
  total: number;
  /** 同时含 casual 与 registered 的记录数。 */
  n: number;
}

/** 同一批记录中的用户构成；字段缺失或总需求为 0 时返回 null（不补零、占比不可定义）。 */
export function userComposition(rows: HourRow[]): Composition | null {
  let casual = 0, registered = 0, n = 0;
  for (const row of rows) {
    if (row.casual === null || row.registered === null) continue;
    casual += row.casual;
    registered += row.registered;
    n++;
  }
  const total = casual + registered;
  return n > 0 && total > 0 ? { casual, registered, total, n } : null;
}

export function pearson(points: ScatterPoint[]): number | null {
  if (points.length < 2) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const my = points.reduce((s, p) => s + p.y, 0) / points.length;
  let sx = 0, sy = 0, sxy = 0;
  for (const p of points) {
    const dx = p.x - mx, dy = p.y - my;
    sx += dx * dx; sy += dy * dy; sxy += dx * dy;
  }
  return sx && sy ? sxy / Math.sqrt(sx * sy) : null;
}
