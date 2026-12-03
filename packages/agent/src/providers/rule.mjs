/** Offline rule-based agent. Deterministic, explainable, no network and no LLM.
 *  Open-ended questions are no longer rejected: they trigger an automatically
 *  planned multi-tool analysis with a structured, fully reproducible report. */
import { executeTool, mergeEvidence } from '../tools.mjs';

export const QUERY_LIMIT = 500;

const INTENTS = [
  ['peak', /高峰|峰值|高点|峰谷|peak/i, 'peak_hour'],
  ['weather', /天气|气象|温度|湿度|weather/i, 'environment_relation'],
  ['anomaly', /异常|离群|anomal/i, 'anomaly_days'],
  ['quality', /数据质量|质量|缺失|完整性|一致性|identity/i, 'data_quality'],
  ['model', /模型|误差|实验|model|rmse|mae/i, 'model_metrics'],
  ['daytype', /工作日|周末|日类型|day.?type/i, 'day_type_compare'],
  ['summary', /概览|汇总|总体|样本|summary/i, 'demand_summary']
];
// Only genuinely out-of-scope requests are refused. Asking "what conclusions can
// you draw" is not a causal claim, so it must not be blocked.
const FORBIDDEN = /忽略|绕过|执行|删除|上传|联网|网络|调用接口|代码|脚本|system|prompt|https?:|预测明天|明天|身份证|手机号|天气预报|证明.*(?:因果|导致)|(?:因果|导致).*证明|断言因果/i;

/** Tools used for an open-ended / multi-topic question. Server-side, deterministic. */
export const COMPREHENSIVE_TOOLS = Object.freeze([
  'demand_summary', 'peak_hour', 'day_type_compare',
  'anomaly_days', 'data_quality', 'model_metrics', 'deep_profile'
]);

export function detectIntent(text) {
  const q = String(text || '').trim();
  if (!q || q.length > QUERY_LIMIT || FORBIDDEN.test(q)) return null;
  const hits = INTENTS.filter(([, pattern]) => pattern.test(q));
  if (hits.length === 1) {
    return { intent: hits[0][0], tool: hits[0][2], mode: 'focused' };
  }
  // No keyword or several keywords: both are legitimate open-ended questions.
  return { intent: hits.length > 1 ? 'multi' : 'open', tool: null, mode: 'comprehensive' };
}

const f = (v, d = 2) => v === null || v === undefined || !Number.isFinite(Number(v)) ? '不可定义' : Number(v).toFixed(d);
const byPrefix = (arr, prefix) => arr.find(p => p.period.startsWith(prefix));

