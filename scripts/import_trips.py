#!/usr/bin/env python3
"""Aggregate official Citi Bike monthly trip ZIPs into BikeScope schema v2.

Only Python's standard library is used. The raw ZIP/CSV files stay in data/raw
(gitignored); the committed output contains system-level hourly counts only.

Usage:
  python scripts/import_trips.py --start 202401 --end 202503 --id citibike-jc-2024-2025
  python scripts/import_trips.py --start 202601 --end 202603 --id citibike-jc-2026
"""
import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "citibike"
OUT = ROOT / "data" / "processed"

HOUR_COLUMNS = [
    "dteday", "hr", "weekday", "workingday", "month", "yearIndex", "dayOfYear",
    "elapsedDays", "season", "holiday", "weathersit", "temp", "atemp", "hum",
    "windspeed", "casual", "registered", "cnt",
]
DAY_COLUMNS = [c for c in HOUR_COLUMNS if c != "hr"]

START_CANDIDATES = ["started_at", "starttime", "Start Time", "start_time"]
MEMBER_CANDIDATES = ["member_casual", "usertype", "User Type"]


def calendar_fields(date: dt.date, origin_year: int) -> dict:
    return {
        "weekday": (date.weekday() + 1) % 7,  # JS convention: Sunday = 0
        "workingday": 0 if date.weekday() >= 5 else 1,  # weekend-only approximation
        "month": date.month,
        "yearIndex": date.year - origin_year,
        "dayOfYear": date.timetuple().tm_yday,
        "elapsedDays": (date - dt.date(origin_year, 1, 1)).days,
    }


def parse_stamp(value: str):
    text = (value or "").strip()
    if len(text) < 13:
        return None
    date_text, hour_text = text[:10], text[11:13]
    try:
        date = dt.date.fromisoformat(date_text)
        hour = int(hour_text)
    except ValueError:
        return None
    if not 0 <= hour <= 23:
        return None
    return date, hour


def trip_rows(zf: zipfile.ZipFile):
    names = [n for n in zf.namelist() if n.lower().endswith(".csv") and "__MACOSX" not in n]
    if not names:
        raise RuntimeError("ZIP 中没有 CSV 文件")
    with zf.open(names[0]) as raw:
        reader = csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", errors="replace"))
        fields = reader.fieldnames or []
        start_col = next((c for c in START_CANDIDATES if c in fields), None)
        member_col = next((c for c in MEMBER_CANDIDATES if c in fields), None)
        if not start_col:
            raise RuntimeError("找不到出发时间列：" + ",".join(fields[:8]))
        for row in reader:
            yield row, start_col, member_col


