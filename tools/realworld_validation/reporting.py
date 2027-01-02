"""Machine and human-readable real-world validation reports."""

from __future__ import annotations

import html
import json
from pathlib import Path
from typing import Any

from .logging_utils import sanitize, utc_now


def write_json_report(run_dir: Path, payload: dict[str, Any]) -> Path:
    path = run_dir / "report.json"
    path.write_text(json.dumps(sanitize(payload), indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return path


def _status_class(status: str) -> str:
    return {
        "passed": "pass",
        "failed": "fail",
        "error": "fail",
        "timeout": "fail",
        "skipped": "skip",
    }.get(status, "skip")


def write_html_report(run_dir: Path, report: dict[str, Any]) -> Path:
    rows = []
    for result in report.get("scenario_results", []):
        artifact_dir = result.get("artifact_dir") or ""
        try:
            artifact_link = str(Path(artifact_dir).relative_to(run_dir)) if artifact_dir else ""
        except ValueError:
            artifact_link = artifact_dir
        rows.append(
            "<tr>"
            f"<td>{html.escape(str(result.get('scenario_id', '')))}</td>"
            f"<td class='{_status_class(str(result.get('status', '')))}'>{html.escape(str(result.get('status', '')))}</td>"
            f"<td>{html.escape(str(result.get('failure_class') or '—'))}</td>"
            f"<td>{float(result.get('duration_seconds') or 0):.2f}s</td>"
            f"<td>{int(result.get('assertion_count') or 0)}</td>"
            f"<td>{html.escape(str((result.get('error') or {}).get('message') or result.get('failure_summary') or ''))}</td>"
            f"<td><a href='{html.escape(artifact_link)}'>artifacts</a></td>"
            "</tr>"
        )

    coverage_rows = []
    for row in report.get("coverage", {}).get("features", []):
        evidence = []
        evidence.extend(row.get("realworld_scenarios") or [])
        evidence.extend(row.get("synthetic_tests_present") or [])
        evidence.extend(row.get("unit_tests_passed") or [])
        coverage_rows.append(
            "<tr>"
            f"<td><code>{html.escape(row.get('key', ''))}</code></td>"
            f"<td>{html.escape(row.get('title', ''))}</td>"
            f"<td class='{html.escape(row.get('status', 'uncovered'))}'>{html.escape(row.get('status', ''))}</td>"
            f"<td>{html.escape(', '.join(evidence) or '—')}</td>"
            "</tr>"
        )

    summary = report.get("summary", {})
    git_info = report.get("git") or {}
    git_text = "unknown"
    if git_info.get("commit"):
        git_text = f"{git_info.get('branch') or 'detached'}@{str(git_info.get('commit'))[:12]}" + (" (dirty)" if git_info.get("dirty") else " (clean)")
    html_text = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Poser3D real-world validation report</title>
<style>
body {{ font-family: system-ui, sans-serif; margin: 2rem; background: #101418; color: #e8edf2; }}
a {{ color: #8ec8ff; }}
table {{ border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; }}
th, td {{ border: 1px solid #34404d; padding: .45rem .6rem; vertical-align: top; }}
th {{ background: #1c2630; text-align: left; }}
.pass, .strong {{ color: #77dd88; }}
.fail, .uncovered {{ color: #ff8080; }}
.skip, .synthetic-only, .realworld-only {{ color: #ffd479; }}
code {{ color: #c9d7e4; }}
.summary {{ display: flex; gap: 1rem; flex-wrap: wrap; }}
.summary div {{ background: #1a222b; border: 1px solid #34404d; padding: .75rem 1rem; border-radius: .4rem; }}
</style>
</head>
<body>
<h1>Poser3D real-world validation report</h1>
<p>Run <code>{html.escape(str(report.get('run_id', 'unknown')))}</code> generated {html.escape(utc_now())}.</p>
<p>Code provenance: <code>{html.escape(git_text)}</code>.</p>
<div class="summary">
<div><strong>Status</strong><br>{html.escape(str(report.get('status', 'unknown')))}</div>
<div><strong>Scenarios</strong><br>{int(summary.get('passed', 0))} passed / {int(summary.get('total', 0))} total</div>
<div><strong>Assertions</strong><br>{int(summary.get('assertions', 0))}</div>
<div><strong>Baseline</strong><br>{html.escape(str((report.get('baseline') or {}).get('status', 'not-run')))}</div>
<div><strong>Unit evidence</strong><br>{html.escape(str((report.get('unit_baseline') or {}).get('status', 'not-run')))}</div>
<div><strong>Coverage</strong><br>{html.escape(str((report.get('coverage', {}).get('summary') or {}).get('covered_features', 0)))}/{html.escape(str((report.get('coverage', {}).get('summary') or {}).get('total_features', 0)))} features</div>
</div>
<h2>Scenario results</h2>
<table><thead><tr><th>Scenario</th><th>Status</th><th>Failure class</th><th>Duration</th><th>Assertions</th><th>Failure</th><th>Artifacts</th></tr></thead><tbody>{''.join(rows)}</tbody></table>
<h2>Feature coverage</h2>
<table><thead><tr><th>Feature</th><th>Title</th><th>Status</th><th>Evidence</th></tr></thead><tbody>{''.join(coverage_rows)}</tbody></table>
<p>Structured events: <a href="events.jsonl">events.jsonl</a>; machine report: <a href="report.json">report.json</a>.</p>
</body></html>
"""
    path = run_dir / "report.html"
    path.write_text(html_text, encoding="utf-8")
    return path
