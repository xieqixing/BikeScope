/* 图 08 / 智能体面板：离线规则智能体与 DeepSeek 大模型严格区分。
 * 只调用后端 /api/agent/query，不编造 LLM 调用结果；usedFallback 必须诚实展示。 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  fetchAgentStatus, postAgentQuery,
  type AgentProvider, type AgentResult, type AgentStatus, type Filters, type HealthInfo,
} from '../lib/api';
import { downloadText } from '../lib/export';
import { filterDescription, fmt } from '../lib/stats';

export interface AgentPanelProps {
  datasetId: string;
  filters: Filters;
  health: HealthInfo | null;
  sourceName: string;
  sampleCount: number;
  onNotice: (message: string) => void;
}

const STEP_NAMES = ['Planner', 'Statistician', 'Verifier', 'Reporter'];
const STEP_PLACEHOLDERS = ['开放式提问 → 自动规划多工具', '逐个执行本地统计工具', '分母、边界与证据核验', '分节报告事实与局限'];

const PRESETS: { label: string; query: string }[] = [
  { label: '综合结论', query: '根据这个数据集你能分析出来什么结论？' },
  { label: '高峰', query: '分析当前高峰' },
  { label: '天气', query: '比较当前天气' },
  { label: '异常', query: '检查异常' },
  { label: '数据质量', query: '检查数据质量' },
  { label: '模型', query: '比较模型误差' },
];

interface Submitted {
  query: string;
  provider: AgentProvider;
}

function evidenceText(value: string | number | null): string {
  if (value === null) return '不可定义';
  if (typeof value === 'number') return fmt(value, Number.isInteger(value) ? 0 : 3);
  return value;
}

export function AgentPanel({
  datasetId, filters, health, sourceName, sampleCount, onNotice,
}: AgentPanelProps): ReactElement {
  const [provider, setProvider] = useState<AgentProvider>('rule');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<AgentResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [lastSubmitted, setLastSubmitted] = useState<Submitted | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const requestId = useRef(0);

  // Live engine configuration from the server (never includes the API key).
  useEffect(() => {
    let cancelled = false;
    void fetchAgentStatus().then(s => { if (!cancelled) setStatus(s); });
    return () => { cancelled = true; };
  }, []);

  const run = async (text: string, selected: AgentProvider): Promise<void> => {
    if (!datasetId) {
      onNotice('数据集尚未就绪，无法运行分析。');
      return;
    }
    const id = ++requestId.current;
    const q = text.trim() || ' ';
    setLastSubmitted({ query: q, provider: selected });
    setLoading(true);
    setRequestError(null);
    try {
      const res = await postAgentQuery({ datasetId, provider: selected, query: q, filters });
      if (id !== requestId.current) return;
      setResult(res);
    } catch (e) {
      if (id !== requestId.current) return;
      setRequestError(e instanceof Error ? e.message : String(e));
      setResult(null);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  };

  // 筛选或数据集变化后，已运行过的分析自动按新条件重新计算（与所有视图保持一致）。
  const filterKey = JSON.stringify(filters);
  useEffect(() => {
    if (!lastSubmitted || !datasetId) return;
    void run(lastSubmitted.query, lastSubmitted.provider);
    // 仅在筛选描述或数据集变化时重算；run 内部以最新闭包读取 filters。
  }, [filterKey, datasetId]);

  const engineLabel = result
    ? (result.provider === 'deepseek' && !result.usedFallback ? 'DeepSeek 大模型' : '离线规则智能体')
    : (provider === 'deepseek' ? 'DeepSeek 大模型（未运行）' : '离线规则智能体（未运行）');

  const steps = result?.steps.length ? result.steps : STEP_PLACEHOLDERS;

  const exportReport = (): void => {
    if (!result) {
      onNotice('请先运行一次分析再导出报告。');
      return;
    }
    const lines = [
      'BikeScope 智能分析报告',
      `实际分析引擎：${engineLabel}`,
      result.usedFallback ? '已回退到离线规则智能体：以下结果不是大模型输出。' : '',
      `数据集：${datasetId}`,
      `来源：${sourceName}`,
      `筛选：${filterDescription(filters)}`,
      `当前筛选小时记录 n=${fmt(sampleCount)}`,
      `输入问题：${lastSubmitted?.query ?? query}`,
      '', '四步工作流',
      ...result.steps.map((s, i) => `${STEP_NAMES[i] ?? '步骤 ' + (i + 1)}：${s}`),
      result.tools.length ? `本轮执行工具：${result.tools.join('、')}` : '',
      result.focus ? `分析重点：${result.focus}` : '',
      ...(result.evidencePackSummary ? ['', '提供给模型的聚合数据：', JSON.stringify(result.evidencePackSummary, null, 2)] : []),
      '', result.title,
      ...result.evidence.map(e => `${e.label}：${e.value === null ? '不可定义' : e.value}`),
      '', result.report,
      '', `警示：${result.warning}`,
      result.error ? `错误：${result.error}` : '',
      '', '统计关联不代表因果；不补零、不重训模型、不编造 LLM 调用结果。',
    ];
    downloadText('BikeScope-分析报告.txt', lines.join('\n'));
  };

  return (
    <section className="card" id="intelligence" aria-labelledby="intelligence-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">08 / OPEN-ENDED AGENTIC ANALYSIS</p>
          <h2 id="intelligence-title">可核验的智能分析流程</h2>
        </div>
        <span className={`badge ${engineLabel.includes('DeepSeek') ? 'mint-badge' : ''}`}>
          实际引擎：{engineLabel}
        </span>
      </div>
      <p className="chart-caption">
        支持开放式自然语言提问：两个引擎都会把问题自动规划成多视角分析。离线规则引擎也能生成分节综合结论，DeepSeek 引擎则自主组合多个白名单工具并依据多维聚合画像撰写深度报告。
        报告里的数字全部来自服务端证据，推断会明确标注为假设、不作因果断言。结果卡始终标明实际使用的引擎，绝不把规则结果标成大模型输出。切换引擎后请重新运行。
        DeepSeek 的六节深度报告通常需要 20—60 秒；服务端对超时、网络抖动与 429/5xx 自动重试一次，请耐心等待，不要重复点击。
      </p>

      <div className="provider-switch" role="radiogroup" aria-label="分析引擎选择">
        <span className="provider-note">分析引擎：</span>
        <label>
          <input type="radio" name="agent-provider" value="rule" checked={provider === 'rule'}
            onChange={() => setProvider('rule')} />
          离线规则智能体（rule）
        </label>
        <label>
          <input type="radio" name="agent-provider" value="deepseek" checked={provider === 'deepseek'}
            onChange={() => setProvider('deepseek')} />
          DeepSeek 大模型（deepseek）
        </label>
        {health && !health.deepseekConfigured ? (
          <span className="provider-note">后端未配置 DEEPSEEK_API_KEY，选择 DeepSeek 时将回退到离线规则智能体。</span>
        ) : null}
      </div>

      <details className="agent-trace">
        <summary>调用链路与引擎状态（点开看每一步在哪里发生）</summary>
        <ol>
          <li><strong>① 前端</strong>：选择引擎并提交后调用 <code>POST /api/agent/query</code>，请求体只有 datasetId、provider、query、filters，<strong>不含密钥</strong>。</li>
          <li><strong>② 服务端入口</strong>：<code>apps/server/src/index.mjs</code> 校验请求体，<code>config.mjs</code> 从根目录 <code>.env</code> 读取密钥／模型／端点，再调用 <code>runAgent()</code> 构造聚合上下文。</li>
          <li><strong>③ Planner（第 1 次 fetch）</strong>：<code>packages/agent/src/providers/deepseek.mjs</code> 以 <code>Authorization: Bearer &lt;服务端密钥&gt;</code> 向 OpenAI 兼容端点发请求，要求模型输出 JSON：自主组合 1—N 个白名单工具、需求口径与分析重点（最多 <code>DEEPSEEK_MAX_TOOLS</code> 个）。</li>
          <li><strong>④ Statistician（本地执行）</strong>：服务端逐个执行 <code>executeTool()</code>，并生成 <code>deep_profile</code> 多维聚合画像（24 小时曲线、工作日×时段、星期／月度、分位数、天气、审计与冻结实验分层）；模型仍不接触原始逐行记录，不能执行代码或访问网址。</li>
          <li><strong>⑤ Verifier + Reporter（第 2 次 fetch）</strong>：服务端校验工具名、聚合画像与样本分母，把汇总证据卡与画像交给模型写<strong>分节深度报告</strong>（核心发现／数据依据／交叉解读／可能解释／反例边界／复查建议），最后强制拼接局限声明。数字只出自证据，推断必须标注为假设。</li>
          <li><strong>⑥ 回退</strong>：无密钥、超时、HTTP 错误或 JSON 结构异常都会回退到离线规则引擎，结果标记 <code>usedFallback</code> 并写明原因。</li>
        </ol>
        <p className="chart-caption">
          后端实时状态来自 <code>GET /api/agent/status</code>（接口不返回密钥本身）：
          {status
            ? `密钥已配置=${status.deepseek.configured ? '是' : '否'}；模型=${status.deepseek.model}；端点=${status.deepseek.endpoint}；白名单工具=${status.deepseek.tools.length} 个；默认引擎=${status.defaultProvider}。
              分析深度：单次最多工具=${status.deepseek.analysis?.maxTools ?? '—'}；报告 token 上限=${status.deepseek.analysis?.maxTokens ?? '—'}；温度=${status.deepseek.analysis?.temperature ?? '—'}；深度画像=${status.deepseek.analysis?.deepProfile ? '开启' : '关闭'}；单次超时=${status.deepseek.analysis?.timeoutMs ?? '—'} ms。`
            : '状态接口暂不可用。'}
        </p>
        {status ? <pre>{JSON.stringify(status.deepseek, null, 2)}</pre> : null}
        <p className="chart-caption">
          本次结果：实际引擎={result?.provider ?? '未运行'}；是否回退={result?.usedFallback ? '是' : '否'}；
          {result?.error ? `回退原因=${result.error}；` : ''}
          模型用量={result?.usage ? '有（见下方用量信息，含两次调用的 token）' : '无（规则引擎或尚未运行）'}。
        </p>
      </details>

      <form className="analysis-form" onSubmit={event => { event.preventDefault(); void run(query, provider); }}>
        <label className="sr-only" htmlFor="agent-query">输入任意分析问题</label>
        <input id="agent-query" maxLength={500} value={query} autoComplete="off"
          placeholder="例如：根据这个数据集你能分析出来什么结论？"
          onChange={event => setQuery(event.target.value)} />
        <button className="accent" type="submit" disabled={loading || !datasetId}>
          {loading ? '运行中…' : '运行分析'}
        </button>
      </form>

      <div className="quick-queries" aria-label="预设问题">
        {PRESETS.map(p => (
          <button key={p.label} type="button" disabled={loading || !datasetId}
            onClick={() => { setQuery(p.query); void run(p.query, provider); }}>
            {p.label}
          </button>
        ))}
      </div>

      <ol className="agent-steps" aria-label="四步工作流">
        {steps.map((step, i) => (
          <li key={STEP_NAMES[i] ?? i}>
            <strong>{STEP_NAMES[i] ?? `步骤 ${i + 1}`}</strong>
            <span>{step.includes('：') ? step.split('：').slice(1).join('：') : step}</span>
          </li>
        ))}
      </ol>

      {requestError ? <div className="error-alert">请求失败：{requestError}</div> : null}
      {result?.usedFallback ? (
        <div className="fallback-alert">
          已回退到离线规则智能体：{result.error || 'DeepSeek 调用不可用或后端未配置密钥'}。以下证据与报告为离线规则智能体输出，不是大模型生成。
        </div>
      ) : null}
      {result && !result.ok && result.error ? (
        <div className="error-alert">分析未完成：{result.error}</div>
      ) : null}

      <div className={`analysis-output ${result && !result.ok ? 'rejected' : ''}`} aria-live="polite">
        {!result ? (
          <p className="muted">
            直接输入任意分析问题即可运行，支持开放式提问（例如「根据 2024 全年数据能得出什么结论？」）；系统会按问题自动规划工具组合并生成分节报告。筛选变化会自动按新条件重新计算已运行的分析；冻结实验不受筛选影响。
          </p>
        ) : (
          <>
            <h3>{result.title}</h3>
            <p className="chart-caption">
              实际引擎：{engineLabel} · 输入：{lastSubmitted?.query ?? '—'} · 筛选：{filterDescription(filters)} · 当前样本 n={fmt(sampleCount)} · 来源：{sourceName}
            </p>
            <p className="chart-caption">
              分析计划：自动调用 {result.tools.length || 1} 个白名单工具
              {result.tools.length ? `（${result.tools.join('、')}）` : ''}
              {result.focus ? ` · 分析重点：${result.focus}` : ''}
              {result.sections.length ? ` · ${result.sections.length} 节结构化结论` : ''}。展开下方「本轮调用的工具与提供给模型的聚合数据」可逐项复查。
            </p>
            {result.evidence.length ? (
              <div className="evidence-grid">
                {result.evidence.map((e, i) => (
                  <div className="evidence-item" key={`${e.label}-${i}`}>
                    {e.label}
                    <strong>{evidenceText(e.value)}</strong>
                  </div>
                ))}
              </div>
            ) : null}
            {result.sections.length ? (
              <div className="analysis-report report-sections">
                {result.sections.map((s, i) => (
                  <section key={`${s.heading}-${i}`}>
                    <h4>{String(i + 1).padStart(2, '0')} · {s.heading}</h4>
                    <p>{s.body}</p>
                  </section>
                ))}
              </div>
            ) : (
              <div className="analysis-report">{result.report}</div>
            )}
            {result.warning ? <p className="analysis-warning">{result.warning}</p> : null}
          </>
        )}
      </div>

      {result && (result.tools.length > 0 || result.verification.length > 0 || result.evidencePackSummary) ? (
        <details className="agent-trace">
          <summary>本轮调用的工具与提供给模型的聚合数据（可复查）</summary>
          <p className="chart-caption">
            实际执行工具：{result.tools.length ? result.tools.join('、') : '（离线规则引擎，单工具）'}；
            汇总证据卡 {result.evidence.length} 条{result.focus ? `；分析重点：${result.focus}` : ''}。
          </p>
          {result.evidencePackSummary ? <pre>{JSON.stringify(result.evidencePackSummary, null, 2)}</pre> : null}
          {result.verification.length ? (
            <ul>{result.verification.map((v, i) => <li key={`verify-${i}`}>{v}</li>)}</ul>
          ) : null}
          {status?.deepseek.toolCatalog?.length ? (
            <p className="chart-caption">
              可用白名单工具：{status.deepseek.toolCatalog.map(t => `${t.name}（${t.description}）`).join('；')}
            </p>
          ) : null}
        </details>
      ) : null}

      {result?.usage ? (
        <details>
          <summary>大模型用量信息（由后端返回）</summary>
          <pre>{JSON.stringify(result.usage, null, 2)}</pre>
        </details>
      ) : null}

      <div className="card-foot">
        <span>统计关联 ≠ 因果 · 开放式提问自动规划 · 数字只出自服务端证据 · 不编造 LLM 结果</span>
        <button type="button" className="ghost" onClick={exportReport} disabled={!result}>下载分析报告 TXT</button>
      </div>
    </section>
  );
}
