// ============================================================
// LIGHTING PRESETS & CAMERA VIEWS
// ============================================================
(function () {
    "use strict";

    // ============================================================
    // LIGHTING PRESETS
    // ============================================================
    const KEY_LIGHT_NAME = "__Poser3DStudioKeyLight__";
    const FILL_LIGHT_NAME = "__Poser3DStudioFillLight__";
    const RIM_LIGHT_NAME = "__Poser3DStudioRimLight__";
    const HEMI_LIGHT_NAME = "__Poser3DStudioHemiLight__";

    const PRESETS = {
        studio_3point: {
            id: "studio_3point",
            label: "Studio 3-Point",
            key: { color: 0xffffff, intensity: 0.9, position: [4, 8, 6] },
            fill: { color: 0x90b8ff, intensity: 0.4, position: [-4, 3, 3] },
            rim: { color: 0xffd6a5, intensity: 0.55, position: [-2, 5, -5] },
            hemi: { skyColor: 0xdbeafe, groundColor: 0x334155, intensity: 0.35 },
            ambientIntensity: 0.25
        },
        rembrandt: {
            id: "rembrandt",
            label: "Rembrandt",
            key: { color: 0xfff1e0, intensity: 1.35, position: [4.5, 6.5, 4.5] },
            fill: { color: 0x7b93b8, intensity: 0.18, position: [-4, 2, 2] },
            rim: { color: 0xffdeb3, intensity: 0.3, position: [-3, 4.5, -4] },
            hemi: { skyColor: 0x64748b, groundColor: 0x1e293b, intensity: 0.18 },
            ambientIntensity: 0.12
        },
        dramatic_rim: {
            id: "dramatic_rim",
            label: "Dramatic Rim",
            key: { color: 0xdbeafe, intensity: 0.35, position: [3, 5, 4] },
            fill: { color: 0x607d8b, intensity: 0.12, position: [-4, 2, 3] },
            rim: { color: 0xffe4b5, intensity: 1.5, position: [0, 5.5, -5.5] },
            hemi: { skyColor: 0x334155, groundColor: 0x0f172a, intensity: 0.15 },
            ambientIntensity: 0.1
        },
        soft_daylight: {
            id: "soft_daylight",
            label: "Soft Daylight",
            key: { color: 0xfffbeb, intensity: 0.7, position: [3, 9, 5] },
            fill: { color: 0xbae6fd, intensity: 0.35, position: [-4, 4, 3] },
            rim: { color: 0xfef3c7, intensity: 0.2, position: [0, 5, -5] },
            hemi: { skyColor: 0xe0f2fe, groundColor: 0x475569, intensity: 0.75 },
            ambientIntensity: 0.35
        },
        noir_spotlight: {
            id: "noir_spotlight",
            label: "Noir Spotlight",
            key: { color: 0xffffff, intensity: 1.65, position: [2.5, 8.5, 3.5] },
            fill: { color: 0x475569, intensity: 0.06, position: [-4, 2, 2] },
            rim: { color: 0xcbd5e1, intensity: 0.45, position: [-2, 5, -4.5] },
            hemi: { skyColor: 0x1e293b, groundColor: 0x090d16, intensity: 0.08 },
            ambientIntensity: 0.05
        },
        golden_hour: {
            id: "golden_hour",
            label: "Golden Hour",
            key: { color: 0xffb56b, intensity: 1.45, position: [9.5, 3.8, 5.5] },
            fill: { color: 0x7ba7ff, intensity: 0.25, position: [-5, 4, 3] },
            rim: { color: 0xffd9a0, intensity: 0.45, position: [-3, 4.5, -5] },
            hemi: { skyColor: 0xffe4b5, groundColor: 0x3b2f2f, intensity: 0.20 },
            ambientIntensity: 0.10
        },
        cyberpunk_neon: {
            id: "cyberpunk_neon",
            label: "Cyberpunk Neon",
            key: { color: 0x38e8ff, intensity: 1.40, position: [-8.5, 5.0, 5.0] },
            fill: { color: 0x4f46e5, intensity: 0.15, position: [4, 2, 4] },
            rim: { color: 0xff38c7, intensity: 1.15, position: [6.0, 5.0, -6.5] },
            hemi: { skyColor: 0x1e1b4b, groundColor: 0x0f172a, intensity: 0.14 },
            ambientIntensity: 0.06
        },
        moonlight_noir: {
            id: "moonlight_noir",
            label: "Moonlight Noir",
            key: { color: 0x9ec5ff, intensity: 1.35, position: [7.5, 8.0, 4.5] },
            fill: { color: 0x334155, intensity: 0.12, position: [-5, 2, 2] },
            rim: { color: 0xc7d2fe, intensity: 0.45, position: [-2, 5, -5] },
            hemi: { skyColor: 0x1e293b, groundColor: 0x090d16, intensity: 0.10 },
            ambientIntensity: 0.05
        }
    };

    let activePresetId = "studio_3point";

    function getScene() {
        return typeof scene !== "undefined" && scene ? scene : null;
    }

    function ensureDirectionalLight(name, existingGlobal, defaultColor, defaultIntensity) {
        const s = getScene();
        if (!s || typeof THREE === "undefined") return null;

        let light = s.getObjectByName(name);
        if (!light && existingGlobal && existingGlobal.isLight) {
            light = existingGlobal;
            light.name = name;
        }
        if (!light) {
            light = new THREE.DirectionalLight(defaultColor, defaultIntensity);
            light.name = name;
            s.add(light);
        }
        return light;
    }

    function ensureHemiLight() {
        const s = getScene();
        if (!s || typeof THREE === "undefined") return null;

        let light = s.getObjectByName(HEMI_LIGHT_NAME);
        if (!light) {
            light = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.35);
            light.name = HEMI_LIGHT_NAME;
            s.add(light);
        }
        return light;
    }

    function ensureLights() {
        const globalDir = typeof dirLight !== "undefined" ? dirLight : null;
        const globalFill = typeof fillLight !== "undefined" ? fillLight : null;
        return {
            key: ensureDirectionalLight(KEY_LIGHT_NAME, globalDir, 0xffffff, 0.9),
            fill: ensureDirectionalLight(FILL_LIGHT_NAME, globalFill, 0x90b8ff, 0.4),
            rim: ensureDirectionalLight(RIM_LIGHT_NAME, null, 0xffd6a5, 0.55),
            hemi: ensureHemiLight()
        };
    }

    function applyLightProps(light, cfg) {
        if (!light || !cfg) return;
        if (cfg.color !== undefined) light.color.set(cfg.color);
        if (Number.isFinite(Number(cfg.intensity))) light.intensity = Number(cfg.intensity);
        if (Array.isArray(cfg.position) && cfg.position.length === 3) {
            light.position.set(
                Number(cfg.position[0]) || 0,
                Number(cfg.position[1]) || 0,
                Number(cfg.position[2]) || 0
            );
        }
    }

    function snapshotDirectional(light) {
        if (!light) return null;
        return {
            color: `#${light.color.getHexString()}`,
            intensity: Number(light.intensity.toFixed(4)),
            position: [
                Number(light.position.x.toFixed(3)),
                Number(light.position.y.toFixed(3)),
                Number(light.position.z.toFixed(3))
            ]
        };
    }

    function applyPreset(id, options = {}) {
        const preset = PRESETS[id];
        if (!preset) {
            return { ok: false, reason: "unknown-preset", preset: id };
        }

        const lights = ensureLights();
        applyLightProps(lights.key, preset.key);
        applyLightProps(lights.fill, preset.fill);
        applyLightProps(lights.rim, preset.rim);

        if (lights.hemi && preset.hemi) {
            lights.hemi.color.set(preset.hemi.skyColor);
            lights.hemi.groundColor.set(preset.hemi.groundColor);
            lights.hemi.intensity = preset.hemi.intensity;
        }

        if (typeof ambientLight !== "undefined" && ambientLight && ambientLight.isLight) {
            ambientLight.intensity = preset.ambientIntensity;
        }

        activePresetId = id;
        syncLightDockUI(lights.key, activePresetId);
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("poser3d:lighting-changed"));
        }

        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("lighting-preset");
        }
        return { ok: true, preset: activePresetId, state: getLightingState() };
    }

    function getKeyDirection(options = {}) {
        const lights = getExistingLights();
        const key = lights.key;
        if (!key || !key.position) return { azimuth: 34, elevation: 54 };
        const x = Number(key.position.x) || 0;
        const y = Number(key.position.y) || 0;
        const z = Number(key.position.z) || 0;
        const horiz = Math.hypot(x, z);
        const az = Math.atan2(x, z) * (180 / Math.PI);
        const el = Math.atan2(y, Math.max(horiz, 1e-4)) * (180 / Math.PI);
        const clampedEl = options.raw ? el : Math.max(5, Math.min(85, el));
        return {
            azimuth: Number(az.toFixed(1)),
            elevation: Number(clampedEl.toFixed(1))
        };
    }

    function setKeyDirection(azimuthDeg, elevationDeg, options = {}) {
        const lights = getExistingLights();
        const key = lights.key;
        if (!key || !key.position) return null;
        const hasAz = azimuthDeg !== undefined && azimuthDeg !== null && azimuthDeg !== "";
        const hasEl = elevationDeg !== undefined && elevationDeg !== null && elevationDeg !== "";
        const azNum = hasAz ? Number(azimuthDeg) : NaN;
        const elNum = hasEl ? Number(elevationDeg) : NaN;
        const cur = getKeyDirection({ raw: true });
        const az = Number.isFinite(azNum) ? Math.max(-180, Math.min(180, azNum)) : cur.azimuth;
        const el = Number.isFinite(elNum) ? Math.max(5, Math.min(85, elNum)) : cur.elevation;
        const azRad = az * (Math.PI / 180);
        const elRad = el * (Math.PI / 180);
        const r = 12;
        key.position.set(
            r * Math.cos(elRad) * Math.sin(azRad),
            r * Math.sin(elRad),
            r * Math.cos(elRad) * Math.cos(azRad)
        );
        key.shadow?.camera?.updateProjectionMatrix?.();
        syncLightDockUI(key, activePresetId);
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("poser3d:lighting-changed"));
        }
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("lighting-direction");
        }
        return getKeyDirection();
    }

    function isLightEffectivelyVisible(obj) {
        for (let cur = obj; cur; cur = cur.parent) {
            if (cur.visible === false) return false;
        }
        return true;
    }

    function cameraRelativeLighting(cam) {
        const s = getScene();
        const activeCam = cam || getCamera();
        if (!activeCam || typeof THREE === "undefined") return null;
        const dirLights = [];
        if (s && typeof s.traverse === "function") {
            s.traverse((obj) => {
                if (obj.isDirectionalLight && isLightEffectivelyVisible(obj) && Number(obj.intensity) > 0) {
                    dirLights.push(obj);
                }
            });
        } else {
            const lights = getExistingLights();
            [lights.key, lights.fill, lights.rim].forEach((obj) => {
                if (obj && isLightEffectivelyVisible(obj) && Number(obj.intensity) > 0) {
                    dirLights.push(obj);
                }
            });
        }
        const domLight = dirLights.reduce((best, cur) => (!best || Number(cur.intensity) > Number(best.intensity) ? cur : best), null);
        if (!domLight || !domLight.position) {
            return null;
        }
        domLight.updateMatrixWorld?.(true);
        const lightWorldPos = typeof domLight.getWorldPosition === "function"
            ? domLight.getWorldPosition(new THREE.Vector3())
            : domLight.position.clone();
        const targetWorldPos = new THREE.Vector3(0, 0, 0);
        if (domLight.target && typeof domLight.target.getWorldPosition === "function") {
            domLight.target.updateMatrixWorld?.(true);
            domLight.target.getWorldPosition(targetWorldPos);
        }
        const keyDirWorld = lightWorldPos.sub(targetWorldPos);
        if (keyDirWorld.lengthSq() < 1e-8) {
            return null;
        }
        keyDirWorld.normalize();
        const invCamQ = activeCam.quaternion.clone().invert();
        const localDir = keyDirWorld.clone().applyQuaternion(invCamQ).normalize();
        const y = localDir.y;

        // Project both key direction and camera forward/right onto the horizontal XZ floor plane
        // so floor cast-shadow direction never inverts on downward-pitched cameras with high backlights.
        const horizKey = new THREE.Vector3(keyDirWorld.x, 0, keyDirWorld.z);
        const horizLen = horizKey.length();
        let lr = "";
        let fb = "";
        if (horizLen > 0.08) {
            horizKey.divideScalar(horizLen);
            const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(activeCam.quaternion);
            camForward.y = 0;
            const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(activeCam.quaternion);
            camRight.y = 0;
            if (camForward.lengthSq() > 1e-4 && camRight.lengthSq() > 1e-4) {
                camForward.normalize();
                camRight.normalize();
                const hx = horizKey.dot(camRight);
                const hz = -horizKey.dot(camForward);
                lr = hx < -0.25 ? "left" : (hx > 0.25 ? "right" : "");
                fb = hz > 0.25 ? "front" : (hz < -0.25 ? "rear" : "");
            } else {
                lr = localDir.x < -0.25 ? "left" : (localDir.x > 0.25 ? "right" : "");
                fb = localDir.z > 0.25 ? "front" : (localDir.z < -0.25 ? "rear" : "");
            }
        }

        let keySide = horizLen <= 0.08 ? "overhead" : "front";
        if (fb && lr) keySide = `${fb}-${lr}`;
        else if (fb) keySide = fb === "rear" ? "back" : "front";
        else if (lr) keySide = `${lr} side`;

        const keyHeight = y >= 0.72 ? "overhead" : (y >= 0.22 ? "upper" : (y <= -0.15 ? "low-angle" : "eye-level"));
        const lightLabel = `${keyHeight} ${keySide}`.trim();

        const oppLr = lr === "left" ? "right" : (lr === "right" ? "left" : "");
        const oppFb = fb === "front" ? "rear" : (fb === "rear" ? "forward" : "");
        let shadowLabel = horizLen <= 0.08 ? "directly beneath" : "rear";
        if (oppFb && oppLr) shadowLabel = `${oppFb}-${oppLr}`;
        else if (oppFb) shadowLabel = oppFb === "rear" ? "behind" : "forward";
        else if (oppLr) shadowLabel = oppLr;

        return {
            key_side: keySide,
            key_height: keyHeight,
            light_label: lightLabel,
            shadow_label: shadowLabel
        };
    }

    function syncLightDockUI(keyLight, presetId) {
        if (typeof document === "undefined") return;
        const slider = document.getElementById("light-intensity");
        const valEl = document.getElementById("light-val");
        const presetSel = document.getElementById("lighting-preset-select");
        const azEl = document.getElementById("light-azimuth");
        const azValEl = document.getElementById("light-az-val");
        const elEl = document.getElementById("light-elevation");
        const elValEl = document.getElementById("light-el-val");
        if (keyLight && Number.isFinite(Number(keyLight.intensity))) {
            if (slider) slider.value = String(keyLight.intensity);
            if (valEl) valEl.innerText = Number(keyLight.intensity).toFixed(1);
        }
        if (presetSel && typeof presetId === "string" && PRESETS[presetId]) {
            presetSel.value = presetId;
        }
        const dir = getKeyDirection();
        if (azEl) azEl.value = String(Math.round(dir.azimuth));
        if (azValEl) azValEl.innerText = `${Math.round(dir.azimuth)}°`;
        if (elEl) elEl.value = String(Math.round(dir.elevation));
        if (elValEl) elValEl.innerText = `${Math.round(dir.elevation)}°`;
    }

    function getLightingState() {
        const s = getScene();
        const key = s?.getObjectByName(KEY_LIGHT_NAME) || (typeof dirLight !== "undefined" ? dirLight : null);
        const fill = s?.getObjectByName(FILL_LIGHT_NAME) || (typeof fillLight !== "undefined" ? fillLight : null);
        const rim = s?.getObjectByName(RIM_LIGHT_NAME) || null;
        const hemi = s?.getObjectByName(HEMI_LIGHT_NAME) || null;

        return {
            preset: activePresetId,
            keyIntensity: key ? Number(key.intensity.toFixed(4)) : null,
            fillIntensity: fill ? Number(fill.intensity.toFixed(4)) : null,
            rimIntensity: rim ? Number(rim.intensity.toFixed(4)) : null,
            hemiIntensity: hemi ? Number(hemi.intensity.toFixed(4)) : null
        };
    }

    function getExistingLights() {
        const s = getScene();
        return {
            key: s?.getObjectByName(KEY_LIGHT_NAME) || (typeof dirLight !== "undefined" ? dirLight : null),
            fill: s?.getObjectByName(FILL_LIGHT_NAME) || (typeof fillLight !== "undefined" ? fillLight : null),
            rim: s?.getObjectByName(RIM_LIGHT_NAME) || null,
            hemi: s?.getObjectByName(HEMI_LIGHT_NAME) || null
        };
    }

    function resetToDefaults() {
        activePresetId = null;
        const lights = getExistingLights();
        if (lights.rim) lights.rim.intensity = 0;
        if (lights.hemi) lights.hemi.intensity = 0;
        if (typeof document !== "undefined") {
            const presetSel = document.getElementById("lighting-preset-select");
            if (presetSel) presetSel.value = "";
        }
        return getLightingState();
    }

    function serializeLighting() {
        const lights = getExistingLights();
        return {
            schema: "poser3d-lighting/v1",
            preset: activePresetId,
            ambientIntensity: (typeof ambientLight !== "undefined" && ambientLight)
                ? Number(ambientLight.intensity.toFixed(4))
                : null,
            lights: {
                key: snapshotDirectional(lights.key),
                fill: snapshotDirectional(lights.fill),
                rim: snapshotDirectional(lights.rim),
                hemi: lights.hemi ? {
                    skyColor: `#${lights.hemi.color.getHexString()}`,
                    groundColor: `#${lights.hemi.groundColor.getHexString()}`,
                    intensity: Number(lights.hemi.intensity.toFixed(4))
                } : null
            }
        };
    }

    function restoreLighting(state, options = {}) {
        if (!state || typeof state !== "object") {
            return { ok: false, reason: "invalid-lighting-state" };
        }
        if (state.preset && PRESETS[state.preset]) {
            applyPreset(state.preset, { markDirty: false });
        } else if (state.preset && !PRESETS[state.preset] && !state.lights) {
            return { ok: false, reason: "unknown-preset", preset: state.preset };
        } else if (!state.preset) {
            activePresetId = null;
            if (typeof document !== "undefined") {
                const presetSel = document.getElementById("lighting-preset-select");
                if (presetSel) presetSel.value = "";
            }
        }

        if (state.lights && typeof state.lights === "object") {
            const lights = getExistingLights();
            if (state.lights.key) {
                const key = lights.key || ensureDirectionalLight(KEY_LIGHT_NAME, typeof dirLight !== "undefined" ? dirLight : null, 0xffffff, 0.9);
                applyLightProps(key, state.lights.key);
            }
            if (state.lights.fill) {
                const fill = lights.fill || ensureDirectionalLight(FILL_LIGHT_NAME, typeof fillLight !== "undefined" ? fillLight : null, 0x90b8ff, 0.4);
                applyLightProps(fill, state.lights.fill);
            }
            if (state.lights.rim) {
                const rim = lights.rim || ensureDirectionalLight(RIM_LIGHT_NAME, null, 0xffd6a5, 0.55);
                applyLightProps(rim, state.lights.rim);
            } else if (lights.rim) {
                lights.rim.intensity = 0;
            }
            if (state.lights.hemi) {
                const hemi = lights.hemi || ensureHemiLight();
                if (hemi) {
                    if (state.lights.hemi.skyColor !== undefined) hemi.color.set(state.lights.hemi.skyColor);
                    if (state.lights.hemi.groundColor !== undefined) hemi.groundColor.set(state.lights.hemi.groundColor);
                    if (Number.isFinite(Number(state.lights.hemi.intensity))) {
                        hemi.intensity = Number(state.lights.hemi.intensity);
                    }
                }
            } else if (lights.hemi) {
                lights.hemi.intensity = 0;
            }
        }
        if (Number.isFinite(Number(state.ambientIntensity)) && typeof ambientLight !== "undefined" && ambientLight) {
            ambientLight.intensity = Number(state.ambientIntensity);
        }
        const currentLights = getScene()?.getObjectByName(KEY_LIGHT_NAME) || (typeof dirLight !== "undefined" ? dirLight : null);
        syncLightDockUI(currentLights, activePresetId);
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("poser3d:lighting-changed"));
        }

        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("lighting-restore");
        }
        return { ok: true, preset: activePresetId, state: getLightingState() };
    }

    function exportLightingJSON() {
        return JSON.stringify(serializeLighting(), null, 2);
    }

    window.Poser3DLightingPresets = {
        PRESETS,
        applyPreset,
        resetToDefaults,
        getKeyDirection,
        setKeyDirection,
        cameraRelativeLighting,
        getState: getLightingState,
        serialize: serializeLighting,
        restore: restoreLighting,
        exportLightingJSON
    };

    // ============================================================
    // CAMERA VIEWS
    // ============================================================
    const VIEW_DIRECTIONS = {
        front: [0, 0, 1],
        back: [0, 0, -1],
        left: [-1, 0, 0],
        right: [1, 0, 0],
        top: [0, 1, 0.001],
        bottom: [0, -1, 0.001],
        three_quarter: [0.65, 0.3, 0.7]
    };

    const cameraState = {
        view: "three_quarter",
        orthographic: false,
        rollDeg: 0,
        locked: false
    };

    let savedPerspectiveUpdate = null;
    let savedRenderPerspectiveUpdate = null;

    function getCamera() {
        return typeof camera !== "undefined" && camera ? camera : null;
    }

    function getControls() {
        return typeof controls !== "undefined" && controls ? controls : null;
    }

    function getFramingBounds() {
        const fallback = {
            center: new THREE.Vector3(0, 0.9, 0),
            radius: 1.1
        };
        if (typeof THREE === "undefined") return fallback;

        const box = new THREE.Box3();
        if (typeof activeItem !== "undefined" && activeItem?.root) {
            activeItem.root.updateMatrixWorld(true);
            box.setFromObject(activeItem.root);
        } else if (typeof sceneRegistry !== "undefined" && Array.isArray(sceneRegistry)) {
            for (const item of sceneRegistry) {
                if (item?.root && item.root.visible !== false) {
                    item.root.updateMatrixWorld(true);
                    box.expandByObject(item.root);
                }
            }
        }

        if (box.isEmpty()) return fallback;
        const sphere = box.getBoundingSphere(new THREE.Sphere());
        return {
            center: sphere.center.clone(),
            radius: Math.max(sphere.radius, 0.35)
        };
    }

    function applyRollToCamera(cam, targetVec, rollDeg) {
        if (!cam || typeof THREE === "undefined") return;
        const forward = targetVec.clone().sub(cam.position).normalize();
        const baseUp = Math.abs(forward.y) > 0.98
            ? new THREE.Vector3(0, 0, forward.y > 0 ? 1 : -1)
            : new THREE.Vector3(0, 1, 0);
        const right = new THREE.Vector3().crossVectors(forward, baseUp).normalize();
        const orthoUp = new THREE.Vector3().crossVectors(right, forward).normalize();
        const rad = THREE.MathUtils.degToRad(rollDeg || 0);
        orthoUp.applyAxisAngle(forward, rad).normalize();
        cam.up.copy(orthoUp);
        cam.lookAt(targetVec);
    }

    function syncOrthoProjection(cam) {
        if (!cam || typeof THREE === "undefined") return;
        const lockedHalfH = Number(cam.userData?.poser3dLockedOrthoHalfHeight || 0);
        let halfH;
        if (lockedHalfH > 0) {
            halfH = lockedHalfH;
        } else {
            const ctrl = getControls();
            const overrideTarget = cam.userData?.poser3dOrthoTargetOverride;
            const targetVec = overrideTarget && typeof overrideTarget.x === "number"
                ? overrideTarget
                : (ctrl?.target ? ctrl.target : new THREE.Vector3(0, 0.9, 0));
            const dist = Math.max(cam.position.distanceTo(targetVec), 0.1);
            const fovRad = THREE.MathUtils.degToRad(cam.fov || 45);
            halfH = (Math.tan(fovRad * 0.5) * dist) / Math.max(cam.zoom || 1, 0.01);
            if (cam.userData) {
                cam.userData.poser3dLastOrthoHalfHeight = halfH;
            }
        }
        const halfW = halfH * (cam.aspect || 1);

        cam.left = -halfW;
        cam.right = halfW;
        cam.top = halfH;
        cam.bottom = -halfH;
        cam.projectionMatrix.makeOrthographic(
            -halfW,
            halfW,
            halfH,
            -halfH,
            cam.near || 0.1,
            cam.far || 1000
        );
        cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }

    function setOrthographic(enabled, options = {}) {
        const cam = getCamera();
        const ctrl = getControls();
        const prevOrtho = cameraState.orthographic;
        const next = !!enabled;
        cameraState.orthographic = next;

        if (cam) {
            if (next) {
                if (!prevOrtho && !savedPerspectiveUpdate && Object.prototype.hasOwnProperty.call(cam, "updateProjectionMatrix")) {
                    savedPerspectiveUpdate = cam.updateProjectionMatrix;
                }
                cam.isOrthographicCamera = true;
                cam.isPerspectiveCamera = false;
                cam.updateProjectionMatrix = function () {
                    syncOrthoProjection(this);
                };
                cam.updateProjectionMatrix();
            } else {
                if (savedPerspectiveUpdate) {
                    cam.updateProjectionMatrix = savedPerspectiveUpdate;
                    savedPerspectiveUpdate = null;
                } else {
                    delete cam.updateProjectionMatrix;
                }
                cam.isOrthographicCamera = false;
                cam.isPerspectiveCamera = true;
                cam.updateProjectionMatrix();
            }
        }

        if (typeof renderCamera !== "undefined" && renderCamera) {
            if (next) {
                if (!prevOrtho && !savedRenderPerspectiveUpdate && Object.prototype.hasOwnProperty.call(renderCamera, "updateProjectionMatrix")) {
                    savedRenderPerspectiveUpdate = renderCamera.updateProjectionMatrix;
                }
                renderCamera.isOrthographicCamera = true;
                renderCamera.isPerspectiveCamera = false;
                renderCamera.updateProjectionMatrix = function () {
                    syncOrthoProjection(this);
                };
                renderCamera.updateProjectionMatrix();
            } else {
                if (savedRenderPerspectiveUpdate) {
                    renderCamera.updateProjectionMatrix = savedRenderPerspectiveUpdate;
                    savedRenderPerspectiveUpdate = null;
                } else {
                    delete renderCamera.updateProjectionMatrix;
                }
                renderCamera.isOrthographicCamera = false;
                renderCamera.isPerspectiveCamera = true;
                renderCamera.updateProjectionMatrix();
            }
            if (typeof syncRenderCameraState === "function") syncRenderCameraState();
        }
        ctrl?.update?.();
        if (typeof document !== "undefined") {
            const orthoBtn = document.getElementById("btn-camera-ortho");
            if (orthoBtn) {
                orthoBtn.classList.toggle("dock-btn--active", next);
                orthoBtn.setAttribute("aria-pressed", String(next));
            }
        }
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("camera-ortho");
        }
        return getCameraState();
    }

    function snapView(viewName, options = {}) {
        const dirArr = VIEW_DIRECTIONS[viewName];
        if (!dirArr) {
            return { ok: false, reason: "unknown-view", view: viewName };
        }
        if (cameraState.locked && options.force !== true) {
            return { ok: false, reason: "camera-locked" };
        }

        const cam = getCamera();
        const ctrl = getControls();
        if (!cam || typeof THREE === "undefined") {
            return { ok: false, reason: "camera-unavailable" };
        }

        if (typeof planViewEnabled !== "undefined" && planViewEnabled && viewName !== "top" && typeof setPlanViewEnabled === "function") {
            setPlanViewEnabled(false, { announce: false, markDirty: false });
        }

        const { center, radius } = getFramingBounds();
        const dir = new THREE.Vector3(dirArr[0], dirArr[1], dirArr[2]).normalize();
        const vHalf = THREE.MathUtils.degToRad((cam.fov || 45) * 0.5);
        const hHalf = Math.atan(Math.tan(vHalf) * Math.max(cam.aspect || 1, 0.1));
        const effHalf = Math.min(vHalf, hHalf);
        const distance = (radius / Math.sin(Math.max(effHalf, 0.08))) * 1.15;

        if (ctrl?.target) {
            ctrl.target.copy(center);
        }
        cam.position.copy(center).addScaledVector(dir, distance);
        applyRollToCamera(cam, center, cameraState.rollDeg);
        cam.updateProjectionMatrix();
        ctrl?.update?.();

        cameraState.view = viewName;
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("camera-view");
        }
        return { ok: true, view: viewName, state: getCameraState() };
    }

    function setRollDegrees(deg) {
        const numeric = Number(deg);
        cameraState.rollDeg = Number.isFinite(numeric) ? numeric : 0;
        const cam = getCamera();
        const ctrl = getControls();
        if (cam && typeof THREE !== "undefined") {
            const targetVec = ctrl?.target ? ctrl.target : new THREE.Vector3(0, 0.9, 0);
            applyRollToCamera(cam, targetVec, cameraState.rollDeg);
            ctrl?.update?.();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("camera-roll");
        }
        return getCameraState();
    }

    function setLocked(locked) {
        cameraState.locked = !!locked;
        const ctrl = getControls();
        if (ctrl) {
            ctrl.enabled = !cameraState.locked;
            ctrl.enableRotate = !cameraState.locked;
            ctrl.enablePan = !cameraState.locked;
            ctrl.enableZoom = !cameraState.locked;
        }
        return getCameraState();
    }

    function isLocked() {
        return !!cameraState.locked;
    }

    function getCameraState() {
        return {
            view: cameraState.view,
            orthographic: !!cameraState.orthographic,
            rollDeg: cameraState.rollDeg,
            locked: !!cameraState.locked
        };
    }

    window.Poser3DCameraViews = {
        snapView,
        setOrthographic,
        setRollDegrees,
        setLocked,
        isLocked,
        getState: getCameraState
    };
})();
