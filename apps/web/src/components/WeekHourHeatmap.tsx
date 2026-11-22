/* 图 03：星期 × 小时热力图。点击（或键盘 Enter / 空格）联动星期与小时筛选。 */

import { useRef, type ReactElement, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ChartCard, COLORS, EmptyChart, type CommonChartProps } from './ChartBase';
import { WEEKDAYS, fmt, hourLabel, weekHourHeatmap } from '../lib/stats';

const W = 720;
const H = 275;
const LEFT = 47;
const TOP = 28;
const CW = (W - LEFT - 12) / 24;
const CH = 27;

export function WeekHourHeatmap(props: CommonChartProps): ReactElement {
  const { rows, category, categoryLabel, filters, onFilterChange, exportInfo, contextN } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const groups = weekHourHeatmap(rows, category);
  const lookup = new Map(groups.map(g => [`${g.weekday}|${g.hr}`, g]));
  const max = groups.length ? Math.max(...groups.map(g => g.mean)) : 0;

  const heatColor = (mean: number): string => {
    const t = max > 0 ? Math.sqrt(mean / max) : 0;
    return `rgb(${Math.round(27 + 81 * t)},${Math.round(53 + 176 * t)},${Math.round(61 + 133 * t)})`;
  };

  const select = (day: number, hour: number): void => {
    const same = filters.weekday === String(day) && filters.hourStart === hour && filters.hourEnd === hour;
    onFilterChange(same
      ? { weekday: 'all', hourStart: 0, hourEnd: 23 }
      : { weekday: String(day), hourStart: hour, hourEnd: hour });
  };

  const onCellKeyDown = (event: ReactKeyboardEvent<SVGRectElement>, day: number, hour: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(day, hour);
    }
  };

  const explicit = filters.weekday !== 'all' || filters.hourStart !== 0 || filters.hourEnd !== 23;
  const description = `绘图上下文 n=${fmt(contextN)} 条小时记录；保留日期、日类型与天气，忽略星期与小时筛选以便重新选择。每格为该组真实记录均值（分母 n 见提示）；边框标记当前星期 / 小时条件；无样本单元格不参与分母，不补零。纵轴口径：${categoryLabel}。`;

  return (
    <ChartCard
      number="03" eyebrow="WEEK × HOUR" title="星期 × 小时热力图"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={groups.length > 0}
      footer={<>
        <span>点击 / Enter 联动星期与小时；相同单元格再次操作取消。横杠 = 无记录。</span>
        <span className="heat-legend">低 <i /> 高</span>
      </>}
    >
      {groups.length === 0 ? <EmptyChart title="没有热力图上下文" /> : (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="星期小时需求热力图，点击单元格联动筛选">
          <title>星期小时需求热力图，点击单元格联动</title>
          {Array.from({ length: 12 }, (_, i) => i * 2).map(h => (
            <text key={`h-${h}`} x={LEFT + (h + 0.5) * CW} y={16} textAnchor="middle" className="tick-label">
              {String(h).padStart(2, '0')}
            </text>
          ))}
          {WEEKDAYS.map((name, day) => (
            <g key={name}>
              <text x={LEFT - 10} y={TOP + day * CH + 18} textAnchor="end" className="tick-label">{name}</text>
              {Array.from({ length: 24 }, (_, hour) => {
                const item = lookup.get(`${day}|${hour}`);
                const selected = (filters.weekday === 'all' || Number(filters.weekday) === day)
                  && hour >= filters.hourStart && hour <= filters.hourEnd;
                const label = `${name} ${hourLabel(hour)} · ` + (item
                  ? `均值 ${fmt(item.mean, 2)}，n=${item.n}`
                  : '无记录');
                return (
                  <g key={hour}>
                    <rect
                      x={LEFT + hour * CW + 1} y={TOP + day * CH + 1}
                      width={CW - 3} height={CH - 3} rx={2}
                      fill={item ? heatColor(item.mean) : COLORS.empty}
                      stroke={selected && explicit ? COLORS.gold : 'none'} strokeWidth={1.5}
                      opacity={selected ? 1 : 0.55}
                      className={item ? 'svg-action' : undefined}
                      tabIndex={item ? 0 : undefined}
                      role={item ? 'button' : undefined}
                      aria-label={item ? `${label}，筛选该星期与小时` : undefined}
                      onClick={item ? () => select(day, hour) : undefined}
                      onKeyDown={item ? event => onCellKeyDown(event, day, hour) : undefined}
                    >
                      <title>{label}</title>
                    </rect>
                    {!item ? (
                      <text x={LEFT + (hour + 0.5) * CW} y={TOP + day * CH + 17}
                        textAnchor="middle" className="tick-label" pointerEvents="none">–</text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          ))}
          <text x={LEFT} y={244} textAnchor="start" className="axis-label">
            均值单位：次 / 真实小时记录；无样本单元格不参与分母
          </text>
          <text x={W - 14} y={262} textAnchor="end" className="axis-label">小时（0–23）</text>
        </svg>
      )}
    </ChartCard>
  );
}
