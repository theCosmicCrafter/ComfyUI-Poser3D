// ============================================================
// ONE-CLICK MULTI-ANGLE TURNTABLE CAPTURE
// ============================================================
(function () {
    "use strict";

    const TURNTABLE_PRESETS = {
        core_4: [
            { id: "front", label: "Front", yaw: 0 },
            { id: "three_quarter_left", label: "3/4 Left", yaw: -45 },
            { id: "side_left", label: "Side Left", yaw: -90 },
            { id: "back", label: "Back", yaw: 180 }
        ],
        turnaround_6: [
            { id: "front", label: "Front", yaw: 0 },
            { id: "three_quarter_left", label: "3/4 Left", yaw: -45 },
            { id: "side_left", label: "Side Left", yaw: -90 },
            { id: "back", label: "Back", yaw: 180 },
            { id: "side_right", label: "Side Right", yaw: 90 },
            { id: "face_closeup", label: "Face Close-up", yaw: 0, focus: "head" }
        ],
        orbit_8: [
            { id: "angle_0", label: "0° Front", yaw: 0 },
            { id: "angle_45", label: "45°", yaw: 45 },
            { id: "angle_90", label: "90° Right", yaw: 90 },
            { id: "angle_135", label: "135°", yaw: 135 },
            { id: "angle_180", label: "180° Back", yaw: 180 },
            { id: "angle_225", label: "225°", yaw: -135 },
            { id: "angle_270", label: "270° Left", yaw: -90 },
            { id: "angle_315", label: "315°", yaw: -45 }
        ]
    };

    function loadImage(dataUrl) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("Failed to decode turntable frame"));
            img.src = dataUrl;
        });
    }

    async function buildContactSheetDataUrl(frames, passName = "shaded_mesh") {
        if (!Array.isArray(frames) || !frames.length) return "";
        const imgs = [];
        for (const frame of frames) {
            const src = frame?.passes?.[passName] || frame?.passes?.shaded_mesh || frame?.passes?.openpose;
            if (!src) continue;
            imgs.push({ label: frame.label || frame.id || "", img: await loadImage(src) });
        }
        if (!imgs.length) return "";
        const cellW = imgs[0].img.naturalWidth || imgs[0].img.width || 256;
        const cellH = imgs[0].img.naturalHeight || imgs[0].img.height || 256;
        const cols = imgs.length <= 4 ? imgs.length : Math.min(4, Math.ceil(imgs.length / 2));
        const rows = Math.ceil(imgs.length / cols);
        const labelH = Math.max(20, Math.round(cellH * 0.06));
        const canvas = document.createElement("canvas");
        canvas.width = cols * cellW;
        canvas.height = rows * (cellH + labelH);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#111318";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.font = `600 ${Math.max(12, Math.round(labelH * 0.65))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        imgs.forEach((entry, idx) => {
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const x = col * cellW;
            const y = row * (cellH + labelH);
            ctx.drawImage(entry.img, x, y, cellW, cellH);
            ctx.fillStyle = "#1a1d24";
            ctx.fillRect(x, y + cellH, cellW, labelH);
            ctx.fillStyle = "#e2e8f0";
            ctx.fillText(entry.label, x + cellW / 2, y + cellH + labelH / 2);
        });
        return canvas.toDataURL("image/png");
    }

    function downloadDataUrl(filename, dataUrl) {
        if (!dataUrl) return;
        const anchor = document.createElement("a");
        anchor.href = dataUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    }

    async function captureTurntable(presetKey = "turnaround_6", options = {}) {
        const angles = TURNTABLE_PRESETS[presetKey] || TURNTABLE_PRESETS.turnaround_6;
        if (!window.Poser3DControlPasses?.capture) {
            if (typeof showStatus === "function") showStatus("Control pass renderer is unavailable.", "error");
            return { ok: false, reason: "control-passes-unavailable" };
        }

        const savedRenderPos = renderCamera.position.clone();
        const savedRenderQuat = renderCamera.quaternion.clone();
        const savedRenderFov = renderCamera.fov;
        const savedRenderAspect = renderCamera.aspect;
        const savedRenderLocked = typeof renderCameraLocked !== "undefined" ? renderCameraLocked : false;
        const savedLockedOrthoHalfH = renderCamera.userData?.poser3dLockedOrthoHalfHeight;
        const savedOrthoTargetOverride = renderCamera.userData?.poser3dOrthoTargetOverride;
        if (renderCamera.userData) {
            delete renderCamera.userData.poser3dLockedOrthoHalfHeight;
        }

        const targetItem = (typeof activeItem !== "undefined" && activeItem?.root) ? activeItem : (sceneRegistry[0] || null);
        const targetRoot = targetItem?.root || null;
        const box = new THREE.Box3();
        if (targetRoot) {
            targetRoot.updateMatrixWorld(true);
            box.setFromObject(targetRoot);
        }
        if (box.isEmpty()) {
            box.setFromCenterAndSize(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0.8, 1.8, 0.6));
        }
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const baseDist = Math.max(2.4, Math.max(size.x, size.y, size.z) * 2.45);
        const captureWidth = Number.isFinite(options.width) && options.width >= 32 ? Math.round(options.width) : targetWidth;
        const captureHeight = Number.isFinite(options.height) && options.height >= 32 ? Math.round(options.height) : targetHeight;
        const frames = [];
        const stepTarget = new THREE.Vector3();

        try {
            for (const step of angles) {
                const rad = THREE.MathUtils.degToRad(step.yaw || 0);
                if (step.focus === "head") {
                    const headY = box.min.y + size.y * 0.86;
                    stepTarget.set(center.x, headY, center.z);
                    const d = Math.max(0.95, size.y * 0.68);
                    renderCamera.position.set(center.x + Math.sin(rad) * d, headY + 0.03, center.z + Math.cos(rad) * d);
                } else {
                    stepTarget.copy(center);
                    renderCamera.position.set(
                        center.x + Math.sin(rad) * baseDist,
                        center.y + size.y * 0.06,
                        center.z + Math.cos(rad) * baseDist
                    );
                }
                renderCamera.fov = camera.fov;
                renderCamera.aspect = captureWidth / captureHeight;
                if (renderCamera.userData) {
                    renderCamera.userData.poser3dOrthoTargetOverride = stepTarget;
                }
                renderCamera.lookAt(stepTarget);
                renderCamera.updateProjectionMatrix();
                renderCamera.updateMatrixWorld(true);

                const bundle = window.Poser3DControlPasses.capture({
                    scene,
                    camera: renderCamera,
                    renderer,
                    registry: sceneRegistry,
                    width: captureWidth,
                    height: captureHeight
                });
                if (bundle?.passes) {
                    frames.push({
                        id: step.id,
                        label: step.label,
                        angle_deg: step.yaw || 0,
                        passes: {
                            openpose: bundle.passes.openpose,
                            depth: bundle.passes.depth,
                            normal: bundle.passes.normal,
                            shaded_mesh: bundle.passes.shaded_mesh
                        }
                    });
                }
            }
        } finally {
            if (renderCamera.userData) {
                if (savedLockedOrthoHalfH !== undefined) {
                    renderCamera.userData.poser3dLockedOrthoHalfHeight = savedLockedOrthoHalfH;
                } else {
                    delete renderCamera.userData.poser3dLockedOrthoHalfHeight;
                }
                if (savedOrthoTargetOverride !== undefined) {
                    renderCamera.userData.poser3dOrthoTargetOverride = savedOrthoTargetOverride;
                } else {
                    delete renderCamera.userData.poser3dOrthoTargetOverride;
                }
            }
            renderCamera.position.copy(savedRenderPos);
            renderCamera.quaternion.copy(savedRenderQuat);
            renderCamera.fov = savedRenderFov;
            renderCamera.aspect = savedRenderAspect || (targetWidth / targetHeight);
            renderCamera.updateProjectionMatrix();
            renderCamera.updateMatrixWorld(true);
            if (!savedRenderLocked && typeof syncRenderCameraFromEditor === "function") {
                syncRenderCameraFromEditor();
            }
            if (typeof window.Poser3DRequestRender === "function") {
                window.Poser3DRequestRender("turntable-restore");
            }
        }

        if (!frames.length) {
            if (typeof showStatus === "function") showStatus("No frames captured for turntable.", "error");
            return { ok: false, reason: "no-frames" };
        }

        const contactSheetDataUrl = await buildContactSheetDataUrl(frames, options.sheetPass || "shaded_mesh");
        const turntablePack = {
            schema: "poser3d-turntable-pack/v1",
            preset: presetKey,
            width: captureWidth,
            height: captureHeight,
            frames
        };

        if (options.upload !== false) {
            const node_id = typeof ensureNodeId === "function" ? await ensureNodeId() : "";
            const res = await fetch("/Poser3D/Turntable", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ node_id, turntable_pack: turntablePack })
            });
            const out = await res.json();
            if (!res.ok || out.status !== "success") {
                throw new Error(out.message || "Turntable upload failed");
            }
        }

        if (options.download === true && contactSheetDataUrl) {
            downloadDataUrl(`poser3d-turntable-${presetKey}.png`, contactSheetDataUrl);
        }

        if (typeof showStatus === "function") {
            showStatus(`Captured ${frames.length}-view turntable (${presetKey})!`);
        }
        return {
            ok: true,
            preset: presetKey,
            frame_count: frames.length,
            frames,
            contact_sheet_data_url: contactSheetDataUrl,
            turntable_pack: turntablePack
        };
    }

    const btnCaptureTurntable = document.getElementById("btn-capture-turntable");
    const turntablePresetEl = document.getElementById("turntable-preset");
    if (btnCaptureTurntable) {
        btnCaptureTurntable.addEventListener("click", async () => {
            const orig = btnCaptureTurntable.textContent;
            btnCaptureTurntable.textContent = "Capturing…";
            btnCaptureTurntable.disabled = true;
            try {
                await captureTurntable(turntablePresetEl?.value || "turnaround_6", { download: true });
            } catch (err) {
                if (typeof showStatus === "function") showStatus(err?.message || "Turntable capture failed", "error");
            } finally {
                btnCaptureTurntable.textContent = orig;
                btnCaptureTurntable.disabled = false;
            }
        });
    }

    window.Poser3DTurntable = {
        presets: TURNTABLE_PRESETS,
        capture: captureTurntable,
        buildContactSheetDataUrl
    };
})();
