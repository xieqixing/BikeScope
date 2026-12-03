/** Real DeepSeek provider. Only the server sees the key; only whitelisted tools can run.
 *  The model may compose several tools and receives a rich aggregate dossier, but it
 *  never sees raw rows, never executes code, and may not invent any number. */
import { TOOL_NAMES, TOOL_CATALOG, executeTool, mergeEvidence } from '../tools.mjs';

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

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fallback;
}

async function callApiOnce(config, messages, maxTokens) {
  const key = config.apiKey;
  if (!key) throw new MissingKeyError('未配置 DEEPSEEK_API_KEY');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs || 120000);
  try {
    const payload = {
      model: config.model || DEFAULT_MODEL,
      messages,
      stream: false,
      max_tokens: clamp(maxTokens, 200, 12000, 900),
      response_format: { type: 'json_object' }
    };
    const t = Number(config.temperature);
    if (Number.isFinite(t) && t >= 0 && t <= 2) payload.temperature = t;
    const response = await fetch(config.endpoint || DEFAULT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!response.ok) {
      // Drain the body but never echo upstream content back to the browser or logs
      // (it may contain account-specific details). Only the status code is safe.
      await response.text().catch(() => '');
      throw new Error('DeepSeek HTTP ' + response.status);
    }
    const data = await response.json();
    const choice = data?.choices?.[0];
    const message = choice?.message;
    if (!message) throw new Error('DeepSeek 响应缺少 message');
    return {
      message, usage: data.usage || null,
      model: data.model || config.model || DEFAULT_MODEL,
      finishReason: choice.finish_reason || null
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Only transient failures are retried. A missing key or a 4xx must fail fast. */
function isTransient(error) {
  if (error instanceof MissingKeyError) return false;
  const msg = String(error?.message || error || '');
  if (error?.name === 'AbortError' || /timeout|abort|超时/i.test(msg)) return true;
  const http = msg.match(/DeepSeek HTTP (\d+)/);
  if (http) return http[1] === '429' || Number(http[1]) >= 500;
  return /fetch failed|network|ECONN|ETIMEDOUT|socket|ERR_/i.test(msg);
}

/** Retry a transient failure once, with a short pause, before falling back. */
async function callApi(config, messages, maxTokens) {
  if (!config.apiKey) throw new MissingKeyError('未配置 DEEPSEEK_API_KEY');
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await callApiOnce(config, messages, maxTokens);
      return { ...result, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt === 2 || !isTransient(error)) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }
  throw lastError;
}

const PLANNER_SYSTEM = [
  '你是 BikeScope 可视分析系统的规划器（Planner）。请把用户的问题拆解成一个多视角的分析计划。',
  '',
  '规则：',
  '1. 只能从 allowedTools 里选工具，可以选 1—N 个（最多 maxTools 个）；不能发明工具名、不能要求执行代码、不能要求联网或读取外部数据。',
  '2. toolCatalog 说明每个工具能算什么。为写出有深度的分析，优先组合互补视角（例如「概览 + 小时曲线 + 日类型比较 + 异常日」），不要只选一个工具。',
  '3. deep_profile 提供当前筛选下的完整聚合画像（24 小时、工作日×时段、星期／月度、分位数、用户构成、天气、审计）与全局冻结实验的分层指标；涉及趋势、结构、对比或解释的问题应优先选用。',
  '4. category 只能是 cnt / casual / registered，默认 cnt；无用户拆分字段的数据集会被服务端强制回退到 cnt。',
  '5. 开放式问题（「能分析出什么结论」「帮我看看这个数据」「有哪些发现」「全面分析」）以及同时涉及多个主题的问题都不是拒绝理由：应组合覆盖面最广的工具集，并在 focus 里写明分析角度。',
  '6. 只有用户明确要求执行代码、联网或读取外部数据、删除/修改数据、查询个人身份、证明因果关系或预测未来时，才输出 {"tools":[],"reason":"拒绝原因"}；其余问题一律给出分析计划。',
  '',
  '只输出 JSON：{"tools":["工具名",...],"category":"cnt|casual|registered","intent":"简短主题","focus":"用户想深挖的角度","reason":"一句话说明为什么这样组合"}。'
].join('\n');

const REPORTER_SYSTEM = [
  '你是 BikeScope 的报告器（Reporter），要写出有分析深度、可复查的中文报告。evidencePack 中的数字全部由服务端在真实数据上算好。',
  '',
  '硬性规则：',
  '1. 只能引用 evidencePack 里已给出的数字；不得新增、推算、改写或凭记忆补充任何数值。需要比较时只能直接引用已有数字并做定性描述，不得算出新数值。',
  '2. 可以基于这些数字做交叉解读、结构性观察、提出可检验的解释假设、指出矛盾与反例、给出复查建议；这些属于推断，必须用「可能／假设／待验证」明确标注，不得表述为因果结论或已被数据证明。',
  '3. 不得声称做过用户实验、实时预测、模型上线、显著性检验或外部事件核验；不得把规则引擎结果说成大模型输出。',
  '4. 必须区分两类口径：筛选样本（sample／画像）与全局冻结实验（frozenExperiment）；后者不受筛选影响，不能与前者混用分母。',
  '5. 每个结论尽量落到具体数字与样本分母 n；对小样本分组（n 很小、只有几条记录）要主动提示不可过度解读。缺槽、能力缺失、空态也要如实说明。',
  '',
  '输出 JSON：',
  '{"title":"中文标题",',
  ' "sections":[{"heading":"核心发现","body":"..."},{"heading":"数据依据与分母","body":"..."},',
  '             {"heading":"交叉解读","body":"..."},{"heading":"可能的解释（假设，非因果）","body":"..."},',
  '             {"heading":"反例、边界与不确定性","body":"..."},{"heading":"可复查的下一步","body":"..."}],',
  ' "report":"把各节正文按顺序拼接的完整文本（兼容字段）",',
  ' "warning":"中文局限声明"}',
  '要求：sections 5—6 节，每节 2—4 句；report 约 600—1100 字、不超过 1200 字、不少于 400 字；务必控制篇幅、不要展开重复论述，优先保证 JSON 完整闭合；全文用中文；数字只出自证据。',
  '务必输出完整合法的 JSON（所有字符串正确闭合），不要输出思考过程、Markdown 或 JSON 以外的文字。'
].join('\n');

/** Used only when the first reporter answer was cut off by max_tokens. */
const REPORTER_COMPACT_SYSTEM = [
  '你是 BikeScope 报告器。上一次输出因为过长被截断，请用精简版重写，务必输出完整合法的 JSON。',
  '只输出：{"title":"中文标题","sections":[{"heading":"...","body":"..."}×4],"report":"各节正文拼接文本","warning":"中文局限声明"}。',
  '每节 1—2 句，全文不超过 600 字，优先保证 JSON 字符串正确闭合，不要展开重复论述。',
  '数字只能引用 evidencePack 里已有的值，不得推算；推断标注为假设，不作因果断言；区分筛选样本与冻结实验两类口径。'
].join('\n');

function safeText(value, fallback, max = 600) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

export async function deepseekAnalyze({ query, ctx, config }) {
  const maxTools = clamp(config.maxTools, 1, TOOL_NAMES.length, 5);
  const maxTokens = clamp(config.maxTokens, 600, 12000, 8000);
  const withDeepProfile = config.deepProfile !== false;

  // ---------- ① Planner: let the model compose a multi-tool analysis plan ----------
  const planCall = await callApi(config, [
    { role: 'system', content: PLANNER_SYSTEM },
    {
      role: 'user',
      content: JSON.stringify({
        query: String(query || '').slice(0, 500),
        allowedTools: TOOL_NAMES,
        toolCatalog: TOOL_CATALOG,
        maxTools,
        context: ctx.compact
      })
    }
  ], 1200);
  let plan;
  try {
    plan = planCall.message.tool_calls?.length
      ? parseJson(planCall.message.tool_calls[0].function.arguments || '{}')
      : parseJson(planCall.message.content);
  } catch (error) {
    const reason = planCall.finishReason === 'length' ? 'DeepSeek 规划输出被 max_tokens 截断：' : 'DeepSeek 规划输出无法解析：';
    throw new Error(reason + error.message);
  }

  // Accept both the new {"tools":[...]} plan and the legacy single {"tool":"..."} form.
  const raw = Array.isArray(plan.tools)
    ? plan.tools
    : (typeof plan.tool === 'string' ? [plan.tool] : []);
  const requested = [...new Set(raw.filter(t => typeof t === 'string' && TOOL_NAMES.includes(t)))];
  if (!requested.length) {
    throw new Error('模型未选择有效白名单工具：' + safeText(plan.reason, '无理由', 120));
  }
  const tools = [];
  for (const t of requested) {
    if (tools.length >= maxTools - (withDeepProfile ? 1 : 0)) break;
    tools.push(t);
  }
  if (withDeepProfile && !tools.includes('deep_profile')) tools.push('deep_profile');
  // An explicit refusal or an all-invalid tool list must still fall back honestly.
  if (!tools.length) throw new Error('模型未选择有效白名单工具：' + safeText(plan.reason, '无理由', 120));

  // Honour the optional category, but only when the dataset really has a user split.
  const requestedCategory = ALLOWED_CATEGORIES.includes(plan.category) ? plan.category : 'cnt';
  const category = requestedCategory === 'cnt' || ctx.capabilities?.hasUserSplit ? requestedCategory : 'cnt';

  // ---------- ② Statistician: execute every whitelisted tool locally on real rows ----------
  const results = [];
  const verification = [];
  let failed = 0;
  for (const tool of tools) {
    try {
      results.push(executeTool(tool, { category }, ctx));
    } catch {
      failed++;
      verification.push(`工具 ${tool} 执行失败，已跳过；未编造替代数字。`);
    }
  }
  if (!results.length) throw new Error('所有白名单工具均执行失败');
  const executed = results.map(r => r.tool);
  const evidence = mergeEvidence(results);
  const dossiers = results.filter(r => r.dossier).map(r => ({ tool: r.tool, dossier: r.dossier }));
  verification.push(
    `本轮执行 ${executed.length} 个白名单工具（${executed.join('、')}），需求口径 ${category}；模型不接触原始逐行记录。`,
    `汇总 ${evidence.length} 条证据卡${dossiers.length ? '与 ' + dossiers.length + ' 份多维聚合画像' : ''}，全部由服务端在真实记录上计算。`,
    '筛选样本与全局冻结实验是两类口径；冻结部分不受当前筛选影响，未重训。'
  );

  const evidencePack = {
    query: String(query || '').slice(0, 500),
    intent: safeText(plan.intent, tools[0], 40),
    focus: safeText(plan.focus, '', 120),
    tools: executed,
    category,
    context: ctx.compact,
    evidenceCards: evidence,
    dossiers,
    rules: [
      '数字只能引用本包内已有值，不得推算新数值',
      '推断必须标注为假设，不得声称因果',
      'frozenExperiment 为全局口径，不与筛选样本混用'
    ]
  };

  // ---------- ③ Reporter: structured narrative; retry once with a compact prompt if truncated ----------
  let reportCall;
  let narrative;
  let compactRetries = 0;
  for (let round = 0; round < 2; round++) {
    reportCall = await callApi(config, [
      { role: 'system', content: round === 0 ? REPORTER_SYSTEM : REPORTER_COMPACT_SYSTEM },
      { role: 'user', content: JSON.stringify(evidencePack) }
    ], maxTokens);
    try {
      narrative = parseJson(reportCall.message.content);
      break;
    } catch (error) {
      const truncated = reportCall.finishReason === 'length';
      if (round === 0 && truncated) {
        compactRetries = 1;
        continue; // one compact retry before giving up and falling back
      }
      throw new Error(
        (truncated ? 'DeepSeek 报告输出被 max_tokens 截断：' : 'DeepSeek 报告输出无法解析：') + error.message
      );
    }
  }
  const sections = Array.isArray(narrative.sections)
    ? narrative.sections
      .filter(s => s && typeof s.heading === 'string' && typeof s.body === 'string')
      .map(s => ({ heading: safeText(s.heading, '', 60), body: safeText(s.body, '', 1800) }))
      .filter(s => s.heading && s.body)
      .slice(0, 8)
    : [];
  const report = sections.length
    ? sections.map(s => `【${s.heading}】\n${s.body}`).join('\n\n')
    : safeText(narrative.report, results.map(r => (r.lines || []).join('\n')).filter(Boolean).join('\n'), 6000);
  const fallbackTitle = results.find(r => r.tool === 'deep_profile')?.title || results[0].title;

  const dossier = dossiers[0]?.dossier || null;
  return {
    ok: true,
    provider: 'deepseek',
    usedFallback: false,
    intent: safeText(plan.intent, tools[0], 40),
    focus: safeText(plan.focus, '', 120),
    title: safeText(narrative.title, fallbackTitle, 80),
    evidence,
    sections,
    report,
    warning: '统计关联不代表因果；' + safeText(narrative.warning, results[0].warning, 300),
    steps: [
      `Planner：DeepSeek ${planCall.model} 规划 ${tools.length} 个工具（${tools.join('、')}）`,
      `Statistician：服务端执行 ${executed.length} 个白名单工具（口径 ${category}；模型不接触原始记录）`,
      `Verifier：校验工具名、聚合画像与样本分母；${failed ? `跳过 ${failed} 个异常工具` : '无异常工具'}`,
      `Reporter：DeepSeek ${reportCall.model} 依据 ${evidence.length} 条证据与多维画像生成 ${sections.length || 1} 节报告${compactRetries ? '（首轮输出被截断，已自动用精简提示重试一次）' : ''}`
    ],
    tools: executed,
    verification,
    usage: {
      plan: planCall.usage, report: reportCall.usage, maxTokens,
      retries: (planCall.attempts - 1) + (reportCall.attempts - 1) + compactRetries
    },
    evidencePackSummary: {
      tools: executed,
      evidenceCards: evidence.length,
      dossierAvailable: !!dossier,
      aggregateGroups: dossier ? {
        hours: dossier.hourly.length,
        dayTypePeriods: dossier.periodDay.length,
        weekdays: dossier.weekday.length,
        months: dossier.monthly.length,
        weatherGroups: dossier.weather.length,
        anomalyCandidates: dossier.anomalies.candidateCount,
        frozenExperiment: !!dossier.frozenExperiment
      } : null,
      note: '以上均为聚合统计；不含原始行程、站点标识或个人信息。'
    }
  };
}
