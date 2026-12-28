// ============================================================
// MORPH TARGET CONTROLS — normalized shape-key sliders for imported meshes
// ============================================================

function clampMorphWeight(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : 0;
}

function finiteMorphWeight(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
}

function morphTargetMeshes(item) {
    const meshes = [];
    item?.root?.traverse?.((object) => {
        if (!object.isMesh || !object.morphTargetDictionary || !Array.isArray(object.morphTargetInfluences)) return;
        meshes.push(object);
    });
    return meshes;
}

function morphTargetKey(mesh, rawName, index) {
    const name = typeof rawName === "string" ? rawName.trim() : "";
    return name || `${mesh.name || "mesh"}_morph_${index + 1}`;
}

function meshMorphWeights(mesh) {
    const weights = {};
    Object.entries(mesh.morphTargetDictionary || {}).forEach(([rawName, morphIndex]) => {
        const index = Number(morphIndex);
        if (!Number.isInteger(index) || index < 0 || index >= mesh.morphTargetInfluences.length) return;
        weights[morphTargetKey(mesh, rawName, index)] = finiteMorphWeight(mesh.morphTargetInfluences[index]);
    });
    return weights;
}

function captureMorphMeshWeights(item) {
    return morphTargetMeshes(item).map((mesh, meshIndex) => ({
        mesh_index: meshIndex,
        mesh_name: mesh.name || null,
        weights: meshMorphWeights(mesh)
    }));
}

function copyMorphMeshWeights(entries) {
    return (Array.isArray(entries) ? entries : []).map((entry, meshIndex) => ({
        mesh_index: Number.isInteger(entry?.mesh_index) ? entry.mesh_index : meshIndex,
        mesh_name: typeof entry?.mesh_name === "string" ? entry.mesh_name : null,
        weights: { ...(entry?.weights || {}) }
    }));
}

