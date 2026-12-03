/* 图 07 / 冻结实验：五模型指标表 + 误差时间图。
 * 仅读取后端 /api/analysis 提供的冻结结果，不随筛选变化、不重训、不反推或伪造指标。 */

import { useRef, type ReactElement } from 'react';
import { asNumber, asRecord, asText, type Analysis } from '../lib/api';
import { exportChartSvg, type ExportInfo } from '../lib/export';
import { dateDistance, fmt } from '../lib/stats';
import { COLORS, EmptyChart, linePath } from './ChartBase';

export interface ModelPanelProps {
  analysis: Analysis | null;
  sourceName: string;
  onNotice?: (message: string) => void;
}

interface ModelMetric {
  name: string;
  scope: string;
  split: string;
  n: number | null;
  values: Record<string, number | null>;
}

interface ErrorPoint {
  date: string;
  error: number;
  model: string;
  n: number | null;
  granularity: 'day' | 'hour';
}

const METRIC_KEY = /^(mae|rmse|r2|r²|mape|mse|wape)$/i;

/** 兼容数组、{models:[...]}、{模型名:指标对象} 与单个指标对象四种形态。 */
function parseModelMetrics(raw: unknown): ModelMetric[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else {
    const r = asRecord(raw);
    if (r) {
      if (Array.isArray(r.models)) {
        list = r.models;
      } else if (Object.keys(r).some(k => METRIC_KEY.test(k))) {
        list = [r];
      } else {
        list = Object.entries(r)
          .filter(([, v]) => asRecord(v) !== null)
          .map(([name, v]) => ({ model: name, ...(asRecord(v) ?? {}) }));
      }
    }
  }

  const out: ModelMetric[] = [];
  list.forEach((item, index) => {
    const r = asRecord(item);
    if (!r) return;
    const payload = asRecord(r.metrics) ?? r;
    const values: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (METRIC_KEY.test(k)) values[k.toUpperCase()] = v === null ? null : asNumber(v);
    }
    if (Object.keys(values).length === 0) return;
    out.push({
      name: asText(r.model) ?? asText(r.name) ?? asText(r.model_name) ?? `模型 ${index + 1}`,
      scope: asText(r.scope) ?? '未注明',
      split: asText(r.split) ?? asText(r.dataset) ?? '未注明',
      n: asNumber(r.n),
      values,
    });
  });
  return out;
}

