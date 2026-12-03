# Agent：规则智能体与 DeepSeek 接入

## 1. 两种 provider

| provider | 运行环境 | 网络 | 输出 |
|---|---|---|---|
| `rule`（默认） | 服务端本地 | 无 | 开放式提问 → 自动规划 7 个工具 → 六节可复算综合结论；单主题问题走对应工具 |
| `deepseek` | 服务端代理 | 仅配置的 OpenAI 兼容端点 | 模型自主组合多个白名单工具 → 服务端执行并汇总多维聚合画像 → 模型写分节深度报告 → 服务端校验 |

前端只调用同源 `POST /api/agent/query`，永远拿不到密钥。结果里的 `provider` 与 `usedFallback` 决定界面徽章，**规则结果不会被标成大模型输出**。

## 2. 配置

推荐把配置写进根目录 `.env`（模板为 `.env.example`，`.env` 不入库）：

```dotenv
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_MODEL=deepseek-chat
DEEPSEEK_TIMEOUT_MS=120000
DEEPSEEK_MAX_TOOLS=5
DEEPSEEK_MAX_TOKENS=8000
DEEPSEEK_TEMPERATURE=0.3
DEEPSEEK_DEEP_PROFILE=true
```

也可以只在 shell 中临时覆盖（外部环境变量优先于 `.env`）：

```bash
DEEPSEEK_API_KEY=sk-... npm run dev
```

| 变量 | 默认 | 备注 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 空 | 未配置时 `deepseek` 请求立即回退到 `rule`，`fallbackReason` 写明「未配置 DEEPSEEK_API_KEY」 |
| `DEEPSEEK_MODEL` | `deepseek-chat` | 按官方平台当前模型名调整；DeepSeek 模型名会更新，请核对 `https://api-docs.deepseek.com/` |
| `DEEPSEEK_ENDPOINT` | `https://api.deepseek.com/chat/completions` | OpenAI 兼容端点；服务端只接受 http/https，非法值回退官方端点 |
| `DEEPSEEK_TIMEOUT_MS` | `120000` | 单次请求超时（1000—180000 ms）：六节长报告实测约 20—60 秒；低于 60000 会被自动提升，超时/网络抖动/429/5xx 自动重试一次，两次都失败才回退 |
| `DEEPSEEK_MAX_TOOLS` | `5` | 一次分析最多组合几个白名单工具（1—8）；服务端会额外补 `deep_profile`，所以模型最多选 `MAX_TOOLS-1` 个 |
| `DEEPSEEK_MAX_TOKENS` | `8000` | Reporter 阶段输出 token 上限（600—12000）。**推理型模型会先消耗 1500—3000+ token 用于隐藏思考**，实测 6000 仍可能截断；截断时自动用精简提示重试一次（四节、≤600 字），不要调得过低 |
| `DEEPSEEK_TEMPERATURE` | `0.3` | 采样温度（0—2）；偏低更稳定，偏高更发散 |
| `DEEPSEEK_DEEP_PROFILE` | `true` | 是否强制把多维聚合画像提供给模型；关闭后模型只能看到自己选中的工具证据，报告会明显变浅 |

`apps/server/src/config.mjs` 统一读取并校验上述变量，非法值回退安全默认值；密钥不会进入前端、日志或 `GET /api/agent/status`。状态接口返回 `configured`、`model`、**实际生效的** `endpoint`、`tools`、完整 `toolCatalog`、`analysis`（上述深度参数）与隐私说明，**不返回密钥**。服务端口 `PORT`/`HOST` 也在同一份 `.env` 中，Vite 代理自动跟随。

## 3. 多工具编排与深度报告工作流

```
用户问题 + 聚合上下文 + 工具目录
      │ ① Planner：开放式提问一律自动规划（规则引擎固定 7 工具；模型输出 JSON 组合 1—N 个工具 + 分析重点）
      ▼
服务端过滤工具名 ∈ 白名单，并强制补 deep_profile
      │ ② Statistician：逐个 executeTool()，全部在本地真实数据上执行
      ▼
汇总证据卡 + 多维聚合画像（evidencePack）
      │ ③ Verifier：校验工具名、字段能力、样本分母与「筛选/冻结」两类口径
      ▼
      │ ④ Reporter：模型据此写六节中文报告（JSON sections）
      ▼
服务端校验结构、强制拼接局限声明 → 返回统一结果
```

