/* 共用 SVG 图表工具：坐标轴、网格、缺记录断线路径、卡片外壳与诚实空态。 */

import type { ReactElement, ReactNode, RefObject } from 'react';
import type { Category, Filters, HourRow } from '../lib/api';
import { exportChartSvg, type ExportInfo } from '../lib/export';
import { fmt } from '../lib/stats';

/** 各图表组件共用的契约；rows 是该图实际用于绘制的行（可能是保留其它条件的上下文行）。 */
export interface CommonChartProps {
  rows: HourRow[];
  category: Category;
  categoryLabel: string;
  filters: Filters;
  onFilterChange: (patch: Partial<Filters>) => void;
  exportInfo: ExportInfo;
  /** 当前筛选后的小时记录数，用于分母说明。 */
  sampleN: number;
  /** 该图绘图上下文的小时记录数。 */
  contextN: number;
}

export const COLORS = {
  mint: '#6ce5c2',
  violet: '#b3a4ff',
  gold: '#f3c97c',
  blue: '#7bbaff',
  danger: '#ff9d98',
  grid: '#293845',
  muted: '#a0b2c1',
  ink: '#edf4f8',
  bg: '#0b1118',
  panel: '#121c27',
  empty: '#172630',
} as const;

export interface Padding {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface AxesLayout {
  p: Padding;
  w: number;
  h: number;
  yMax: number;
  y: (value: number) => number;
}

/** 线性纵轴；max<=0 时使用 1 作为安全分母，绝不产生除零或伪造高度。 */
export function buildAxes(width: number, height: number, max: number, options: Partial<Padding> = {}): AxesLayout {
  const p: Padding = {
    left: options.left ?? 52,
    right: options.right ?? 18,
    top: options.top ?? 27,
    bottom: options.bottom ?? 44,
  };
  const w = width - p.left - p.right;
  const h = height - p.top - p.bottom;
  const yMax = max > 0 ? max * 1.12 : 1;
  const y = (value: number) => p.top + h - (value / yMax) * h;
  return { p, w, h, yMax, y };
}

/** 折线路径；contiguous 判定为 false 时抬笔，实现缺记录断线。 */
export function linePath<T>(
  items: T[],
  x: (item: T) => number,
  y: (item: T) => number,
  contiguous?: (previous: T, next: T) => boolean,
): string {
  let path = '';
  let previous: T | null = null;
  for (const item of items) {
    const move = !previous || (contiguous ? !contiguous(previous, item) : false);
    path += `${move ? 'M' : 'L'}${x(item).toFixed(2)},${y(item).toFixed(2)} `;
    previous = item;
  }
  return path.trim();
}

export interface AxisFrameProps {
  layout: AxesLayout;
  width: number;
  yTitle: string;
  decimals?: number;
  ticks?: number;
}

export function AxisFrame({ layout, width, yTitle, decimals = 0, ticks = 4 }: AxisFrameProps): ReactElement {
  const nodes: ReactElement[] = [];
  for (let i = 0; i <= ticks; i++) {
    const value = (layout.yMax * i) / ticks;
    const py = layout.y(value);
    nodes.push(
      <line key={`grid-${i}`} x1={layout.p.left} x2={width - layout.p.right} y1={py} y2={py}
        stroke={COLORS.grid} strokeDasharray="3 5" />,
    );
    nodes.push(
      <text key={`tick-${i}`} x={layout.p.left - 9} y={py + 3} textAnchor="end" className="tick-label">
        {fmt(value, decimals)}
      </text>,
    );
  }
  nodes.push(
    <text key="axis-title" x={layout.p.left} y={13} textAnchor="start" className="axis-title">
      {yTitle}
    </text>,
  );
  return <g>{nodes}</g>;
}

export interface ChartCardProps {
  number: string;
  eyebrow: string;
  title: string;
  /** 中文说明，需写明该图的分母 n 与上下文口径。 */
  description: ReactNode;
  children: ReactNode;
  svgRef: RefObject<SVGSVGElement | null>;
  exportInfo: ExportInfo;
  exportReady: boolean;
  legend?: ReactNode;
  footer?: ReactNode;
  badge?: string;
  className?: string;
  id?: string;
}

/** 统一的图表卡片：编号、中文说明、因果声明、导出按钮与空态容器。 */
export function ChartCard({
  number, eyebrow, title, description, children, svgRef, exportInfo, exportReady,
  legend, footer, badge, className, id,
}: ChartCardProps): ReactElement {
  const handleExport = () => {
    const svg = svgRef.current;
    if (svg) exportChartSvg(svg, exportInfo);
  };
  return (
    <article className={`card ${className ?? ''}`} id={id}>
      <div className="card-head">
        <div>
          <p className="eyebrow">{number} / {eyebrow}</p>
          <h3>{title}{badge ? <span className="mini-badge">{badge}</span> : null}</h3>
        </div>
        <button type="button" className="export-button" disabled={!exportReady} onClick={handleExport}>
          导出 SVG
        </button>
      </div>
      <p className="chart-caption">{description}</p>
      <p className="chart-disclaimer">统计关联不代表因果；缺失时段不补零，各均值按真实样本 n 计算。</p>
      {legend ? <div className="legend">{legend}</div> : null}
      <div className="chart">{children}</div>
      {footer ? <div className="card-foot">{footer}</div> : null}
    </article>
  );
}

/** 没有可用记录时显示诚实空态，不画零值柱/线。 */
export function EmptyChart({ title, note }: { title: string; note?: string }): ReactElement {
  return (
    <div className="chart-empty">
      <strong>{title}</strong>
      <span>{note ?? '当前筛选没有可用记录，不补零。'}</span>
    </div>
  );
}
