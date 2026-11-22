"""浏览器回归测试：只注入明确标注的合成夹具，不写入 dataset.js。"""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
HOUR = ['instant', 'dteday', 'season', 'yr', 'mnth', 'hr', 'holiday', 'weekday', 'workingday', 'weathersit', 'temp', 'atemp', 'hum', 'windspeed', 'casual', 'registered', 'cnt']
# 固定夹具只验证程序正确性，不是数据分析结果或性能实验。
SAMPLES = [
    ('2012-02-28', 8, 1, 1, 20, 2), ('2012-02-28', 9, 1, 1, 60, 2),
    ('2012-02-29', 8, 1, 2, 40, 3), ('2012-02-29', 9, 1, 1, 100, 3),
    ('2012-03-01', 8, 1, 2, 30, 4), ('2012-03-01', 9, 1, 1, 90, 4),
    ('2012-03-03', 8, 0, 1, 80, 6), ('2012-03-03', 9, 0, 2, 120, 6),
]
DATA = {'source': {'name': '合成测试夹具（非真实分析数据）', 'note': '仅验证前端功能'}, 'hour': {'columns': HOUR, 'rows': []}}
for i, (date, hr, work, weather, cnt, weekday) in enumerate(SAMPLES):
    casual = cnt // 4
    DATA['hour']['rows'].append([i + 1, date, 1, 1, int(date[5:7]), hr, 0, weekday, work, weather, .2 + i * .08, .5, .4 + i * .05, .2, casual, cnt - casual, cnt])
