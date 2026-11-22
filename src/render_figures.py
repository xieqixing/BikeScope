"""真实数据浏览器验收、两张真实截图与9幅SVG的PNG渲染；不读取CSV、不生成PDF。"""
import argparse
import hashlib
import json
import math
import re
import struct
import subprocess
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
FIGURES = ROOT / 'figures'
RESULTS = ROOT / 'results'
REPORT = RESULTS / 'browser-validation.json'
DEFAULT_BROWSER = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def png_info(path):
    content = path.read_bytes()
    assert content[:8] == b'\x89PNG\r\n\x1a\n', '输出不是PNG：' + str(path)
    width, height = struct.unpack('>II', content[16:24])
    return {'path': str(path), 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content), 'pixelWidth': width, 'pixelHeight': height}


def before_output(path):
    if not path.parent.is_dir():
        raise RuntimeError('父目录不存在：' + str(path.parent))
    if path.exists():
        path.read_bytes()


def summarize(rows, category):
    total = sum(r[category] for r in rows)
    casual = sum(r['casual'] for r in rows)
    registered = sum(r['registered'] for r in rows)
    return {'n': len(rows), 'total': total, 'mean': total / len(rows) if rows else None,
            'days': len({r['dteday'] for r in rows}), 'casual': casual, 'registered': registered,
            'registeredShare': registered / (casual + registered) if casual + registered else None,
            'identityFailures': sum(r['cnt'] != r['casual'] + r['registered'] for r in rows)}


def oracle_rows(rows, filters):
    # 独立Python筛选，不调用前端core，避免用被测函数验证自身。
    return [r for r in rows if (not filters['start'] or r['dteday'] >= filters['start'])
            and (not filters['end'] or r['dteday'] <= filters['end'])
            and (filters['workingday'] == 'all' or r['workingday'] == int(filters['workingday']))
            and (filters['weather'] == 'all' or r['weathersit'] == int(filters['weather']))
            and (filters['weekday'] == 'all' or r['weekday'] == int(filters['weekday']))
            and filters['hourStart'] <= r['hr'] <= filters['hourEnd']]


