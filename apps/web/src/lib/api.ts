/* BikeScope v2 前端数据契约与 /api 请求封装。
 * 所有数值均来自后端；字段缺失一律保留为 null，绝不在前端补零或伪造。 */

export type AgentProvider = 'rule' | 'deepseek';
export type Category = 'cnt' | 'casual' | 'registered';

/** 统一的筛选条件；任何控件变化后都先经 sanitizeFilters 规整。 */
export interface Filters {
  start: string;
  end: string;
  workingday: 'all' | '0' | '1';
  weather: string;
  weekday: string;
  hourStart: number;
  hourEnd: number;
  category: Category;
}

export interface Capabilities {
  hasWeather: boolean;
  hasUserSplit: boolean;
  hasStation: boolean;
  hasHoliday: boolean;
  timezone: string;
}

export interface SourceInfo {
  name: string;
  url: string;
  license: string;
  note: string;
}

export interface DatasetMeta {
  id: string;
  label: string;
  extent: [string, string];
  hourRows: number;
  dayRows: number;
  capabilities: Capabilities;
  source: SourceInfo;
}

export interface DataTable {
  columns: string[];
  rows: (string | number | null)[][];
}

export interface DatasetV2 {
  schemaVersion: string;
  id: string;
  source: SourceInfo;
  capabilities: Capabilities;
  extent: [string, string];
  hour: DataTable;
  day: DataTable;
  audit: Record<string, unknown>;
}

/** 由 hour.columns + hour.rows 规整出的单行记录；天气与用户拆分字段允许为 null。 */
export interface HourRow {
  dteday: string;
  hr: number;
  weekday: number;
  workingday: number;
  month: number | null;
  yearIndex: number | null;
  dayOfYear: number | null;
  elapsedDays: number | null;
  cnt: number;
  casual: number | null;
  registered: number | null;
  temp: number | null;
  atemp: number | null;
  hum: number | null;
  windspeed: number | null;
  weathersit: number | null;
  holiday: number | null;
}

export interface Analysis {
  schemaVersion: string;
  status: string;
  audit: Record<string, unknown>;
  /** EDA 各视图的原始结构由后端定义，前端只做防御性读取。 */
  eda: Record<string, unknown>;
  /** 冻结实验；为 null 表示实验未就绪，绝不推测指标。 */
  experiment: Record<string, unknown> | null;
  limitations: string | string[] | null;
}

export interface HealthInfo {
  status: string;
  datasets: string[];
  agentProviders: AgentProvider[];
  deepseekConfigured: boolean;
}

export interface AgentEvidence {
  label: string;
  value: string | number | null;
}

export interface AgentSection {
  heading: string;
  body: string;
}

export interface AgentResult {
  ok: boolean;
  provider: AgentProvider;
  usedFallback: boolean;
  intent: string | null;
  title: string;
  evidence: AgentEvidence[];
  report: string;
  warning: string;
  steps: string[];
  error?: string;
  usage?: Record<string, unknown>;
  /** Structured, in-depth report produced by the DeepSeek reporter. Empty for the rule engine. */
  sections: AgentSection[];
  /** Whitelisted tools actually executed for this answer. */
  tools: string[];
  /** Server-side verifier notes about which aggregates were supplied to the model. */
  verification: string[];
  focus?: string;
  evidencePackSummary?: Record<string, unknown>;
}

export interface AgentQueryBody {
  datasetId: string;
  provider: AgentProvider;
  query: string;
  filters: Filters;
}

/** GET /api/agent/status — real, live engine configuration (never contains the key). */
export interface AgentStatus {
  providers: AgentProvider[];
  defaultProvider: AgentProvider;
  deepseek: {
    configured: boolean;
    model: string;
    endpoint: string;
    keySource: string;
    privacy: string;
    tools: string[];
    toolCatalog?: { name: string; description: string }[];
    analysis?: {
      maxTools: number;
      maxTokens: number;
      temperature: number;
      deepProfile: boolean;
      timeoutMs: number;
      workflow: string;
    };
    fallback: string;
  };
}

export class ApiError extends Error {
  readonly detail?: unknown;
  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.detail = detail;
  }
}

