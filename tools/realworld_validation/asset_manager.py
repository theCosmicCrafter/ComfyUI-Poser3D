"""Pinned real-world fixture acquisition and validation.

The repository stores only provenance and hashes. Binary fixtures live in a
user-level cache so Poser3D does not redistribute third-party assets.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import json
import os
import shutil
import sys
import tempfile
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST_PATH = Path(__file__).with_name("assets.manifest.json")
LOCAL_MANIFEST_PATH = Path(__file__).with_name("assets.local.json")
DEFAULT_CACHE_ROOT = Path(os.environ.get("POSER3D_REALWORLD_CACHE", Path.home() / ".cache" / "poser3d-realworld"))
CHUNK_SIZE = 1024 * 1024
SAFE_NAME_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9_.-]*\Z")
FIXTURE_EXTENSIONS = {".glb", ".gltf", ".fbx", ".obj", ".png", ".jpg", ".jpeg", ".webp"}


class AssetError(RuntimeError):
    pass


@dataclass(frozen=True)
class Asset:
    id: str
    file: str
    sha256: str
    size_bytes: int
    kind: str
    profiles: tuple[str, ...]
    tags: tuple[str, ...]
    url: str
    license_spdx: str
    commercial_use: bool | None
    expectations: dict
    source_type: str = "https"
    redistribution: str = "cache-only"

    @classmethod
    def from_dict(cls, raw: dict) -> "Asset":
        source = raw.get("source") or {}
        source_type = str(source.get("type") or ("local" if source.get("local") else "https"))
        return cls(
            id=str(raw["id"]),
            file=str(raw["file"]),
            sha256=str(raw["sha256"]).lower(),
            size_bytes=int(raw.get("size_bytes") or 0),
            kind=str(raw.get("kind") or "unknown"),
            profiles=tuple(raw.get("profiles") or ()),
            tags=tuple(raw.get("tags") or ()),
            url=str(source.get("url") or ""),
            license_spdx=str(raw.get("license", {}).get("spdx") or "LicenseRef-Unknown"),
            commercial_use=raw.get("license", {}).get("commercial_use"),
            expectations=dict(raw.get("expectations") or {}),
            source_type=source_type,
            redistribution=str(raw.get("redistribution") or source.get("redistribution") or "cache-only"),
        )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _read_manifest(path: Path) -> dict:
    try:
        data = json.loads(path.read_text())
    except Exception as exc:
        raise AssetError(f"Could not read asset manifest {path}: {exc}") from exc
    if data.get("schema") != "poser3d-realworld-assets/v1":
        raise AssetError(f"Unsupported asset manifest schema: {data.get('schema')}")
    if not isinstance(data.get("assets"), list):
        raise AssetError(f"Asset manifest {path} contains no asset list")
    return data


def load_manifest(path: Path = MANIFEST_PATH, *, include_local: bool = True) -> dict:
    data = _read_manifest(path)
    assets = list(data["assets"])
    if include_local and path == MANIFEST_PATH and LOCAL_MANIFEST_PATH.is_file():
        local = _read_manifest(LOCAL_MANIFEST_PATH)
        assets.extend(local["assets"])
    if not assets:
        raise AssetError("Asset manifest contains no assets")
    ids = set()
    for raw in assets:
        asset = Asset.from_dict(raw)
        if asset.id in ids:
            raise AssetError(f"Duplicate asset id: {asset.id}")
        ids.add(asset.id)
        if not SAFE_NAME_RE.fullmatch(asset.id):
            raise AssetError(f"{asset.id}: unsafe asset id")
        if not SAFE_NAME_RE.fullmatch(asset.file) or Path(asset.file).suffix.lower() not in FIXTURE_EXTENSIONS:
            raise AssetError(f"{asset.id}: only plainly named GLB and image fixtures are supported")
        if len(asset.sha256) != 64 or any(c not in "0123456789abcdef" for c in asset.sha256):
            raise AssetError(f"{asset.id}: invalid sha256 pin")
        if asset.source_type == "https":
            if not asset.url.startswith("https://"):
                raise AssetError(f"{asset.id}: source URL must be pinned HTTPS")
        elif asset.source_type != "local":
            raise AssetError(f"{asset.id}: unsupported source type {asset.source_type}")
        if not asset.profiles:
            raise AssetError(f"{asset.id}: at least one profile is required")
    merged = dict(data)
    merged["assets"] = assets
    return merged


def manifest_assets(path: Path = MANIFEST_PATH) -> list[Asset]:
    return [Asset.from_dict(raw) for raw in load_manifest(path)["assets"]]


def select_assets(assets: Iterable[Asset], profiles: Iterable[str]) -> list[Asset]:
    wanted = {p.strip() for p in profiles if p.strip()}
    if not wanted:
        wanted = {"core"}
    return [asset for asset in assets if wanted.intersection(asset.profiles)]


def asset_path(asset: Asset, cache_root: Path = DEFAULT_CACHE_ROOT) -> Path:
    return cache_root / asset.id / asset.file


def verify_asset(asset: Asset, cache_root: Path = DEFAULT_CACHE_ROOT) -> tuple[bool, str]:
    path = asset_path(asset, cache_root)
    if not path.is_file():
        return False, "missing"
    if asset.size_bytes and path.stat().st_size != asset.size_bytes:
        return False, f"size mismatch ({path.stat().st_size} != {asset.size_bytes})"
    digest = sha256_file(path)
    if digest != asset.sha256:
        return False, "sha256 mismatch"
    return True, "ok"


def _download(url: str, target: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "poser3d-realworld-validation/1"})
    with urllib.request.urlopen(request, timeout=60) as response, target.open("wb") as out:
        shutil.copyfileobj(response, out, length=CHUNK_SIZE)


def fetch_asset(asset: Asset, cache_root: Path = DEFAULT_CACHE_ROOT, force: bool = False) -> Path:
    target = asset_path(asset, cache_root)
    ok, reason = verify_asset(asset, cache_root)
    if ok and not force:
        return target
    if asset.source_type == "local":
        raise AssetError(f"{asset.id}: local private fixture is not present in the pinned cache ({reason})")
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=asset.file + ".", suffix=".download", dir=target.parent)
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        _download(asset.url, tmp)
        if asset.size_bytes and tmp.stat().st_size != asset.size_bytes:
            raise AssetError(f"{asset.id}: downloaded size {tmp.stat().st_size} does not match pinned {asset.size_bytes}")
        digest = sha256_file(tmp)
        if digest != asset.sha256:
            raise AssetError(f"{asset.id}: downloaded sha256 {digest} does not match pinned {asset.sha256}")
        tmp.replace(target)
    except Exception:
        tmp.unlink(missing_ok=True)
        if reason != "missing":
            target.unlink(missing_ok=True)
        raise
    return target


def fetch_profiles(profiles: Iterable[str], cache_root: Path = DEFAULT_CACHE_ROOT, offline: bool = False) -> dict:
    assets = select_assets(manifest_assets(), profiles)
    results = {}
    for asset in assets:
        ok, reason = verify_asset(asset, cache_root)
        if ok:
            results[asset.id] = {"status": "cached", "path": str(asset_path(asset, cache_root))}
            continue
        if offline:
            results[asset.id] = {"status": "missing", "reason": reason, "offline": True}
            continue
        try:
            path = fetch_asset(asset, cache_root)
            results[asset.id] = {"status": "fetched", "path": str(path)}
        except Exception as exc:
            results[asset.id] = {"status": "error", "reason": str(exc)}
    return results


def validate_cache(profiles: Iterable[str], cache_root: Path = DEFAULT_CACHE_ROOT) -> dict:
    results = {}
    for asset in select_assets(manifest_assets(), profiles):
        ok, reason = verify_asset(asset, cache_root)
        results[asset.id] = {
            "ok": ok,
            "reason": reason,
            "path": str(asset_path(asset, cache_root)),
            "license": asset.license_spdx,
            "kind": asset.kind,
        }
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate or fetch pinned Poser3D real-world fixtures.")
    parser.add_argument("action", choices=["validate-manifest", "validate-cache", "fetch"], nargs="?", default="validate-cache")
    parser.add_argument("--profiles", default="core", help="Comma-separated fixture profiles (default: core)")
    parser.add_argument("--cache-root", type=Path, default=DEFAULT_CACHE_ROOT)
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args(argv)

    profiles = [part.strip() for part in args.profiles.split(",") if part.strip()]
    try:
        if args.action == "validate-manifest":
            assets = manifest_assets()
            print(json.dumps({"ok": True, "asset_count": len(assets), "manifest": str(MANIFEST_PATH)}, indent=2))
            return 0
        if args.action == "fetch":
            results = fetch_profiles(profiles, args.cache_root, offline=args.offline)
        else:
            results = validate_cache(profiles, args.cache_root)
        print(json.dumps(results, indent=2, sort_keys=True))
        failed = {key: value for key, value in results.items() if value.get("status") == "error" or value.get("ok") is False or value.get("status") == "missing"}
        return 1 if failed else 0
    except AssetError as exc:
        print(f"asset error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