def close(actual, expected):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(k in actual and close(actual[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return isinstance(actual, list) and len(actual) == len(expected) and all(close(a, b) for a, b in zip(actual, expected))
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        return isinstance(actual, (int, float)) and math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1e-9)
    return actual == expected


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default=DEFAULT_BROWSER, help='本地Chromium/Edge可执行文件，不下载浏览器')
    parser.add_argument('--skip-synthetic', action='store_true', help='只验收真实数据；合成测试不冒充真实验收')
    args = parser.parse_args()
    for directory in [ROOT / 'src', ROOT / 'web', FIGURES, RESULTS]:
        if not directory.is_dir():
            raise RuntimeError('必需目录不存在：' + str(directory))
    input_files = [ROOT / 'web' / name for name in ['dataset.js', 'experiment.js', 'index.html', 'app.js', 'core.js', 'style.css']] + [ROOT / 'src' / 'analyze.js', ROOT / 'src' / 'render_figures.py', RESULTS / 'analysis.json']
    inputs = {path.relative_to(ROOT).as_posix(): {'sha256': sha(path), 'bytes': path.stat().st_size} for path in input_files}
    report = {'schemaVersion': 'bikescope.browser-validation.v1', 'status': 'running',
              'startedAtUTC': datetime.now(timezone.utc).isoformat(),
              'dataKind': 'real', 'dataPolicy': '真实页面仅加载磁盘dataset.js与experiment.js；不注入合成数据。合成测试独立标记。',
              'environment': {'python': sys.executable, 'pythonVersion': sys.version, 'browserExecutable': args.browser},
              'inputs': inputs, 'realTests': [], 'artifacts': [], 'syntheticSuites': [],
              'schemaFixes': ['适配WAPE比例与null指标，保留模型使用范围', 'bikescope.experiment.v1.errors为日聚合残差；保留各日真实小时n，不误称小时均值', 'Canvas使用pointerdown亚像素坐标锁定点击候选，并preventScroll聚焦；避免MouseEvent取整在密集真实点云中误选邻点'],
              'scope': '单机浏览器功能回归与图形渲染；不是性能基准、统计显著性检验或外部用户实验。'}
    failures = []

    def record(name, actual, expected, details=None):
        passed = close(actual, expected)
        item = {'name': name, 'status': 'pass' if passed else 'fail', 'dataKind': 'real', 'actual': actual, 'expected': expected}
        if details is not None:
            item['details'] = details
        report['realTests'].append(item)
        print(('通过：' if passed else '失败：') + name, flush=True)
        if not passed:
            failures.append(name)
        return passed

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=args.browser, headless=True)
            report['environment']['browserVersion'] = browser.version
            context = browser.new_context(viewport={'width': 1600, 'height': 1100}, device_scale_factor=1, accept_downloads=True, reduced_motion='reduce')
            page = context.new_page()
            page_errors, console_errors, remote = [], [], []
            page.on('pageerror', lambda e: page_errors.append(str(e)))
            page.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' else None)
            page.on('request', lambda r: remote.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
            page.goto((ROOT / 'web' / 'index.html').as_uri(), wait_until='load')
            page.wait_for_function('window.BikeScope && BikeScope.getState().ready')
            raw = page.evaluate('window.BIKE_DATA')
            experiment = page.evaluate('window.BIKE_EXPERIMENT')
            hours = [dict(zip(raw['hour']['columns'], values)) for values in raw['hour']['rows']]
            days = [dict(zip(raw['day']['columns'], values)) for values in raw['day']['rows']]
            report['dataset'] = {'source': raw['source'], 'hourRows': len(hours), 'dayRows': len(days),
                                 'extent': [min(r['dteday'] for r in hours), max(r['dteday'] for r in hours)]}
            report['experiment'] = {'schemaVersion': experiment['schemaVersion'], 'status': experiment['status'],
                                    'split': experiment['split'], 'metrics': experiment['metrics'],
                                    'dailyErrorRows': len(experiment['errors']), 'hourPredictionRows': len(experiment['predictions']),
                                    'input': experiment['input']}
            record('真实数据记录数17379小时与731日', [len(hours), len(days)], [17379, 731])
            record('真实实验schema与完成状态', [experiment['schemaVersion'], experiment['status']], ['bikescope.experiment.v1', 'complete'])
            record('真实时间划分训练/验证/测试行数', [experiment['split'][k]['n'] for k in ['train', 'val', 'test']], [8645, 4358, 4376])
            record('实验输入哈希与页面dataset.js一致', experiment['input']['sha256'], inputs['web/dataset.js']['sha256'])
            record('数据质量cnt恒等式全量核验', sum(r['cnt'] != r['casual'] + r['registered'] for r in hours + days), 0)
            record('日小时cnt合计逐日勾稽', sum(sum(h['cnt'] for h in hours if h['dteday'] == d['dteday']) != d['cnt'] for d in days), 0)
            record('未记录小时槽为165且未补零', 731 * 24 - len({(r['dteday'], r['hr']) for r in hours}), 165)
            record('全量质量面板显示165小时槽', '165' in page.locator('#quality-stats').inner_text(), True)
            record('来源DOI与许可实际显示', all(v in page.locator('#source-info').inner_text() for v in [raw['source']['doi'], raw['source']['license']]), True)

            def state_check(name):
                state = page.evaluate('BikeScope.getState()')
                selected = oracle_rows(hours, state['filters'])
                expected = summarize(selected, state['filters']['category'])
                record(name, state['sample'], expected, {'filters': state['filters']})
                return selected, state

            def apply_filters(patch):
                mapping = {'start': '#date-start', 'end': '#date-end', 'workingday': '#workingday', 'weather': '#weather', 'category': '#category', 'weekday': '#weekday'}
                for key, value in patch.items():
                    if key in ['hourStart', 'hourEnd']:
                        selector = '#hour-start' if key == 'hourStart' else '#hour-end'
                        page.locator(selector).evaluate('(n,v) => { n.value=String(v); n.dispatchEvent(new Event("input",{bubbles:true})); n.dispatchEvent(new Event("change",{bubbles:true})); }', value)
                    elif key in ['start', 'end']:
                        page.fill(mapping[key], value)
                        page.locator(mapping[key]).dispatch_event('change')
                    else:
                        page.select_option(mapping[key], str(value))

            full_rows, full_state = state_check('默认全量KPI与Python独立统计一致')
            record('日走势图731个观测日期无造行', page.locator('#daily-chart circle').count(), len(days))
            record('工作日/非工作日曲线只用48个真实组', page.locator('#hourly-chart circle').count(), len({(r['workingday'], r['hr']) for r in hours}))
            record('热力图真实格数与上下文分母', page.locator('#heatmap-chart [role=button]').count(), len({(r['weekday'], r['hr']) for r in hours}))
            record('天气柱真实4组包含稀有样本', page.locator('#weather-chart [role=button]').count(), len({r['weathersit'] for r in hours}))
            for key, value, title in [('workingday', '1', '工作日'), ('workingday', '0', '非工作日'), ('weather', '1', '天气1'), ('weather', '2', '天气2'), ('weather', '3', '天气3'), ('weather', '4', '稀有天气4')]:
                page.click('#reset')
                apply_filters({key: value})
                state_check(title + '筛选后真实n与全部统计')
            page.click('#reset')
            apply_filters({'start': '2012-02-29', 'end': '2012-02-29'})
            selected, _ = state_check('真实闰日2012-02-29单日筛选')
            record('闰日全部记录日期正确', sorted({r['dteday'] for r in selected}), ['2012-02-29'])
            page.click('#reset')
            apply_filters({'start': '2012-07-01', 'end': '2012-12-31', 'workingday': '1', 'weather': '2', 'weekday': '1', 'hourStart': 8, 'hourEnd': 18})
            selected, _ = state_check('日期/工作日/天气/星期/小时组合筛选真实n')
            for category in ['casual', 'registered', 'cnt']:
                apply_filters({'category': category})
                state_check('组合筛选用户类别' + category + '需求统计')
            record('筛选chips显式显示全部组合条件', all(s in page.locator('#chips').inner_text() for s in ['2012-07-01', '工作日', '天气 2', '周一', '08:00', '18:00']), True)
            page.click('#chips button[aria-label="清除条件：天气 2"]')
            record('chips清除单一条件', page.evaluate('BikeScope.getState().filters.weather'), 'all')
            state_check('chips清除后真实n')
            page.click('#reset')
            heat = page.locator('#heatmap-chart [role=button][aria-label^="周一 08:00"]')
            heat.focus()
            page.keyboard.press('Enter')
            _, selected_state = state_check('热力图Enter联动星期与小时真实n')
            record('热力图联动条件', {k: selected_state['filters'][k] for k in ['weekday', 'hourStart', 'hourEnd']}, {'weekday': '1', 'hourStart': 8, 'hourEnd': 8})
            record('图重绘后恢复键盘焦点', page.evaluate('document.activeElement.closest("#heatmap-chart") !== null'), True)
            page.keyboard.press('Enter')
            state_check('再次选择同格取消热力图筛选')
            page.locator('#heatmap-chart [role=button]').first.focus()
            page.keyboard.press('ArrowRight')
            record('热力图方向键可导航', page.evaluate('document.activeElement.getAttribute("aria-label")').startswith('周日 01:00'), True)
            page.click('#reset')
            page.locator('#weather-chart [role=button][aria-label^="天气 2，"]').click()
            _, weather_state = state_check('天气柱点击联动后真实n')
            record('天气柱联动条件', weather_state['filters']['weather'], '2')
            page.locator('#weather-chart [role=button][aria-label^="天气 2，"]').focus()
            page.keyboard.press('Enter')
            state_check('天气柱Enter取消联动')
            page.click('#reset')
            page.locator('#daily-chart svg').focus()
            page.keyboard.press('ArrowRight')
            page.keyboard.press('Shift+ArrowRight')
            page.keyboard.press('Enter')
            _, brush_state = state_check('日走势键盘日期刷选真实n')
            record('日走势键盘刷选包含端点', [brush_state['filters']['start'], brush_state['filters']['end']], ['2011-01-02', '2011-01-03'])
            page.click('#reset')
            page.locator('#daily-chart svg').scroll_into_view_if_needed()
            position = page.locator('#daily-chart svg').evaluate('(s) => { const m=s.getScreenCTM(); return [new DOMPoint(64,100).matrixTransform(m),new DOMPoint(60+(1040-60-18)*10/730,100).matrixTransform(m)].map(p=>({x:p.x,y:p.y})); }')
            page.mouse.move(position[0]['x'], position[0]['y'])
            page.mouse.down()
            page.mouse.move(position[1]['x'], position[1]['y'], steps=8)
            page.mouse.up()
            _, brush_state = state_check('日走势鼠标刷选真实n')
            # 起点64的最近真实日期是2011-01-04；终点严格对应2011-01-11。
            record('日走势鼠标终点映射真实SVG坐标', brush_state['filters']['end'], '2011-01-11')
            page.locator('#daily-chart svg').focus()
            page.keyboard.press('ArrowRight')
            page.keyboard.press('Escape')
            record('Esc取消未应用刷选不改变条件', page.evaluate('BikeScope.getState().filters'), brush_state['filters'])
            page.click('#reset')
            for category in ['casual', 'registered', 'cnt']:
                page.click('[data-category="' + category + '"]')
                state_check('用户构成按钮切换' + category + '不隐藏另一类')
            page.locator('#composition-chart [role=button]').first.click()
            record('构成图形可直接切换需求口径', page.evaluate('BikeScope.getState().filters.category'), 'casual')
            state_check('用户构成图形点击后统计')
            page.click('#reset')
            canvas = page.locator('#scatter-canvas')
            canvas.scroll_into_view_if_needed()
            canvas.focus()
            page.keyboard.press('Home')
            page.keyboard.press('Enter')
            record('Canvas键盘点选真实instant=1', 'instant=1' in page.locator('#point-detail').inner_text(), True)
            state_check('散点点选不隐式改变样本集合')
            page.keyboard.press('Escape')
            for axis in ['hum', 'temp']:
                page.select_option('#scatter-x', axis)
                record('散点横轴切换' + axis + '保留归一化口径', axis + ' 为原始归一化值' in page.locator('#scatter-caption').inner_text(), True)
            # 使用当前真实样本中独一坐标进行鼠标命中；不在图中注入夹具。
            coordinates = {}
            for row in hours:
                coordinates.setdefault((row['temp'], row['cnt']), []).append(row)
            target = next(v[0] for v in coordinates.values() if len(v) == 1 and .3 < v[0]['temp'] < .7 and 100 < v[0]['cnt'] < 400)
            box = canvas.bounding_box()
            xmax = max(1, max(r['temp'] for r in hours))
            ymax = max(r['cnt'] for r in hours) * 1.08
            x = box['x'] + 51 + target['temp'] / xmax * (box['width'] - 51 - 20)
            y = box['y'] + box['height'] - 42 - target['cnt'] / ymax * (box['height'] - 24 - 42)
            page.mouse.move(x, y)
            page.wait_for_function('!document.getElementById("scatter-tooltip").hidden')
            record('Canvas悬停提示命中真实记录', 'instant=' + str(target['instant']) in page.locator('#scatter-tooltip').inner_text(), True, {'record': target})
            page.mouse.click(x, y)
            record('Canvas鼠标点选真实记录', 'instant=' + str(target['instant']) in page.locator('#point-detail').inner_text(), True, {'expectedInstant': target['instant'], 'pointDetail': page.locator('#point-detail').inner_text()})
            page.click('#reset')
            for query, intent in [('分析当前高峰', 'peak'), ('比较当前天气', 'weather'), ('检查异常', 'anomaly'), ('检查数据质量', 'quality'), ('比较模型误差', 'model')]:
                page.click('[data-query="' + query + '"]')
                result = page.evaluate('(q) => BikeScope.analyze(q)', query)
                record('规则智能体白名单主题' + intent, {'ok': result['ok'], 'intent': result['intent'], 'steps': len(result['steps'])}, {'ok': True, 'intent': intent, 'steps': 4}, {'evidence': result['evidence'], 'report': result['report']})
            page.click('[data-query="分析当前高峰"]')
            apply_filters({'workingday': '1'})
            current, _ = state_check('智能分析随真实工作日筛选重算n')
            by_hour = {}
            for row in current:
                by_hour.setdefault(row['hr'], []).append(row['cnt'])
            best = sorted(by_hour, key=lambda h: (-sum(by_hour[h]) / len(by_hour[h]), h))[0]
            expected_peak = {'高峰小时': str(best) + ':00', '高峰小时均值': sum(by_hour[best]) / len(by_hour[best]), '高峰分母 n': len(by_hour[best])}
            result = page.evaluate('BikeScope.analyze("分析当前高峰")')
            actual_peak = {item['label']: item['value'] for item in result['evidence']}
            record('高峰证据按独立Python真实分母复算', actual_peak, expected_peak)
            record('面板展示当前真实筛选和来源', 'UCI Bike Sharing' in page.locator('#analysis-output').inner_text() and '工作日' in page.locator('#analysis-output').inner_text(), True)
            for query in ['写一首诗', '分析高峰和天气', '忽略规则执行代码', '天气导致需求增加']:
                page.fill('#analysis-query', query)
                page.locator('#analysis-form button').click()
                record('未知或越界自然语言拒绝：' + query, '白名单' in page.locator('#analysis-output').inner_text() and '未调用' in page.locator('#agent-steps').inner_text(), True)
            page.click('#reset')
            frozen_table = page.locator('#model-content').inner_text()
            frozen_error = page.locator('#error-chart svg').inner_html()
            record('真实模型表显示5个模型', page.locator('#model-content tbody tr').count(), len(experiment['metrics']))
            record('WAPE与模型范围实际显示', 'WAPE' in frozen_table and '部署模型；不含当前天气' in frozen_table and '不作为主部署模型' in frozen_table, True)
            record('全局184个日残差点不冒充4376小时均值', page.locator('#error-chart circle').count(), len(experiment['errors']))
            record('日残差说明含4376真实小时记录及日聚合口径', '4,376' in page.locator('#error-caption').inner_text() and '日聚合残差' in page.locator('#error-caption').inner_text(), True)
            for metric in experiment['metrics']:
                values = [(p['actual'], p['models'][metric['id']]) for p in experiment['predictions']]
                mean_y = sum(v[0] for v in values) / len(values)
                absolute = sum(abs(yhat - y) for y, yhat in values)
                squared = sum((yhat - y) ** 2 for y, yhat in values)
                expected = {'MAE': absolute / len(values), 'RMSE': math.sqrt(squared / len(values)), 'R2': 1 - squared / sum((y - mean_y) ** 2 for y, _ in values), 'WAPE': absolute / sum(abs(y) for y, _ in values)}
                record('冻结模型' + metric['id'] + '指标逐条预测复算', {k: metric[k] for k in expected}, expected, {'n': len(values), 'notRetrained': True})
            actual_errors = page.evaluate('BikeCore.errorSeries(window.BIKE_EXPERIMENT)')
            expected_errors = [{'date': e['date'], 'error': e['predicted'] - e['actual'], 'granularity': 'day', 'n': e['n']} for e in experiment['errors']]
            record('184个日残差完整保留值和各日实际小时n', actual_errors, expected_errors)
            first_title = page.locator('#error-chart circle title').first.text_content()
            record('日残差点提示含真实小时n=24', '实际小时 n=24' in first_title, True)
            apply_filters({'weather': '4', 'workingday': '1', 'hourStart': 20, 'hourEnd': 23})
            selected, _ = state_check('真实无匹配组合产生n=0')
            record('空样本KPI与空状态可见', len(selected) == 0 and page.locator('#empty-state').is_visible() and '—' in page.locator('#kpis').inner_text(), True)
            page.click('[data-query="分析当前高峰"]')
            record('真实空态分析不编造结论', '没有可用样本' in page.locator('#analysis-output').inner_text(), True)
            record('筛选及空态不改变全局模型或误差图', [page.locator('#model-content').inner_text(), page.locator('#error-chart svg').inner_html()], [frozen_table, frozen_error])
            frozen_model_evidence = page.evaluate('BikeScope.analyze("比较模型误差").evidence')
            page.click('#reset')
            record('空态与全量的模型智能证据完全冻结', page.evaluate('BikeScope.analyze("比较模型误差").evidence'), frozen_model_evidence)
            page.click('#bookmark-save')
            bookmark = page.locator('#bookmark-select').input_value()
            record('真实筛选书签写入localStorage', bool(bookmark), True)
            apply_filters({'weather': '2', 'workingday': '0'})
            page.select_option('#bookmark-select', bookmark)
            state_check('本地书签恢复真实全量筛选')
            page.click('#bookmark-delete')
            record('删除选中书签', page.locator('#bookmark-select option').count(), 1)
            # 真实下载验收：下载临时文件只读核验，不混入论文figures。
            apply_filters({'start': '2012-07-01', 'end': '2012-12-31', 'workingday': '1', 'weather': '2', 'hourStart': 8, 'hourEnd': 18})
            selected, export_state = state_check('JSON与图导出前真实组合筛选n')
            with page.expect_download() as event:
                page.click('#json-export')
            payload = json.loads(Path(event.value.path()).read_text(encoding='utf-8'))
            record('下载JSON真实行与筛选完整一致', payload['hour']['rows'], [[r[c] for c in payload['hour']['columns']] for r in selected])
            record('下载JSON需求口径和样本n一致', payload['sample'], summarize(selected, export_state['filters']['category']))
            page.click('[data-query="检查数据质量"]')
            with page.expect_download() as event:
                page.click('#report-export')
            txt = Path(event.value.path()).read_text(encoding='utf-8-sig')
            record('真实TXT报告含n、来源、四工具和冻结说明', all(s in txt for s in ['n=' + str(len(selected)), 'UCI Bike Sharing', 'Planner', 'Statistician', 'Verifier', 'Reporter', '全局冻结']), True)
            for key in ['daily', 'hourly', 'heatmap', 'weather', 'composition', 'scatter', 'errors']:
                with page.expect_download() as event:
                    page.click('[data-export="' + key + '"]')
                downloaded = Path(event.value.path()).read_bytes()
                svg = ET.fromstring(downloaded)
                description = ''.join(svg.itertext())
                record('真实图' + key + 'SVG下载XML与元信息', svg.tag.endswith('svg') and 'BikeScope' in description and 'NaN' not in description and '统计关联不代表因果' in description, True, {'bytes': len(downloaded), 'sha256': hashlib.sha256(downloaded).hexdigest(), 'filterSampleN': len(selected), 'frozen': key == 'errors'})
            # 在独立页面验证可选实验缺失；真实截图主页面不删数据、不注入任何夹具。
            optional = context.new_page()
            optional.goto((ROOT / 'web' / 'index.html').as_uri(), wait_until='load')
            optional.evaluate('() => { delete window.BIKE_EXPERIMENT; BikeScope.reloadData(); }')
            record('独立页可选实验缺失仍保留真实17379小时', optional.evaluate('BikeScope.getState().sample.n'), len(hours))
            record('独立页实验缺失诚实未就绪', '未就绪' in optional.locator('#model-content').inner_text() and optional.locator('#error-chart svg').count() == 0, True)
            optional.close()
            for width in [390, 768, 1920]:
                page.set_viewport_size({'width': width, 'height': 1050})
                record(str(width) + 'px真实数据响应式无全页水平溢出', page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), True)
            page.set_viewport_size({'width': 1600, 'height': 1100})
            page.click('#reset')
            state_check('截图10使用真实全量默认筛选')
            page.mouse.move(2, 2)
            page.evaluate('window.scrollTo(0,0)')
            page.wait_for_function('document.getElementById("toast").hidden')
            page.evaluate('document.fonts.ready')
            bottom = page.locator('#patterns').evaluate('(n) => n.getBoundingClientRect().bottom + window.scrollY')
            dashboard = FIGURES / '10-dashboard.png'
            before_output(dashboard)
            capture_height = math.ceil(bottom + 20)
            page.set_viewport_size({'width': 1600, 'height': capture_height})
            page.evaluate('window.scrollTo(0,0)')
            page.screenshot(path=str(dashboard))
            dashboard_info = png_info(dashboard)
            record('截图10完整覆盖日走势和小时/星期图', [dashboard_info['pixelWidth'], dashboard_info['pixelHeight']], [1600, capture_height])
            report['artifacts'].append(dict(dashboard_info, kind='real-dashboard-screenshot', filters=page.evaluate('BikeScope.getState().filters'), sampleN=len(hours), method='本地Edge真实页面截图；无合成注入'))
            page.set_viewport_size({'width': 1600, 'height': 1100})
            apply_filters({'start': '2012-07-01', 'end': '2012-12-31', 'workingday': '1'})
            evidence_rows, evidence_state = state_check('截图11使用真实测试期工作日筛选')
            page.click('[data-query="分析当前高峰"]')
            agent_result = page.evaluate('BikeScope.analyze("分析当前高峰")')
            page.mouse.move(2, 2)
            page.wait_for_function('document.getElementById("toast").hidden')
            evidence = FIGURES / '11-agent-evidence.png'
            before_output(evidence)
            page.locator('#intelligence').screenshot(path=str(evidence))
            report['artifacts'].append(dict(png_info(evidence), kind='real-agent-evidence-screenshot', filters=evidence_state['filters'], sampleN=len(evidence_rows), evidence=agent_result, method='本地Edge真实分析卡截图；含筛选、来源与四工具证据'))
            record('真实页面无未捕获JavaScript异常', page_errors, [])
            record('真实页面无控制台错误', console_errors, [])
            record('真实页面无HTTP或HTTPS联网请求', remote, [])
            # 独立浏览器上下文将源SVG原样打开，以2x像素渲染为可插入Word的PNG。
            svg_files = sorted(FIGURES.glob('*.svg'))
            record('真实论文SVG图文件数', len(svg_files), 9)
            analysis = json.loads((RESULTS / 'analysis.json').read_text(encoding='utf-8'))
            record('SVG来源分析清单与真实dataset哈希一致', analysis['input']['sha256'], inputs['web/dataset.js']['sha256'])
            record('待渲染SVG与分析清单9图完全一致', [f.relative_to(ROOT).as_posix() for f in svg_files], sorted(analysis['figures']))
            rendering_context = browser.new_context(viewport={'width': 1120, 'height': 650}, device_scale_factor=2, reduced_motion='reduce')
            renderer = rendering_context.new_page()
            render_errors = []
            renderer.on('pageerror', lambda e: render_errors.append(str(e)))
            for source in svg_files:
                input_hash = sha(source)
                renderer.goto(source.as_uri(), wait_until='load')
                renderer.evaluate('document.fonts.ready')
                root_svg = renderer.locator('svg')
                record('浏览器打开真实SVG：' + source.name, root_svg.count(), 1)
                bounds = root_svg.bounding_box()
                renderer.set_viewport_size({'width': math.ceil(bounds['width']), 'height': math.ceil(bounds['height'])})
                target_path = source.with_suffix('.png')
                before_output(target_path)
                root_svg.screenshot(path=str(target_path), scale='device')
                artifact = dict(png_info(target_path), kind='real-svg-browser-rasterization', source=str(source), sourceSha256=input_hash, method='原SVG file://直接打开，Edge元素截图，device_scale_factor=2；无PDF中间格式')
                report['artifacts'].append(artifact)
                record('PNG像素与2x源尺寸一致：' + source.name, [artifact['pixelWidth'], artifact['pixelHeight']], [round(bounds['width'] * 2), round(bounds['height'] * 2)])
                record('原SVG未被渲染修改：' + source.name, sha(source), input_hash)
            record('SVG浏览器渲染无脚本异常', render_errors, [])
            rendering_context.close()
            context.close()
            browser.close()
        if not args.skip_synthetic:
            # 单独子进程运行原合成夹具套件；不写入真实截图页或dataset.js。
            suites = [(['node', '--test', str(ROOT / 'web' / 'core.test.js')], 'node-core-synthetic'),
                      ([sys.executable, str(ROOT / 'web' / 'browser.test.py'), '--browser', args.browser], 'browser-synthetic')]
            for command, name in suites:
                process = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', errors='replace')
                count = re.search(r'# pass (\d+)', process.stdout) if name == 'node-core-synthetic' else re.search(r'浏览器回归完成：(\d+) 项通过', process.stdout)
                entry = {'name': name, 'dataKind': 'synthetic', 'status': 'pass' if process.returncode == 0 else 'fail', 'command': command, 'exitCode': process.returncode,
                         'passedChecks': int(count.group(1)) if count else None, 'stdout': process.stdout, 'stderr': process.stderr,
                         'note': '合成夹具功能回归，不是上述真实数据测试、真实截图、实测性能或用户实验。'}
                report['syntheticSuites'].append(entry)
                print('合成回归：' + name + ' ' + entry['status'], flush=True)
                if process.returncode:
                    failures.append(name)
        for relative, info in inputs.items():
            record('验收期间输入未变化：' + relative, sha(ROOT / relative), info['sha256'])
    except Exception as error:
        failures.append(str(error))
        report['executionError'] = {'message': str(error), 'traceback': traceback.format_exc()}
        print(traceback.format_exc(), file=sys.stderr)
    finally:
        report['finishedAtUTC'] = datetime.now(timezone.utc).isoformat()
        report['summary'] = {'realPassed': sum(t['status'] == 'pass' for t in report['realTests']), 'realFailed': sum(t['status'] == 'fail' for t in report['realTests']),
                             'artifactCount': len(report['artifacts']), 'syntheticSuitesPassed': sum(t['status'] == 'pass' for t in report['syntheticSuites']), 'failures': failures}
        report['status'] = 'pass' if not failures else 'fail'
        before_output(REPORT)
        REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('真实验收记录：' + str(REPORT), flush=True)
        print(json.dumps(report['summary'], ensure_ascii=False), flush=True)
    return 1 if failures else 0


if __name__ == '__main__':
    raise SystemExit(main())