/* ---------- 防御性类型守卫：后端字段形态未知，统一在此收窄 ---------- */

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function toNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 把 DataTable（列名 + 二维行）转成对象数组；必需字段缺失的行被丢弃并在 audit 中由后端说明。 */
export function tableToHourRows(table: DataTable): HourRow[] {
  const index = new Map<string, number>();
  table.columns.forEach((column, i) => {
    if (!index.has(column)) index.set(column, i);
  });
  const get = (raw: (string | number | null)[], key: string): string | number | null | undefined => {
    const i = index.get(key);
    return i === undefined ? undefined : raw[i];
  };

  const rows: HourRow[] = [];
  for (const raw of table.rows) {
    if (!Array.isArray(raw)) continue;
    const dteday = get(raw, 'dteday');
    const date = typeof dteday === 'string' ? dteday : dteday === null || dteday === undefined ? '' : String(dteday);
    const hr = toNum(get(raw, 'hr'));
    const weekday = toNum(get(raw, 'weekday'));
    const workingday = toNum(get(raw, 'workingday'));
    const cnt = toNum(get(raw, 'cnt'));
    // 必需字段无效则不生成伪记录。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || hr === null || weekday === null || workingday === null || cnt === null) continue;

    const row: HourRow = {
      dteday: date, hr, weekday, workingday, cnt,
      month: toNum(get(raw, 'month')),
      yearIndex: toNum(get(raw, 'yearIndex')),
      dayOfYear: toNum(get(raw, 'dayOfYear')),
      elapsedDays: toNum(get(raw, 'elapsedDays')),
      casual: toNum(get(raw, 'casual')),
      registered: toNum(get(raw, 'registered')),
      temp: toNum(get(raw, 'temp')),
      atemp: toNum(get(raw, 'atemp')),
      hum: toNum(get(raw, 'hum')),
      windspeed: toNum(get(raw, 'windspeed')),
      weathersit: toNum(get(raw, 'weathersit')),
      holiday: toNum(get(raw, 'holiday')),
    };
    rows.push(row);
  }
  rows.sort((a, b) => a.dteday.localeCompare(b.dteday) || a.hr - b.hr);
  return rows;
}

/* ---------- /api 请求 ---------- */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch (detail) {
    throw new ApiError('无法连接后端 API，请确认服务已启动（GET /api/health）。', detail);
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 300);
    } catch {
      // 响应体不可读时忽略，状态码已足够说明问题。
    }
    throw new ApiError(
      `请求失败：${response.status} ${response.statusText}${detail ? ' · ' + detail : ''}`,
    );
  }
  try {
    return (await response.json()) as T;
  } catch (detail) {
    throw new ApiError('后端响应不是合法 JSON。', detail);
  }
}

function normalizeSource(value: unknown): SourceInfo {
  const r = asRecord(value) ?? {};
  return {
    name: asText(r.name) ?? '未提供',
    url: asText(r.url) ?? '',
    license: asText(r.license) ?? '未提供',
    note: asText(r.note) ?? '',
  };
}

function normalizeCapabilities(value: unknown): Capabilities {
  const r = asRecord(value) ?? {};
  return {
    hasWeather: r.hasWeather === true,
    hasUserSplit: r.hasUserSplit === true,
    hasStation: r.hasStation === true,
    hasHoliday: r.hasHoliday === true,
    timezone: asText(r.timezone) ?? '未提供',
  };
}

function normalizeExtent(value: unknown): [string, string] {
  if (Array.isArray(value) && value.length >= 2) {
    return [asText(value[0]) ?? '', asText(value[1]) ?? ''];
  }
  return ['', ''];
}

function normalizeMeta(value: unknown): DatasetMeta {
  const r = asRecord(value) ?? {};
  return {
    id: asText(r.id) ?? '',
    label: asText(r.label) ?? '未命名数据集',
    extent: normalizeExtent(r.extent),
    hourRows: asNumber(r.hourRows) ?? 0,
    dayRows: asNumber(r.dayRows) ?? 0,
    capabilities: normalizeCapabilities(r.capabilities),
    source: normalizeSource(r.source),
  };
}

function normalizeTable(value: unknown): DataTable {
  const r = asRecord(value) ?? {};
  const columns = Array.isArray(r.columns) ? r.columns.map(c => asText(c) ?? '') : [];
  const rows: (string | number | null)[][] = [];
  for (const raw of asArray(r.rows)) {
    if (!Array.isArray(raw)) continue;
    rows.push(raw.map(cell => {
      if (cell === null || cell === undefined) return null;
      if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
      if (typeof cell === 'string' || typeof cell === 'boolean') return String(cell);
      return null;
    }));
  }
  return { columns, rows };
}

export function fetchHealth(): Promise<HealthInfo> {
  return request<Record<string, unknown>>('/health').then(r => ({
    status: asText(r.status) ?? 'unknown',
    datasets: asArray(r.datasets).map(v => asText(v) ?? ''),
    agentProviders: asArray(r.agentProviders)
      .map(v => asText(v))
      .filter((v): v is AgentProvider => v === 'rule' || v === 'deepseek'),
    deepseekConfigured: r.deepseekConfigured === true,
  }));
}

export function fetchDatasets(): Promise<DatasetMeta[]> {
  return request<unknown[]>('/datasets').then(list => (Array.isArray(list) ? list : []).map(normalizeMeta));
}

