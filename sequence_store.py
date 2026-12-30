"""Disk-backed video sequence session store for Poser3D.

Streams per-frame control passes to a temp session directory so multi-second
animations (e.g. 22-121 frames across multiple passes) do not exhaust process
RAM or single-JSON HTTP payload limits.
"""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
from io import BytesIO
from pathlib import Path

from PIL import Image

SEQUENCE_SCHEMA = "poser3d-sequence-pack/v1"
ALLOWED_PASSES = ("openpose", "depth", "normal", "shaded_mesh", "line_art", "optical_flow")
MAX_SEQUENCE_FRAMES = 2048
MAX_FRAME_BASE64_CHARS = 24_000_000
MAX_FRAME_PIXELS = 4096 * 4096
MAX_STORED_SESSIONS = 8
SEQUENCE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
DATA_URL_PREFIX_RE = re.compile(r"^data:image/[A-Za-z0-9.+-]+;base64,")


def _default_sequence_root() -> Path:
    try:
        import folder_paths  # type: ignore

        base = Path(folder_paths.get_temp_directory())
    except Exception:
        base = Path(tempfile.gettempdir())
    return base / "poser3d_sequences"


def _validate_sequence_id(sequence_id: str) -> str:
    sid = str(sequence_id or "").strip()
    if not SEQUENCE_ID_RE.fullmatch(sid):
        raise ValueError("Invalid sequence_id: expected 1-64 alphanumeric, '_' or '-' characters.")
    return sid


def _decode_png_rgb(image_b64: str) -> Image.Image:
    if not isinstance(image_b64, str) or not image_b64.strip():
        raise ValueError("Frame pass payload must be a non-empty base64 string.")
    if len(image_b64) > MAX_FRAME_BASE64_CHARS:
        raise ValueError("Frame pass payload exceeds size limit.")
    raw_b64 = DATA_URL_PREFIX_RE.sub("", image_b64.strip(), count=1)
    try:
        raw_bytes = base64.b64decode(raw_b64, validate=True)
    except Exception as exc:
        raise ValueError("Invalid base64 image payload.") from exc
    try:
        with Image.open(BytesIO(raw_bytes)) as img:
            w, h = img.size
            if w <= 0 or h <= 0 or (w * h) > MAX_FRAME_PIXELS:
                raise ValueError(f"Frame dimensions {w}x{h} exceed safety limits.")
            return img.convert("RGB")
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Unable to decode frame image.") from exc


