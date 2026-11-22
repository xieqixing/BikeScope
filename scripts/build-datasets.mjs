#!/usr/bin/env node
/** Build the UCI v2 dataset and (re)validate every processed dataset. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromUciV1, auditDataset, datasetMeta } from '../packages/core/src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PROCESSED = path.join(ROOT, 'data', 'processed');
const V1_DATA = path.join(ROOT, 'web', 'dataset.js');
await fs.mkdir(PROCESSED, { recursive: true });

const report = { uci: null, datasets: [], warnings: [] };

const v1SourceAvailable = await fs.stat(V1_DATA).then(() => true, () => false);
if (!v1SourceAvailable) {
  report.warnings.push('web/dataset.js 不存在：UCI 对照集已固化为 data/processed/uci-2011-2012.json，跳过重建。如需从源数据重建，请先从 main 分支恢复 web/dataset.js。');
} else {
  try {
    const { dataset } = fromUciV1(V1_DATA);
    await fs.writeFile(path.join(PROCESSED, 'uci-2011-2012.json'), JSON.stringify(dataset), 'utf8');
    report.uci = { id: dataset.id, hours: dataset.hour.rows.length, days: dataset.day.rows.length, blocking: dataset.audit.blocking };
  } catch (error) {
    report.warnings.push('UCI v1 转换失败：' + error.message);
  }
}

const files = (await fs.readdir(PROCESSED)).filter(f => f.endsWith('.json') && f !== 'catalog.json').sort();
for (const file of files) {
  const dataset = JSON.parse(await fs.readFile(path.join(PROCESSED, file), 'utf8'));
  const audit = auditDataset(dataset);
  dataset.audit = audit;
  await fs.writeFile(path.join(PROCESSED, file), JSON.stringify(dataset), 'utf8');
  const id = dataset.id || file.replace(/\.json$/, '');
  report.datasets.push({ file, ...datasetMeta(dataset, id, dataset.label || id, audit), auditOk: audit.ok, blocking: audit.blocking });
  if (!audit.ok) report.warnings.push(`${file} 审计阻断：${audit.blocking.join('；')}`);
}
await fs.writeFile(path.join(PROCESSED, 'catalog.json'), JSON.stringify({
  schemaVersion: 'bikescope.catalog.v1',
  generatedAt: new Date().toISOString(),
  datasets: report.datasets.map(d => ({ id: d.id, label: d.label, extent: d.extent, hourRows: d.hourRows, dayRows: d.dayRows, capabilities: d.capabilities, source: d.source, auditOk: d.auditOk }))
}, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report, null, 2));
