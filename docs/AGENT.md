# Agent：规则智能体与 DeepSeek 接入

## 1. 两种 provider

| provider | 运行环境 | 网络 | 输出 |
|---|---|---|---|
| `rule`（默认） | 服务端本地 | 无 | 白名单正则意图 → 本地统计工具 → 证据卡与局限 |
| `deepseek` | 服务端代理 | 仅 `api.deepseek.com` | 模型规划工具 → 服务端执行 → 模型写报告 → 服务端校验 |

前端只调用同源 `POST /api/agent/query`，永远拿不到密钥。结果里的 `provider` 与 `usedFallback` 决定界面徽章，**规则结果不会被标成大模型输出**。

## 2. 配置

推荐把配置写进根目录 `.env`（模板为 `.env.example`，`.env` 不入库）：

```dotenv
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_MODEL=deepseek-chat
DEEPSEEK_TIMEOUT_MS=20000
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
| `DEEPSEEK_TIMEOUT_MS` | `20000` | 单次请求超时（1000—120000 ms），超时回退 |

`apps/server/src/config.mjs` 统一读取并校验上述变量，密钥不会进入前端、日志或 `GET /api/agent/status`。该接口返回 `configured`、`model`、**实际生效的** `endpoint`、`tools`、`fallback` 与隐私说明，**不返回密钥**。服务端口 `PORT`/`HOST` 也在同一份 `.env` 中，Vite 代理自动跟随。

## 3. 两阶段工作流（真实 agent 但工具受限）

```
用户问题 + 聚合上下文
      │ ① Planner：DeepSeek JSON 输出，只允许从 allowedTools 选一个工具名
      ▼
服务端校验工具名 ∈ 白名单 → 在本地真实数据上执行统计工具
      │ ② Statistician：executeTool()（模型不接触原始逐行记录）
      ▼
evidence（服务端算出的数字）
      │ ③ Reporter：把 evidence 交给 DeepSeek 写中文报告
      ▼
服务端校验输出 schema、强制拼接局限声明 → 返回统一结果
```

`steps` 字段如实列出四步。模型**不能**执行代码、不能访问 URL、不能指定任意工具；工具名不在 `TOOL_NAMES` 中立即中止并回退。

## 4. 白名单统计工具

`packages/agent/src/tools.mjs` 固定 7 个：

| 工具 | 作用 |
|---|---|
| `demand_summary` | 当前筛选样本数、总量、均值、观测日、用户构成 |
| `peak_hour` | 小时均值最高/最低及各自真实分母 n |
| `day_type_compare` | 工作日 / 非工作日观察性比较 |
| `environment_relation` | 天气分组（标签按随包 `Readme.txt`）与气温 ℃／湿度 % 相关；无天气字段时返回诚实空态 |
| `anomaly_days` | 日总量 Tukey 1.5×IQR 候选 |
| `data_quality` | 全量审计计数与当前筛选样本 |
| `model_metrics` | 读取冻结实验指标，不重训 |

## 5. 输出校验与回退

统一结果结构（见 `docs/ARCHITECTURE.md`）：

```json
{
  "ok": true, "provider": "deepseek", "usedFallback": false,
  "intent": "peak", "title": "...", "evidence": [{"label":"高峰分母 n","value":730}],
  "report": "...", "warning": "统计关联不代表因果；...",
  "steps": ["Planner: ...", "Statistician: ...", "Verifier: ...", "Reporter: ..."],
  "usage": {"plan": {...}, "report": {...}}
}
```

以下任一情况自动回退到 `rule`，并置 `usedFallback=true`、`fallbackReason=安全短文本`：

- 无 `DEEPSEEK_API_KEY`；
- 网络错误、超时、429 / 5xx；
- 规划输出不是合法 JSON、工具名不在白名单或明确拒绝；
- 报告输出不是合法 JSON；
- 模型返回可疑结构。

服务端只把**聚合统计与来源元信息**发给模型（`buildContext().compact` 含 KPI、前 3 个高峰小时、日类型均值、审计计数），不发送原始行程、站点标识或任何个人信息。`warning` 强制包含「统计关联不代表因果」，不信任模型自称的局限声明。

## 6. 前端表现

`AgentPanel` 提供 provider 切换、预设问题、四步流程、证据卡、报告导出；`usedFallback` 时显示「已回退到离线规则智能体」并显示原因。不会显示「正在思考」之类的伪状态，也不会把规则结果包装成 LLM 结论。

## 7. 换成其它 OpenAI 兼容 provider

`packages/agent/src/providers/deepseek.mjs` 只依赖 `fetch` 与 OpenAI 兼容的 `/chat/completions` 请求体。复制该文件改 `DEFAULT_ENDPOINT` / 默认模型，并在 `packages/agent/src/index.mjs` 注册新 provider 即可；`toolSchemas()` 已提供标准 function-calling schema，可按需启用。请勿在前端直接调用任何模型服务。

## 8. 测试

```bash
npm test          # 29 项，含服务端配置与 .env 加载
```

智能体测试覆盖：白名单拒绝越界/多意图、天气字段诚实空态、实验未就绪不伪造指标、未知工具拒绝、无密钥与失败调用回退、两阶段 mock、规划器 `category` 的白名单校验与字段缺失回退、密钥不出现在任何返回或状态里。

> 本项目**没有**用真实密钥做过联网调用验证；未配置密钥时所有 `deepseek` 请求都会走回退路径。接入自己的密钥后请自行核对平台模型名、计费与数据出境政策，并按学校课程要求说明 AI 使用方式。
