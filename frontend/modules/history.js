// ============================================================
// EDITOR HISTORY — scene-scoped undo/redo snapshots. Snapshots use the
// additive scene-metadata model and deliberately exclude embedded asset
// data URLs so large GLBs/textures are not duplicated in memory.
// ============================================================
const HISTORY_LIMIT = 100;
const HISTORY_COMMIT_DELAY = 35;
let historyPast = [];
let historyFuture = [];
let historyCurrent = null;
let historyTimer = null;
let historyApplying = false;
let historyStartupBaselinePending = true;
let historyStartupBaselineTimer = null;
let historyBatchDepth = 0;

function cloneHistoryState(state) {
    return JSON.parse(JSON.stringify(state));
}

function captureExactBonePose(root) {
    const bones = [];
    root?.traverse?.((object) => {
        if (!object.isBone) return;
        bones.push({
            name: object.name || object.uuid,
            parent: object.parent && object.parent.isBone ? (object.parent.name || object.parent.uuid) : null,
            position: exactVectorState(object.position),
            quaternion: exactQuaternionState(window.Poser3DAutoRigInspect?.authoritativeQuaternion?.(object) || object.quaternion),
            scale: exactVectorState(object.scale)
        });
    });
    return bones;
}

function captureHistoryState() {
    const state = buildSceneMetadata("editor-history");
    delete state.prompt_hint;
    delete state.assets;
    // Per-object bone poses above are authoritative for history. The global
    // rig metadata is intentionally rounded for transport and would otherwise
    // overwrite exact bone transforms during undo/redo restore.
    state.rig = { active: false, bone_count: 0, bones: [] };
    state.camera.position = exactVectorState(camera.position);
    state.camera.target = exactVectorState(controls.target);
    state.render_camera = renderCameraState();
    state.objects.forEach((entry, index) => {
        delete entry.spatial;
        const item = sceneRegistry[index];
        if (!item || String(item.id) !== String(entry.object_id)) return;
        entry.position = exactVectorState(item.root.position);
        entry.quaternion = exactQuaternionState(item.root.quaternion);
        entry.scale = exactVectorState(item.root.scale);
        if (entry.auto_rig) entry.auto_rig = window.Poser3DAutoRigBinding?.historyPayload?.(entry.auto_rig) || entry.auto_rig;
        const bonePose = captureExactBonePose(item.root);
        if (bonePose.length) entry.bone_pose = bonePose;
    });
    return cloneHistoryState(state);
}


function historyComparisonState(state) {
    const copy = cloneHistoryState(state);
    (copy.objects || []).forEach((entry) => {
        delete entry.asset_report;
    });
    return copy;
}

function historyStatesEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a === "number" && typeof b === "number") {
        return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9;
    }
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let index = 0; index < a.length; index++) {
            if (!historyStatesEqual(a[index], b[index])) return false;
        }
        return true;
    }
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || !historyStatesEqual(a[key], b[key])) return false;
    }
    return true;
}

function updateHistoryButtons() {
    const undoButton = document.getElementById("btn-undo");
    const redoButton = document.getElementById("btn-redo");
    if (undoButton) undoButton.disabled = historyPast.length === 0;
    if (redoButton) redoButton.disabled = historyFuture.length === 0;
}

function scheduleStartupHistoryBaseline(delay = 120) {
    if (!historyStartupBaselinePending) return;
    historyStartupBaselinePending = false;
    clearTimeout(historyStartupBaselineTimer);
    historyStartupBaselineTimer = setTimeout(() => {
        historyStartupBaselineTimer = null;
        resetHistoryBaseline();
    }, delay);
}

function resetHistoryBaseline() {
    window.Poser3DCancelPendingBodyPoses?.();
    clearTimeout(historyStartupBaselineTimer);
    historyStartupBaselineTimer = null;
    historyStartupBaselinePending = false;
    clearTimeout(historyTimer);
    historyApplying = false;
    try {
        historyCurrent = captureHistoryState();
    } catch (error) {
        console.warn("3D Poser history baseline capture failed:", error);
        historyCurrent = null;
    }
    historyPast = [];
    historyFuture = [];
    updateHistoryButtons();
}


function commitHistory() {
    if (historyApplying) return false;
    clearTimeout(historyTimer);
    historyTimer = null;
    let next;
    try {
        next = captureHistoryState();
    } catch (error) {
        console.warn("3D Poser history capture failed:", error);
        return false;
    }
    if (!historyCurrent) {
        historyCurrent = next;
        updateHistoryButtons();
        return false;
    }
    if (historyStatesEqual(historyComparisonState(next), historyComparisonState(historyCurrent))) return false;
    historyPast.push(historyCurrent);
    while (historyPast.length > HISTORY_LIMIT) historyPast.shift();
    historyFuture = [];
    historyCurrent = next;
    updateHistoryButtons();
    return true;
}

