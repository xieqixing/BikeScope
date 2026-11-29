/** Whitelisted statistical tools. The LLM may request them but never executes code or fetches URLs. */
import { filterRows, summarize, groupMean, pearson, quantile, mean, WEEKDAYS, weatherTag } from '../../core/src/index.mjs';

export const TOOL_NAMES = Object.freeze([
  'demand_summary', 'peak_hour', 'day_type_compare',
  'environment_relation', 'anomaly_days', 'data_quality', 'model_metrics'
]);

export const TOOL_CATALOG = [
  { name: 'demand_summary', description: '当前筛选下的样本数、总需求、均值、观测日数与用户构成' },
  { name: 'peak_hour', description: '按小时求均值，找最高与最低需求小时及其真实样本分母' },
  { name: 'day_type_compare', description: '比较工作日与非工作日的平均需求' },
  { name: 'environment_relation', description: '天气分组均值与温湿度相关；数据集无天气字段时明确返回不可用' },
  { name: 'anomaly_days', description: '按日总量做 Tukey 1.5×IQR 离群候选识别' },
  { name: 'data_quality', description: '全量审计计数与当前筛选的计数恒等式核验' },
  { name: 'model_metrics', description: '读取已冻结的模型实验指标，不重新训练' }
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

function pack(name, title, evidence, lines, note) {
  return { tool: name, title, evidence, lines, note, warning: '统计关联不代表因果；结论仅描述当前筛选下的真实记录。' };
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

  const metrics = ctx.analysis?.experiment?.metrics;
  if (!metrics?.length) return pack(name, '实验未就绪', [], ['该数据集尚无冻结实验结果，不生成或推测模型表现。'], '不会临时重训。');
  return pack(name, '冻结模型实验核验', metrics.flatMap(m => [
    { label: m.id + ' · MAE', value: fix(m.MAE) }, { label: m.id + ' · RMSE', value: fix(m.RMSE) }, { label: m.id + ' · n', value: m.n }
  ]), ['以下为离线引擎生成的冻结指标，当前筛选不会改变训练集、测试集或指标。',
  metrics.map(m => `${m.id}：MAE=${fix(m.MAE)}，RMSE=${fix(m.RMSE)}，n=${m.n}`).join('；') + '。'],
  '仅当模型使用相同测试集与指标定义时才能公平比较。');
}

export { WEEKDAYS };
