/* 当前筛选的关键指标：每个数值都写明分母 n；空样本不补零。 */

import type { ReactElement } from 'react';
import type { KpiSummary } from '../lib/stats';
import { fmt, hourLabel, pct } from '../lib/stats';

export interface KpiCardsProps {
  summary: KpiSummary;
  peak: { hr: number; mean: number; n: number } | null;
  categoryLabel: string;
  hasUserSplit: boolean;
}

interface Card {
  label: string;
  value: string;
  unit?: string;
  note: string;
}

export function KpiCards({ summary, peak, categoryLabel, hasUserSplit }: KpiCardsProps): ReactElement {
  const cards: Card[] = [
    {
      label: `${categoryLabel} · 需求合计`,
      value: summary.n ? fmt(summary.total) : '—',
      unit: '次',
      note: `Σ 需求 · n=${fmt(summary.n)} 条有效记录（筛选共 ${fmt(summary.totalRows)} 行）`,
    },
    {
      label: '实际样本 · 小时均值',
      value: fmt(summary.mean, 1),
      unit: '次 / 记录',
      note: summary.n
        ? `${fmt(summary.total)} ÷ ${fmt(summary.n)}，缺失值不补 0`
        : '分母为 0，均值不可定义',
    },
    {
      label: '观察到的高峰小时',
      value: peak ? hourLabel(peak.hr) : '—',
      note: peak
        ? `该小时均值 ${fmt(peak.mean, 1)}，n=${fmt(peak.n)} 条真实记录`
        : '没有可用小时记录',
    },
    {
      label: '注册用户 · 构成占比',
      value: hasUserSplit && summary.n ? pct(summary.registeredShare) : '—',
      note: hasUserSplit
        ? 'registered / (casual + registered) · 同一筛选记录'
        : '该数据集不含用户拆分字段，占比不可定义',
    },
  ];

  return (
    <section className="kpi-grid" aria-label="当前筛选关键指标">
      {cards.map(card => (
        <article className="kpi" key={card.label}>
          <div className="kpi-label">{card.label}</div>
          <div className="kpi-value">
            {card.value}{card.unit ? <small>{card.unit}</small> : null}
          </div>
          <p className="kpi-note">{card.note}</p>
        </article>
      ))}
    </section>
  );
}
