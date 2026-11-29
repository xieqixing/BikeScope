/** Agent facade: builds a privacy-safe context, dispatches to a provider, and guarantees fallback. */
import { sanitizeFilters, rowsToObjects, filterRows, summarize, groupMean } from '../../core/src/index.mjs';
import { ruleAnalyze } from './providers/rule.mjs';
import { deepseekAnalyze, DEFAULT_MODEL, DEFAULT_ENDPOINT } from './providers/deepseek.mjs';
import { TOOL_NAMES } from './tools.mjs';

export function buildContext({ dataset, analysis, filters }) {
  const rows = rowsToObjects(dataset.hour);
  const capabilities = dataset.audit?.capabilities || dataset.capabilities || {};
  const extent = dataset.audit?.extent || dataset.extent || ['', ''];
  const safeFilters = sanitizeFilters(filters, extent, capabilities);
  const filtered = filterRows(rows, safeFilters);
  const summary = summarize(filtered, 'cnt');
  const hourly = groupMean(filtered, ['hr'], 'cnt').sort((a, b) => b.mean - a.mean).slice(0, 3)
    .map(g => ({ hour: Number(g.hr), mean: Number(g.mean.toFixed(3)), n: g.n }));
  const dayType = groupMean(filtered, ['workingday'], 'cnt')
    .map(g => ({ workingday: Number(g.workingday), mean: Number(g.mean.toFixed(3)), n: g.n }));
  const audit = dataset.audit || {};
  // Only aggregates leave the process. No raw rows, no station ids, no personal data.
  const compact = {
    datasetId: dataset.id,
    label: dataset.label,
    extent,
    capabilities: {
      hasWeather: !!capabilities.hasWeather,
      hasUserSplit: !!capabilities.hasUserSplit,
      hasHoliday: !!capabilities.hasHoliday,
      timezone: capabilities.timezone
    },
    filters: safeFilters,
    sampleN: filtered.length,
    summary: {
      n: summary.n, total: summary.total,
      mean: summary.mean === null ? null : Number(summary.mean.toFixed(3)),
      days: summary.days
    },
    topHours: hourly,
    dayType,
    audit: {
      hourRows: audit.hourRows, missingSlots: audit.missingSlots,
      duplicateKeys: audit.duplicateKeys, reconciliationMismatchDays: audit.reconciliationMismatchDays
    },
    frozenModelCount: analysis?.experiment?.metrics?.length || 0,
    allowedTools: TOOL_NAMES
  };
  return { rows, filters: safeFilters, filteredN: filtered.length, audit, analysis, capabilities, compact };
}

function safeError(error) {
  const message = String(error?.message || error || '未知错误');
  if (/key/i.test(message) && /config|missing|未配置/i.test(message)) return '未配置 DEEPSEEK_API_KEY';
  if (/abort|timeout|超时/i.test(message)) return 'DeepSeek 请求超时';
  if (/HTTP (\d+)/.test(message)) return 'DeepSeek ' + message.match(/HTTP (\d+)/)[1];
  if (/解析|JSON/i.test(message)) return 'DeepSeek 输出结构校验失败';
  return 'DeepSeek 调用失败（详情不回传前端）';
}

export async function runAgent({ provider = 'rule', query, filters, dataset, analysis, config = {} }) {
  const ctx = buildContext({ dataset, analysis, filters });
  if (provider === 'deepseek') {
    try {
      return await deepseekAnalyze({ query, ctx, config });
    } catch (error) {
      const fallback = ruleAnalyze(ctx, query);
      const reason = safeError(error);
      // `error` is the field the frontend displays; `fallbackReason` is the structured record.
      return { ...fallback, usedFallback: true, fallbackReason: reason, error: reason };
    }
  }
  return ruleAnalyze(ctx, query);
}

export function agentStatus(config = {}) {
  const configured = !!config.apiKey;
  return {
    providers: ['rule', 'deepseek'],
    defaultProvider: 'rule',
    deepseek: {
      configured,
      model: config.model || DEFAULT_MODEL,
      endpoint: config.endpoint || DEFAULT_ENDPOINT,
      keySource: 'DEEPSEEK_API_KEY（服务端环境变量或根目录 .env；仅在服务端读取）',
      privacy: '只发送聚合统计与来源元信息；不发送原始行程、站点标识或个人信息',
      tools: TOOL_NAMES,
      fallback: '无密钥、超时、限流或输出校验失败时自动回退到离线规则智能体，并在结果中标记 usedFallback'
    }
  };
}

export { ruleAnalyze, deepseekAnalyze, TOOL_NAMES };
