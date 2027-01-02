// ============================================================
// BOOTSTRAP & ON-DEMAND RENDER LOOP
// ============================================================

// ============================================================
// RENDER SCHEDULER
// The editor only renders when scene code, camera controls, animation playback,
// or user interaction marks a frame dirty. Multiple invalidations inside the
// same frame coalesce into one requestAnimationFrame callback.
// ============================================================
let renderFrameId = null;
let lastAnimateTime = performance.now();
const continuousRenderUntil = lastAnimateTime + 1200;
const renderLoopStats = {
    requested: 0,
    rendered: 0,
    lastReason: "boot",
    lastRenderAt: 0
};

function requestPoser3DRender(reason = "manual") {
    renderLoopStats.requested += 1;
    renderLoopStats.lastReason = String(reason || "manual");
    if (renderFrameId === null) {
        renderFrameId = requestAnimationFrame(animate);
    }
}

window.Poser3DRequestRender = requestPoser3DRender;
window.Poser3DRenderLoop = {
    request: requestPoser3DRender,
    stats: function () {
        return {
            requested: renderLoopStats.requested,
            rendered: renderLoopStats.rendered,
            lastReason: renderLoopStats.lastReason,
            lastRenderAt: renderLoopStats.lastRenderAt,
            scheduled: renderFrameId !== null
        };
    }
};

// ============================================================
// INITIAL LOAD — tries last_loaded.glb, then the bundled mannequin
// ============================================================
fetch("/Poser3D/GLBStatus", { cache: "no-store" })
    .then((res) => res.ok ? res.json() : { exists: false })
    .catch(() => ({ exists: false }))
    .then((status) => {
        if (!status.exists) {
            setDesiredCharacterCount(1);
            loadBodyVariant('female');
            return;
        }
        setDesiredCharacterCount(0);
        const persistedUrl = status.url || "/poser3d_assets/models/last_loaded.glb";
        const persistedFormat = status.format || "glb";
        const startupFileName = status.file_name || `last_loaded.${persistedFormat}`;
        fetch(`${persistedUrl}?t=${Date.now()}`)
            .then((resp) => {
                if (!resp.ok) throw new Error(`Failed to fetch startup model (${resp.status})`);
                return resp.blob();
            })
            .then((blob) => {
                const startupTag = (typeof status.fingerprint === "string" && status.fingerprint.trim())
                    ? status.fingerprint.trim()
                    : `${startupFileName}-${blob.size || 0}`;
                const startupAssetId = `persisted-startup-${startupTag}`;
                const startupAsset = {
                    id: startupAssetId,
                    kind: "model",
                    name: "last_loaded",
                    file_name: startupFileName,
                    mime_type: persistedFormat === "gltf" ? "model/gltf+json" : "model/gltf-binary",
                    size: blob.size || 0,
                    portable: false,
                    omitted_reason: "Persisted startup model is backed by /Poser3D/GLBStatus.",
                    source_url: persistedUrl,
                    data_url: ""
                };
                if (typeof portableAssets !== "undefined" && !portableAssets.has(startupAssetId)) {
                    portableAssets.set(startupAssetId, startupAsset);
                }
                const fileLimit = typeof PORTABLE_ASSET_FILE_LIMIT === "number" ? PORTABLE_ASSET_FILE_LIMIT : (16 * 1024 * 1024);
                if (startupAsset.size <= fileLimit) {
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                        startupAsset.data_url = String(ev.target?.result || "");
                        startupAsset.portable = Boolean(startupAsset.data_url);
                        if (startupAsset.portable) {
                            startupAsset.omitted_reason = "";
                        }
                    };
                    reader.readAsDataURL(blob);
                }
                const blobUrl = URL.createObjectURL(blob);
                loadModelAsset(blobUrl, persistedFormat, (loadedModel) => {
                    URL.revokeObjectURL(blobUrl);
                    insertGLTFIntoScene(loadedModel, "last_loaded", true, "last_loaded", startupAssetId, status.file_name || null);
                    if (typeof scheduleStartupHistoryBaseline === "function") {
                        scheduleStartupHistoryBaseline(120);
                    }
                    console.log("Previous model restored.");
                }, () => {
                    URL.revokeObjectURL(blobUrl);
                    setDesiredCharacterCount(1);
                    loadBodyVariant('female');
                });
            })
            .catch(() => {
                setDesiredCharacterCount(1);
                loadBodyVariant('female');
            });
    });

