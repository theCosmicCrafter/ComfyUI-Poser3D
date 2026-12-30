// ============================================================
// DROP-PHOTO-TO-POSE (Offline YOLO-pose -> Mannequin IK)
// ============================================================
(function () {
    "use strict";

    let photoPoseRequestToken = 0;
    let lastEstimate = null;
    let lastImageDataUrl = null;
    let lastFileName = null;
    let lastTargetItem = null;
    let lastTargetRoot = null;
    let lastBaseSnapshot = null;

    function createDefaultRefinements() {
        return {
            flipDepth: {
                leftArm: false,
                rightArm: false,
                leftLeg: false,
                rightLeg: false
            },
            depthScale: 1,
            strength: 1,
            mirrored: false,
            regions: null
        };
    }

    function cloneRefinements(ref) {
        const base = createDefaultRefinements();
        if (!ref || typeof ref !== "object") return base;
        if (ref.flipDepth && typeof ref.flipDepth === "object") {
            base.flipDepth.leftArm = Boolean(ref.flipDepth.leftArm);
            base.flipDepth.rightArm = Boolean(ref.flipDepth.rightArm);
            base.flipDepth.leftLeg = Boolean(ref.flipDepth.leftLeg);
            base.flipDepth.rightLeg = Boolean(ref.flipDepth.rightLeg);
        }
        const depthScale = Number(ref.depthScale);
        if (Number.isFinite(depthScale)) base.depthScale = depthScale;
        const strength = Number(ref.strength);
        if (Number.isFinite(strength)) base.strength = Math.max(0, Math.min(1, strength));
        base.mirrored = Boolean(ref.mirrored);
        if (Array.isArray(ref.regions)) {
            base.regions = ref.regions.slice();
        } else if (ref.regions instanceof Set) {
            base.regions = Array.from(ref.regions);
        } else {
            base.regions = null;
        }
        return base;
    }

    let lastRefinements = createDefaultRefinements();

    function mergeRefinements(current, patch) {
        const next = cloneRefinements(current);
        if (!patch || typeof patch !== "object") return next;
        if (patch.flipDepth && typeof patch.flipDepth === "object") {
            if ("leftArm" in patch.flipDepth) next.flipDepth.leftArm = Boolean(patch.flipDepth.leftArm);
            if ("rightArm" in patch.flipDepth) next.flipDepth.rightArm = Boolean(patch.flipDepth.rightArm);
            if ("leftLeg" in patch.flipDepth) next.flipDepth.leftLeg = Boolean(patch.flipDepth.leftLeg);
            if ("rightLeg" in patch.flipDepth) next.flipDepth.rightLeg = Boolean(patch.flipDepth.rightLeg);
        }
        if ("depthScale" in patch && Number.isFinite(Number(patch.depthScale))) {
            next.depthScale = Number(patch.depthScale);
        }
        if ("strength" in patch && Number.isFinite(Number(patch.strength))) {
            next.strength = Math.max(0, Math.min(1, Number(patch.strength)));
        }
        if ("mirrored" in patch) {
            next.mirrored = Boolean(patch.mirrored);
        }
        if ("regions" in patch) {
            if (Array.isArray(patch.regions)) next.regions = patch.regions.slice();
            else if (patch.regions instanceof Set) next.regions = Array.from(patch.regions);
            else next.regions = null;
        }
        return next;
    }

    function readFileAsDataURL(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("Failed to read file"));
            reader.readAsDataURL(file);
        });
    }

    function applyEstimate(estimate, refinements) {
        if (!window.SkeletonRig?.applyEstimatedPose) {
            return { ok: false, reason: "Skeleton rig is not ready yet." };
        }
        const opts = refinements ? cloneRefinements(refinements) : cloneRefinements(lastRefinements);
        if (Array.isArray(lastBaseSnapshot) && lastBaseSnapshot.length > 0) {
            opts.baseSnapshot = lastBaseSnapshot;
        }
        return window.SkeletonRig.applyEstimatedPose(estimate, opts);
    }

    function syncAdjustPanelInputs() {
        const flipLArm = document.getElementById("photo-flip-l-arm");
        const flipRArm = document.getElementById("photo-flip-r-arm");
        const flipLLeg = document.getElementById("photo-flip-l-leg");
        const flipRLeg = document.getElementById("photo-flip-r-leg");
        const depthScaleEl = document.getElementById("photo-depth-scale");
        const strengthEl = document.getElementById("photo-transfer-strength");
        const mirrorEl = document.getElementById("photo-mirror-toggle");

        if (flipLArm) flipLArm.checked = lastRefinements.flipDepth.leftArm;
        if (flipRArm) flipRArm.checked = lastRefinements.flipDepth.rightArm;
        if (flipLLeg) flipLLeg.checked = lastRefinements.flipDepth.leftLeg;
        if (flipRLeg) flipRLeg.checked = lastRefinements.flipDepth.rightLeg;
        if (depthScaleEl) depthScaleEl.value = String(lastRefinements.depthScale);
        if (strengthEl) strengthEl.value = String(lastRefinements.strength);
        if (mirrorEl) mirrorEl.checked = lastRefinements.mirrored;
    }

    function getLastEstimate() {
        return {
            estimate: lastEstimate,
            imageDataUrl: lastImageDataUrl,
            fileName: lastFileName,
            refinements: cloneRefinements(lastRefinements)
        };
    }

    function isMatchingActiveTarget() {
        if (!lastTargetItem) return true;
        if (typeof activeItem === "undefined") return false;
        return activeItem === lastTargetItem && activeItem?.root === lastTargetRoot;
    }

    function setAdjustPanelVisible(visible) {
        const adjustPanel = typeof document !== "undefined" ? document.getElementById("photo-adjust-panel") : null;
        if (!adjustPanel) return;
        adjustPanel.hidden = !visible;
        adjustPanel.style.display = visible ? "flex" : "none";
    }

    function setRefinements(patch) {
        lastRefinements = mergeRefinements(lastRefinements, patch);
        syncAdjustPanelInputs();
        if (!lastEstimate) {
            return { ok: false, reason: "no-estimate", refinements: cloneRefinements(lastRefinements) };
        }
        if (!isMatchingActiveTarget()) {
            setAdjustPanelVisible(false);
            return { ok: false, reason: "target-changed" };
        }
        const applied = applyEstimate(lastEstimate, lastRefinements);
        if (applied?.ok && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        return applied;
    }

    function resetRefinements() {
        lastRefinements = createDefaultRefinements();
        syncAdjustPanelInputs();
        if (!lastEstimate) {
            return { ok: false, reason: "no-estimate", refinements: cloneRefinements(lastRefinements) };
        }
        if (!isMatchingActiveTarget()) {
            setAdjustPanelVisible(false);
            return { ok: false, reason: "target-changed" };
        }
        const applied = applyEstimate(lastEstimate, lastRefinements);
        if (applied?.ok && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        return applied;
    }

    function keepAsReferenceBackground() {
        if (!lastImageDataUrl) {
            return { ok: false, reason: "no-image" };
        }
        const bg = window.Poser3DBackground;
        if (bg && typeof bg.loadDataUrl === "function") {
            bg.loadDataUrl(lastImageDataUrl, lastFileName);
            return { ok: true };
        }
        if (bg && typeof bg.setBackgroundFromDataUrl === "function") {
            bg.setBackgroundFromDataUrl(lastImageDataUrl, lastFileName);
            return { ok: true };
        }
        return { ok: false, reason: "background-unavailable" };
    }

    async function matchPoseFromImageFile(file) {
        if (!file) return { ok: false, reason: "no-file" };
        if (!window.SkeletonRig?.applyEstimatedPose) {
            if (typeof showStatus === "function") showStatus("Skeleton rig is not ready yet.", "error");
            return { ok: false, reason: "rig-not-ready" };
        }
        if (typeof showStatus === "function") showStatus(`Estimating pose from '${file.name}'...`);
        const requestToken = ++photoPoseRequestToken;
        const targetItem = typeof activeItem !== "undefined" ? activeItem : null;
        const targetRoot = targetItem?.root || null;
        try {
            const dataUrl = await readFileAsDataURL(file);
            if (requestToken !== photoPoseRequestToken) {
                return { ok: false, reason: "superseded" };
            }
            const res = await fetch("/Poser3D/EstimatePose", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ image_base64: dataUrl })
            });
            const data = await res.json();
            if (requestToken !== photoPoseRequestToken) {
                return { ok: false, reason: "superseded" };
            }
            if (!res.ok || data.status !== "success") {
                throw new Error(data.message || "Pose estimation failed");
            }
            if (!data.found) {
                if (typeof showStatus === "function") showStatus("No person pose detected in that image.", "error");
                return { ok: false, reason: "no-person-found" };
            }
            if (targetItem && (typeof activeItem === "undefined" || activeItem !== targetItem || activeItem?.root !== targetRoot)) {
                if (typeof showStatus === "function") showStatus("Selected character changed during pose estimation; skipped.", "error");
                return { ok: false, reason: "target-changed" };
            }
            lastEstimate = data;
            lastImageDataUrl = dataUrl;
            lastFileName = file.name || null;
            lastTargetItem = targetItem || null;
            lastTargetRoot = targetRoot || null;
            lastBaseSnapshot = window.SkeletonRig?.captureBoneSnapshot?.() || null;
            lastRefinements = createDefaultRefinements();
            syncAdjustPanelInputs();
            const applied = applyEstimate(data, lastRefinements);
            if (!applied?.ok) {
                if (typeof showStatus === "function") showStatus(applied?.reason || "Could not apply estimated pose.", "error");
                return applied || { ok: false, reason: "apply-failed" };
            }
            setAdjustPanelVisible(true);
            if (typeof markSceneDirty === "function") markSceneDirty();
            if (typeof showStatus === "function") {
                showStatus(`Pose matched (${applied.facing}, ${applied.applied_limbs} limbs)`);
            }
            return { ok: true, ...applied, estimate: data };
        } catch (err) {
            if (typeof showStatus === "function") showStatus(err?.message || "Photo-to-pose failed.", "error");
            return { ok: false, reason: "request-failed", error: err?.message || String(err) };
        }
    }

    const photoPoseInput = document.getElementById("photo-pose-upload");
    const btnPhotoPose = document.getElementById("btn-photo-pose");
    if (btnPhotoPose && photoPoseInput) {
        btnPhotoPose.addEventListener("click", () => photoPoseInput.click());
        photoPoseInput.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (file) matchPoseFromImageFile(file);
            e.target.value = "";
        });
    }

    const dropOverlay = document.getElementById("photo-drop-overlay");
    let dragCounter = 0;
    document.addEventListener("dragenter", (e) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        dragCounter += 1;
        dropOverlay?.classList.add("active");
    });
    document.addEventListener("dragleave", () => {
        dragCounter = Math.max(0, dragCounter - 1);
        if (dragCounter === 0) dropOverlay?.classList.remove("active");
    });
    document.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
    });
    document.addEventListener("drop", (e) => {
        if (!e.dataTransfer?.files?.length) return;
        e.preventDefault();
        dragCounter = 0;
        dropOverlay?.classList.remove("active");
        const file = e.dataTransfer.files[0];
        const ext = (file.name.split(".").pop() || "").toLowerCase();
        if (["glb", "gltf", "fbx", "obj"].includes(ext)) {
            const modelInput = document.getElementById("model-upload");
            if (modelInput) {
                const dt = new DataTransfer();
                dt.items.add(file);
                modelInput.files = dt.files;
                modelInput.dispatchEvent(new Event("change"));
            }
        } else if (["png", "jpg", "jpeg", "webp"].includes(ext)) {
            matchPoseFromImageFile(file);
        } else if (ext === "json" && window.Poser3DSmartImport?.importJSON) {
            file.text().then((text) => {
                const res = window.Poser3DSmartImport.importJSON(text);
                if (typeof showStatus === "function") {
                    showStatus(res?.ok ? `Imported ${res.kind || "JSON"}` : (res?.error || "Could not import JSON"), res?.ok ? undefined : "error");
                }
            }).catch(() => {});
        } else if (typeof showStatus === "function") {
            showStatus("Drop a PNG/JPG/WEBP photo, .json file, or .glb/.gltf/.fbx/.obj model.", "error");
        }
    });

    function ensureOptionalAdjustPanel() {
        if (typeof document === "undefined") return;
        if (document.getElementById("photo-depth-scale")) return;
        const container = document.createElement("div");
        container.id = "photo-adjust-panel";
        container.hidden = true;
        container.style.cssText = "position:fixed;bottom:14px;right:14px;z-index:25;background:rgba(16,18,24,0.92);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:8px 10px;font-size:11px;color:#e5e7eb;display:none;gap:6px;flex-direction:column;min-width:190px;";
        container.innerHTML =
            '<div style="font-weight:600;display:flex;justify-content:space-between;align-items:center;"><span>Photo Pose Adjust</span><button type="button" id="photo-adjust-close" style="background:none;border:none;color:#9ca3af;cursor:pointer;">✕</button></div>' +
            '<label style="display:flex;justify-content:space-between;">Depth <input type="range" id="photo-depth-scale" min="0.2" max="2.0" step="0.05" value="1"></label>' +
            '<label style="display:flex;justify-content:space-between;">Strength <input type="range" id="photo-transfer-strength" min="0" max="1" step="0.05" value="1"></label>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                '<label><input type="checkbox" id="photo-flip-l-arm"> L-Arm</label>' +
                '<label><input type="checkbox" id="photo-flip-r-arm"> R-Arm</label>' +
                '<label><input type="checkbox" id="photo-flip-l-leg"> L-Leg</label>' +
                '<label><input type="checkbox" id="photo-flip-r-leg"> R-Leg</label>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                '<label><input type="checkbox" id="photo-mirror-toggle"> Mirror</label>' +
                '<button type="button" id="photo-keep-bg-btn" style="padding:2px 6px;font-size:10px;">Keep BG</button>' +
            '</div>';
        document.body.appendChild(container);
        container.querySelector("#photo-adjust-close")?.addEventListener("click", () => {
            container.hidden = true;
            container.style.display = "none";
        });
    }

    function bindOptionalAdjustPanel() {
        ensureOptionalAdjustPanel();
        const flipBindings = [
            ["photo-flip-l-arm", "leftArm"],
            ["photo-flip-r-arm", "rightArm"],
            ["photo-flip-l-leg", "leftLeg"],
            ["photo-flip-r-leg", "rightLeg"]
        ];
        flipBindings.forEach(([id, key]) => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener("change", () => {
                    const patch = { flipDepth: {} };
                    patch.flipDepth[key] = Boolean(el.checked);
                    setRefinements(patch);
                });
            }
        });

        const depthScaleEl = document.getElementById("photo-depth-scale");
        if (depthScaleEl) {
            const onDepthChange = () => {
                const val = Number(depthScaleEl.value);
                if (Number.isFinite(val)) setRefinements({ depthScale: val });
            };
            depthScaleEl.addEventListener("input", onDepthChange);
            depthScaleEl.addEventListener("change", onDepthChange);
        }

        const strengthEl = document.getElementById("photo-transfer-strength");
        if (strengthEl) {
            const onStrengthChange = () => {
                const val = Number(strengthEl.value);
                if (Number.isFinite(val)) setRefinements({ strength: val });
            };
            strengthEl.addEventListener("input", onStrengthChange);
            strengthEl.addEventListener("change", onStrengthChange);
        }

        const mirrorEl = document.getElementById("photo-mirror-toggle");
        if (mirrorEl) {
            mirrorEl.addEventListener("change", () => {
                setRefinements({ mirrored: Boolean(mirrorEl.checked) });
            });
        }

        const keepBgBtn = document.getElementById("photo-keep-bg-btn");
        if (keepBgBtn) {
            keepBgBtn.addEventListener("click", () => {
                const result = keepAsReferenceBackground();
                if (!result.ok && typeof showStatus === "function") {
                    showStatus(result.reason || "Could not set reference background.", "error");
                }
            });
        }
    }

    bindOptionalAdjustPanel();

    if (typeof window !== "undefined") {
        window.addEventListener("poser3d:active-item-changed", () => {
            if (!lastEstimate) return;
            setAdjustPanelVisible(isMatchingActiveTarget());
        });
    }

    window.Poser3DPhotoPose = {
        matchFromFile: matchPoseFromImageFile,
        applyEstimate,
        getLastEstimate,
        setRefinements,
        resetRefinements,
        keepAsReferenceBackground
    };
})();
