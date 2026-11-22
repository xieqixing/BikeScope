/** Year-agnostic chronological splits. All boundaries are derived from the data extent. */
import { dateAdd, dateDiff, isValidDate } from './schema.mjs';

export const MIN_SPAN_DAYS = 45;

/**
 * Split a date extent into contiguous train/val/test windows by ratio.
 * Ratios default to 60/20/20 and are rounded to whole calendar days.
 */
export function inferSplits(extent, ratios = [0.6, 0.2, 0.2]) {
  if (!Array.isArray(extent) || extent.length !== 2 || !extent.every(isValidDate)) {
    throw new Error('需要有效的 [start,end] 日期范围');
  }
  if (Math.abs(ratios.reduce((s, x) => s + x, 0) - 1) > 1e-9) throw new Error('划分比例之和必须为 1');
  const span = dateDiff(extent[0], extent[1]) + 1;
  if (span < MIN_SPAN_DAYS) {
    throw new Error('数据跨度 ' + span + ' 天，少于 ' + MIN_SPAN_DAYS + ' 天，拒绝训练');
  }
  const n0 = Math.max(1, Math.round(span * ratios[0]));
  const n1 = Math.max(1, Math.round(span * ratios[1]));
  const trainEnd = dateAdd(extent[0], n0 - 1);
  const valStart = dateAdd(extent[0], n0);
  const valEnd = dateAdd(extent[0], n0 + n1 - 1);
  const testStart = dateAdd(extent[0], n0 + n1);
  const splits = {
    train: [extent[0], trainEnd],
    val: [valStart, valEnd],
    test: [testStart, extent[1]]
  };
  if (splits.test[0] > splits.test[1]) throw new Error('测试区间为空，请调整比例');
  return { ...splits, spanDays: span, ratios, policy: '按数据实际跨度比例划分；无硬编码年份；每段均为连续自然日' };
}

export function splitRows(rows, splits) {
  const out = {
    train: rows.filter(r => r.dteday >= splits.train[0] && r.dteday <= splits.train[1]),
    val: rows.filter(r => r.dteday >= splits.val[0] && r.dteday <= splits.val[1]),
    test: rows.filter(r => r.dteday >= splits.test[0] && r.dteday <= splits.test[1])
  };
  const total = out.train.length + out.val.length + out.test.length;
  if (total !== rows.length) throw new Error('存在划分区间之外的记录');
  if (Object.values(out).some(a => !a.length)) throw new Error('存在空的训练/验证/测试区间');
  return out;
}

export function splitSummary(splits, bySplit) {
  return Object.fromEntries(Object.keys(bySplit).map(k => [k, {
    requestedStart: splits[k][0],
    requestedEnd: splits[k][1],
    n: bySplit[k].length,
    observedDays: new Set(bySplit[k].map(r => r.dteday)).size
  }]));
}