controls.addEventListener("change", () => requestPoser3DRender("orbit-camera"));
controls.addEventListener("end", markSceneDirty);
setTimeout(() => markSceneDirty({ history: false }), 1200);

// User input wakes the loop even when a control changes only camera or lens
// state. Canvas pointer motion covers gizmo/orbit drags; document input and
// change events cover slider-only visual effects that do not mutate the scene.
renderer.domElement.addEventListener("pointermove", () => requestPoser3DRender("canvas-pointer"), { passive: true });
renderer.domElement.addEventListener("pointerdown", () => requestPoser3DRender("canvas-pointer"), { passive: true });
renderer.domElement.addEventListener("wheel", () => requestPoser3DRender("canvas-wheel"), { passive: true });
renderer.domElement.addEventListener("touchmove", () => requestPoser3DRender("canvas-touch"), { passive: true });
window.addEventListener("keydown", () => requestPoser3DRender("keyboard"), { passive: true });
document.addEventListener("pointerdown", () => requestPoser3DRender("ui-pointer"), { passive: true, capture: true });
document.addEventListener("click", () => requestPoser3DRender("ui-click"), { passive: true, capture: true });
document.addEventListener("input", () => requestPoser3DRender("ui-input"), { passive: true, capture: true });
document.addEventListener("change", () => requestPoser3DRender("ui-change"), { passive: true, capture: true });
window.addEventListener("resize", () => requestPoser3DRender("resize"), { passive: true });
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) requestPoser3DRender("visible");
});

// ============================================================
// ANIMATION LOOP
// ============================================================
let wasCameraMoving = false;

function animate() {
    renderFrameId = null;
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - lastAnimateTime) / 1000));
    lastAnimateTime = now;
    if (document.hidden) return;

    const cameraChanged = controls.update();
    if (wasCameraMoving && !cameraChanged) {
        markSceneDirty();
    }
    wasCameraMoving = Boolean(cameraChanged);
    const activeAnimationCount = (window.Poser3DAnimation?.tick?.(dt) || 0)
        + (window.Poser3DSequenceTimeline?.tick?.(dt) || 0);
    applySceneConstraints();
    updateLayoutAids();
    syncRenderCameraState();
    updateHUD();
    updatePlanLabels();
    window.SkeletonRig?.updateFrame?.();
    window.Poser3DViewportGuides?.update?.();

    renderer.render(scene, camera);
    if (renderCameraLocked) {
        const width = renderer.domElement.width;
        const height = renderer.domElement.height;
        const insetWidth = Math.max(96, Math.floor(width * 0.22));
        const insetHeight = Math.max(96, Math.floor(height * 0.22));
        const insetX = Math.max(0, width - insetWidth - 8);
        const insetY = 8;
        const helperWasVisible = renderCameraHelper.visible;
        renderCameraHelper.visible = false;
        renderer.clearDepth();
        renderer.setScissorTest(true);
        renderer.setViewport(insetX, insetY, insetWidth, insetHeight);
        renderer.setScissor(insetX, insetY, insetWidth, insetHeight);
        renderer.render(scene, renderCamera);
        renderer.setViewport(0, 0, width, height);
        renderer.setScissorTest(false);
        renderCameraHelper.visible = helperWasVisible;
    }

    renderLoopStats.rendered += 1;
    renderLoopStats.lastRenderAt = now;

    if (cameraChanged || activeAnimationCount > 0 || now < continuousRenderUntil) {
        requestPoser3DRender(activeAnimationCount > 0 ? "animation" : "continuous");
    }
}

requestPoser3DRender("boot");
console.log("3D Poser initialized");
