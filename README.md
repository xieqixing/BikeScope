# BikeScope v2

面向**任意年代**共享单车需求数据的可视分析工程：React + TypeScript 前端、Node API 服务、统一数据适配器、可复现预测实验，以及可切换的「离线规则智能体 / DeepSeek 大模型」分析链。

> v1（静态离线 HTML + 2011—2012 UCI 数据 + 期末论文稿）已完整保存在 git 的 `main` 分支，提交号 `fb0429a`；当前工作分支是 `feature/modern-stack-recent-data`。v1 目录在本仓库中保留为**只读归档**，见 `docs/MIGRATION.md`。

## 三个核心变化

| 诉求 | v1 | v2 |
|---|---|---|
| 数据太旧 | 仅 UCI 2011—2012 | 新增 Citi Bike 官方 2024—2026 逐月数据（按本地时间聚合为小时需求），UCI 保留为历史对照；适配器支持任意年份与任意来源 |
| 没有真 agent | 本地白名单规则统计 | 服务端接入 DeepSeek 官方 OpenAI 兼容接口，模型只选工具、服务端执行统计并校验输出；无密钥或失败自动回退规则智能体并明确标注 |
| 结构不清晰、只有静态 HTML | 根目录一堆散文件 | `apps/web`（Vite/React/TS 组件化）+ `apps/server`（REST API + 静态托管）+ `packages/*`（双端共享核心）+ `scripts`（数据管道）+ `docs`（契约） |

## 快速开始

环境：Node.js ≥ 22、npm、Python ≥ 3.10（仅数据导入用，标准库即可）、本地浏览器。

```bash
# 1. 前端依赖（只有这一处需要联网安装）
npm --prefix apps/web install

# 2. 下载官方近年份月度包（原始 ZIP 不入库，见「数据与许可」）
npm run data:download -- --start 2024-01 --end 2025-03
npm run data:download -- --start 2026-01 --end 2026-03

# 3. 解压并聚合为统一 schema v2
python scripts/import_trips.py --start 202401 --end 202503 --id citibike-jc-2024-2025 --label "Citi Bike 2024—2025"
python scripts/import_trips.py --start 202601 --end 202603 --id citibike-jc-2026 --label "Citi Bike 2026（一季度）"

# 4. 生成 UCI 对照数据集、统一审计、数据集目录
node scripts/build-datasets.mjs

# 5. 对全部数据集重跑审计 / EDA / 预测实验 / SVG 图
npm run analyze

# 6. 构建前端并启动服务
npm run build
npm run dev
# 浏览器打开 http://127.0.0.1:8787
```

开发模式（前端热更新）另开一个终端：

```bash
npm run dev:web     # Vite 5173，/api 自动代理到 8787
```

不下载新数据也可以完整演示：`npm run build && npm run dev` 会加载已入库的 `data/processed/*.json` 与 `v2-results/*.analysis.json`。

## 接入 DeepSeek

```bash
# Git Bash / macOS / Linux
DEEPSEEK_API_KEY=你的密钥 DEEPSEEK_MODEL=deepseek-chat npm run dev

# PowerShell
$env:DEEPSEEK_API_KEY="你的密钥"; $env:DEEPSEEK_MODEL="deepseek-chat"; npm run dev
```

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 空 | 只从服务端环境变量读取；**绝不写入前端、日志或仓库** |
| `DEEPSEEK_MODEL` | `deepseek-chat` | 按 DeepSeek 平台当前可用模型名调整，例如 `deepseek-v4-flash` |
| `DEEPSEEK_ENDPOINT` | `https://api.deepseek.com/chat/completions` | 官方 OpenAI 兼容端点 |
| `DEEPSEEK_TIMEOUT_MS` | 20000 | 单次请求超时 |
| `PORT` | 8787 | API / 静态服务端口 |