**开放式提问不再被拒绝。** 早期实现要求问题恰好命中一个关键词，否则返回「请求不在白名单内」。现在 `detectIntent()` 把「无关键词」与「多个关键词」都判定为 `mode: "comprehensive"`：`COMPREHENSIVE_TOOLS` 固定七个工具，规则引擎据此生成六节综合结论；DeepSeek Planner 的系统提示也明确说明开放式问题不是拒绝理由，需自行拆解分析重点。问题长度上限由 200 字放宽到 500 字。只有明确要求执行代码、联网或读取外部数据、删除/修改数据、查询个人身份、证明因果关系或预测未来的请求才被拒绝。这一改动使智能体在**没有密钥、没有网络**的课程演示环境中也能展示完整的自主规划能力。

模型**不能**执行代码、不能访问 URL、不能指定任意工具；非法工具名会被过滤，全部非法时整次请求回退。报告中的数字**只能引用 evidencePack 里服务端已算好的值**，不得推算或新增；交叉解读、结构性观察与解释属于推断，必须用「可能／假设／待验证」标注，不作因果断言。`warning` 由服务端强制拼接「统计关联不代表因果」，不信任模型自称的局限声明。

`deep_profile` 画像包含：当前筛选下的 24 小时均值曲线、「工作日／非工作日 × 深夜/早高峰/午间/晚高峰/其余」交叉、星期与月度趋势、分位数分布、用户构成、天气分组与温湿度相关、日总量离群候选、全量审计计数，以及**全局冻结实验**的分层误差、置换重要性与局限。全部为聚合统计，不含原始逐行记录；冻结部分明确标注不受筛选影响、不重训。

### 3.1 一次调用到底发生在哪里（可直接自检）

以选中 DeepSeek 并提问「分析当前高峰，并说明工作日与天气的差异」为例（真正的联网动作只有第 3、5 步）：

1. 浏览器执行 `apps/web/src/lib/api.ts::postAgentQuery()`，向同源 `POST /api/agent/query` 发送 `{datasetId, provider: "deepseek", query, filters}`。请求体里**没有密钥**。
2. 输入问题上限为 500 字（`AGENT_QUERY_LIMIT`），允许完整的自然语言描述；`apps/server/src/index.mjs` 校验请求体后调用 `runAgent()`；`apps/server/src/config.mjs::deepseekConfig()` 从根目录 `.env` 读取密钥、模型、端点与深度参数。`buildContext()` 生成只含聚合统计的 `ctx.compact`（KPI、前 6 个高峰小时、日类型、月度趋势、分位数、审计计数、冻结实验摘要、完整工具目录）。
3. `packages/agent/src/providers/deepseek.mjs::callApi()` **第 1 次 `fetch`**：以 `Authorization: Bearer <密钥>` 发 `{"model":..., "messages":[Planner 系统提示, {query, allowedTools, toolCatalog, maxTools, context}], "max_tokens":1200, "response_format":{"type":"json_object"}}`，要求模型输出 `{"tools":[...], "category":"...", "intent":"...", "focus":"...", "reason":"..."}`；系统提示明确告知「开放式问题与多个主题都不是拒绝理由，应组合覆盖面最广的工具集」。
4. 服务端过滤并去重工具名、补 `deep_profile`，逐个执行 `executeTool()`；模型不接触原始逐行记录，不执行代码。
5. `callApi()` **第 2 次 `fetch`**：把汇总证据卡、完整画像与规则说明作为 `evidencePack` 交给 Reporter 系统提示，`max_tokens` 取 `DEEPSEEK_MAX_TOKENS`，生成 `{"title", "sections":[...], "report", "warning"}`；服务端校验结构并强制拼接局限声明。
6. 超时、网络抖动与 429/5xx 由 `callApi()` 自动重试一次；4xx 与无密钥不重试。报告 JSON 被 `max_tokens` 截断时，Reporter 阶段自动改用精简提示（四节、≤600 字）再请求一次，重试次数写入 `usage.retries`。只有这些措施都失败（或工具越界、JSON 始终非法）才由 `runAgent()` 捕获并回退到 `ruleAnalyze()`，结果带 `usedFallback: true` 与 `fallbackReason` / `error`。**由于规则引擎同样支持开放式分析，回退后用户仍会拿到完整的六节综合结论**，不会退化成一句拒绝文本。截断时错误文本会明确提示「请调大 DEEPSEEK_MAX_TOKENS 后重试」。

