/* 图 01：日需求走势。折线按日期真实距离绘制，缺日期断线；支持拖动 / 键盘日期刷选联动。 */

import {
  useRef, useState,
  type ReactElement, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AxisFrame, ChartCard, COLORS, EmptyChart, buildAxes, linePath, type CommonChartProps } from './ChartBase';
import { dailySeries, dateDistance, fmt, type DailyPoint } from '../lib/stats';

const W = 1040;
const H = 285;

export function DailyTrendChart(props: CommonChartProps): ReactElement {
  const { rows, category, categoryLabel, filters, onFilterChange, exportInfo, sampleN, contextN } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
  const [brushLabel, setBrushLabel] = useState('');
  const [cursorIndex, setCursorIndex] = useState(0);
  const anchorRef = useRef<number | null>(null);
  const dragRef = useRef({ anchor: 0, cursor: 0, active: false });

  const daily = dailySeries(rows, category);
  const max = daily.length ? Math.max(...daily.map(d => d.sum)) : 0;
  const layout = buildAxes(W, H, max, { left: 60 });
  const lo = daily.length ? Date.parse(daily[0].date + 'T00:00:00Z') : 0;
  const hi = daily.length ? Date.parse(daily[daily.length - 1].date + 'T00:00:00Z') : 0;
  const span = hi - lo;
  const xFor = (d: DailyPoint): number => span
    ? layout.p.left + ((Date.parse(d.date + 'T00:00:00Z') - lo) / span) * layout.w
    : layout.p.left + layout.w / 2;
  const yFor = (d: DailyPoint): number => layout.y(d.sum);
  const selected = daily.filter(d =>
    (!filters.start || d.date >= filters.start) && (!filters.end || d.date <= filters.end));
  const continuity = (prev: DailyPoint, next: DailyPoint) => dateDistance(prev.date, next.date) === 1;

  const nearestIndex = (px: number): number => {
    if (!daily.length) return 0;
    let best = 0;
    for (let i = 1; i < daily.length; i++) {
      if (Math.abs(xFor(daily[i]) - px) < Math.abs(xFor(daily[best]) - px)) best = i;
    }
    return best;
  };

  const coordX = (clientX: number, clientY: number): number | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    return new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse()).x;
  };

  const drawSelection = (a: number, b: number): void => {
    if (!daily.length) return;
    setBrush({ a, b });
    setBrushLabel(`${daily[Math.min(a, b)].date} → ${daily[Math.max(a, b)].date}`);
  };

  const applyRange = (a: number, b: number): void => {
    if (!daily.length) return;
    const min = Math.max(0, Math.min(a, b));
    const max = Math.min(daily.length - 1, Math.max(a, b));
    onFilterChange({ start: daily[min].date, end: daily[max].date });
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0 || !daily.length) return;
    const px = coordX(event.clientX, event.clientY);
    if (px === null || px < layout.p.left || px > W - layout.p.right) return;
    const i = nearestIndex(px);
    dragRef.current = { anchor: i, cursor: i, active: true };
    anchorRef.current = i;
    setCursorIndex(i);
    drawSelection(i, i);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!dragRef.current.active) return;
    const px = coordX(event.clientX, event.clientY);
    if (px === null) return;
    const i = nearestIndex(px);
    dragRef.current.cursor = i;
    setCursorIndex(i);
    drawSelection(dragRef.current.anchor, i);
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    applyRange(dragRef.current.anchor, dragRef.current.cursor);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<SVGSVGElement>): void => {
    if (!daily.length) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      if (event.shiftKey && anchorRef.current === null) anchorRef.current = cursorIndex;
      const next = Math.max(0, Math.min(daily.length - 1, cursorIndex + step));
      setCursorIndex(next);
      if (!event.shiftKey) anchorRef.current = next;
      drawSelection(anchorRef.current ?? next, next);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      applyRange(anchorRef.current ?? cursorIndex, cursorIndex);
    } else if (event.key === 'Escape') {
      anchorRef.current = null;
      setBrush(null);
      setBrushLabel('刷选已取消；当前筛选未改变');
    }
  };

  const tickIndexes = daily.length
    ? [...new Set(Array.from({ length: Math.min(6, daily.length) }, (_, i) =>
        Math.round((i * (daily.length - 1)) / Math.max(1, Math.min(6, daily.length) - 1))))]
    : [];

  const highlight = selected.length
    ? (() => {
        const firstX = xFor(selected[0]);
        const lastX = xFor(selected[selected.length - 1]);
        return { x: firstX - 2, width: Math.max(4, lastX - firstX + 4) };
      })()
    : null;

  const description = `概览上下文 n=${fmt(contextN)} 条小时记录 / ${daily.length} 个观测日；保留日类型、天气、星期与小时条件，仅忽略日期筛选，以便重新刷选。纵轴为${categoryLabel}日内已筛选小时合计；当前筛选样本 n=${fmt(sampleN)}。无记录的日期不补零、折线断开。`;

  return (
    <ChartCard
      number="01" eyebrow="DAILY DEMAND" title="日需求走势" badge="日期刷选"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={daily.length > 0}
      className="full-width"
      footer={<><span>拖动选择日期；聚焦图表后 ←/→ 移动，Shift+←/→ 扩选，Enter 应用，Esc 取消。</span><output aria-live="polite">{brushLabel}</output></>}
    >
      {daily.length === 0 ? <EmptyChart title="当前上下文无日需求记录" /> : (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="group" tabIndex={0}
          aria-label={`日期刷选：${daily.length} 个观测日期，左右键移动，Shift 加方向键扩选，Enter 应用日期范围。`}
          onPointerDown={handlePointerDown} onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { dragRef.current.active = false; setBrush(null); setBrushLabel('刷选已取消'); }}
          onKeyDown={handleKeyDown} style={{ touchAction: 'pan-y' }}>
          <title>日需求走势与日期刷选</title>
          <AxisFrame layout={layout} width={W} yTitle="日内合计 / 次" />
          {highlight ? (
            <rect x={highlight.x} y={layout.p.top} width={highlight.width} height={layout.h}
              fill={COLORS.mint} opacity={0.055} pointerEvents="none" />
          ) : null}
          <path d={linePath(daily, xFor, yFor, continuity)} fill="none" stroke="#486170" strokeWidth={1.6} />
          <path d={linePath(selected, xFor, yFor, continuity)} fill="none" stroke={COLORS.mint} strokeWidth={2} />
          {daily.map(d => {
            const active = selected.includes(d);
            return (
              <circle key={d.date} cx={xFor(d)} cy={yFor(d)} r={daily.length < 50 ? 3 : 1.7}
                fill={active ? COLORS.mint : '#63808e'}>
                <title>{`${d.date} · ${fmt(d.sum)} 次 · n=${d.n} 小时记录`}</title>
              </circle>
            );
          })}
          {tickIndexes.map(i => (
            <text key={`tick-${i}`} x={xFor(daily[i])} y={H - 17} textAnchor="middle" className="tick-label">
              {daily[i].date}
            </text>
          ))}
          {brush ? (() => {
            const a = Math.min(brush.a, brush.b), b = Math.max(brush.a, brush.b);
            const left = xFor(daily[a]);
            return <rect x={left - 2} y={layout.p.top} width={Math.max(4, xFor(daily[b]) - left + 4)}
              height={layout.h} fill={COLORS.mint} fillOpacity={0.15} stroke={COLORS.mint}
              strokeWidth={1} pointerEvents="none" />;
          })() : null}
        </svg>
      )}
    </ChartCard>
  );
}
