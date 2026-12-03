# BikeScope v2 架构与契约

本文件是 v2 的唯一接口契约。所有新代码必须遵守，避免 v1 里「一个 HTML 打天下」的耦合。

## 1. 目录职责

| 路径 | 职责 | 运行时 |
|---|---|---|
| `apps/web/` | Vite + React + TypeScript 前端，组件化图表与交互 | 浏览器，`npm run dev:web` |
| `apps/server/` | Node 内置 `http` 的 REST API + 静态托管 `apps/web/dist` | Node 22，`npm run dev` |
| `apps/server/src/env.mjs`、`config.mjs` | 零依赖 `.env` 加载与配置校验；服务端唯一配置入口（外部环境变量优先） | Node 22，启动时 |
| `apps/server/test/` | 配置解析、安全默认值与 `.env` 优先级单测 | Node 22，`npm test` |
| `.env.example` / `.env` | 配置模板（入库，含全部变量说明）/ 本地配置（gitignore，不入库） | 启动时读取 |
| `packages/core/` | 统一数据集 schema、来源适配器、统计函数、时间划分；浏览器与 Node 共用，零依赖 | 双端 ESM |
| `packages/analysis/` | 审计、EDA、动态特征、Extra-Trees、模型对比、SVG 图形 | Node ESM |
| `packages/agent/` | 规则智能体 + DeepSeek provider + 白名单统计工具 + 输出校验 | Node ESM（服务端） |
| `scripts/` | 数据下载、解压聚合、统一审计与浏览器验收 | Node / Python 标准库 |
| `data/raw/` | 官方原始文件，**不入库**（许可限制） | 本地 |
| `data/processed/` | 聚合后的统一 schema v2 JSON，可入库 | 只读产物 |
| `v2-results/` | 新数据的审计、实验、图形与验收记录 | 只读产物 |
| `docs/` | 架构、数据、智能体、迁移说明 | 文档 |
| `paper/`、根目录论文文件 | 论文交付物（按用户选择保留），见 `docs/MIGRATION.md` | 只读归档 |
| `results/` | 仅两个论文验收 JSON，v1 工程结果已删除 | 只读归档 |

## 2. 统一数据集 schema v2

```json
{
  "schemaVersion": "bikescope.dataset.v2",
  "id": "citibike-jc-2024-2026",
  "source": {
    "name": "...", "url": "...", "license": "...",
    "period": "2024-01..2026-10", "granularity": "hour",
    "note": "系统级小时聚合；不含个人身份信息"
  },
  "capabilities": {
    "hasWeather": false,
    "hasUserSplit": true,
    "hasStation": true,
    "hasHoliday": false,
    "timezone": "America/New_York",
    "tzPolicy": "按源数据本地日历键聚合，不转换为 UTC",
    "normalization": { "temp": null, "hum": null, "windspeed": null }
  },
  "extent": ["2024-01-01", "2026-10-31"],
  "hour": { "columns": ["dteday", "hr", "..."], "rows": [["2024-01-01", 0, "..."]] },
  "day": { "columns": ["dteday", "..."], "rows": [["2024-01-01", "..."]] },
  "audit": { "rawRecords": 0, "rejectedRecords": 0, "missingSlots": 0, "missingSlotTimestamps": [], "reconciliation": {} },
  "import": { "generatedAt": "...", "months": [], "sourceFiles": [], "policy": "..." }
}
```

### 2.1 为什么需要 capabilities

v1 的字段字典写死了 2011–2012 UCI 的 17 列，并硬编码 `SPLITS` 为 2011/2012。v2 必须适配任意年代和任意来源：

- `hasWeather=false` → 前端隐藏天气视图并写明「该数据集不含天气字段」，分析引擎不构造天气特征、不跑回顾天气模型。
- `hasUserSplit=false` → 用户构成视图隐藏，`casual/registered` 为 null，但 `cnt` 仍可用。
- `hasHoliday=false` → `workingday` 只按周末推断，并在图注标注近似口径，不冒充官方假日表。
- `normalization` / `dictionary` 记录采用的字段字典（UCI 对照集为随包 `Readme.txt`）与换算分母；底层数据保留归一化值，展示层换算为摄氏度／百分比，两者不混用。
- `extent` 由数据实际最小/最大日期计算，所有时间划分、月份轴、年份索引都从它推导。

### 2.2 最小必需列

`dteday`、`hr`、`cnt` 是必需列；其余列允许为 null。`cnt` 必须为非负整数。若 `casual + registered` 都存在，则要求 `cnt = casual + registered`，否则记为审计违例。`columns` 与 `rows` 用列式表头 + 行数组，保持 v1 兼容，便于同一套统计函数复用。

## 3. 适配器

| 适配器 | 输入 | 输出 |
|---|---|---|
| `uci` | UCI `hour.csv` / `day.csv`（2011–2012，CC BY 4.0） | schema v2，`hasWeather=true`；底层保留归一化值，季节／天气标签与物理单位按随包 `Readme.txt` |
| `citibike` | Citi Bike 月度 trip CSV（2024–2026，官方 Data Sharing Policy） | 按 `started_at` 聚合成小时/日，`member_casual` 映射为 `casual/member`，`hasWeather=false` |
| `generic` | 任意 CSV + 列映射配置 | schema v2，按配置探测能力 |

