/* 探索条件：日期、日类型、天气、星期、小时区间、用户类别、重置、chips 与样本量。
 * 所有控件只上报 patch，由 App 统一 sanitize 后重算全部视图。 */

import type { ReactElement } from 'react';
import type { Capabilities, Filters } from '../lib/api';
import { CATEGORY_LABELS, WEEKDAYS, fmt, hourLabel } from '../lib/stats';
import { weatherTag } from '../lib/dictionary';

export interface FilterBarProps {
  filters: Filters;
  extent: [string, string];
  capabilities: Capabilities;
  /** 天气编码值域从当前数据集真实记录推断，不在前端写死。 */
  weatherCodes: number[];
  sampleCount: number;
  totalCount: number;
  days: number;
  onChange: (patch: Partial<Filters>) => void;
  onReset: () => void;
  onExportJson: () => void;
}

interface Chip {
  label: string;
  clear?: () => void;
}

export function FilterBar({
  filters, extent, capabilities, weatherCodes, sampleCount, totalCount, days,
  onChange, onReset, onExportJson,
}: FilterBarProps): ReactElement {
  const chips: Chip[] = [
    { label: `${filters.start || '不限'} → ${filters.end || '不限'}`, clear: () => onChange({ start: extent[0], end: extent[1] }) },
  ];
  if (filters.workingday !== 'all') {
    chips.push({ label: filters.workingday === '1' ? '工作日' : '非工作日', clear: () => onChange({ workingday: 'all' }) });
  }
  if (filters.weather !== 'all') {
    chips.push({ label: `天气 ${filters.weather}`, clear: () => onChange({ weather: 'all' }) });
  }
  if (filters.weekday !== 'all') {
    chips.push({ label: WEEKDAYS[Number(filters.weekday)], clear: () => onChange({ weekday: 'all' }) });
  }
  if (filters.hourStart !== 0 || filters.hourEnd !== 23) {
    chips.push({ label: `${hourLabel(filters.hourStart)}–${hourLabel(filters.hourEnd)}`, clear: () => onChange({ hourStart: 0, hourEnd: 23 }) });
  }
  if (filters.category !== 'cnt') {
    chips.push({ label: CATEGORY_LABELS[filters.category], clear: () => onChange({ category: 'cnt' }) });
  } else {
    chips.push({ label: '全部用户 · cnt' });
  }

  return (
    <section className="filter-panel" aria-labelledby="filter-title">
      <div className="section-heading">
        <h2 id="filter-title">探索条件</h2>
        <div className="button-group">
          <button type="button" className="ghost" onClick={onReset}>重置全部</button>
          <button type="button" className="accent" onClick={onExportJson} disabled={sampleCount === 0}>
            下载筛选 JSON
          </button>
        </div>
      </div>

      <form className="filters" onSubmit={event => event.preventDefault()}>
        <label>
          开始日期
          <input type="date" value={filters.start} min={extent[0] || undefined} max={extent[1] || undefined}
            onChange={event => onChange({ start: event.target.value })} />
        </label>
        <label>
          结束日期
          <input type="date" value={filters.end} min={extent[0] || undefined} max={extent[1] || undefined}
            onChange={event => onChange({ end: event.target.value })} />
        </label>
        <label>
          日类型
          <select value={filters.workingday} onChange={event => onChange({ workingday: event.target.value as Filters['workingday'] })}>
            <option value="all">全部日期</option>
            <option value="1">工作日</option>
            <option value="0">非工作日</option>
          </select>
        </label>
        <label>
          天气（随包 Readme.txt）
          <select value={filters.weather} disabled={!capabilities.hasWeather}
            onChange={event => onChange({ weather: event.target.value })}>
            <option value="all">全部天气</option>
            {weatherCodes.map(code => <option key={code} value={String(code)}>{weatherTag(code)}</option>)}
          </select>
          {!capabilities.hasWeather ? <span className="field-hint">该数据集不含天气字段</span> : null}
        </label>
        <label>
          需求口径
          <select value={filters.category} disabled={!capabilities.hasUserSplit}
            onChange={event => onChange({ category: event.target.value as Filters['category'] })}>
            <option value="cnt">全部用户</option>
            {capabilities.hasUserSplit ? <option value="casual">临时用户</option> : null}
            {capabilities.hasUserSplit ? <option value="registered">注册用户</option> : null}
          </select>
          {!capabilities.hasUserSplit ? <span className="field-hint">该数据集不含用户拆分字段</span> : null}
        </label>
        <label>
          星期
          <select value={filters.weekday} onChange={event => onChange({ weekday: event.target.value })}>
            <option value="all">全部星期</option>
            {WEEKDAYS.map((name, index) => <option key={name} value={String(index)}>{name}</option>)}
          </select>
        </label>

        <fieldset className="hour-filter">
          <legend>小时区间 <output>{String(filters.hourStart).padStart(2, '0')}–{String(filters.hourEnd).padStart(2, '0')} 时</output></legend>
          <div>
            <label>
              <span>起点</span>
              <input type="range" min="0" max="23" value={filters.hourStart}
                onChange={event => onChange({ hourStart: Number(event.target.value) })} />
            </label>
            <label>
              <span>终点</span>
              <input type="range" min="0" max="23" value={filters.hourEnd}
                onChange={event => onChange({ hourEnd: Number(event.target.value) })} />
            </label>
          </div>
        </fieldset>
      </form>

      <div className="filter-summary">
        <div className="chips" aria-label="当前筛选条件">
          {chips.map((chip, index) => chip.clear ? (
            <button key={`${chip.label}-${index}`} type="button" className="chip"
              aria-label={`清除条件：${chip.label}`} onClick={chip.clear}>
              {chip.label} ×
            </button>
          ) : (
            <span key={`${chip.label}-${index}`} className="chip static">{chip.label}</span>
          ))}
        </div>
        <p id="sample-count" aria-live="polite">
          {fmt(sampleCount)} / {fmt(totalCount)} 条小时记录 · {fmt(days)} 个观测日
        </p>
      </div>
    </section>
  );
}
