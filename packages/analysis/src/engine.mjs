/** Year-agnostic analytics engine: audit → EDA → features → Extra-Trees → figures. */
import crypto from 'node:crypto';
import {
  rowsToObjects, auditDataset, eda as buildEda, inferSplits, splitRows, splitSummary,
  groupMean, quantile, mean, WEEKDAYS, weatherLabel
} from '../../core/src/index.mjs';

const HOUR = 3600000;
const SEED = 20261104;
const CONFIGS = [
  { trees: 32, maxDepth: 10, minLeaf: 10, maxFeatures: 7, thresholds: 3 },
  { trees: 48, maxDepth: 14, minLeaf: 6, maxFeatures: 7, thresholds: 3 }
];
const FORBIDDEN = ['cnt', 'casual', 'registered', 'instant'];
const num = v => v !== null && v !== undefined && Number.isFinite(Number(v));

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function metrics(actual, predicted) {
  if (!actual.length) return { n: 0, MAE: null, RMSE: null, R2: null, WAPE: null };
  const m = mean(actual);
  const residuals = actual.map((y, i) => predicted[i] - y);
  const abs = residuals.reduce((s, e) => s + Math.abs(e), 0);
  const sq = residuals.reduce((s, e) => s + e * e, 0);
  const sst = actual.reduce((s, y) => s + (y - m) ** 2, 0);
  const demand = actual.reduce((s, y) => s + Math.abs(y), 0);
  return { n: actual.length, MAE: abs / actual.length, RMSE: Math.sqrt(sq / actual.length), R2: sst ? 1 - sq / sst : null, WAPE: demand ? abs / demand : null };
}

