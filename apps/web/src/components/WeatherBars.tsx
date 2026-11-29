/* 图 05：天气组小时均值柱图。编码按 Readme.txt 标注为可读天气名称；
 * 缺失天气组明确标注「无记录」，不补零；点击联动天气筛选。 */

import { useRef, type ReactElement, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Capabilities } from '../lib/api';
import { weatherTag, DICTIONARY_SOURCE } from '../lib/dictionary';
import { AxisFrame, ChartCard, COLORS, EmptyChart, buildAxes, type CommonChartProps } from './ChartBase';
import { fmt, weatherBars } from '../lib/stats';

const W = 720;
const H = 285;

export interface WeatherBarsProps extends CommonChartProps {
  capabilities: Capabilities;
  datasetHasWeather: boolean;
  /** 天气编码值域从全量真实记录推断。 */
  weatherCodes: number[];
}

export function WeatherBars(props: WeatherBarsProps): ReactElement {
  const { rows, category, categoryLabel, filters, onFilterChange, exportInfo, contextN, capabilities, datasetHasWeather, weatherCodes } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const groups = weatherBars(rows, category);
  const max = groups.length ? Math.max(...groups.map(g => g.mean)) : 0;
  const layout = buildAxes(W, H, max, { bottom: 52 });
  const band = layout.w / Math.max(1, weatherCodes.length);

  // 「不含天气字段」以能力声明 / 全量天气值为准；仅加载中不误报。
  const datasetMissing = !capabilities.hasWeather || (!datasetHasWeather && rows.length > 0);
  const noComparable = weatherCodes.length === 0 || groups.length === 0;
  const selectWeather = (code: number): void => {
    onFilterChange({ weather: filters.weather === String(code) ? 'all' : String(code) });
  };
  const onBarKeyDown = (event: ReactKeyboardEvent<SVGRectElement>, code: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectWeather(code);
    }
  };

  let empty: ReactElement | null = null;
  if (datasetMissing) {
    empty = <EmptyChart title="该数据集不含天气字段" note="不伪造 0 值，也不生成替代柱形。" />;
  } else if (noComparable) {
    empty = <EmptyChart title="没有天气比较上下文" note="当前上下文没有可分组的天气记录，不补零、不画零值柱。" />;
  }

  const description = `绘图上下文 n=${fmt(contextN)} 条小时记录；保留其他条件，仅忽略天气筛选，以便重新选择。柱高 = 该天气组${categoryLabel}小时均值，分母为各组真实 n；标签采用${DICTIONARY_SOURCE}，样本量不同，未控制混杂因素。`;

  return (
    <ChartCard
      number="05" eyebrow="WEATHER COMPARISON" title="天气组需求比较"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={!empty && groups.length > 0}
      footer={<span>点击柱 / Enter 联动天气。标签采用{DICTIONARY_SOURCE}（1 晴／少云、2 雾／多云、3 小雨／小雪、4 大雨／冰雪雾）；编码按数据保存，无记录组不参与分母。</span>}
    >
      {empty ?? (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="天气组小时均值柱图，点击联动天气筛选">
          <title>天气组小时均值柱图，点击联动天气</title>
          <AxisFrame layout={layout} width={W} yTitle="次 / 记录" />
          {weatherCodes.map((code, i) => {
            const g = groups.find(item => item.weathersit === code);
            const cx = layout.p.left + (i + 0.5) * band;
            const active = filters.weather === 'all' || Number(filters.weather) === code;
            const selectedExplicit = filters.weather === String(code);
            const tag = weatherTag(code);
            const label = g
              ? `${tag} · 合计 ${fmt(g.sum)} · 均值 ${fmt(g.mean, 2)} · n=${g.n}`
              : `${tag} · 无记录`;
            const yTop = g ? layout.y(g.mean) : layout.p.top + layout.h;
            const barHeight = Math.max(2, layout.p.top + layout.h - yTop);
            return (
              <g key={code}>
                <text x={cx} y={H - 25} textAnchor="middle" className="tick-label">{tag}</text>
                <text x={cx} y={H - 8} textAnchor="middle" className="tick-label">
                  {g ? `n=${fmt(g.n)}` : 'n=0 · 无记录'}
                </text>
                {g ? (
                  <>
                    <rect x={cx - band * 0.24} y={yTop} width={band * 0.48} height={barHeight} rx={4}
                      fill={i % 2 ? COLORS.mint : COLORS.violet}
                      opacity={active ? 0.8 : 0.27}
                      stroke={selectedExplicit ? COLORS.gold : 'none'} strokeWidth={2}
                      className="svg-action" role="button" tabIndex={0}
                      aria-label={`${label}；点击联动天气筛选`}
                      onClick={() => selectWeather(code)}
                      onKeyDown={event => onBarKeyDown(event, code)}>
                      <title>{label}</title>
                    </rect>
                    <text x={cx} y={yTop - 9} textAnchor="middle" className="tick-label">{fmt(g.mean, 1)}</text>
                  </>
                ) : (
                  <text x={cx} y={layout.p.top + layout.h - 10} textAnchor="middle" className="tick-label">—</text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </ChartCard>
  );
}
