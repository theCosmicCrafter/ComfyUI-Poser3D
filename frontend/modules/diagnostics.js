// ============================================================
// SEND DIAGNOSTICS — preflight validation and last-send reporting
// ============================================================
function countBonesInObject(root) {
    let count = 0;
    root?.traverse?.((object) => {
        if (object.isBone) count += 1;
    });
    return count;
}

function visibleSceneItems() {
    return sceneRegistry.filter((item) => item.root && item.root.visible !== false);
}

function validateSceneForSend(controlBundle = null, options = {}) {
    const errors = [];
    const warnings = [];
    const visibleItems = visibleSceneItems();
    const riggedItems = visibleItems.filter((item) => countBonesInObject(item.root) > 0);
    const skinnedItems = visibleItems.filter((item) => {
        let skinned = false;
        item.root.traverse((object) => {
            if (object.isSkinnedMesh) skinned = true;
        });
        return skinned;
    });
    const characterCount = visibleItems.filter((item) => item.isPoserCharacter).length;
    const people = controlBundle?.keypoints?.people;
    const peopleCount = Array.isArray(people) ? people.length : null;

    if (!visibleItems.length) {
        errors.push("No visible scene objects. Add or restore at least one character/object before queueing.");
    }
    if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight) || targetWidth < 16 || targetHeight < 16) {
        errors.push(`Invalid render dimensions ${targetWidth}x${targetHeight}.`);
    }
    if (options.capture_error) {
        errors.push(`Control capture failed: ${options.capture_error}`);
    }
    if (visibleItems.length && !riggedItems.length) {
        warnings.push("No rigged object is visible; OpenPose keypoints will be empty, although object/depth passes may still be useful.");
    }
    if (riggedItems.length && !skinnedItems.length) {
        warnings.push("Visible rigs have no skinned meshes; bone controls may move helpers without deforming geometry.");
    }
    if (controlBundle && riggedItems.length && peopleCount === 0) {
        warnings.push("The control pack contains no OpenPose people despite visible rigged objects; check bone-name compatibility.");
    }
    if (controlBundle && Array.isArray(people)) {
        people.forEach((person) => {
            const flat = Array.isArray(person?.pose_keypoints_2d) ? person.pose_keypoints_2d : [];
            let confidentBodyPoints = 0;
            for (let index = 0; index + 2 < flat.length; index += 3) {
                if (Number(flat[index + 2]) > 0) confidentBodyPoints += 1;
            }
            const missingHands = !Array.isArray(person?.hand_left_keypoints_2d) || !Array.isArray(person?.hand_right_keypoints_2d);
            if (confidentBodyPoints < 14 || missingHands) {
                const label = person?.object_name || person?.object_id || "a rigged object";
                const details = [];
                if (confidentBodyPoints < 14) details.push(`${confidentBodyPoints}/18 body points`);
                if (missingHands) details.push("missing hand keypoints");
                warnings.push(`${label} has a partial OpenPose keypoint mapping (${details.join(", ")}); check bone names or use it as an object/depth control instead.`);
            }
        });
    }
    if (!POSER3D_NODE_ID) {
        warnings.push("ComfyUI node identity is unavailable; this send will use the global fallback memory slot.");
    }
    if (typeof autoSyncEnabled !== "undefined" && !autoSyncEnabled) {
        warnings.push("Auto-sync is off; queueing without Send + Run can use a stale scene.");
    }
    if (options.includeInFlight !== false && typeof autoSyncInFlight !== "undefined" && autoSyncInFlight) {
        warnings.push("A send is already in flight; wait for it to finish or use Send + Run before queueing recent changes.");
    }

    const assetWarnings = [];
    visibleItems.forEach((item) => {
        if (!item.assetId) return;
        const asset = portableAssets.get(item.assetId);
        if (asset?.omitted_reason) assetWarnings.push(`${item.name}: ${asset.omitted_reason}`);
        if (Array.isArray(asset?.external_dependencies) && asset.external_dependencies.length) {
            assetWarnings.push(`${item.name}: external .gltf dependency detected (${asset.external_dependencies.length} reference(s)); prefer a self-contained .glb.`);
        } else if (String(asset?.file_name || "").toLowerCase().endsWith(".gltf")) {
            assetWarnings.push(`${item.name}: external .gltf resources may not be portable across ComfyUI installations; prefer a self-contained .glb.`);
        }
    });
    if (currentBgAsset?.omitted_reason) assetWarnings.push(`Background: ${currentBgAsset.omitted_reason}`);
    assetWarnings.forEach((warning) => warnings.push(`Workflow portability warning — ${warning}`));

    return {
        schema: "poser3d-send-validation/v1",
        valid: errors.length === 0,
        errors,
        warnings,
        visible_object_count: visibleItems.length,
        rigged_object_count: riggedItems.length,
        skinned_object_count: skinnedItems.length,
        character_count: characterCount,
        people_count: peopleCount,
        width: targetWidth,
        height: targetHeight
    };
}