EXPERIMENT = {'audit': {'note': '合成实验测试夹具，不是实测模型表现'}, 'metrics': [{'model': '测试模型 A', 'split': '合成测试集', 'n': 2, 'MAE': 3, 'RMSE': 4}], 'predictions': [{'model': '测试模型 A', 'date': '2012-02-28', 'actual': 20, 'predicted': 24}, {'model': '测试模型 A', 'date': '2012-02-29', 'actual': 40, 'predicted': 38}]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshot', help='可选：输出注明合成夹具的截图，用于界面检查')
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    passed = []

    def check(condition, name):
        assert condition, name
        passed.append(name)
        print('通过：' + name)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True)
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        page = context.new_page()
        errors, remote = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: remote.append(request.url) if request.url.startswith(('http:', 'https:')) else None)
        page.goto((ROOT / 'index.html').as_uri(), wait_until='load')
        page.wait_for_function('window.BikeScope !== undefined')
        page.evaluate('() => { delete window.BIKE_DATA; delete window.BIKE_EXPERIMENT; BikeScope.reloadData(); }')
        check(not page.evaluate('BikeScope.getState().ready'), 'dataset 缺失时显示未就绪，不生成样本')
        check('未就绪' in page.locator('#model-content').inner_text(), '可选实验缺失时优雅显示未就绪')
        check(page.locator('#kpis .kpi').count() == 4, '无数据时仍显示四项诚实空态 KPI')
        page.evaluate('(data) => { window.BIKE_DATA=data; BikeScope.reloadData(); }', DATA)
        check(page.evaluate('BikeScope.getState().sample.total') == 540, '已加载夹具合计可复算为 540')
        check(page.evaluate('BikeScope.getState().sample.mean') == 67.5, '8 条实际样本的均值为 67.5')
        check(page.locator('#daily-chart circle').count() == 4, '日走势图只绘制4个观测日期，不补缺失日')
        check(page.locator('#hourly-chart circle').count() == 4, '小时曲线只有4个实际小时/日类型组')
        paths = page.locator('#hourly-chart path').evaluate_all('(nodes) => nodes.map(n=>n.getAttribute("d"))')
        check(all('NaN' not in path for path in paths), '曲线路径无 NaN')
        page.select_option('#workingday', '0')
        check(page.evaluate('BikeScope.getState().sample.n') == 2, '工作日控件过滤实际记录')
        page.select_option('#category', 'casual')
        check(page.evaluate('BikeScope.getState().sample.total') == 50, '用户类别联动需求口径')
        page.click('#reset')
        page.locator('#heatmap-chart [role=button]').first.focus()
        page.keyboard.press('Enter')
        filters = page.evaluate('BikeScope.getState().filters')
        check(filters['weekday'] == '2' and filters['hourStart'] == filters['hourEnd'] == 8, '热力图键盘联动星期和小时')
        check(page.evaluate('BikeScope.getState().sample.n') == 1, '热力图选择得到真实分母1')
        check(page.evaluate('document.activeElement.closest("#heatmap-chart") !== null'), '联动重绘后恢复键盘焦点')
        page.keyboard.press('Enter')
        check(page.evaluate('BikeScope.getState().sample.n') == 8, '再次选择同格解除条件')
        page.locator('#weather-chart [role=button]').first.click()
        check(page.evaluate('BikeScope.getState().filters.weather') == '1', '天气柱图点击联动')
        check(page.evaluate('BikeScope.getState().sample.n') == 5, '天气1实际样本5条')
        page.click('#reset')
        daily = page.locator('#daily-chart svg')
        daily.focus()
        page.keyboard.press('ArrowRight')
        page.keyboard.press('Shift+ArrowRight')
        page.keyboard.press('Enter')
        filters = page.evaluate('BikeScope.getState().filters')
        check(filters['start'] == '2012-02-29' and filters['end'] == '2012-03-01', '键盘日期刷选跨闰日并包含端点')
        check(page.evaluate('BikeScope.getState().sample.n') == 4, '日期刷选联动所有视图')
        page.click('#reset')
        # 使用 SVG 的实际屏幕变换，覆盖宽屏 letterbox 情况。
        page.locator('#daily-chart svg').scroll_into_view_if_needed()
        position = page.locator('#daily-chart svg').evaluate('(s) => { const m=s.getScreenCTM(); return [new DOMPoint(64,100).matrixTransform(m),new DOMPoint(60+(1040-60-18)/4,100).matrixTransform(m)].map(p=>({x:p.x,y:p.y})); }')
        page.mouse.move(position[0]['x'], position[0]['y'])
        page.mouse.down()
        page.mouse.move(position[1]['x'], position[1]['y'], steps=8)
        page.mouse.up()
        check(page.evaluate('BikeScope.getState().filters.end') == '2012-02-29', '鼠标日期刷选使用真实 SVG 坐标')
        page.click('#reset')
        page.locator('#scatter-canvas').scroll_into_view_if_needed()
        page.locator('#scatter-canvas').focus()
        page.keyboard.press('Home')
        page.keyboard.press('Enter')
        check('instant=1' in page.locator('#point-detail').inner_text(), 'Canvas 键盘点选显示真实逐点详情')
        check(page.evaluate('BikeScope.getState().sample.n') == 8, '散点点选仅高亮，不偷偷增加筛选')
        page.keyboard.press('Escape')
        page.select_option('#scatter-x', 'hum')
        check('hum' in page.locator('#scatter-caption').inner_text(), '归一化温度/湿度轴可切换')
        box = page.locator('#scatter-canvas').bounding_box()
        x = box['x'] + 51 + .4 * (box['width'] - 51 - 20)
        y = box['y'] + box['height'] - 42 - 20 / (120 * 1.08) * (box['height'] - 24 - 42)
        page.mouse.move(x, y)
        page.wait_for_function('!document.getElementById("scatter-tooltip").hidden')
        check('instant=1' in page.locator('#scatter-tooltip').inner_text(), 'Canvas 悬停提示命中真实样本')
        page.mouse.click(x, y)
        check('已点选' in page.locator('#point-detail').inner_text(), 'Canvas 鼠标点选成功')
        page.click('[data-query="分析当前高峰"]')
        check('高峰分母 n' in page.locator('#analysis-output').inner_text(), '离线智能面板给出当前样本证据')
        page.select_option('#weather', '4')
        check(page.locator('#empty-state').is_visible(), '组合无匹配时显式空状态')
        check('没有可用样本' in page.locator('#analysis-output').inner_text(), '筛选后智能面板自动重算空态')
        page.fill('#analysis-query', '请写诗顺便分析高峰')
        page.locator('#analysis-form button').click()
        check('白名单' in page.locator('#analysis-output').inner_text() and '未调用' in page.locator('#agent-steps').inner_text(), '未知/越界自然语言诚实拒绝')
        page.click('#reset')
        page.click('#bookmark-save')
        saved = page.locator('#bookmark-select').input_value()
        check(bool(saved), 'localStorage 成功保存书签')
        page.select_option('#weather', '2')
        page.select_option('#bookmark-select', saved)
        check(page.evaluate('BikeScope.getState().filters.weather') == 'all', '本地书签恢复全部筛选状态')
        page.click('#bookmark-delete')
        check(page.locator('#bookmark-select option').count() == 1, '删除选中书签')
        page.evaluate('(experiment) => { window.BIKE_EXPERIMENT=experiment; BikeScope.reloadData(); }', EXPERIMENT)
        model_before = page.locator('#model-content').inner_text()
        error_before = page.locator('#error-chart svg').inner_html()
        page.select_option('#weather', '4')
        check(page.locator('#model-content').inner_text() == model_before and page.locator('#error-chart svg').inner_html() == error_before, '全局模型指标与误差图不随空态筛选改变')
        check(page.locator('#error-chart circle').count() == 2, '误差图仅使用2条提供的合成测试记录')
        page.click('#reset')
        with page.expect_download() as event:
            page.click('#json-export')
        payload = json.loads(Path(event.value.path()).read_text(encoding='utf-8'))
        check(payload['sample']['n'] == 8 and len(payload['hour']['rows']) == 8, 'JSON 下载保留筛选、来源、原始行和样本量')
        page.click('[data-query="检查数据质量"]')
        with page.expect_download() as event:
            page.click('#report-export')
        report = Path(event.value.path()).read_text(encoding='utf-8-sig')
        check('Planner' in report and 'cnt' in report and '全局冻结' in report, 'TXT 报告含工具流程、核验证据和冻结说明')
        for key in ['daily', 'hourly', 'heatmap', 'weather', 'composition', 'scatter', 'errors']:
            with page.expect_download() as event:
                page.click(f'[data-export="{key}"]')
            svg = Path(event.value.path()).read_text(encoding='utf-8')
            ET.fromstring(svg)
            expected_n = 'n=2' if key == 'errors' else 'n=8'
            check('<svg' in svg and 'BikeScope' in svg and '<desc>' in svg and expected_n in svg, key + ' SVG 导出是合法 XML 并含样本量')
            assert 'NaN' not in svg, key + ' 导出不得包含 NaN'
        page.evaluate('() => { window.BIKE_EXPERIMENT=null; BikeScope.reloadData(); }')
        check('未就绪' in page.locator('#model-content').inner_text() and page.locator('#error-chart svg').count() == 0, '移除实验后不残留旧指标或误差图')
        page.click('[data-export="errors"]')
        check('没有可导出' in page.locator('#toast').inner_text(), '实验移除后无法导出残留旧图')
        if args.screenshot:
            page.set_viewport_size({'width': 1440, 'height': 1000})
            page.evaluate('window.scrollTo(0,0)')
            page.screenshot(path=args.screenshot, full_page=True)
        for width in [390, 768, 1920]:
            page.set_viewport_size({'width': width, 'height': 900})
            check(page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), str(width) + 'px 响应式无全页横向溢出')
        check(not errors, '浏览器无未捕获 JavaScript 异常：' + str(errors))
        check(not remote, '离线运行无任何 HTTP / HTTPS 请求')
        print(f'浏览器回归完成：{len(passed)} 项通过；均为功能测试，不是性能或用户实验。')
        context.close()
        browser.close()


if __name__ == '__main__':
    main()
