import argparse
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "frontend"
ASSETS_DIR = REPO_ROOT / "assets"

DEFAULT_TESTS = [
    "test_render_loop.py",
    "test_lens_postprocess.py",
    "test_line_art_pass.py",
    "test_morph_targets.py",
    "test_proportions.py",
    "test_humanoid_rig.py",
    "test_skin_selection.py",
    "test_direct_pose.py",
    "test_autopose_lite.py",
    "test_interaction_history.py",
    "test_history_asset_restore.py",
    "test_history_background_restore.py",
    "test_hand_pose_mirror.py",
    "test_advanced_hands.py",
    "test_frame_fit_controls.py",
    "test_analytic_two_bone_ik.py",
    "test_ik_hardening.py",
    "test_anatomical_limits.py",
    "test_render_camera_separation.py",
    "test_constraints_attachments.py",
    "test_scene_object_semantics.py",
    "test_scene_plan_view.py",
    "test_scene_primitives_assets.py",
    "test_scene_object_catalog.py",
    "test_spatial_bbox.py",
    "test_editor_diagnostics.py",
    "test_floor_lying_poses.py",
    "test_animation_scrubber.py",
    "test_bone_mapping_ui.py",
    "test_lookat_gaze.py",
    "test_pose_json_transfer.py",
    "test_all_poses_all_mannequins.py",
    "test_review_bugfixes.py",
    "test_photo_to_pose.py",
    "test_turntable_and_bg_opacity.py",
    "test_pose_mask_and_blend.py",
    "test_photo_pose_refinements.py",
    "test_hand_grips_and_custom.py",
    "test_guides_lighting_smart_import.py",
    "test_sequence_timeline.py",
    "test_autorig_diagnostics.py",
    "test_autorig_skeleton.py",
    "test_autorig_binding.py",
    "test_autorig_performance.py",
    "test_autorig_correctives.py",
    "test_autorig_templates.py",
]

MODEL_EXTENSIONS = (".glb", ".gltf", ".fbx", ".obj")

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("model/gltf-binary", ".glb")
mimetypes.add_type("model/gltf+json", ".gltf")
mimetypes.add_type("application/octet-stream", ".fbx")
mimetypes.add_type("text/plain", ".obj")


class MockServerState:
    def __init__(self, temp_dir: Path):
        self.temp_dir = temp_dir
        self.lock = threading.Lock()
        self.node_states = {}
        self.latest_state = None
        self.uploaded_model_path = None

    def store_pose(self, data: dict):
        node_id = str(data.get("node_id") or "")
        scene = data.get("scene") if isinstance(data.get("scene"), dict) else data.get("scene_json", {})
        if not isinstance(scene, dict):
            scene = {}
        render = scene.get("render") if isinstance(scene.get("render"), dict) else {}
        control_summary = scene.get("control_pack") if isinstance(scene.get("control_pack"), dict) else {}
        send_report = scene.get("send_report") if isinstance(scene.get("send_report"), dict) else {}
        validation = send_report.get("validation") if isinstance(send_report.get("validation"), dict) else {}
        bundle = data.get("control_bundle") if isinstance(data.get("control_bundle"), dict) else {}

        passes = control_summary.get("passes")
        if not isinstance(passes, list):
            passes = send_report.get("passes")
        if not isinstance(passes, list):
            bundle_passes = bundle.get("passes")
            passes = list(bundle_passes.keys()) if isinstance(bundle_passes, dict) else []
        passes = [str(item) for item in passes]

        objects = scene.get("objects") if isinstance(scene.get("objects"), list) else []
        obj_count = control_summary.get("object_count")
        if obj_count is None:
            obj_count = send_report.get("object_count")
        if obj_count is None:
            obj_count = len(objects)

        people_count = control_summary.get("people_count")
        if people_count is None:
            people_count = send_report.get("people_count")
        if people_count is None:
            kp_people = bundle.get("keypoints", {}).get("people", []) if isinstance(bundle.get("keypoints"), dict) else []
            people_count = len(kp_people) if isinstance(kp_people, list) else 0

        width = int(render.get("width") or control_summary.get("width") or send_report.get("width") or bundle.get("width") or 0)
        height = int(render.get("height") or control_summary.get("height") or send_report.get("height") or bundle.get("height") or 0)
        errors = validation.get("errors") if isinstance(validation.get("errors"), list) else []
        warnings = validation.get("warnings") if isinstance(validation.get("warnings"), list) else []
        sent_at = send_report.get("sent_at") or ""

        dims = f"{width}x{height}" if width and height else "unknown dimensions"
        summary = (
            f"3D Poser last received a {dims} scene with {int(obj_count)} object(s) and "
            f"{int(people_count)} posed bod{'y' if int(people_count) == 1 else 'ies'}."
        )
        if errors:
            summary += f" Validation has {len(errors)} error(s)."
        elif warnings:
            summary += f" Validation has {len(warnings)} warning(s)."

        report = {
            "node_id": node_id,
            "has_pose": True,
            "has_background": bool(data.get("background_base64")),
            "control_pack_available": bool(bundle),
            "width": width,
            "height": height,
            "object_count": int(obj_count),
            "people_count": int(people_count),
            "passes": passes,
            "sent_at": sent_at,
            "errors": errors,
            "warnings": warnings,
            "summary": summary,
        }
        with self.lock:
            if node_id:
                self.node_states[node_id] = report
            else:
                self.latest_state = report

    def describe_node(self, node_id: str):
        with self.lock:
            report = self.node_states.get(node_id) if node_id else self.latest_state
            if report:
                return dict(report)
        return {
            "node_id": node_id,
            "has_pose": False,
            "has_background": False,
            "control_pack_available": False,
            "summary": "3D Poser has not received a scene yet.",
        }

    def save_uploaded_model(self, filename: str, payload: bytes):
        ext = Path(filename or "").suffix.lower()
        if ext not in MODEL_EXTENSIONS:
            return None, "Only .glb, .gltf, .fbx, or .obj files are supported"
        with self.lock:
            for candidate in MODEL_EXTENSIONS:
                old = self.temp_dir / f"last_loaded{candidate}"
                if old.exists():
                    old.unlink()
            target = self.temp_dir / f"last_loaded{ext}"
            target.write_bytes(payload)
            self.uploaded_model_path = target
        return f"/poser3d_assets/models/last_loaded{ext}", None

    def clear_uploaded_model(self):
        with self.lock:
            for candidate in MODEL_EXTENSIONS:
                old = self.temp_dir / f"last_loaded{candidate}"
                if old.exists():
                    old.unlink()
            self.uploaded_model_path = None

    def glb_status(self):
        with self.lock:
            if self.uploaded_model_path and self.uploaded_model_path.exists():
                ext = self.uploaded_model_path.suffix.lstrip(".")
                name = self.uploaded_model_path.name
                return {
                    "exists": True,
                    "format": ext,
                    "file_name": name,
                    "url": f"/poser3d_assets/models/{name}",
                }
        return {"exists": False}