function buildSendReport(controlBundle = null, options = {}) {
    const validation = validateSceneForSend(controlBundle, { ...options, includeInFlight: false });
    const passes = controlBundle?.passes && typeof controlBundle.passes === "object" ? Object.keys(controlBundle.passes) : [];
    const people = controlBundle?.keypoints?.people;
    return {
        schema: "poser3d-send-report/v1",
        sent_at: new Date().toISOString(),
        node_id: POSER3D_NODE_ID || "",
        width: targetWidth,
        height: targetHeight,
        object_count: validation.visible_object_count,
        rigged_object_count: validation.rigged_object_count,
        skinned_object_count: validation.skinned_object_count,
        character_count: validation.character_count,
        people_count: Array.isArray(people) ? people.length : 0,
        passes,
        has_background: Boolean(currentBgBase64),
        background_included: bgExportEnabled,
        auto_sync_enabled: typeof autoSyncEnabled === "undefined" ? true : autoSyncEnabled,
        validation
    };
}


function setText(id, text) {
    const element = document.getElementById(id);
    if (element) element.textContent = text;
}

function replaceListItems(id, items, emptyText, className) {
    const list = document.getElementById(id);
    if (!list) return;
    list.replaceChildren();
    const values = Array.isArray(items) && items.length ? items : [emptyText];
    values.forEach((value) => {
        const li = document.createElement("li");
        li.textContent = value;
        if (className && (!Array.isArray(items) || !items.length)) li.classList.add(className);
        list.appendChild(li);
    });
}

async function showSendReport() {
    const panel = document.getElementById("send-report-panel");
    if (!panel) return;
    panel.hidden = false;
    setText("send-report-summary", "Checking this node's memory…");

    const localReport = buildSendReport(null);
    const nodeId = await ensureNodeId();
    let backendReport = null;
    let backendError = "";
    try {
        const response = await fetch(`/Poser3D/Status?node_id=${encodeURIComponent(nodeId)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        backendReport = await response.json();
    } catch (error) {
        backendError = `Backend status unavailable (${error.message}). Restart ComfyUI if this build was just updated.`;
    }

    const backendSummary = backendReport?.summary || backendError || "No backend report available.";
    setText("send-report-summary", backendSummary);
    replaceListItems("send-report-details", [
        backendReport?.has_pose
            ? `Backend memory: ${backendReport.width || "?"}x${backendReport.height || "?"}, ${backendReport.object_count || 0} object(s), ${backendReport.people_count || 0} posed bod${backendReport.people_count === 1 ? "y" : "ies"}.`
            : "Backend memory: no scene received for this node yet.",
        `Backend sent at: ${backendReport?.sent_at || "unknown"}.`,
        `Backend passes: ${backendReport?.passes?.length ? backendReport.passes.join(", ") : "none reported"}.`,
        `Stored send validation: ${backendReport?.errors?.length || 0} error(s), ${backendReport?.warnings?.length || 0} warning(s).`,
        `Current editor: ${localReport.width}x${localReport.height}, ${localReport.object_count} visible object(s), ${localReport.rigged_object_count} rigged object(s).`,
        `Current editor preflight (without a fresh control capture): ${localReport.validation.errors.length} error(s), ${localReport.validation.warnings.length} warning(s).`
    ], "No details available.", "send-report-muted");
    replaceListItems("send-report-errors", backendReport?.errors?.length ? backendReport.errors : localReport.validation.errors, "No validation errors.", "send-report-muted");
    replaceListItems("send-report-warnings", backendReport?.warnings?.length ? backendReport.warnings : localReport.validation.warnings, "No validation warnings.", "send-report-muted");
}


const btnCheckSend = document.getElementById("btn-check-send");
if (btnCheckSend) btnCheckSend.addEventListener("click", showSendReport);
const btnCloseSendReport = document.getElementById("btn-close-send-report");
if (btnCloseSendReport) {
    btnCloseSendReport.addEventListener("click", () => {
        const panel = document.getElementById("send-report-panel");
        if (panel) panel.hidden = true;
    });
}

window.Poser3DDiagnostics = {
    validateSceneForSend,
    buildSendReport,
    showSendReport
};
