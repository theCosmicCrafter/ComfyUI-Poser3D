// ============================================================
// DROP-PHOTO-TO-POSE (Offline YOLO-pose -> Mannequin IK)
// ============================================================
(function () {
    "use strict";

    let photoPoseRequestToken = 0;

    function readFileAsDataURL(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("Failed to read file"));
            reader.readAsDataURL(file);
        });
    }

    function applyEstimate(estimate) {
        if (!window.SkeletonRig?.applyEstimatedPose) {
            return { ok: false, reason: "Skeleton rig is not ready yet." };
        }
        return window.SkeletonRig.applyEstimatedPose(estimate);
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
            const applied = applyEstimate(data);
            if (!applied?.ok) {
                if (typeof showStatus === "function") showStatus(applied?.reason || "Could not apply estimated pose.", "error");
                return applied || { ok: false, reason: "apply-failed" };
            }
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
        } else if (typeof showStatus === "function") {
            showStatus("Drop a PNG/JPG/WEBP photo or .glb/.gltf/.fbx/.obj model.", "error");
        }
    });

    window.Poser3DPhotoPose = {
        matchFromFile: matchPoseFromImageFile,
        applyEstimate
    };
})();
