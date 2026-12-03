/** Whitelisted statistical tools. The LLM may request them but never executes code or fetches URLs. */
import {
  filterRows, summarize, groupMean, pearson, quantile, mean, WEEKDAYS,
  weatherTag, weatherLabel
} from '../../core/src/index.mjs';

export const TOOL_NAMES = Object.freeze([
  'demand_summary', 'peak_hour', 'day_type_compare',
  'environment_relation', 'anomaly_days', 'data_quality', 'model_metrics',
  'deep_profile'
]);

export const TOOL_CATALOG = [
  { name: 'demand_summary', description: '当前筛选下的样本数、总需求、均值、观测日数与用户构成' },
  { name: 'peak_hour', description: '按小时求均值，找最高与最低需求小时及其真实样本分母' },
  { name: 'day_type_compare', description: '比较工作日与非工作日的平均需求' },
  { name: 'environment_relation', description: '天气分组均值与温湿度相关；数据集无天气字段时明确返回不可用' },
  { name: 'anomaly_days', description: '按日总量做 Tukey 1.5×IQR 离群候选识别' },
  { name: 'data_quality', description: '全量审计计数与当前筛选的计数恒等式核验' },
  { name: 'model_metrics', description: '读取已冻结的模型实验指标，不重新训练' },
  { name: 'deep_profile', description: '当前筛选下的多维聚合画像：24 小时曲线、工作日×时段交叉、星期/月度趋势、分位数、用户构成、天气与相关、离群候选；另附全局冻结实验的分层误差与特征重要性。用于写出有深度的分析报告。' }
];

/** OpenAI-compatible function-calling schema sent to DeepSeek. */
export function toolSchemas() {
  return TOOL_CATALOG.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: 'object', properties: { category: { type: 'string', enum: ['cnt', 'casual', 'registered'] } }, additionalProperties: false }
    }
  }));
}

const fix = (v, digits = 3) => v === null || v === undefined || !Number.isFinite(Number(v)) ? '不可定义' : Number(v).toFixed(digits);
const round = (v, digits = 2) => v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(digits));

function pack(name, title, evidence, lines, note, dossier = null) {
  return { tool: name, title, evidence, lines, note, dossier, warning: '统计关联不代表因果；结论仅描述当前筛选下的真实记录。' };
}

/** Fixed, explainable time buckets used by the deep profile (analysis convention, not a data label). */
const PERIODS = [
  { name: '深夜 00—05', from: 0, to: 5 },
  { name: '早高峰 07—09', from: 7, to: 9 },
  { name: '午间 11—14', from: 11, to: 14 },
  { name: '晚高峰 16—19', from: 16, to: 19 },
  { name: '其余时段', from: -1, to: -1 }
];
function periodOf(hr) {
  for (const p of PERIODS) if (p.from >= 0 && hr >= p.from && hr <= p.to) return p.name;
  return PERIODS[PERIODS.length - 1].name;
}

/**
 * Build a rich, privacy-safe aggregate dossier. Everything here is computed locally
 * from the filtered rows; no raw record, station id or personal field ever leaves.
 */
