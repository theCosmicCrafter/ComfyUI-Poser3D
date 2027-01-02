// ============================================================
// MATERIALS, ASSET LOADING, BONE MAPPING, AND PORTABLE ASSETS
// ============================================================

// ============================================================
// GLTF LOADER
// ============================================================
const gltfLoader = new THREE.GLTFLoader();
const fbxLoader = typeof THREE.FBXLoader === "function" ? new THREE.FBXLoader() : null;
const objLoader = typeof THREE.OBJLoader === "function" ? new THREE.OBJLoader() : null;
const SUPPORTED_MODEL_EXTENSIONS = new Set(["glb", "gltf", "fbx", "obj"]);

function modelExtension(fileName) {
    const parts = String(fileName || "").toLowerCase().split(".");
    return parts.length > 1 ? parts.pop() : "";
}

function normalizeLoadedModel(loaded) {
    if (loaded?.scene) return loaded;
    return {
        scene: loaded,
        animations: Array.isArray(loaded?.animations) ? loaded.animations : []
    };
}

function loadModelAsset(url, extension, onLoad, onError) {
    const ext = String(extension || "").toLowerCase();
    const loader = ext === "fbx" ? fbxLoader : ext === "obj" ? objLoader : gltfLoader;
    if (!loader) {
        onError?.(new Error(`No loader is available for .${ext}`));
        return;
    }
    loader.load(url, (loaded) => onLoad(normalizeLoadedModel(loaded)), undefined, onError);
}


async function gltfExternalDependencies(file) {
    try {
        const gltfDocument = JSON.parse(await file.text());
        const references = [];
        ["buffers", "images"].forEach((section) => {
            (Array.isArray(gltfDocument?.[section]) ? gltfDocument[section] : []).forEach((entry) => {
                const uri = String(entry?.uri || "");
                if (uri && !uri.startsWith("data:")) references.push(uri);
            });
        });
        return references.slice(0, 50);
    } catch {
        return [];
    }
}


// Portable assets are embedded only in workflow state, never in backend
// scene_json execution outputs. Caps keep ComfyUI workflow files usable.
const PORTABLE_ASSET_FILE_LIMIT = 16 * 1024 * 1024;
const PORTABLE_ASSET_TOTAL_LIMIT = 24 * 1024 * 1024;
const portableAssets = new Map();

// Removed assets stay available to editor undo/redo through a bounded orphan
// cache. They are not written into workflow metadata unless reactivated.
const RETAINED_ORPHANED_ASSET_LIMIT = 12;
const RETAINED_ORPHANED_ASSET_BYTE_LIMIT = 96 * 1024 * 1024;
const retainedOrphanedAssetIds = [];

function isSafeLocalAssetUrl(url) {
    return typeof url === "string" && url.startsWith("/poser3d_assets/") && !url.includes("..");
}

function portableAssetByteSize(asset) {
    if (!asset || typeof asset.data_url !== "string" || !asset.data_url) return 0;
    if (Number.isFinite(asset.size) && asset.size > 0) return asset.size;
    return Math.floor(asset.data_url.length * 0.75);
}

function unretainOrphanedAsset(assetId) {
    const index = retainedOrphanedAssetIds.indexOf(assetId);
    if (index !== -1) retainedOrphanedAssetIds.splice(index, 1);
}

function pruneRetainedOrphanedAssets() {
    const retainedBytes = () => retainedOrphanedAssetIds.reduce((sum, id) => sum + portableAssetByteSize(portableAssets.get(id)), 0);
    while (retainedOrphanedAssetIds.length > RETAINED_ORPHANED_ASSET_LIMIT || retainedBytes() > RETAINED_ORPHANED_ASSET_BYTE_LIMIT) {
        const evicted = retainedOrphanedAssetIds.shift();
        if (!evicted) break;
        if (!sceneRegistry.some((entry) => entry.assetId === evicted) && currentBgAsset?.id !== evicted) {
            portableAssets.delete(evicted);
        }
    }
}