**许可边界**：Citi Bike 的 Data Sharing Policy 禁止把数据作为独立数据集再分发。因此 `data/raw/citibike/*.zip` 不入库；只有系统级小时聚合计数（分析结果）写入 `data/processed/`，用于非商业课程分析，并保留来源与许可署名。UCI 数据按 CC BY 4.0 署名。

## 4. 后端 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务状态、可用数据集 id、agent provider、DeepSeek 是否已配置 |
| GET | `/api/datasets` | 数据集元信息列表（含 extent、capabilities、来源） |
| GET | `/api/dataset/:id` | 完整 schema v2 数据 |
| GET | `/api/analysis/:id` | 该数据集的审计、EDA、实验（冻结结果） |
| POST | `/api/agent/query` | `{datasetId, provider, query, filters}` → 统一结果结构 |
| GET | `/api/agent/status` | 当前 provider、模型名、实际生效端点、是否配置密钥、隐私说明 |
| POST | `/api/reload` | 刷新数据集与结果缓存（GET 保留兼容，但 POST 语义正确） |
| GET | `/*` | 静态托管 `apps/web/dist`，SPA 回退到 index.html |

统一配置：端口、监听地址与智能体密钥全部从根目录 `.env`（模板 `.env.example`）读取，shell/CI 中已导出的变量优先；`PORT`/`HOST` 同时驱动 Vite 开发代理。服务端对非法数值、非 http/https 端点回退安全默认值；请求体限制 64 KiB 且只接受 JSON，非法路径、超大请求体分别返回 400/413，其余内部错误只回传「服务端内部错误」并在服务端记录，不泄露路径、堆栈或上游响应。

统一 agent 结果：

```json
{
  "ok": true,
  "provider": "rule",
  "usedFallback": false,
  "intent": "peak",
  "title": "...",
  "evidence": [{ "label": "高峰小时", "value": 17 }],
  "report": "...",
  "warning": "统计关联不代表因果",
  "steps": ["Planner: ...", "Statistician: ...", "Verifier: ...", "Reporter: ..."],
  "usage": null
}
```

## 5. Agent 约束

- DeepSeek 只在服务端调用，密钥仅从 `DEEPSEEK_API_KEY`（根目录 `.env` 或外部环境变量）读取，绝不进入前端、日志或仓库。
- 请求使用官方 OpenAI 兼容端点 `https://api.deepseek.com/chat/completions`，模型从 `DEEPSEEK_MODEL` 读取，端点/超时均可配置并经校验；非法端点回退官方值。
- 规划器可选给出 `category`（`cnt`/`casual`/`registered`），服务端校验白名单与数据集能力后才传给统计工具；无用户拆分字段时回退 `cnt`，不产生 NaN 证据。
- 只允许模型调用 `packages/agent/src/tools.mjs` 导出的白名单统计工具；服务端执行工具、校验输出 schema，不执行模型返回的代码或 URL。
- 输出必须带证据、样本量、局限声明；无法解析或越界时回退到规则智能体，并置 `usedFallback=true`。
- 无密钥、超时、429、网络失败 → 规则回退，前端明确显示，不伪造大模型回答。
- 发送给模型的内容只包含当前筛选下的聚合统计与来源元信息，不包含原始逐行程记录，不发送任何个人身份信息。

## 6. 时间划分（不再硬编码年份）

`packages/core/src/splits.mjs` 按数据实际 `extent` 推导：

```
总跨度 D 天 → 训练 60%、验证 20%、测试 20%（按自然日边界取整）
```

若跨度不足 `MIN_SPAN_DAYS`（当前为 45 天）则拒绝训练并说明原因。划分结果写入 `experiment.split`，所有模型共用同一测试小时集合并断言哈希一致。这样 UCI 2011–2012 与 Citi Bike 2024–2026 都能跑同一套引擎。

## 7. 运行方式

```bash
cp .env.example .env               # 本地配置（不入库），默认值即可离线运行
npm --prefix apps/web install      # 仅前端依赖
npm test                           # 42 项单测
npm run data:download              # 下载官方月度包到本地（不入库）
python scripts/import_trips.py     # 聚合为 data/processed/*.json
npm run data:build                 # 统一审计并刷新 catalog.json
npm run analyze                    # 生成 v2-results/（图形只渲染一次）
npm run build                      # 构建前端到 apps/web/dist
npm run dev                        # 启动 API + 托管前端，端口取 .env 的 PORT
curl -X POST http://127.0.0.1:8787/api/reload    # 数据更新后刷新缓存
npm run validate                   # 可选：15 项真实浏览器验收（可用 --url 指定地址）
# 开发模式另开终端：npm run dev:web （Vite 5173，/api 代理到 .env 指定的 API 端口）
```

在 `.env` 中填入 `DEEPSEEK_API_KEY=...` 即启用真实大模型 provider；不设置也可以完整演示（自动使用规则智能体）。`.env` 中的值不会覆盖 shell/CI 已导出的同名变量。