判断是否真的联网调用，看返回值的三个字段：`provider: "deepseek"` 且 `usedFallback: false` 且 `usage.plan/report` 有 token，才是两次真实调用成功；`provider: "rule"` 且 `usedFallback: true` 表示回退（原因见 `error`）；`provider: "rule"` 且 `usedFallback: false` 表示本来就选了离线规则引擎。真实推理模型还会返回 `reasoning_content`，其 token 计入 `completion_tokens`，可在 `usage` 里看到 `reasoning_tokens`。

```bash
# 1) 看后端实际生效的配置（不返回密钥）
curl -s http://127.0.0.1:8787/api/agent/status | python3 -m json.tool

# 2) 手动发起一次 DeepSeek 查询，观察 tools / sections / usage / steps
curl -s -X POST http://127.0.0.1:8787/api/agent/query \
  -H 'Content-Type: application/json' \
  -d '{"datasetId":"uci-2011-2012","provider":"deepseek","query":"分析当前高峰，并说明工作日与天气的差异","filters":{}}' \
  | python3 -m json.tool
```

前端「调用链路与引擎状态」折叠区展示同一份状态接口数据、六步链路与本次结果的实际引擎／回退原因；「本轮调用的工具与提供给模型的聚合数据」折叠区列出实际执行的工具、证据卡数量与画像分组数。`DEEPSEEK_MODEL` 必须与平台当前可用模型名一致，否则第 1 次 `fetch` 会返回 4xx 并立即回退。

## 4. 白名单统计工具

`packages/agent/src/tools.mjs` 固定 8 个：

| 工具 | 作用 |
|---|---|
| `demand_summary` | 当前筛选样本数、总量、均值、观测日、用户构成 |
| `peak_hour` | 小时均值最高/最低及各自真实分母 n |
| `day_type_compare` | 工作日 / 非工作日观察性比较 |
| `environment_relation` | 天气分组（标签按随包 `Readme.txt`）与气温 ℃／湿度 % 相关；无天气字段时返回诚实空态 |
| `anomaly_days` | 日总量 Tukey 1.5×IQR 候选 |
| `data_quality` | 全量审计计数与当前筛选样本 |
| `model_metrics` | 读取冻结实验指标，不重训 |
| `deep_profile` | 多维聚合画像（24 小时、日类型×时段、星期/月度、分位数、用户构成、天气、审计、冻结实验分层与置换重要性），产出 `dossier` 供 Reporter 深度分析 |

工具参数只有 `category ∈ {cnt, casual, registered}`；无用户拆分字段时服务端强制回退到 `cnt`，不产生 NaN 证据。

## 5. 输出校验与回退

统一结果结构（见 `docs/ARCHITECTURE.md`）：

```json
{
  "ok": true, "provider": "deepseek", "usedFallback": false,
  "intent": "peak", "focus": "通勤双峰与日类型差异", "title": "...",
  "evidence": [{"label":"高峰分母 n","value":730}],
  "sections": [{"heading":"核心发现","body":"..."}, {"heading":"交叉解读","body":"..."}],
  "report": "【核心发现】\n...\n\n【交叉解读】\n...",
  "warning": "统计关联不代表因果；...",
  "steps": ["Planner: ...", "Statistician: ...", "Verifier: ...", "Reporter: ..."],
  "tools": ["demand_summary", "peak_hour", "day_type_compare", "environment_relation", "deep_profile"],
  "verification": ["本轮执行 5 个白名单工具…", "汇总 29 条证据卡与 1 份多维聚合画像…"],
  "evidencePackSummary": {"tools": [...], "evidenceCards": 29, "dossierAvailable": true, "aggregateGroups": {...}},
  "usage": {"plan": {...}, "report": {...}, "maxTokens": 8000, "retries": 0}
}
```

