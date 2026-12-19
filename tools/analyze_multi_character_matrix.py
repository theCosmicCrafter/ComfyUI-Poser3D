#!/usr/bin/env python3
"""Summarize a completed Poser3D multi-character matrix report."""

import argparse
import json
import os
import statistics
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageStat

BASE = "http://127.0.0.1:8188"
ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "test-results" / "multi-character-matrix"


def output_root():
    configured = os.environ.get("POSER3D_COMFY_OUTPUT")
    if configured:
        return Path(configured)
    for parent in ROOT.parents:
        candidate = parent / "output"
        if candidate.is_dir() and (parent / "comfy").is_dir():
            return candidate
    raise RuntimeError("set POSER3D_COMFY_OUTPUT to the ComfyUI output directory")


def history(prompt_id):
    with urllib.request.urlopen(BASE + "/history/" + prompt_id, timeout=10) as response:
        return json.load(response).get(prompt_id, {})


def output_path(image):
    path = output_root()
    if image.get("subfolder"):
        path /= image["subfolder"]
    return path / image["filename"]


def image_metrics(path):
    image = Image.open(path).convert("RGB")
    gray = image.convert("L")
    stat = ImageStat.Stat(gray)
    return {
        "width": image.width,
        "height": image.height,
        "mean_luminance": round(stat.mean[0], 2),
        "luminance_stddev": round(stat.stddev[0], 2),
        "file_bytes": path.stat().st_size,
    }


def execution_seconds(item):
    start = end = None
    for kind, detail in item.get("status", {}).get("messages", []):
        if kind == "execution_start":
            start = detail.get("timestamp")
        elif kind in {"execution_success", "execution_error"}:
            end = detail.get("timestamp")
    if start is None or end is None:
        return None
    return round((end - start) / 1000, 2)


def mean(values):
    values = [value for value in values if value is not None]
    return round(statistics.mean(values), 2) if values else None


def aggregate(cases, key):
    groups = {}
    for case in cases:
        groups.setdefault(case[key], []).append(case)
    rows = []
    for value, group in sorted(groups.items()):
        rows.append({
            "character_count": value,
            "case_count": len(group),
            "success": sum(case.get("status") == "success" for case in group),
            "mean_execution_seconds": mean([case.get("execution_seconds") for case in group]),
            "mean_luminance": mean([case.get("mean_luminance") for case in group if case.get("images")]),
            "dark_count": sum((case.get("mean_luminance") or 0) < 35 for case in group if case.get("images")),
            "dimension_errors": sum(
                case.get("width") != case.get("actual_width") or case.get("height") != case.get("actual_height")
                for case in group if case.get("images")
            ),
        })
    return rows


def comparison_sheets(cases, stem):
    font = ImageFont.load_default()
    paths = []
    by_prompt = {}
    for case in cases:
        if case.get("images"):
            by_prompt.setdefault(case["prompt_index"], {})[case["count"]] = case
    cell_width = 240
    label_height = 34
    for sheet_index, start in enumerate((0, 5, 10), 1):
        rows = []
        max_height = 0
        for prompt_index in range(start, min(start + 5, 15)):
            row = []
            height = 0
            for count in (1, 2, 3, 4):
                case = by_prompt.get(prompt_index, {}).get(count)
                if not case:
                    continue
                image = Image.open(output_path(case["images"][0])).convert("RGB")
                ratio = cell_width / image.width
                size = (cell_width, int(image.height * ratio))
                row.append((count, image.resize(size, Image.Resampling.LANCZOS), case))
                height = max(height, size[1])
            if row:
                rows.append((prompt_index, row, height))
                max_height = max(max_height, height)
        if not rows:
            continue
        sheet = Image.new("RGB", (cell_width * 4, sum(row[2] + label_height for row in rows)), (18, 18, 18))
        draw = ImageDraw.Draw(sheet)
        y = 0
        for prompt_index, row, height in rows:
            scenario = row[0][2]["scenario"]
            for column, (count, thumb, case) in enumerate(row):
                x = column * cell_width
                label = f"p{prompt_index + 1} c{count} {case['width']}x{case['height']}"
                draw.text((x + 4, y + 4), label, fill=(255, 255, 255), font=font)
                sheet.paste(thumb, (x, y + label_height))
            draw.text((4, y + 18), f"p{prompt_index + 1}: {scenario[:48]}", fill=(255, 220, 120), font=font)
            y += height + label_height
        out = RESULTS / f"{stem}-prompt-comparison-{sheet_index}.jpg"
        sheet.save(out, quality=88)
        paths.append(str(out))
    return paths


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", default=str(RESULTS / "full-report.json"))
    args = parser.parse_args()
    report_path = Path(args.report)
    report = json.loads(report_path.read_text(encoding="utf-8"))
    cases = report["cases"]

    for case in cases:
        if case.get("images"):
            path = output_path(case["images"][0])
            metrics = image_metrics(path)
            case.update(metrics)
            case["actual_width"] = metrics["width"]
            case["actual_height"] = metrics["height"]
        if case.get("prompt_id"):
            item = history(case["prompt_id"])
            seconds = execution_seconds(item)
            if seconds is not None or case.get("execution_seconds") is None:
                case["execution_seconds"] = seconds

    analysis = {
        "case_count": len(cases),
        "success_count": sum(case.get("status") == "success" for case in cases),
        "mean_execution_seconds": mean([case.get("execution_seconds") for case in cases]),
        "by_character_count": aggregate(cases, "count"),
        "cases": cases,
    }
    # Resolution aggregation needs a compound key, so build it directly.
    resolution_groups = {}
    for case in cases:
        resolution_groups.setdefault(f"{case['width']}x{case['height']}", []).append(case)
    analysis["by_resolution"] = []
    for resolution, group in sorted(resolution_groups.items()):
        analysis["by_resolution"].append({
            "resolution": resolution,
            "case_count": len(group),
            "success": sum(case.get("status") == "success" for case in group),
            "mean_execution_seconds": mean([case.get("execution_seconds") for case in group]),
            "mean_luminance": mean([case.get("mean_luminance") for case in group if case.get("images")]),
            "dark_count": sum((case.get("mean_luminance") or 0) < 35 for case in group if case.get("images")),
            "dimension_errors": sum(
                case.get("width") != case.get("actual_width") or case.get("height") != case.get("actual_height")
                for case in group if case.get("images")
            ),
        })

    stem = report_path.stem
    if stem.endswith("-report"):
        stem = stem[:-7]
    sheets = comparison_sheets(cases, stem)
    analysis["comparison_sheets"] = sheets
    out = RESULTS / f"{stem}-analysis.json"
    out.write_text(json.dumps(analysis, indent=2), encoding="utf-8")
    print(json.dumps({key: analysis[key] for key in ("case_count", "success_count", "mean_execution_seconds", "by_character_count", "by_resolution")}, indent=2))
    print("analysis", out)
    for sheet in sheets:
        print("comparison", sheet)


if __name__ == "__main__":
    main()