function beginHistoryBatch() {
    historyBatchDepth += 1;
    clearTimeout(historyTimer);
    return true;
}

function endHistoryBatch() {
    if (historyBatchDepth === 0) return false;
    historyBatchDepth -= 1;
    if (historyBatchDepth === 0) commitHistory();
    return true;
}

function scheduleHistoryCommit() {
    if (historyApplying || historyBatchDepth > 0) return;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
        historyTimer = null;
        commitHistory();
    }, HISTORY_COMMIT_DELAY);
}

let historyRestoreToken = 0;

function applyHistoryState(state, direction = null) {
    const next = cloneHistoryState(state);
    const token = ++historyRestoreToken;
    let attempts = 0;
    historyApplying = true;
    if (typeof invalidatePendingWorkflowAssetLoads === "function") invalidatePendingWorkflowAssetLoads();

    const finish = (completed) => {
        if (token !== historyRestoreToken) return;
        if (completed) {
            historyCurrent = next;
        } else {
            if (typeof invalidatePendingWorkflowAssetLoads === "function") invalidatePendingWorkflowAssetLoads();
            if (direction === "undo") {
                historyPast.push(next);
                while (historyPast.length > HISTORY_LIMIT) historyPast.shift();
            } else if (direction === "redo") {
                historyFuture.push(next);
                while (historyFuture.length > HISTORY_LIMIT) historyFuture.shift();
            }
            try {
                historyCurrent = captureHistoryState();
            } catch (error) {
                console.warn("3D Poser history fallback capture failed:", error);
            }
            console.warn("3D Poser history restore timed out waiting for asynchronous scene assets.");
        }
        updateHistoryButtons();
        markSceneDirty({ history: false });
        historyApplying = false;
    };

    const attempt = () => {
        if (token !== historyRestoreToken) return;
        attempts += 1;
        let restored = false;
        try {
            restored = restoreSceneState(next);
        } catch (error) {
            console.warn("3D Poser history restore failed:", error);
        }
        if (restored) {
            finish(true);
        } else if (attempts >= 40) {
            finish(false);
        } else {
            setTimeout(attempt, 150);
        }
    };
    attempt();
}

function undoHistory() {
    if (historyApplying) return false;
    const hadPendingCommit = Boolean(historyTimer);
    clearTimeout(historyTimer);
    historyTimer = null;
    if (hadPendingCommit) commitHistory();
    if (!historyPast.length || !historyCurrent) return false;
    const previous = historyPast.pop();
    if (!previous) return false;
    historyFuture.push(historyCurrent);
    while (historyFuture.length > HISTORY_LIMIT) historyFuture.shift();
    applyHistoryState(previous, "undo");
    showStatus("Undo");
    return true;
}

function redoHistory() {
    if (historyApplying) return false;
    if (!historyFuture.length || !historyCurrent) return false;
    const hadPendingCommit = Boolean(historyTimer);
    clearTimeout(historyTimer);
    historyTimer = null;
    if (hadPendingCommit) commitHistory();
    const next = historyFuture.pop();
    if (!next) return false;
    historyPast.push(historyCurrent);
    while (historyPast.length > HISTORY_LIMIT) historyPast.shift();
    applyHistoryState(next, "redo");
    showStatus("Redo");
    return true;
}

function historyContainsAssetData(value) {
    if (!value || typeof value !== "object") return false;
    if (typeof value.data_url === "string" && value.data_url.startsWith("data:")) return true;
    return Object.values(value).some((entry) => historyContainsAssetData(entry));
}

window.Poser3DHistory = {
    undo: undoHistory,
    redo: redoHistory,
    commit: commitHistory,
    beginBatch: beginHistoryBatch,
    endBatch: endHistoryBatch,
    reset: resetHistoryBaseline,
    canUndo: () => historyPast.length > 0,
    canRedo: () => historyFuture.length > 0,
    debugInfo: () => ({
        entries: historyPast.length,
        redoEntries: historyFuture.length,
        batchDepth: historyBatchDepth,
        applying: historyApplying,
        containsPortableAssetData: historyContainsAssetData(historyCurrent) || historyPast.some(historyContainsAssetData) || historyFuture.some(historyContainsAssetData)
    })
};

const btnUndoHistory = document.getElementById("btn-undo");
const btnRedoHistory = document.getElementById("btn-redo");
if (btnUndoHistory) btnUndoHistory.addEventListener("click", undoHistory);
if (btnRedoHistory) btnRedoHistory.addEventListener("click", redoHistory);
window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey) return;
    const targetTag = event.target?.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(targetTag) || event.target?.isContentEditable) return;
    const key = event.key.toLowerCase();
    const isUndo = key === "z" && !event.shiftKey;
    const isRedo = key === "y" || (key === "z" && event.shiftKey);
    if (!isUndo && !isRedo) return;
    event.preventDefault();
    event.stopPropagation();
    if (isUndo) undoHistory();
    else redoHistory();
}, true);
updateHistoryButtons();
