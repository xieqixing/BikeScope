#!/usr/bin/env node
/** Analyse every processed dataset and write results + SVG figures. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDataset } from './engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PROCESSED = path.join(ROOT, 'data', 'processed');
const RESULTS = path.join(ROOT, 'v2-results');
const FIGURES = path.join(RESULTS, 'figures');
await fs.mkdir(FIGURES, { recursive: true });

const files = (await fs.readdir(PROCESSED)).filter(f => f.endsWith('.json') && f !== 'catalog.json').sort();
const summary = [];
for (const file of files) {
  const dataset = JSON.parse(await fs.readFile(path.join(PROCESSED, file), 'utf8'));
  let result;
  try {
    result = analyzeDataset(dataset);
  } catch (error) {
    result = { schemaVersion: 'bikescope.analysis.v2', status: 'error', dataset: { id: dataset.id, label: dataset.label }, error: error.message, figures: [] };
  }
  const rawFigures = result.figures || [];
  const figureFiles = [];
  if (result.status === 'complete') {
    // Rebuild figure source strings only for writing; they are deterministic.
    const { buildFigures } = await import('./engine.mjs');
    const graphics = buildFigures(result.eda, result.experiment, result.dataset);
    for (const [name, svg] of Object.entries(graphics)) {
      const target = path.join(FIGURES, `${dataset.id}-${name}`);
      await fs.writeFile(target, svg, 'utf8');
      figureFiles.push(`v2-results/figures/${dataset.id}-${name}`);
    }
  }
  result.figures = figureFiles.length ? figureFiles : rawFigures;
  await fs.writeFile(path.join(RESULTS, `${dataset.id}.analysis.json`), JSON.stringify(result), 'utf8');
  summary.push({
    id: dataset.id, label: dataset.label, status: result.status,
    extent: result.audit?.extent, hourRows: result.audit?.hourRows,
    missingSlots: result.audit?.missingSlots, auditOk: result.audit?.ok,
    hasWeather: result.capabilities?.hasWeather,
    split: result.experiment?.split || null,
    metrics: result.experiment?.metrics.map(m => ({ id: m.id, MAE: m.MAE, RMSE: m.RMSE, R2: m.R2, n: m.n })) || [],
    comparison: result.experiment?.comparison || null,
    figures: figureFiles.length, error: result.error || null
  });
  console.log(`${dataset.id}: ${result.status} | hours=${result.audit?.hourRows} | figures=${figureFiles.length}`);
}
await fs.writeFile(path.join(RESULTS, 'summary.json'), JSON.stringify({
  schemaVersion: 'bikescope.v2-summary.v1', generatedAt: new Date().toISOString(), datasets: summary
}, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ datasets: summary.length, output: 'v2-results/' }, null, 2));
