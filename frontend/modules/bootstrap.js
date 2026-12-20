// ============================================================
// BOOTSTRAP & ANIMATION LOOP
// ============================================================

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
        loadModelAsset(`${persistedUrl}?t=${Date.now()}`, persistedFormat, (loadedModel) => {
            insertGLTFIntoScene(loadedModel, "last_loaded", true, "last_loaded", null, status.file_name || null);
            if (historyStartupBaselinePending) {
                historyStartupBaselinePending = false;
                setTimeout(resetHistoryBaseline, 120);
            }
            console.log("Previous model restored.");
        }, () => {
            setDesiredCharacterCount(1);
            loadBodyVariant('female');
        });
    });

controls.addEventListener("end", markSceneDirty);
setTimeout(markSceneDirty, 1200);

// ============================================================
// ANIMATION LOOP
// ============================================================
let lastAnimateTime = performance.now();

function animate() {
    requestAnimationFrame(animate);
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - lastAnimateTime) / 1000));
    lastAnimateTime = now;
    if (document.hidden) return;
    controls.update();
    window.Poser3DAnimation?.tick?.(dt);
    applySceneConstraints();
    updateLayoutAids();
    syncRenderCameraState();
    updateHUD();
    updatePlanLabels();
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
}
animate();
console.log("3D Poser initialized");