def parse_multipart_file(content_type: str, body: bytes):
    match = re.search(r'boundary=([^;]+)', content_type or "")
    if not match:
        return None, None
    boundary = match.group(1).strip().strip('"').encode("utf-8")
    parts = body.split(b"--" + boundary)
    for part in parts:
        if b"\r\n\r\n" not in part:
            continue
        header_bytes, payload = part.split(b"\r\n\r\n", 1)
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        headers = header_bytes.decode("utf-8", errors="replace")
        if 'name="file"' not in headers and "name='file'" not in headers:
            continue
        fn_match = re.search(r'filename="([^"]*)"', headers)
        filename = fn_match.group(1) if fn_match else "upload.glb"
        return filename, payload
    return None, None


class MockPoserHandler(BaseHTTPRequestHandler):
    timeout = 10

    def __init__(self, *args, state: MockServerState, **kwargs):
        self.state = state
        super().__init__(*args, **kwargs)

    def log_message(self, format, *args):
        pass

    def _send_json(self, payload, status=HTTPStatus.OK):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_file(self, file_path: Path):
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        data = file_path.read_bytes()
        mime, _ = mimetypes.guess_type(str(file_path))
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _read_body(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        return self.rfile.read(length) if length > 0 else b""

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == "/Poser3D/GLBStatus":
            self._send_json(self.state.glb_status())
            return

        if path == "/Poser3D/Status":
            query = parse_qs(parsed.query)
            node_id = str((query.get("node_id") or [""])[0] or "")
            self._send_json(self.state.describe_node(node_id))
            return

        if path.startswith("/poser3d_ui/"):
            rel = path[len("/poser3d_ui/"):].lstrip("/") or "index.html"
            target = (FRONTEND_DIR / rel).resolve()
            if not str(target).startswith(str(FRONTEND_DIR.resolve())):
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._send_file(target)
            return

        if path.startswith("/poser3d_assets/"):
            rel = path[len("/poser3d_assets/"):].lstrip("/")
            if rel.startswith("models/"):
                temp_target = (self.state.temp_dir / Path(rel).name).resolve()
                if temp_target.is_file():
                    self._send_file(temp_target)
                    return
            target = (ASSETS_DIR / rel).resolve()
            if not str(target).startswith(str(ASSETS_DIR.resolve())):
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._send_file(target)
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == "/Poser3D":
            body = self._read_body()
            data = json.loads(body.decode("utf-8") or "{}")
            if "image_base64" not in data:
                self._send_json({"status": "error", "message": "Missing image_base64"}, status=HTTPStatus.BAD_REQUEST)
                return
            self.state.store_pose(data)
            self._send_json({"status": "success", "message": "ok"})
            return

        if path == "/Poser3D/UploadGLB":
            body = self._read_body()
            filename, payload = parse_multipart_file(self.headers.get("Content-Type", ""), body)
            if payload is None:
                self._send_json({"status": "error", "message": "No file field sent"}, status=HTTPStatus.BAD_REQUEST)
                return
            url, err = self.state.save_uploaded_model(filename, payload)
            if err:
                self._send_json({"status": "error", "message": err}, status=HTTPStatus.BAD_REQUEST)
                return
            self._send_json({"status": "success", "message": "Model upload processed", "url": url})
            return

        if path == "/Poser3D/ClearGLB":
            self.state.clear_uploaded_model()
            self._send_json({"status": "success", "message": "Cleared"})
            return

        if path == "/Poser3D/SaveInput":
            self._send_json({"status": "success", "message": "Saved"})
            return

        if path == "/Poser3D/EstimatePose":
            body = self._read_body()
            data = json.loads(body.decode("utf-8") or "{}")
            if not isinstance(data.get("image_base64"), str) or not data["image_base64"].strip():
                self._send_json({"status": "error", "message": "Missing image_base64"}, status=HTTPStatus.BAD_REQUEST)
                return
            self._send_json({
                "status": "success",
                "found": True,
                "detected_count": 1,
                "width": 512,
                "height": 768,
                "yaw_deg": 24.0,
                "torso_lean_deg": 3.5,
                "facing": "three_quarter_right",
                "backend": "mock-yolo11s-pose",
                "keypoints": {
                    "nose": [0.52, 0.16, 0.98],
                    "left_eye": [0.54, 0.14, 0.96],
                    "right_eye": [0.49, 0.14, 0.96],
                    "left_shoulder": [0.60, 0.28, 0.97],
                    "right_shoulder": [0.41, 0.28, 0.97],
                    "left_elbow": [0.65, 0.41, 0.95],
                    "right_elbow": [0.33, 0.24, 0.95],
                    "left_wrist": [0.67, 0.54, 0.93],
                    "right_wrist": [0.27, 0.14, 0.93],
                    "left_hip": [0.56, 0.54, 0.96],
                    "right_hip": [0.44, 0.54, 0.96],
                    "left_knee": [0.57, 0.72, 0.94],
                    "right_knee": [0.43, 0.72, 0.94],
                    "left_ankle": [0.58, 0.90, 0.91],
                    "right_ankle": [0.42, 0.90, 0.91],
                },
            })
            return

        if path == "/Poser3D/Turntable":
            body = self._read_body()
            data = json.loads(body.decode("utf-8") or "{}")
            pack = data.get("turntable_pack") if isinstance(data.get("turntable_pack"), dict) else data.get("sheet_pack")
            frames = pack.get("frames") if isinstance(pack, dict) else None
            if not isinstance(frames, list) or not frames:
                self._send_json({"status": "error", "message": "Invalid turntable_pack"}, status=HTTPStatus.BAD_REQUEST)
                return
            self._send_json({"status": "success", "frame_count": len(frames), "preset": pack.get("preset", "custom")})
            return

        if path == "/Poser3D/ClearTurntable":
            self._send_json({"status": "success"})
            return

        self.send_error(HTTPStatus.NOT_FOUND)


class _MockHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True
    allow_reuse_address = True


def main():
    parser = argparse.ArgumentParser(description="Run Poser3D Playwright frontend tests against a local mock server.")
    parser.add_argument("tests", nargs="*", help="Specific test filenames under tools/ to run (defaults to full suite).")
    args = parser.parse_args()

    selected = args.tests or DEFAULT_TESTS
    tools_dir = REPO_ROOT / "tools"
    test_paths = []
    for name in selected:
        candidate = tools_dir / (name if name.endswith(".py") else f"{name}.py")
        if not candidate.is_file():
            print(f"ERROR: test script not found: {candidate}", file=sys.stderr)
            return 2
        test_paths.append(candidate)

    passed = []
    failed = []
    for script in test_paths:
        with tempfile.TemporaryDirectory(prefix="poser3d_mock_") as tmp:
            state = MockServerState(Path(tmp))
            handler = partial(MockPoserHandler, state=state)
            server = _MockHTTPServer(("127.0.0.1", 0), handler)
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{port}"
            try:
                start = time.monotonic()
                print(f"--- Running {script.name} ({base_url}) ---", flush=True)
                env = dict(os.environ)
                env["PYTHONUTF8"] = "1"
                result = subprocess.run(
                    [sys.executable, str(script), "--base-url", base_url],
                    cwd=str(REPO_ROOT),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                elapsed = time.monotonic() - start
                if result.returncode == 0:
                    print(f"PASS {script.name} ({elapsed:.1f}s)")
                    passed.append(script.name)
                else:
                    print(f"FAIL {script.name} ({elapsed:.1f}s, code={result.returncode})")
                    if result.stdout:
                        print(result.stdout.strip())
                    if result.stderr:
                        print(result.stderr.strip(), file=sys.stderr)
                    failed.append(script.name)
            finally:
                server.shutdown()
                server.server_close()

    print(f"\nFrontend test summary: {len(passed)} passed, {len(failed)} failed")
    if failed:
        print("Failed tests:", ", ".join(failed), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
