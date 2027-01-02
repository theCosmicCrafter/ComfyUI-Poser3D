"""Scenario registry, context, and browser-side helpers."""

from __future__ import annotations

import json
import re
import time
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from playwright.sync_api import Page

from .asset_manager import Asset, asset_path
from .logging_utils import ArtifactStore, RunLogger, sanitize


class ScenarioAssertion(AssertionError):
    pass


class ScenarioInfraError(RuntimeError):
    pass


SCENARIOS: dict[str, dict] = {}


def scenario(
    scenario_id: str,
    *,
    title: str,
    profiles: list[str],
    assets: list[str] | None = None,
    features: list[str] | None = None,
    timeout_seconds: int = 120,
    flaky: bool = False,
):
    """Register a browser or host-level validation scenario."""

    def decorate(func):
        if scenario_id in SCENARIOS:
            raise ValueError(f"Duplicate scenario id {scenario_id}")
        SCENARIOS[scenario_id] = {
            "id": scenario_id,
            "title": title,
            "profiles": tuple(profiles),
            "assets": tuple(assets or ()),
            "features": tuple(features or ()),
            "timeout_seconds": int(timeout_seconds),
            "flaky": bool(flaky),
            "func": func,
            "module": func.__module__,
        }
        return func

    return decorate


def check(condition: bool, message: str, **details):
    if not condition:
        suffix = f" | {json.dumps(sanitize(details), sort_keys=True)}" if details else ""
        raise ScenarioAssertion(message + suffix)


class ServerStateClient:
    """Small client for host-harness introspection from isolated scenario workers."""

    def __init__(self, base_url: str):
        self.base_url = base_url.rstrip("/")

    def _state(self) -> dict:
        import urllib.request

        with urllib.request.urlopen(f"{self.base_url}/__poser3d_realworld_state", timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))

    @property
    def sequence_sessions(self) -> dict:
        return self._state().get("sequence_sessions") or {}

    def clear_uploaded_model(self):
        import urllib.request

        request = urllib.request.Request(f"{self.base_url}/Poser3D/ClearGLB", data=b"{}", method="POST")
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.loads(response.read().decode("utf-8") or "{}")
        if payload.get("status") != "success":
            raise ScenarioInfraError(f"Could not clear persisted uploaded model state: {payload}")


