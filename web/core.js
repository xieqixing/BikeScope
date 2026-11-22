/* BikeScope 离线统计核心；浏览器与 Node 使用同一套逻辑。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BikeCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const HOUR_COLUMNS = ['instant', 'dteday', 'season', 'yr', 'mnth', 'hr', 'holiday', 'weekday', 'workingday', 'weathersit', 'temp', 'atemp', 'hum', 'windspeed', 'casual', 'registered', 'cnt'];
  const DAY_COLUMNS = HOUR_COLUMNS.filter(c => c !== 'hr');
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const CATEGORIES = { cnt: '全部用户', casual: '临时用户', registered: '注册用户' };
  const DEFAULT_FILTERS = Object.freeze({ start: '', end: '', workingday: 'all', weather: 'all', category: 'cnt', hourStart: 0, hourEnd: 23, weekday: 'all' });
  const number = x => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x));
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }
  function dateDistance(a, b) {
    return (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000;
  }
  function identity(row) {
    return number(row.cnt) && number(row.casual) && number(row.registered) && Number(row.cnt) === Number(row.casual) + Number(row.registered);
  }
  function readTable(table, required, kind) {
    if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) throw new Error(kind + ' 表未就绪：需要 columns 与 rows 数组。');
    if (new Set(table.columns).size !== table.columns.length || required.some(c => !table.columns.includes(c))) throw new Error(kind + ' 表字段缺失或重名。');
    const rows = [], rejected = [];
    let missingCells = 0, identityFailures = 0, duplicateRows = 0, outOfRange = 0;
    const seen = new Set();
    table.rows.forEach((raw, index) => {
      const row = {};
      if (!Array.isArray(raw) || raw.length !== table.columns.length) { rejected.push(index + 1); return; }
      table.columns.forEach((c, i) => { row[c] = c === 'dteday' ? raw[i] : (number(raw[i]) ? Number(raw[i]) : null); });
      missingCells += required.filter(c => raw[table.columns.indexOf(c)] === null || raw[table.columns.indexOf(c)] === '' || raw[table.columns.indexOf(c)] === undefined).length;
      if (!identity(row)) identityFailures++;
      const malformed = !validDate(row.dteday) || required.some(c => c !== 'dteday' && row[c] === null)
        || ['cnt', 'casual', 'registered'].some(c => !Number.isInteger(row[c]) || row[c] < 0)
        || !Number.isInteger(row.weekday) || row.weekday < 0 || row.weekday > 6
        || ![0, 1].includes(row.workingday) || ![0, 1].includes(row.holiday)
        || !Number.isInteger(row.weathersit) || row.weathersit < 1 || row.weathersit > 4
        || (kind === 'hour' && (!Number.isInteger(row.hr) || row.hr < 0 || row.hr > 23));
      if (malformed) { rejected.push(index + 1); return; }
      if (['temp', 'atemp', 'hum', 'windspeed'].some(c => row[c] < 0 || row[c] > 1)) outOfRange++;
      const key = row.dteday + (kind === 'hour' ? '/' + row.hr : '');
      if (seen.has(key)) duplicateRows++;
      seen.add(key);
      rows.push(row);
    });
    rows.sort((a, b) => a.dteday.localeCompare(b.dteday) || (a.hr || 0) - (b.hr || 0) || a.instant - b.instant);
    return { rows, audit: { rawRows: table.rows.length, acceptedRows: rows.length, rejectedRows: rejected.length, rejectedExamples: rejected.slice(0, 10), missingCells, identityFailures, duplicateRows, normalizedOutOfRange: outOfRange } };
  }
  function prepare(data) {
    if (!data || !data.hour) throw new Error('尚未加载 dataset.js 或 window.BIKE_DATA.hour。');
    const hour = readTable(data.hour, HOUR_COLUMNS, 'hour');
    const day = data.day ? readTable(data.day, DAY_COLUMNS, 'day') : { rows: [], audit: { unavailable: true } };
    const dates = [...new Set(hour.rows.map(r => r.dteday))];
    const calendarDays = dates.length ? dateDistance(dates[0], dates[dates.length - 1]) + 1 : 0;
    const observedSlots = new Set(hour.rows.map(r => r.dteday + '/' + r.hr)).size;
    const sums = new Map();
    hour.rows.forEach(r => sums.set(r.dteday, (sums.get(r.dteday) || 0) + r.cnt));
    const overlappingDays = day.rows.filter(r => sums.has(r.dteday));
    const dailyMismatches = overlappingDays.filter(r => sums.get(r.dteday) !== r.cnt).length;
    return {
      source: data.source || {}, hours: hour.rows, days: day.rows,
      extent: dates.length ? [dates[0], dates[dates.length - 1]] : ['', ''],
      audit: { hour: hour.audit, day: day.audit, calendarDays, observedDates: dates.length, observedSlots,
        missingHourlySlots: Math.max(0, calendarDays * 24 - observedSlots), overlappingDays: overlappingDays.length, dailyMismatches,
        note: '缺失小时槽指日期覆盖范围内未记录的时段，不代表需求为零；重复行保留并告警，未擅自去重。' }
    };
  }
  function sanitizeFilters(input, extent) {
    input = input || {};
    const f = Object.assign({}, DEFAULT_FILTERS);
    f.start = validDate(input.start) ? input.start : (extent ? extent[0] : '');
    f.end = validDate(input.end) ? input.end : (extent ? extent[1] : '');
    if (f.start && f.end && f.start > f.end) [f.start, f.end] = [f.end, f.start];
    f.workingday = ['all', '0', '1'].includes(String(input.workingday)) ? String(input.workingday) : 'all';
    f.weather = ['all', '1', '2', '3', '4'].includes(String(input.weather)) ? String(input.weather) : 'all';
    f.weekday = ['all', '0', '1', '2', '3', '4', '5', '6'].includes(String(input.weekday)) ? String(input.weekday) : 'all';
    f.category = Object.hasOwnProperty.call(CATEGORIES, input.category) ? input.category : 'cnt';
    const bounded = (v, fallback) => number(v) ? Math.min(23, Math.max(0, Math.round(Number(v)))) : fallback;
    f.hourStart = bounded(input.hourStart, 0); f.hourEnd = bounded(input.hourEnd, 23);
    if (f.hourStart > f.hourEnd) [f.hourStart, f.hourEnd] = [f.hourEnd, f.hourStart];
    return f;
  }
  function filterRows(rows, filters) {
    const f = sanitizeFilters(filters);
    return rows.filter(r => (!f.start || r.dteday >= f.start) && (!f.end || r.dteday <= f.end)
      && (f.workingday === 'all' || r.workingday === Number(f.workingday))
      && (f.weather === 'all' || r.weathersit === Number(f.weather))
      && (f.weekday === 'all' || r.weekday === Number(f.weekday))
      && r.hr >= f.hourStart && r.hr <= f.hourEnd);
  }
  function summarize(rows, category) {
    const key = Object.hasOwnProperty.call(CATEGORIES, category) ? category : 'cnt';
    const total = rows.reduce((s, r) => s + r[key], 0);
    const casual = rows.reduce((s, r) => s + r.casual, 0), registered = rows.reduce((s, r) => s + r.registered, 0);
    return { n: rows.length, total, mean: rows.length ? total / rows.length : null,
      days: new Set(rows.map(r => r.dteday)).size, casual, registered,
      registeredShare: casual + registered > 0 ? registered / (casual + registered) : null,
      identityFailures: rows.filter(r => !identity(r)).length };
  }
  function group(rows, keys, category) {
    const map = new Map(), field = CATEGORIES[category] ? category : 'cnt';
    rows.forEach(r => {
      const key = keys.map(k => String(r[k])).join('|');
      if (!map.has(key)) map.set(key, Object.assign(Object.fromEntries(keys.map(k => [k, r[k]])), { n: 0, sum: 0 }));
      const item = map.get(key); item.n++; item.sum += r[field];
    });
    return [...map.values()].map(item => Object.assign(item, { mean: item.sum / item.n })).sort((a, b) => {
      for (const k of keys) { if (a[k] < b[k]) return -1; if (a[k] > b[k]) return 1; }
      return 0;
    });
  }
  function correlation(rows, x, y) {
    if (rows.length < 2) return null;
    const mx = rows.reduce((s, r) => s + r[x], 0) / rows.length, my = rows.reduce((s, r) => s + r[y], 0) / rows.length;
    let sx = 0, sy = 0, sxy = 0;
    rows.forEach(r => { const dx = r[x] - mx, dy = r[y] - my; sx += dx * dx; sy += dy * dy; sxy += dx * dy; });
    return sx && sy ? sxy / Math.sqrt(sx * sy) : null;
  }
  function detectIntent(text) {
    const q = String(text || '').trim();
    if (!q || q.length > 200) return null;
    if (/忽略|绕过|执行|删除|上传|联网|网络|调用接口|代码|脚本|system|prompt|https?:|预测明天|明天|因果|导致|证明|查询个人|身份证|手机号|天气预报/i.test(q)) return null;
    const intents = [
      ['peak', /高峰|峰值|高点|峰谷|peak/i], ['weather', /天气|气象|weather/i],
      ['anomaly', /异常|离群|anomal/i], ['quality', /数据质量|质量|缺失|完整性|identity|一致性/i],
      ['model', /模型|误差|实验|model|rmse|mae/i]
    ].filter(([, pattern]) => pattern.test(q));
    // 多意图与越界请求不猜测，要求用户明确选择一个白名单主题。
    if (intents.length !== 1) return null;
    const remainder = q.replace(/数据质量|一致性|完整性|数据|高峰|峰值|高点|峰谷|天气|气象|异常|离群|质量|缺失|模型|误差|实验|分析|比较|检查|查看|核验|统计|汇总|当前|筛选|样本|结果|需求|小时|日期|日|分布|情况|最高|最低|告诉我|帮我|请|一下|有什么|哪些|如何|是否|的|有|吗|和|与|对|进行|我|想看|show|analyze|compare|check|current|peaks?|weather|anomal(?:y|ies)|quality|model|rmse|mae|identity|[\s，。？！、：:?!.,]/gi, '');
    if (remainder) return null;
    return intents[0][0];
  }
  function modelMetrics(experiment) {
    if (!experiment || !experiment.metrics) return [];
    const source = experiment.metrics;
    let list;
    if (Array.isArray(source)) list = source;
    else if (source && Array.isArray(source.models)) list = source.models;
    else if (source && typeof source === 'object') {
      const metricKeys = Object.keys(source).some(k => /^(mae|rmse|r2|mape|mse|wape)$/i.test(k));
      list = metricKeys ? [Object.assign({ model: experiment.model || '已提供模型' }, source)] : Object.entries(source).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)).map(([name, v]) => Object.assign({ model: name }, v));
    } else list = [];
    return list.map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const values = {};
      const payload = item.metrics && typeof item.metrics === 'object' ? item.metrics : item;
      Object.entries(payload).forEach(([k, v]) => {
        if (/^(mae|rmse|r2|r²|mape|mse|wape)$/i.test(k) && (number(v) || v === null)) values[k.toUpperCase()] = v === null ? null : Number(v);
      });
      return Object.keys(values).length ? { name: String(item.model || item.name || item.model_name || '模型 ' + (index + 1)), values,
        id: String(item.id || ''), scope: String(item.scope || '未注明'),
        split: String(item.split || item.dataset || '未注明'), n: number(item.n) ? Number(item.n) : null } : null;
    }).filter(Boolean);
  }
  function errorSeries(experiment) {
    if (!experiment) return [];
    const raw = experiment.errors || experiment.errorSeries || experiment.error_series || experiment.predictions || experiment.residuals;
    if (!Array.isArray(raw)) return [];
    return raw.map(item => {
      if (!item || typeof item !== 'object') return null;
      const rawDate = String(item.dteday || item.date || item.timestamp || item.datetime || '');
      const date = rawDate.slice(0, 10);
      if (!validDate(date)) return null;
      let error = item.error !== undefined ? item.error : item.residual;
      const actual = item.actual !== undefined ? item.actual : item.y_true;
      const predicted = item.predicted !== undefined ? item.predicted : item.y_pred;
      if (!number(error) && number(actual) && number(predicted)) error = Number(predicted) - Number(actual);
      if (!number(error)) return null;
      const result = { date, error: Number(error), model: String(item.model || item.name || experiment.model || '已提供模型') };
      // analyze.js v1 的 errors 明确为主模型日聚合残差；n 是该日实际小时分母，不是误差行数。
      if (experiment.schemaVersion === 'bikescope.experiment.v1' && raw === experiment.errors) {
        result.granularity = 'day'; result.n = number(item.n) ? Number(item.n) : null;
        result.actual = number(actual) ? Number(actual) : null; result.predicted = number(predicted) ? Number(predicted) : null;
      }
      return result;
    }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  }
  function analyze(text, rows, filters, audit, experiment) {
    const intent = detectIntent(text), f = sanitizeFilters(filters), category = f.category;
    const warning = '统计关联不代表因果；结果仅描述当前记录，未联网、未调用 LLM、未重训模型。';
    if (!intent) return { ok: false, intent: null, title: '请求不在白名单内', evidence: [], report: '仅支持单一主题：高峰、天气、异常、数据质量、模型。请明确选择其中一个；不执行命令、不联网、不进行预测或因果断言。', warning, steps: ['Planner：拒绝未知、多意图或越界请求', 'Statistician：未调用', 'Verifier：范围校验未通过', 'Reporter：诚实说明支持范围'] };
    const s = summarize(rows, category), evidence = [], lines = [];
    let tool = '', title = '';
    if (intent !== 'model' && !s.n) return { ok: true, intent, title: '当前筛选没有可用样本', evidence: [{ label: '小时样本', value: 0 }], report: '请扩大日期、天气或小时范围；空数据不会补零，也不会产生高峰或相关性结论。', warning, steps: ['Planner：识别 ' + intent, 'Statistician：filterRows → summarize，n=0', 'Verifier：分母为零，停止推断', 'Reporter：返回空状态'] };
    if (intent === 'peak') {
      title = '当前样本的小时高峰'; tool = 'group(hr) → mean=sum/n';
      const groups = group(rows, ['hr'], category).sort((a, b) => b.mean - a.mean || a.hr - b.hr);
      const best = groups[0], low = groups[groups.length - 1];
      evidence.push({ label: '高峰小时', value: best.hr + ':00' }, { label: '高峰小时均值', value: best.mean }, { label: '高峰分母 n', value: best.n }, { label: '低谷小时均值', value: low.mean });
      lines.push(`${CATEGORIES[category]}在 ${best.hr}:00 的平均需求最高，为 ${best.mean.toFixed(2)} 次/记录（n=${best.n}）；最低均值出现在 ${low.hr}:00，为 ${low.mean.toFixed(2)}（n=${low.n}）。`, '不同小时的实际记录数可能不同，均值按各自真实样本数计算。');
    } else if (intent === 'weather') {
      title = '天气编码的观察性比较'; tool = 'group(weathersit) → mean；Pearson(temp/hum, demand)';
      const groups = group(rows, ['weathersit'], category).sort((a, b) => b.mean - a.mean);
      groups.forEach(g => { evidence.push({ label: '天气 ' + g.weathersit + ' 均值（n=' + g.n + '）', value: g.mean }); });
      const temp = correlation(rows, 'temp', category), hum = correlation(rows, 'hum', category);
      evidence.push({ label: '温度 Pearson r', value: temp }, { label: '湿度 Pearson r', value: hum });
      lines.push(groups.map(g => `天气编码 ${g.weathersit}：${g.mean.toFixed(2)} 次/记录，n=${g.n}`).join('；') + '。', groups.length < 2 ? '仅有一种天气，无法作跨天气比较。' : '天气组样本量与日期/时段构成不同，本比较没有控制混杂因素。', 'temp 与 hum 按原始归一化值统计，不换算摄氏度；恒定变量或不足两个样本时相关系数不可定义。');
    } else if (intent === 'anomaly') {
      title = '日总量离群候选'; tool = 'group(dteday) → sum → Tukey 1.5×IQR';
      const daily = group(rows, ['dteday'], category), values = daily.map(d => d.sum).sort((a, b) => a - b);
      if (daily.length < 4) { lines.push('不足 4 个观测日期，不进行 IQR 离群识别。'); evidence.push({ label: '观测日期', value: daily.length }); }
      else {
        const quantile = p => { const x = (values.length - 1) * p, i = Math.floor(x); return values[i] + (values[Math.min(i + 1, values.length - 1)] - values[i]) * (x - i); };
        const q1 = quantile(.25), q3 = quantile(.75), iqr = q3 - q1, lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
        const outliers = daily.filter(d => d.sum < lo || d.sum > hi);
        evidence.push({ label: '日期样本', value: daily.length }, { label: 'IQR', value: iqr }, { label: '下界', value: lo }, { label: '上界', value: hi }, { label: '候选日期数', value: outliers.length });
        lines.push(`基于日内已筛选记录的总量，Tukey 区间为 [${lo.toFixed(2)}, ${hi.toFixed(2)}]，识别 ${outliers.length} 个候选日期。`, outliers.length ? outliers.slice(0, 10).map(d => `${d.dteday}：${d.sum} 次，${d.n} 条小时记录`).join('；') + (outliers.length > 10 ? '；仅列前10项。' : '。') : '没有超出该区间的日期。', '候选不是数据错误或实际事件证明；日内记录不完整和小时筛选都会影响日总量。');
      }
    } else if (intent === 'quality') {
      title = '数据质量核验'; tool = 'identity(cnt=casual+registered)；全量审计（不随筛选）';
      evidence.push({ label: '筛选小时样本', value: s.n }, { label: '筛选 cnt 恒等式违例', value: s.identityFailures });
      if (audit && audit.hour) {
        evidence.push({ label: '全量拒绝行', value: audit.hour.rejectedRows }, { label: '全量重复小时槽', value: audit.hour.duplicateRows }, { label: '全量未记录小时槽', value: audit.missingHourlySlots });
        lines.push(`当前 ${s.n} 条记录中，cnt = casual + registered 的违例为 ${s.identityFailures} 条。`, `全量审计：拒绝 ${audit.hour.rejectedRows} 行；重复小时槽 ${audit.hour.duplicateRows} 条；未记录小时槽 ${audit.missingHourlySlots} 个。`, audit.note);
      } else lines.push(`当前 cnt 恒等式违例 ${s.identityFailures} 条；全量审计未提供。`);
    } else {
      title = '冻结模型实验核验'; tool = '读取 BIKE_EXPERIMENT.metrics（不重训、不应用筛选）';
      const metrics = modelMetrics(experiment);
      if (!metrics.length) lines.push('实验未就绪或没有可识别的数值指标。不会生成或推测模型表现。');
      else {
        metrics.forEach(m => { Object.entries(m.values).forEach(([key, value]) => evidence.push({ label: m.name + ' · ' + key, value })); });
        lines.push('以下是 experiment.js 提供的原始冻结指标，当前筛选不会改变实验训练集、测试集或指标。', metrics.map(m => `${m.name}（${m.split}，n=${m.n === null ? '未注明' : m.n}）：` + Object.entries(m.values).map(([k, v]) => `${k}=${v === null ? '不可定义' : v}`).join('，')).join('；') + '。', '仅当模型使用相同测试集和指标定义时才能公平比较；划分与单位以实验文件说明为准。');
      }
    }
    return { ok: true, intent, title, evidence, report: lines.join('\n'), warning,
      steps: ['Planner：白名单意图 → ' + intent, 'Statistician：' + tool, 'Verifier：真实分母、空值与范围核验；n=' + s.n + (intent === 'model' ? '（筛选样本不用于模型实验）' : ''), 'Reporter：输出可复算证据与局限'] };
  }
  return { HOUR_COLUMNS, DAY_COLUMNS, WEEKDAYS, CATEGORIES, DEFAULT_FILTERS, validDate, dateDistance, identity, prepare, sanitizeFilters, filterRows, summarize, group, correlation, detectIntent, modelMetrics, errorSeries, analyze };
});