`sections` 为空时前端回退显示 `report` 纯文本（规则引擎就是这种情况）。

以下任一情况在自动重试（超时/网络/429/5xx）与报告截断时的精简提示重试都失败后，才回退到 `rule`，并置 `usedFallback=true`、`fallbackReason=安全短文本`：

- 无 `DEEPSEEK_API_KEY`；
- 网络错误、超时、429 / 5xx；
- 规划输出不是合法 JSON、工具全部越界或明确拒绝；
- 报告输出不是合法 JSON、或被 `max_tokens` 截断；
- 模型返回可疑结构或所有工具执行失败。

服务端只把**聚合统计与来源元信息**发给模型（`ctx.compact` + 各工具的 evidence + `deep_profile` 的 dossier），不发送原始行程、站点标识或任何个人信息。

## 6. 前端表现

`AgentPanel` 提供 provider 切换、预设问题（首项为「综合结论」开放式提问）、四步流程、证据卡、分节报告与报告导出；输入框上限 500 字，结果区显示「分析计划：自动调用 N 个工具 · 分析重点 · N 节结构化结论」；`sections` 存在时按编号卡片渲染六节正文，否则显示纯文本 `report`。新增的「本轮调用的工具与提供给模型的聚合数据」折叠区让「模型究竟看到了什么」本身可复查；用量折叠区展示两次真实调用的 token。`usedFallback` 时显示「已回退到离线规则智能体」并显示原因，不会显示「正在思考」之类的伪状态，也不会把规则结果包装成 LLM 结论。

## 7. 换成其它 OpenAI 兼容 provider

`packages/agent/src/providers/deepseek.mjs` 只依赖 `fetch` 与 OpenAI 兼容的 `/chat/completions` 请求体。复制该文件改 `DEFAULT_ENDPOINT` / 默认模型，并在 `packages/agent/src/index.mjs` 注册新 provider 即可；`toolSchemas()` 已提供标准 function-calling schema，可按需启用。请勿在前端直接调用任何模型服务。

## 8. 测试

```bash
npm test          # 42 项，含服务端配置与 .env 加载
```

智能体测试覆盖：超时/网络抖动自动重试、4xx 不重试、报告截断后精简降级重试、超时下限保护、开放式提问自动规划、多主题综合报告、冻结实验对照结论、query 长度上限、越界操作仍拒绝、天气字段诚实空态、实验未就绪不伪造指标、未知工具拒绝、无密钥与失败调用回退、多工具编排 mock、深度画像不含原始行、结构化分节报告、非法工具混排过滤、关闭深度画像、`max_tokens` 可配置、报告被截断时给出可调参的回退原因、密钥不出现在任何返回或状态里。

> 已用真实服务与真实密钥验证**不含任何关键词的开放式提问**「根据这个 2024 全年数据你能分析出来什么结论？」：**离线规则引擎**自动执行 7 个工具、汇总 42 条证据，生成 6 节、1169 字的确定性综合结论；**DeepSeek 引擎**自主写出覆盖总量、节律、工作日差异、月度趋势、分位数、用户构成、异常日与冻结实验的分析重点，选择 4 个工具、汇总 31 条证据，生成 6 节、2380 字报告。两者数字均有出处、推断均标注为假设。修复超时与截断后，在默认 8787 端口连续两次真实调用同一开放式问题均返回 `provider: "deepseek"`、`usedFallback: false`、`retries: 0`（6 节、1290—1689 字）。该验证只覆盖一个开放式问题与两个引擎，未做多问题、多模型的系统性评测，也不构成性能基准。接入自己的密钥后请自行核对平台模型名、计费与数据出境政策，并按学校课程要求说明 AI 使用方式。
