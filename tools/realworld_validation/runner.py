"""Real-world validation runner.

Default behavior is intentionally staged-only: it builds the execution plan and
writes machine-readable preflight state, but does not launch browser scenarios
unless ``--execute`` is supplied.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import signal
import subprocess
import sys
import time
import traceback
from pathlib import Path
from typing import Any

from .asset_manager import Asset, asset_path, fetch_asset, load_manifest, manifest_assets, verify_asset
from .coverage import FEATURES, coverage_matrix, coverage_summary, write_coverage_json
from .failure_analysis import classify_worker_exception, result_fingerprint
from .harness_server import realworld_server
from .logging_utils import ArtifactStore, RunLogger, sanitize
from .reporting import write_html_report, write_json_report
from .scenario_api import SCENARIOS, ScenarioAssertion, ScenarioContext, ScenarioInfraError, ServerStateClient

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ARTIFACT_ROOT = REPO_ROOT / "artifacts" / "realworld_validation"
DEFAULT_PROFILES = "core"
WORKER_RESULT = "worker_result.json"


def load_builtin_scenarios():
    from . import scenarios as _scenarios  # noqa: F401

    return SCENARIOS


def parse_csv(value: str | None) -> list[str]:
    return [part.strip() for part in str(value or "").split(",") if part.strip()]


def git_provenance() -> dict[str, Any]:
    def run(args: list[str]) -> str:
        proc = subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, text=True, timeout=5)
        return proc.stdout.strip() if proc.returncode == 0 else ""

    dirty_files = [line for line in run(["status", "--porcelain"]).splitlines() if line.strip()]
    return {
        "commit": run(["rev-parse", "HEAD"]),
        "branch": run(["branch", "--show-current"]),
        "dirty": bool(dirty_files),
        "dirty_files": dirty_files[:50],
    }


def select_scenarios(profiles: list[str], explicit: list[str]) -> tuple[list[dict], list[str]]:
    registry = load_builtin_scenarios()
    warnings = []
    if explicit:
        selected = []
        for scenario_id in explicit:
            spec = registry.get(scenario_id)
            if spec:
                selected.append(spec)
            else:
                warnings.append(f"unknown scenario id: {scenario_id}")
        return selected, warnings
    wanted = set(profiles or ["core"])
    return [spec for spec in registry.values() if wanted.intersection(spec["profiles"])], warnings


def required_assets(selected: list[dict]) -> dict[str, Asset]:
    all_assets = {asset.id: asset for asset in manifest_assets()}
    required_ids = sorted({asset_id for spec in selected for asset_id in spec.get("assets", ())})
    missing = [asset_id for asset_id in required_ids if asset_id not in all_assets]
    if missing:
        raise ValueError(f"Scenario assets missing from manifest: {', '.join(missing)}")
    return {asset_id: all_assets[asset_id] for asset_id in required_ids}


def validate_required_assets(assets: dict[str, Asset], cache_root: Path, *, fetch: bool = False) -> dict[str, dict]:
    results = {}
    for asset_id, asset in assets.items():
        ok, reason = verify_asset(asset, cache_root)
        action = "cached"
        if not ok and fetch:
            try:
                fetch_asset(asset, cache_root)
                ok, reason = verify_asset(asset, cache_root)
                action = "fetched" if ok else "fetch_failed"
            except Exception as exc:
                ok = False
                reason = str(exc)
                action = "fetch_failed"
        results[asset_id] = {
            "ok": ok,
            "reason": reason,
            "action": action,
            "path": str(asset_path(asset, cache_root)),
            "sha256": asset.sha256,
            "size_bytes": asset.size_bytes,
            "license": asset.license_spdx,
        }
    return results


def preflight(selected: list[dict], cache_root: Path, *, fetch: bool = False, execute: bool = False) -> dict:
    checks = []
    ok = True

    def add(name: str, passed: bool, **details):
        nonlocal ok
        checks.append({"name": name, "ok": bool(passed), "details": sanitize(details)})
        ok = ok and bool(passed)

    try:
        manifest = load_manifest()
        add("asset_manifest", True, asset_count=len(manifest.get("assets", [])))
    except Exception as exc:
        add("asset_manifest", False, error=str(exc))
        return {"ok": False, "checks": checks, "assets": {}}

    assets = required_assets(selected)
    asset_results = validate_required_assets(assets, cache_root, fetch=fetch)
    missing = {key: value for key, value in asset_results.items() if not value["ok"]}
    add("required_fixture_cache", not missing, missing=missing, required_count=len(assets))
    add("frontend_index", (REPO_ROOT / "frontend" / "index.html").is_file())
    add("scenario_count", bool(selected), count=len(selected))
    if execute:
        try:
            import playwright  # noqa: F401
            from playwright.sync_api import sync_playwright

            with sync_playwright() as p:
                executable = Path(p.chromium.executable_path)
            add("playwright_chromium", executable.is_file(), executable=str(executable))
        except Exception as exc:
            add("playwright_chromium", False, error=str(exc))
    return {"ok": ok, "checks": checks, "assets": asset_results, "required_asset_ids": sorted(assets)}


def scenario_worker(config_path: Path) -> int:
    config = json.loads(config_path.read_text())
    scenario_id = config["scenario_id"]
    load_builtin_scenarios()
    spec = SCENARIOS[scenario_id]
    artifact_root = Path(config["artifact_root"])
    run_id = config["run_id"]
    logger = RunLogger(artifact_root, run_id)
    artifacts = ArtifactStore(logger.run_dir)
    result_path = Path(config["result_path"])
    result_path.parent.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    assets = {
        key: Asset(
            id=raw["id"],
            file=raw["file"],
            sha256=raw["sha256"],
            size_bytes=int(raw["size_bytes"]),
            kind=raw["kind"],
            profiles=tuple(raw.get("profiles") or ()),
            tags=tuple(raw.get("tags") or ()),
            url=raw["url"],
            license_spdx=raw["license_spdx"],
            commercial_use=raw.get("commercial_use"),
            expectations=dict(raw.get("expectations") or {}),
            source_type=raw.get("source_type") or "https",
            redistribution=raw.get("redistribution") or "cache-only",
        )
        for key, raw in config["assets"].items()
    }

    result: dict[str, Any] = {
        "schema": "poser3d-realworld-scenario-result/v1",
        "scenario_id": scenario_id,
        "title": spec["title"],
        "status": "error",
        "failure_class": "worker_crashed",
        "artifact_dir": str(result_path.parent),
        "metrics": {},
    }
    browser = None
    context = None
    playwright_driver = None
    video_path = None
    video_output_path = None
    trace_path = result_path.parent / "trace.zip"
    try:
        from playwright.sync_api import sync_playwright

        logger.event("scenario_start", scenario=scenario_id, title=spec["title"])
        playwright_driver = sync_playwright().start()
        p = playwright_driver
        browser = p.chromium.launch(headless=not config.get("headed"), args=["--disable-gpu"])
        context_args = {
            "viewport": {"width": int(config.get("viewport_width") or 1100), "height": int(config.get("viewport_height") or 800)},
            "ignore_https_errors": True,
        }
        if config.get("video") in {"always", "on-failure"}:
            context_args["record_video_dir"] = str(result_path.parent / "video")
            context_args["record_video_size"] = {"width": int(config.get("viewport_width") or 1100), "height": int(config.get("viewport_height") or 800)}
        context = browser.new_context(**context_args)
        if config.get("trace") in {"always", "on-failure"}:
            context.tracing.start(screenshots=True, snapshots=True, sources=True)
        page = context.new_page()
        ctx = ScenarioContext(
            scenario_id=scenario_id,
            page=page,
            base_url=config["base_url"],
            server_state=ServerStateClient(config["base_url"]),
            assets=assets,
            cache_root=Path(config["cache_root"]),
            logger=logger,
            artifacts=artifacts,
            config=config,
        )
        page.on("console", lambda message: ctx.console_messages.append({"type": message.type, "text": message.text, "location": message.location}))
        page.on("pageerror", lambda error: ctx.page_errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        try:
            spec["func"](ctx)
        except ScenarioAssertion:
            raise
        except ScenarioInfraError:
            raise
        result.update({
            "status": "passed",
            "failure_class": None,
            "metrics": ctx.metrics,
            "console_errors": ctx.console_errors(),
            "assertion_count": ctx.assertion_count,
        })
        logger.event("scenario_passed", scenario=scenario_id, elapsed_seconds=round(time.perf_counter() - started, 6))
    except BaseException as exc:  # worker must serialize every failure, including keyboard/interrupt-adjacent browser errors
        failure_class = classify_worker_exception(exc)
        error = {
            "type": type(exc).__name__,
            "message": str(exc),
            "traceback": traceback.format_exc(limit=40),
        }
        result.update({
            "status": "failed" if failure_class in {"product_assertion", "browser_timeout"} else "error",
            "failure_class": failure_class,
            "error": error,
            "failure_summary": error["message"][:500],
            "metrics": ctx.metrics if "ctx" in locals() else {},
            "console_errors": ctx.console_errors() if "ctx" in locals() else [],
            "assertion_count": ctx.assertion_count if "ctx" in locals() else 0,
        })
        try:
            logger.exception("scenario_failed", exc, scenario=scenario_id, failure_class=failure_class)
            if "page" in locals():
                ctx.screenshot("failure_state")
        except Exception:
            pass
    finally:
        result["duration_seconds"] = round(time.perf_counter() - started, 6)
        result["failure_fingerprint"] = result_fingerprint(result) if result["status"] != "passed" else None
        if context is not None:
            try:
                if config.get("trace") in {"always", "on-failure"}:
                    if config.get("trace") == "always" or result["status"] != "passed":
                        context.tracing.stop(path=str(trace_path))
                    else:
                        context.tracing.stop()
            except Exception as exc:
                result.setdefault("artifact_errors", []).append(f"trace: {exc}")
            try:
                if context.pages and context.pages[0].video:
                    video_path = context.pages[0].video
                context.close()
                if video_path is not None:
                    video_output_path = str(video_path.path())
            except Exception as exc:
                result.setdefault("artifact_errors", []).append(f"context close: {exc}")
        if browser is not None:
            try:
                browser.close()
            except Exception:
                pass
        if playwright_driver is not None:
            try:
                playwright_driver.stop()
            except Exception:
                pass
        if video_output_path is not None:
            try:
                actual_video = Path(video_output_path)
                result["video_path"] = str(actual_video)
                if config.get("video") == "on-failure" and result["status"] == "passed":
                    actual_video.unlink(missing_ok=True)
                    result.pop("video_path", None)
            except Exception as exc:
                result.setdefault("artifact_errors", []).append(f"video: {exc}")
        try:
            result_path.write_text(json.dumps(sanitize(result), indent=2, sort_keys=True) + "\n")
        except Exception:
            print(traceback.format_exc(), file=sys.stderr)
            return 2
        logger.close()
    return 0 if result["status"] == "passed" else 1


def write_staged_plan(path: Path, *, profiles: list[str], selected: list[dict], cache_root: Path, artifact_root: Path, execute: bool) -> dict:
    plan = {
        "schema": "poser3d-realworld-staged-plan/v1",
        "created_by": "tools.realworld_validation.runner",
        "hold_before_testing": not execute,
        "profiles": profiles,
        "cache_root": str(cache_root),
        "artifact_root": str(artifact_root),
        "scenario_count": len(selected),
        "scenarios": [
            {
                "id": spec["id"],
                "title": spec["title"],
                "profiles": list(spec["profiles"]),
                "assets": list(spec["assets"]),
                "features": list(spec["features"]),
                "timeout_seconds": spec["timeout_seconds"],
            }
            for spec in selected
        ],
        "commands": {
            "preflight_only": "python3 -m tools.realworld_validation.runner --profiles core --preflight-only",
            "fetch_core_assets": "python3 -m tools.realworld_validation.asset_manager fetch --profiles core",
            "execute_core": "python3 -m tools.realworld_validation.runner --profiles core --execute --fetch",
            "repair_loop": "python3 -m tools.realworld_validation.repair_loop --profiles core --execute --fetch --max-iterations 3",
        },
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(plan, indent=2, sort_keys=True) + "\n")
    return plan


def run_baseline(run_dir: Path, logger: RunLogger) -> dict:
    output_path = run_dir / "synthetic_baseline.log"
    started = time.perf_counter()
    logger.event("baseline_start")
    timeout_seconds = 60 * 30
    with output_path.open("w", encoding="utf-8") as out:
        try:
            proc = subprocess.run(
                [sys.executable, str(REPO_ROOT / "tools" / "run_frontend_tests.py")],
                cwd=REPO_ROOT,
                stdout=out,
                stderr=subprocess.STDOUT,
                text=True,
                timeout=timeout_seconds,
            )
            returncode = proc.returncode
            timed_out = False
        except subprocess.TimeoutExpired:
            returncode = -1
            timed_out = True
            out.write(f"\nTIMEOUT after {timeout_seconds}s\n")
    result = {
        "status": "passed" if returncode == 0 and not timed_out else "failed",
        "returncode": returncode,
        "duration_seconds": round(time.perf_counter() - started, 6),
        "log_path": str(output_path),
    }
    if timed_out:
        result["timeout_seconds"] = timeout_seconds
    logger.event("baseline_finish", **result)
    return result


def passed_synthetic_files(baseline: dict) -> set[str]:
    log_path = Path(str(baseline.get("log_path") or ""))
    if not log_path.is_file():
        return set()
    passed = set()
    for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] == "PASS":
            passed.add(parts[1])
    return passed


def decode_timeout_output(value) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return value or ""


def run_unit_baseline(run_dir: Path, logger: RunLogger) -> dict:
    output_path = run_dir / "unit_baseline.log"
    unit_files = sorted({name for feature in FEATURES for name in feature.unit_tests})
    started = time.perf_counter()
    logger.event("unit_baseline_start", test_count=len(unit_files))
    results = []
    with output_path.open("w", encoding="utf-8") as out:
        for name in unit_files:
            out.write(f"--- Running {name} ---\n")
            out.flush()
            try:
                proc = subprocess.run(
                    [sys.executable, str(REPO_ROOT / "tests" / name)],
                    cwd=REPO_ROOT,
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                output = (proc.stdout or "") + (proc.stderr or "")
                returncode = proc.returncode
            except subprocess.TimeoutExpired as exc:
                output = decode_timeout_output(exc.stdout) + decode_timeout_output(exc.stderr) + "\nTIMEOUT after 180s\n"
                returncode = -1
            out.write(output)
            if not output.endswith("\n"):
                out.write("\n")
            if returncode == 0:
                status = "passed"
            elif "SkipTest" in output and "FAIL:" not in output and "ERROR:" not in output:
                status = "skipped"
            else:
                status = "failed"
            results.append({"name": name, "status": status, "returncode": returncode})
    passed_files = [entry["name"] for entry in results if entry["status"] == "passed"]
    failed = [entry for entry in results if entry["status"] == "failed"]
    skipped = [entry for entry in results if entry["status"] == "skipped"]
    result = {
        "status": "failed" if failed else ("passed_with_skips" if skipped else "passed"),
        "duration_seconds": round(time.perf_counter() - started, 6),
        "log_path": str(output_path),
        "tests": results,
        "passed_files": passed_files,
    }
    logger.event(
        "unit_baseline_finish",
        status=result["status"],
        passed=len(passed_files),
        skipped=len(skipped),
        failed=len(failed),
        total=len(results),
    )
    return result


def execute_run(args) -> int:
    profiles = parse_csv(args.profiles) or ["core"]
    explicit = parse_csv(args.scenarios)
    selected, warnings = select_scenarios(profiles, explicit)
    cache_root = Path(args.cache_root).expanduser()
    artifact_root = Path(args.artifact_root).expanduser()
    if args.run_id and (artifact_root / args.run_id).exists():
        print(f"Refusing to reuse existing run directory: {artifact_root / args.run_id}", file=sys.stderr)
        return 2
    logger = RunLogger(artifact_root, args.run_id)
    run_dir = logger.run_dir
    artifacts = ArtifactStore(run_dir)
    logger.event("run_start", profiles=profiles, explicit_scenarios=explicit, warnings=warnings)
    try:
        pre = preflight(selected, cache_root, fetch=args.fetch, execute=True)
        artifacts.write_json("preflight.json", pre)
        provenance = git_provenance()
        if not pre["ok"]:
            logger.event("preflight_failed", level="error", preflight=pre)
            report = {
                "schema": "poser3d-realworld-report/v1",
                "run_id": logger.run_id,
                "status": "preflight_failed",
                "git": provenance,
                "preflight": pre,
                "summary": {"total": len(selected), "passed": 0, "failed": 0, "errors": 0},
                "scenario_results": [],
            }
            write_json_report(run_dir, report)
            write_html_report(run_dir, report)
            return 2

        baseline = {"status": "skipped"}
        unit_baseline = {"status": "skipped", "tests": [], "passed_files": []}
        if args.baseline == "full":
            baseline = run_baseline(run_dir, logger)
            unit_baseline = run_unit_baseline(run_dir, logger)
            if baseline["status"] != "passed" and args.stop_after_baseline_failure:
                logger.event("baseline_aborted_run", level="error", baseline=baseline)
                try:
                    from tools.run_frontend_tests import DEFAULT_TESTS
                except Exception:
                    DEFAULT_TESTS = []
                matrix = coverage_matrix(
                    DEFAULT_TESTS,
                    set(),
                    passed_synthetic_files(baseline),
                    set(unit_baseline.get("passed_files") or []),
                )
                coverage = write_coverage_json(matrix, run_dir / "coverage.json")
                report = {
                    "schema": "poser3d-realworld-report/v1",
                    "run_id": logger.run_id,
                    "status": "failed",
                    "created_at": time.time(),
                    "profiles": profiles,
                    "git": provenance,
                    "preflight": pre,
                    "baseline": baseline,
                    "unit_baseline": unit_baseline,
                    "summary": {"total": len(selected), "passed": 0, "failed": 0, "errors": 0, "assertions": 0},
                    "scenario_results": [],
                    "coverage": coverage,
                    "coverage_summary": coverage_summary(matrix),
                    "failure_summary": "Run stopped after synthetic baseline failure",
                }
                write_json_report(run_dir, report)
                write_html_report(run_dir, report)
                return 1

        results = []
        server_assets = required_assets(selected)
        with realworld_server(cache_root) as (base_url, server_state):
            logger.event("server_started", base_url=base_url)
            for spec in selected:
                scenario_id = spec["id"]
                scenario_dir = artifacts.scenario_dir(scenario_id)
                config = {
                    "scenario_id": scenario_id,
                    "base_url": base_url,
                    "cache_root": str(cache_root),
                    "artifact_root": str(artifact_root),
                    "run_id": logger.run_id,
                    "assets": {key: dataclasses.asdict(asset) for key, asset in server_assets.items()},
                    "result_path": str(scenario_dir / WORKER_RESULT),
                    "headed": bool(args.headed),
                    "video": args.video,
                    "trace": args.trace,
                    "viewport_width": args.viewport_width,
                    "viewport_height": args.viewport_height,
                }
                config_path = scenario_dir / "worker_config.json"
                config_path.write_text(json.dumps(config, indent=2, sort_keys=True) + "\n")
                stdout_path = scenario_dir / "worker_stdout.log"
                stderr_path = scenario_dir / "worker_stderr.log"
                result_file = scenario_dir / WORKER_RESULT
                result_file.unlink(missing_ok=True)
                logger.event("scenario_worker_start", scenario=scenario_id, timeout_seconds=spec["timeout_seconds"])
                started = time.perf_counter()
                with stdout_path.open("w", encoding="utf-8") as stdout, stderr_path.open("w", encoding="utf-8") as stderr:
                    proc = subprocess.Popen(
                        [sys.executable, "-m", "tools.realworld_validation.runner", "--worker-config", str(config_path)],
                        cwd=REPO_ROOT,
                        stdout=stdout,
                        stderr=stderr,
                        text=True,
                        start_new_session=True,
                        env={**os.environ, "PYTHONUTF8": "1"},
                    )
                    timed_out = False
                    try:
                        returncode = proc.wait(timeout=spec["timeout_seconds"] + 30)
                    except subprocess.TimeoutExpired:
                        timed_out = True
                        try:
                            os.killpg(proc.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                        returncode = proc.wait(timeout=10)
                if result_file.is_file():
                    result = json.loads(result_file.read_text())
                else:
                    result = {
                        "schema": "poser3d-realworld-scenario-result/v1",
                        "scenario_id": scenario_id,
                        "title": spec["title"],
                        "status": "timeout" if timed_out else "error",
                        "failure_class": "worker_timeout" if timed_out else "worker_crashed",
                        "error": {"type": "WorkerFailure", "message": "Worker exited without writing a result", "traceback": ""},
                        "failure_summary": "Worker exited without writing a result",
                        "duration_seconds": round(time.perf_counter() - started, 6),
                        "artifact_dir": str(scenario_dir),
                    }
                    result["failure_fingerprint"] = result_fingerprint(result)
                if timed_out and result.get("status") == "passed":
                    result.update({
                        "status": "timeout",
                        "failure_class": "worker_timeout",
                        "error": {"type": "WorkerFailure", "message": "Worker timed out after writing a passing result", "traceback": ""},
                        "failure_summary": "Worker timed out after writing a passing result",
                    })
                elif returncode != 0 and result.get("status") == "passed":
                    result.update({
                        "status": "error",
                        "failure_class": "worker_crashed",
                        "error": {"type": "WorkerFailure", "message": f"Worker exited {returncode} after writing a passing result", "traceback": ""},
                        "failure_summary": f"Worker exited {returncode} after writing a passing result",
                    })
                if result["status"] != "passed":
                    result["failure_fingerprint"] = result_fingerprint(result)
                result["worker_returncode"] = returncode
                result["stdout_path"] = str(stdout_path)
                result["stderr_path"] = str(stderr_path)
                results.append(result)
                logger.event(
                    "scenario_worker_finish",
                    scenario=scenario_id,
                    status=result["status"],
                    failure_class=result.get("failure_class"),
                    failure_fingerprint=result.get("failure_fingerprint"),
                    duration_seconds=result.get("duration_seconds"),
                )
                if args.stop_on_first and result["status"] != "passed":
                    logger.event("stop_on_first_failure", scenario=scenario_id)
                    break

        try:
            from tools.run_frontend_tests import DEFAULT_TESTS
        except Exception:
            DEFAULT_TESTS = []
        passed_scenario_ids = {result["scenario_id"] for result in results if result["status"] == "passed"}
        matrix = coverage_matrix(
            DEFAULT_TESTS,
            passed_scenario_ids,
            passed_synthetic_files(baseline),
            set(unit_baseline.get("passed_files") or []),
        )
        coverage = write_coverage_json(matrix, run_dir / "coverage.json")
        passed = sum(1 for result in results if result["status"] == "passed")
        failed = sum(1 for result in results if result["status"] == "failed")
        errors = sum(1 for result in results if result["status"] in {"error", "timeout"})
        unit_baseline_ok = unit_baseline.get("status") in {"passed", "passed_with_skips", "skipped"}
        overall = "passed" if passed == len(results) and not errors and not failed and baseline.get("status") in {"passed", "skipped"} and unit_baseline_ok else "failed"
        report = {
            "schema": "poser3d-realworld-report/v1",
            "run_id": logger.run_id,
            "status": overall,
            "created_at": time.time(),
            "profiles": profiles,
            "git": provenance,
            "preflight": pre,
            "baseline": baseline,
            "unit_baseline": unit_baseline,
            "summary": {"total": len(results), "passed": passed, "failed": failed, "errors": errors, "assertions": sum(int(result.get("assertion_count") or 0) for result in results)},
            "scenario_results": results,
            "coverage": coverage,
            "coverage_summary": coverage_summary(matrix),
        }
        write_json_report(run_dir, report)
        write_html_report(run_dir, report)
        logger.event("run_finish", status=overall, summary=report["summary"])
        print(json.dumps({"run_id": logger.run_id, "status": overall, "summary": report["summary"], "report": str(run_dir / "report.html")}, indent=2))
        return 0 if overall == "passed" else 1
    finally:
        logger.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Stage or execute Poser3D real-world validation.")
    parser.add_argument("--worker-config", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--profiles", default=DEFAULT_PROFILES, help="Comma-separated profiles: core,full,stress,adversarial,extended,userlocal")
    parser.add_argument("--scenarios", default="", help="Comma-separated scenario ids; overrides profile selection")
    parser.add_argument("--cache-root", type=Path, default=Path(os.environ.get("POSER3D_REALWORLD_CACHE", Path.home() / ".cache" / "poser3d-realworld")))
    parser.add_argument("--artifact-root", type=Path, default=DEFAULT_ARTIFACT_ROOT)
    parser.add_argument("--run-id", default=None)
    parser.add_argument("--execute", action="store_true", help="Actually run browser validation; omitted means staged hold")
    parser.add_argument("--preflight-only", action="store_true", help="Validate manifest/cache/browser prerequisites and exit")
    parser.add_argument("--fetch", action="store_true", help="Fetch missing pinned fixtures before execution/preflight")
    parser.add_argument("--baseline", choices=["full", "off"], default="full", help="Run the existing synthetic frontend regression baseline first")
    parser.add_argument("--stop-after-baseline-failure", action="store_true")
    parser.add_argument("--stop-on-first", action="store_true")
    parser.add_argument("--headed", action="store_true")
    parser.add_argument("--video", choices=["off", "on-failure", "always"], default="on-failure")
    parser.add_argument("--trace", choices=["off", "on-failure", "always"], default="on-failure")
    parser.add_argument("--viewport-width", type=int, default=1100)
    parser.add_argument("--viewport-height", type=int, default=800)
    args = parser.parse_args(argv)

    if args.worker_config:
        return scenario_worker(args.worker_config)

    profiles = parse_csv(args.profiles) or ["core"]
    explicit = parse_csv(args.scenarios)
    selected, warnings = select_scenarios(profiles, explicit)
    if explicit and warnings:
        print("Unknown explicit scenario id(s): " + "; ".join(warnings), file=sys.stderr)
        return 2
    artifact_root = Path(args.artifact_root).expanduser()
    plan_path = artifact_root / "staged_plan.json"
    plan = write_staged_plan(plan_path, profiles=profiles, selected=selected, cache_root=Path(args.cache_root).expanduser(), artifact_root=artifact_root, execute=args.execute)

    if args.preflight_only:
        pre = preflight(selected, Path(args.cache_root).expanduser(), fetch=args.fetch, execute=True)
        output = artifact_root / "preflight.json"
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(pre, indent=2, sort_keys=True) + "\n")
        print(json.dumps({"ok": pre["ok"], "warnings": warnings, "preflight": str(output), "staged_plan": str(plan_path)}, indent=2))
        return 0 if pre["ok"] else 2

    if not args.execute:
        print(json.dumps({
            "held": True,
            "message": "Real-world validation is fully staged but not executed. Re-run with --execute to launch browser scenarios.",
            "scenario_count": len(selected),
            "warnings": warnings,
            "staged_plan": str(plan_path),
            "next_commands": plan["commands"],
        }, indent=2))
        return 0

    return execute_run(args)


if __name__ == "__main__":
    raise SystemExit(main())