class SequenceStore:
    """Thread-safe disk-backed manager for Poser3D animation sequences."""

    def __init__(self, root_dir: str | Path | None = None, max_sessions: int = MAX_STORED_SESSIONS) -> None:
        self._root_dir = Path(root_dir) if root_dir is not None else None
        self._max_sessions = max(1, int(max_sessions))
        self._lock = threading.RLock()
        self._latest_by_node: dict[str, str] = {}
        self._latest_global: str = ""
        self._revision: int = 0

    @property
    def root_dir(self) -> Path:
        if self._root_dir is None:
            self._root_dir = _default_sequence_root()
        return self._root_dir

    def _session_dir(self, sequence_id: str) -> Path:
        sid = _validate_sequence_id(sequence_id)
        root = self.root_dir.resolve()
        candidate = (root / sid).resolve()
        if candidate.parent != root:
            raise ValueError("Invalid sequence_id path.")
        return candidate

    def _read_manifest(self, session_dir: Path) -> dict | None:
        manifest_path = session_dir / "manifest.json"
        if not manifest_path.is_file():
            return None
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def _write_manifest(self, session_dir: Path, manifest: dict) -> None:
        manifest_path = session_dir / "manifest.json"
        tmp_path = session_dir / f"manifest.{secrets.token_hex(4)}.tmp"
        tmp_path.write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp_path, manifest_path)

    def _prune_old_sessions(self, keep_ids: set[str] | None = None) -> None:
        root = self.root_dir
        if not root.is_dir():
            return
        keep = keep_ids or set()
        entries: list[tuple[float, Path]] = []
        for child in root.iterdir():
            if not child.is_dir():
                continue
            try:
                mtime = child.stat().st_mtime
            except OSError:
                mtime = 0.0
            entries.append((mtime, child))
        if len(entries) <= self._max_sessions:
            return
        entries.sort(key=lambda item: item[0])
        to_remove = len(entries) - self._max_sessions
        for _, child in entries:
            if to_remove <= 0:
                break
            if child.name in keep:
                continue
            shutil.rmtree(child, ignore_errors=True)
            to_remove -= 1

    def begin_session(
        self,
        *,
        node_id: str = "",
        fps: float = 24.0,
        frame_count: int = 39,
        width: int = 768,
        height: int = 512,
        passes: list[str] | None = None,
        mode: str = "keyframes",
        label: str = "",
    ) -> dict:
        try:
            count = int(frame_count)
        except (TypeError, ValueError) as exc:
            raise ValueError("frame_count must be an integer.") from exc
        if count < 1 or count > MAX_SEQUENCE_FRAMES:
            raise ValueError(f"frame_count must be between 1 and {MAX_SEQUENCE_FRAMES}.")

        try:
            fps_val = float(fps)
        except (TypeError, ValueError) as exc:
            raise ValueError("fps must be a positive number.") from exc
        if fps_val <= 0 or fps_val > 240:
            raise ValueError("fps must be between 0 and 240.")

        try:
            w_val = int(width)
            h_val = int(height)
        except (TypeError, ValueError) as exc:
            raise ValueError("width and height must be integers.") from exc
        if w_val < 32 or h_val < 32 or (w_val * h_val) > MAX_FRAME_PIXELS:
            raise ValueError("width and height must be >= 32 and within pixel limits.")

        if passes is None:
            requested_passes = ["openpose", "depth"]
        elif isinstance(passes, list):
            requested_passes = [p for p in passes if isinstance(p, str) and p in ALLOWED_PASSES]
        else:
            raise ValueError("passes must be a list of pass names.")
        if not requested_passes:
            raise ValueError(f"passes must include at least one of: {', '.join(ALLOWED_PASSES)}")

        # Deduplicate while preserving order.
        dedup_passes = list(dict.fromkeys(requested_passes))
        clean_node_id = str(node_id or "").strip()
        clean_mode = str(mode or "keyframes").strip()[:32]
        clean_label = str(label or "").strip()[:120]

        with self._lock:
            self.root_dir.mkdir(parents=True, exist_ok=True)
            sequence_id = f"seq_{int(time.time())}_{secrets.token_hex(4)}"
            session_dir = self._session_dir(sequence_id)
            session_dir.mkdir(parents=True, exist_ok=True)
            for pass_name in dedup_passes:
                (session_dir / pass_name).mkdir(parents=True, exist_ok=True)

            now = time.time()
            manifest = {
                "schema": SEQUENCE_SCHEMA,
                "sequence_id": sequence_id,
                "node_id": clean_node_id,
                "mode": clean_mode,
                "label": clean_label,
                "fps": fps_val,
                "frame_count": count,
                "width": w_val,
                "height": h_val,
                "requested_passes": dedup_passes,
                "available_passes": [],
                "pass_frame_counts": {p: 0 for p in dedup_passes},
                "written_frames": {p: [] for p in dedup_passes},
                "finalized": False,
                "revision": self._revision,
                "created_at": now,
                "updated_at": now,
            }
            self._write_manifest(session_dir, manifest)
            self._prune_old_sessions(keep_ids={sequence_id})
            return manifest

    def write_frame(self, sequence_id: str, frame_index: int, passes_b64: dict[str, str]) -> dict:
        session_dir = self._session_dir(sequence_id)
        if not session_dir.is_dir():
            raise FileNotFoundError(f"Sequence session '{sequence_id}' not found.")

        with self._lock:
            manifest = self._read_manifest(session_dir)
            if not manifest:
                raise FileNotFoundError(f"Sequence manifest for '{sequence_id}' is missing.")
            expected_count = int(manifest.get("frame_count", 0))

        try:
            idx = int(frame_index)
        except (TypeError, ValueError) as exc:
            raise ValueError("frame_index must be an integer.") from exc
        if idx < 0 or idx >= expected_count:
            raise ValueError(f"frame_index {idx} out of bounds [0, {expected_count}).")

        if not isinstance(passes_b64, dict) or not passes_b64:
            raise ValueError("passes must be a non-empty object mapping pass_name -> base64 image.")

        valid_items = [(k, v) for k, v in passes_b64.items() if k in ALLOWED_PASSES and isinstance(v, str) and v.strip()]
        if not valid_items:
            raise ValueError("No valid pass images found in frame payload.")

        written_passes: list[str] = []
        # Decode & save PNGs outside lock? Safe because each (sequence_id, pass_name, idx) is unique.
        for pass_name, b64 in valid_items:
            rgb = _decode_png_rgb(b64)
            pass_dir = session_dir / pass_name
            pass_dir.mkdir(parents=True, exist_ok=True)
            out_path = pass_dir / f"frame_{idx:04d}.png"
            tmp_path = pass_dir / f"frame_{idx:04d}.{secrets.token_hex(4)}.tmp.png"
            rgb.save(tmp_path, format="PNG")
            os.replace(tmp_path, out_path)
            written_passes.append(pass_name)

        with self._lock:
            manifest = self._read_manifest(session_dir) or {}
            wf = manifest.setdefault("written_frames", {})
            pfc = manifest.setdefault("pass_frame_counts", {})
            for pass_name in written_passes:
                indices = set(wf.get(pass_name) or [])
                indices.add(idx)
                sorted_idx = sorted(indices)
                wf[pass_name] = sorted_idx
                pfc[pass_name] = len(sorted_idx)
            manifest["updated_at"] = time.time()
            self._write_manifest(session_dir, manifest)

        return {
            "sequence_id": sequence_id,
            "frame_index": idx,
            "written_passes": written_passes,
        }

    def write_frames_batch(self, sequence_id: str, frames: list[dict]) -> dict:
        if not isinstance(frames, list) or not frames:
            raise ValueError("frames must be a non-empty list.")
        if len(frames) > 32:
            raise ValueError("Batch exceeds 32 frames per request.")

        session_dir = self._session_dir(sequence_id)
        if not session_dir.is_dir():
            raise FileNotFoundError(f"Sequence session '{sequence_id}' not found.")

        with self._lock:
            manifest = self._read_manifest(session_dir)
            if not manifest:
                raise FileNotFoundError(f"Sequence manifest for '{sequence_id}' is missing.")
            expected_count = int(manifest.get("frame_count", 0))

        # Validate all entries upfront before writing any files.
        prepared: list[tuple[int, list[tuple[str, str]]]] = []
        for entry in frames:
            if not isinstance(entry, dict):
                raise ValueError("Each frame entry must be an object.")
            try:
                idx = int(entry.get("frame_index"))
            except (TypeError, ValueError) as exc:
                raise ValueError("frame_index must be an integer.") from exc
            if idx < 0 or idx >= expected_count:
                raise ValueError(f"frame_index {idx} out of bounds [0, {expected_count}).")
            passes_b64 = entry.get("passes")
            if not isinstance(passes_b64, dict) or not passes_b64:
                raise ValueError(f"passes must be a non-empty object for frame {idx}.")
            valid_items = [(k, v) for k, v in passes_b64.items() if k in ALLOWED_PASSES and isinstance(v, str) and v.strip()]
            if not valid_items:
                raise ValueError(f"No valid pass images found in frame {idx}.")
            prepared.append((idx, valid_items))

        written_by_pass: dict[str, list[int]] = {}
        for idx, valid_items in prepared:
            for pass_name, b64 in valid_items:
                rgb = _decode_png_rgb(b64)
                pass_dir = session_dir / pass_name
                pass_dir.mkdir(parents=True, exist_ok=True)
                out_path = pass_dir / f"frame_{idx:04d}.png"
                tmp_path = pass_dir / f"frame_{idx:04d}.{secrets.token_hex(4)}.tmp.png"
                rgb.save(tmp_path, format="PNG")
                os.replace(tmp_path, out_path)
                written_by_pass.setdefault(pass_name, []).append(idx)

        with self._lock:
            manifest = self._read_manifest(session_dir) or {}
            wf = manifest.setdefault("written_frames", {})
            pfc = manifest.setdefault("pass_frame_counts", {})
            for pass_name, new_indices in written_by_pass.items():
                merged = set(wf.get(pass_name) or [])
                merged.update(new_indices)
                sorted_idx = sorted(merged)
                wf[pass_name] = sorted_idx
                pfc[pass_name] = len(sorted_idx)
            manifest["updated_at"] = time.time()
            self._write_manifest(session_dir, manifest)

        return {
            "sequence_id": sequence_id,
            "frames_written": len(prepared),
            "written_passes": sorted(written_by_pass.keys()),
        }

    def finish_session(self, sequence_id: str, node_id: str = "") -> dict:
        session_dir = self._session_dir(sequence_id)
        if not session_dir.is_dir():
            raise FileNotFoundError(f"Sequence session '{sequence_id}' not found.")

        with self._lock:
            manifest = self._read_manifest(session_dir)
            if not manifest:
                raise FileNotFoundError(f"Sequence manifest for '{sequence_id}' is missing.")

            available_passes: list[str] = []
            pass_frame_counts: dict[str, int] = {}
            written_frames: dict[str, list[int]] = {}
            for pass_name in ALLOWED_PASSES:
                pass_dir = session_dir / pass_name
                if not pass_dir.is_dir():
                    continue
                frames = sorted(pass_dir.glob("frame_*.png"))
                if not frames:
                    continue
                available_passes.append(pass_name)
                pass_frame_counts[pass_name] = len(frames)
                indices: list[int] = []
                for fpath in frames:
                    stem = fpath.stem.replace("frame_", "")
                    try:
                        indices.append(int(stem))
                    except ValueError:
                        pass
                written_frames[pass_name] = sorted(indices)

            if not available_passes:
                raise ValueError("Cannot finish sequence: no frames were written.")

            self._revision += 1
            clean_node_id = str(node_id or manifest.get("node_id") or "").strip()
            manifest["node_id"] = clean_node_id
            manifest["available_passes"] = available_passes
            manifest["pass_frame_counts"] = pass_frame_counts
            manifest["written_frames"] = written_frames
            manifest["frame_count"] = max(pass_frame_counts.values())
            manifest["finalized"] = True
            manifest["revision"] = self._revision
            manifest["updated_at"] = time.time()
            self._write_manifest(session_dir, manifest)

            if clean_node_id:
                self._latest_by_node[clean_node_id] = sequence_id
            self._latest_global = sequence_id
            return manifest

    def resolve_session(self, node_id: str = "", sequence_id: str = "") -> tuple[Path | None, dict | None]:
        clean_seq = str(sequence_id or "").strip()
        clean_node = str(node_id or "").strip()
        with self._lock:
            if clean_seq:
                session_dir = self._session_dir(clean_seq)
                manifest = self._read_manifest(session_dir)
                if manifest:
                    return session_dir, manifest
                return None, None

            candidate_id = ""
            if clean_node and clean_node in self._latest_by_node:
                candidate_id = self._latest_by_node[clean_node]
            elif self._latest_global:
                candidate_id = self._latest_global

            if candidate_id:
                try:
                    session_dir = self._session_dir(candidate_id)
                    manifest = self._read_manifest(session_dir)
                    if manifest:
                        return session_dir, manifest
                except ValueError:
                    pass

            # Disk fallback (survives ComfyUI restarts when explicit node memory cleared).
            root = self.root_dir
            if root.is_dir():
                best_dir: Path | None = None
                best_manifest: dict | None = None
                best_mtime = -1.0
                for child in root.iterdir():
                    if not child.is_dir():
                        continue
                    manifest = self._read_manifest(child)
                    if not manifest or not manifest.get("finalized"):
                        continue
                    if clean_node and manifest.get("node_id") not in (clean_node, ""):
                        continue
                    mtime = float(manifest.get("updated_at") or 0.0)
                    if mtime > best_mtime:
                        best_mtime = mtime
                        best_dir = child
                        best_manifest = manifest
                if best_dir is not None and best_manifest is not None:
                    return best_dir, best_manifest

            return None, None

    def clear_session(self, node_id: str = "", sequence_id: str = "") -> bool:
        clean_seq = str(sequence_id or "").strip()
        clean_node = str(node_id or "").strip()
        with self._lock:
            removed = False
            if clean_seq:
                session_dir = self._session_dir(clean_seq)
                if session_dir.exists():
                    shutil.rmtree(session_dir, ignore_errors=True)
                    removed = True
                if self._latest_global == clean_seq:
                    self._latest_global = ""
                for k in [k for k, v in self._latest_by_node.items() if v == clean_seq]:
                    del self._latest_by_node[k]
                return removed

            if clean_node:
                sid = self._latest_by_node.pop(clean_node, "")
                if sid:
                    session_dir = self._session_dir(sid)
                    if session_dir.exists():
                        shutil.rmtree(session_dir, ignore_errors=True)
                        removed = True
                    if self._latest_global == sid:
                        self._latest_global = ""
                return removed

            if self.root_dir.is_dir():
                for child in self.root_dir.iterdir():
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                        removed = True
            self._latest_by_node.clear()
            self._latest_global = ""
            return removed

    def describe_status(self, node_id: str = "", sequence_id: str = "") -> dict:
        session_dir, manifest = self.resolve_session(node_id=node_id, sequence_id=sequence_id)
        if not session_dir or not manifest:
            return {"has_sequence": False}
        return {
            "has_sequence": True,
            "sequence_id": manifest.get("sequence_id", ""),
            "node_id": manifest.get("node_id", ""),
            "fps": manifest.get("fps", 24.0),
            "frame_count": manifest.get("frame_count", 0),
            "width": manifest.get("width", 0),
            "height": manifest.get("height", 0),
            "available_passes": manifest.get("available_passes", []),
            "pass_frame_counts": manifest.get("pass_frame_counts", {}),
            "finalized": bool(manifest.get("finalized")),
            "revision": int(manifest.get("revision", 0)),
        }


default_sequence_store = SequenceStore()
