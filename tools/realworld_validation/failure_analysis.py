"""Shared failure classification and stable fingerprinting."""

from __future__ import annotations

import hashlib
import re
from typing import Any

PATH_RE = re.compile(r"(/home/[^\s'\"]+|/tmp/[^\s'\"]+|[A-Za-z]:\\[^\s'\"]+)")
URL_RE = re.compile(r"https?://[^\s'\")]+")
RUN_ID_RE = re.compile(r"\b\d{8}T\d{6}Z-[0-9a-f]{8}\b")
UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
LONG_HEX_RE = re.compile(r"\b[0-9a-f]{16,}\b", re.I)
WS_RE = re.compile(r"\s+")

INFRA_CLASSES = {
    "preflight_failure",
    "asset_missing",
    "asset_integrity",
    "browser_unavailable",
    "server_startup_failure",
    "worker_timeout",
    "worker_crashed",
    "artifact_write_failure",
}

REPAIRABLE_ENV_CLASSES = {
    "asset_missing",
    "asset_integrity",
    "browser_unavailable",
}


def normalize_message(message: str, limit: int = 900) -> str:
    text = str(message or "")
    text = PATH_RE.sub("<path>", text)
    text = URL_RE.sub("<url>", text)
    text = RUN_ID_RE.sub("<run-id>", text)
    text = UUID_RE.sub("<uuid>", text)
    text = LONG_HEX_RE.sub("<hex>", text)
    text = WS_RE.sub(" ", text).strip()
    return text[:limit]


def failure_fingerprint(scenario_id: str, failure_class: str, message: str) -> str:
    basis = f"{scenario_id}\n{failure_class}\n{normalize_message(message)}"
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()[:24]


def classify_worker_exception(exc: BaseException) -> str:
    name = type(exc).__name__
    if name == "ScenarioAssertion":
        return "product_assertion"
    if name in {"TimeoutError", "PlaywrightTimeoutError"}:
        return "browser_timeout"
    if name == "ScenarioInfraError":
        return "infrastructure_error"
    return "unexpected_error"


def result_fingerprint(result: dict[str, Any]) -> str:
    error = result.get("error") if isinstance(result.get("error"), dict) else {}
    message = error.get("message") or result.get("failure_summary") or result.get("status") or "unknown"
    return failure_fingerprint(
        str(result.get("scenario_id") or "unknown"),
        str(result.get("failure_class") or "unknown"),
        str(message),
    )