function parseErrorSeries(experiment: Record<string, unknown>): ErrorPoint[] {
  // The engine writes dailyPredictions as a { modelId: rows[] } map, while errors
  // already holds the main model's daily residual array. Never treat the map itself
  // as the series — that used to leave this chart permanently empty on every dataset.
  const dailyMap = asRecord(experiment.dailyPredictions);
  const mainDaily = dailyMap
    ? (Array.isArray(dailyMap.main) ? dailyMap.main : Object.values(dailyMap).find(Array.isArray))
    : undefined;
  const raw = experiment.errors ?? mainDaily ?? experiment.predictions ?? experiment.residuals
    ?? (Array.isArray(experiment.dailyPredictions) ? experiment.dailyPredictions : undefined);
  const list = Array.isArray(raw) ? raw : [];
  const isDaily = raw === experiment.errors || raw === mainDaily;
  const granularity: 'day' | 'hour' = isDaily ? 'day' : 'hour';
  const out: ErrorPoint[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    const dateRaw = asText(r.dteday) ?? asText(r.date) ?? asText(r.timestamp) ?? asText(r.datetime) ?? '';
    const date = dateRaw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    let error = asNumber(r.error ?? r.residual);
    const actual = asNumber(r.actual ?? r.y_true);
    const predicted = asNumber(r.predicted ?? r.y_pred);
    if (error === null && actual !== null && predicted !== null) error = predicted - actual;
    if (error === null) continue;
    out.push({
      date, error,
      model: asText(r.model) ?? asText(r.name) ?? (isDaily ? '主模型（日聚合）' : '冻结模型'),
      n: asNumber(r.n),
      granularity,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function splitSummary(split: unknown): string {
  const r = asRecord(split);
  if (!r) return '实验划分与可用特征范围以原始元信息为准。';
  const parts = ['train', 'val', 'test'].flatMap(k => {
    const seg = asRecord(r[k]);
    if (!seg) return [];
    const start = asText(seg.requestedStart) ?? asText(seg.start) ?? '?';
    const end = asText(seg.requestedEnd) ?? asText(seg.end) ?? '?';
    const n = asNumber(seg.n);
    return [`${k} ${start}–${end}，n=${n === null ? '未注明' : fmt(n)}`];
  });
  return parts.length ? `真实时间划分：${parts.join('；')}。验证只选参，模型与指标全局冻结。` : '实验划分以原始元信息为准。';
}

function limitationsText(value: string | string[] | null): string {
  if (!value) return '未提供';
  return Array.isArray(value) ? value.join('；') : value;
}

export function ModelPanel({ analysis, sourceName, onNotice }: ModelPanelProps): ReactElement {
  const svgRef = useRef<SVGSVGElement>(null);
  const experiment = analysis?.experiment ?? null;
  const metrics = experiment ? parseModelMetrics(experiment.metrics) : [];
  const errors = experiment ? parseErrorSeries(experiment) : [];

  const keys = [...new Set(metrics.flatMap(m => Object.keys(m.values)))];
  const daily = errors.length > 0 && errors.every(e => e.granularity === 'day');

  // 按「模型 × 日期」聚合有符号误差的算术均值；缺失日期不生成点，折线断开。
  const grouped = new Map<string, { model: string; date: string; sum: number; n: number; hourlyN: number }>();
  for (const e of errors) {
    const key = `${e.model}|${e.date}`;
    const cur = grouped.get(key);
    if (cur) { cur.sum += e.error; cur.n++; cur.hourlyN += e.n ?? 0; }
    else grouped.set(key, { model: e.model, date: e.date, sum: e.error, n: 1, hourlyN: e.n ?? 0 });
  }
  const series = [...grouped.values()]
    .map(g => ({ ...g, mean: g.sum / g.n }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const names = [...new Set(series.map(g => g.model))];
  const palette = [COLORS.mint, COLORS.violet, COLORS.gold, COLORS.blue, COLORS.danger, '#b9dd83'];

  const W = 1040;
  const H = 310 + Math.ceil(names.length / 3) * 18;
  const p = { left: 63, top: 27, right: 25, bottom: 70 + Math.ceil(names.length / 3) * 18 };
  const w = W - p.left - p.right;
  const h = H - p.top - p.bottom;
  const maxAbs = Math.max(1, ...series.map(g => Math.abs(g.mean))) * 1.12;
  const minTime = series.length ? Date.parse(series[0].date + 'T00:00:00Z') : 0;
  const maxTime = series.length ? Date.parse(series[series.length - 1].date + 'T00:00:00Z') : 0;
  const x = (date: string): number => maxTime > minTime
    ? p.left + ((Date.parse(date + 'T00:00:00Z') - minTime) / (maxTime - minTime)) * w
    : p.left + w / 2;
  const y = (value: number): number => p.top + ((maxAbs - value) / (maxAbs * 2)) * h;

  const errorCaption = errors.length
    ? daily
      ? `全局冻结 ${fmt(errors.length)} 个测试日期；日聚合残差 = 当日已观测小时预测合计 − 实际合计（次 / 日聚合）。对应 ${fmt(errors.reduce((s, e) => s + (e.n ?? 0), 0))} 条真实测试小时记录；各日分母见点提示。不是小时平均误差，也不是 RMSE；缺失日期断线。`
      : `全局冻结 n=${fmt(errors.length)} 条合法误差记录。按「模型 × 日期」聚合有符号误差的算术均值；优先使用提供的 error / residual，否则用 predicted − actual。此图不是 RMSE；缺失日期断线。`
    : '未提供可识别的逐条误差记录；不会从汇总指标反推或生成时间误差。';

  const exportInfo: ExportInfo = {
    key: 'errors',
    title: '冻结模型误差时间图',
    caption: errorCaption,
    filterText: '',
    sampleNote: `冻结实验误差记录 n=${fmt(errors.length)}；不受当前筛选影响，不重训模型。`,
    sourceName,
    frozen: true,
  };

  const handleExport = (): void => {
    const svg = svgRef.current;
    if (svg) exportChartSvg(svg, exportInfo);
    else onNotice?.('误差图没有可导出的真实记录。');
  };

  const metadata = experiment
    ? Object.fromEntries(Object.entries(experiment).filter(([k]) =>
        !['predictions', 'dailyPredictions', 'errors', 'residuals', 'metrics'].includes(k)))
    : null;

  return (
    <section className="card" id="models" aria-labelledby="model-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">07 / FROZEN REPRODUCIBLE EXPERIMENT</p>
          <h2 id="model-title">模型比较与误差时间图</h2>
        </div>
        <span className="badge">冻结实验 · 不受筛选影响</span>
      </div>
      <p className="chart-caption">
        仅读取后端分析接口提供的真实冻结实验。当前筛选不会改变训练集、测试集或指标；没有结果就显示未就绪，不生成虚假指标，不声称做过用户实验或性能测量。
      </p>

      {metrics.length === 0 ? (
        <EmptyChart
          title="实验未就绪"
          note={analysis
            ? '实验存在，但 metrics 中没有可识别的 MAE / RMSE / R² / WAPE / MAPE / MSE 数值；不推测模型表现。'
            : '等待后端提供分析结果；不编造模型指标。'}
        />
      ) : (
        <div className="table-scroll">
          <table>
            <caption>全局冻结指标 · MAE / RMSE 单位：次 / 小时记录；null 显示为 —。共 {metrics.length} 个模型条目，均来自 API。</caption>
            <thead>
              <tr>
                {['模型', '使用范围', '实验划分', '实验 n', ...keys].map(k => <th key={k} scope="col">{k}</th>)}
              </tr>
            </thead>
            <tbody>
              {metrics.map((m, i) => (
                <tr key={`${m.name}-${i}`}>
                  <th scope="row">{m.name}</th>
                  <td>{m.scope}</td>
                  <td>{m.split}</td>
                  <td>{m.n === null ? '未注明' : fmt(m.n)}</td>
                  {keys.map(k => (
                    <td key={k}>{Object.prototype.hasOwnProperty.call(m.values, k) ? fmt(m.values[k], 4) : '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="chart-caption">{splitSummary(experiment?.split)}</p>
        </div>
      )}

      <div className="section-heading">
        <h3>误差时间图</h3>
        <button type="button" className="export-button" disabled={series.length === 0} onClick={handleExport}>导出 SVG</button>
      </div>
      <p className="chart-caption">{errorCaption}</p>
      <p className="chart-disclaimer">统计关联不代表因果；全局冻结实验不受当前筛选影响，不重训、不从汇总指标反推逐条误差。</p>
      <div className="chart">
        {series.length === 0 ? (
          <EmptyChart title="误差时间图未就绪" note="需要真实的日期与 error / residual，或 actual + predicted。" />
        ) : (
          <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="冻结模型按日期有符号平均误差">
            <title>{daily ? '冻结主模型日聚合残差' : '冻结模型按日期有符号平均误差'}</title>
            {[-1, -0.5, 0, 0.5, 1].map(k => (
              <g key={`grid-${k}`}>
                <line x1={p.left} x2={W - p.right} y1={y(k * maxAbs)} y2={y(k * maxAbs)}
                  stroke={k === 0 ? '#6a8496' : COLORS.grid} strokeDasharray={k ? '3 5' : undefined} />
                <text x={p.left - 10} y={y(k * maxAbs) + 4} textAnchor="end" className="tick-label">{fmt(k * maxAbs, 1)}</text>
              </g>
            ))}
            {(() => {
              const dates = [...new Set(series.map(g => g.date))];
              const ticks = [...new Set(Array.from({ length: Math.min(6, dates.length) }, (_, i) =>
                Math.round((i * (dates.length - 1)) / Math.max(1, Math.min(6, dates.length) - 1))))];
              return ticks.map(i => (
                <text key={`date-${i}`} x={x(dates[i])} y={p.top + h + 22} textAnchor="middle" className="tick-label">
                  {dates[i]}
                </text>
              ));
            })()}
            {names.map((name, i) => {
              const data = series.filter(g => g.model === name);
              const color = palette[i % palette.length];
              return (
                <g key={name}>
                  <path d={linePath(data, g => x(g.date), g => y(g.mean),
                    (prev, next) => dateDistance(prev.date, next.date) === 1)}
                    fill="none" stroke={color} strokeWidth={2} strokeDasharray={i >= palette.length ? '6 3' : undefined} />
                  {data.map(g => (
                    <circle key={g.date} cx={x(g.date)} cy={y(g.mean)} r={2.8} fill={color}>
                      <title>{`${g.model} ${g.date} · ${daily ? '日聚合残差' : '平均误差'} ${fmt(g.mean, 3)} · ${daily ? '实际小时 n=' + g.hourlyN : '误差记录 n=' + g.n}`}</title>
                    </circle>
                  ))}
                  <text x={p.left + (i % 3) * (w / 3)} y={p.top + h + 50 + Math.floor(i / 3) * 18}
                    textAnchor="start" className="tick-label" fill={color}>{name}</text>
                </g>
              );
            })}
            <text x={p.left} y={13} textAnchor="start" className="axis-title">
              {daily ? '日聚合残差（次 / 日聚合，非小时均值）' : '有符号误差均值（实验原始单位）'}
            </text>
          </svg>
        )}
      </div>

      <details>
        <summary>实验审计、局限与原始元信息</summary>
        <p className="chart-caption">局限说明：{limitationsText(analysis?.limitations ?? null)}</p>
        <pre>{JSON.stringify({ metadata, audit: analysis?.audit ?? {}, comparison: experiment?.comparison ?? null, stratified: experiment?.stratified ?? null, permutationImportance: experiment?.permutationImportance ?? null, leakageAssertions: experiment?.leakageAssertions ?? null }, null, 2)}</pre>
      </details>
    </section>
  );
}