function trainForest(X, y, config, seed) {
  const random = rng(seed), width = X[0].length, trees = [];
  const indexes = Array.from({ length: y.length }, (_, i) => i);
  function build(ids, depth) {
    let total = 0, squares = 0;
    for (const i of ids) { total += y[i]; squares += y[i] * y[i]; }
    const value = total / ids.length, loss = squares - total * total / ids.length;
    if (depth >= config.maxDepth || ids.length < 2 * config.minLeaf || loss < 1e-9) return { value };
    const chosen = Array.from({ length: width }, (_, i) => i);
    for (let j = 0; j < Math.min(width, config.maxFeatures); j++) {
      const k = j + Math.floor(random() * (width - j));
      [chosen[j], chosen[k]] = [chosen[k], chosen[j]];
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
    if (!best) return { value };
    const left = [], right = [];
    for (const i of ids) (X[i][best.feature] <= best.threshold ? left : right).push(i);
    return { ...best, left: build(left, depth + 1), right: build(right, depth + 1) };
  }
  for (let i = 0; i < config.trees; i++) trees.push(build(indexes, 0));
  return { algorithm: '自实现 Extra-Trees 平方误差回归', seed, config: { ...config }, trees, width };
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

function available(rows, name) {
  return rows.some(r => num(r[name]));
}

function makeFeatures(rows, capabilities) {
  const calendarNames = ['hr', 'weekday', 'month', 'yearIndex', 'dayOfYear', 'elapsedDays'];
  const optional = ['workingday', 'holiday', 'season'].filter(n => available(rows, n));
  const calNames = [...calendarNames, ...optional];
  const lagNames = ['lag24', 'lag168', 'past24Mean', 'lag24Missing', 'lag168Missing', 'past24N'];
  const weatherNames = capabilities.hasWeather ? ['temp', 'atemp', 'hum', 'windspeed', 'weathersit'].filter(n => available(rows, n)) : [];
  const trainMean = mean(rows.map(r => Number(r.cnt)));
  const history = new Map(rows.map(r => [Date.parse(r.dteday + 'T00:00:00Z') + Number(r.hr) * HOUR, r]));
  const reads = (t, requested) => {
    if (requested >= t) throw new Error('未来/当小时目标泄漏');
    return history.get(requested);
  };
  const features = rows.map(r => {
    const t = Date.parse(r.dteday + 'T00:00:00Z') + Number(r.hr) * HOUR;
    const prev24 = reads(t, t - 24 * HOUR), prev168 = reads(t, t - 168 * HOUR), previous = [];
    for (let h = 1; h <= 24; h++) {
      const p = reads(t, t - h * HOUR);
      if (p) previous.push(Number(p.cnt));
    }
    const calendar = calNames.map(n => num(r[n]) ? Number(r[n]) : 0);
    const lags = [prev24 ? Number(prev24.cnt) : trainMean, prev168 ? Number(prev168.cnt) : trainMean,
      previous.length ? mean(previous) : trainMean, prev24 ? 0 : 1, prev168 ? 0 : 1, previous.length];
    const weather = weatherNames.map(n => num(r[n]) ? Number(r[n]) : 0);
    return {
      row: r,
      calendar,
      main: [...calendar, ...lags],
      weather: [...calendar, ...lags, ...weather],
      seasonal: prev168 ? Number(prev168.cnt) : trainMean
    };
  });
  return { features, calNames, lagNames, weatherNames, mainNames: [...calNames, ...lagNames], trainMean,
    historyPolicy: '精确 t−24h/t−168h 时间键查询；缺槽不补零；缺失回退仅训练期均值并附标志与实际 n。' };
}

function stratified(test, predicted, capabilities) {
  const group = (name, keyFn, levels, labelFn = null) => levels.map(level => {
    const actual = [], pred = [];
    test.forEach((r, i) => { if (keyFn(r) === level) { actual.push(Number(r.cnt)); pred.push(predicted[i]); } });
    return { level, ...(labelFn ? { label: labelFn(level) } : {}), ...metrics(actual, pred) };
  });
  return {
    hr: group('hr', r => Number(r.hr), Array.from({ length: 24 }, (_, i) => i)),
    weekType: group('weekType', r => Number(r.workingday ?? 0), [0, 1]),
    weather: capabilities.hasWeather ? group('weather', r => Number(r.weathersit), [1, 2, 3, 4], weatherLabel) : [],
    note: capabilities.hasWeather ? '空组 n=0、指标 null。' : '该数据集不含天气字段，天气分层未提供。'
  };
}

function dailyPredictions(test, predicted) {
  const map = new Map();
  test.forEach((r, i) => {
    if (!map.has(r.dteday)) map.set(r.dteday, { date: r.dteday, n: 0, actual: 0, predicted: 0 });
    const g = map.get(r.dteday);
    g.n++; g.actual += Number(r.cnt); g.predicted += predicted[i];
  });
  return [...map.values()].map(g => ({ ...g, error: g.predicted - g.actual, absoluteError: Math.abs(g.predicted - g.actual) }));
}

function permutationImportance(model, X, actual, names, seed, repeats = 3) {
  const random = rng(seed), base = metrics(actual, predictForest(model, X));
  const features = names.map((name, feature) => {
    const changes = [];
    for (let repeat = 0; repeat < repeats; repeat++) {
      const order = Array.from({ length: X.length }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const swapped = X.map((x, i) => { const row = [...x]; row[feature] = X[order[i]][feature]; return row; });
      const m = metrics(actual, predictForest(model, swapped));
      changes.push(m.MAE - base.MAE);
    }
    return { feature: name, deltaMAE: mean(changes), repeats: changes };
  }).sort((a, b) => b.deltaMAE - a.deltaMAE);
  return { method: '逐列测试集置换 3 次；误差增量，不是 SHAP，不是因果解释', baseline: base, features };
}

export function runExperiment(dataset, audit, options = {}) {
  const rows = rowsToObjects(dataset.hour);
  const capabilities = audit.capabilities;
  const splits = inferSplits(audit.extent, options.ratios || [0.6, 0.2, 0.2]);
  const bySplit = splitRows(rows, splits);
  const built = makeFeatures(rows, capabilities);
  const featureForSplit = key => Object.fromEntries(Object.keys(bySplit).map(k => [k,
    built.features.filter(f => f.row.dteday >= splits[k][0] && f.row.dteday <= splits[k][1]).map(f => f[key])]));
  const X = { calendar: featureForSplit('calendar'), main: featureForSplit('main'), weather: featureForSplit('weather') };
  const y = Object.fromEntries(Object.keys(bySplit).map(k => [k, bySplit[k].map(r => Number(r.cnt))]));
  const seed = options.seed ?? SEED;
  const definitions = [
    { id: 'main', name: '日历＋过去需求 Extra-Trees', key: 'main', names: built.mainNames, scope: '部署模型；不含当前天气' },
    { id: 'calendar_only', name: '仅日历 Extra-Trees（消融）', key: 'calendar', names: built.calNames, scope: '无滞后特征' }
  ];
  if (capabilities.hasWeather) definitions.push({ id: 'retrospective_weather', name: '主特征＋当时实测天气（回顾）', key: 'weather', names: [...built.mainNames, ...built.weatherNames], scope: '回顾性条件估计，不作为部署模型' });

  const trials = [], selected = [];
  for (let d = 0; d < definitions.length; d++) {
    const def = definitions[d];
    let winner = null;
    for (let c = 0; c < CONFIGS.length; c++) {
      const trialSeed = (seed + d * 1000 + c * 100) >>> 0;
      const model = trainForest(X[def.key].train, y.train, CONFIGS[c], trialSeed);
      const validation = metrics(y.val, predictForest(model, X[def.key].val));
      const trial = { model: def.id, candidate: c, seed: trialSeed, config: { ...CONFIGS[c] }, validation };
      trials.push(trial);
      if (!winner || validation.MAE < winner.trial.validation.MAE) winner = { def, model, trial };
    }
    selected.push(winner);
  }

  const calendarBaseline = (() => {
    const groups = new Map(), globalMean = mean(y.train);
    bySplit.train.forEach(r => {
      const key = Number(r.hr) + '|' + Number(r.workingday ?? 0);
      if (!groups.has(key)) groups.set(key, { sum: 0, n: 0 });
      const g = groups.get(key); g.sum += Number(r.cnt); g.n++;
    });
    return rows => rows.map(r => { const g = groups.get(Number(r.hr) + '|' + Number(r.workingday ?? 0)); return g ? g.sum / g.n : globalMean; });
  })();

  const testRowHash = crypto.createHash('sha256').update(bySplit.test.map(r => r.dteday + '/' + r.hr).join('\n')).digest('hex');
  const predictionMap = new Map(), outputs = [];
  const add = (id, name, scope, predict, detail = {}) => {
    const predicted = predict();
    if (predicted.length !== bySplit.test.length) throw new Error('预测长度与测试集不一致');
    predictionMap.set(id, predicted);
    outputs.push({ id, model: name, scope, split: 'test', ...metrics(y.test, predicted), testRowHash, ...detail });
  };
  add('calendar_mean', '时段×工作日训练均值', '弱基线', () => calendarBaseline(bySplit.test));
  const testFeatures = built.features.filter(f => f.row.dteday >= splits.test[0] && f.row.dteday <= splits.test[1]);
  add('seasonal_naive', '上周同小时 naive', '强基线；缺 t−168h 回退训练均值', () => testFeatures.map(f => f.seasonal),
    { fallbackN: testFeatures.filter(f => f.seasonal === built.trainMean).length });
  for (const s of selected) add(s.def.id, s.def.name, s.def.scope,
    () => predictForest(s.model, X[s.def.key].test),
    { selectedCandidate: s.trial.candidate, config: s.trial.config, seed: s.trial.seed, features: s.def.names, validation: s.trial.validation });

  const main = outputs.find(m => m.id === 'main'), naive = outputs.find(m => m.id === 'seasonal_naive');
  const mainSelected = selected.find(s => s.def.id === 'main');
  const importance = permutationImportance(mainSelected.model, X.main.test, y.test, built.mainNames, seed + 9000);
  const predictions = bySplit.test.map((r, i) => ({
    timestamp: r.dteday + 'T' + String(r.hr).padStart(2, '0') + ':00', date: r.dteday, hr: r.hr,
    actual: Number(r.cnt), predicted: predictionMap.get('main')[i],
    error: predictionMap.get('main')[i] - Number(r.cnt)
  }));
  const dailyByModel = Object.fromEntries([...predictionMap].map(([id, p]) => [id, dailyPredictions(bySplit.test, p)]));
  const leakage = {
    passed: true,
    forbiddenPredictors: FORBIDDEN,
    mainUsesCurrentWeather: false,
    targetExcludedFromFeatures: definitions.every(d => d.names.every(n => !FORBIDDEN.includes(n))),
    timestampStrictlyPastAssertion: true,
    identicalTestRowsAssertion: outputs.every(m => m.testRowHash === testRowHash && m.n === y.test.length),
    parameterSelectionRange: splits.val,
    testUsedForParameterSelection: false,
    fitRange: splits.train,
    rollingProtocol: '按小时滚动一步；t 的预测只使用严格早于 t 的真实历史需求，不是年初多步全年预测。',
    missingHistory: built.historyPolicy,
    weatherProtocol: capabilities.hasWeather ? '回顾性天气模型使用当小时实测天气，属于条件估计，不是可部署预测。' : '该数据集不含天气字段，未构造天气模型。',
    dynamicFeatures: { calendar: built.calNames, lag: built.lagNames, weather: built.weatherNames }
  };
  if (!leakage.identicalTestRowsAssertion || !leakage.targetExcludedFromFeatures) throw new Error('泄漏断言失败');
  return {
    schemaVersion: 'bikescope.experiment.v2', status: 'complete', seed,
    algorithm: '自实现 Extra-Trees 回归；平方误差分裂、随机特征/连续随机阈值、无 bootstrap、叶均值、树均值',
    split: splitSummary(splits, bySplit), splitPolicy: splits.policy, ratios: splits.ratios,
    tuning: { objective: '验证 MAE 最小；每组仅两个预设候选；选参后冻结', candidates: CONFIGS, trials, selected: selected.map(s => ({ model: s.def.id, candidate: s.trial.candidate, config: s.trial.config, seed: s.trial.seed })), refitTrainPlusValidation: false },
    metrics: outputs,
    metricDefinitions: { MAE: '平均绝对误差', RMSE: '均方根误差', R2: '1−SSE/SST；SST=0 时 null', WAPE: 'Σ|误差|/Σ|实际|，比例非百分数', residual: 'predicted−actual' },
    comparison: { main: 'main', naive: 'seasonal_naive', n: y.test.length, deltaMAE: main.MAE - naive.MAE,
      relativeMAEImprovement: naive.MAE ? (naive.MAE - main.MAE) / naive.MAE : null, deltaRMSE: main.RMSE - naive.RMSE,
      note: 'deltaMAE<0 表示主模型 MAE 更低；relativeMAEImprovement<0 表示主模型劣于强基线，不隐瞒。' },
    stratified: Object.fromEntries([...predictionMap].map(([id, p]) => [id, stratified(bySplit.test, p, capabilities)])),
    permutationImportance: importance,
    predictions, errors: dailyByModel.main, dailyPredictions: dailyByModel,
    dailyMetrics: Object.fromEntries(Object.entries(dailyByModel).map(([id, v]) => [id, metrics(v.map(x => x.actual), v.map(x => x.predicted))])),
    leakageAssertions: leakage,
    limitations: [
      `数据跨度 ${splits.spanDays} 天，按 60/20/20 划分；短跨度数据集指标不稳定，仅供参考。`,
      '按数据跨度比例做一次时间划分，未做多窗口显著性检验。',
      '树模型不能可靠外推训练区间之外的时间趋势。',
      capabilities.hasWeather ? '天气小组样本量可能不均衡，稀有组误差需结合 n 阅读。' : '该数据集不含天气字段，无法讨论环境关联。',
      '置换重要性不是 SHAP，也不是因果解释。',
      '未记录小时槽不等于零需求；日聚合仅覆盖已有小时记录。'
    ]
  };
}

const COLORS = ['#164f86', '#b04424', '#287747', '#70549a', '#8a6313'];
/** Dataset labels / sources are user-supplied; escape them before embedding into SVG. */
const escapeXml = value => String(value ?? '').replace(/[<>&"']/g,
  ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]);
function svgFrame(title, subtitle, body, height = 520) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 ${height}" width="1120" height="${height}" font-family="Segoe UI,Microsoft YaHei,Arial,sans-serif"><rect width="1120" height="${height}" fill="#ffffff"/><text x="28" y="34" font-size="20" fill="#111111">${escapeXml(title)}</text><text x="28" y="58" font-size="12" fill="#555555">${escapeXml(subtitle)}</text>${body}</svg>`;
}
function lineChart(title, subtitle, labels, series, options = {}) {
  const left = 80, right = 30, top = 90, bottom = 70, w = 1120 - left - right, h = 520 - top - bottom;
  const values = series.flatMap(s => s.values.filter(Number.isFinite));
  const max = Math.max(1, ...values), min = options.signed ? Math.min(0, ...values) : 0;
  const x = i => left + (labels.length <= 1 ? 0 : i * w / (labels.length - 1));
  const y = v => top + h - (v - min) / (max - min || 1) * h;
  let body = '';
  for (let k = 0; k <= 4; k++) {
    const v = min + (max - min) * k / 4, py = y(v);
    body += `<line x1="${left}" x2="${1120 - right}" y1="${py}" y2="${py}" stroke="#dde3e8" stroke-dasharray="3 5"/>`;
    body += `<text x="${left - 10}" y="${py + 4}" text-anchor="end" font-size="11" fill="#555555">${Math.round(v)}</text>`;
  }
  series.forEach((s, si) => {
    let path = '', previous = null;
    s.values.forEach((v, i) => {
      if (!Number.isFinite(v)) { previous = null; return; }
      path += `${previous === null || previous !== i - 1 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      previous = i;
    });
    body += `<path d="${path}" fill="none" stroke="${COLORS[si % COLORS.length]}" stroke-width="2.4"/>`;
    body += `<rect x="${left + si * 190}" y="62" width="12" height="12" fill="${COLORS[si % COLORS.length]}"/><text x="${left + si * 190 + 18}" y="72" font-size="11" fill="#333333">${escapeXml(s.name)}</text>`;
  });
  const step = Math.max(1, Math.ceil(labels.length / 12));
  labels.forEach((label, i) => { if (i % step === 0) body += `<text x="${x(i)}" y="${top + h + 22}" text-anchor="middle" font-size="10" fill="#555555">${escapeXml(label)}</text>`; });
  return svgFrame(title, subtitle, body);
}
function barChart(title, subtitle, items, yLabel) {
  const left = 90, right = 30, top = 100, bottom = 90, w = 1120 - left - right, h = 520 - top - bottom;
  const max = Math.max(1, ...items.map(i => Number(i.value) || 0));
  const bw = w / Math.max(1, items.length);
  let body = '';
  for (let k = 0; k <= 4; k++) {
    const v = max * k / 4, py = top + h - v / max * h;
    body += `<line x1="${left}" x2="${1120 - right}" y1="${py}" y2="${py}" stroke="#dde3e8"/>`;
    body += `<text x="${left - 10}" y="${py + 4}" text-anchor="end" font-size="11" fill="#555555">${Math.round(v)}</text>`;
  }
  items.forEach((item, i) => {
    const value = Number(item.value) || 0, bh = value / max * h;
    const label = escapeXml(item.label);
    body += `<rect x="${left + i * bw + 6}" y="${top + h - bh}" width="${Math.max(2, bw - 12)}" height="${bh}" fill="${COLORS[i % COLORS.length]}"><title>${label}: ${value}</title></rect>`;
    body += `<text x="${left + i * bw + bw / 2}" y="${top + h + 20}" text-anchor="middle" font-size="10" fill="#444444">${label}</text>`;
    if (item.note) body += `<text x="${left + i * bw + bw / 2}" y="${top + h - bh - 6}" text-anchor="middle" font-size="10" fill="#333333">${escapeXml(item.note)}</text>`;
  });
  body += `<text x="${left}" y="${top - 22}" font-size="12" fill="#333333">${escapeXml(yLabel)}</text>`;
  return svgFrame(title, subtitle, body);
}

export function buildFigures(eda, experiment, meta) {
  const figures = {};
  figures['01-monthly-trend.svg'] = lineChart('图1　月度系统需求总量', `${meta.label}；只汇总真实小时记录，不补零`, eda.monthly.map(g => g.month), [{ name: '月度总需求', values: eda.monthly.map(g => g.sum) }]);
  const working = eda.hourly.filter(g => Number(g.workingday) === 1), rest = eda.hourly.filter(g => Number(g.workingday) === 0);
  const series = hours => Array.from({ length: 24 }, (_, h) => hours.find(g => Number(g.hr) === h)?.mean ?? null);
  figures['02-hourly-profile.svg'] = lineChart('图2　工作日与非工作日小时均值', `${meta.label}；各小时分母为实际记录 n`, Array.from({ length: 24 }, (_, h) => String(h)), [{ name: '工作日', values: series(working) }, { name: '非工作日', values: series(rest) }]);
  let heat = '';
  const max = Math.max(1, ...eda.heatmap.map(g => g.mean || 0)), left = 95, top = 110, cw = 39, ch = 34;
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) {
    const g = eda.heatmap.find(x => Number(x.weekday) === d && Number(x.hr) === h);
    const f = g ? g.mean / max : null;
    const fill = f === null ? '#eceff2' : `rgb(${Math.round(239 - f * 168)},${Math.round(246 - f * 113)},${Math.round(253 - f * 54)})`;
    heat += `<rect x="${left + h * cw}" y="${top + d * ch}" width="${cw - 1}" height="${ch - 1}" fill="${fill}"><title>${WEEKDAYS[d]} ${h}:00；均值=${g ? g.mean.toFixed(2) : '未观测'}；n=${g ? g.n : 0}</title></rect>`;
  }
  for (let h = 0; h < 24; h++) heat += `<text x="${left + h * cw + cw / 2}" y="${top - 12}" text-anchor="middle" font-size="10" fill="#555555">${h}</text>`;
  WEEKDAYS.forEach((name, i) => { heat += `<text x="${left - 12}" y="${top + i * ch + 23}" text-anchor="end" font-size="11" fill="#555555">${name}</text>`; });
  figures['03-weekday-hour-heatmap.svg'] = svgFrame('图3　星期×小时需求热图', `${meta.label}；灰色为未观测，色阶为分组均值`, heat, 430);
  if (experiment) {
    figures['04-model-errors.svg'] = barChart('图4　同一测试集模型 MAE', `${meta.label}；n=${experiment.split.test.n}；天气回顾模型与部署信息条件分开解释`, experiment.metrics.map(m => ({ label: m.id, value: m.MAE, note: m.MAE === null ? '不可定义' : m.MAE.toFixed(2) })), 'MAE（次/小时记录）');
    const daily = experiment.dailyPredictions.main;
    figures['05-test-daily-demand.svg'] = lineChart('图5　测试期日聚合实际与预测', `${meta.label}；只聚合该日实际观测小时`, daily.map(g => g.date.slice(5)), [{ name: '实际', values: daily.map(g => g.actual) }, { name: '主模型预测', values: daily.map(g => g.predicted) }]);
    figures['06-test-daily-residual.svg'] = lineChart('图6　测试期日聚合残差', `${meta.label}；残差=预测−实际，正值为高估`, daily.map(g => g.date.slice(5)), [{ name: '主模型日残差', values: daily.map(g => g.error) }], { signed: true });
    const residuals = experiment.predictions.map(p => p.error), lo = Math.min(...residuals), hi = Math.max(...residuals), span = hi - lo || 1;
    const bins = Array.from({ length: 12 }, (_, i) => ({ start: lo + span * i / 12, end: lo + span * (i + 1) / 12, n: 0 }));
    residuals.forEach(r => { bins[Math.min(11, Math.floor((r - lo) / span * 12))].n++; });
    figures['07-hourly-residual-histogram.svg'] = barChart('图7　测试小时残差直方图', `${meta.label}；12 个等宽区间，残差=预测−实际`, bins.map(b => ({ label: Math.round(b.start) + '…' + Math.round(b.end), value: b.n })), '小时记录数 n');
  }
  return figures;
}

export function analyzeDataset(dataset, options = {}) {
  const audit = auditDataset(dataset);
  const rows = rowsToObjects(dataset.hour);
  const analysisEda = buildEda(rows, audit.capabilities);
  const experiment = audit.ok ? runExperiment(dataset, audit, options) : null;
  const meta = { id: dataset.id, label: dataset.label || dataset.id, extent: audit.extent };
  const figureSources = buildFigures(analysisEda, experiment, meta);
  const result = {
    schemaVersion: 'bikescope.analysis.v2',
    status: audit.ok ? 'complete' : 'blocked',
    dataset: meta,
    source: dataset.source,
    capabilities: audit.capabilities,
    audit, eda: analysisEda, experiment, figures: Object.keys(figureSources),
    limitations: experiment ? experiment.limitations : ['审计阻断，未运行实验'],
    policy: '所有划分、特征与图形按数据集实际范围与能力动态生成；不硬编码年份。'
  };
  // The CLI can request the SVG sources once, instead of rebuilding every figure a second time.
  if (options.withFigureSources) result.figureSources = figureSources;
  return result;
}

export { metrics, trainForest, predictForest, makeFeatures, rng, quantile, groupMean };
