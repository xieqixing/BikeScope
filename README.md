# BikeScope v2

面向**任意年代**共享单车需求数据的可视分析工程：React + TypeScript 前端、Node API 服务、统一数据适配器、可复现预测实验，以及支持**开放式自然语言提问、自动规划多工具分析**的「离线规则智能体 / DeepSeek 大模型」双引擎分析链。

当前分支 `feature/modern-stack-recent-data`。**v1 工程文件已从工作区删除**，完整备份仍在 `main` 分支的提交 `fb0429a`（含静态站、旧实验、旧图形与旧说明）；论文交付物按你的要求保留在当前工作区。恢复方法见 `docs/MIGRATION.md`。

## 项目结构与目录约定

```text
BikeScope/
├── .vscode/                    本地编辑器配置（gitignore）
├── .workbuddy/                 WorkBuddy 项目记录与配置（gitignore，保留本地文件）
├── apps/
│   ├── web/                    Vite + React + TypeScript 前端（12 个组件，深色主题）
│   │   ├── src/components/     Header / FilterBar / KpiCards / 6 类图表 / ModelPanel / AgentPanel
│   │   ├── src/hooks/          useBikeData（数据集与分析的载入/切换）
│   │   ├── src/lib/            api.ts（后端契约）、stats.ts（纯前端统计）、export.ts
│   │   └── dist/               构建产物，由 apps/server 托管（gitignore）
│   └── server/                 Node 内置 http REST API + 静态托管，默认 127.0.0.1:8787
│       ├── src/config.mjs       统一读取根目录 .env，校验端口/超时/端点
│       ├── src/env.mjs          零依赖 .env 解析（外部环境变量优先，不打印值）
│       └── test/                服务端配置与 .env 加载单测
├── packages/
│   ├── core/                   schema v2、三个适配器、统计函数、按跨度自动划分（双端共用，零依赖）
│   ├── analysis/               审计 → EDA → 动态特征 → Extra-Trees → 五模型对比 → SVG 图
│   └── agent/                  8 个白名单工具、开放式提问自动规划、规则 provider、DeepSeek provider、回退与输出校验
├── scripts/
│   ├── download-trips.mjs      官方逐月 ZIP 流式下载（内置 https，不缓冲大文件）
│   ├── import_trips.py         ZIP/CSV 聚合为系统级小时需求，输出 schema v2（Python 标准库）
│   ├── build-datasets.mjs      统一审计、刷新 catalog.json；UCI 对照集已固化，缺省源文件时跳过
│   └── browser-validate.py     本地 Edge 真实浏览器端到端验收（15 项）并生成仪表盘截图
├── data/
│   ├── processed/              入库：4 个 schema v2 数据集 + catalog.json
│   └── raw/citibike/           不入库：本地下载的原始 ZIP（许可限制，供重跑导入）
├── v2-results/                 本地分析产物（gitignore）：analysis.json、SVG、summary.json、
│                               验收 JSON 与页面截图；分析结果和图形由 npm run analyze 生成
├── docs/                       ARCHITECTURE（接口契约）、DATA（数据与许可）、
│                               AGENT（DeepSeek 接入）、MIGRATION（v1 备份与恢复）
├── paper/                      本地论文源稿、排版脚本与中间产物（gitignore）
├── results/                    本地论文交付与验收产物（gitignore）
│   ├── 期末论文_完整稿.docx     当前论文 Word 交付稿
│   ├── complete-paper-validation.json
│   └── document-validation.json
├── .env.example                入库：配置模板，逐项说明全部变量
├── .env                        不入库：本地配置（含可选密钥），由模板复制
├── package.json                v2 命令入口（已移除 v1 命令与不存在的脚本）
└── .gitignore                  本地配置、论文与结果目录、依赖、构建缓存和原始数据的忽略规则
```

**已删除的 v1 内容**：`web/`、`src/`、`results/` 中的 v1 实验报告、`figures/`（v1 图形）、`data/.source-workbook.ref/`（旧导入中间件）、UCI 原始 CSV/ZIP 与旧工作簿、4 个 v1 说明文本、`paper/stage2/print-preview.html`。它们只存在于 `main: fb0429a`。

## Git 忽略与文件管理

以下规则只匹配项目根目录下的文件夹，并忽略其中全部内容：

```gitignore
/.vscode/
/.workbuddy/
/paper/
/results/
/v2-results/
```

- 源码保留在 `apps/`、`packages/`、`scripts/`，工程说明保留在 `docs/`，可分发的聚合数据保留在 `data/processed/`。
- 编辑器与助手配置放在 `.vscode/`、`.workbuddy/`；论文源稿放在 `paper/`，论文交付与验收文件放在 `results/`，分析结果与图形放在 `v2-results/`。这些目录仅作为本地资料或输出目录保留，不需要移动或删除。
- `.env`、依赖、构建产物、缓存与原始行程数据继续忽略；`.env.example` 仍允许提交。
- **已有跟踪文件不会因新增忽略规则自动退出版本管理。** 上述五个目录的历史跟踪文件已通过 `git rm -r --cached` 从 Git 索引移除，本地现有文件保留；后续修改与新增文件均被忽略。取消跟踪不会清除旧提交中的内容。

## 快速开始

环境：Node.js ≥ 22、npm、Python ≥ 3.10（仅数据导入用，标准库即可）、本地浏览器。

```bash
cp .env.example .env                   # 生成本地配置（默认值即可离线运行）
npm --prefix apps/web install          # 前端依赖（唯一需要联网安装的步骤）
npm run analyze                        # 生成本地 v2-results 分析结果与图形
npm run build                          # 构建前端到 apps/web/dist
npm run dev                            # API + 静态服务，打开 http://127.0.0.1:8787
```