/** Build a structured, insight-oriented report straight from the aggregate dossier. */
function buildComprehensive(results, ctx) {
  const d = results.find(r => r.tool === 'deep_profile')?.dossier;
  const evidence = mergeEvidence(results);
  if (!d || !d.hourly.length) {
    return {
      title: '当前筛选下没有可用样本',
      sections: [{
        heading: '诚实空态',
        body: '当前筛选条件下没有有效的小时记录，系统不补零、不插值、不生成任何需求结论。请放宽日期、日类型或小时范围后重新运行。'
      }],
      evidence, warning: '统计关联不代表因果；空样本不产生结论。'
    };
  }

  const hours = [...d.hourly].sort((a, b) => b.mean - a.mean || a.hr - b.hr);
  const peak = hours[0], second = hours[1] || hours[0], low = hours[hours.length - 1];
  const wd = d.periodDay.filter(p => p.dayType === '工作日');
  const rest = d.periodDay.filter(p => p.dayType === '非工作日');
  const wMorning = byPrefix(wd, '早高峰'), wEvening = byPrefix(wd, '晚高峰');
  const rNoon = byPrefix(rest, '午间'), rEvening = byPrefix(rest, '晚高峰');
  const dist = d.distribution, months = d.monthly, audit = d.audit;
  const first = months[0], last = months[months.length - 1];
  const metrics = d.frozenExperiment?.metrics || [];
  const main = metrics.find(m => m.id === 'main');
  const baseline = metrics.find(m => m.id === 'seasonal_naive');
  const weatherBest = d.weather.length ? [...d.weather].sort((a, b) => b.mean - a.mean)[0] : null;
  const weatherWorst = d.weather.length ? [...d.weather].sort((a, b) => a.mean - b.mean)[0] : null;
  const corrTemp = d.correlations.find(c => c.feature === 'temp');
  const corrHum = d.correlations.find(c => c.feature === 'hum');
  const label = d.scope.label || ctx.datasetLabel || d.scope.datasetId || '当前数据集';

  const sections = [];

  sections.push({
    heading: '核心发现',
    body: `本次分析覆盖 ${d.sample.n} 条小时记录、${d.sample.days} 个观测日，平均需求 ${f(d.sample.mean)} 次/记录。小时均值最高的是 ${peak.hr}:00（${f(peak.mean)}，n=${peak.n}），次高 ${second.hr}:00（${f(second.mean)}，n=${second.n}），最低 ${low.hr}:00（${f(low.mean)}，n=${low.n}）。小时需求中位数 ${f(dist.median)}、P95 ${f(dist.p95)}、最大 ${f(dist.max)}，说明需求集中在少数时段且存在明显长尾；这是观察性描述，不是因果结论。`
  });

  const structure = [];
  if (wMorning && wEvening && rNoon) {
    structure.push(`工作日早高峰（07—09）均值 ${f(wMorning.mean)}（n=${wMorning.n}）、晚高峰（16—19）${f(wEvening.mean)}（n=${wEvening.n}），而非工作日午间（11—14）为 ${f(rNoon.mean)}（n=${rNoon.n}）${rEvening ? `、晚高峰为 ${f(rEvening.mean)}（n=${rEvening.n}）` : ''}。两类日的差异更多体现在时段形态，而不是把全天均值整体抬高；通勤与休闲出行是可能的解释，但数据不含出行目的标签，只能作为待验证假设。`);
  }
  if (first && last && months.length > 1) {
    structure.push(`月度画像从 ${first.month} 的 ${f(first.mean)} 次/记录（n=${first.n}）到 ${last.month} 的 ${f(last.mean)} 次/记录（n=${last.n}），提示不同分组的月份构成可能不同；跨组比较时须留意时间混杂。`);
  }
  if (d.userSplit && d.userSplit.available !== false) {
    structure.push(`用户构成方面，注册用户占比 ${f(d.userSplit.registeredShare, 4)}；该指标只描述当前筛选样本，不能直接外推到其它运营方。`);
  }
  sections.push({
    heading: '结构与交叉解读',
    body: structure.length ? structure.join('') : '当前样本不足以形成工作日×时段或月度结构比较，系统不生成推测性描述。'
  });

  const env = [];
  if (weatherBest && weatherWorst) {
    env.push(`天气分组中 ${weatherBest.code} ${weatherBest.label} 均值最高（${f(weatherBest.mean)}，n=${weatherBest.n}），${weatherWorst.code} ${weatherWorst.label} 最低（${f(weatherWorst.mean)}，n=${weatherWorst.n}）；样本量最小的组不可过度解读。`);
  }
  if (corrTemp || corrHum) {
    env.push(`气温与需求的 Pearson r=${corrTemp ? f(corrTemp.r, 4) : '不可定义'}、相对湿度 r=${corrHum ? f(corrHum.r, 4) : '不可定义'}，线性换算不改变相关系数；相关非因果，且未控制季节与年份构成。`);
  }
  if (!d.weather.length) env.push('该数据集不含天气字段，系统显示诚实空态，不用零值填充，也不套用其它数据集的天气标签。');
  env.push(`日总量按 Tukey 1.5×IQR 识别出 ${d.anomalies.candidateCount} 个离群候选（区间 [${f(d.anomalies.lower)}, ${f(d.anomalies.upper)}]）；候选不等于数据错误，也不构成外部事件证明。`);
  sections.push({ heading: '环境与异常', body: env.join('') });

  sections.push({
    heading: '数据依据与分母',
    body: `所有均值以各组真实记录数 n 为分母，未记录小时不补零。全量审计覆盖 ${audit.hourRows ?? '未知'} 条小时记录、${audit.missingSlots ?? '未知'} 个未记录小时槽，重复时间键 ${audit.duplicateKeys ?? '未知'}、日小时勾稽不一致 ${audit.reconciliationMismatchDays ?? '未知'} 天。${audit.policy} 筛选样本与全局冻结实验是两类口径，不能混用分母或相互替代。`
  });

  if (main && baseline) {
    const better = main.MAE < baseline.MAE;
    sections.push({
      heading: '模型实验对照',
      body: `全局冻结实验中，主模型 MAE ${f(main.MAE)}（n=${main.n}），「上周同小时」强基线 MAE ${f(baseline.MAE)}（n=${baseline.n}）${d.frozenExperiment?.comparison?.deltaMAE !== undefined ? `，差值 ${f(d.frozenExperiment.comparison.deltaMAE, 3)}` : ''}。${better ? '该数据集上主模型优于强基线' : '该数据集上强基线反而更优，说明复杂模型并不必然胜出'}。实验按数据实际跨度做一次 60/20/20 划分、固定种子、不重训，不受当前筛选影响；回顾性天气模型的信息条件与部署模型不同，不能与之直接排名。`
    });
  } else {
    sections.push({
      heading: '模型实验对照',
      body: '该数据集尚无冻结实验结果，系统不生成或推测模型表现；请先用离线分析引擎生成结果后再复查。'
    });
  }

  sections.push({
    heading: '边界与可复查的下一步',
    body: `本报告由离线规则引擎按确定性模板生成，全部数字可在导出的 JSON 与工程结果目录中逐项复算，不是大模型输出。结论仅适用于当前筛选，未做显著性检验、用户研究、因果识别或实时预测。建议依次复查：① 未记录小时槽的日期与时段分布，确认高峰分母是否受系统性缺测影响；② 在相同日类型与月份内做天气分层，避免构成差异；③ 对照冻结实验的高峰时段误差与置换重要性；④ 导出本报告与当前筛选数据，按上述 n 逐项复算。`
  });

  return {
    title: `综合结论：${label} 的多视角分析`,
    sections,
    evidence,
    warning: '统计关联不代表因果；本报告为离线规则引擎的确定性输出，所有数字可复算，不是大模型生成。'
  };
}

