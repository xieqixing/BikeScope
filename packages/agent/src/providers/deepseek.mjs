/** Real DeepSeek provider. Only the server sees the key; only whitelisted tools can run. */
import { TOOL_NAMES, executeTool } from '../tools.mjs';

export const DEFAULT_ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const DEFAULT_MODEL = 'deepseek-chat';

export class MissingKeyError extends Error {}

function parseJson(text) {
  if (typeof text !== 'string') throw new Error('模型未返回文本内容');
  let cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  // Tolerate a short prefix/suffix around the JSON object, but never invent missing fields.
  if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) {
    const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('模型输出不是 JSON 对象');
    cleaned = cleaned.slice(start, end + 1);
  }
  return JSON.parse(cleaned);
}

const ALLOWED_CATEGORIES = ['cnt', 'casual', 'registered'];

async function callApi(config, messages) {
  const key = config.apiKey;
  if (!key) throw new MissingKeyError('未配置 DEEPSEEK_API_KEY');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs || 20000);
  try {
    const response = await fetch(config.endpoint || DEFAULT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: config.model || DEFAULT_MODEL,
        messages,
        stream: false,
        max_tokens: 900,
        response_format: { type: 'json_object' }
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      // Drain the body but never echo upstream content back to the browser or logs
      // (it may contain account-specific details). Only the status code is safe.
      await response.text().catch(() => '');
      throw new Error('DeepSeek HTTP ' + response.status);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error('DeepSeek 响应缺少 message');
    return { message, usage: data.usage || null, model: data.model || config.model || DEFAULT_MODEL };
  } finally {
    clearTimeout(timer);
  }
}

const PLANNER_SYSTEM = [
  '你是 BikeScope 可视分析系统的规划器。',
  '你只能从用户消息给出的 allowedTools 中选择一个工具名，不能发明工具、不能编造数字、不能要求执行代码或联网。',
  '只输出 JSON：{"tool":"工具名","category":"cnt|casual|registered，默认 cnt","intent":"简短主题","reason":"一句话理由"}。',
  '如果请求涉及多个主题、因果断言、预测未来、个人身份或越界操作，输出 {"tool":null,"reason":"拒绝原因"}。'
].join('\n');

const REPORTER_SYSTEM = [
  '你是 BikeScope 报告器。只能使用 evidence 中服务端已经算好的数字，不得新增、推算或改写任何数值。',
  '不要声称因果、不要声称做了用户实验、不要声称实时预测或模型已上线。',
  '只输出 JSON：{"title":"中文标题","report":"2-4 句中文说明","warning":"中文局限声明"}。'
].join('\n');

function safeText(value, fallback, max = 600) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

export async function deepseekAnalyze({ query, ctx, config }) {
  const planCall = await callApi(config, [
    { role: 'system', content: PLANNER_SYSTEM },
    { role: 'user', content: JSON.stringify({ query: String(query || '').slice(0, 200), allowedTools: TOOL_NAMES, context: ctx.compact }) }
  ]);
  let plan;
  try {
    plan = planCall.message.tool_calls?.length
      ? parseJson(planCall.message.tool_calls[0].function.arguments || '{}')
      : parseJson(planCall.message.content);
  } catch (error) {
    throw new Error('DeepSeek 规划输出无法解析：' + error.message);
  }
  const tool = typeof plan.tool === 'string' ? plan.tool : null;
  if (!tool || !TOOL_NAMES.includes(tool)) {
    throw new Error('模型未选择有效白名单工具：' + safeText(plan.reason, '无理由', 120));
  }

  // Honour the optional category the planner may request, but only when the dataset
  // actually has a user split; otherwise fall back to cnt instead of producing NaN evidence.
  const requestedCategory = ALLOWED_CATEGORIES.includes(plan.category) ? plan.category : 'cnt';
  const category = requestedCategory === 'cnt' || ctx.capabilities?.hasUserSplit ? requestedCategory : 'cnt';
  // The tool runs locally on real rows; the model never sees raw records or executes code.
  const toolResult = executeTool(tool, { category }, ctx);

  const reportCall = await callApi(config, [
    { role: 'system', content: REPORTER_SYSTEM },
    { role: 'user', content: JSON.stringify({ query, tool, evidence: toolResult.evidence, note: toolResult.note }) }
  ]);
  let narrative;
  try {
    narrative = parseJson(reportCall.message.content);
  } catch (error) {
    throw new Error('DeepSeek 报告输出无法解析：' + error.message);
  }

  return {
    ok: true,
    provider: 'deepseek',
    usedFallback: false,
    intent: safeText(plan.intent, tool, 40),
    title: safeText(narrative.title, toolResult.title, 80),
    evidence: toolResult.evidence,
    report: [safeText(narrative.report, toolResult.lines.join('\n')), toolResult.note].filter(Boolean).join('\n'),
    warning: '统计关联不代表因果；' + safeText(narrative.warning, toolResult.warning, 200),
    steps: [
      `Planner：DeepSeek ${planCall.model} 选择工具 ${tool}`,
      `Statistician：服务端执行白名单工具 ${tool}（口径 ${category}；模型不接触原始记录）`,
      'Verifier：校验工具名、输出结构、样本分母与字段可用性',
      `Reporter：DeepSeek ${reportCall.model} 依据服务端证据生成报告`
    ],
    usage: { plan: planCall.usage, report: reportCall.usage }
  };
}
