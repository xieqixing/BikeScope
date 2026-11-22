'use strict';
// 工程入口：只读复算 dataset.js；只允许首次新建最终验证 JSON。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const A = require('./analyze.js');
const ROOT = path.resolve(__dirname, '..');
const REPORT = 'results/final-engineering-validation.json';
const EXTRACT = 'C:/Users/xqx/.workbuddy/plugins/cache/workbuddy-builtin/workbuddy-sheetagent/5.11.1-wb.42981686.g212b937c.h878990373291/skills/workbuddy-sheet-generation/scripts/extract.py';
const SUITES = ['web/core.test.js', 'src/analyze.test.js', 'src/reproduce.test.js'];
const NEW_FILES = ['package.json', 'src/reproduce.js', 'src/reproduce.test.js', '运行说明.txt', '提交自查.txt', REPORT];
const INPUTS = ['web/dataset.js', 'web/experiment.js', 'web/index.html', 'web/app.js', 'web/core.js', 'web/style.css', 'src/analyze.js', 'src/render_figures.py', 'results/analysis.json'];
const local = relative => path.join(ROOT, relative);
const json = relative => JSON.parse(fs.readFileSync(local(relative), 'utf8'));
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const fingerprint = relative => { const bytes = fs.readFileSync(local(relative)); return { sha256: sha(bytes), bytes: bytes.length }; };
function close(actual, expected) {
  if (typeof expected === 'number') return typeof actual === 'number' && Number.isFinite(actual) && Number.isFinite(expected)
    && Math.abs(actual - expected) <= Math.max(1e-9, 1e-9 * Math.max(Math.abs(actual), Math.abs(expected)));
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => close(actual[i], v));
  if (expected && typeof expected === 'object') return actual !== null && typeof actual === 'object' && !Array.isArray(actual)
    && Object.entries(expected).every(([k, v]) => Object.hasOwn(actual, k) && close(actual[k], v));
  return actual === expected;
}
function reportStructure(report) {
  assert.equal(report.schemaVersion, 'bikescope.browser-validation.v1');
  assert.equal(report.status, 'pass');
  assert.equal(report.dataKind, 'real');
  assert(Number.isFinite(Date.parse(report.startedAtUTC)) && Date.parse(report.finishedAtUTC) >= Date.parse(report.startedAtUTC));
  assert(Array.isArray(report.realTests) && report.realTests.length > 0);
  for (const t of report.realTests) {
    assert.equal(t.status, 'pass', t.name);
    assert.equal(t.dataKind, 'real', t.name);
    assert(Object.hasOwn(t, 'actual') && Object.hasOwn(t, 'expected'), t.name);
    assert(close(t.actual, t.expected), t.name + ' 的 actual/expected 不一致');
  }
  assert.equal(report.summary.realPassed, report.realTests.length);
  assert.equal(report.summary.realFailed, 0);
  assert.deepEqual(report.summary.failures, []);
  assert(!report.executionError);
  assert.equal(report.summary.artifactCount, report.artifacts.length);
  assert.equal(report.summary.syntheticSuitesPassed, report.syntheticSuites.length);
  for (const suite of report.syntheticSuites) {
    assert.equal(suite.dataKind, 'synthetic');
    assert.equal(suite.status, 'pass');
    assert.equal(suite.exitCode, 0);
    assert(Number.isInteger(suite.passedChecks) && suite.passedChecks > 0);
  }
  for (const name of INPUTS) assert(report.inputs[name], '报告缺少输入指纹：' + name);
  return { realPassed: report.realTests.length, realFailed: 0, artifactCount: report.artifacts.length,
    historicalSyntheticSuites: report.syntheticSuites.map(s => ({ name: s.name, passedChecks: s.passedChecks, status: s.status })) };
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'timing' && k !== 'software' && !k.endsWith('Seconds')).map(([k, v]) => [k, stable(v)]));
}
function checkList() {
  const checks = [];
  return { checks, run(name, fn) { try { const detail = fn(); checks.push({ name, status: 'pass', ...(detail === undefined ? {} : { detail }) }); }
    catch (error) { checks.push({ name, status: 'fail', error: error.message }); } } };
}
function evidence() {
  const report = json('results/browser-validation.json'), c = checkList();
  let summary;
  c.run('现有真实浏览器报告结构、逐项值及计数自洽', () => { summary = reportStructure(report); return summary; });
  for (const [relative, recorded] of Object.entries(report.inputs)) c.run('现有证据输入指纹：' + relative, () => {
    assert(INPUTS.includes(relative), '不接受清单外路径');
    const current = fingerprint(relative); assert.deepEqual(current, recorded); return current;
  });
  const seen = new Set();
  for (const artifact of report.artifacts) c.run('现有图形证据：' + artifact.path.split(/[\\/]/).pop(), () => {
    const normalized = artifact.path.replace(/\\/g, '/');
    assert(normalized.includes('/figures/'), '证据应位于 figures');
    const relative = 'figures/' + normalized.split('/').pop();
    assert(!seen.has(relative), '重复产物'); seen.add(relative);
    const bytes = fs.readFileSync(local(relative));
    assert.equal(sha(bytes), artifact.sha256); assert.equal(bytes.length, artifact.bytes);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR');
    assert.equal(bytes.readUInt32BE(16), artifact.pixelWidth); assert.equal(bytes.readUInt32BE(20), artifact.pixelHeight);
    if (artifact.source) {
      const source = 'figures/' + artifact.source.split(/[\\/]/).pop();
      assert(source.endsWith('.svg')); assert.equal(fingerprint(source).sha256, artifact.sourceSha256);
    }
    return { file: relative, sha256: artifact.sha256, bytes: bytes.length, width: artifact.pixelWidth, height: artifact.pixelHeight, kind: artifact.kind };
  });
  c.run('证据产物类别完整：2张截图与9幅SVG对应PNG', () => {
    assert.equal(report.artifacts.filter(a => a.kind === 'real-dashboard-screenshot').length, 1);
    assert.equal(report.artifacts.filter(a => a.kind === 'real-agent-evidence-screenshot').length, 1);
    assert.equal(report.artifacts.filter(a => a.kind === 'real-svg-browser-rasterization').length, 9);
  });
  c.run('既有实验与报告中冻结指标一致', () => {
    const e = json('results/experiment.json');
    assert.equal(e.status, 'complete'); assert.equal(e.schemaVersion, report.experiment.schemaVersion);
    assert.deepEqual(e.metrics, report.experiment.metrics); assert.deepEqual(e.split, report.experiment.split);
    assert.deepEqual(e.input, report.experiment.input); assert.equal(e.errors.length, report.experiment.dailyErrorRows);
    assert.equal(e.predictions.length, report.experiment.hourPredictionRows);
    assert.equal(e.input.sha256, report.inputs['web/dataset.js'].sha256);
  });
  return { status: c.checks.every(t => t.status === 'pass') ? 'pass' : 'fail', method: '复核既有报告和本地哈希，不重跑浏览器，不证明报告不可伪造', browserRerun: false,
    report: { file: 'results/browser-validation.json', ...fingerprint('results/browser-validation.json'), recordedEnvironment: report.environment, startedAtUTC: report.startedAtUTC, finishedAtUTC: report.finishedAtUTC }, summary, checks: c.checks };
}
function reproduce() {
  const start = performance.now(), loaded = A.loadDataset(local('web/dataset.js'));
  const savedAnalysis = json('results/analysis.json'), savedExperiment = json('results/experiment.json');
  const { analysis, experiment } = A.analyzeData(loaded.data), c = checkList();
  c.run('输入仅为既有dataset.js且指纹一致', () => {
    assert.equal(savedAnalysis.input.sha256, loaded.sha256); assert.equal(savedAnalysis.input.bytes, loaded.bytes);
    assert.deepEqual(savedExperiment.input, savedAnalysis.input);
  });
  c.run('只读重算全量审计与EDA完全一致', () => {
    assert.equal(savedAnalysis.status, 'complete'); assert.deepEqual(analysis.audit, savedAnalysis.audit);
    assert.deepEqual(analysis.eda, savedAnalysis.eda); assert.deepEqual(analysis.source, savedAnalysis.source);
  });
  c.run('默认参数六次拟合与全部冻结实验结果一致', () => {
    assert(experiment, '审计阻断，没有实验');
    const regenerated = { ...experiment, input: savedAnalysis.input };
    assert.deepEqual(stable(regenerated), stable(savedExperiment));
  });
  c.run('九幅SVG在内存中逐字节复现', () => {
    assert(experiment); const graphics = A.figures(analysis, experiment);
    assert.equal(Object.keys(graphics).length, 9);
    for (const [name, content] of Object.entries(graphics)) assert.equal(content, fs.readFileSync(local('figures/' + name), 'utf8'), name);
    assert.deepEqual(Object.keys(graphics).map(n => 'figures/' + n), savedAnalysis.figures);
  });
  const main = experiment?.metrics.find(m => m.id === 'main'), naive = experiment?.metrics.find(m => m.id === 'seasonal_naive');
  return { status: c.checks.every(t => t.status === 'pass') ? 'pass' : 'fail', method: '调用现有analyzeData与figures在内存中完整复算；不调用有写盘副作用的analyze.main', input: { file: 'web/dataset.js', sha256: loaded.sha256, bytes: loaded.bytes },
    excludedFromEquality: ['software（运行环境）', 'timing 与所有 *Seconds 实测时长'], checks: c.checks,
    rows: { hour: analysis.audit.hour.rawRows, day: analysis.audit.day.rawRows, missingHourlySlots: analysis.audit.missingHourlySlots, reconciledDays: analysis.audit.reconciliation.matchedDays },
    split: experiment?.split, metrics: experiment?.metrics.map(m => ({ id: m.id, n: m.n, MAE: m.MAE, RMSE: m.RMSE, R2: m.R2, WAPE: m.WAPE })),
    comparison: main && naive ? { mainMAE: main.MAE, naiveMAE: naive.MAE, deltaMAE: main.MAE - naive.MAE, relativeMAEImprovement: (naive.MAE - main.MAE) / naive.MAE,
      note: '主模型MAE劣于上周naive，RMSE略优；不声称全面优胜。天气模型仅为回顾性条件估计。' } : null,
    rollingBoundary: experiment?.leakageAssertions.rollingProtocol, seconds: (performance.now() - start) / 1000, artifactsWritten: [] };
}
function runTests() {
  return SUITES.map(file => {
    const start = performance.now(), args = ['--test', '--test-reporter=tap', local(file)];
    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, shell: false });
    const output = result.stdout || '', count = label => { const match = output.match(new RegExp('^# ' + label + ' (\\d+)\\r?$', 'm')); return match ? Number(match[1]) : null; };
    const counts = Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(label => [label, count(label)]));
    return { file, command: [process.execPath, ...args], dataKind: 'synthetic', status: result.status === 0 && counts.tests > 0 && counts.pass === counts.tests && counts.fail === 0 && counts.cancelled === 0 && counts.skipped === 0 && counts.todo === 0 ? 'pass' : 'fail',
      exitCode: result.status, signal: result.signal, error: result.error?.message, counts, seconds: (performance.now() - start) / 1000, stdout: output, stderr: result.stderr || '',
      note: file === 'src/analyze.test.js' ? '保留系统临时目录bikescope-engine-test-*的合成dataset.js夹具；不执行清理删除，不写业务产物。' : '合成夹具功能测试，不是实测业务数据或用户实验。' };
  });
}
function importPlan(extract = process.env.BIKESCOPE_EXTRACT_SCRIPT || EXTRACT) {
  const script = path.resolve(extract), exists = fs.existsSync(script), text = exists ? fs.readFileSync(script, 'utf8') : '';
  const limit = text.match(/^_XL_MAX_ROWS_PER_SHEET\s*=\s*(\d+)/m), blockers = [];
  if (!exists) blockers.push('官方extract脚本不可用；需定位安装环境中的同一官方脚本，不安装包或自行替代解析。');
  if (!limit || !text.includes('def _extract_delimited(')) blockers.push('官方接口未经确认，不能声称命令可执行。');
  const targets = ['data/.source-workbook.ref/hour-full', 'data/.source-workbook.ref/day-full', 'data/full-source-workbook.xlsx', 'web/dataset.js'];
  for (const name of targets) if (fs.existsSync(local(name))) blockers.push('保留既有路径，不覆盖：' + name);
  blockers.push('当前仅固化计划，CSV/Excel内容任务必须重新由workbuddy-sheetagent接管。');
  const wrapper = "import runpy,sys; ns=runpy.run_path(sys.argv[1]); ns['main'].__globals__['_XL_MAX_ROWS_PER_SHEET']=20000; sys.argv=[sys.argv[1],sys.argv[2],'-o',sys.argv[3]]; ns['main']()";
  return { status: 'not-executed', executableInCurrentScope: false, mode: '只打印官方extract流程，不读取CSV/Excel、不执行Python、不新建提取目录或md文件',
    officialScript: { path: script, exists, ...(exists ? { sha256: sha(Buffer.from(text)), defaultMaxRowsIncludingHeader: limit ? Number(limit[1]) : null } : {}) },
    oldWorkbook: { file: 'data/source-workbook.xlsx', allowedAsInput: false, reportedDataRows: 199, basis: '用户明确提供；未打开工作簿重新计数', action: '原位保留，仅说明，禁止作为输入' },
    steps: ['通过workbuddy-sheetagent在单独的新复现工程中处理数据内容，不复制或移动当前工程文件。', '通过runpy加载官方extract并仅调整行数上限20000；调用原官方main，不实现CSV解析或统计。20000足够本项目参考行数，不是通用无限全量模式。',
      '官方CSV分支使用Python标准库；不调用XLSX分支。版本与入口需核对，禁止安装缺失依赖。', '官方提取材料按hour-full/day-full目录命名交给原build.py；已有全量XLSX会触发FileExistsError，缺openpyxl会触发pip安装，当前禁止直接执行。',
      '只有内容任务通道获准且全部输出为新路径、openpyxl已可用，才能由该通道执行build；之后从生成dataset.js运行Node实验。'],
    commandTemplates: ['hour', 'day'].map(name => ({ table: name, program: 'python', arguments: ['-c', wrapper, script, '<新复现工程>/data/raw/' + name + '.csv', '<新复现工程>/data/.source-workbook.ref/' + name + '-full'], executed: false })),
    originalBuild: { file: 'data/.source-workbook.ref/build.py', executed: false, requires: '已有openpyxl；目标full-source-workbook.xlsx不存在；dataset.js为未占用的新派生路径；父目录存在' }, blockers };
}
function inventory(directory = ROOT, prefix = '') {
  const files = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name, full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('不跟随符号链接：' + relative);
    if (entry.isDirectory()) Object.assign(files, inventory(full, relative + '/'));
    else if (entry.isFile() && relative !== REPORT) { const stat = fs.statSync(full); files[relative] = { bytes: stat.size, mtimeMs: stat.mtimeMs }; }
  }
  return files;
}
function validate(writeReport = false) {
  if (writeReport) {
    assert(fs.statSync(local('results')).isDirectory(), 'results父目录必须存在');
    assert(!fs.existsSync(local(REPORT)), '最终记录已存在，拒绝覆盖；请运行只读validate查看本次结果。');
  }
  const startedAtUTC = new Date().toISOString(), before = inventory(), c = checkList();
  const tests = runTests(), browserEvidence = evidence(), reproduction = reproduce(), dataImport = importPlan();
  for (const file of ['src/analyze.js', 'src/reproduce.js', 'src/analyze.test.js', 'src/reproduce.test.js', 'web/core.js', 'web/core.test.js', 'web/app.js']) c.run('Node语法检查：' + file, () => {
    const p = spawnSync(process.execPath, ['--check', local(file)], { cwd: ROOT, encoding: 'utf8', shell: false }); assert.equal(p.status, 0, p.stderr || p.error?.message); return { exitCode: p.status };
  });
  c.run('网页资源为同目录离线加载', () => {
    const html = fs.readFileSync(local('web/index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(scripts, ['dataset.js', 'experiment.js', 'core.js', 'app.js']);
    assert(html.includes('href="style.css"')); for (const name of scripts) assert(fs.statSync(local('web/' + name)).isFile());
    assert(!/<(?:script|link)\b[^>]*(?:src|href)="(?:https?:)?\/\//i.test(html));
  });
  c.run('package无依赖、不发布、不声明未经授权的代码许可证', () => {
    const p = json('package.json'); assert.equal(p.private, true); assert.equal(p.license, 'UNLICENSED');
    assert.equal(Object.keys(p.dependencies || {}).length, 0); assert.equal(Object.keys(p.devDependencies || {}).length, 0);
  });
  const after = inventory();
  c.run('验证期间所有既有文件路径、大小与修改时间不变', () => { assert.deepEqual(after, before); return { trackedFiles: Object.keys(before).length, basis: '文件元数据，不读取CSV/Excel或论文正文；元数据一致不等于数据内容独立审计。' }; });
  const status = tests.every(t => t.status === 'pass') && browserEvidence.status === 'pass' && reproduction.status === 'pass' && c.checks.every(t => t.status === 'pass') ? 'pass' : 'fail';
  const output = { schemaVersion: 'bikescope.final-engineering-validation.v1', status, scope: '仅工程复现与验证；数据导入是未执行的受限计划，不纳入已复现通过声明', startedAtUTC, finishedAtUTC: new Date().toISOString(),
    root: ROOT, environment: { node: process.version, platform: process.platform, arch: process.arch, dependencies: 'Node零第三方依赖' },
    changes: { newFiles: NEW_FILES, editedFiles: [{ file: 'src/analyze.test.js', change: '仅移除临时夹具清理删除；原有测试断言保留。' }], license: '未新建LICENSE：不能替用户选定代码许可；package标记UNLICENSED不改变数据CC BY 4.0署名信息。' },
    tests, browserEvidence, reproduction, dataImport, checks: c.checks,
    preservation: { metadataBefore: before, metadataAfter: after, excludedOutput: REPORT, rawDataContentRead: false, csvOrWorkbookModified: false, paperContentReadOrModified: false, movedRenamedDeletedFiles: [], originalArtifactsOverwritten: [],
      installedPackages: [], serverStarted: false, published: false, browserStarted: false, temporarySyntheticFixtures: '现有analyze.test在系统临时目录新建夹具并原位保留，不清理。' },
    limitations: ['现有浏览器报告仅做自洽、指纹和PNG尺寸复核；本次未启动浏览器，不能冒充新增交互验收。', '只复现现有dataset.js到审计/实验/SVG；CSV到dataset.js全链路未重新执行或验证。',
      '旧source-workbook.xlsx的199行说明来自用户，不是本次读取数据得出的结论。', '未读取论文正文，未生成Word/PDF，未提交或发布任何文件。'], reportWrite: writeReport ? '首次新建，使用wx禁止覆盖' : '只读控制台结果，无写盘' };
  if (writeReport) fs.writeFileSync(local(REPORT), JSON.stringify(output, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  return output;
}
function main(args = process.argv.slice(2)) {
  const command = args[0] || 'help';
  if (command === 'help') return { commands: ['test', 'evidence', 'reproduce', 'import-plan [--extract 官方脚本路径]', 'validate [--write-report]'],
    note: '所有命令从脚本目录定位工程，不依赖cwd；不安装、不启动server、不发布。validate默认只读，--write-report仅首次新建固定最终JSON。' };
  if (command === 'import-plan') {
    assert(args.length === 1 || (args.length === 3 && args[1] === '--extract'), 'import-plan只接受--extract路径'); return importPlan(args[2]);
  }
  if (command === 'validate') { assert(args.length === 1 || (args.length === 2 && args[1] === '--write-report'), 'validate只接受--write-report'); return validate(args[1] === '--write-report'); }
  assert.equal(args.length, 1, '不接受额外参数');
  if (command === 'test') { const suites = runTests(); return { status: suites.every(s => s.status === 'pass') ? 'pass' : 'fail', suites }; }
  if (command === 'evidence') return evidence();
  if (command === 'reproduce') return reproduce();
  throw new Error('未知命令：' + command);
}
module.exports = { close, stable, reportStructure, importPlan, inventory, main };
if (require.main === module) {
  try { const result = main(); console.log(JSON.stringify(result, null, 2)); if (result.status === 'fail') process.exitCode = 1; }
  catch (error) { console.error('工程验证失败：' + error.message); process.exitCode = 1; }
}
