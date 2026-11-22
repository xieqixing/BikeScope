/* 图 06：当前筛选的临时 / 注册用户需求构成。始终比较同一批记录，不因需求口径隐藏另一类。 */

import { useRef, type ReactElement } from 'react';
import type { Capabilities, Category } from '../lib/api';
import { ChartCard, COLORS, EmptyChart, type CommonChartProps } from './ChartBase';
import { CATEGORY_LABELS, fmt, hasUserSplitData, pct, userComposition } from '../lib/stats';

const W = 680;
const H = 190;

export interface UserCompositionProps extends CommonChartProps {
  capabilities: Capabilities;
}

export function UserComposition(props: UserCompositionProps): ReactElement {
  const { rows, onFilterChange, exportInfo, capabilities } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const composition = userComposition(rows);

  const datasetMissing = !capabilities.hasUserSplit;
  const rowsMissing = !datasetMissing && !hasUserSplitData(rows);
  let empty: ReactElement | null = null;
  if (datasetMissing) {
    empty = <EmptyChart title="该数据集不含用户拆分字段" note="构成占比不可定义，不补零、不推测。" />;
  } else if (rowsMissing) {
    empty = <EmptyChart title="当前筛选下没有用户拆分记录" note="空组不补零，可放宽筛选范围。" />;
  } else if (!composition) {
    empty = <EmptyChart title="需求为 0，构成占比不可定义" note="分母为 0，不生成占比。" />;
  }

  const total = composition?.total ?? 0;
  const n = composition?.n ?? 0;
  const ratio = composition ? composition.casual / total : 0;
  const x = 20, y = 69, w = W - 40;

  const description = `当前 n=${fmt(n)} 条同时含 casual 与 registered 的记录；构成分母=${fmt(total)} 次需求，不是人数或独立用户数。占比 = 类别需求合计 ÷ (casual + registered)，不因需求口径隐藏另一类。`;

  const categoryButtons: Category[] = ['casual', 'registered', 'cnt'];

  return (
    <ChartCard
      number="06" eyebrow="USER COMPOSITION" title="用户构成"
      description={description}
      svgRef={svgRef} exportInfo={exportInfo} exportReady={!empty && composition !== null}
      className="full-width"
      footer={<>
        <span>点击图例或下方按钮切换需求口径；构成条本身始终显示两类的真实合计。</span>
        <span className="button-group">
          {categoryButtons.map(c => (
            <button key={c} type="button" className="ghost" onClick={() => onFilterChange({ category: c })}>
              {CATEGORY_LABELS[c]}
            </button>
          ))}
        </span>
      </>}
    >
      {empty ?? (
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="当前筛选临时与注册用户需求构成">
          <title>当前筛选临时与注册用户需求构成</title>
          <text x={x} y={29} textAnchor="start" className="axis-title">同一批记录中的需求构成</text>
          <rect x={x} y={y} width={w * ratio} height={38} rx={2} fill={COLORS.violet}
            className="svg-action" role="button" tabIndex={0}
            aria-label={`临时用户 ${pct(ratio)}，点击切换需求口径`}
            onClick={() => onFilterChange({ category: 'casual' })}>
            <title>{`临时用户 · ${fmt(composition?.casual ?? 0)} 次 · ${pct(ratio)}`}</title>
          </rect>
          <rect x={x + w * ratio} y={y} width={w * (1 - ratio)} height={38} rx={2} fill={COLORS.mint}
            className="svg-action" role="button" tabIndex={0}
            aria-label={`注册用户 ${pct(1 - ratio)}，点击切换需求口径`}
            onClick={() => onFilterChange({ category: 'registered' })}>
            <title>{`注册用户 · ${fmt(composition?.registered ?? 0)} 次 · ${pct(1 - ratio)}`}</title>
          </rect>
          <text x={x} y={141} textAnchor="start" className="tick-label" fill={COLORS.violet}>
            临时用户 {pct(ratio)} · {fmt(composition?.casual ?? 0)} 次
          </text>
          <text x={W - 20} y={141} textAnchor="end" className="tick-label" fill={COLORS.mint}>
            注册用户 {pct(1 - ratio)} · {fmt(composition?.registered ?? 0)} 次
          </text>
          <text x={x} y={169} textAnchor="start" className="axis-label">
            占比 = 类别需求合计 / (casual + registered)；分母 n={fmt(n)} 条记录
          </text>
        </svg>
      )}
    </ChartCard>
  );
}
