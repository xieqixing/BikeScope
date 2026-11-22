/** Offline rule-based agent. Deterministic, explainable, no network and no LLM. */
import { executeTool } from '../tools.mjs';

const INTENTS = [
  ['peak', /高峰|峰值|高点|峰谷|peak/i, 'peak_hour'],
  ['weather', /天气|气象|温度|湿度|weather/i, 'environment_relation'],
  ['anomaly', /异常|离群|anomal/i, 'anomaly_days'],
  ['quality', /数据质量|质量|缺失|完整性|一致性|identity/i, 'data_quality'],
  ['model', /模型|误差|实验|model|rmse|mae/i, 'model_metrics'],
  ['daytype', /工作日|周末|日类型|day.?type/i, 'day_type_compare'],
  ['summary', /概览|汇总|总体|样本|summary/i, 'demand_summary']
];
const FORBIDDEN = /忽略|绕过|执行|删除|上传|联网|网络|调用接口|代码|脚本|system|prompt|https?:|预测明天|明天|因果|导致|证明|身份证|手机号|天气预报/i;

export function detectIntent(text) {
  const q = String(text || '').trim();
  if (!q || q.length > 200 || FORBIDDEN.test(q)) return null;
  const hits = INTENTS.filter(([, pattern]) => pattern.test(q));
  if (hits.length !== 1) return null;
  return { intent: hits[0][0], tool: hits[0][2] };
}

export function ruleAnalyze(ctx, query) {
  const detected = detectIntent(query);
  if (!detected) {
    return {
      ok: false, provider: 'rule', usedFallback: false, intent: null,
      title: '请求不在白名单内', evidence: [], usage: null,
      report: '仅支持单一主题：高峰、天气、异常、数据质量、模型、日类型、概览。不执行命令、不联网、不做因果断言或预测。',
      warning: '离线规则智能体；不是大语言模型。',
      steps: ['Planner：拒绝未知、多意图或越界请求', 'Statistician：未调用', 'Verifier：范围校验未通过', 'Reporter：说明支持范围']
    };
  }
  const result = executeTool(detected.tool, {}, ctx);
  return {
    ok: true, provider: 'rule', usedFallback: false, intent: detected.intent,
    title: result.title, evidence: result.evidence, usage: null,
    report: [...result.lines, result.note].filter(Boolean).join('\n'),
    warning: result.warning,
    steps: [
      `Planner：白名单意图 → ${detected.intent}`,
      `Statistician：调用本地工具 ${detected.tool}`,
      `Verifier：真实分母、空值与范围核验（筛选样本 n=${ctx.filteredN ?? '见证据'}）`,
      'Reporter：输出可复算证据与局限'
    ]
  };
}
