/* BikeScope v2 应用外壳。
 * 唯一筛选状态 filters：任何控件变化 → sanitize → 重新计算全部视图；模型区只读取冻结分析，不受筛选影响。 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useBikeData } from './hooks/useBikeData';
import type { Capabilities, Filters } from './lib/api';
import { exportFilteredJson, type ExportInfo } from './lib/export';
import {
  CATEGORY_LABELS, dailySeries, defaultFilters, filterDescription, filterRows, fmt,
  hasWeatherData, peakHour, sanitizeFilters, summarize,
} from './lib/stats';
import { Header } from './components/Header';
import { FilterBar } from './components/FilterBar';
import { KpiCards } from './components/KpiCards';
import { DailyTrendChart } from './components/DailyTrendChart';
import { HourlyProfileChart } from './components/HourlyProfileChart';
import { WeekHourHeatmap } from './components/WeekHourHeatmap';
import { EnvironmentScatter } from './components/EnvironmentScatter';
import { WeatherBars } from './components/WeatherBars';
import { UserComposition } from './components/UserComposition';
import { ModelPanel } from './components/ModelPanel';
import { AgentPanel } from './components/AgentPanel';

const EMPTY_CAPS: Capabilities = {
  hasWeather: false,
  hasUserSplit: false,
  hasStation: false,
  hasHoliday: false,
  timezone: '未提供',
};

export default function App(): ReactElement {
  const {
    health, datasets, datasetId, dataset, rows, analysis, loading, error, reload, selectDataset,
  } = useBikeData();

  const [filters, setFilters] = useState<Filters>(() => defaultFilters());
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 4200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  const extent = dataset?.extent ?? ['', ''];
  const caps = dataset?.capabilities ?? EMPTY_CAPS;
  const meta = datasets.find(d => d.id === datasetId) ?? null;
  const sourceName = meta?.source.name ?? dataset?.source.name ?? '未提供';
  const categoryLabel = CATEGORY_LABELS[filters.category];

  // 数据集切换 / 加载完成后，把筛选规整到新数据集的真实范围与能力。
  useEffect(() => {
    setFilters(prev => sanitizeFilters(prev, extent, caps));
  }, [dataset]);

  // 控件只上报 patch，统一在此规整后重算全部视图。
  const handleFilterChange = (patch: Partial<Filters>): void => {
    setFilters(prev => sanitizeFilters({ ...prev, ...patch }, extent, caps));
  };

  const handleReset = (): void => {
    setFilters(sanitizeFilters({}, extent, caps));
  };

  const handleSelectDataset = useCallback((id: string) => {
    const next = datasets.find(d => d.id === id);
    setFilters(sanitizeFilters({}, next?.extent ?? ['', ''], next?.capabilities ?? EMPTY_CAPS));
    selectDataset(id);
  }, [datasets, selectDataset]);

  // 所有视图由同一份 filters 派生；概览型图表保留其它条件、仅忽略各自要重新选择的维度。
  const filtered = useMemo(() => filterRows(rows, filters), [rows, filters]);
  const contextDaily = useMemo(
    () => filterRows(rows, { ...filters, start: '', end: '' }), [rows, filters]);
  const contextHeatmap = useMemo(
    () => filterRows(rows, { ...filters, weekday: 'all', hourStart: 0, hourEnd: 23 }), [rows, filters]);
  const contextWeather = useMemo(
    () => filterRows(rows, { ...filters, weather: 'all' }), [rows, filters]);

  const summary = useMemo(() => summarize(filtered, filters.category), [filtered, filters.category]);
  const peak = useMemo(() => peakHour(filtered, filters.category), [filtered, filters.category]);
  const weatherCodes = useMemo(
    () => [...new Set(rows.map(r => r.weathersit).filter((v): v is number => v !== null))].sort((a, b) => a - b),
    [rows]);
  const datasetHasWeather = useMemo(() => hasWeatherData(rows), [rows]);

  const sampleN = filtered.length;
  const filterText = filterDescription(filters);

  const makeExportInfo = (key: string, title: string, contextN: number): ExportInfo => ({
    key,
    title,
    caption: `${title}。筛选：${filterText}。当前筛选样本 n=${fmt(sampleN)}；绘图上下文 n=${fmt(contextN)}。`,
    filterText,
    sampleNote: `当前筛选小时记录 n=${fmt(sampleN)}；绘图上下文小时记录 n=${fmt(contextN)}（各组分母详见图形提示与 SVG desc）。`,
    sourceName,
  });

  const common = {
    category: filters.category,
    categoryLabel,
    filters,
    onFilterChange: handleFilterChange,
    sampleN,
  };

  const handleExportJson = () => {
    if (!dataset) {
      notify('数据未就绪，未导出伪造样本。');
      return;
    }
    exportFilteredJson({
      datasetId,
      sourceName,
      filters,
      rows: filtered,
      daily: dailySeries(filtered, filters.category),
      totalRows: rows.length,
      audit: dataset.audit,
    });
    notify('已请求下载当前筛选 JSON。');
  };

  const auditIdentity = summary.identityFailures;

  return (
    <div className="page">
      <a className="skip-link" href="#main">跳到分析内容</a>
      <main id="main">
        <Header
          datasets={datasets} datasetId={datasetId} meta={meta} health={health} loading={loading}
          onSelectDataset={handleSelectDataset} onReload={reload}
        />

        {error ? <div className="error-alert" role="alert">后端请求失败：{error}</div> : null}
        {loading ? <div className="notice info" role="status">正在从后端加载数据集与分析结果…</div> : null}
        {!loading && !dataset ? (
          <div className="notice">数据集尚未就绪。请确认后端服务已启动并提供 /api/datasets；前端不会使用模拟数据填补。</div>
        ) : null}

        <FilterBar
          filters={filters} extent={extent} capabilities={caps} weatherCodes={weatherCodes}
          sampleCount={sampleN} totalCount={rows.length} days={summary.days}
          onChange={handleFilterChange} onReset={handleReset} onExportJson={handleExportJson}
        />

        <KpiCards summary={summary} peak={peak} categoryLabel={categoryLabel} hasUserSplit={caps.hasUserSplit} />

        {dataset && sampleN === 0 ? (
          <div className="notice" role="status">
            <strong>没有符合条件的小时记录。</strong>请扩大筛选范围。概览型联动图仍展示各自标明的绘图上下文，不代表当前筛选有样本；空组不补零。
          </div>
        ) : null}

        <div className="chart-grid" aria-label="联动可视分析">
          <DailyTrendChart
            {...common} rows={contextDaily} contextN={contextDaily.length}
            exportInfo={makeExportInfo('daily', '日需求走势与日期刷选', contextDaily.length)}
          />
          <HourlyProfileChart
            {...common} rows={filtered} contextN={filtered.length}
            exportInfo={makeExportInfo('hourly', '工作日与非工作日 24 小时需求曲线', filtered.length)}
          />
          <WeekHourHeatmap
            {...common} rows={contextHeatmap} contextN={contextHeatmap.length}
            exportInfo={makeExportInfo('heatmap', '星期 × 小时需求热力图', contextHeatmap.length)}
          />
          <EnvironmentScatter
            {...common} rows={filtered} contextN={filtered.length}
            capabilities={caps} datasetHasWeather={datasetHasWeather}
            exportInfo={makeExportInfo('scatter', '气温／湿度与小时需求散点', filtered.length)}
          />
          <WeatherBars
            {...common} rows={contextWeather} contextN={contextWeather.length}
            capabilities={caps} datasetHasWeather={datasetHasWeather} weatherCodes={weatherCodes}
            exportInfo={makeExportInfo('weather', '天气组小时均值柱图（标签按随包 Readme.txt）', contextWeather.length)}
          />
          <UserComposition
            {...common} rows={filtered} contextN={filtered.length}
            capabilities={caps}
            exportInfo={makeExportInfo('composition', '当前筛选临时与注册用户需求构成', filtered.length)}
          />
        </div>

        <ModelPanel analysis={analysis} sourceName={sourceName} onNotice={notify} />

        <AgentPanel
          datasetId={datasetId} filters={filters} health={health} sourceName={sourceName}
          sampleCount={sampleN} onNotice={notify}
        />

        <section className="card" aria-labelledby="quality-title">
          <div className="card-head">
            <div>
              <p className="eyebrow">09 / PROVENANCE & DATA INTEGRITY</p>
              <h2 id="quality-title">数据口径与来源</h2>
            </div>
            <span className="badge">全量审计 · 当前筛选核验</span>
          </div>
          <p className="method-note">
            一行 hour 是一条小时记录；需求口径（cnt / casual / registered）决定求和字段；均值 = 需求合计 ÷ 该组真实有效记录数 n。
            日总量仅累加已筛选小时；天气量按随包 Readme.txt 的分母换算为摄氏度与百分比展示（temp×41 ℃、hum×100 %，底层仍保留归一化原值），天气名称按该字典的 1—4 标注；天气、用户拆分或站点字段缺失时显示诚实空态，不补 0、不伪造。
            当前筛选 n={fmt(sampleN)} 条小时记录，其中 cnt = casual + registered 的违例 {fmt(auditIdentity)} 条。
            所有图示相关关系均为统计关联，不代表因果。
          </p>
          <details>
            <summary>全量数据审计原始信息（由后端提供，不受筛选影响）</summary>
            <pre>{JSON.stringify(dataset?.audit ?? {}, null, 2)}</pre>
          </details>
        </section>

        <footer className="page-footer">
          <span>BikeScope v2 / 组件化 · 真实样本 · 明确分母</span>
          <span>保留不确定性 · 不补零 · 不编造模型或 LLM 结果</span>
        </footer>
      </main>
      <div className="toast" role="status" hidden={!toast}>{toast}</div>
    </div>
  );
}