export function fetchDataset(id: string): Promise<DatasetV2> {
  return request<Record<string, unknown>>(`/dataset/${encodeURIComponent(id)}`).then(r => ({
    schemaVersion: asText(r.schemaVersion) ?? '',
    id: asText(r.id) ?? id,
    source: normalizeSource(r.source),
    capabilities: normalizeCapabilities(r.capabilities),
    extent: normalizeExtent(r.extent),
    hour: normalizeTable(r.hour),
    day: normalizeTable(r.day),
    audit: asRecord(r.audit) ?? {},
  }));
}

export function fetchAnalysis(id: string): Promise<Analysis> {
  return request<Record<string, unknown>>(`/analysis/${encodeURIComponent(id)}`).then(r => ({
    schemaVersion: asText(r.schemaVersion) ?? '',
    status: asText(r.status) ?? 'unknown',
    audit: asRecord(r.audit) ?? {},
    eda: asRecord(r.eda) ?? {},
    experiment: asRecord(r.experiment),
    limitations: typeof r.limitations === 'string'
      ? r.limitations
      : Array.isArray(r.limitations)
        ? r.limitations.map(v => asText(v) ?? '').filter(Boolean)
        : null,
  }));
}

function normalizeAgentResult(value: Record<string, unknown>): AgentResult {
  const evidence: AgentEvidence[] = [];
  for (const item of asArray(value.evidence)) {
    const r = asRecord(item);
    if (!r) continue;
    const rawValue = r.value;
    evidence.push({
      label: asText(r.label) ?? '证据',
      value: typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? rawValue
        : asText(rawValue) ?? (rawValue === null ? null : String(rawValue)),
    });
  }
  const provider: AgentProvider = value.provider === 'deepseek' ? 'deepseek' : 'rule';
  return {
    ok: value.ok === true,
    provider,
    usedFallback: value.usedFallback === true,
    intent: asText(value.intent),
    title: asText(value.title) ?? '分析未完成',
    evidence,
    report: asText(value.report) ?? '',
    warning: asText(value.warning) ?? '',
    steps: asArray(value.steps).map(v => asText(v) ?? ''),
    error: asText(value.error) ?? undefined,
    usage: asRecord(value.usage) ?? undefined,
    sections: asArray(value.sections).map(item => {
      const s = asRecord(item);
      return s ? { heading: asText(s.heading) ?? '', body: asText(s.body) ?? '' } : { heading: '', body: '' };
    }).filter(s => s.heading && s.body),
    tools: asArray(value.tools).map(v => asText(v) ?? '').filter(Boolean),
    verification: asArray(value.verification).map(v => asText(v) ?? '').filter(Boolean),
    focus: asText(value.focus) ?? undefined,
    evidencePackSummary: asRecord(value.evidencePackSummary) ?? undefined,
  };
}

export function postAgentQuery(body: AgentQueryBody): Promise<AgentResult> {
  return request<Record<string, unknown>>('/agent/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(normalizeAgentResult);
}

export function fetchAgentStatus(): Promise<AgentStatus | null> {
  return request<Record<string, unknown>>('/agent/status').then(r => {
    const d = asRecord(r.deepseek) ?? {};
    return {
      providers: asArray(r.providers)
        .map(v => asText(v))
        .filter((v): v is AgentProvider => v === 'rule' || v === 'deepseek'),
      defaultProvider: (r.defaultProvider === 'deepseek' ? 'deepseek' : 'rule') as AgentProvider,
      deepseek: {
        configured: d.configured === true,
        model: asText(d.model) ?? '未提供',
        endpoint: asText(d.endpoint) ?? '未提供',
        keySource: asText(d.keySource) ?? '',
        privacy: asText(d.privacy) ?? '',
        tools: asArray(d.tools).map(v => asText(v) ?? ''),
        toolCatalog: asArray(d.toolCatalog).map(item => {
          const t = asRecord(item);
          return t ? { name: asText(t.name) ?? '', description: asText(t.description) ?? '' } : { name: '', description: '' };
        }).filter(t => t.name),
        analysis: (() => {
          const a = asRecord(d.analysis);
          if (!a) return undefined;
          return {
            maxTools: asNumber(a.maxTools) ?? 0,
            maxTokens: asNumber(a.maxTokens) ?? 0,
            temperature: asNumber(a.temperature) ?? 0,
            deepProfile: a.deepProfile === true,
            timeoutMs: asNumber(a.timeoutMs) ?? 0,
            workflow: asText(a.workflow) ?? '',
          };
        })(),
        fallback: asText(d.fallback) ?? '',
      },
    };
  }).catch(() => null);
}
