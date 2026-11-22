# BikeScope v2

面向**任意年代**共享单车需求数据的可视分析工程：React + TypeScript 前端、Node API 服务、统一数据适配器、可复现预测实验，以及可切换的「离线规则智能体 / DeepSeek 大模型」分析链。

当前分支 `feature/modern-stack-recent-data`。**v1 工程文件已从工作区删除**，完整备份仍在 `main` 分支的提交 `fb0429a`（含静态站、旧实验、旧图形与旧说明）；论文交付物按你的要求保留在当前工作区。恢复方法见 `docs/MIGRATION.md`。

## 当前项目结构（删除清理后的唯一权威说明）

```text
BikeScope/
├── apps/
│   ├── web/                    Vite + React + TypeScript 前端（12 个组件，深色主题）
│   │   ├── src/components/     Header / FilterBar / KpiCards / 6 类图表 / ModelPanel / AgentPanel
│   │   ├── src/hooks/          useBikeData（数据集与分析的载入/切换）
│   │   ├── src/lib/            api.ts（后端契约）、stats.ts（纯前端统计）、export.ts
│   │   └── dist/               构建产物，由 apps/server 托管（gitignore）
│   └── server/                 Node 内置 http REST API + 静态托管，默认 127.0.0.1:8787
├── packages/
│   ├── core/                   schema v2、三个适配器、统计函数、按跨度自动划分（双端共用，零依赖）
│   ├── analysis/               审计 → EDA → 动态特征 → Extra-Trees → 五模型对比 → SVG 图
│   └── agent/                  7 个白名单统计工具、规则 provider、DeepSeek provider、回退与输出校验
├── scripts/
│   ├── download-trips.mjs      官方逐月 ZIP 流式下载（内置 https，不缓冲大文件）
│   ├── import_trips.py         ZIP/CSV 聚合为系统级小时需求，输出 schema v2（Python 标准库）
│   ├── build-datasets.mjs      统一审计、刷新 catalog.json；UCI 对照集已固化，缺省源文件时跳过
│   └── browser-validate.py     本地 Edge 真实浏览器端到端验收（15 项）并生成仪表盘截图
├── data/
│   ├── processed/              ✅ 入库：4 个 schema v2 数据集 + catalog.json
│   └── raw/citibike/           ⛔ 不入库：本地下载的原始 ZIP（许可限制，供重跑导入）
├── v2-results/                 ✅ 入库：每个数据集的 analysis.json、28 幅 SVG、summary.json、
│                               validation.json、browser-validation-v2.json、真实页面截图
├── docs/                       ARCHITECTURE（接口契约）、DATA（数据与许可）、
│                               AGENT（DeepSeek 接入）、MIGRATION（v1 备份与恢复）
├── paper/                      📄 论文源稿、排版脚本与中间产物（按你的要求保留）
├── results/                    📄 仅保留两个论文验收 JSON；v1 工程结果已删除
├── 期末论文_写作框架与证据.docx / 期末论文_完整稿.docx / 期末论文_完整稿_预览.pdf
├── 完整论文_交付说明.txt        📄 论文稿的字数、版式、AI 声明与提交步骤
├── package.json                v2 命令入口（已移除 v1 命令）
└── .gitignore                  忽略 node_modules、dist、原始 ZIP、.env 等
```

**已删除的 v1 内容**：`web/`、`src/`、`results/` 中的 v1 实验报告、`figures/`（v1 图形）、`data/.source-workbook.ref/`（旧导入中间件）、UCI 原始 CSV/ZIP 与旧工作簿、4 个 v1 说明文本、`paper/stage2/print-preview.html`。它们只存在于 `main: fb0429a`。

## 快速开始

环境：Node.js ≥ 22、npm、Python ≥ 3.10（仅数据导入用，标准库即可）、本地浏览器。

```bash
npm --prefix apps/web install          # 前端依赖（唯一需要联网安装的步骤）
npm run build                          # 构建前端到 apps/web/dist
npm run dev                            # API + 静态服务，打开 http://127.0.0.1:8787
```

开发模式（热更新）另开终端：`npm run dev:web`（Vite 5173，`/api` 代理到 8787）。

`data/processed/*.json` 与 `v2-results/*.analysis.json` 已入库，**不下载新数据也能完整演示**。

## 扩展数据（可选）

```bash
npm run data:download -- --start 2026-01 --end 2026-03
python scripts/import_trips.py --start 202601 --end 202603 --id citibike-jc-2026 --label "Citi Bike 2026（一季度）"
node scripts/build-datasets.mjs
npm run analyze
curl http://127.0.0.1:8787/api/reload
```

| 数据集 | 年代 | 来源 | 许可 | 天气 |
|---|---|---|---|---|
| `uci-2011-2012` | 2011—2012 | UCI Bike Sharing，DOI `10.24432/C5W894` | CC BY 4.0 | 有 |
| `citibike-jc-2024` | 2024 全年 | Citi Bike System Data（JC/Hoboken） | [Data Sharing Policy](https://citibikenyc.com/data-sharing-policy) | 无 |
| `citibike-jc-2025` | 2025 一季度 | 同上 | 同上 | 无 |
| `citibike-jc-2026` | 2026 一季度 | 同上 | 同上 | 无 |

原始行程明细**不作为独立数据集分发**（许可禁止）；仓库只提交系统级小时聚合。详见 `docs/DATA.md`。

## 接入 DeepSeek

```bash
DEEPSEEK_API_KEY=你的密钥 DEEPSEEK_MODEL=deepseek-chat npm run dev
```

模型只从 7 个白名单工具中选择，服务端执行统计并校验输出；无密钥或失败时诚实回退到规则智能体（界面显示 `usedFallback`）。密钥只在服务端环境变量，前端与仓库都拿不到。详见 `docs/AGENT.md`。

## 命令速查

| 命令 | 作用 |
|---|---|
| `npm test` | 17 项自动化测试（schema / 引擎 / agent，含 DeepSeek 两阶段 mock） |
| `npm run analyze` | 对全部数据集重算审计 / EDA / 实验 / 28 幅 SVG |
| `npm run build` / `npm run dev` / `npm run dev:web` | 构建 / 8787 服务 / 5173 热更新 |
| `python scripts/browser-validate.py` | 15 项真实浏览器验收 + 截图（需服务已启动） |
| `GET /api/health` `/api/datasets` `/api/dataset/:id` `/api/analysis/:id` | 数据接口 |
| `POST /api/agent/query` | 智能体查询（provider=rule 或 deepseek） |
| `GET /api/reload` | 刷新数据集与结果缓存 |

## 验收与边界

`v2-results/validation.json` 记录当前状态：4 个数据集审计与实验全部 `complete`、17/17 单测、15/15 浏览器验收、无 JS 异常与外部请求、前端构建成功。

仍需你决定/完成：

1. 用真实 `DEEPSEEK_API_KEY` 联网验证一次（本环境未配置，deepseek 请求均走回退路径）。
2. 根目录论文稿仍是 **v1（UCI 2011—2012）口径**；若按 v2 数据提交，须用 `v2-results/summary.json` 重写数据集描述、图表与数字。
3. 真实身份、最终 PDF、eLearning 提交；代码许可证与是否公开仓库。

所有结果均为观察性分析：相关性不等于因果；未做用户研究、显著性检验或实时调度；主模型是否优于强基线按各数据集 `comparison.deltaMAE` 判断，不预设结论。
