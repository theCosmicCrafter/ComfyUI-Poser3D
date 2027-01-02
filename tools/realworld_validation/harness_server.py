"""Local deterministic Poser3D host-server harness for real-world scenarios."""

from __future__ import annotations

import base64
import json
import re
import sys
import tempfile
import threading
import time
import types
from contextlib import contextmanager
from functools import partial
from http import HTTPStatus
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from PIL import Image

from tools.run_frontend_tests import MockPoserHandler, MockServerState, _MockHTTPServer

from .asset_manager import manifest_assets

ASSET_URL_RE = re.compile(r"^/poser3d_assets/realworld/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+\.(?:glb|gltf|fbx|obj|png|jpg|jpeg|webp))$")

DATA_URL_PREFIX_RE = re.compile(r"^data:image/[A-Za-z0-9.+-]+;base64,")


def valid_image_data_url(encoded: str) -> bool:
    if not isinstance(encoded, str) or not DATA_URL_PREFIX_RE.match(encoded.strip()):
        return False
    try:
        raw = base64.b64decode(DATA_URL_PREFIX_RE.sub("", encoded.strip(), count=1), validate=True)
        with Image.open(BytesIO(raw)) as image:
            image.verify()
        return True
    except Exception:
        return False


class RealWorldPoserHandler(MockPoserHandler):
    """Mock host plus fixture serving and sequence-batch endpoints.

    The normal regression server only exercises single-scene send/upload paths.
    This harness additionally emulates the sequence streaming contract closely
    enough for browser end-to-end validation while keeping every byte local.
    """

    def __init__(self, *args, cache_root: Path, **kwargs):
        self.cache_root = Path(cache_root)
        super().__init__(*args, **kwargs)

    def _json_body(self) -> dict:
        body = self._read_body()
        try:
            data = json.loads(body.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            return {}
        return data if isinstance(data, dict) else {}

    def _sequence_sessions(self) -> dict:
        if not hasattr(self.state, "sequence_sessions"):
            self.state.sequence_sessions = {}
        return self.state.sequence_sessions

    def _send_bad_sequence(self, message: str, status=HTTPStatus.BAD_REQUEST):
        self._send_json({"status": "error", "message": message}, status=status)

    def _handle_sequence_post(self, path: str) -> bool:
        if path == "/Poser3D/Sequence/Begin":
            data = self._json_body()
            frame_count = int(data.get("frame_count") or 0)
            width = int(data.get("width") or 0)
            height = int(data.get("height") or 0)
            passes = data.get("passes") if isinstance(data.get("passes"), list) else []
            if frame_count < 1 or width < 32 or height < 32 or not passes:
                self._send_bad_sequence("Invalid sequence begin payload")
                return True
            sessions = self._sequence_sessions()
            sequence_id = f"rwseq-{int(time.time() * 1000)}-{len(sessions) + 1}"
            sessions[sequence_id] = {
                "sequence_id": sequence_id,
                "node_id": str(data.get("node_id") or ""),
                "fps": float(data.get("fps") or 24),
                "frame_count": frame_count,
                "width": width,
                "height": height,
                "passes": [str(p) for p in passes],
                "mode": str(data.get("mode") or "keyframes"),
                "frames": {},
                "finished": False,
            }
            self._send_json({"status": "success", "sequence_id": sequence_id})
            return True

        if path in ("/Poser3D/Sequence/Frame", "/Poser3D/Sequence/FramesBatch"):
            data = self._json_body()
            sequence_id = str(data.get("sequence_id") or "")
            session = self._sequence_sessions().get(sequence_id)
            if not session or session.get("finished"):
                self._send_bad_sequence("Unknown or finished sequence_id", HTTPStatus.NOT_FOUND)
                return True
            if path.endswith("Frame"):
                frames = [data]
            else:
                frames = data.get("frames") if isinstance(data.get("frames"), list) else []
            if not frames:
                self._send_bad_sequence("No sequence frames supplied")
                return True
            errors = []
            for entry in frames:
                if not isinstance(entry, dict):
                    errors.append("frame entry is not an object")
                    continue
                frame_index = entry.get("frame_index")
                passes = entry.get("passes")
                if not isinstance(frame_index, int) or frame_index < 0 or frame_index >= session["frame_count"]:
                    errors.append(f"invalid frame_index {frame_index!r}")
                    continue
                if not isinstance(passes, dict) or not passes:
                    errors.append(f"frame {frame_index} has no passes")
                    continue
                bad_passes = []
                for pass_name, encoded in passes.items():
                    if pass_name not in session["passes"]:
                        bad_passes.append(f"unexpected pass {pass_name}")
                    if not valid_image_data_url(encoded):
                        bad_passes.append(f"pass {pass_name} is not a decodable image data URL")
                if bad_passes:
                    errors.extend(f"frame {frame_index}: {item}" for item in bad_passes)
                    continue
                session["frames"][frame_index] = {str(k): v for k, v in passes.items()}
            if errors:
                self._send_bad_sequence("; ".join(errors[:8]))
                return True
            self._send_json({"status": "success", "accepted": len(frames)})
            return True

        if path == "/Poser3D/Sequence/Finish":
            data = self._json_body()
            sequence_id = str(data.get("sequence_id") or "")
            session = self._sequence_sessions().get(sequence_id)
            if not session:
                self._send_bad_sequence("Unknown sequence_id", HTTPStatus.NOT_FOUND)
                return True
            missing = [index for index in range(session["frame_count"]) if index not in session["frames"]]
            if missing:
                self._send_bad_sequence(f"Missing sequence frames: {missing[:12]}")
                return True
            session["finished"] = True
            session["finished_at"] = time.time()
            self._send_json({
                "status": "success",
                "sequence_id": sequence_id,
                "frame_count": len(session["frames"]),
                "fps": session["fps"],
                "width": session["width"],
                "height": session["height"],
                "passes": session["passes"],
            })
            return True

        return False

    def do_POST(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        if path == "/Poser3D/EstimatePose":
            data = self._json_body()
            image_base64 = data.get("image_base64")
            if not isinstance(image_base64, str) or not image_base64.strip():
                self._send_json({"status": "error", "message": "Missing image_base64"}, status=HTTPStatus.BAD_REQUEST)
                return
            try:
                from pose_estimator import estimate_pose_from_base64

                result = estimate_pose_from_base64(image_base64)
                self._send_json({"status": "success", **result})
            except ValueError as exc:
                self._send_json({"status": "error", "message": str(exc)}, status=HTTPStatus.BAD_REQUEST)
            except (FileNotFoundError, RuntimeError) as exc:
                self._send_json({"status": "error", "message": str(exc)}, status=HTTPStatus.SERVICE_UNAVAILABLE)
            except Exception as exc:
                self._send_json({"status": "error", "message": str(exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return
        if self._handle_sequence_post(path):
            return
        super().do_POST()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        if path == "/__poser3d_realworld_state":
            self._send_json({"sequence_sessions": self._sequence_sessions()})
            return

        if path == "/Poser3D/Sequence/Status":
            query = parse_qs(parsed.query)
            sequence_id = str((query.get("sequence_id") or [""])[0] or "")
            session = self._sequence_sessions().get(sequence_id)
            if not session:
                self._send_json({"exists": False})
                return
            self._send_json({
                "exists": True,
                "sequence_id": sequence_id,
                "frame_count": session["frame_count"],
                "received_frames": len(session["frames"]),
                "finished": session["finished"],
                "passes": session["passes"],
            })
            return

        match = ASSET_URL_RE.match(path)
        if match:
            asset_id, filename = match.groups()
            try:
                asset = next(asset for asset in manifest_assets() if asset.id == asset_id)
            except StopIteration:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            if asset.file != filename:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            cache_root = self.cache_root.resolve()
            target = (cache_root / asset_id / filename).resolve()
            if cache_root not in target.parents:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._send_file(target)
            return

        super().do_GET()


@contextmanager
def realworld_server(cache_root: Path):
    """Run an isolated local host server on an ephemeral port."""

    with tempfile.TemporaryDirectory(prefix="poser3d_realworld_mock_") as tmp:
        state = MockServerState(Path(tmp))
        state.sequence_sessions = {}
        if "folder_paths" not in sys.modules:
            folder_paths = types.ModuleType("folder_paths")
            folder_paths.models_dir = str(Path(cache_root) / "models")
            sys.modules["folder_paths"] = folder_paths
        handler = partial(RealWorldPoserHandler, state=state, cache_root=Path(cache_root))
        server = _MockHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_address[1]}", state
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