function retainOrphanedAsset(assetId) {
    if (!assetId || !portableAssets.has(assetId)) return;
    unretainOrphanedAsset(assetId);
    retainedOrphanedAssetIds.push(assetId);
    pruneRetainedOrphanedAssets();
}


function normalizeBoneMapValue(map) {
    return window.Poser3DControlPasses?.normalizeBoneMap?.(map) || {};
}


function registryItemFromReference(reference) {
    if (reference && typeof reference === "object" && reference.root) return reference;
    return sceneRegistry.find((item) =>
        item.id === reference || item.name === reference || item.root?.name === reference || item.assetId === reference
    ) || null;
}

function refreshItemAssetReport(item) {
    if (!item?.root) return;
    if (window.Poser3DHumanoidRig) {
        item.humanoidRig = item.humanoidRig
            ? window.Poser3DHumanoidRig.remap(item.humanoidRig, item.boneMap || {})
            : window.Poser3DHumanoidRig.build(item.root, item.boneMap || {});
    }
    item.assetReport = inspectLoadedAsset(
        { animations: Array.isArray(item.animationClips) ? item.animationClips : [] },
        item.root,
        item.assetId,
        item.root.name || item.name,
        item.boneMap || {},
        item.sourceFileName || null,
        { objectKind: item.catalogKind || null }
    );
    window.dispatchEvent(new CustomEvent("poser3d:humanoid-rig-changed"));
}

window.Poser3DBoneMapping = {
    get(reference) {
        const item = registryItemFromReference(reference);
        return item?.boneMap ? { ...item.boneMap } : {};
    },
    set(reference, map) {
        const item = registryItemFromReference(reference);
        if (!item) return null;
        item.boneMap = normalizeBoneMapValue(map);
        refreshItemAssetReport(item);
        markSceneDirty();
        return { ...item.boneMap };
    },
    clear(reference) {
        return this.set(reference, {});
    }
};

// ============================================================
// MATERIAL PRESERVATION — original material references are snapshotted
// at import time. Clay mode is a reversible display mode, never an
// irreversible conversion of the imported asset.
// ============================================================
const materialToggle = document.getElementById("keep-materials-toggle");
let keepOriginalMaterials = true;
const neutralClayMaterials = new Map();

function materialList(material) {
    return Array.isArray(material) ? material.filter(Boolean) : (material ? [material] : []);
}

function snapshotMaterialValue(material) {
    return Array.isArray(material) ? material.slice() : (material || null);
}

function snapshotOriginalMaterial(mesh) {
    if (!mesh?.isMesh || mesh.userData.poser3dOriginalMaterial !== undefined) return;
    mesh.userData.poser3dOriginalMaterial = snapshotMaterialValue(mesh.material);
}

function getNeutralClayMaterial(useMorphNormals = false) {
    const key = useMorphNormals ? "morph-normals" : "positions";
    if (!neutralClayMaterials.has(key)) {
        const material = new THREE.MeshStandardMaterial({
            color: 0xbdbdbd,
            metalness: 0.0,
            roughness: 0.68,
            envMapIntensity: 0.35,
            side: THREE.DoubleSide
        });
        material.name = useMorphNormals ? "Poser3D neutral clay morph normals" : "Poser3D neutral clay";
        material.skinning = true;
        material.morphTargets = true;
        material.morphNormals = useMorphNormals;
        neutralClayMaterials.set(key, material);
    }
    return neutralClayMaterials.get(key);
}

function currentMaterialMode() {
    return keepOriginalMaterials ? "original" : "clay";
}

function clayMaterialValue(mesh) {
    const original = mesh.userData.poser3dOriginalMaterial;
    const count = Array.isArray(original) ? Math.max(original.length, 1) : (Array.isArray(mesh.material) ? Math.max(mesh.material.length, 1) : 1);
    const clay = getNeutralClayMaterial(Boolean(mesh.geometry?.morphAttributes?.normal?.length));
    return count > 1 ? Array.from({ length: count }, () => clay) : clay;
}

