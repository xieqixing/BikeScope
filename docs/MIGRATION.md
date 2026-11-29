# v1 备份、清理与恢复

## 1. 当前状态（2026-11-22 清理后）

用户要求清理工作区后，当前分支 `feature/modern-stack-recent-data` **只包含 v2 工程与论文交付物**。v1 工程文件已从工作区删除，但完整保存在：

```text
main 分支 · fb0429a
chore: snapshot BikeScope v1 (offline dashboard, reproducible experiment, thesis draft)
71 files changed
```

v2 提交历史：

```text
1fe33fe  feat(v2): recent-year datasets, React+API frontend, DeepSeek agent with rule fallback
fb0429a  chore: snapshot BikeScope v1 ...
```

## 2. 已从工作区删除的 v1 内容

| 删除项 | 原用途 |
|---|---|
| `web/` | v1 静态离线仪表盘（`index.html` / `app.js` / `core.js` / `style.css` / 测试） |
| `src/` | v1 `analyze.js`、`reproduce.js`、`render_figures.py` 及测试 |
| `results/analysis.json`、`experiment.json`、`calc-summary.txt`、`browser-validation.json`、`final-engineering-validation.json` | v1 UCI 实验与工程复验记录 |
| `figures/`（11 张图及 SVG） | v1 论文插图与截图 |
| `data/.source-workbook.ref/`、`data/full-source-workbook.xlsx`、`data/source-workbook.xlsx` | v1 导入中间件、全量/截断工作簿 |
| `data/raw/Readme.txt`、`bike-sharing-dataset.zip`、`hour.csv`、`day.csv` | v1 UCI 原始资料 |
| `运行说明.txt`、`提交自查.txt`、`成果与提交须知.txt`、`项目详解与二次开发指南.md` | v1 工程说明 |
| `paper/stage2/print-preview.html` | 一次性打印预览中间文件 |

## 3. 特意保留的内容

| 保留项 | 理由 |
|---|---|
| `paper/`（除 print-preview.html） | 论文源稿、排版脚本、设计令牌与格式化 HTML |
| `期末论文_写作框架与证据.docx`、`期末论文_完整稿.docx`、`期末论文_完整稿_预览.pdf`、`完整论文_交付说明.txt` | 按你的选择保留的期末论文交付物 |
| `results/complete-paper-validation.json`、`results/document-validation.json` | 上述论文稿的验收记录，不是 v1 工程结果 |
| `data/processed/uci-2011-2012.json` | 已转换为 schema v2 的 UCI **历史对照数据集**，属于 v2 资产，不是 v1 工程文件 |
| `data/raw/citibike/*.zip` | 本地原始下载（gitignore），供 `import_trips.py` 重跑；许可限制不允许入库 |

## 4. 如何恢复某个 v1 文件

Git 里随时可看或取回，不需要重新下载或重算：

```bash
# 查看 main 上的文件树
git ls-tree -r --name-only main

# 查看某个文件内容（不改动工作区）
git show main:web/app.js | head -40

# 恢复单个文件到当前工作区
git checkout main -- web/app.js

# 恢复整个 v1 工程到一个临时目录（不影响当前工作区）
git archive main | tar -x -C <临时目录>

# 彻底切回 v1 分支
git checkout main
```

恢复后若把 v1 文件放回当前 v2 分支，注意：`package.json` 中的 v1 命令已移除，且 `scripts/build-datasets.mjs` 只有在检测到 `web/dataset.js` 时才会重新转换 UCI 数据集（目前 UCI v2 JSON 已固化，日常运行不需要它）。

## 5. 数值口径提醒

v1 论文稿使用固定划分（2011 训练 / 2012 上半年验证 / 2012 下半年测试），主模型 MAE 65.314 未优于 naive 63.940。v2 引擎按数据跨度 60/20/20 划分，同一份 UCI 数据会得到不同测试集与指标（`v2-results/summary.json` 中为 MAE 62.289 vs 65.566）。**两版数字不能交叉引用**；若最终用 v2 数据提交论文，必须重写数据集描述、图表与结论。

## 6. 本次清理后仍需你完成

- 真实 `DEEPSEEK_API_KEY` 联网验证（配置入口已统一到根目录 `.env`，模板 `.env.example` 入库）；
- 论文口径同步：本次已把系统实现、配置与复现章节同步到 v2 工程；实验数字与图表仍是 v1 冻结口径，若采用 v2 数据仍须整体重写；
- 最终 PDF、真实身份信息与 eLearning 提交；
- 代码许可证与是否公开仓库（Citi Bike 原始明细不可再分发）。
