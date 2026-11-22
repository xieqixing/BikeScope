/* 图 08 / 智能体面板：离线规则智能体与 DeepSeek 大模型严格区分。
 * 只调用后端 /api/agent/query，不编造 LLM 调用结果；usedFallback 必须诚实展示。 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  postAgentQuery, type AgentProvider, type AgentResult, type Filters, type HealthInfo,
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
const STEP_PLACEHOLDERS = ['白名单意图规划', '调用本地统计工具', '分母、边界与证据核验', '报告事实与局限'];

const PRESETS: { label: string; query: string }[] = [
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
  const requestId = useRef(0);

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
      'BikeScope v2 分析报告',
      `实际分析引擎：${engineLabel}`,
      result.usedFallback ? '已回退到离线规则智能体：以下结果不是大模型输出。' : '',
      `数据集：${datasetId}`,
      `来源：${sourceName}`,
      `筛选：${filterDescription(filters)}`,
      `当前筛选小时记录 n=${fmt(sampleCount)}`,
      `输入问题：${lastSubmitted?.query ?? query}`,
      '', '四步工作流',
      ...result.steps.map((s, i) => `${STEP_NAMES[i] ?? '步骤 ' + (i + 1)}：${s}`),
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
          <p className="eyebrow">08 / EXPLAINABLE AGENT</p>
          <h2 id="intelligence-title">可核验的智能分析流程</h2>
        </div>
        <span className={`badge ${engineLabel.includes('DeepSeek') ? 'mint-badge' : ''}`}>
          实际引擎：{engineLabel}
        </span>
      </div>
      <p className="chart-caption">
        自然语言仅映射白名单主题。离线规则智能体在本地统计数据上可复算；DeepSeek 大模型需后端配置密钥。
        结果卡始终标明实际使用的引擎，绝不把规则结果标成大模型输出。切换引擎后请重新运行。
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

      <form className="analysis-form" onSubmit={event => { event.preventDefault(); void run(query, provider); }}>
        <label className="sr-only" htmlFor="agent-query">输入单一分析主题</label>
        <input id="agent-query" maxLength={200} value={query} autoComplete="off"
          placeholder="例如：分析当前高峰 / 检查数据质量"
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
            选择一个预设问题或输入单一主题后运行。筛选变化会自动按新条件重新计算已运行的分析；模型主题读取全局冻结实验，不受筛选影响。
          </p>
        ) : (
          <>
            <h3>{result.title}</h3>
            <p className="chart-caption">
              实际引擎：{engineLabel} · 输入：{lastSubmitted?.query ?? '—'} · 筛选：{filterDescription(filters)} · 当前样本 n={fmt(sampleCount)} · 来源：{sourceName}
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
            <div className="analysis-report">{result.report}</div>
            {result.warning ? <p className="analysis-warning">{result.warning}</p> : null}
          </>
        )}
      </div>

      {result?.usage ? (
        <details>
          <summary>大模型用量信息（由后端返回）</summary>
          <pre>{JSON.stringify(result.usage, null, 2)}</pre>
        </details>
      ) : null}

      <div className="card-foot">
        <span>统计关联 ≠ 因果 · 不预测、不执行输入指令、不编造 LLM 结果</span>
        <button type="button" className="ghost" onClick={exportReport} disabled={!result}>下载分析报告 TXT</button>
      </div>
    </section>
  );
}
