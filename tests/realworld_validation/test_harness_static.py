import base64
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from unittest import mock
from io import BytesIO
from pathlib import Path

from PIL import Image

import tools.realworld_validation.asset_manager as asset_manager
from tools.realworld_validation.asset_manager import Asset, DEFAULT_CACHE_ROOT, asset_path, load_manifest, manifest_assets, verify_asset
from tools.realworld_validation.coverage import FEATURES, coverage_matrix, coverage_summary
from tools.realworld_validation.failure_analysis import failure_fingerprint, normalize_message
from tools.realworld_validation.harness_server import realworld_server
from tools.realworld_validation.repair_loop import classify_report, resolve_passed_memory_entries
from tools.realworld_validation.reporting import write_html_report
from tools.realworld_validation.runner import decode_timeout_output, load_builtin_scenarios, passed_synthetic_files, required_assets, select_scenarios
from tools.realworld_validation.scenario_api import SCENARIOS
from tools.run_frontend_tests import DEFAULT_TESTS

REPO_ROOT = Path(__file__).resolve().parents[2]


class RealWorldHarnessStaticTests(unittest.TestCase):
    def test_manifest_schema_hashes_and_profiles_validate(self):
        manifest = load_manifest()
        self.assertEqual(manifest["schema"], "poser3d-realworld-assets/v1")
        assets = manifest_assets()
        self.assertGreaterEqual(len(assets), 10)
        self.assertIn("core", {profile for asset in assets for profile in asset.profiles})
        for asset in assets:
            self.assertEqual(len(asset.sha256), 64, asset.id)
            if asset.source_type == "https":
                self.assertTrue(asset.url.startswith("https://"), asset.id)
            else:
                self.assertEqual(asset.source_type, "local", asset.id)
            self.assertIn(Path(asset.file).suffix.lower(), {".glb", ".gltf", ".fbx", ".obj", ".png", ".jpg", ".jpeg", ".webp"}, asset.id)

    def test_verify_asset_exact_size_and_sha256(self):
        payload = b"poser3d-realworld-fixture"
        asset = Asset(
            id="unit_fixture",
            file="fixture.glb",
            sha256=hashlib.sha256(payload).hexdigest(),
            size_bytes=len(payload),
            kind="test",
            profiles=("core",),
            tags=(),
            url="https://example.invalid/fixture.glb",
            license_spdx="CC0-1.0",
            commercial_use=True,
            expectations={},
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = asset_path(asset, Path(tmp))
            path.parent.mkdir(parents=True)
            path.write_bytes(payload)
            self.assertEqual(verify_asset(asset, Path(tmp)), (True, "ok"))
            path.write_bytes(payload + b"x")
            ok, reason = verify_asset(asset, Path(tmp))
            self.assertFalse(ok)
            self.assertIn("size mismatch", reason)

    def test_failed_forced_fetch_preserves_valid_cached_fixture(self):
        payload = b"poser3d-realworld-fixture"
        asset = Asset(
            id="unit_fixture",
            file="fixture.glb",
            sha256=hashlib.sha256(payload).hexdigest(),
            size_bytes=len(payload),
            kind="test",
            profiles=("core",),
            tags=(),
            url="https://example.invalid/fixture.glb",
            license_spdx="CC0-1.0",
            commercial_use=True,
            expectations={},
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = asset_path(asset, Path(tmp))
            path.parent.mkdir(parents=True)
            path.write_bytes(payload)
            with mock.patch.object(asset_manager, "_download", side_effect=RuntimeError("network down")):
                with self.assertRaises(RuntimeError):
                    asset_manager.fetch_asset(asset, Path(tmp), force=True)
            self.assertEqual(path.read_bytes(), payload)

    def test_scenario_registry_is_unique_valid_and_feature_mapped(self):
        load_builtin_scenarios()
        self.assertGreaterEqual(len(SCENARIOS), 12)
        feature_keys = {feature.key for feature in FEATURES}
        for scenario_id, spec in SCENARIOS.items():
            self.assertEqual(spec["id"], scenario_id)
            self.assertTrue(spec["profiles"], scenario_id)
            self.assertTrue(spec["features"], scenario_id)
            self.assertGreater(spec["timeout_seconds"], 0, scenario_id)
            unknown = sorted(set(spec["features"]) - feature_keys)
            self.assertEqual(unknown, [], scenario_id)
        core, warnings = select_scenarios(["core"], [])
        self.assertFalse(warnings)
        self.assertGreaterEqual(len(core), 10)
        required = required_assets(core)
        self.assertIn("cesium_man", required)
        self.assertIn("fox", required)

    def test_coverage_evidence_files_exist(self):
        for feature in FEATURES:
            for name in feature.synthetic_tests:
                self.assertTrue((REPO_ROOT / "tools" / name).is_file(), f"missing browser evidence {name}")
            for name in feature.unit_tests:
                self.assertTrue((REPO_ROOT / "tests" / name).is_file(), f"missing unit evidence {name}")

    def test_coverage_matrix_has_no_uncovered_features(self):
        rows = coverage_matrix(DEFAULT_TESTS)
        summary = coverage_summary(rows)
        self.assertEqual(summary["total_features"], len(FEATURES))
        self.assertEqual(summary["coverage_ratio"], 1.0)
        self.assertEqual([row for row in rows if row["status"] == "uncovered"], [])

    def test_coverage_matrix_scopes_realworld_evidence_to_passed_scenarios(self):
        rows = coverage_matrix(DEFAULT_TESTS, {"rw.userlocal.sam3d_mhr_detection"})
        by_key = {row["key"]: row for row in rows}
        self.assertEqual(by_key["rigging.mhr_detection"]["realworld_scenarios"], ["rw.userlocal.sam3d_mhr_detection"])
        self.assertEqual(by_key["rigging.mhr_detection"]["status"], "strong")
        self.assertEqual(by_key["posing.photo_pose"]["realworld_scenarios"], [])
        self.assertEqual(by_key["posing.photo_pose"]["status"], "synthetic-only")
        self.assertIn("rw.userlocal.photo_pose_real_estimator", by_key["posing.photo_pose"]["declared_realworld_scenarios"])

    def test_coverage_matrix_scopes_fast_evidence_to_passed_tests(self):
        rows = coverage_matrix(
            DEFAULT_TESTS,
            {"rw.userlocal.sam3d_mhr_detection", "rw.process.host_control_pack_contract"},
            {"test_autorig_diagnostics.py"},
            {"test_host_status_widget.py"},
        )
        by_key = {row["key"]: row for row in rows}
        self.assertEqual(by_key["rigging.mhr_detection"]["status"], "strong")
        self.assertEqual(by_key["posing.photo_pose"]["status"], "uncovered")
        self.assertEqual(by_key["host.status_endpoints"]["status"], "strong")
        self.assertEqual(by_key["control_pack.backend_contract"]["status"], "realworld-only")
        self.assertEqual(by_key["host.status_endpoints"]["unit_tests_passed"], ["test_host_status_widget.py"])
        self.assertIn("test_send_status.py", by_key["host.status_endpoints"]["unit_tests_declared"])

    def test_passed_synthetic_files_ignore_durations(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "baseline.log"
            log.write_text("PASS test_one.py (1.2s)\nFAIL test_two.py (2.0s)\nPASS test_three.py\n", encoding="utf-8")
            self.assertEqual(passed_synthetic_files({"log_path": str(log)}), {"test_one.py", "test_three.py"})

    def test_html_report_surfaces_assertion_counts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = write_html_report(Path(tmp), {
                "run_id": "unit-report",
                "status": "passed",
                "summary": {"total": 1, "passed": 1, "assertions": 7},
                "baseline": {"status": "passed"},
                "git": {"branch": "unit", "commit": "abcdef1234567890", "dirty": False},
                "coverage": {"summary": {"covered_features": 1, "total_features": 1}, "features": []},
                "scenario_results": [{"scenario_id": "rw.unit", "status": "passed", "duration_seconds": 1, "assertion_count": 7, "artifact_dir": str(Path(tmp) / "scenarios" / "rw.unit")}],
            })
            html = path.read_text(encoding="utf-8")
            self.assertIn("<th>Assertions</th>", html)
            self.assertIn("<td>7</td>", html)
            self.assertIn("<strong>Assertions</strong><br>7", html)
            self.assertIn("unit@abcdef123456 (clean)", html)

    def test_editor_open_uses_application_readiness_not_network_idle(self):
        source = (REPO_ROOT / "tools" / "realworld_validation" / "scenario_api.py").read_text(encoding="utf-8")
        self.assertNotIn('wait_for_load_state("networkidle"', source)
        self.assertIn("window.Poser3DRenderLoop", source)
        self.assertIn("bodyLoadsPending === 0", source)

    def test_failure_fingerprint_is_stable_across_paths_and_run_ids(self):
        first = failure_fingerprint("rw.x", "product_assertion", "bad /home/ubuntu/repos/a/run 20270101T000000Z-deadbeef failed")
        second = failure_fingerprint("rw.x", "product_assertion", "bad /tmp/other/run 20270102T000000Z-12345678 failed")
        self.assertEqual(first, second)
        self.assertNotIn("/home/", normalize_message("/home/ubuntu/repo/file"))

    def test_sequence_host_contract_accepts_valid_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            with realworld_server(Path(tmp)) as (base_url, _state):
                def post(path, payload):
                    request = urllib.request.Request(
                        base_url + path,
                        data=json.dumps(payload).encode(),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(request, timeout=5) as response:
                        return json.loads(response.read().decode())

                begin = post("/Poser3D/Sequence/Begin", {
                    "node_id": "unit",
                    "fps": 12,
                    "frame_count": 2,
                    "width": 64,
                    "height": 64,
                    "passes": ["openpose", "depth"],
                    "mode": "keyframes",
                })
                self.assertEqual(begin["status"], "success")
                sequence_id = begin["sequence_id"]
                image_buffer = BytesIO()
                Image.new("RGB", (2, 2), (255, 0, 0)).save(image_buffer, format="PNG")
                image_data_url = "data:image/png;base64," + base64.b64encode(image_buffer.getvalue()).decode("ascii")
                frame_payload = {"frame_index": 0, "passes": {"openpose": image_data_url, "depth": image_data_url}}
                accepted = post("/Poser3D/Sequence/FramesBatch", {"sequence_id": sequence_id, "frames": [frame_payload]})
                self.assertEqual(accepted["accepted"], 1)
                invalid = dict(frame_payload)
                invalid["passes"] = {"openpose": "data:image/png;base64,AA=="}
                with self.assertRaises(Exception):
                    post("/Poser3D/Sequence/FramesBatch", {"sequence_id": sequence_id, "frames": [invalid]})
                frame_payload["frame_index"] = 1
                post("/Poser3D/Sequence/Frame", {"sequence_id": sequence_id, **frame_payload})
                finish = post("/Poser3D/Sequence/Finish", {"sequence_id": sequence_id, "node_id": "unit"})
                self.assertEqual(finish["status"], "success")
                self.assertEqual(finish["frame_count"], 2)

    def test_cached_fixture_structure_matches_manifest_expectations_when_present(self):
        cache = DEFAULT_CACHE_ROOT
        if not cache.is_dir():
            self.skipTest("fixture cache is not staged on this machine")
        import struct

        def glb_json(path):
            data = path.read_bytes()
            if data[:4] != b"glTF":
                raise AssertionError(f"not a binary GLB: {path}")
            length = struct.unpack_from("<I", data, 12)[0]
            return json.loads(data[20:20 + length])

        checked = 0
        for asset in manifest_assets():
            path = asset_path(asset, cache)
            if not path.is_file() or path.suffix.lower() != ".glb":
                continue
            doc = glb_json(path)
            expectations = asset.expectations
            if "skins" in expectations:
                self.assertEqual(len(doc.get("skins", [])), int(expectations["skins"]), asset.id)
            if "animations_min" in expectations:
                self.assertGreaterEqual(len(doc.get("animations", [])), int(expectations["animations_min"]), asset.id)
            checked += 1
        if not checked:
            self.skipTest("no GLB fixtures are staged in the configured cache")

    def test_real_asset_route_serves_only_verified_cache_shape(self):
        with tempfile.TemporaryDirectory() as tmp:
            asset_dir = Path(tmp) / "cesium_man"
            asset_dir.mkdir()
            payload = b"glb-test-payload"
            (asset_dir / "CesiumMan.glb").write_bytes(payload)
            with realworld_server(Path(tmp)) as (base_url, _state):
                with urllib.request.urlopen(base_url + "/poser3d_assets/realworld/cesium_man/CesiumMan.glb", timeout=5) as response:
                    self.assertEqual(response.read(), payload)
                with self.assertRaises(Exception):
                    urllib.request.urlopen(base_url + "/poser3d_assets/realworld/cesium_man/missing.glb", timeout=5)
                outside = Path(tmp) / "outside.glb"
                outside.write_bytes(b"outside")
                link = asset_dir / "linked.glb"
                try:
                    link.symlink_to(outside)
                    with self.assertRaises(Exception):
                        urllib.request.urlopen(base_url + "/poser3d_assets/realworld/cesium_man/linked.glb", timeout=5)
                except OSError:
                    pass

    def test_repair_classification_includes_runner_crashes(self):
        failures = classify_report({"status": "runner_crashed", "scenario_results": [], "failure_summary": "Missing report /tmp/run/report.json"})
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0]["failure_class"], "runner_crashed")
        self.assertTrue(failures[0]["fingerprint"])

    def test_repair_classification_includes_unit_baseline_failures(self):
        failures = classify_report({
            "status": "failed",
            "unit_baseline": {"status": "failed", "tests": [{"name": "test_pose_control.py", "status": "failed"}]},
            "scenario_results": [],
        })
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0]["failure_class"], "unit_regression_failure")
        self.assertIn("test_pose_control.py", failures[0]["message"])

    def test_repair_classification_preserves_fingerprints_and_asset_ids(self):
        report = {
            "status": "failed",
            "scenario_results": [
                {
                    "scenario_id": "rw.example",
                    "status": "failed",
                    "failure_class": "product_assertion",
                    "failure_fingerprint": "abc123",
                    "error": {"message": "expected rig quality"},
                }
            ],
        }
        failures = classify_report(report)
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0]["fingerprint"], "abc123")
        preflight = {
            "status": "preflight_failed",
            "preflight": {
                "checks": [
                    {"name": "required_fixture_cache", "ok": False, "details": {"missing": {"fox": {"reason": "missing"}}}}
                ]
            },
        }
        asset_failures = classify_report(preflight)
        self.assertEqual(asset_failures[0]["failure_class"], "asset_missing")
        self.assertEqual(asset_failures[0]["asset_ids"], ["fox"])

    def test_timeout_output_accepts_bytes_and_text(self):
        self.assertEqual(decode_timeout_output(b"partial\xff"), "partial�")
        self.assertEqual(decode_timeout_output("text"), "text")
        self.assertEqual(decode_timeout_output(None), "")

    def test_passing_run_resolves_only_exercised_memory_entries(self):
        memory = {"failures": {
            "a": {"status": "quarantined", "scenario_id": "rw.one"},
            "b": {"status": "active", "scenario_id": "rw.two"},
        }}
        resolve_passed_memory_entries(memory, {
            "preflight": {"ok": True},
            "baseline": {"status": "skipped"},
            "unit_baseline": {"status": "skipped"},
            "scenario_results": [{"scenario_id": "rw.one", "status": "passed"}],
        }, "loop-test")
        self.assertEqual(memory["failures"]["a"]["status"], "resolved")
        self.assertEqual(memory["failures"]["a"]["resolved_in_loop"], "loop-test")
        self.assertEqual(memory["failures"]["b"]["status"], "active")

    def test_shell_entry_points_parse(self):
        for name in ["stage_realworld_validation.sh", "run_realworld_validation.sh", "repair_realworld_validation.sh"]:
            path = REPO_ROOT / "tools" / "realworld_validation" / name
            result = subprocess.run(["bash", "-n", str(path)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_runner_rejects_unknown_explicit_scenario(self):
        result = subprocess.run(
            [sys.executable, "-m", "tools.realworld_validation.runner", "--scenarios", "not_a_real_scenario"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("Unknown explicit scenario", result.stderr)

    def test_runner_and_repair_loop_default_to_held_stage(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner = subprocess.run(
                [sys.executable, "-m", "tools.realworld_validation.runner", "--profiles", "core", "--artifact-root", str(Path(tmp) / "runner-artifacts")],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(runner.returncode, 0, runner.stderr)
            self.assertTrue(json.loads(runner.stdout)["held"])
            repair = subprocess.run(
                [sys.executable, "-m", "tools.realworld_validation.repair_loop", "--profiles", "core", "--artifact-root", str(Path(tmp) / "repair-artifacts")],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(repair.returncode, 0, repair.stderr)
            self.assertTrue(json.loads(repair.stdout)["held"])


if __name__ == "__main__":
    unittest.main()
