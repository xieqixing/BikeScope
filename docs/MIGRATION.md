# v1 → v2 迁移与归档说明

## 1. Git 基线

```bash
git log --oneline
# fb0429a (main) chore: snapshot BikeScope v1 ...
# 当前分支 feature/modern-stack-recent-data
```

`main` 保存 v1 的 **71 个文件**，包括静态仪表盘、UCI 数据、v1 实验结果、论文写作框架、完整论文稿与 PDF 预览。任何时候可回退查看：

```bash
git checkout main -- .        # 只看/取回 v1 文件（会覆盖工作区，请慎用）
git checkout main            # 切回 v1 分支
git checkout feature/modern-stack-recent-data
```

## 2. 目录对照

| v1（冻结归档，本分支保留但不再修改） | v2（活动代码） |
|---|---|
| `web/index.html` + `app.js` + `core.js` + `style.css` | `apps/web/`（Vite + React + TS 组件） |
| 无服务端，`file://` 直开 | `apps/server/`（REST API + 静态托管） |
| `web/dataset.js` / `web/experiment.js` | `data/processed/*.json`（schema v2）+ `v2-results/*.analysis.json` |
| `src/analyze.js`（硬编码 2011/2012 划分） | `packages/analysis/`（按 extent 比例划分） |
| `core.js` 内的规则智能体 | `packages/agent/`（规则 + DeepSeek provider） |
| `results/`、`figures/`（v1 结果/图） | `v2-results/`（新结果/图） |
| `data/.source-workbook.ref/`（200 行截断事故） | `scripts/`（官方下载 + 标准库聚合 + 统一审计） |
| `paper/`、根目录论文文件 | 保留原地不变 |

v1 目录**没有物理移动**，以避免破坏 `paper/stage2/formatted-complete.html` 与论文源稿里写死的 `figures/` 绝对路径，以及用户正在预览的 `期末论文_完整稿.docx`。它们在本分支被定义为只读归档。

## 3. 旧证据的适用范围（重要）

| v1 证据 | 适用对象 | v2 是否复用 |
|---|---|---|
| `results/browser-validation.json`（146 项真实浏览器验收） | v1 静态页面与 v1 文件哈希 | **否**，v2 前端是另一套代码与另一套构建产物 |
| `results/final-engineering-validation.json` | v1 的 `web/dataset.js` 与 `src/analyze.js` | **否** |
| `results/document-validation.json` | 写作框架 Word | 保留，针对辅助文档 |
| `results/complete-paper-validation.json` | `期末论文_完整稿.docx` | 保留，针对 v1 论文稿 |
| `figures/01-11` 图形 | UCI 2011—2012 v1 实验 | 论文稿仍引用；v2 新图在 `v2-results/figures/` |

若把 v1 的哈希报告用于 v2 文件，会得到「不一致」——这是正确行为，不要手改哈希假装通过。v2 的验证来自 `npm test`、`node scripts/build-datasets.mjs` 的审计与 `npm run analyze` 的冻结结果。

## 4. 数值口径不能混用

v1 论文写的是固定划分（2011 训练 / 2012 上半年验证 / 下半年测试）下的五模型结果，主模型 MAE 65.314 未优于 naive 63.940。v2 引擎按数据跨度 60/20/20 自动划分，UCI 在同一引擎下会得到不同的测试集与不同指标（见 `v2-results/summary.json`）。**两版数字不能交叉引用**；若最终用 v2 数据提交论文，需按 `v2-results/` 重写数据集描述、图表、指标与结论。

## 5. 这次改动的边界

已完成：

- git 保存 v1 并创建功能分支；
- 新增近年份官方数据源、聚合管道、统一 schema 与三个适配器；
- 年份无关的时间划分、动态特征与审计；
- React + TS 前端组件化、Node API、静态托管；
- DeepSeek 服务端 provider、工具白名单、输出校验与诚实回退；
- 三套自动化测试、README 与三份契约文档。

仍需你决定/完成：

1. 扩展更多月份：当前已下载并聚合 2024 全年、2025 年 1—3 月、2026 年 1—3 月；官方 S3 在本环境速度较慢，扩展时建议分批下载，脚本支持任意月份范围，`import.months` 会记录实际月份。缺月由审计如实报告缺槽，**不要**人工补零。
2. 真实 DeepSeek 调用验证：需要你自己的 `DEEPSEEK_API_KEY`；本项目未用真实密钥联网调用。
3. 前端构建与端到端浏览器验收：`npm run build` 后请实际打开页面逐项检查图表、筛选与 agent 切换。
4. 论文同步：见第 4 节。
5. 是否公开仓库与选择代码许可证：Citi Bike 原始明细不可再分发，聚合结果与代码许可需你确认。
6. 课程要求的最终 PDF、真实身份信息与 eLearning 提交仍由你完成。
