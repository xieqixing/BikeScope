/* 页头：数据源 / 年代切换、许可与能力标签、后端连接状态。 */

import type { ReactElement } from 'react';
import type { DatasetMeta, HealthInfo } from '../lib/api';
import { fmt } from '../lib/stats';

export interface HeaderProps {
  datasets: DatasetMeta[];
  datasetId: string;
  meta: DatasetMeta | null;
  health: HealthInfo | null;
  loading: boolean;
  onSelectDataset: (id: string) => void;
  onReload: () => void;
}

/** 仅允许 http/https 外链，避免把来源字段当作可执行 URL。 */
function safeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function Header({
  datasets, datasetId, meta, health, loading, onSelectDataset, onReload,
}: HeaderProps): ReactElement {
  const caps = meta?.capabilities;
  const src = meta?.source;
  const link = src ? safeUrl(src.url) : null;
  const capabilityTags: { label: string; on: boolean }[] = caps ? [
    { label: '天气字段', on: caps.hasWeather },
    { label: '用户拆分', on: caps.hasUserSplit },
    { label: '站点字段', on: caps.hasStation },
    { label: '节假日字段', on: caps.hasHoliday },
  ] : [];

  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">VISUAL ANALYTICS / 组件化可视分析</p>
          <h1>BikeScope v2<span>共享单车需求观察台</span></h1>
        </div>
        <div className="topbar-meta">
          <span className="badge">观察性数据 · 非因果</span>
          <span className="status" role="status">
            {loading
              ? '正在加载后端数据…'
              : meta
                ? `已连接 · ${fmt(meta.hourRows)} 条小时记录`
                : '等待数据'}
          </span>
          <button type="button" className="ghost" onClick={onReload} disabled={loading}>重新加载</button>
        </div>
      </header>

      <section className="source-bar" aria-label="数据源与能力信息">
        <label>
          数据源 / 年代
          <select
            value={datasetId}
            onChange={event => onSelectDataset(event.target.value)}
            disabled={datasets.length === 0}
          >
            {datasets.length === 0
              ? <option value="">暂无可用数据集</option>
              : datasets.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>

        <div className="source-meta">
          <span className="tag">许可：{src?.license || '未提供'}</span>
          <span className="tag">时区：{caps?.timezone || '未提供'}</span>
          <span className="tag">覆盖期间：{meta?.extent[0] || '—'} → {meta?.extent[1] || '—'}</span>
          {capabilityTags.map(t => (
            <span key={t.label} className={`tag ${t.on ? 'on' : ''}`}>
              {t.label}：{t.on ? '有' : '无'}
            </span>
          ))}
          {health ? (
            <span className={`tag ${health.deepseekConfigured ? 'on' : ''}`}>
              DeepSeek：{health.deepseekConfigured ? '已配置' : '未配置（将回退到离线规则智能体）'}
            </span>
          ) : null}
        </div>

        <p className="source-note">
          来源：{src?.name || '未提供'}
          {link ? <> · <a href={link} target="_blank" rel="noopener noreferrer">{link}</a></> : null}
          {src?.note ? <> · {src.note}</> : null}
          。所有数值由后端数据集提供，前端不内置任何年份或记录数。
        </p>
      </section>
    </>
  );
}
