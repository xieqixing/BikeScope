/** Unified dataset contract for BikeScope v2. Works for any year and any source. */
export const DATASET_SCHEMA_VERSION = 'bikescope.dataset.v2';
export const HOUR_REQUIRED = ['dteday', 'hr', 'cnt'];
export const DAY_REQUIRED = ['dteday', 'cnt'];
export const OPTIONAL_COLUMNS = [
  'weekday', 'workingday', 'month', 'yearIndex', 'dayOfYear', 'elapsedDays',
  'season', 'holiday', 'weathersit', 'temp', 'atemp', 'hum', 'windspeed',
  'casual', 'registered'
];
export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export function dateAdd(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

export function dateDiff(a, b) {
  return (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000;
}

export function rowsToObjects(table) {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) {
    throw new Error('表需要 columns 与 rows 数组');
  }
  const columns = table.columns;
  if (new Set(columns).size !== columns.length) throw new Error('列名重复');
  return table.rows.map(raw => Object.fromEntries(columns.map((c, i) => [c, raw[i] ?? null])));
}

export function objectsToRows(objects, columns) {
  return { columns, rows: objects.map(o => columns.map(c => o[c] ?? null)) };
}

function hasAnyValue(rows, column) {
  return rows.some(r => r[column] !== null && r[column] !== undefined && r[column] !== '');
}

/** Capabilities are derived from real columns/values, never from the source name. */
export function detectCapabilities(dataset) {
  const hours = rowsToObjects(dataset.hour);
  const declared = dataset.capabilities || {};
  return {
    hasWeather: OPTIONAL_COLUMNS.some(c => ['weathersit', 'temp', 'atemp', 'hum', 'windspeed'].includes(c) && hasAnyValue(hours, c)),
    hasTemperature: hasAnyValue(hours, 'temp'),
    hasUserSplit: hasAnyValue(hours, 'casual') && hasAnyValue(hours, 'registered'),
    hasWorkingday: hasAnyValue(hours, 'workingday'),
    hasHoliday: hours.some(r => Number(r.holiday) === 1),
    hasStation: (dataset.hour.columns || []).some(c => /station/i.test(c)),
    timezone: declared.timezone || 'unspecified',
    tzPolicy: declared.tzPolicy || '按源数据提供的本地日历键聚合，未做时区换算',
    normalization: declared.normalization || null,
    granularity: declared.granularity || 'hour'
  };
}

/** Full audit: extent, calendar gaps, identity checks, duplicates. Never imputes. */
export function auditDataset(dataset) {
  const issues = [];
  if (dataset.schemaVersion !== DATASET_SCHEMA_VERSION) issues.push('schemaVersion 不是 ' + DATASET_SCHEMA_VERSION);
  if (!dataset.hour || !dataset.day) issues.push('缺少 hour 或 day 表');
  if (issues.length) return { ok: false, issues, blocking: issues.slice() };

  const hours = rowsToObjects(dataset.hour);
  const days = rowsToObjects(dataset.day);
  const missingColumns = HOUR_REQUIRED.filter(c => !dataset.hour.columns.includes(c));
  const missingDayColumns = DAY_REQUIRED.filter(c => !dataset.day.columns.includes(c));
  if (missingColumns.length) issues.push('hour 缺列：' + missingColumns.join(','));
  if (missingDayColumns.length) issues.push('day 缺列：' + missingDayColumns.join(','));
  if (issues.length) return { ok: false, issues, blocking: issues.slice() };

  let identityViolations = 0, badCounts = 0, badDates = 0, duplicateKeys = 0;
  const seen = new Set();
  for (const r of hours) {
    if (!isValidDate(r.dteday)) badDates++;
    const cnt = Number(r.cnt);
    if (!Number.isInteger(cnt) || cnt < 0) badCounts++;
    if (r.casual !== null && r.registered !== null &&
        Number(r.casual) + Number(r.registered) !== cnt) identityViolations++;
    const key = r.dteday + '/' + r.hr;
    if (seen.has(key)) duplicateKeys++;
    seen.add(key);
  }
  const dates = [...new Set(hours.map(r => r.dteday))].filter(isValidDate).sort();
  const extent = dates.length ? [dates[0], dates[dates.length - 1]] : ['', ''];
  const expectedSlots = dates.length ? (dateDiff(extent[0], extent[1]) + 1) * 24 : 0;
  const missingSlotTimestamps = [];
  if (dates.length) {
    const observed = new Set(seen);
    for (let d = 0; d <= dateDiff(extent[0], extent[1]); d++) {
      const day = dateAdd(extent[0], d);
      for (let h = 0; h < 24; h++) {
        if (!observed.has(day + '/' + h)) missingSlotTimestamps.push(day + 'T' + String(h).padStart(2, '0') + ':00');
      }
    }
  }
  const dailySums = new Map();
  for (const r of hours) {
    const g = dailySums.get(r.dteday) || { n: 0, cnt: 0, casual: 0, registered: 0 };
    g.n++; g.cnt += Number(r.cnt);
    g.casual += Number(r.casual ?? 0); g.registered += Number(r.registered ?? 0);
    dailySums.set(r.dteday, g);
  }
  let reconciliationMismatchDays = 0;
  for (const d of days) {
    const g = dailySums.get(d.dteday);
    if (!g || g.cnt !== Number(d.cnt)) reconciliationMismatchDays++;
  }
  const blocking = [];
  if (badDates) blocking.push('非法日期 ' + badDates + ' 行');
  if (badCounts) blocking.push('cnt 非非负整数 ' + badCounts + ' 行');
  if (identityViolations) blocking.push('cnt 恒等式违例 ' + identityViolations + ' 行');
  if (duplicateKeys) blocking.push('重复时间键 ' + duplicateKeys + ' 个');
  if (reconciliationMismatchDays) blocking.push('日小时勾稽不一致 ' + reconciliationMismatchDays + ' 天');
  if (!hours.length || !days.length) blocking.push('空数据集');
  return {
    ok: blocking.length === 0,
    issues,
    blocking,
    extent,
    hourRows: hours.length,
    dayRows: days.length,
    observedDays: dates.length,
    expectedSlots,
    observedSlots: seen.size,
    missingSlots: missingSlotTimestamps.length,
    missingSlotTimestamps,
    identityViolations,
    duplicateKeys,
    reconciliationMismatchDays,
    imputation: '无补零、无造行、无插值；未记录小时槽不等于零需求。',
    capabilities: detectCapabilities(dataset)
  };
}

export function datasetMeta(dataset, id, label, audit) {
  return {
    id,
    label,
    extent: audit.extent,
    hourRows: audit.hourRows,
    dayRows: audit.dayRows,
    capabilities: audit.capabilities,
    source: dataset.source || {}
  };
}