function applyMaterialModeToMesh(mesh, mode) {
    if (!mesh?.isMesh || mesh.userData?.poser3dEnvironment) return;
    snapshotOriginalMaterial(mesh);
    if (mode === "clay") {
        mesh.material = clayMaterialValue(mesh);
    } else if (mesh.userData.poser3dOriginalMaterial) {
        mesh.material = mesh.userData.poser3dOriginalMaterial;
    }
}

function applyMaterialModeToItem(item, mode) {
    item?.root?.traverse((child) => applyMaterialModeToMesh(child, mode));
}

function setMaterialMode(mode, options = {}) {
    window.Poser3DAutoRigInspect?.active?.() && window.Poser3DAutoRigInspect.disable();
    const normalized = mode === "clay" ? "clay" : "original";
    const changed = currentMaterialMode() !== normalized;
    keepOriginalMaterials = normalized === "original";
    if (materialToggle) materialToggle.checked = keepOriginalMaterials;
    sceneRegistry.forEach((item) => applyMaterialModeToItem(item, normalized));
    if (changed && options.silent !== true) markSceneDirty();
    return changed;
}

window.Poser3DMaterials = {
    mode: currentMaterialMode,
    setMode: setMaterialMode
};

function countMaterialTextures(material) {
    const textures = new Set();
    Object.values(material).forEach((value) => {
        if (value?.isTexture) textures.add(value.uuid);
    });
    return textures;
}

function importUnitScaleForModel(model, fileName) {
    if (modelExtension(fileName) !== "fbx") return 1;
    const unitScaleFactor = Number(model?.userData?.fbxUnitScaleFactor);
    const scale = (Number.isFinite(unitScaleFactor) && unitScaleFactor > 0 ? unitScaleFactor : 1) / 100;
    return Math.max(0.000001, scale);
}

function inspectLoadedAsset(gltf, root, assetId, storageName, boneMap = null, sourceFileName = null, analysisOptions = null) {
    let meshCount = 0;
    let skinnedMeshCount = 0;
    let boneCount = 0;
    const materials = new Map();
    const textures = new Set();
    root.traverse((object) => {
        if (object.isBone) boneCount += 1;
        if (object.isMesh) meshCount += 1;
        if (object.isSkinnedMesh) skinnedMeshCount += 1;
    });
    root.traverse((object) => {
        if (!object.isMesh) return;
        const reportMaterial = object.userData?.poser3dOriginalMaterial || object.material;
        materialList(reportMaterial).forEach((material) => {
            materials.set(material.uuid, material);
            countMaterialTextures(material).forEach((uuid) => textures.add(uuid));
        });
    });

    const asset = assetId ? portableAssets.get(assetId) : null;
    const fileName = asset?.file_name || sourceFileName || `${storageName}.glb`;
    const extension = fileName.includes(".") ? fileName.split(".").pop().toLowerCase() : "";
    const animations = Array.isArray(gltf?.animations) ? gltf.animations : [];
    const rigReport = window.Poser3DControlPasses?.inspectRig?.(root, boneMap) || {
        bone_count: boneCount,
        keypoint_status: boneCount ? "unknown" : "none",
        missing_joints: [],
        matched_core_joint_count: 0,
        core_joint_count: 0
    };
    const autoRigAnalysis = window.Poser3DAutoRigAnalysis?.inspect?.(root, { boneMap, rigReport, ...(analysisOptions || {}) }) || null;

    return {
        schema: "poser3d-asset-report/v1",
        source_file_name: fileName,
        format: extension || "glb",
        bone_count: boneCount,
        mesh_count: meshCount,
        skinned_mesh_count: skinnedMeshCount,
        vertex_count: autoRigAnalysis?.vertex_count || 0,
        triangle_count: autoRigAnalysis?.triangle_count || 0,
        connected_component_count: autoRigAnalysis?.connected_component_count,
        connected_component_count_exact: autoRigAnalysis?.connected_component_count_exact,
        rig_state: autoRigAnalysis?.rig_state || (boneCount > 0 && skinnedMeshCount > 0 ? "pre_skinned" : "unrigged_unknown"),
        rig_family: autoRigAnalysis?.rig_family || null,
        autorig_analysis: autoRigAnalysis || undefined,
        material_count: materials.size,
        texture_count: textures.size,
        animation_clip_count: animations.length,
        animation_clip_names: animations.map((clip) => clip.name || "unnamed").slice(0, 20),
        animation_clip_durations: animations.map((clip) => metadataNumber(clip.duration || 0, 3)).slice(0, 20),
        pre_skinned: boneCount > 0 && skinnedMeshCount > 0,
        preserved_materials: true,
        preserved_skin_weights: skinnedMeshCount > 0,
        preserved_animation_clips: true,
        ...portabilityReportFields(asset, fileName),
        keypoint_status: rigReport.keypoint_status,
        matched_core_joint_count: rigReport.matched_core_joint_count,
        core_joint_count: rigReport.core_joint_count,
        missing_joints: rigReport.missing_joints || [],
        missing_hand_keypoints: rigReport.missing_hand_keypoints || [],
        manual_bone_map_count: boneMap && typeof boneMap === "object" ? Object.keys(boneMap).length : 0,
        coordinate_scale_applied: metadataNumber(root?.userData?.poser3dImportUnitScale || 1, 6),
        source_unit_scale_factor: extension === "fbx" ? metadataNumber(gltf?.scene?.userData?.fbxUnitScaleFactor || 1, 6) : null
    };
}


