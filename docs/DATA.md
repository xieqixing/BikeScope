# 数据、许可与「任意年代」适配

## 1. 为什么换数据

原 v1 使用 UCI Bike Sharing（2011—2012），年代久远且字段字典写死在代码里：`SPLITS` 硬编码 2011/2012，`weathersit`、`temp` 等列被假定一定存在。v1 工程已从工作区删除（备份在 `main: fb0429a`）；v2 把 UCI 数据转成 schema v2 后**固化为历史对照集**，新增 Citi Bike 官方近年份数据，并把「年份」从代码里彻底移除。

选择 Citi Bike System Data 的 Jersey City / Hoboken 分区（`JC-YYYYMM-...`）有三点理由：

1. 官方逐月发布，2024—2026 连续可得，属于真实的近几年数据；
2. 单月 ZIP 仅约 1.4—4.6 MB（NYC 主系统单月 300 MB—1 GB），适合课程工程与课堂复现；
3. 字段含 `started_at` 与 `member_casual`，可聚合出系统级小时需求与用户拆分，且不含个人身份信息。

## 2. 数据来源与下载

| 项 | 内容 |
|---|---|
| 官方页面 | `https://citibikenyc.com/system-data` |
| 文件索引 | `https://tripdata.s3.amazonaws.com/index.html` |
| 命名 | `JC-YYYYMM-citibike-tripdata.csv.zip` 或 `JC-YYYYMM-citibike-tripdata.zip`（两种命名混用，脚本都会尝试） |
| 许可 | `https://citibikenyc.com/data-sharing-policy` |
| 对照集 | UCI Bike Sharing，DOI `10.24432/C5W894`，CC BY 4.0 |

```bash
npm run data:download -- --start 2024-01 --end 2025-03
npm run data:download -- --start 2026-01 --end 2026-03 --concurrency 3
```

脚本 `scripts/download-trips.mjs` 用 Node 内置 `https` **流式**写盘，支持重定向、ZIP 头校验、已存在文件跳过、SHA-256 记录与 `data/raw/citibike/manifest-*.json`。网络较慢时可调 `--timeout 600000`、`--concurrency 3`。

### 许可边界（必须遵守）

Data Sharing Policy 允许把数据用于任何合法目的、并可作为非商业分析/报告的源材料，但**禁止把数据作为独立数据集托管、发布、分发或出售**。因此：

- `data/raw/citibike/*.zip` 与解压出的 CSV **不入库**（`.gitignore` 已排除）；
- 仓库只提交 `data/processed/*.json` 中的**系统级小时聚合计数**；
- 每个数据集的 `source.url` / `source.license` / `source.note` 保留署名与限制说明；
- 若公开发布仓库，请再次核对当时的官方条款，不要上传原始行程明细。

## 3. 聚合口径

`scripts/import_trips.py`（Python 标准库）逐月读取 ZIP 内 CSV：

- 只使用 `started_at` 与 `member_casual` 两列；
- 按**源数据本地日历日期 + 小时**分组计数（不转换 UTC，不推断运营时区）；
- `cnt` = 该小时出发次数；`member_casual=member` → `registered`，`casual` → `casual`；
- `weekday` 采用 JS 约定（周日=0）；`workingday` 仅按周末近似（0/1），因为行程明细没有法定假日表；
- `yearIndex`、`dayOfYear`、`elapsedDays` 由该数据集的**起始年份**计算；
- 天气列一律 `null`，`season=null`，`holiday=0` 并标注近似；
- `day` 表由同一批小时记录按日聚合，不作独立外部导入；
- `import.rawRecords` / `rejectedRecords` / `months` / `sourceFiles[].sha256` 全部记录，可追溯。

> `member` 与 UCI 的 `registered` 语义不完全等同，跨年代比较用户构成时必须说明这一点。

**跨月边界**：官方月度文件偶尔包含相邻月份（或跨年）的少量行程，因此 `extent` 可能比请求月份多 1 天，例如 2025 年 1—3 月文件的实际范围是 `2024-12-31..2025-03-31`。这是源数据的真实边界，不是导入错误；`import.months` 记录实际使用的文件，`audit.extent` 记录实际观测范围。

**无行程小时**：按行程计数聚合时，某个小时若没有任何出发记录，就不会生成该小时的行。`audit.missingSlots` 会如实报告（2024 全年 35 个、2025 一季度 38 个、2026 一季度 101 个），系统一律按「未记录 ≠ 零需求」处理，不补零；论文里不能把这些小时直接解释为零需求。