前端「规则智能体 / DeepSeek」切换后，界面会显示真实 `provider`；若回退则显示「已回退到离线规则智能体」。没有密钥时不会伪造大模型回答。详见 `docs/AGENT.md`。

## 数据与许可

| 数据集 | 年代 | 来源 | 许可 | 是否含天气 |
|---|---|---|---|---|
| `uci-2011-2012` | 2011—2012 | UCI Bike Sharing，DOI `10.24432/C5W894` | CC BY 4.0 | 是（源归一化值，不做摄氏换算） |
| `citibike-jc-2024-2025` | 2024—2025 | Citi Bike System Data（Jersey City / Hoboken 分区） | [Data Sharing Policy](https://citibikenyc.com/data-sharing-policy) | 否 |
| `citibike-jc-2026` | 2026 年一季度 | 同上 | 同上 | 否 |

**重要**：Citi Bike 的许可允许把数据作为非商业分析的源材料，但**禁止把原始行程明细作为独立数据集再分发**。因此 `data/raw/citibike/*.zip` 已在 `.gitignore` 中排除，仓库只提交**系统级小时聚合计数**（分析结果），并保留来源与许可署名。原始文件请自行从官方页面下载。天气字段缺失时界面明确显示「该数据集不含天气字段」，不填零、不伪造。

统一 schema、能力探测（`hasWeather` / `hasUserSplit` / `hasHoliday`）、任意年份时间划分与新增数据源的方法见 `docs/DATA.md` 与 `docs/ARCHITECTURE.md`。

## 目录结构

```
apps/web/            Vite + React + TS：组件化图表、筛选联动、导出、AgentPanel
apps/server/         node:http REST API + 静态托管 dist
packages/core/       schema v2、适配器、统计函数、按跨度自动划分（双端共用，零依赖）
packages/analysis/   审计、EDA、动态特征、Extra-Trees、五模型对比、SVG 图
packages/agent/      白名单统计工具、规则 provider、DeepSeek provider、回退与输出校验
scripts/             官方数据下载、ZIP 聚合导入、UCI 转换、统一审计
data/raw/            原始文件（不入库）
data/processed/      schema v2 数据集（聚合结果，入库）
v2-results/          审计 / 实验 / 图形 / 摘要
docs/                架构契约、数据、智能体、迁移说明
web/ src/ results/ figures/ paper/   v1 冻结归档（只读，见 docs/MIGRATION.md）
```

## 命令速查

| 命令 | 作用 |
|---|---|
| `npm test` | 三套自动化测试（schema / 引擎 / 智能体） |
| `npm run analyze` | 重算全部数据集结果与 SVG 图 |
| `npm run build` | 构建前端到 `apps/web/dist` |
| `npm run dev` / `npm run dev:web` | 后端 8787 / 前端 5173 |
| `npm run v1:validate` | 只读复验 v1 工程（旧归档，路径见迁移文档） |
| `python scripts/browser-validate.py` | 本地 Edge 真实浏览器端到端验收（15 项，生成 v2 仪表盘截图） |
| `GET /api/health` `/api/datasets` `/api/dataset/:id` `/api/analysis/:id` | 数据接口 |
| `POST /api/agent/query` | 智能体查询 |
| `GET /api/reload` | 重新扫描 `data/processed` 并清空分析缓存 |

## 与论文的关系

根目录的 `期末论文_完整稿.docx` / `期末论文_完整稿_预览.pdf` 是 **v1 数据与实验**的论文稿（UCI 2011—2012、五模型 MAE 65.314 等）。v2 采用按数据跨度自动划分，指标会随数据集变化；**若最终用 v2 的新数据提交，论文中的数据集描述、图表和数字必须按 `v2-results/summary.json` 重写**，不能混用两版口径。新数据集的许可限制与 AI 辅助声明也需写入论文。

所有结果均为观察性分析：相关性不等于因果，未做用户研究、显著性检验或实时调度；主模型是否优于强基线以每次实验的 `comparison.deltaMAE` 为准，不预设结论。
