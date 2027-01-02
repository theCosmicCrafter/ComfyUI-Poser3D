"""Bounded recursive validation-and-repair loop.

The loop is deliberately conservative: deterministic environment repairs are built in,
while semantic source-code repair is delegated to an explicit local repair command.
It never commits, pushes, resets, rebases, or otherwise rewrites git state; any git
mutation detected around a repair step quarantines the run.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import signal
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .asset_manager import fetch_asset, manifest_assets
from .failure_analysis import REPAIRABLE_ENV_CLASSES, result_fingerprint
from .logging_utils import sanitize

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ARTIFACT_ROOT = REPO_ROOT / "artifacts" / "realworld_validation"


@dataclass
class FailureRecord:
    fingerprint: str
    scenario_id: str
    failure_class: str
    message: str
    occurrences: int = 0
    repair_attempts: int = 0
    status: str = "active"


@dataclass
class RepairAction:
    iteration: int
    action_type: str
    status: str
    detail: str
    fingerprints: list[str] = field(default_factory=list)


class GitSafetyError(RuntimeError):
    pass


def utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def git_output(args: list[str], *, strip: bool = True) -> str:
    output = subprocess.check_output(["git", *args], cwd=REPO_ROOT, text=True, stderr=subprocess.DEVNULL)
    return output.strip() if strip else output


def git_state() -> dict:
    def safe(args, *, strip: bool = True):
        try:
            return git_output(args, strip=strip)
        except Exception:
            return ""

    return {
        "head": safe(["rev-parse", "HEAD"]),
        "branch": safe(["branch", "--show-current"]),
        "staged_files": sorted(filter(None, safe(["diff", "--cached", "--name-only"]).splitlines())),
        "staged_index": safe(["diff", "--cached", "--raw", "--full-index", "--no-renames"]),
        "deleted_files": sorted(line[3:] for line in safe(["status", "--porcelain=v1"], strip=False).splitlines() if len(line) > 3 and (line.startswith("D ") or line.startswith(" D"))),
    }


def assert_git_safe(before: dict, after: dict, *, allow_deletions: bool = False):
    if before["head"] != after["head"]:
        raise GitSafetyError(f"Repair changed HEAD from {before['head']} to {after['head']}")
    if before["branch"] != after["branch"]:
        raise GitSafetyError(f"Repair changed branch from {before['branch'] or 'detached'} to {after['branch'] or 'detached'}")
    if before["staged_files"] != after["staged_files"] or before["staged_index"] != after["staged_index"]:
        raise GitSafetyError("Repair changed the git index/staged files")
    new_deletions = sorted(set(after["deleted_files"]) - set(before["deleted_files"]))
    if new_deletions and not allow_deletions:
        raise GitSafetyError(f"Repair deleted tracked files: {new_deletions}")


def load_memory(path: Path) -> dict[str, Any]:
    if path.is_file():
        try:
            data = json.loads(path.read_text())
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {"schema": "poser3d-realworld-repair-memory/v1", "failures": {}}


def save_memory(path: Path, memory: dict[str, Any]):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(sanitize(memory), indent=2, sort_keys=True) + "\n")


def write_journal(path: Path, journal: dict[str, Any]):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(sanitize(journal), indent=2, sort_keys=True) + "\n")


def runner_command(args, run_id: str) -> list[str]:
    command = [
        sys.executable,
        "-m",
        "tools.realworld_validation.runner",
        "--profiles",
        args.profiles,
        "--execute",
        "--artifact-root",
        str(args.artifact_root),
        "--cache-root",
        str(args.cache_root),
        "--run-id",
        run_id,
        "--baseline",
        args.baseline,
        "--video",
        args.video,
        "--trace",
        args.trace,
    ]
    if args.scenarios:
        command.extend(["--scenarios", args.scenarios])
    if args.fetch:
        command.append("--fetch")
    if args.stop_on_first:
        command.append("--stop-on-first")
    return command


def read_report(artifact_root: Path, run_id: str) -> dict[str, Any]:
    path = artifact_root / run_id / "report.json"
    if not path.is_file():
        return {"status": "runner_crashed", "scenario_results": [], "failure_summary": f"Missing report {path}"}
    return json.loads(path.read_text())


def classify_report(report: dict[str, Any]) -> list[dict[str, Any]]:
    failures = []
    if report.get("status") == "runner_crashed":
        message = str(report.get("failure_summary") or "Runner did not write a report")
        failures.append({
            "scenario_id": "runner",
            "failure_class": "runner_crashed",
            "message": message,
            "fingerprint": result_fingerprint({"scenario_id": "runner", "failure_class": "runner_crashed", "error": {"message": message}, "status": "failed"}),
        })
        return failures
    if report.get("status") == "preflight_failed":
        preflight = report.get("preflight") or {}
        missing_assets = {}
        browser_error = ""
        for check in preflight.get("checks") or []:
            if check.get("name") == "required_fixture_cache" and not check.get("ok"):
                missing_assets = (check.get("details") or {}).get("missing") or {}
            if check.get("name") == "playwright_chromium" and not check.get("ok"):
                browser_error = str((check.get("details") or {}).get("error") or (check.get("details") or {}).get("executable") or "browser unavailable")
        if missing_assets:
            classes = {"asset_integrity" if "mismatch" in str(value.get("reason")) else "asset_missing" for value in missing_assets.values()}
            for failure_class in sorted(classes):
                message = json.dumps(missing_assets, sort_keys=True)[:800]
                failures.append({
                    "scenario_id": "preflight.assets",
                    "failure_class": failure_class,
                    "message": message,
                    "fingerprint": result_fingerprint({"scenario_id": "preflight.assets", "failure_class": failure_class, "error": {"message": message}, "status": "error"}),
                    "asset_ids": sorted(missing_assets),
                })
        elif browser_error:
            failures.append({
                "scenario_id": "preflight.browser",
                "failure_class": "browser_unavailable",
                "message": browser_error,
                "fingerprint": result_fingerprint({"scenario_id": "preflight.browser", "failure_class": "browser_unavailable", "error": {"message": browser_error}, "status": "error"}),
            })
        else:
            message = json.dumps(preflight, sort_keys=True)[:800]
            failures.append({
                "scenario_id": "preflight",
                "failure_class": "preflight_failure",
                "message": message,
                "fingerprint": result_fingerprint({"scenario_id": "preflight", "failure_class": "preflight_failure", "error": {"message": message}, "status": "error"}),
            })
        return failures

    baseline = report.get("baseline") or {}
    if baseline.get("status") == "failed":
        message = f"Synthetic frontend regression baseline failed; see {baseline.get('log_path')}"
        failures.append({
            "scenario_id": "baseline.synthetic_frontend",
            "failure_class": "synthetic_regression_failure",
            "message": message,
            "fingerprint": result_fingerprint({"scenario_id": "baseline.synthetic_frontend", "failure_class": "synthetic_regression_failure", "error": {"message": message}, "status": "failed"}),
        })

    unit_baseline = report.get("unit_baseline") or {}
    if unit_baseline.get("status") == "failed":
        failed_names = sorted(entry.get("name") or "unknown" for entry in unit_baseline.get("tests") or [] if entry.get("status") == "failed")
        message = "Unit baseline failed: " + (", ".join(failed_names) if failed_names else "see unit_baseline.log")
        failures.append({
            "scenario_id": "baseline.unit_tests",
            "failure_class": "unit_regression_failure",
            "message": message,
            "fingerprint": result_fingerprint({"scenario_id": "baseline.unit_tests", "failure_class": "unit_regression_failure", "error": {"message": message}, "status": "failed"}),
        })

    for result in report.get("scenario_results") or []:
        if result.get("status") == "passed":
            continue
        error = result.get("error") if isinstance(result.get("error"), dict) else {}
        message = str(error.get("message") or result.get("failure_summary") or result.get("status") or "unknown failure")
        failure = {
            "scenario_id": str(result.get("scenario_id") or "unknown"),
            "failure_class": str(result.get("failure_class") or "unknown"),
            "message": message,
            "fingerprint": str(result.get("failure_fingerprint") or result_fingerprint(result)),
            "artifact_dir": result.get("artifact_dir"),
        }
        failures.append(failure)
    return failures


def deterministic_repairs(failures: list[dict[str, Any]], args, iteration: int) -> list[RepairAction]:
    actions = []
    classes = {failure["failure_class"] for failure in failures}
    if classes.intersection({"asset_missing", "asset_integrity"}):
        if not args.fetch:
            actions.append(RepairAction(iteration, "asset_repair", "blocked", "Asset repair requires --fetch so network access is explicit"))
        else:
            try:
                repaired = []
                wanted_ids = sorted({asset_id for failure in failures for asset_id in failure.get("asset_ids", [])})
                all_assets = {asset.id: asset for asset in manifest_assets()}
                if not wanted_ids:
                    raise RuntimeError("Asset failure did not identify fixture ids; refusing broad re-download")
                for asset_id in wanted_ids:
                    asset = all_assets[asset_id]
                    fetch_asset(asset, Path(args.cache_root).expanduser(), force=True)
                    repaired.append(asset.id)
                actions.append(RepairAction(iteration, "asset_repair", "success", f"Re-fetched and hash-verified fixtures: {', '.join(repaired)}"))
            except Exception as exc:
                actions.append(RepairAction(iteration, "asset_repair", "failed", str(exc)))
    if "browser_unavailable" in classes:
        if not args.allow_environment_repair:
            actions.append(RepairAction(iteration, "browser_repair", "blocked", "Browser installation requires --allow-environment-repair"))
        else:
            proc = subprocess.run(
                [sys.executable, "-m", "playwright", "install", "chromium"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                timeout=max(300, args.repair_timeout_seconds),
            )
            status = "success" if proc.returncode == 0 else "failed"
            detail = (proc.stdout + "\n" + proc.stderr)[-2000:]
            actions.append(RepairAction(iteration, "browser_repair", status, detail))
    return actions


def run_external_repair(command: str, *, iteration: int, report_path: Path, failures: list[dict[str, Any]], artifact_root: Path, timeout: int, allow_deletions: bool) -> RepairAction:
    before = git_state()
    env = dict(os.environ)
    env.update({
        "POSER3D_REPAIR_ITERATION": str(iteration),
        "POSER3D_REPAIR_REPORT": str(report_path),
        "POSER3D_REPAIR_FAILURE_CLASSES": ",".join(sorted({failure["failure_class"] for failure in failures})),
        "POSER3D_REPAIR_FINGERPRINTS": ",".join(sorted({failure["fingerprint"] for failure in failures})),
        "POSER3D_REPAIR_ARTIFACT_ROOT": str(artifact_root),
        "POSER3D_REPO_ROOT": str(REPO_ROOT),
    })
    started = time.perf_counter()
    try:
        proc = subprocess.Popen(
            command,
            shell=True,
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        timed_out = False
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                stdout, stderr = proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                stdout, stderr = proc.communicate()
        after = git_state()
        assert_git_safe(before, after, allow_deletions=allow_deletions)
        detail = {
            "returncode": proc.returncode,
            "duration_seconds": round(time.perf_counter() - started, 6),
            "stdout_tail": (stdout or "")[-4000:],
            "stderr_tail": (stderr or "")[-4000:],
        }
        if timed_out:
            detail["timeout_seconds"] = timeout
        status = "success" if proc.returncode == 0 and not timed_out else "failed"
        return RepairAction(iteration, "semantic_repair_command", status, json.dumps(detail, sort_keys=True), sorted({f["fingerprint"] for f in failures}))
    except GitSafetyError:
        raise
    except Exception as exc:
        after = git_state()
        assert_git_safe(before, after, allow_deletions=allow_deletions)
        return RepairAction(iteration, "semantic_repair_command", "failed", str(exc), sorted({f["fingerprint"] for f in failures}))


def resolve_passed_memory_entries(memory: dict[str, Any], report: dict[str, Any], loop_id: str) -> None:
    exercised = {str(result.get("scenario_id") or "") for result in report.get("scenario_results") or []}
    if report.get("preflight", {}).get("ok"):
        exercised.update({"preflight", "preflight.assets", "preflight.browser"})
    if (report.get("baseline") or {}).get("status") in {"passed", "skipped"}:
        exercised.add("baseline.synthetic_frontend")
    if (report.get("unit_baseline") or {}).get("status") in {"passed", "passed_with_skips", "skipped"}:
        exercised.add("baseline.unit_tests")
    for entry in memory.setdefault("failures", {}).values():
        if entry.get("status") in {"active", "quarantined"} and str(entry.get("scenario_id") or "") in exercised:
            entry["status"] = "resolved"
            entry["resolved_in_loop"] = loop_id


def execute_loop(args) -> int:
    artifact_root = Path(args.artifact_root).expanduser()
    loop_id = args.loop_id or f"repair-{utc_stamp()}"
    loop_dir = artifact_root / loop_id
    journal_path = loop_dir / "repair_journal.json"
    memory_path = artifact_root / "repair_memory.json"
    memory = load_memory(memory_path)
    journal: dict[str, Any] = {
        "schema": "poser3d-realworld-repair-journal/v1",
        "loop_id": loop_id,
        "started_at": time.time(),
        "profiles": args.profiles,
        "scenarios": args.scenarios,
        "max_iterations": args.max_iterations,
        "safety": {
            "git_mutation_forbidden": True,
            "deletions_allowed": bool(args.allow_deletions),
            "external_repair_command": bool(args.repair_command),
        },
        "iterations": [],
        "status": "running",
    }
    initial_git = git_state()
    journal["initial_git"] = initial_git
    write_journal(journal_path, journal)

    if args.require_clean_tree:
        status = subprocess.run(["git", "status", "--porcelain=v1"], cwd=REPO_ROOT, capture_output=True, text=True).stdout.strip()
        if status:
            journal["status"] = "blocked_dirty_tree"
            journal["dirty_tree"] = status.splitlines()[:200]
            write_journal(journal_path, journal)
            print(json.dumps({"status": journal["status"], "journal": str(journal_path)}, indent=2))
            return 2

    try:
        for iteration in range(1, args.max_iterations + 1):
            run_id = f"{loop_id}-iter{iteration}"
            iteration_record: dict[str, Any] = {"iteration": iteration, "run_id": run_id, "started_at": time.time(), "actions": []}
            command = runner_command(args, run_id)
            runner_log = loop_dir / f"runner_iter{iteration}.log"
            with runner_log.open("w", encoding="utf-8") as out:
                proc = subprocess.run(command, cwd=REPO_ROOT, stdout=out, stderr=subprocess.STDOUT, text=True, timeout=args.runner_timeout_seconds)
            report = read_report(artifact_root, run_id)
            report_path = artifact_root / run_id / "report.json"
            iteration_record["runner"] = {
                "returncode": proc.returncode,
                "log_path": str(runner_log),
                "report_path": str(report_path),
                "report_status": report.get("status"),
                "summary": report.get("summary"),
            }
            failures = classify_report(report)
            iteration_record["failures"] = failures
            journal["iterations"].append(iteration_record)

            if not failures and report.get("status") == "passed":
                journal["status"] = "passed"
                iteration_record["outcome"] = "all validations passed"
                resolve_passed_memory_entries(memory, report, loop_id)
                write_journal(journal_path, journal)
                save_memory(memory_path, memory)
                print(json.dumps({"status": "passed", "iterations": iteration, "journal": str(journal_path), "report": str(report_path)}, indent=2))
                return 0

            failure_memory = memory.setdefault("failures", {})
            repeated = []
            for failure in failures:
                entry = failure_memory.setdefault(failure["fingerprint"], asdict(FailureRecord(
                    fingerprint=failure["fingerprint"],
                    scenario_id=failure["scenario_id"],
                    failure_class=failure["failure_class"],
                    message=failure["message"][:1000],
                )))
                if entry.get("status") == "resolved":
                    entry["occurrences"] = 0
                    entry["repair_attempts"] = 0
                    entry["status"] = "active"
                entry["occurrences"] = int(entry.get("occurrences") or 0) + 1
                entry["message"] = failure["message"][:1000]
                if entry["occurrences"] > args.max_repeated_failures:
                    entry["status"] = "quarantined"
                    repeated.append(failure["fingerprint"])
            if repeated:
                journal["status"] = "quarantined_repeated_failure"
                journal["quarantined_fingerprints"] = sorted(set(repeated))
                iteration_record["outcome"] = "repeated fingerprint quarantine"
                write_journal(journal_path, journal)
                save_memory(memory_path, memory)
                print(json.dumps({"status": journal["status"], "quarantined": sorted(set(repeated)), "journal": str(journal_path)}, indent=2))
                return 3

            try:
                actions = deterministic_repairs(failures, args, iteration)
            except Exception as exc:
                actions = [RepairAction(iteration, "deterministic_repair", "failed", str(exc))]
            semantic_needed = any(f["failure_class"] not in REPAIRABLE_ENV_CLASSES for f in failures)
            if semantic_needed and args.repair_command:
                try:
                    actions.append(run_external_repair(
                        args.repair_command,
                        iteration=iteration,
                        report_path=report_path,
                        failures=failures,
                        artifact_root=artifact_root,
                        timeout=args.repair_timeout_seconds,
                        allow_deletions=args.allow_deletions,
                    ))
                except GitSafetyError as exc:
                    journal["status"] = "git_safety_violation"
                    journal["git_safety_error"] = str(exc)
                    iteration_record["outcome"] = "git safety violation; repair quarantined"
                    write_journal(journal_path, journal)
                    save_memory(memory_path, memory)
                    print(json.dumps({"status": journal["status"], "error": str(exc), "journal": str(journal_path)}, indent=2))
                    return 4
            elif semantic_needed and not actions:
                actions.append(RepairAction(iteration, "semantic_repair", "blocked", "No --repair-command configured for product/source failures"))
            elif semantic_needed and not args.repair_command:
                actions.append(RepairAction(iteration, "semantic_repair", "blocked", "No --repair-command configured for product/source failures"))

            for failure in failures:
                failure_memory[failure["fingerprint"]]["repair_attempts"] = int(failure_memory[failure["fingerprint"]].get("repair_attempts") or 0) + 1
            iteration_record["actions"] = [asdict(action) for action in actions]
            blocked = [action for action in actions if action.status == "blocked"]
            hard_failed = [action for action in actions if action.status == "failed"]
            semantic_blocked = any(action.action_type == "semantic_repair" and action.status == "blocked" for action in actions)
            if semantic_blocked or (blocked and all(action.status == "blocked" for action in actions)):
                journal["status"] = "escalated_no_safe_repair"
                iteration_record["outcome"] = "no safe repair available"
                write_journal(journal_path, journal)
                save_memory(memory_path, memory)
                print(json.dumps({"status": journal["status"], "journal": str(journal_path), "report": str(report_path)}, indent=2))
                return 5
            if hard_failed and all(action.status == "failed" for action in actions):
                iteration_record["outcome"] = "repair failed; retrying only because repeated-fingerprint bounds have not been reached"
            else:
                iteration_record["outcome"] = "repair actions completed; rerunning validation"
            write_journal(journal_path, journal)
            save_memory(memory_path, memory)

        journal["status"] = "max_iterations_exceeded"
        write_journal(journal_path, journal)
        save_memory(memory_path, memory)
        print(json.dumps({"status": journal["status"], "journal": str(journal_path)}, indent=2))
        return 6
    finally:
        final_git = git_state()
        journal["final_git"] = final_git
        if journal.get("status") == "running":
            journal["status"] = "interrupted"
        write_journal(journal_path, journal)
        save_memory(memory_path, memory)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run bounded Poser3D validation/repair recursion.")
    parser.add_argument("--profiles", default="core")
    parser.add_argument("--scenarios", default="")
    parser.add_argument("--cache-root", type=Path, default=Path(os.environ.get("POSER3D_REALWORLD_CACHE", Path.home() / ".cache" / "poser3d-realworld")))
    parser.add_argument("--artifact-root", type=Path, default=DEFAULT_ARTIFACT_ROOT)
    parser.add_argument("--loop-id", default=None)
    parser.add_argument("--execute", action="store_true", help="Actually run validation/repair; omitted means staged hold")
    parser.add_argument("--max-iterations", type=int, default=3)
    parser.add_argument("--max-repeated-failures", type=int, default=2)
    parser.add_argument("--fetch", action="store_true", help="Allow explicit fixture downloads/repairs")
    parser.add_argument("--allow-environment-repair", action="store_true", help="Allow deterministic browser installation repair")
    parser.add_argument("--repair-command", default=os.environ.get("POSER3D_REALWORLD_REPAIR_COMMAND", ""), help="Explicit local semantic repair command; receives POSER3D_REPAIR_* environment variables")
    parser.add_argument("--repair-timeout-seconds", type=int, default=1800)
    parser.add_argument("--runner-timeout-seconds", type=int, default=4 * 60 * 60)
    parser.add_argument("--baseline", choices=["full", "off"], default="full")
    parser.add_argument("--video", choices=["off", "on-failure", "always"], default="on-failure")
    parser.add_argument("--trace", choices=["off", "on-failure", "always"], default="on-failure")
    parser.add_argument("--stop-on-first", action="store_true")
    parser.add_argument("--require-clean-tree", action="store_true")
    parser.add_argument("--allow-deletions", action="store_true", help="Permit semantic repair to delete tracked files; default quarantines deletions")
    args = parser.parse_args(argv)

    if args.max_iterations < 1 or args.max_iterations > 10:
        print("--max-iterations must be between 1 and 10", file=sys.stderr)
        return 2
    if args.max_repeated_failures < 1 or args.max_repeated_failures > 5:
        print("--max-repeated-failures must be between 1 and 5", file=sys.stderr)
        return 2

    if not args.execute:
        staged_args = list(argv or sys.argv[1:])
        if "--execute" not in staged_args:
            staged_args.insert(0, "--execute")
        command = "python3 -m tools.realworld_validation.repair_loop " + shlex.join(staged_args)
        payload = {
            "held": True,
            "message": "Repair loop is staged but not executed. Re-run with --execute to start validation/repair recursion.",
            "command": command,
            "safety": {
                "git_commits_forbidden": True,
                "git_push_forbidden": True,
                "deletions_quarantined_by_default": not args.allow_deletions,
                "semantic_repair_requires_explicit_command": True,
                "asset_network_repair_requires_fetch_flag": True,
            },
        }
        args.artifact_root.mkdir(parents=True, exist_ok=True)
        staged_path = args.artifact_root / "staged_repair_loop.json"
        staged_path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n")
        payload["staged_plan"] = str(staged_path)
        print(json.dumps(payload, indent=2))
        return 0

    return execute_loop(args)


if __name__ == "__main__":
    raise SystemExit(main())