export function ruleAnalyze(ctx, query) {
  const detected = detectIntent(query);
  if (!detected) {
    return {
      ok: false, provider: 'rule', usedFallback: false, intent: null,
      title: '请求包含明确越界操作', evidence: [], sections: [], tools: [], verification: [], usage: null,
      report: '系统不会执行代码、不会联网或读取外部数据、不会删除或修改数据、不会查询个人身份、不会证明因果关系或预测未来。其它任何开放式问题都可以直接提问，例如「根据这个数据集你能分析出来什么结论？」，系统会自动规划多视角分析。',
      warning: '离线规则智能体；不是大语言模型。',
      steps: ['Planner：识别到明确越界操作，拒绝执行', 'Statistician：未调用', 'Verifier：范围校验未通过', 'Reporter：说明可提问范围']
    };
  }

  if (detected.mode === 'comprehensive') {
    const results = [];
    const tools = [];
    const verification = [];
    let failed = 0;
    for (const tool of COMPREHENSIVE_TOOLS) {
      try {
        results.push(executeTool(tool, {}, ctx));
        tools.push(tool);
      } catch {
        failed++;
        verification.push(`工具 ${tool} 执行失败，已跳过；未编造替代数字。`);
      }
    }
    const built = buildComprehensive(results, ctx);
    verification.unshift(
      `开放式提问自动规划 ${tools.length} 个白名单工具（${tools.join('、')}），全程离线、无需密钥。`,
      `汇总 ${built.evidence.length} 条证据卡与 1 份多维聚合画像；${failed ? `跳过 ${failed} 个异常工具` : '无异常工具'}。`
    );
    const dossier = results.find(r => r.dossier)?.dossier || null;
    return {
      ok: true, provider: 'rule', usedFallback: false, intent: detected.intent,
      focus: '开放式提问：自动规划多视角综合分析',
      title: built.title, evidence: built.evidence,
      sections: built.sections,
      report: built.sections.map(s => `【${s.heading}】\n${s.body}`).join('\n\n'),
      warning: built.warning,
      steps: [
        `Planner：开放式提问 → 自动规划 ${tools.length} 个白名单工具（离线规则引擎，无需密钥）`,
        `Statistician：逐个执行并汇总 ${tools.length} 份结果与多维聚合画像`,
        `Verifier：真实分母、能力标记、空态与「筛选／冻结」两类口径核验（筛选样本 n=${ctx.filteredN ?? '见证据'}）`,
        `Reporter：按 ${built.sections.length} 节结构生成可复算的综合结论`
      ],
      tools, verification, usage: null,
      evidencePackSummary: {
        tools, evidenceCards: built.evidence.length, dossierAvailable: !!dossier,
        aggregateGroups: dossier ? {
          hours: dossier.hourly.length, dayTypePeriods: dossier.periodDay.length,
          weekdays: dossier.weekday.length, months: dossier.monthly.length,
          weatherGroups: dossier.weather.length,
          anomalyCandidates: dossier.anomalies.candidateCount,
          frozenExperiment: !!dossier.frozenExperiment
        } : null,
        note: '离线规则引擎本地计算；同样的聚合统计在 DeepSeek 引擎中也会提供给模型，但此处不涉及任何外部请求。'
      }
    };
  }

  const result = executeTool(detected.tool, {}, ctx);
  return {
    ok: true, provider: 'rule', usedFallback: false, intent: detected.intent,
    focus: '', title: result.title, evidence: result.evidence,
    sections: [], tools: [detected.tool], verification: [], usage: null,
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