if (materialToggle) {
    materialToggle.addEventListener("change", () => {
        const mode = materialToggle.checked ? "original" : "clay";
        setMaterialMode(mode);
        showStatus(mode === "original" ? "Original skins/materials restored" : "Neutral clay display enabled");
    });
}

// PORTABLE WORKFLOW ASSETS — binary data is embedded only in the
// serialized workflow state, never in backend execution outputs.
// ============================================================
function portabilityReportFields(asset, fileName) {
    const extension = String(fileName || "").includes(".") ? String(fileName).split(".").pop().toLowerCase() : "";
    const externalDependencies = Array.isArray(asset?.external_dependencies) ? asset.external_dependencies : [];
    const externalWarning = externalDependencies.length
        ? `External .gltf dependency detected (${externalDependencies.length} reference(s)); workflow portability requires packed .glb or otherwise embedded assets.`
        : (extension === "gltf" ? "External .gltf resources may not be portable; prefer packed .glb." : "");
    return {
        portable: asset ? (asset.portable === true && externalDependencies.length === 0) : true,
        portability_warning: asset?.omitted_reason || externalWarning,
        external_dependency_count: externalDependencies.length,
        external_dependencies: externalDependencies.slice(0, 10)
    };
}

function refreshAssetReportPortability(asset) {
    if (!asset?.id) return;
    sceneRegistry.forEach((item) => {
        if (item.assetId !== asset.id || !item.assetReport) return;
        Object.assign(item.assetReport, portabilityReportFields(asset, item.assetReport.source_file_name));
    });
}

function modelMimeType(file) {
    if (file.type) return file.type;
    const extension = modelExtension(file.name);
    if (extension === "glb") return "model/gltf-binary";
    if (extension === "gltf") return "model/gltf+json";
    if (extension === "obj") return "text/plain";
    return "application/octet-stream";
}