function buildDeepProfile(ctx, category) {
  const rows = filterRows(ctx.rows, ctx.filters);
  const caps = ctx.capabilities || {};
  const n = rows.length;
  const s = summarize(rows, category);
  const values = rows.map(r => Number(r[category])).filter(Number.isFinite);

  const hourly = groupMean(rows, ['hr'], category)
    .map(g => ({ hr: Number(g.hr), mean: round(g.mean), n: g.n }));

  const periodDay = [];
  for (const wd of [1, 0]) {
    for (const period of PERIODS) {
      const vals = rows
        .filter(r => Number(r.workingday) === wd && periodOf(Number(r.hr)) === period.name)
        .map(r => Number(r[category])).filter(Number.isFinite);
      if (vals.length) {
        periodDay.push({ dayType: wd === 1 ? '工作日' : '非工作日', period: period.name, mean: round(mean(vals)), n: vals.length });
      }
    }
  }

  const weekday = groupMean(rows, ['weekday'], category)
    .map(g => ({ weekday: Number(g.weekday), name: WEEKDAYS[Number(g.weekday)] ?? String(g.weekday), mean: round(g.mean), n: g.n }));

  const monthly = groupMean(rows.map(r => ({ ...r, month: String(r.dteday).slice(0, 7) })), ['month'], category)
    .map(g => ({ month: g.month, mean: round(g.mean), total: round(g.sum, 0), n: g.n }));

  const q = p => round(quantile(values, p));
  const distribution = {
    n: values.length, mean: round(mean(values)),
    p05: q(.05), p25: q(.25), median: q(.5), p75: q(.75), p95: q(.95),
    min: q(0), max: q(1), iqr: q(.75) === null || q(.25) === null ? null : round(q(.75) - q(.25)),
    method: '线性插值 (n-1)p；分母为真实记录数'
  };

  const userSplit = s.hasUserSplit
    ? { casualTotal: s.casual, registeredTotal: s.registered, registeredShare: round(s.registeredShare, 4) }
    : { available: false, reason: '该数据集无用户拆分字段，不做零值填充' };

  const weather = caps.hasWeather
    ? groupMean(rows, ['weathersit'], category).map(g => ({
      code: Number(g.weathersit), label: weatherLabel(g.weathersit), mean: round(g.mean), n: g.n
    }))
    : [];

  const correlations = caps.hasTemperature
    ? ['temp', 'hum', 'windspeed'].map(feature => ({ feature, r: round(pearson(rows, feature, category), 4), n: rows.length }))
    : [];

  const daily = groupMean(rows, ['dteday'], category).map(g => ({ date: g.dteday, total: g.sum, n: g.n }));
  const dv = daily.map(d => d.total).sort((a, b) => a - b);
  const q1 = quantile(dv, .25), q3 = quantile(dv, .75);
  const lo = q1 === null || q3 === null ? null : q1 - 1.5 * (q3 - q1);
  const hi = q1 === null || q3 === null ? null : q3 + 1.5 * (q3 - q1);
  const outliers = lo === null ? [] : daily.filter(d => d.total < lo || d.total > hi)
    .sort((a, b) => Math.abs(b.total - (q1 + q3) / 2) - Math.abs(a.total - (q1 + q3) / 2))
    .slice(0, 8).map(d => ({ date: d.date, total: d.total, hours: d.n }));
  const anomalies = {
    method: '日总量 Tukey 1.5×IQR；候选不等于数据错误或事件证明',
    days: daily.length, q1: round(q1), q3: round(q3), lower: round(lo), upper: round(hi),
    candidateCount: outliers.length, candidates: outliers
  };

  const a = ctx.audit || {};
  const audit = {
    hourRows: a.hourRows ?? null, missingSlots: a.missingSlots ?? null,
    duplicateKeys: a.duplicateKeys ?? null,
    reconciliationMismatchDays: a.reconciliationMismatchDays ?? null,
    policy: a.imputation || '不补零、不插值、不造行；未记录 ≠ 零需求'
  };

  // Frozen experiment is global and deliberately does NOT react to the current filter.
  const exp = ctx.analysis?.experiment || null;
  let frozenExperiment = null;
  if (exp) {
    const split = exp.split || {};
    const stratHr = Array.isArray(exp.stratified?.main?.hr) ? exp.stratified.main.hr : [];
    frozenExperiment = {
      note: '全局冻结实验：不受当前筛选影响，不重训、不重算指标',
      split: Object.fromEntries(['train', 'val', 'test'].map(k => [k, split[k] ? {
        start: split[k].requestedStart ?? null, end: split[k].requestedEnd ?? null, n: split[k].n ?? null
      } : null])),
      metrics: (exp.metrics || []).map(m => ({
        id: m.id, MAE: round(m.MAE), RMSE: round(m.RMSE), R2: round(m.R2, 4),
        WAPE: round(m.WAPE, 4), n: m.n
      })),
      comparison: exp.comparison ? Object.fromEntries(
        Object.entries(exp.comparison).filter(([, v]) => typeof v === 'number' || typeof v === 'string')
          .map(([k, v]) => [k, typeof v === 'number' ? round(v, 4) : v])
      ) : null,
      worstHoursByMAE: [...stratHr].filter(g => Number.isFinite(g.MAE))
        .sort((x, y) => y.MAE - x.MAE).slice(0, 6)
        .map(g => ({ hr: g.level, MAE: round(g.MAE), n: g.n, R2: round(g.R2, 4) })),
      stratifiedWeather: (exp.stratified?.main?.weather || []).map(g => ({
        code: g.level, label: weatherLabel(g.level), MAE: round(g.MAE), n: g.n
      })),
      permutationTop: (exp.permutationImportance?.features || []).slice(0, 6)
        .map(f => ({ feature: f.feature, deltaMAE: round(f.deltaMAE) })),
      limitations: (exp.limitations || ctx.analysis?.limitations || []).slice(0, 4)
    };
  }

  return {
    scope: {
      datasetId: ctx.datasetId ?? null, label: ctx.datasetLabel ?? null,
      extent: ctx.extent ?? null, filters: ctx.filters, category,
      capabilities: {
        hasWeather: !!caps.hasWeather, hasTemperature: !!caps.hasTemperature,
        hasUserSplit: !!caps.hasUserSplit, hasHoliday: !!caps.hasHoliday
      },
      note: '除 frozenExperiment 外，所有统计均基于当前筛选后的真实记录；分母为各组实际 n。'
    },
    sample: { n, days: s.days, total: s.total, mean: round(s.mean) },
    hourly, periodDay, weekday, monthly, distribution, userSplit,
    weather, correlations, anomalies, audit, frozenExperiment
  };
}