class ScenarioContext:
    def __init__(
        self,
        *,
        scenario_id: str,
        page: Page,
        base_url: str,
        server_state,
        assets: dict[str, Asset],
        cache_root: Path,
        logger: RunLogger,
        artifacts: ArtifactStore,
        config: dict,
    ):
        self.scenario_id = scenario_id
        self.page = page
        self.base_url = base_url.rstrip("/")
        self.server_state = server_state
        self.assets = assets
        self.cache_root = Path(cache_root)
        self.logger = logger
        self.artifacts = artifacts
        self.config = config
        self.artifact_dir = artifacts.scenario_dir(scenario_id)
        self.console_messages: list[dict] = []
        self.page_errors: list[str] = []
        self.metrics: dict[str, Any] = {}
        self.assertion_count = 0

    def emit(self, event: str, step: str | None = None, **data):
        return self.logger.event(event, scenario=self.scenario_id, step=step, **data)

    @contextmanager
    def step(self, name: str):
        started = time.monotonic()
        self.emit("step_start", step=name)
        try:
            yield
        except Exception as exc:
            self.emit("step_error", step=name, elapsed_seconds=round(time.monotonic() - started, 6), error=str(exc))
            raise
        else:
            self.emit("step_finish", step=name, elapsed_seconds=round(time.monotonic() - started, 6))

    def check(self, condition: bool, message: str, **details):
        self.assertion_count += 1
        if condition:
            self.emit("assertion_passed", message=message)
        else:
            self.emit("assertion_failed", message=message, **details)
        check(condition, message, **details)

    def expect_equal(self, actual, expected, label: str):
        self.check(actual == expected, f"{label}: expected {expected!r}, got {actual!r}", actual=actual, expected=expected)

    def screenshot(self, label: str) -> str:
        safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", label).strip("_") or "screenshot"
        path = self.artifact_dir / f"{safe}.png"
        try:
            self.page.screenshot(path=str(path), full_page=True)
            self.emit("artifact", artifact_type="screenshot", path=str(path))
            return str(path)
        except Exception as exc:
            self.emit("artifact_error", artifact_type="screenshot", error=str(exc))
            return ""

    def open_editor(self, *, keep_builtin: bool = False, query: str = "realworld=1", viewport_reset: bool = False):
        if self.server_state is not None and hasattr(self.server_state, "clear_uploaded_model"):
            self.server_state.clear_uploaded_model()
        with self.page.expect_response("**/Poser3D/GLBStatus*", timeout=30000) as startup_response_info:
            self.page.goto(f"{self.base_url}/poser3d_ui/index.html?{query}", timeout=90000)
        startup_response_info.value.finished()
        # Let the status promise select the startup path before observing load counters;
        # those counters are zero until loadBodyVariant begins.
        self.page.evaluate("() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        # Auto-sync/status polling can keep network activity alive indefinitely;
        # the explicit application readiness waits below are authoritative.
        if self.page.locator("#btn-quickstart-close").count():
            self.page.click("#btn-quickstart-close", force=True)
        self.page.wait_for_function("typeof sceneRegistry !== 'undefined' && window.Poser3DRenderLoop", timeout=20000)
        self.page.wait_for_function("typeof bodyLoadsPending === 'undefined' || bodyLoadsPending === 0", timeout=30000)
        self.page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if not keep_builtin:
            self.clear_scene()
        if viewport_reset:
            self.page.evaluate("() => window.Poser3DCamera?.frameAll?.()")
        self.emit("editor_opened", keep_builtin=keep_builtin)

    def clear_scene(self):
        self.page.evaluate("""() => {
            window.Poser3DCancelPendingBodyPoses?.();
            if (typeof setDesiredCharacterCount === 'function') setDesiredCharacterCount(0);
            if (typeof enforceCharacterCount === 'function') enforceCharacterCount(0);
            [...sceneRegistry].forEach((item) => removeRegistryItem(item));
            if (typeof refreshSceneGraph === 'function') refreshSceneGraph();
            window.Poser3DHistory?.reset?.();
        }""")
        self.page.wait_for_function("sceneRegistry.length === 0", timeout=10000)

    def asset_file(self, asset_id: str) -> Path:
        asset = self.assets[asset_id]
        return asset_path(asset, self.cache_root)

    def asset_url(self, asset_id: str) -> str:
        asset = self.assets[asset_id]
        return f"/poser3d_assets/realworld/{asset.id}/{asset.file}"

    def import_asset(
        self,
        asset_id: str,
        *,
        key: str | None = None,
        strip_skinning: bool = False,
        ui_upload: bool = False,
        timeout_ms: int = 30000,
    ) -> dict:
        """Import a real fixture and keep a browser object reference in window.__rwItems."""

        asset = self.assets[asset_id]
        key = key or asset_id
        if ui_upload:
            before = self.page.evaluate("() => sceneRegistry.length")
            self.page.set_input_files("#model-upload", str(self.asset_file(asset_id)))
            self.page.wait_for_function(
                "(args) => sceneRegistry.length > args.before && sceneRegistry.some((item) => item.sourceFileName === args.file)",
                arg={"before": before, "file": asset.file},
                timeout=timeout_ms,
            )
            result = self.page.evaluate(
                """(args) => {
                    const item = sceneRegistry.find((entry) => entry.sourceFileName === args.file);
                    window.__rwItems = window.__rwItems || {};
                    window.__rwItems[args.key] = item;
                    return { imported: Boolean(item), objectCount: sceneRegistry.length, active: activeItem === item };
                }""",
                {"key": key, "file": asset.file},
            )
            self.check(result["imported"], f"UI upload did not register {asset.file}", result=result)
            return result

        result = self.page.evaluate(
            """async (args) => {
                function stripSkinnedMeshes(root) {
                    const skinned = [];
                    root.traverse((object) => {
                        if (object.isSkinnedMesh) skinned.push(object);
                    });
                    root.updateMatrixWorld(true);
                    const inverseRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
                    skinned.forEach((source) => {
                        const geometry = source.geometry.clone();
                        geometry.deleteAttribute('skinIndex');
                        geometry.deleteAttribute('skinWeight');
                        const mesh = new THREE.Mesh(geometry, source.material);
                        mesh.name = `${source.name || 'mesh'}_unrigged`;
                        const relative = new THREE.Matrix4().multiplyMatrices(inverseRoot, source.matrixWorld);
                        relative.decompose(mesh.position, mesh.quaternion, mesh.scale);
                        mesh.morphTargetDictionary = source.morphTargetDictionary ? { ...source.morphTargetDictionary } : undefined;
                        mesh.morphTargetInfluences = source.morphTargetInfluences ? source.morphTargetInfluences.slice() : undefined;
                        mesh.castShadow = true;
                        mesh.receiveShadow = true;
                        root.add(mesh);
                        source.parent?.remove(source);
                    });
                    const bones = [];
                    root.traverse((object) => {
                        if (object.isBone) bones.push(object);
                    });
                    bones.forEach((bone) => bone.parent?.remove(bone));
                    return skinned.length;
                }
                const loaded = await new Promise((resolve, reject) => {
                    loadModelAsset(args.url, args.extension, resolve, reject);
                });
                let stripped = 0;
                if (args.stripSkinning) {
                    stripped = stripSkinnedMeshes(loaded.scene);
                    loaded.animations = [];
                }
                const item = insertGLTFIntoScene(
                    loaded,
                    args.name,
                    false,
                    args.name,
                    null,
                    args.file,
                    { markDirty: false }
                );
                window.__rwItems = window.__rwItems || {};
                window.__rwItems[args.key] = item;
                return {
                    imported: Boolean(item?.root),
                    stripped,
                    objectCount: sceneRegistry.length,
                    active: activeItem === item,
                    animationClips: item.animationClips?.length || 0,
                    rigState: item.assetReport?.rig_state || item.assetReport?.autorig_analysis?.rig_state || null,
                    vertexCount: item.assetReport?.vertex_count || item.assetReport?.autorig_analysis?.vertex_count || 0
                };
            }""",
            {
                "url": self.asset_url(asset_id),
                "file": asset.file,
                "name": f"rw_{asset_id}",
                "key": key,
                "stripSkinning": strip_skinning,
                "extension": asset.file.rsplit(".", 1)[-1].lower(),
            },
        )
        self.check(result["imported"], f"Direct import failed for {asset.file}", result=result)
        if strip_skinning:
            self.check(result["stripped"] > 0, f"No skinned meshes were stripped from {asset.file}", result=result)
        self.emit("asset_imported", asset=asset_id, key=key, result=result)
        return result

    def item_summary(self, key: str) -> dict:
        return self.page.evaluate(
            """(key) => {
                const item = window.__rwItems?.[key];
                if (!item?.root) return { exists: false };
                const summary = {
                    exists: true,
                    id: item.id,
                    name: item.name,
                    meshes: 0,
                    skinnedMeshes: 0,
                    bones: 0,
                    vertices: 0,
                    triangles: 0,
                    morphMeshes: 0,
                    materials: 0,
                    textures: 0,
                    materialNames: [],
                    animations: item.animationClips?.length || 0,
                    autoRig: Boolean(item.autoRig),
                    rigState: item.assetReport?.rig_state || item.assetReport?.autorig_analysis?.rig_state || null,
                    humanoidCoverage: item.humanoidRig?.summary?.() || null,
                    rootPosition: item.root.position.toArray(),
                    finite: true
                };
                const materials = new Set();
                const textures = new Set();
                item.root.traverse((object) => {
                    if (object.isBone) summary.bones += 1;
                    if (object.isMesh) {
                        summary.meshes += 1;
                        if (object.isSkinnedMesh) summary.skinnedMeshes += 1;
                        const position = object.geometry?.getAttribute?.('position');
                        summary.vertices += position?.count || 0;
                        summary.triangles += Math.floor((object.geometry?.index?.count || position?.count || 0) / 3);
                        if ((object.morphTargetInfluences || []).length) summary.morphMeshes += 1;
                        (Array.isArray(object.material) ? object.material : [object.material]).filter(Boolean).forEach((material) => {
                            materials.add(material);
                            Object.values(material).forEach((value) => {
                                if (value?.isTexture) textures.add(value);
                            });
                        });
                    }
                });
                summary.materials = materials.size;
                summary.textures = textures.size;
                summary.materialNames = [...materials].map((material) => material.name || material.type).slice(0, 20);
                return summary;
            }""",
            key,
        )

    def wait_item_expression(self, key: str, expression: str, timeout_ms: int = 30000):
        self.page.wait_for_function(
            "(args) => { const item = window.__rwItems?.[args.key]; return Boolean(item) && (eval(args.expression)); }",
            arg={"key": key, "expression": expression},
            timeout=timeout_ms,
        )

    def evaluate_item(self, key: str, script: str, arg: Any = None) -> Any:
        return self.page.evaluate(
            """(args) => {
                const item = window.__rwItems?.[args.key];
                if (!item) throw new Error(`Missing browser item ${args.key}`);
                const arg = args.arg;
                const value = eval(args.script);
                return typeof value === 'function' ? value(arg) : value;
            }""",
            {"key": key, "script": script, "arg": arg},
        )

    def console_errors(self) -> list[str]:
        return [entry["text"] for entry in self.console_messages if entry.get("type") == "error"] + self.page_errors

    def assert_console_clean(self, allow: list[str] | None = None):
        allow_patterns = [re.compile(pattern) for pattern in (allow or [])]
        errors = []
        for text in self.console_errors():
            if any(pattern.search(text) for pattern in allow_patterns):
                continue
            errors.append(text)
        self.check(not errors, "Browser console/page errors were emitted", errors=errors[:20])

    def record_metric(self, name: str, value: Any):
        self.metrics[name] = sanitize(value)
        self.emit("metric", metric=name, value=value)

    def write_result_details(self, payload: dict):
        path = self.artifact_dir / "details.json"
        path.write_text(json.dumps(sanitize(payload), indent=2, sort_keys=True) + "\n")
        return str(path)
