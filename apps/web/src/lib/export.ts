/* 导出：当前筛选 JSON 与 SVG 图表。
 * 导出内容必须携带筛选描述、样本量说明、分母口径与「统计关联不代表因果」声明。 */

import type { Filters, HourRow } from './api';
import { filterDescription, type DailyPoint } from './stats';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface ExportInfo {
  key: string;
  title: string;
  caption: string;
  filterText: string;
  sampleNote: string;
  sourceName: string;
  /** 冻结实验图不受筛选影响，导出说明会相应改写。 */
  frozen?: boolean;
}

export interface FilteredExportPayload {
  datasetId: string;
  sourceName: string;
  filters: Filters;
  rows: HourRow[];
  daily: DailyPoint[];
  totalRows: number;
  audit: unknown;
}

function triggerDownload(filename: string, content: BlobPart, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  // 前置 BOM，便于 Windows 记事本正确识别中文。
  triggerDownload(filename, '\ufeff' + text, mime);
}

export function exportFilteredJson(p: FilteredExportPayload): void {
  const payload = {
    application: 'BikeScope v2',
    generatedAt: new Date().toISOString(),
    datasetId: p.datasetId,
    source: p.sourceName,
    filters: p.filters,
    filterDescription: filterDescription(p.filters),
    sample: {
      filteredHourRows: p.rows.length,
      totalHourRows: p.totalRows,
      note: '仅包含当前筛选的 hour 记录；空组不补零，均值按各视图真实样本 n 计算。',
    },
    hour: {
      fields: ['dteday', 'hr', 'weekday', 'workingday', 'cnt', 'casual', 'registered', 'temp', 'atemp', 'hum', 'windspeed', 'weathersit', 'holiday'],
      records: p.rows,
    },
    dailyAggregate: p.daily.map(d => ({ date: d.date, demandSum: d.sum, n: d.n })),
    audit: p.audit,
    dictionary: {
      adopted: 'UCI Bike Sharing 随包 Readme.txt（未采用 UCI 数据集网页的 (t−t_min)/(t_max−t_min) 公式）',
      season: { 1: '春季', 2: '夏季', 3: '秋季', 4: '冬季' },
      weathersit: { 1: '晴／少云', 2: '雾／多云', 3: '小雨／小雪', 4: '大雨／冰雪雾' },
      displayUnits: 'temp×41 ℃；atemp×50 ℃；hum×100 %；windspeed×67 km/h',
      note: '导出文件保留原始归一化值；换算仅用于图表展示。'
    },
    note: '统计关联不代表因果；不补零、不重训模型、不编造缺失字段；天气标签与展示单位采用随包 Readme.txt。',
  };
  triggerDownload(
    'BikeScope-筛选数据.json',
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8',
  );
}

function addText(
  parent: Element,
  x: number,
  y: number,
  content: string,
  size: number,
  fill: string,
  anchor: string,
): void {
  const node = document.createElementNS(SVG_NS, 'text');
  node.setAttribute('x', String(x));
  node.setAttribute('y', String(y));
  node.setAttribute('fill', fill);
  node.setAttribute('font-size', String(size));
  node.setAttribute('text-anchor', anchor);
  node.textContent = content;
  parent.appendChild(node);
}

/** 克隆当前 SVG，附加深色底板、标题、筛选描述、样本量说明与因果声明后下载。 */
export function exportChartSvg(svg: SVGSVGElement, info: ExportInfo): void {
  const viewBox = svg.viewBox.baseVal;
  const W = viewBox && viewBox.width > 0 ? viewBox.width : Number(svg.getAttribute('width')) || 900;
  const H = viewBox && viewBox.height > 0 ? viewBox.height : Number(svg.getAttribute('height')) || 320;
  const extra = 168;

  const out = document.createElementNS(SVG_NS, 'svg');
  out.setAttribute('xmlns', SVG_NS);
  out.setAttribute('viewBox', `0 0 ${W} ${H + extra}`);
  out.setAttribute('width', String(W));
  out.setAttribute('height', String(H + extra));

  const style = document.createElementNS(SVG_NS, 'style');
  style.textContent = 'text{font-family:"Segoe UI","Microsoft YaHei",Arial,sans-serif}';
  out.appendChild(style);

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(W));
  bg.setAttribute('height', String(H + extra));
  bg.setAttribute('fill', '#0b1118');
  out.appendChild(bg);

  addText(out, 22, 30, `BikeScope v2 / ${info.title}`, 17, '#edf4f8', 'start');

  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('transform', 'translate(0 52)');
  const clone = svg.cloneNode(true) as SVGSVGElement;
  for (const node of Array.from(clone.childNodes)) {
    if (node.nodeName.toLowerCase() === 'title') continue;
    group.appendChild(node.cloneNode(true));
  }
  out.appendChild(group);

  addText(out, 22, H + 82, info.frozen ? '全局冻结实验，不受当前筛选影响。' : info.filterText, 10, '#a0b2c1', 'start');
  addText(out, 22, H + 104, info.sampleNote, 10, '#a0b2c1', 'start');
  addText(out, 22, H + 126, '统计关联不代表因果；缺失时段不补零，各均值按真实样本 n 计算。', 10, '#f3c97c', 'start');
  addText(out, 22, H + 148, `来源：${info.sourceName} · 图 ${info.key}`, 9, '#a0b2c1', 'start');

  const desc = document.createElementNS(SVG_NS, 'desc');
  desc.textContent = `${info.caption}\n${info.filterText}\n${info.sampleNote}`;
  out.appendChild(desc);

  triggerDownload(
    `BikeScope-${info.key}.svg`,
    new XMLSerializer().serializeToString(out),
    'image/svg+xml;charset=utf-8',
  );
}
