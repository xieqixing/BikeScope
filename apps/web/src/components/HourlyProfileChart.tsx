/* 图 02：工作日 / 非工作日 24 小时需求曲线。缺记录的小时不生成点，折线断开。 */

import { useRef, type ReactElement } from 'react';
import { AxisFrame, ChartCard, COLORS, EmptyChart, buildAxes, linePath, type CommonChartProps } from './ChartBase';
import { fmt, hourlyProfile, hourLabel, type HourPoint } from '../lib/stats';

const W = 720;
const H = 275;

export function HourlyProfileChart(props: CommonChartProps): ReactElement {
  const { rows, category, categoryLabel, exportInfo, sampleN } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const groups = hourlyProfile(rows, category);
  const max = groups.length ? Math.max(...groups.map(g => g.mean)) : 0;
  const layout = buildAxes(W, H, max);
  const x = (hr: number): number => layout.p.left + (hr / 23) * layout.w;
  const y = (mean: number): number => layout.y(mean);

  const series: { type: number; color: string; data: HourPoint[] }[] = [
    { type: 1, color: COLORS.mint, data: groups.filter(g => g.workingday === 1) },
    { type: 0, color: COLORS.violet, data: groups.filter(g => g.workingday === 0) },
  ];

  const hourTicks = [0, 3, 6, 9, 12, 15, 18, 21, 23];
  const description = `当前筛选 n=${fmt(sampleN)} 条小时记录。各小时 / 日类型独立均值 = 合计 ÷ 该组真实记录数；纵轴为${categoryLabel}小时需求。工作日依据 workingday 字段，不等同周一至周五；缺记录小时断线，不补零。`;

  return (
    <ChartCard
      number="02" eyebrow="HOURLY PATTERN" title="24 小时需求曲线"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={groups.length > 0}
      legend={<>
        <span><i className="mint" />工作日</span>
        <span><i className="violet" />非工作日</span>
        <span>缺失小时断线</span>
      </>}
    >
      {groups.length === 0 ? <EmptyChart title="没有小时曲线样本" /> : (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="工作日与非工作日 24 小时均值曲线">
          <title>工作日与非工作日 24 小时均值曲线</title>
          <AxisFrame layout={layout} width={W} yTitle="次 / 记录" />
          {hourTicks.map(h => (
            <text key={`tick-${h}`} x={x(h)} y={H - 17} textAnchor="middle" className="tick-label">
              {String(h).padStart(2, '0')}
            </text>
          ))}
          {series.map(s => (
            <g key={s.type}>
              <path d={linePath(s.data, g => x(g.hr), g => y(g.mean), (p, n) => n.hr - p.hr === 1)}
                fill="none" stroke={s.color} strokeWidth={2.4} />
              {s.data.map(g => (
                <circle key={g.hr} cx={x(g.hr)} cy={y(g.mean)} r={3.3} fill={s.color}>
                  <title>{`${s.type ? '工作日' : '非工作日'} ${hourLabel(g.hr)} · 均值 ${fmt(g.mean, 2)} · n=${g.n}`}</title>
                </circle>
              ))}
            </g>
          ))}
          <text x={W - 20} y={H - 2} textAnchor="end" className="axis-label">小时（0–23）</text>
        </svg>
      )}
    </ChartCard>
  );
}