所有配置集中在根目录 `.env`（模板为 `.env.example`）：`PORT`、`HOST` 与可选的 `DEEPSEEK_*`。服务端启动时自动加载；shell/CI 中已导出的同名变量优先。Vite 开发代理会跟随 `.env` 的 `PORT`/`HOST`，不再写死 8787；密钥只留在服务端，不会进入前端产物。

开发模式（热更新）另开终端：`npm run dev:web`（Vite 5173，`/api` 代理到 `.env` 指定的 API 端口）。

`data/processed/*.json` 已入库，**不下载新数据也能完整演示**；`v2-results/` 已取消跟踪并加入忽略规则，不再随当前版本分发。首次运行需执行 `npm run analyze`，它会从聚合数据重新生成分析 JSON、汇总和 SVG。若缺少分析结果，API 会返回 `not-ready`，预测与智能体分析不能完整展示；在服务运行期间重算后，可调用 `POST /api/reload`（也兼容 GET）刷新缓存。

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

## 字段字典（UCI 对照集）

UCI 数据集网页与随包 `Readme.txt` 对 `temp`/`atemp` 归一化公式给出不同说法。本项目**统一采用随包 `Readme.txt`**，不再把差异悬置：季节 1—4 标为春／夏／秋／冬；`weathersit` 1—4 标为晴／少云、雾／多云、小雨／小雪、大雨／冰雪雾；展示层按 `temp×41 ℃`、`atemp×50 ℃`、`hum×100 %`、`windspeed×67 km/h` 换算。未采用 UCI 网页的 `(t−t_min)/(t_max−t_min)`（temp：−8/+39；atemp：−16/+50）。定义集中在 `packages/core/src/dictionary.mjs`，前端镜像在 `apps/web/src/lib/dictionary.ts` 并由单测保证一致；底层数据仍保存归一化原值，换算只影响图表标注与图注，不改变审计、Pearson r 或冻结实验指标。

## 接入 DeepSeek（可选）

在 `.env` 中填写 `DEEPSEEK_API_KEY=你的密钥`，重启 `npm run dev`；也可用 shell 变量临时覆盖：

```bash
DEEPSEEK_API_KEY=你的密钥 npm run dev   # 外部变量优先于 .env
```

`.env.example` 列出全部变量与默认值；`.env` 不会入库，请不要把真实密钥写进 `.env.example` 或提交到仓库。两个引擎都支持不带关键词的开放式提问（如「根据这个数据集能分析出什么结论？」）：规则引擎无需密钥即自动规划 7 个工具并生成六节综合结论，DeepSeek 引擎自主组合工具并撰写深度报告；报告数字只出自服务端证据，推断须标注为假设。`DEEPSEEK_MAX_TOOLS` / `DEEPSEEK_MAX_TOKENS` / `DEEPSEEK_TEMPERATURE` / `DEEPSEEK_DEEP_PROFILE` 控制分析深度，推理型模型需给足 token 预算。无密钥或失败时诚实回退到规则智能体（界面显示 `usedFallback`）。详见 `docs/AGENT.md`。

## 命令速查

| 命令 | 作用 |
|---|---|
| `npm test` | 42 项自动化测试（server 配置 / schema / 引擎 / agent，含开放式提问规划与深度报告 mock） |
| `npm run analyze` | 对全部数据集重算审计 / EDA / 实验 / 28 幅 SVG（图形只渲染一次） |
| `npm run data:build` | 重新审计数据集并刷新 `catalog.json` |
| `npm run build` / `npm run dev` / `npm run dev:web` | 构建 / `.env` 指定端口的服务 / 5173 热更新 |
| `npm run validate` | 15 项真实浏览器验收 + 截图（需服务已启动；可用 `--url` 或 `BIKESCOPE_URL` 指定地址） |
| `GET /api/health` `/api/datasets` `/api/dataset/:id` `/api/analysis/:id` | 数据接口 |
| `POST /api/agent/query` | 智能体查询（provider=rule 或 deepseek） |
| `POST /api/reload`（GET 兼容） | 刷新数据集与结果缓存 |

## 验收与边界

`v2-results/validation.json` 记录清理时的状态：4 个数据集审计与实验全部 `complete`、17/17 单测（现已扩充为 29/29）、15/15 浏览器验收、无 JS 异常与外部请求、前端构建成功。该 JSON 是冻结验收记录，不随本次优化改写。

本次工程优化要点：配置统一到 `.env`（服务端与 Vite 代理共用）、服务端请求/路径/错误处理加固、图形标签 XML 转义、适配器按日历排序、空样本 EDA 不误报离群、分析 CLI 只渲染一次图形、下载脚本参数校验与临时文件清理、浏览器验收脚本跨平台。测试由 17 项扩充到 42 项，`npm test` 与 `npm run build` 均通过；已用真实服务验证开放式提问：离线引擎 7 工具 / 42 条证据 / 6 节 1169 字，DeepSeek 引擎 4 工具 / 31 条证据 / 6 节 2380 字。

仍需你决定/完成：

1. 用真实 `DEEPSEEK_API_KEY` 联网验证一次（本环境未配置，deepseek 请求均走回退路径）。
2. `results/期末论文_完整稿.docx` 与 `paper/` 中论文源稿的**实验数字与图表仍按 v1（UCI 2011—2012）冻结口径说明**；若按 v2 数据提交，须先执行 `npm run analyze`，再用 `v2-results/summary.json` 核对并重写数据集描述、图表与数字。两版数字不能交叉引用。
3. 真实身份、最终 PDF、eLearning 提交；代码许可证与是否公开仓库。

所有结果均为观察性分析：相关性不等于因果；未做用户研究、显著性检验或实时调度；主模型是否优于强基线按各数据集 `comparison.deltaMAE` 判断，不预设结论。