export function executeTool(name, args, ctx) {
  if (!TOOL_NAMES.includes(name)) throw new Error('工具不在白名单内：' + name);
  const category = ['cnt', 'casual', 'registered'].includes(args?.category) ? args.category : 'cnt';
  const rows = filterRows(ctx.rows, ctx.filters);
  const label = { cnt: '全部用户', casual: '临时用户', registered: '注册用户' }[category];

  if (name === 'demand_summary') {
    const s = summarize(rows, category);
    return pack(name, '当前筛选的需求概览', [
      { label: '小时样本 n', value: s.n }, { label: '总需求', value: s.total },
      { label: '平均需求（次/记录）', value: fix(s.mean) }, { label: '观测日数', value: s.days },
      { label: '注册用户占比', value: s.registeredShare === null ? '不可定义' : fix(s.registeredShare) }
    ], [`${label}在当前筛选下有 ${s.n} 条小时记录，覆盖 ${s.days} 个观测日。`, '均值以实际记录数为分母，缺失小时不补零。'], '仅描述当前筛选，不外推全年。');
  }

  if (name === 'peak_hour') {
    if (!rows.length) return pack(name, '当前筛选无样本', [{ label: '小时样本 n', value: 0 }], ['没有可用记录，不生成峰值结论。'], '空状态不补零。');
    const groups = groupMean(rows, ['hr'], category).sort((a, b) => b.mean - a.mean || a.hr - b.hr);
    const best = groups[0], low = groups[groups.length - 1];
    return pack(name, '当前样本的小时高峰', [
      { label: '高峰小时', value: best.hr + ':00' }, { label: '高峰均值', value: fix(best.mean) },
      { label: '高峰分母 n', value: best.n }, { label: '低谷小时', value: low.hr + ':00' }, { label: '低谷均值', value: fix(low.mean) }
    ], [`${label}在 ${best.hr}:00 的平均需求最高，为 ${fix(best.mean)}（n=${best.n}）；最低为 ${low.hr}:00 的 ${fix(low.mean)}（n=${low.n}）。`], '各小时分母可能不同，不能跨小时直接比较总量。');
  }

  if (name === 'day_type_compare') {
    const groups = groupMean(rows, ['workingday'], category);
    return pack(name, '日类型观察性比较', groups.map(g => ({ label: (Number(g.workingday) === 1 ? '工作日' : '非工作日') + '均值（n=' + g.n + '）', value: fix(g.mean) })),
      [groups.map(g => `${Number(g.workingday) === 1 ? '工作日' : '非工作日'}：${fix(g.mean)} 次/记录，n=${g.n}`).join('；') + '。'],
      ctx.capabilities?.hasHoliday ? '含来源提供的假日信息。' : '该数据集无官方法定假日表，工作日仅按周末近似。');
  }

  if (name === 'environment_relation') {
    if (!ctx.capabilities?.hasWeather) {
      return pack(name, '天气字段不可用', [{ label: '天气字段', value: '该数据集不含' }],
        ['当前数据集没有 weathersit/temp/hum/windspeed 字段，不进行天气分组或相关分析，不用零值填充。'],
        '诚实空态；切换到含天气字段的数据集（如 UCI 2011—2012）后才可用。');
    }
    const groups = groupMean(rows, ['weathersit'], category);
    return pack(name, '天气分组的观察性比较', [
      ...groups.map(g => ({ label: weatherTag(g.weathersit) + ' 均值（n=' + g.n + '）', value: fix(g.mean) })),
      { label: '气温（℃）与 cnt 的 Pearson r', value: fix(pearson(rows, 'temp', category)) },
      { label: '相对湿度（%）与 cnt 的 Pearson r', value: fix(pearson(rows, 'hum', category)) }
    ], [groups.map(g => `${weatherTag(g.weathersit)}：${fix(g.mean)}，n=${g.n}`).join('；') + '。', '组间日期、季节与年份构成不同，未控制混杂因素。'], '标签与单位采用随包 Readme.txt：temp×41 ℃、hum×100 %；线性换算不改变 Pearson r，相关非因果。');
  }

  if (name === 'anomaly_days') {
    const daily = groupMean(rows, ['dteday'], category).map(g => ({ date: g.dteday, sum: g.sum, n: g.n }));
    if (daily.length < 4) return pack(name, '样本不足以识别离群', [{ label: '观测日期', value: daily.length }], ['不足 4 个观测日期，不进行 IQR 识别。'], '小样本不产生离群结论。');
    const values = daily.map(d => d.sum).sort((a, b) => a - b);
    const q1 = quantile(values, .25), q3 = quantile(values, .75), iqr = q3 - q1;
    const lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
    const candidates = daily.filter(d => d.sum < lo || d.sum > hi);
    return pack(name, '日总量离群候选', [
      { label: '日期样本', value: daily.length }, { label: 'IQR', value: fix(iqr) },
      { label: '下界', value: fix(lo) }, { label: '上界', value: fix(hi) }, { label: '候选日期数', value: candidates.length }
    ], [`Tukey 区间 [${fix(lo)}, ${fix(hi)}] 内识别 ${candidates.length} 个候选日期。`,
    candidates.length ? candidates.slice(0, 8).map(d => `${d.date}：${d.sum} 次，${d.n} 条小时记录`).join('；') + '。' : '没有超出该区间的日期。'],
    '候选不是数据错误或实际事件证明；日内记录不完整会影响日总量。');
  }

  if (name === 'data_quality') {
    const a = ctx.audit || {};
    return pack(name, '数据质量核验', [
      { label: '当前筛选样本 n', value: rows.length },
      { label: '全量小时记录', value: a.hourRows ?? '未知' },
      { label: '全量未记录小时槽', value: a.missingSlots ?? '未知' },
      { label: '全量重复时间键', value: a.duplicateKeys ?? '未知' },
      { label: '日小时勾稽不一致天数', value: a.reconciliationMismatchDays ?? '未知' }
    ], [`全量审计覆盖 ${a.hourRows ?? '未知'} 条小时记录；未记录小时槽 ${a.missingSlots ?? '未知'} 个，不补零。`], a.imputation || '无补零、无造行。');
  }

  if (name === 'model_metrics') {
    const metrics = ctx.analysis?.experiment?.metrics;
    if (!metrics?.length) return pack(name, '实验未就绪', [], ['该数据集尚无冻结实验结果，不生成或推测模型表现。'], '不会临时重训。');
    return pack(name, '冻结模型实验核验', metrics.flatMap(m => [
      { label: m.id + ' · MAE', value: fix(m.MAE) }, { label: m.id + ' · RMSE', value: fix(m.RMSE) }, { label: m.id + ' · n', value: m.n }
    ]), ['以下为离线引擎生成的冻结指标，当前筛选不会改变训练集、测试集或指标。',
    metrics.map(m => `${m.id}：MAE=${fix(m.MAE)}，RMSE=${fix(m.RMSE)}，n=${m.n}`).join('；') + '。'],
    '仅当模型使用相同测试集与指标定义时才能公平比较。');
  }

  // name === 'deep_profile' — richer evidence for a genuinely analytical report.
  const dossier = buildDeepProfile(ctx, category);
  const hourSorted = [...dossier.hourly].sort((a, b) => b.mean - a.mean || a.hr - b.hr);
  const work = dossier.periodDay.filter(p => p.dayType === '工作日');
  const rest = dossier.periodDay.filter(p => p.dayType === '非工作日');
  const mainMetrics = dossier.frozenExperiment?.metrics || [];
  const evidence = [
    { label: '当前筛选小时样本 n', value: dossier.sample.n },
    { label: '观测日数', value: dossier.sample.days },
    { label: '平均需求（次/记录）', value: fix(dossier.sample.mean) },
    { label: '小时需求中位数 / P95', value: dossier.distribution.median === null ? '不可定义' : `${fix(dossier.distribution.median)} / ${fix(dossier.distribution.p95)}` },
    { label: '最高小时均值', value: hourSorted.length ? `${hourSorted[0].hr}:00 → ${fix(hourSorted[0].mean)}（n=${hourSorted[0].n}）` : '不可定义' },
    { label: '最低小时均值', value: hourSorted.length ? `${hourSorted[hourSorted.length - 1].hr}:00 → ${fix(hourSorted[hourSorted.length - 1].mean)}` : '不可定义' },
    { label: '工作日早高峰均值（n）', value: (() => { const p = work.find(x => x.period.startsWith('早高峰')); return p ? `${fix(p.mean)}（n=${p.n}）` : '不可定义'; })() },
    { label: '非工作日午间均值（n）', value: (() => { const p = rest.find(x => x.period.startsWith('午间')); return p ? `${fix(p.mean)}（n=${p.n}）` : '不可定义'; })() },
    { label: '日总量离群候选', value: dossier.anomalies.candidateCount },
    { label: '全量未记录小时槽', value: dossier.audit.missingSlots ?? '未知' },
    { label: '注册用户占比', value: dossier.userSplit.available === false ? '不可定义' : fix(dossier.userSplit.registeredShare, 4) },
    { label: '冻结主模型 MAE', value: mainMetrics.length ? fix((mainMetrics.find(m => m.id === 'main') || mainMetrics[0]).MAE) : '实验未就绪' }
  ];
  if (dossier.weather.length) {
    const best = [...dossier.weather].sort((a, b) => b.mean - a.mean)[0];
    const worst = [...dossier.weather].sort((a, b) => a.mean - b.mean)[0];
    evidence.push({ label: '天气最高组', value: `${best.code} ${best.label}：${fix(best.mean)}（n=${best.n}）` });
    evidence.push({ label: '天气最低组', value: `${worst.code} ${worst.label}：${fix(worst.mean)}（n=${worst.n}）` });
  }
  return pack(name, '当前筛选的多维聚合画像', evidence, [
    `画像覆盖 ${dossier.hourly.length} 个小时分组、${dossier.periodDay.length} 个「日类型×时段」分组、${dossier.weekday.length} 个星期分组、${dossier.monthly.length} 个月份分组与 ${dossier.anomalies.days} 个观测日；全部为服务端本地聚合，分母为各组真实 n。`,
    dossier.frozenExperiment ? '另附全局冻结实验的分层误差与特征重要性；该部分不受当前筛选影响，不重训。' : '该数据集没有冻结实验结果，不推测模型表现。'
  ], '本工具只向模型提供聚合统计与来源元信息，不发送原始逐行记录；frozenExperiment 为全局口径，切勿与筛选样本混用。', dossier);
}

/** Merge evidence cards from several tools, de-duplicate by label, cap for the UI. */
export function mergeEvidence(results) {
  const seen = new Set();
  const merged = [];
  for (const r of results) {
    for (const e of r.evidence || []) {
      if (!e || typeof e.label !== 'string') continue;
      if (seen.has(e.label)) continue;
      seen.add(e.label);
      merged.push({ label: e.label.slice(0, 120), value: e.value ?? null });
      if (merged.length >= 48) return merged;
    }
  }
  return merged;
}

export { WEEKDAYS };