function discoverMorphTargets(item) {
    const found = new Map();
    morphTargetMeshes(item).forEach((mesh) => {
        Object.entries(mesh.morphTargetDictionary).forEach(([rawName, morphIndex]) => {
            const index = Number(morphIndex);
            if (!Number.isInteger(index) || index < 0 || index >= mesh.morphTargetInfluences.length) return;
            const name = morphTargetKey(mesh, rawName, index);
            if (found.has(name)) return;
            const value = Number(mesh.morphTargetInfluences[index]);
            found.set(name, {
                name,
                value: Number.isFinite(value) ? clampMorphWeight(value) : 0
            });
        });
    });
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function prepareMorphState(item) {
    const targets = discoverMorphTargets(item);
    if (!targets.length) return targets;
    if (!Array.isArray(item.morphTargetRestMeshWeights)) {
        item.morphTargetRestMeshWeights = captureMorphMeshWeights(item);
    }
    if (!item.morphTargetRestWeights || typeof item.morphTargetRestWeights !== "object") {
        item.morphTargetRestWeights = {};
        targets.forEach((target) => { item.morphTargetRestWeights[target.name] = target.value; });
    }
    item.morphTargetWeights = {};
    targets.forEach((target) => { item.morphTargetWeights[target.name] = target.value; });
    return targets;
}

function normalizeMorphWeights(item, weights) {
    const targets = prepareMorphState(item);
    const available = new Set(targets.map((target) => target.name));
    const normalized = {};
    Object.entries(weights || {}).forEach(([name, value]) => {
        if (available.has(name)) normalized[name] = clampMorphWeight(value);
    });
    return normalized;
}

function finishMorphApplication(item, options = {}) {
    prepareMorphState(item);
    if (typeof window.Poser3DRequestRender === "function") window.Poser3DRequestRender("morph-targets");
    if (options.markDirty && typeof markSceneDirty === "function") markSceneDirty();
}

function applyMorphTargets(item, weights, options = {}) {
    if (!item?.root) return false;
    const targets = prepareMorphState(item);
    if (!targets.length) return false;
    const normalized = normalizeMorphWeights(item, weights);
    if (!Object.keys(normalized).length) return false;
    item.morphTargetWeights = { ...item.morphTargetWeights, ...normalized };
    morphTargetMeshes(item).forEach((mesh) => {
        Object.entries(mesh.morphTargetDictionary).forEach(([rawName, morphIndex]) => {
            const index = Number(morphIndex);
            const name = morphTargetKey(mesh, rawName, index);
            if (!(name in normalized)) return;
            mesh.morphTargetInfluences[index] = clampMorphWeight(normalized[name]);
        });
    });
    finishMorphApplication(item, options);
    return true;
}

function applyExactMorphTargets(item, meshWeights, options = {}) {
    if (!item?.root || !Array.isArray(meshWeights)) return false;
    const targets = prepareMorphState(item);
    if (!targets.length) return false;
    const meshes = morphTargetMeshes(item);
    let applied = false;
    meshWeights.forEach((entry, entryIndex) => {
        const meshIndex = Number.isInteger(entry?.mesh_index) ? entry.mesh_index : entryIndex;
        const mesh = meshes[meshIndex];
        const weights = entry?.weights;
        if (!mesh || !weights || typeof weights !== "object") return;
        Object.entries(mesh.morphTargetDictionary).forEach(([rawName, morphIndex]) => {
            const index = Number(morphIndex);
            const name = morphTargetKey(mesh, rawName, index);
            if (!(name in weights)) return;
            mesh.morphTargetInfluences[index] = finiteMorphWeight(weights[name]);
            applied = true;
        });
    });
    if (!applied) return false;
    finishMorphApplication(item, options);
    return true;
}

function resetMorphTargets(item, options = {}) {
    prepareMorphState(item);
    if (Array.isArray(item?.morphTargetRestMeshWeights) && item.morphTargetRestMeshWeights.length) {
        return applyExactMorphTargets(item, copyMorphMeshWeights(item.morphTargetRestMeshWeights), options);
    }
    return applyMorphTargets(item, item?.morphTargetRestWeights || {}, options);
}

function serializeMorphTargetState(item) {
    const targets = prepareMorphState(item);
    if (!targets.length) return undefined;
    const weights = {};
    targets.forEach((target) => {
        weights[target.name] = clampMorphWeight(item.morphTargetWeights?.[target.name] ?? target.value);
    });
    return {
        weights,
        mesh_weights: captureMorphMeshWeights(item)
    };
}

function serializeMorphTargets(item) {
    return serializeMorphTargetState(item)?.weights;
}

const morphSection = document.getElementById("morph-target-section");
const morphRows = document.getElementById("morph-target-rows");
const morphCount = document.getElementById("morph-target-count");
const morphResetButton = document.getElementById("btn-reset-morph-targets");
let morphPanelItem = null;

function refreshMorphPanel(item) {
    if (!morphSection || !morphRows || !morphCount) return;
    morphPanelItem = item || null;
    morphRows.replaceChildren();
    const targets = item?.root ? prepareMorphState(item) : [];
    if (!item?.root || !targets.length) {
        morphSection.hidden = true;
        return;
    }
    morphSection.hidden = false;
    morphCount.textContent = `${targets.length} shape key${targets.length === 1 ? "" : "s"}`;
    if (morphResetButton) morphResetButton.disabled = item.locked === true;

    targets.forEach((target) => {
        const value = clampMorphWeight(item.morphTargetWeights?.[target.name] ?? target.value);
        const row = document.createElement("div");
        row.className = "morph-target-row";
        const label = document.createElement("label");
        label.textContent = target.name;
        label.title = target.name;
        const input = document.createElement("input");
        input.type = "range";
        input.min = "0";
        input.max = "1";
        input.step = "0.001";
        input.value = String(value);
        input.disabled = item.locked === true;
        input.dataset.morphName = target.name;
        const output = document.createElement("span");
        output.className = "morph-target-value";
        output.textContent = `${Math.round(value * 100)}%`;

        input.addEventListener("input", () => {
            const next = clampMorphWeight(input.value);
            output.textContent = `${Math.round(next * 100)}%`;
            applyMorphTargets(item, { [target.name]: next }, { markDirty: false });
        });
        input.addEventListener("change", () => {
            applyMorphTargets(item, { [target.name]: input.value }, { markDirty: true });
        });

        row.append(label, input, output);
        morphRows.append(row);
    });
}

if (morphResetButton) {
    morphResetButton.addEventListener("click", () => {
        if (!morphPanelItem?.root || morphPanelItem.locked === true) return;
        resetMorphTargets(morphPanelItem, { markDirty: true });
        refreshMorphPanel(morphPanelItem);
        if (typeof showStatus === "function") showStatus(`${morphPanelItem.name} shape keys reset`);
    });
}

window.addEventListener("poser3d:active-item-changed", () => refreshMorphPanel(activeItem));
window.addEventListener("poser3d:object-lock-changed", () => refreshMorphPanel(activeItem));

window.Poser3DMorphTargets = {
    discover: discoverMorphTargets,
    apply: applyMorphTargets,
    applyExact: applyExactMorphTargets,
    reset: resetMorphTargets,
    serialize: serializeMorphTargets,
    serializeState: serializeMorphTargetState,
    normalize: normalizeMorphWeights,
    refresh: refreshMorphPanel
};
