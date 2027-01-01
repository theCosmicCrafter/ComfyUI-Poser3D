"""Structured run logging and artifact management for real-world validation."""

from __future__ import annotations

import json
import re
import threading
import time
import traceback
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SENSITIVE_KEY_RE = re.compile(r"(secret|token|password|api[_-]?key|credential)", re.I)
MAX_STRING = 4000
MAX_DEPTH = 8


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def sanitize(value: Any, depth: int = 0) -> Any:
    if depth > MAX_DEPTH:
        return "<max-depth>"
    if isinstance(value, dict):
        output = {}
        for key, item in value.items():
            key_text = str(key)
            if SENSITIVE_KEY_RE.search(key_text):
                output[key_text] = "<redacted>"
            else:
                output[key_text] = sanitize(item, depth + 1)
        return output
    if isinstance(value, (list, tuple)):
        return [sanitize(item, depth + 1) for item in list(value)[:200]]
    if isinstance(value, bytes):
        return f"<bytes:{len(value)}>"
    if isinstance(value, str):
        return value if len(value) <= MAX_STRING else value[:MAX_STRING] + f"…<truncated {len(value) - MAX_STRING} chars>"
    if isinstance(value, BaseException):
        return {"type": type(value).__name__, "message": str(value)}
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return repr(value)


class RunLogger:
    def __init__(self, artifact_root: Path, run_id: str | None = None):
        self.run_id = run_id or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:8]
        self.artifact_root = Path(artifact_root)
        self.run_dir = self.artifact_root / self.run_id
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.events_path = self.run_dir / "events.jsonl"
        self._lock = threading.Lock()
        self._start = time.monotonic()
        self._handle = self.events_path.open("a", encoding="utf-8")

    def close(self) -> None:
        with self._lock:
            if not self._handle.closed:
                self._handle.close()

    def event(self, event: str, level: str = "info", scenario: str | None = None, step: str | None = None, **data: Any) -> dict:
        record = {
            "timestamp": utc_now(),
            "elapsed_seconds": round(time.monotonic() - self._start, 6),
            "run_id": self.run_id,
            "level": level,
            "event": event,
            "scenario": scenario,
            "step": step,
            "data": sanitize(data),
        }
        line = json.dumps(record, sort_keys=True, separators=(",", ":"))
        with self._lock:
            self._handle.write(line + "\n")
            self._handle.flush()
        return record

    def exception(self, event: str, exc: BaseException, scenario: str | None = None, step: str | None = None, **data: Any) -> dict:
        return self.event(
            event,
            level="error",
            scenario=scenario,
            step=step,
            exception={
                "type": type(exc).__name__,
                "message": str(exc),
                "traceback": traceback.format_exc(limit=30),
            },
            **data,
        )


class ArtifactStore:
    def __init__(self, run_dir: Path):
        self.run_dir = Path(run_dir)
        self.run_dir.mkdir(parents=True, exist_ok=True)

    def scenario_dir(self, scenario_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", scenario_id)
        path = self.run_dir / "scenarios" / safe
        path.mkdir(parents=True, exist_ok=True)
        return path

    def write_json(self, relative: str, payload: Any) -> Path:
        path = self.run_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(sanitize(payload), indent=2, sort_keys=True) + "\n")
        return path

    def write_text(self, relative: str, text: str) -> Path:
        path = self.run_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path