function registerPortableAsset(file, name, kind) {
    const asset = {
        id: `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        kind,
        name,
        file_name: file.name || name,
        mime_type: kind === "model" ? modelMimeType(file) : (file.type || "application/octet-stream"),
        size: file.size || 0,
        portable: false,
        omitted_reason: "",
        data_url: ""
    };
    portableAssets.set(asset.id, asset);

    if (asset.size > PORTABLE_ASSET_FILE_LIMIT) {
        asset.omitted_reason = `File exceeds the ${Math.round(PORTABLE_ASSET_FILE_LIMIT / 1024 / 1024)} MiB per-asset workflow embedding limit.`;
    } else {
        const reader = new FileReader();
        reader.onload = (event) => {
            asset.data_url = String(event.target?.result || "");
            asset.portable = Boolean(asset.data_url);
            if (!asset.portable) asset.omitted_reason = "File could not be encoded for workflow embedding.";
            refreshAssetReportPortability(asset);
            markSceneDirty();
        };
        reader.onerror = () => {
            asset.omitted_reason = "File could not be read for workflow embedding.";
            refreshAssetReportPortability(asset);
        };
        reader.readAsDataURL(file);
    }
    return asset;
}

function clonePortableAsset(asset, includeData, totalState) {
    const clone = {
        id: asset.id,
        kind: asset.kind,
        name: asset.name,
        file_name: asset.file_name,
        mime_type: asset.mime_type,
        size: asset.size,
        portable: false,
        omitted_reason: asset.omitted_reason || "Asset data is still being encoded.",
        external_dependencies: Array.isArray(asset.external_dependencies) ? asset.external_dependencies.slice(0, 50) : []
    };
    if (isSafeLocalAssetUrl(asset.source_url)) {
        clone.source_url = asset.source_url;
    }
    if (includeData && asset.data_url && totalState.bytes + asset.size <= PORTABLE_ASSET_TOTAL_LIMIT) {
        clone.portable = true;
        clone.omitted_reason = "";
        clone.data_url = asset.data_url;
        totalState.bytes += asset.size;
    } else if (asset.data_url) {
        clone.omitted_reason = `Workflow embedding total exceeds the ${Math.round(PORTABLE_ASSET_TOTAL_LIMIT / 1024 / 1024)} MiB limit.`;
    }
    return clone;
}

function portableAssetsMetadata() {
    const usedIds = new Set(sceneRegistry.map((item) => item.assetId).filter(Boolean));
    if (currentBgAsset?.id) usedIds.add(currentBgAsset.id);
    const totalState = { bytes: 0 };
    const assets = {};
    for (const id of usedIds) {
        const asset = portableAssets.get(id) || (id === currentBgAsset?.id ? currentBgAsset : null);
        if (asset) assets[id] = clonePortableAsset(asset, true, totalState);
    }
    return assets;
}


const pendingAssetLoads = new Set();
const assetRestoreWarnings = new Set();
const assetRestoreIssues = [];
const assetRestorePanel = document.getElementById("asset-restore-panel");
const assetRestoreList = document.getElementById("asset-restore-list");
let restoredBackgroundKey = "";

function renderAssetRestoreIssues() {
    if (!assetRestorePanel || !assetRestoreList) return;
    assetRestorePanel.hidden = assetRestoreIssues.length === 0;
    assetRestoreList.replaceChildren();
    assetRestoreIssues.forEach((issue) => {
        const li = document.createElement("li");
        li.textContent = issue.message;
        assetRestoreList.appendChild(li);
    });
}

function recordAssetRestoreIssue(key, message, details = {}) {
    const existing = assetRestoreIssues.find((issue) => issue.key === key);
    if (existing) existing.message = message;
    else assetRestoreIssues.push({ key, message, ...details });
    while (assetRestoreIssues.length > 12) assetRestoreIssues.shift();
    renderAssetRestoreIssues();
}

function clearAssetRestoreIssue(key) {
    const index = assetRestoreIssues.findIndex((issue) => issue.key === key);
    if (index === -1) return;
    assetRestoreIssues.splice(index, 1);
    renderAssetRestoreIssues();
}

function warnAssetRestoreOnce(key, message, details = {}) {
    recordAssetRestoreIssue(key, message, details);
    if (assetRestoreWarnings.has(key)) return;
    assetRestoreWarnings.add(key);
    console.warn(message);
    if (typeof showStatus === "function") showStatus(message, "error");
}