## 4. 统一 schema v2 与能力探测

所有适配器输出同一结构（完整定义见 `docs/ARCHITECTURE.md`）。`packages/core/src/schema.mjs` 的 `auditDataset()` 会重新计算：

- `extent`：数据实际最小/最大日期，不读代码里的年份常量；
- `expectedSlots` / `missingSlots` / `missingSlotTimestamps`：完整日历网格中未记录的小时，**不补零**；
- `duplicateKeys`、`identityViolations`（`cnt = casual + registered`）、`reconciliationMismatchDays`（day 表 vs 小时求和）；
- `capabilities`：从**实际列和值**推断 `hasWeather` / `hasTemperature` / `hasUserSplit` / `hasWorkingday` / `hasHoliday` / `hasStation`，而不是从数据集名字猜。

审计出现阻断项 → `status: blocked`，不训练、不出图，只写原因。

## 5. 三个适配器

| 适配器 | 文件 | 用途 |
|---|---|---|
| UCI v1 → v2 | `packages/core/src/adapters.mjs::fromUciV1` | 可从外部提供的 v1 `dataset.js` 沙箱读入，保留官方 `day.csv` 作独立勾稽；当前对照集已固化为 `data/processed/uci-2011-2012.json`，日常运行无需源文件 |
| Citi Bike 行程 → v2 | `fromCitiBikeTrips` | Node 端可直接从行程行数组聚合（测试与二次开发用）；生产导入由 Python 脚本完成，输出同一 schema |
| 任意 CSV 映射 | `fromMappedRows` | 传入列名映射即可接入新城市/新年代；缺列自动置 null 并推导日历字段 |

## 6. 时间划分不再绑定年份

`packages/core/src/splits.mjs::inferSplits()` 按 `extent` 的实际天数切分：默认 60% 训练 / 20% 验证 / 20% 测试，边界取整到自然日，跨度不足 45 天（`MIN_SPAN_DAYS`）拒绝训练。划分结果写入 `experiment.split` 与 `splitPolicy`；所有模型共用同一测试小时集合并用 `testRowHash` 断言。

因此 2011—2012、2024—2025、2026 的数据集可以跑**完全相同**的引擎，只是特征集合、可用对照模型和数值不同。

## 7. 字段缺失时系统怎么做

| 情况 | 处理 |
|---|---|
| 无天气字段 | 前端隐藏环境/天气视图并显示「该数据集不含天气字段」；`sanitizeFilters` 忽略天气筛选；分析引擎不构造天气特征、不生成回顾天气模型、天气分层返回空数组 |
| 无用户拆分 | 构成图隐藏，类别切换回退 `cnt`，`registeredShare` 为 null |
| 无法定假日表 | `workingday` 按周末近似，图注与 agent 证据明确标注 |
| 缺小时记录 | 保留缺槽列表，均值分母用真实 n，折线断线，不插值 |
| 字段字典 | UCI 对照集统一采用随包 `Readme.txt`：季节／天气编码标注中文名称，展示层按 41／50／100／67 倍分母换算为 ℃、℃、%、km·h⁻¹；底层保留归一化原值，未采用 UCI 网页的另一套公式 |

## 8. 新增一个任意年代的数据集

1. 准备原始文件到 `data/raw/`（不要提交）；
2. 写或配置一个适配器输出 `data/processed/<id>.json`，至少含 `schemaVersion`、`id`、`label`、`source`、`capabilities`、`hour.columns/rows`、`day.columns/rows`；
3. `npm run data:build`（即 `node scripts/build-datasets.mjs`）统一审计并刷新 `catalog.json`；
4. `npm run analyze` 生成 `v2-results/<id>.analysis.json` 与 SVG；
5. `GET /api/reload` 或重启服务；前端数据集下拉框自动出现新条目。

## 9. 复现与验证

```bash
npm test                     # 42 项自动化测试（server 配置 / schema / 引擎 / 智能体）
npm run data:build
npm run analyze
```

`v2-results/summary.json` 汇总每个数据集的 extent、划分、五模型指标、主模型相对 naive 的 `deltaMAE` 与图形数量。**任何数值以该文件为准**，不要在论文里沿用 v1 的 65.314。