def member_kind(value: str, column: str) -> str:
    text = (value or "").strip().lower()
    if column == "usertype" or column == "User Type":
        return "member" if text == "subscriber" else "casual"
    return "member" if text == "member" else "casual"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", default="202401", help="起始月份 YYYYMM（含）")
    ap.add_argument("--end", default="202503", help="结束月份 YYYYMM（含）")
    ap.add_argument("--id", default="citibike-jc-recent")
    ap.add_argument("--label", default="Citi Bike 近年数据")
    args = ap.parse_args()

    zips = sorted(p for p in RAW.glob("jc-*.zip") if re.fullmatch(r"jc-(\d{6})\.zip", p.name))
    chosen = [p for p in zips if args.start <= re.findall(r"\d{6}", p.name)[0] <= args.end]
    if not chosen:
        raise SystemExit("没有匹配的原始 ZIP，请先运行 npm run data:download")

    hourly = {}
    dayly = {}
    records = 0
    rejected = 0
    source_files = []
    for zp in chosen:
        digest = hashlib.sha256(zp.read_bytes()).hexdigest()
        source_files.append({"file": zp.name, "bytes": zp.stat().st_size, "sha256": digest})
        with zipfile.ZipFile(zp) as zf:
            for row, start_col, member_col in trip_rows(zf):
                records += 1
                parsed = parse_stamp(row.get(start_col))
                if parsed is None:
                    rejected += 1
                    continue
                date, hour = parsed
                key = (date.isoformat(), hour)
                if key not in hourly:
                    hourly[key] = {"cnt": 0, "casual": 0, "registered": 0}
                bucket = hourly[key]
                bucket["cnt"] += 1
                kind = member_kind(row.get(member_col), member_col) if member_col else "unknown"
                if kind == "casual":
                    bucket["casual"] += 1
                elif kind == "member":
                    bucket["registered"] += 1
                day_key = date.isoformat()
                if day_key not in dayly:
                    dayly[day_key] = {"cnt": 0, "casual": 0, "registered": 0}
                d = dayly[day_key]
                d["cnt"] += 1
                if kind == "casual":
                    d["casual"] += 1
                elif kind == "member":
                    d["registered"] += 1

    if not hourly:
        raise SystemExit("聚合结果为空")

    dates = sorted({k[0] for k in hourly})
    origin_year = int(dates[0][:4])
    hour_rows = []
    for (date_text, hour), bucket in sorted(hourly.items()):
        date = dt.date.fromisoformat(date_text)
        row = {"dteday": date_text, "hr": hour, **calendar_fields(date, origin_year)}
        row.update({"season": None, "holiday": 0, "weathersit": None, "temp": None,
                    "atemp": None, "hum": None, "windspeed": None})
        row.update(bucket)
        hour_rows.append([row.get(c) for c in HOUR_COLUMNS])

    day_rows = []
    for date_text, bucket in sorted(dayly.items()):
        date = dt.date.fromisoformat(date_text)
        row = {"dteday": date_text, **calendar_fields(date, origin_year)}
        row.update({"season": None, "holiday": 0, "weathersit": None, "temp": None,
                    "atemp": None, "hum": None, "windspeed": None})
        row.update(bucket)
        day_rows.append([row.get(c) for c in DAY_COLUMNS])

    dataset = {
        "schemaVersion": "bikescope.dataset.v2",
        "id": args.id,
        "label": args.label,
        "source": {
            "name": "Citi Bike System Data (Jersey City / Hoboken partition)",
            "url": "https://citibikenyc.com/system-data",
            "license": "https://citibikenyc.com/data-sharing-policy",
            "period": f"{dates[0]}..{dates[-1]}",
            "note": "按 started_at 聚合的系统级小时出发次数；不含个人身份或站点信息。原始行程明细不作为独立数据集分发。",
        },
        "capabilities": {
            "hasWeather": False, "hasTemperature": False, "hasUserSplit": True,
            "hasWorkingday": True, "hasHoliday": False, "hasStation": False,
            "timezone": "America/New_York",
            "tzPolicy": "按行程记录中的本地日历日期与小时聚合，不转换为 UTC",
            "normalization": None, "granularity": "hour",
        },
        "extent": [dates[0], dates[-1]],
        "hour": {"columns": HOUR_COLUMNS, "rows": hour_rows},
        "day": {"columns": DAY_COLUMNS, "rows": day_rows},
        "import": {
            "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "adapter": "scripts/import_trips.py",
            "rawRecords": records,
            "rejectedRecords": rejected,
            "months": [re.findall(r"\d{6}", p.name)[0] for p in chosen],
            "sourceFiles": source_files,
            "aggregation": "count of trips by local started_at hour",
            "workingdayNote": "仅按周末近似，未使用官方法定假日表",
            "userSplitNote": "member_casual=member 映射为 registered，语义与 UCI registered 不完全等同",
            "policy": "原始 ZIP 不入库；本文件只包含系统级聚合计数，用于非商业课程分析，保留来源署名。",
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    target = OUT / f"{args.id}.json"
    target.write_text(json.dumps(dataset, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(target), "hours": len(hour_rows), "days": len(day_rows),
                      "rawRecords": records, "rejected": rejected, "months": len(chosen),
                      "bytes": target.stat().st_size}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
