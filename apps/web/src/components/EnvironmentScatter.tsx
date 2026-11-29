/* 图 04：气温／湿度与小时需求散点。横轴按随包 Readme.txt 的分母换算为 ℃ / %；
 * 底层归一化值仍保存在数据集中，线性换算不改变 Pearson r。天气字段缺失时显示诚实空态。
 * 用单条 SVG path + stroke-linecap 绘制全部点，避免上万个 DOM 节点。 */

import { useRef, useState, type ReactElement } from 'react';
import type { Capabilities } from '../lib/api';
import { toPhysical, DICTIONARY_SOURCE } from '../lib/dictionary';
import { ChartCard, COLORS, EmptyChart, type CommonChartProps } from './ChartBase';
import { fmt, hasEnvironmentField, pearson, scatterPoints, type ScatterKey, type ScatterPoint } from '../lib/stats';

const W = 900;
const H = 330;

export interface EnvironmentScatterProps extends CommonChartProps {
  capabilities: Capabilities;
  /** 全量数据是否含天气字段，用于区分「数据集不含」与「当前筛选无样本」。 */
  datasetHasWeather: boolean;
}

export function EnvironmentScatter(props: EnvironmentScatterProps): ReactElement {
  const { rows, category, categoryLabel, exportInfo, sampleN, capabilities, datasetHasWeather } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const [xKey, setXKey] = useState<ScatterKey>('temp');

  // Physical units are presentation-only: the model and audit still use normalised values.
  const rawPoints = scatterPoints(rows, category, xKey);
  const points: ScatterPoint[] = rawPoints.map(point => ({
    ...point, x: toPhysical(point.x, xKey) ?? point.x
  }));
  const r = pearson(points);
  const hasPoints = points.length > 0;
  const xLabel = xKey === 'temp' ? '气温（℃）' : '相对湿度（%）';
  const xUnit = xKey === 'temp' ? '℃' : '%';
  // 「不含天气字段」以能力声明为准；声明含天气却全无天气值时同样诚实标注；
  // 仅加载中（rows 为空）不误报，空样本归为普通空态，不补零。
  const datasetMissing = !capabilities.hasWeather || (!datasetHasWeather && rows.length > 0);
  const currentFieldMissing = !hasEnvironmentField(rows, xKey);

  const p = { left: 51, right: 20, top: 24, bottom: 42 };
  let xMin = 0, xMax = xKey === 'temp' ? 41 : 100, maxY = 0;
  for (const point of points) {
    if (point.x < xMin) xMin = point.x;
    if (point.x > xMax) xMax = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  if (xMax <= xMin) xMax = xMin + 1;
  const yMax = maxY > 0 ? maxY * 1.08 : 1;
  const x = (value: number): number => p.left + ((value - xMin) / (xMax - xMin)) * (W - p.left - p.right);
  const y = (value: number): number => H - p.bottom - (value / yMax) * (H - p.top - p.bottom);

  const dotPath = (list: ScatterPoint[]): string => list
    .map(point => `M${x(point.x).toFixed(1)},${y(point.y).toFixed(1)}l0,0.01`)
    .join('');
  const workPoints = points.filter(point => point.workingday === 1);
  const restPoints = points.filter(point => point.workingday === 0);

  const description = `当前绘图有效散点 n=${fmt(points.length)}，筛选小时记录 n=${fmt(sampleN)}；全部实际样本绘制、无随机抽样。横轴为${xLabel}，按${DICTIONARY_SOURCE}的 ${xKey === 'temp' ? '41' : '100'} 倍分母由归一化值换算（temp×41 ℃、hum×100 %），纵轴为${categoryLabel}小时需求；线性换算不改变 Pearson r，任一字段为 null 的记录不进入散点分母，不补零。颜色：工作日绿 / 非工作日紫。`;

  let emptyTitle = '没有可绘制的散点样本';
  let emptyNote = '当前需求口径下没有同时具备横轴与纵轴值的记录，不补零。';
  if (datasetMissing) {
    emptyTitle = '该数据集不含天气字段';
    emptyNote = '不伪造 0 值，也不生成替代散点。';
  } else if (currentFieldMissing) {
    emptyTitle = `当前筛选下没有可用的 ${xLabel} 记录`;
    emptyNote = '空组不补零；可放宽筛选或切换横轴字段。';
  }

  return (
    <ChartCard
      number="04" eyebrow="ENVIRONMENT" title="环境与需求的关联"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={hasPoints}
      legend={<>
        <span><i className="mint" />工作日</span>
        <span><i className="violet" />非工作日</span>
        <span>相关不等于因果</span>
      </>}
      footer={<span>横轴单位采用{DICTIONARY_SOURCE}（temp×41 ℃、hum×100 %）；底层仍存归一化值，相关系数按同一批有效样本计算，恒定变量或 n&lt;2 时不可定义。</span>}
    >
      <div className="scatter-toolbar">
        <label>
          横轴
          <select value={xKey} onChange={event => setXKey(event.target.value as ScatterKey)}>
            <option value="temp">temp · 气温（℃）</option>
            <option value="hum">hum · 相对湿度（%）</option>
          </select>
        </label>
        <output>Pearson r = {r === null ? '不可定义' : fmt(r, 3)}</output>
      </div>

      {!hasPoints ? <EmptyChart title={emptyTitle} note={emptyNote} /> : (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img"
          aria-label={`${xLabel}与小时需求散点，共 ${points.length} 个真实样本`}>
          <title>气温／湿度与小时需求散点 · 全部实际样本</title>
          <desc>{`${description} Pearson r = ${r === null ? '不可定义' : fmt(r, 3)}`}</desc>
          {Array.from({ length: 5 }, (_, i) => {
            const yv = (yMax * i) / 4;
            const xv = xMin + ((xMax - xMin) * i) / 4;
            return (
              <g key={`grid-${i}`}>
                <line x1={p.left} x2={W - p.right} y1={y(yv)} y2={y(yv)} stroke={COLORS.grid} strokeDasharray="3 5" />
                <text x={p.left - 8} y={y(yv) + 3} textAnchor="end" className="tick-label">{fmt(yv)}</text>
                <text x={x(xv)} y={H - 22} textAnchor="middle" className="tick-label">{fmt(xv, 1)}{xUnit}</text>
              </g>
            );
          })}
          <text x={p.left} y={12} textAnchor="start" className="axis-title">小时需求 / 次</text>
          <text x={W - p.right} y={H - 4} textAnchor="end" className="axis-label">{xLabel}</text>
          <path d={dotPath(workPoints)} fill="none" stroke={COLORS.mint} strokeWidth={4.5}
            strokeLinecap="round" strokeOpacity={0.32} />
          <path d={dotPath(restPoints)} fill="none" stroke={COLORS.violet} strokeWidth={4.5}
            strokeLinecap="round" strokeOpacity={0.32} />
        </svg>
      )}
    </ChartCard>
  );
}
