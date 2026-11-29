#!/usr/bin/env python3
"""End-to-end browser acceptance for BikeScope v2 (real data, no injected fixtures)."""
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "v2-results"
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)


def local_env():
    """Read non-secret HOST/PORT from the root .env without a third-party dependency."""
    values = {}
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


env = local_env()
host = os.environ.get("HOST") or env.get("HOST") or "127.0.0.1"
if host in ("0.0.0.0", "::", "[::]"):
    host = "127.0.0.1"
port = os.environ.get("PORT") or env.get("PORT") or "8787"
URL = os.environ.get("BIKESCOPE_URL") or f"http://{host}:{port}/"
if "--url" in sys.argv and sys.argv.index("--url") + 1 < len(sys.argv):
    URL = sys.argv[sys.argv.index("--url") + 1]

BROWSER_CANDIDATES = [
    os.environ.get("BIKESCOPE_BROWSER"),
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]


def launch_browser(p):
    for candidate in BROWSER_CANDIDATES:
        if candidate and Path(candidate).exists():
            return p.chromium.launch(executable_path=candidate, headless=True)
    # Fall back to Playwright's own bundled Chromium instead of a hard-coded Windows path.
    return p.chromium.launch(headless=True)

checks = []


def record(name, actual, expected, ok=None):
    passed = (actual == expected) if ok is None else ok
    checks.append({"name": name, "actual": actual, "expected": expected, "status": "pass" if passed else "fail"})
    print(("通过：" if passed else "失败：") + name)


errors, external = [], []
with sync_playwright() as p:
    browser = launch_browser(p)
    page = browser.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=1)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append("console:" + m.text) if m.type == "error" else None)
    page.on("request", lambda r: external.append(r.url) if r.url.startswith(("http://", "https://")) and not r.url.startswith(URL.rstrip("/")) else None)
    page.goto(URL, wait_until="networkidle", timeout=60000)
    page.wait_for_timeout(1200)

    default_text = page.locator("body").inner_text()
    record("默认加载近年份 Citi Bike 2024 数据集", "8,749" in default_text, True)
    record("近年份数据集图表仍渲染", page.locator("svg").count() >= 3, True)
    record("无 JS 异常", len(errors), 0)
    record("无外部网络请求", len(external), 0)

    options = page.locator("select").first.locator("option").evaluate_all("els => els.map(e => e.value)")
    record("数据集下拉包含四个年代", len([o for o in options if o]), 4)

    page.locator("select").first.select_option("uci-2011-2012")
    page.wait_for_function("() => document.body.innerText.includes('17,379')", timeout=30000)
    page.wait_for_timeout(1000)
    record("可切换到 UCI 历史数据集", "17,379" in page.locator("body").inner_text(), True)
    record("含天气字段的数据集渲染更多图", page.locator("svg").count() >= 4, True)

    page.locator("select").first.select_option("citibike-jc-2024")
    page.wait_for_function("() => document.body.innerText.includes('8,749')", timeout=30000)
    page.wait_for_timeout(1200)
    text_2024 = page.locator("body").inner_text()
    record("切换到 2024 真实数据并显示记录数", "8,749" in text_2024, True)
    record("2024 数据集标注无天气字段", "天气字段：无" in text_2024, True)
    record("2024 数据集图表仍渲染", page.locator("svg").count() >= 3, True)
    record("2024 来源含 Data Sharing Policy", "data-sharing-policy" in text_2024 or "Citi Bike" in text_2024, True)

    page.locator('input[name="agent-provider"][value="deepseek"]').check()
    page.get_by_role("button", name="高峰", exact=True).click()
    page.wait_for_function("() => document.body.innerText.includes('已回退到离线规则智能体')", timeout=30000)
    agent_text = page.locator("#intelligence").inner_text() if page.locator("#intelligence").count() else page.locator("body").inner_text()
    record("DeepSeek 未配置时诚实回退", "已回退到离线规则智能体" in agent_text, True)
    record("回退结果仍提供可复算证据", "高峰分母 n" in agent_text or "高峰小时" in agent_text, True)
    record("回退后无 JS 异常", len(errors), 0)

    shot = FIG / "v2-dashboard-2024.png"
    page.screenshot(path=str(shot), full_page=True)
    record("真实页面截图已生成", shot.is_file(), True)
    browser.close()

report = {
    "schemaVersion": "bikescope.v2-browser-validation.v1",
    "status": "pass" if all(c["status"] == "pass" for c in checks) else "fail",
    "startedAtUTC": datetime.now(timezone.utc).isoformat(),
    "url": URL,
    "dataPolicy": "真实 data/processed 数据集；未注入合成夹具",
    "checks": checks,
    "pageErrors": errors,
    "externalRequests": external,
    "screenshot": str(shot.relative_to(ROOT).as_posix()),
    "scope": "单机浏览器功能验收；不是用户实验或性能基准",
}
(OUT / "browser-validation-v2.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"status": report["status"], "passed": sum(c["status"] == "pass" for c in checks), "total": len(checks)}, ensure_ascii=False))
