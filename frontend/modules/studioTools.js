// ============================================================
// STUDIO TOOLS — Pass Peek, 3D Light Gizmo, Auto-Ground, Stage Presets
// ============================================================
(function () {
    "use strict";

    // ============================================================
    // 1. IN-EDITOR LIVE CONTROL PASS PEEK (with Split-Wipe & Opacity)
    // ============================================================
    const PEEK_PASSES = new Set([
        "openpose",
        "depth",
        "lighting_shadow",
        "normal",
        "line_art",
        "shaded_mesh"
    ]);

    const peekState = {
        activePass: "off",
        splitPct: 50,
        opacityPct: 92,
        busy: false,
        queued: false,
        timer: null,
        lastDataUrl: ""
    };

    function ensurePeekOverlay() {
        if (typeof document === "undefined") return null;
        let root = document.getElementById("poser3d-pass-peek-overlay");
        if (root) return root;

        root = document.createElement("div");
        root.id = "poser3d-pass-peek-overlay";
        root.hidden = true;
        root.style.cssText = [
            "position:fixed",
            "inset:0",
            "z-index:12",
            "pointer-events:none",
            "display:none"
        ].join(";");

        const img = document.createElement("img");
        img.id = "poser3d-pass-peek-img";
        img.alt = "Control pass peek";
        img.style.cssText = [
            "position:absolute",
            "inset:0",
            "width:100%",
            "height:100%",
            "object-fit:contain",
            "pointer-events:none",
            "opacity:0.92",
            "clip-path:inset(0 0 0 50%)"
        ].join(";");

        const divider = document.createElement("div");
        divider.id = "poser3d-pass-peek-divider";
        divider.style.cssText = [
            "position:absolute",
            "top:0",
            "bottom:0",
            "left:50%",
            "width:2px",
            "background:rgba(125,211,252,0.88)",
            "box-shadow:0 0 8px rgba(14,165,233,0.65)",
            "pointer-events:none"
        ].join(";");

        const hud = document.createElement("div");
        hud.id = "poser3d-pass-peek-hud";
        hud.style.cssText = [
            "position:fixed",
            "top:44px",
            "left:50%",
            "transform:translateX(-50%)",
            "pointer-events:auto",
            "display:flex",
            "align-items:center",
            "gap:8px",
            "padding:6px 10px",
            "border-radius:8px",
            "background:rgba(15,17,23,0.90)",
            "border:1px solid rgba(125,211,252,0.35)",
            "color:#e5e7eb",
            "font-size:11px",
            "backdrop-filter:blur(6px)"
        ].join(";");
        hud.innerHTML =
            '<span id="poser3d-peek-label" style="font-weight:600;color:#7dd3fc;">Peek</span>' +
            '<label style="display:flex;align-items:center;gap:4px;">Split <input id="poser3d-peek-split" type="range" min="0" max="100" step="1" value="50" style="width:74px;"></label>' +
            '<label style="display:flex;align-items:center;gap:4px;">Opacity <input id="poser3d-peek-opacity" type="range" min="20" max="100" step="2" value="92" style="width:64px;"></label>' +
            '<button id="poser3d-peek-refresh" type="button" style="padding:2px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#e5e7eb;cursor:pointer;">Refresh</button>' +
            '<button id="poser3d-peek-close" type="button" style="padding:2px 6px;border-radius:4px;border:none;background:rgba(239,68,68,0.25);color:#fca5a5;cursor:pointer;">✕</button>';

        root.appendChild(img);
        root.appendChild(divider);
        root.appendChild(hud);
        document.body.appendChild(root);

        const splitEl = hud.querySelector("#poser3d-peek-split");
        const opacityEl = hud.querySelector("#poser3d-peek-opacity");
        const refreshEl = hud.querySelector("#poser3d-peek-refresh");
        const closeEl = hud.querySelector("#poser3d-peek-close");

        splitEl?.addEventListener("input", () => {
            peekState.splitPct = Math.max(0, Math.min(100, Number(splitEl.value) || 0));
            syncPeekStyles();
        });
        opacityEl?.addEventListener("input", () => {
            peekState.opacityPct = Math.max(20, Math.min(100, Number(opacityEl.value) || 92));
            syncPeekStyles();
        });
        refreshEl?.addEventListener("click", () => refreshPassPeek());
        closeEl?.addEventListener("click", () => setPassPeek("off"));

        return root;
    }

    function syncPeekStyles() {
        if (typeof document === "undefined") return;
        const root = document.getElementById("poser3d-pass-peek-overlay");
        if (!root) return;
        const active = peekState.activePass !== "off";
        root.hidden = !active;
        root.style.display = active ? "block" : "none";
        const img = document.getElementById("poser3d-pass-peek-img");
        const div = document.getElementById("poser3d-pass-peek-divider");
        const label = document.getElementById("poser3d-peek-label");
        if (img) {
            img.style.clipPath = `inset(0 0 0 ${peekState.splitPct}%)`;
            img.style.opacity = String(peekState.opacityPct / 100);
        }
        if (div) {
            div.style.left = `${peekState.splitPct}%`;
            div.style.display = peekState.splitPct > 0 && peekState.splitPct < 100 ? "block" : "none";
        }
        if (label) {
            label.textContent = `Peek: ${peekState.activePass}`;
        }
        const sel = document.getElementById("pass-peek-select");
        if (sel && sel.value !== peekState.activePass) {
            sel.value = peekState.activePass;
        }
    }

    async function refreshPassPeek() {
        if (peekState.activePass === "off") return null;
        if (peekState.busy) {
            peekState.queued = true;
            return null;
        }
        const camApi = window.Poser3DCamera;
        if (!camApi || typeof camApi.captureControlBundle !== "function") return null;

        peekState.busy = true;
        try {
            const bundle = await camApi.captureControlBundle({ passes: [peekState.activePass] });
            const url = bundle?.passes?.[peekState.activePass] || "";
            if (url) {
                peekState.lastDataUrl = url;
                const overlay = ensurePeekOverlay();
                const img = document.getElementById("poser3d-pass-peek-img");
                if (overlay && img) {
                    img.src = url;
                    syncPeekStyles();
                }
            }
            return url;
        } catch (err) {
            console.warn("Pass Peek capture failed:", err);
            return null;
        } finally {
            peekState.busy = false;
            if (peekState.queued) {
                peekState.queued = false;
                refreshPassPeek();
            }
        }
    }

    function schedulePeekRefresh() {
        if (peekState.activePass === "off") return;
        if (peekState.timer) clearTimeout(peekState.timer);
        peekState.timer = setTimeout(() => {
            peekState.timer = null;
            refreshPassPeek();
        }, 240);
    }

    async function setPassPeek(passName) {
        const next = PEEK_PASSES.has(passName) ? passName : "off";
        peekState.activePass = next;
        if (next === "off") {
            if (peekState.timer) {
                clearTimeout(peekState.timer);
                peekState.timer = null;
            }
            syncPeekStyles();
            return getPassPeekState();
        }
        ensurePeekOverlay();
        syncPeekStyles();
        await refreshPassPeek();
        return getPassPeekState();
    }

    function getPassPeekState() {
        return {
            activePass: peekState.activePass,
            splitPct: peekState.splitPct,
            opacityPct: peekState.opacityPct,
            hasImage: Boolean(peekState.lastDataUrl)
        };
    }

    // ============================================================
    // 2. INTERACTIVE 3D KEY-LIGHT & FLOOR SHADOW GIZMO
    // ============================================================
    const GIZMO_NAME = "__Poser3DLightGizmo__";
    let gizmoVisible = false;
    let exportHidden = false;
    let gizmoGroup = null;
    let gizmoOrb = null;
    let gizmoHalo = null;
    let gizmoRayArrow = null;
    let gizmoShadowArrow = null;

    function isLightEffectivelyVisible(obj) {
        for (let cur = obj; cur; cur = cur.parent) {
            if (cur.visible === false) return false;
        }
        return true;
    }

    function findDominantDirectionalLight() {
        if (typeof scene === "undefined" || !scene) return null;
        let best = null;
        scene.traverse((obj) => {
            if (obj.isDirectionalLight && isLightEffectivelyVisible(obj) && Number(obj.intensity) > 0) {
                if (!best || Number(obj.intensity) > Number(best.intensity)) {
                    best = obj;
                }
            }
        });
        return best;
    }

    function ensureLightGizmo() {
        if (gizmoGroup) return gizmoGroup;
        if (typeof THREE === "undefined" || typeof scene === "undefined" || !scene) return null;

        gizmoGroup = new THREE.Group();
        gizmoGroup.name = GIZMO_NAME;
        gizmoGroup.userData.poser3dEnvironment = true;
        gizmoGroup.userData.poser3dExcludeFromControl = true;
        gizmoGroup.visible = false;

        const orbGeo = new THREE.SphereGeometry(0.22, 18, 14);
        const orbMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
        gizmoOrb = new THREE.Mesh(orbGeo, orbMat);
        gizmoOrb.userData.poser3dExcludeFromControl = true;

        const haloGeo = new THREE.RingGeometry(0.28, 0.36, 28);
        const haloMat = new THREE.MeshBasicMaterial({ color: 0xffe8a3, side: THREE.DoubleSide, transparent: true, opacity: 0.75 });
        gizmoHalo = new THREE.Mesh(haloGeo, haloMat);
        gizmoHalo.userData.poser3dExcludeFromControl = true;

        const targetCenter = new THREE.Vector3(0, 0.9, 0);
        gizmoRayArrow = new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 4, 0), 3.4, 0xffd166, 0.38, 0.22);
        gizmoRayArrow.userData.poser3dExcludeFromControl = true;

        gizmoShadowArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0.03, 0), 2.4, 0x38bdf8, 0.36, 0.20);
        gizmoShadowArrow.userData.poser3dExcludeFromControl = true;

        gizmoGroup.add(gizmoOrb, gizmoHalo, gizmoRayArrow, gizmoShadowArrow);
        gizmoGroup.userData.targetCenter = targetCenter;
        scene.add(gizmoGroup);
        return gizmoGroup;
    }

    function updateLightGizmo() {
        const grp = ensureLightGizmo();
        if (!grp) return false;
        const domLight = findDominantDirectionalLight();
        const shouldShow = gizmoVisible && !exportHidden && Boolean(domLight);
        grp.visible = shouldShow;
        if (!shouldShow || !domLight) {
            if (typeof window.Poser3DRequestRender === "function") {
                window.Poser3DRequestRender("light-gizmo");
            }
            return false;
        }

        domLight.updateMatrixWorld?.(true);
        const lightPos = typeof domLight.getWorldPosition === "function"
            ? domLight.getWorldPosition(new THREE.Vector3())
            : domLight.position.clone();
        const lightTarget = new THREE.Vector3(0, 0, 0);
        if (domLight.target && typeof domLight.target.getWorldPosition === "function") {
            domLight.target.updateMatrixWorld?.(true);
            domLight.target.getWorldPosition(lightTarget);
        }
        const dirFromOrigin = lightPos.sub(lightTarget);
        if (dirFromOrigin.lengthSq() < 1e-8) return false;
        dirFromOrigin.normalize();

        const targetCenter = new THREE.Vector3(0, 0.9, 0);
        const orbPos = targetCenter.clone().addScaledVector(dirFromOrigin, 4.4);
        gizmoOrb.position.copy(orbPos);
        gizmoHalo.position.copy(orbPos);
        gizmoHalo.lookAt(targetCenter);

        const lightColorHex = domLight.color ? domLight.color.getHex() : 0xffd166;
        gizmoOrb.material.color.setHex(lightColorHex);
        gizmoHalo.material.color.setHex(lightColorHex);

        const rayDir = targetCenter.clone().sub(orbPos).normalize();
        gizmoRayArrow.position.copy(orbPos);
        gizmoRayArrow.setDirection(rayDir);
        gizmoRayArrow.setLength(3.2, 0.38, 0.22);
        gizmoRayArrow.setColor(lightColorHex);

        const horizShadow = new THREE.Vector3(-dirFromOrigin.x, 0, -dirFromOrigin.z);
        if (horizShadow.lengthSq() > 0.005) {
            horizShadow.normalize();
            gizmoShadowArrow.visible = true;
            gizmoShadowArrow.position.set(0, 0.03, 0);
            gizmoShadowArrow.setDirection(horizShadow);
            gizmoShadowArrow.setLength(2.6, 0.38, 0.22);
        } else {
            gizmoShadowArrow.visible = false;
        }

        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("light-gizmo");
        }
        return true;
    }

    function setLightGizmoVisible(enabled) {
        gizmoVisible = Boolean(enabled);
        updateLightGizmo();
        if (typeof document !== "undefined") {
            const btn = document.getElementById("btn-light-gizmo");
            if (btn) {
                btn.classList.toggle("dock-btn--active", gizmoVisible);
                btn.setAttribute("aria-pressed", String(gizmoVisible));
            }
        }
        return gizmoVisible;
    }

    function toggleLightGizmo() {
        return setLightGizmoVisible(!gizmoVisible);
    }

    function setExportHidden(hidden) {
        exportHidden = Boolean(hidden);
        if (gizmoGroup) {
            gizmoGroup.visible = gizmoVisible && !exportHidden && Boolean(findDominantDirectionalLight());
        }
    }

    // ============================================================
    // 3. ONE-CLICK DROP TO FLOOR (AUTO-GROUNDING)
    // ============================================================
    function computePosedMinY(root) {
        if (!root || typeof THREE === "undefined") return 0;
        root.updateMatrixWorld(true);
        const box = new THREE.Box3();
        const geometryBox = new THREE.Box3();
        root.traverse((object) => {
            if (object.userData?.poser3dEnvironment || (!object.isMesh && !object.isSkinnedMesh) || !object.geometry) return;
            if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
            geometryBox.copy(object.geometry.boundingBox).applyMatrix4(object.matrixWorld);
            box.union(geometryBox);
        });
        let minY = Number.isFinite(box.min.y) ? box.min.y : 0;
        const tmp = new THREE.Vector3();
        root.traverse((obj) => {
            if (obj.isSkinnedMesh && obj.skeleton?.bones?.length) {
                obj.skeleton.bones.forEach((b) => {
                    b.getWorldPosition(tmp);
                    if (Number.isFinite(tmp.y) && tmp.y < minY) {
                        minY = tmp.y;
                    }
                });
            }
        });
        return minY;
    }

    function groundObject(targetItem, options = {}) {
        const item = targetItem || (typeof activeItem !== "undefined" ? activeItem : null);
        if (!item?.root || item.locked) {
            return { ok: false, reason: item?.locked ? "locked" : "no-target" };
        }
        const minY = computePosedMinY(item.root);
        const deltaY = -minY;
        if (Math.abs(deltaY) > 1e-4) {
            item.root.position.y += deltaY;
            item.root.updateMatrixWorld(true);
        }
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (options.recordHistory !== false && window.Poser3DHistory?.pushState) {
            window.Poser3DHistory.pushState("drop-to-floor");
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("drop-to-floor");
        }
        if (options.announce !== false && typeof showStatus === "function") {
            showStatus(`${item.name || "Object"} grounded to floor`);
        }
        schedulePeekRefresh();
        return { ok: true, deltaY: Number(deltaY.toFixed(4)) };
    }

    function groundAll(options = {}) {
        const items = (typeof visibleSceneItems === "function" ? visibleSceneItems() : [])
            .filter((it) => it?.root && !it.locked && !it.root.userData?.poser3dEnvironment);
        if (!items.length) return { ok: false, count: 0 };
        let grounded = 0;
        items.forEach((it) => {
            const res = groundObject(it, { markDirty: false, recordHistory: false, announce: false });
            if (res.ok) grounded++;
        });
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (options.recordHistory !== false && window.Poser3DHistory?.pushState) {
            window.Poser3DHistory.pushState("drop-all-to-floor");
        }
        if (options.announce !== false && typeof showStatus === "function") {
            showStatus(`Grounded ${grounded} scene item${grounded === 1 ? "" : "s"}`);
        }
        return { ok: true, count: grounded };
    }

    // ============================================================
    // 4. MULTI-CHARACTER SCENE STAGING PRESETS
    // ============================================================
    const STAGE_PRESETS = {
        action_duel: {
            id: "action_duel",
            label: "Action Duel (2)",
            characterCount: 2,
            camera: { position: [0, 1.85, 6.4], target: [0, 0.95, 0] },
            lighting: { preset: "rembrandt", azimuth: -55, elevation: 35 },
            characters: [
                { pos: [-0.95, 0, 0.1], rotY: 0.55, pose: "Guard / Boxing" },
                { pos: [0.95, 0, -0.1], rotY: -0.55, pose: "Lunge" }
            ]
        },
        back_to_back: {
            id: "back_to_back",
            label: "Back-to-Back Duo (2)",
            characterCount: 2,
            camera: { position: [0, 1.35, 5.4], target: [0, 1.0, 0] },
            lighting: { preset: "cyberpunk_neon", azimuth: -55, elevation: 28 },
            characters: [
                { pos: [-0.42, 0, 0.05], rotY: -1.15, pose: "Guard / Boxing" },
                { pos: [0.42, 0, -0.05], rotY: 1.15, pose: "Pointing Forward" }
            ]
        },
        throne_council: {
            id: "throne_council",
            label: "Council / Seated (2)",
            characterCount: 2,
            camera: { position: [0.2, 1.75, 6.2], target: [0, 0.9, 0] },
            lighting: { preset: "noir_spotlight", azimuth: -65, elevation: 32 },
            characters: [
                { pos: [-0.75, 0, -0.1], rotY: 0.25, pose: "Seated" },
                { pos: [0.85, 0, 0.2], rotY: -0.35, pose: "Pointing Forward" }
            ]
        },
        squad_wedge: {
            id: "squad_wedge",
            label: "Squad Wedge (3)",
            characterCount: 3,
            camera: { position: [0, 1.9, 7.2], target: [0, 0.95, 0] },
            lighting: { preset: "golden_hour", azimuth: -70, elevation: 22 },
            characters: [
                { pos: [0, 0, 0.45], rotY: 0, pose: "Attention" },
                { pos: [-1.15, 0, -0.45], rotY: 0.15, pose: "Guard / Boxing" },
                { pos: [1.15, 0, -0.45], rotY: -0.15, pose: "Pointing Forward" }
            ]
        }
    };

    async function applyStagePreset(presetId) {
        const spec = STAGE_PRESETS[presetId];
        if (!spec) return { ok: false, reason: "unknown-stage-preset" };

        const cc = typeof document !== "undefined" ? document.getElementById("character-count") : null;
        if (cc && Number(cc.value) !== spec.characterCount) {
            cc.value = String(spec.characterCount);
            cc.dispatchEvent(new Event("change", { bubbles: true }));
        }

        let chars = [];
        for (let i = 0; i < 45; i++) {
            const vis = typeof visibleSceneItems === "function" ? visibleSceneItems() : [];
            chars = vis.filter((v) => v?.root && v.isPoserCharacter === true);
            if (chars.length >= spec.characterCount) break;
            await new Promise((r) => setTimeout(r, 200));
        }

        for (let idx = 0; idx < spec.characters.length && idx < chars.length; idx++) {
            const ch = chars[idx];
            if (ch.locked) continue;
            const cfg = spec.characters[idx];
            ch.root.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
            ch.root.rotation.set(0, cfg.rotY || 0, 0);
            if (typeof setActiveItem === "function") setActiveItem(ch);
            await new Promise((r) => setTimeout(r, 40));
            if (cfg.pose && window.SkeletonRig?.applyBuiltinPose) {
                await window.SkeletonRig.applyBuiltinPose(cfg.pose, { applyCamera: false });
            }
            groundObject(ch, { markDirty: false, recordHistory: false, announce: false });
        }

        if (typeof camera !== "undefined" && camera && typeof controls !== "undefined" && controls) {
            camera.position.set(...spec.camera.position);
            controls.target.set(...spec.camera.target);
            controls.update();
            window.Poser3DCamera?.sync?.();
        }

        if (spec.lighting && window.Poser3DLightingPresets) {
            window.Poser3DLightingPresets.applyPreset(spec.lighting.preset, { markDirty: false });
            window.Poser3DLightingPresets.setKeyDirection(spec.lighting.azimuth, spec.lighting.elevation, { markDirty: false });
        }

        if (typeof markSceneDirty === "function") markSceneDirty();
        if (window.Poser3DHistory?.pushState) {
            window.Poser3DHistory.pushState(`stage-${spec.id}`);
        }
        if (typeof showStatus === "function") {
            showStatus(`Staged ${spec.label}`);
        }
        schedulePeekRefresh();
        return { ok: true, id: spec.id, characterCount: chars.length };
    }

    if (typeof window !== "undefined") {
        window.addEventListener("poser3d:lighting-changed", () => {
            updateLightGizmo();
            schedulePeekRefresh();
        });
        window.addEventListener("poser3d:active-item-changed", () => {
            schedulePeekRefresh();
        });
    }

    // ============================================================
    // 5. STUDIO CHROME — Tabbed Dock, Auto-Collapse Drawers, --dock-reserve
    // ============================================================
    function syncDockReserve() {
        if (typeof document === "undefined") return;
        const dock = document.getElementById("bottom-dock");
        if (!dock) return;
        const reserve = Math.max(48, Math.round(dock.offsetHeight + 18));
        document.documentElement.style.setProperty("--dock-reserve", `${reserve}px`);
    }

    function setActiveDockTab(tabName) {
        if (typeof document === "undefined") return;
        const tabs = document.querySelectorAll(".dock-tab[data-dock-tab]");
        const panels = document.querySelectorAll(".dock-tab-panel[data-dock-panel]");
        const ribbon = document.getElementById("dock-ribbon");
        const toggleBtn = document.getElementById("btn-dock-ribbon-toggle");
        tabs.forEach((btn) => {
            const active = btn.dataset.dockTab === tabName;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-selected", String(active));
        });
        panels.forEach((panel) => {
            panel.classList.toggle("is-active", panel.dataset.dockPanel === tabName);
        });
        if (ribbon) ribbon.hidden = false;
        if (toggleBtn) toggleBtn.textContent = "▾";
        syncDockReserve();
    }

    function applyResponsiveDrawerDefaults(forceNarrowCheck = false) {
        if (typeof document === "undefined" || typeof window === "undefined") return;
        const wide = window.innerWidth >= 1100 && window.innerHeight >= 600;
        const scenePanel = document.getElementById("scene-panel");
        const sceneBtn = document.getElementById("scene-panel-toggle");
        if (scenePanel && (forceNarrowCheck || !scenePanel.dataset.userToggled)) {
            scenePanel.classList.toggle("scene-panel-open", wide);
            if (sceneBtn) sceneBtn.setAttribute("aria-expanded", String(wide));
        }
        const posePanel = document.getElementById("pose-library-panel");
        const posesBtn = document.getElementById("btn-poses-toggle");
        if (posePanel && (forceNarrowCheck || !posePanel.dataset.userToggled)) {
            posePanel.classList.toggle("plp-user-hidden", !wide);
            if (posesBtn) posesBtn.setAttribute("aria-pressed", String(wide && posePanel.classList.contains("active")));
        }
        syncDockReserve();
    }

    function initStudioChrome() {
        if (typeof document === "undefined") return;
        const tabs = document.querySelectorAll(".dock-tab[data-dock-tab]");
        tabs.forEach((btn) => {
            btn.addEventListener("click", () => setActiveDockTab(btn.dataset.dockTab));
        });

        const ribbonToggle = document.getElementById("btn-dock-ribbon-toggle");
        const ribbon = document.getElementById("dock-ribbon");
        if (ribbonToggle && ribbon) {
            ribbonToggle.addEventListener("click", () => {
                ribbon.hidden = !ribbon.hidden;
                ribbonToggle.textContent = ribbon.hidden ? "▸" : "▾";
                syncDockReserve();
            });
        }

        const sceneBtn = document.getElementById("scene-panel-toggle");
        const scenePanel = document.getElementById("scene-panel");
        if (sceneBtn && scenePanel) {
            sceneBtn.addEventListener("click", () => {
                scenePanel.dataset.userToggled = "1";
                sceneBtn.setAttribute("aria-expanded", String(scenePanel.classList.contains("scene-panel-open")));
            });
        }

        const posesBtn = document.getElementById("btn-poses-toggle");
        if (posesBtn) {
            posesBtn.addEventListener("click", () => {
                const posePanel = document.getElementById("pose-library-panel");
                if (posePanel) posePanel.dataset.userToggled = "1";
                if (window.SkeletonRig?.setPoseLibraryOpen && window.SkeletonRig?.isPoseLibraryOpen) {
                    const nextOpen = !window.SkeletonRig.isPoseLibraryOpen();
                    window.SkeletonRig.setPoseLibraryOpen(nextOpen);
                    posesBtn.setAttribute("aria-pressed", String(window.SkeletonRig.isPoseLibraryOpen()));
                    return;
                }
                if (!posePanel) return;
                const hidden = posePanel.classList.toggle("plp-user-hidden");
                posesBtn.setAttribute("aria-pressed", String(!hidden));
            });
        }

        const dock = document.getElementById("bottom-dock");
        if (dock && typeof ResizeObserver === "function") {
            new ResizeObserver(() => syncDockReserve()).observe(dock);
        }
        if (typeof window !== "undefined") {
            window.addEventListener("resize", () => applyResponsiveDrawerDefaults(false));
        }

        applyResponsiveDrawerDefaults(true);
        setTimeout(() => applyResponsiveDrawerDefaults(false), 260);
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", initStudioChrome);
        } else {
            initStudioChrome();
        }
    }

    window.Poser3DStudioTools = {
        STAGE_PRESETS,
        setPassPeek,
        refreshPassPeek,
        getPassPeekState,
        setLightGizmoVisible,
        toggleLightGizmo,
        updateLightGizmo,
        setExportHidden,
        groundObject,
        groundAll,
        applyStagePreset,
        setActiveDockTab,
        syncDockReserve
    };
})();
