// ============================================================
// RENDERER + SCENE + CAMERA
// ============================================================
const scene = new THREE.Scene();
const SCENE_BG_SOLID = new THREE.Color(0x131316); // original solid color
scene.background = SCENE_BG_SOLID;

const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(-2, 3, 9);
camera.lookAt(0, 1.5, 0);

// Output framing is captured from a separate render camera. It follows the
// editor while unlocked, then freezes when locked so inspection/navigation
// cannot accidentally change the control passes sent to ComfyUI.
const renderCamera = camera.clone();
let renderCameraLocked = false;
const renderCameraHelper = new THREE.CameraHelper(renderCamera);
renderCameraHelper.visible = false;
renderCameraHelper.userData.poser3dEnvironment = true;
renderCameraHelper.name = "__Poser3DRenderCameraHelper__";
scene.add(renderCameraHelper);

function syncRenderCameraFromEditor() {
    renderCamera.position.copy(camera.position);
    renderCamera.quaternion.copy(camera.quaternion);
    renderCamera.up.copy(camera.up);
    renderCamera.fov = camera.fov;
    renderCamera.aspect = camera.aspect;
    renderCamera.near = camera.near;
    renderCamera.far = camera.far;
    renderCamera.updateProjectionMatrix();
    renderCamera.updateMatrixWorld(true);
}

function syncRenderCameraState() {
    if (!renderCameraLocked) syncRenderCameraFromEditor();
    renderCameraHelper.visible = renderCameraLocked;
    if (renderCameraLocked) renderCameraHelper.update();
}

function setRenderCameraLocked(locked, options = {}) {
    const next = locked === true;
    if (next && !renderCameraLocked) syncRenderCameraFromEditor();
    renderCameraLocked = next;
    syncRenderCameraState();
    const button = document.getElementById("btn-render-camera-lock");
    if (button) {
        button.textContent = next ? "Render cam: locked" : "Render cam: free";
        button.classList.toggle("dock-btn--active", next);
    }
    if (options.markDirty !== false && typeof markSceneDirty === "function") markSceneDirty();
    if (options.announce !== false && typeof showStatus === "function") showStatus(next ? "Render camera locked" : "Render camera follows editor");
    return renderCameraLocked;
}

function exactVectorState(vector) {
    return [vector.x, vector.y, vector.z];
}

function exactQuaternionState(quaternion) {
    return [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
}

function renderCameraState() {
    return {
        locked: renderCameraLocked,
        position: exactVectorState(renderCamera.position),
        quaternion: exactQuaternionState(renderCamera.quaternion),
        fov: renderCamera.fov,
        aspect: renderCamera.aspect
    };
}

function captureRenderControlBundle(options = {}) {
    syncRenderCameraState();
    return window.Poser3DControlPasses?.capture({
        scene,
        camera: renderCamera,
        renderer,
        registry: sceneRegistry,
        width: options.width || targetWidth,
        height: options.height || targetHeight
    }) || null;
}

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputEncoding = THREE.sRGBEncoding;
document.body.appendChild(renderer.domElement);

// ============================================================
// LIGHTING
// ============================================================
const ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(4, 10, 6);
dirLight.castShadow = true;
dirLight.shadow.mapSize.width = 2048;
dirLight.shadow.mapSize.height = 2048;
dirLight.shadow.bias = -0.001;
scene.add(dirLight);

const fillLight = new THREE.DirectionalLight(0x90b0ff, 0.3);
fillLight.position.set(-4, 3, -4);
scene.add(fillLight);

// Apply saved light preference
const savedLight = localStorage.getItem("poser3d_light");
if (savedLight !== null) {
    const lv = parseFloat(savedLight);
    dirLight.intensity = lv;
    ambientLight.intensity = lv * 0.5;
}

// ============================================================
// ENVIRONMENT GEOMETRY
// ============================================================
const gridHelper = new THREE.GridHelper(20, 20, 0x333333, 0x1a1a1a);
gridHelper.position.y = -0.01;
gridHelper.userData.poser3dEnvironment = true;
scene.add(gridHelper);

const planeGeo = new THREE.PlaneGeometry(20, 20);
const planeMat = new THREE.MeshStandardMaterial({ color: 0x131316, roughness: 1 });
const plane = new THREE.Mesh(planeGeo, planeMat);
plane.rotation.x = -Math.PI / 2;
plane.receiveShadow = true;
plane.userData.poser3dEnvironment = true;
scene.add(plane);

// ============================================================
// ORBIT CONTROLS
// ============================================================
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.PAN
};

// ============================================================
// PLAN VIEW — simplified top-down layout mode with grid snapping
// ============================================================
const PLAN_GRID_STEP = 0.5;
const planViewToggle = document.getElementById("plan-view-toggle");
const gridSnapToggle = document.getElementById("grid-snap-toggle");
const planLabelsEl = document.getElementById("scene-plan-labels");
const planLabelElements = new Map();
const planLabelWorldPosition = new THREE.Vector3();
let planViewEnabled = false;
let gridSnapEnabled = gridSnapToggle ? gridSnapToggle.checked : true;
let savedPlanCameraState = null;

function capturePlanCameraState() {
    return {
        position: camera.position.clone(),
        target: controls.target.clone(),
        up: camera.up.clone(),
        enableRotate: controls.enableRotate,
        enablePan: controls.enablePan,
        enableZoom: controls.enableZoom
    };
}

function restorePlanCameraState(state) {
    if (!state) return;
    camera.up.copy(state.up);
    camera.position.copy(state.position);
    controls.target.copy(state.target);
    camera.lookAt(controls.target);
    controls.enableRotate = state.enableRotate;
    controls.enablePan = state.enablePan;
    controls.enableZoom = state.enableZoom;
    controls.update();
}

function setPlanViewEnabled(enabled, options = {}) {
    const next = enabled === true;
    if (next === planViewEnabled) {
        if (planViewToggle) planViewToggle.checked = next;
        return false;
    }
    planViewEnabled = next;
    if (planViewToggle) planViewToggle.checked = next;

    if (next) {
        savedPlanCameraState = capturePlanCameraState();
        const focus = controls.target.clone();
        focus.y = 0;
        controls.target.copy(focus);
        camera.up.set(0, 0, -1);
        camera.position.set(focus.x, focus.y + 12, focus.z);
        camera.lookAt(controls.target);
        controls.enableRotate = false;
        controls.enablePan = true;
        controls.enableZoom = true;
        controls.update();
    } else {
        restorePlanCameraState(savedPlanCameraState);
        savedPlanCameraState = null;
    }

    updatePlanLabels();
    if (options.markDirty !== false) markSceneDirty();
    if (options.announce !== false) showStatus(next ? "Plan view enabled" : "Perspective view restored");
    return true;
}

function updatePlanLabels() {
    if (!planLabelsEl) return;
    planLabelsEl.hidden = !planViewEnabled;
    if (!planViewEnabled) {
        planLabelElements.forEach((label) => label.remove());
        planLabelElements.clear();
        return;
    }

    const rect = renderer.domElement.getBoundingClientRect();
    const visibleIds = new Set();
    sceneRegistry.forEach((item) => {
        if (!item?.root || item.root.visible === false) return;
        const id = String(item.id);
        visibleIds.add(id);
        let label = planLabelElements.get(id);
        if (!label) {
            label = document.createElement("div");
            label.className = "scene-plan-label";
            planLabelElements.set(id, label);
            planLabelsEl.appendChild(label);
        }
        label.textContent = item.name;
        item.root.getWorldPosition(planLabelWorldPosition);
        planLabelWorldPosition.project(camera);
        const outside = planLabelWorldPosition.z < -1 || planLabelWorldPosition.z > 1;
        const x = rect.left + (planLabelWorldPosition.x + 1) * rect.width / 2;
        const y = rect.top + (1 - planLabelWorldPosition.y) * rect.height / 2;
        label.style.display = outside ? "none" : "";
        label.style.left = `${x}px`;
        label.style.top = `${y}px`;
    });

    [...planLabelElements.entries()].forEach(([id, label]) => {
        if (!visibleIds.has(id)) {
            label.remove();
            planLabelElements.delete(id);
        }
    });
}

if (planViewToggle) {
    planViewToggle.addEventListener("change", () => setPlanViewEnabled(planViewToggle.checked));
}
if (gridSnapToggle) {
    gridSnapToggle.addEventListener("change", () => {
        gridSnapEnabled = gridSnapToggle.checked;
        markSceneDirty();
    });
}

window.Poser3DPlanView = {
    setEnabled: setPlanViewEnabled,
    isEnabled: () => planViewEnabled,
    gridStep: () => PLAN_GRID_STEP,
    refreshLabels: updatePlanLabels
};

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

// ============================================================
// SCENE OBJECT REGISTRY — each entry: { id, name, root }
// ============================================================
const sceneRegistry = [];
let activeItem = null;   // registry object that is selected

function setActiveItem(item) {
    if (activeItem === item) return;
    activeItem = item;
    if (item?.isPoserCharacter) {
        currentBodyKey = item.bodyVariant || currentBodyKey;
        const selector = document.getElementById('body-selector');
        if (selector && item.bodyVariant) selector.value = item.bodyVariant;
    }
    updateFacingControls();
    syncSceneGraphSelection();
    window.dispatchEvent(new CustomEvent("poser3d:active-item-changed"));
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

function portableAssetByteSize(asset) {
    if (!asset) return 0;
    if (Number.isFinite(asset.size)) return asset.size;
    return typeof asset.data_url === "string" ? Math.floor(asset.data_url.length * 0.75) : 0;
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

// ============================================================
// SCENE GRAPH UI
// ============================================================
const sceneListEl = document.getElementById("scene-list");
const selectedObjectNameEl = document.getElementById("selected-object-name");
const objectFacingValueEl = document.getElementById("object-facing-value");
const objectFacingSlider = document.getElementById("object-facing-slider");
const facingPresetButtons = Array.from(document.querySelectorAll(".facing-presets button[data-facing]"));
const objectLockToggle = document.getElementById("object-lock-toggle");
const objectTagInput = document.getElementById("object-tag-input");
const objectRoleInput = document.getElementById("object-role-input");
const objectDescriptionInput = document.getElementById("object-description-input");

function syncSceneGraphSelection() {
    if (!sceneListEl) return;
    sceneListEl.querySelectorAll(".scene-item").forEach((element) => {
        element.classList.toggle("active", Boolean(activeItem) && element.dataset.id === String(activeItem.id));
    });
}

function normalizeYawDegrees(degrees) {
    let normalized = ((Number(degrees) + 180) % 360 + 360) % 360 - 180;
    if (normalized === -180) normalized = 180;
    return Math.round(normalized);
}

function objectYawDegrees(item) {
    if (!item?.root) return 0;
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(item.root.quaternion);
    return normalizeYawDegrees(THREE.MathUtils.radToDeg(Math.atan2(forward.x, forward.z)));
}

function facingLabel(degrees) {
    const magnitude = Math.abs(normalizeYawDegrees(degrees));
    if (magnitude <= 15) return "front view";
    if (magnitude <= 67) return "three-quarter view";
    if (magnitude <= 112) return "side view";
    if (magnitude <= 157) return "rear three-quarter view";
    return "back view";
}

function objectSemanticTag(item) {
    const custom = typeof item?.semanticTag === "string" ? item.semanticTag.trim() : "";
    return custom || (item?.isPoserCharacter ? "character" : "object");
}

function cleanObjectText(value, limit = 160) {
    return String(value || "").trim().slice(0, limit);
}

function updateObjectMetadataControls() {
    const controls = [objectLockToggle, objectTagInput, objectRoleInput, objectDescriptionInput].filter(Boolean);
    if (!controls.length) return;
    const hasTarget = Boolean(activeItem?.root);
    controls.forEach((control) => { control.disabled = !hasTarget; });
    if (objectLockToggle) objectLockToggle.checked = activeItem?.locked === true;
    if (objectTagInput) {
        objectTagInput.value = activeItem?.semanticTag || "";
        objectTagInput.placeholder = activeItem?.isPoserCharacter ? "character" : "object";
    }
    if (objectRoleInput) objectRoleInput.value = activeItem?.role || "";
    if (objectDescriptionInput) objectDescriptionInput.value = activeItem?.description || "";
}

function updateFacingControls() {
    if (!selectedObjectNameEl || !objectFacingValueEl || !objectFacingSlider) return;
    const hasTarget = Boolean(activeItem?.root);
    const transformLocked = activeItem?.locked === true;
    selectedObjectNameEl.textContent = activeItem ? activeItem.name : "No object selected";
    selectedObjectNameEl.title = hasTarget ? (transformLocked ? "Object is locked; unlock it to control facing" : "Whole-object facing control") : "Select an object to control facing";
    objectFacingSlider.disabled = !hasTarget || transformLocked;
    facingPresetButtons.forEach((button) => { button.disabled = !hasTarget || transformLocked; });
    const yaw = hasTarget ? objectYawDegrees(activeItem) : 0;
    objectFacingSlider.value = String(yaw);
    objectFacingValueEl.textContent = `${yaw}°`;
    updateObjectMetadataControls();
}

function setObjectFacing(item, degrees, options = {}) {
    if (!item?.root) return false;
    if (item.locked === true) {
        if (options.announce !== false) showStatus(`${item.name} is locked`, "error");
        return false;
    }
    const yaw = normalizeYawDegrees(degrees);
    const euler = new THREE.Euler().setFromQuaternion(item.root.quaternion, "YXZ");
    euler.y = THREE.MathUtils.degToRad(yaw);
    item.root.quaternion.setFromEuler(euler);
    item.root.updateMatrixWorld(true);
    updateFacingControls();
    markSceneDirty();
    window.dispatchEvent(new CustomEvent("poser3d:object-transform-changed"));
    if (options.announce !== false) showStatus(`${item.name} facing ${yaw}°`);
    return true;
}

if (objectFacingSlider) {
    objectFacingSlider.addEventListener("input", () => {
        setObjectFacing(activeItem, Number(objectFacingSlider.value), { announce: false });
    });
    objectFacingSlider.addEventListener("change", () => {
        if (activeItem?.root) showStatus(`${activeItem.name} facing ${objectYawDegrees(activeItem)}°`);
    });
}

facingPresetButtons.forEach((button) => {
    button.addEventListener("click", () => {
        setObjectFacing(activeItem, Number(button.dataset.facing));
    });
});

window.addEventListener("poser3d:object-transform-changed", updateFacingControls);
window.addEventListener("poser3d:object-lock-changed", updateFacingControls);
window.Poser3DFacing = {
    refresh: updateFacingControls,
    setFacing: setObjectFacing,
    yawDegrees: objectYawDegrees,
    label: facingLabel
};

if (objectLockToggle) {
    objectLockToggle.addEventListener("change", () => {
        setObjectLocked(activeItem, objectLockToggle.checked);
    });
}
if (objectTagInput) {
    objectTagInput.addEventListener("input", () => setObjectMetadataField(activeItem, "semanticTag", objectTagInput.value));
}
if (objectRoleInput) {
    objectRoleInput.addEventListener("input", () => setObjectMetadataField(activeItem, "role", objectRoleInput.value));
}
if (objectDescriptionInput) {
    objectDescriptionInput.addEventListener("input", () => setObjectMetadataField(activeItem, "description", objectDescriptionInput.value));
}

window.Poser3DObjects = {
    setLocked: setObjectLocked,
    setMetadataField: setObjectMetadataField,
    semanticTag: objectSemanticTag,
    isLocked: (item) => item?.locked === true
};

function refreshSceneGraph() {
    sceneListEl.innerHTML = "";
    populateConstraintObjectOptions();

    if (sceneRegistry.length === 0) {
        sceneListEl.innerHTML = '<li class="scene-empty">No objects in the scene.</li>';
        updateFacingControls();
        return;
    }

    sceneRegistry.forEach((item) => {
        const li = document.createElement("li");
        li.className = "scene-item" + (item === activeItem ? " active" : "") + (item.locked === true ? " locked" : "");
        li.dataset.id = item.id;

        const icon = document.createElement("span");
        icon.className = "scene-item-icon";
        icon.textContent = "◈";
        const nameEl = document.createElement("span");
        nameEl.className = "scene-item-name";
        nameEl.title = item.name;
        nameEl.textContent = item.name;
        const removeBtn = document.createElement("button");
        removeBtn.className = "scene-item-remove";
        removeBtn.title = "Remove from scene";
        removeBtn.textContent = "✕";
        li.append(icon, nameEl, removeBtn);

        // Select object: clicking an item enables dragging that object
        li.addEventListener("click", (e) => {
            if (e.target.classList.contains("scene-item-remove")) return;
            setActiveItem(item);
            refreshSceneGraph();
            showStatus(`Selected: ${item.name}`);
        });

        // Remove an individual object
        li.querySelector(".scene-item-remove").addEventListener("click", () => {
            removeRegistryItem(item);
            if (item.isPoserCharacter) setDesiredCharacterCount(builtInCharacters().length);
            refreshSceneGraph();
            markSceneDirty();
            showStatus(`${item.name} removed from the scene`);
        });

        sceneListEl.appendChild(li);
    });
    populateConstraintObjectOptions();
    updateFacingControls();
}

function objectIdBase(name) {
    const base = String(name || "object").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return base || "object";
}

function objectIdInUse(id, exceptItem = null) {
    return sceneRegistry.some((item) => item !== exceptItem && String(item.id) === String(id));
}

function allocateObjectId(name) {
    const base = objectIdBase(name);
    let id = base;
    let suffix = 2;
    while (objectIdInUse(id)) {
        id = `${base}-${suffix}`;
        suffix += 1;
    }
    return id;
}

function adoptObjectId(item, objectId) {
    const wanted = String(objectId || "").trim().slice(0, 120);
    if (!item || !wanted || objectIdInUse(wanted, item)) return false;
    item.id = wanted;
    return true;
}

function registerObject(root, name, assetId = null) {
    const item = {
        id: allocateObjectId(name),
        name,
        root,
        assetId,
        boneMap: {},
        semanticTag: "",
        role: "",
        description: "",
        locked: false
    };
    sceneRegistry.push(item);
    if (assetId) unretainOrphanedAsset(assetId);
    setActiveItem(item); // auto-select the newly loaded object
    refreshSceneGraph();
    return item;
}

function setObjectLocked(item, locked, options = {}) {
    if (!item?.root) return false;
    item.locked = locked === true;
    refreshSceneGraph();
    if (options.markDirty !== false) markSceneDirty();
    window.dispatchEvent(new CustomEvent("poser3d:object-lock-changed"));
    if (options.announce !== false) showStatus(item.locked ? `${item.name} locked` : `${item.name} unlocked`);
    return true;
}

function setObjectMetadataField(item, field, value) {
    if (!item?.root || !["semanticTag", "role", "description"].includes(field)) return false;
    item[field] = cleanObjectText(value, field === "description" ? 240 : 80);
    markSceneDirty();
    return true;
}

function normalizeBoneMapValue(map) {
    return window.Poser3DControlPasses?.normalizeBoneMap?.(map) || {};
}

// ============================================================
// SIMPLE PRIMITIVES — layout blockers and occlusion placeholders
// ============================================================
const primitiveTypeSelect = document.getElementById("primitive-type");
const btnAddPrimitive = document.getElementById("btn-add-primitive");
const PRIMITIVE_TYPES = new Set(["box", "sphere", "cylinder", "plane"]);

function createPrimitiveMesh(kind) {
    let geometry;
    const material = new THREE.MeshStandardMaterial({
        color: 0x8d99ae,
        roughness: 0.82,
        metalness: 0.0,
        side: kind === "plane" ? THREE.DoubleSide : THREE.FrontSide
    });
    if (kind === "sphere") geometry = new THREE.SphereGeometry(0.5, 32, 16);
    else if (kind === "cylinder") geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
    else if (kind === "plane") geometry = new THREE.PlaneGeometry(1, 1);
    else geometry = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (kind === "plane") {
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.01;
    } else {
        mesh.position.y = 0.5;
    }
    return mesh;
}

function primitiveDisplayName(kind) {
    return `${kind.charAt(0).toUpperCase()}${kind.slice(1)} primitive`;
}

function addPrimitive(kind, options = {}) {
    if (!PRIMITIVE_TYPES.has(kind)) return null;
    const root = new THREE.Group();
    root.name = primitiveDisplayName(kind);
    root.userData.poser3dPrimitive = kind;
    root.add(createPrimitiveMesh(kind));

    const existingCount = sceneRegistry.filter((item) => item.primitiveType).length;
    root.position.set(((existingCount % 4) - 1.5) * 1.25, 0, -1.5 - Math.floor(existingCount / 4) * 1.25);
    scene.add(root);
    const item = registerObject(root, primitiveDisplayName(kind), null);
    item.primitiveType = kind;
    item.role = item.role || "layout primitive";
    if (arrayIsVector(options.position)) item.root.position.fromArray(options.position.slice(0, 3));
    if (options.objectId) adoptObjectId(item, options.objectId);
    if (options.markDirty !== false) markSceneDirty();
    if (options.announce !== false) showStatus(`${primitiveDisplayName(kind)} added`);
    return item;
}

if (btnAddPrimitive && primitiveTypeSelect) {
    btnAddPrimitive.addEventListener("click", () => addPrimitive(primitiveTypeSelect.value));
}

window.Poser3DPrimitives = {
    add: addPrimitive,
    types: () => [...PRIMITIVE_TYPES]
};

function registryItemFromReference(reference) {
    if (reference && typeof reference === "object" && reference.root) return reference;
    return sceneRegistry.find((item) =>
        item.id === reference || item.name === reference || item.root?.name === reference || item.assetId === reference
    ) || null;
}

function refreshItemAssetReport(item) {
    if (!item?.root) return;
    item.assetReport = inspectLoadedAsset(
        { animations: Array.isArray(item.animationClips) ? item.animationClips : [] },
        item.root,
        item.assetId,
        item.root.name || item.name,
        item.boneMap || {},
        item.sourceFileName || null
    );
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
let neutralClayMaterial = null;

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

function getNeutralClayMaterial() {
    if (!neutralClayMaterial) {
        neutralClayMaterial = new THREE.MeshStandardMaterial({
            color: 0xbdbdbd,
            metalness: 0.0,
            roughness: 0.68,
            envMapIntensity: 0.35,
            side: THREE.DoubleSide
        });
        neutralClayMaterial.name = "Poser3D neutral clay";
        neutralClayMaterial.skinning = true;
    }
    return neutralClayMaterial;
}

function currentMaterialMode() {
    return keepOriginalMaterials ? "original" : "clay";
}

function clayMaterialValue(mesh) {
    const original = mesh.userData.poser3dOriginalMaterial;
    const count = Array.isArray(original) ? Math.max(original.length, 1) : (Array.isArray(mesh.material) ? Math.max(mesh.material.length, 1) : 1);
    const clay = getNeutralClayMaterial();
    return count > 1 ? Array.from({ length: count }, () => clay) : clay;
}

function applyMaterialModeToMesh(mesh, mode) {
    if (!mesh?.isMesh) return;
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

function inspectLoadedAsset(gltf, root, assetId, storageName, boneMap = null, sourceFileName = null) {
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

    return {
        schema: "poser3d-asset-report/v1",
        source_file_name: fileName,
        format: extension || "glb",
        bone_count: boneCount,
        mesh_count: meshCount,
        skinned_mesh_count: skinnedMeshCount,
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

// ============================================================
// INSERT GLTF INTO SCENE
// ============================================================
function insertGLTFIntoScene(gltf, modelName = "Model", isFallback = false, storageName = modelName, assetId = null, sourceFileName = null) {
    const model = gltf.scene;

    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());

    model.traverse((child) => {
        if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            snapshotOriginalMaterial(child);
        }
    });

    const importUnitScale = importUnitScaleForModel(model, sourceFileName);
    const alignmentGroup = new THREE.Group();
    alignmentGroup.name = `${storageName}_import_alignment`;
    alignmentGroup.userData.poser3dImportAlignment = true;
    alignmentGroup.position.copy(center).multiplyScalar(importUnitScale).negate();

    const unitScaleGroup = new THREE.Group();
    unitScaleGroup.name = `${storageName}_unit_scale`;
    unitScaleGroup.userData.poser3dUnitScale = importUnitScale;
    unitScaleGroup.scale.setScalar(importUnitScale);
    unitScaleGroup.add(model);
    alignmentGroup.add(unitScaleGroup);

    const rootGroup = new THREE.Group();
    rootGroup.name = storageName;
    rootGroup.userData.poser3dImportUnitScale = importUnitScale;
    rootGroup.add(alignmentGroup);

    const size = box.getSize(new THREE.Vector3()).multiplyScalar(importUnitScale);
    rootGroup.position.set(0, size.y / 2, 0);

    scene.add(rootGroup);
    const item = registerObject(rootGroup, modelName, assetId);
    item.baseHalfHeight = size.y / 2;
    item.animationClips = Array.isArray(gltf?.animations) ? gltf.animations.slice() : [];
    item.boneMap = item.boneMap || {};
    item.sourceFileName = sourceFileName;
    item.assetReport = inspectLoadedAsset(gltf, rootGroup, assetId, storageName, item.boneMap, sourceFileName);
    applyMaterialModeToItem(item, currentMaterialMode());

    if (!isFallback) showStatus(`${modelName} loaded!`);
    markSceneDirty();
    return item;
}

// ============================================================
// BODY VARIANTS — bundled male/female mannequins sharing one rig
// ============================================================
const BODY_VARIANTS = {
    female:            { url: '/poser3d_assets/characters/body_female.glb',            label: 'Female' },
    male:              { url: '/poser3d_assets/characters/body_male.glb',              label: 'Male' },
    female_realistic:  { url: '/poser3d_assets/characters/body_female_realistic.glb',  label: 'Female realistic' },
    male_realistic:    { url: '/poser3d_assets/characters/body_male_realistic.glb',    label: 'Male realistic' },
    child:             { url: '/poser3d_assets/characters/body_child.glb',             label: 'Child adjustable', defaultScale: 0.82, minScale: 0.70, maxScale: 1.10 },
};
const MAX_BUILTIN_CHARACTERS = 4;
let currentBodyKey = 'female';
let bodyItem = null;
let bodyLoadsPending = 0;
let desiredBuiltInCharacterCount = 1;
let nextCharacterLoadToken = 1;
let bonePoseMutationSerial = 0;
const characterLoadState = new Map();

window.addEventListener("poser3d:bone-pose-changed", () => {
    bonePoseMutationSerial += 1;
});

const bodySelector = document.getElementById('body-selector');
const characterCountSelector = document.getElementById('character-count');
const childSizeGroup = document.getElementById('child-size-group');
const childSizeSlider = document.getElementById('child-size');
const childSizeValue = document.getElementById('child-size-value');

function childSizeTarget() {
    return activeItem?.isPoserCharacter && activeItem.bodyVariant === 'child' ? activeItem : null;
}

function updateChildSizeControls() {
    if (!childSizeGroup || !childSizeSlider || !childSizeValue) return;
    const target = childSizeTarget();
    childSizeGroup.hidden = !target;
    if (!target) return;
    const percent = Math.round((target.root.scale.y || 1) * 100);
    childSizeSlider.value = String(percent);
    childSizeValue.textContent = `${percent}%`;
}

function setCharacterUniformScale(item, scale, options = {}) {
    if (!item?.root || !Number.isFinite(scale) || scale <= 0) return false;
    if (item.locked === true) {
        if (options.announce) showStatus(`${item.name} is locked`, "error");
        return false;
    }
    const variant = BODY_VARIANTS[item.bodyVariant] || {};
    const clamped = Math.max(variant.minScale || 0.25, Math.min(variant.maxScale || 2.0, scale));
    const baseHalfHeight = item.baseHalfHeight || 0.875;
    const bottomY = item.root.position.y - baseHalfHeight * (item.root.scale.y || 1);
    item.root.scale.setScalar(clamped);
    item.root.position.y = bottomY + baseHalfHeight * clamped;
    item.root.updateMatrixWorld(true);
    updateChildSizeControls();
    markSceneDirty();
    window.dispatchEvent(new CustomEvent("poser3d:object-transform-changed"));
    if (options.announce) showStatus(`${item.name} size ${Math.round(clamped * 100)}%`);
    return true;
}

function builtInCharacters() {
    return sceneRegistry
        .filter((item) => item.isPoserCharacter)
        .sort((a, b) => (a.characterIndex || 0) - (b.characterIndex || 0));
}

function characterRootName(index) {
    return index === 1 ? 'BodyMannequin' : `BodyMannequin${index}`;
}

function characterDisplayName(key, index) {
    const label = BODY_VARIANTS[key]?.label || key;
    return `${label} mannequin${index > 1 ? ' ' + index : ''}`;
}

function setDesiredCharacterCount(count) {
    desiredBuiltInCharacterCount = Math.max(0, Math.min(MAX_BUILTIN_CHARACTERS, Math.round(count)));
    if (characterCountSelector) characterCountSelector.value = String(desiredBuiltInCharacterCount);
}

function pendingCharacterIndexes() {
    return new Set([...characterLoadState.entries()]
        .filter(([, state]) => state.countWhilePending)
        .map(([index]) => index));
}

function firstAvailableCharacterIndex() {
    const used = new Set(builtInCharacters().map((item) => item.characterIndex));
    pendingCharacterIndexes().forEach((index) => used.add(index));
    for (let index = 1; index <= MAX_BUILTIN_CHARACTERS; index++) {
        if (!used.has(index)) return index;
    }
    return null;
}

function captureBonePose(root) {
    const bones = [];
    root.traverse((object) => {
        if (!object.isBone) return;
        bones.push({
            name: object.name || object.uuid,
            parent: object.parent && object.parent.isBone ? (object.parent.name || object.parent.uuid) : null,
            position: vectorMetadata(object.position),
            quaternion: quaternionMetadata(object.quaternion),
            scale: vectorMetadata(object.scale)
        });
    });
    return bones;
}

function applyBonePose(root, bones) {
    if (!root || !Array.isArray(bones)) return 0;
    const byName = new Map();
    root.traverse((object) => {
        if (object.isBone) byName.set(object.name || object.uuid, object);
    });
    let applied = 0;
    bones.forEach((data) => {
        const bone = byName.get(data.name);
        if (!bone) return;
        if (arrayIsVector(data.position)) bone.position.fromArray(data.position.slice(0, 3));
        if (arrayIsVector(data.quaternion, 4)) bone.quaternion.fromArray(data.quaternion.slice(0, 4));
        if (arrayIsVector(data.scale)) bone.scale.fromArray(data.scale.slice(0, 3));
        applied += 1;
    });
    if (applied) root.updateMatrixWorld(true);
    return applied;
}

function loadBodyVariant(key, pose, options = {}) {
    const resetCamera = options.resetCamera !== false;
    const characterIndex = Number.isFinite(options.characterIndex) ? options.characterIndex : 1;
    const countWhilePending = options.countWhilePending !== false;
    const variant = BODY_VARIANTS[key];
    if (!variant || characterIndex < 1 || characterIndex > MAX_BUILTIN_CHARACTERS) return null;

    const pending = characterLoadState.get(characterIndex);
    if (pending && pending.variant === key) return null;

    const token = nextCharacterLoadToken++;
    const poseSerialAtLoad = bonePoseMutationSerial;
    characterLoadState.set(characterIndex, { token, variant: key, countWhilePending });
    bodyLoadsPending += 1;

    gltfLoader.load(variant.url, (gltf) => {
        bodyLoadsPending = Math.max(0, bodyLoadsPending - 1);
        const request = characterLoadState.get(characterIndex);
        if (!request || request.token !== token) {
            disposeObject3D(gltf.scene);
            return;
        }
        characterLoadState.delete(characterIndex);

        const item = insertGLTFIntoScene(
            gltf,
            characterDisplayName(key, characterIndex),
            true,
            characterRootName(characterIndex),
            null,
            variant.url.split("/").pop()
        );
        item.isPoserCharacter = true;
        item.bodyVariant = key;
        item.characterIndex = characterIndex;
        currentBodyKey = key;
        if (bodySelector) bodySelector.value = key;
        if (!bodyItem || characterIndex < (bodyItem.characterIndex || 1)) bodyItem = item;

        if (options.autoOffset) {
            item.root.position.x += (characterIndex - 1) * 0.9;
        }
        if (options.transform) {
            if (arrayIsVector(options.transform.position)) item.root.position.fromArray(options.transform.position.slice(0, 3));
            if (arrayIsVector(options.transform.quaternion, 4)) item.root.quaternion.fromArray(options.transform.quaternion.slice(0, 4));
            if (arrayIsVector(options.transform.scale)) item.root.scale.fromArray(options.transform.scale.slice(0, 3));
        } else if (variant.defaultScale) {
            setCharacterUniformScale(item, variant.defaultScale);
        }
        updateChildSizeControls();
        if (options.replaceItem && sceneRegistry.includes(options.replaceItem)) {
            removeRegistryItem(options.replaceItem);
            setActiveItem(item);
        }

        // Apply after the rig observer rescans so it snapshots the rest pose
        // for reset before the restored or transferred pose is applied.
        if (pose) {
            const applyPoseIfUnchanged = () => {
                if (bonePoseMutationSerial === poseSerialAtLoad) applyBonePose(item.root, pose);
            };
            setTimeout(applyPoseIfUnchanged, 400);
            setTimeout(applyPoseIfUnchanged, 1000);
        }
        if (resetCamera) {
            controls.target.set(0, 0.86, 0);
            camera.position.set(0.70, 1.05, 5.10);
            controls.update();
        }
        refreshSceneGraph();
        enforceCharacterCount(desiredBuiltInCharacterCount);
        if (historyStartupBaselinePending) {
            historyStartupBaselinePending = false;
            setTimeout(resetHistoryBaseline, 120);
        }
    }, undefined, () => {
        bodyLoadsPending = Math.max(0, bodyLoadsPending - 1);
        const request = characterLoadState.get(characterIndex);
        if (request?.token === token) characterLoadState.delete(characterIndex);
        showStatus('Failed to load the ' + variant.label.toLowerCase() + ' body.', 'error');
    });
    return characterIndex;
}

function enforceCharacterCount(targetCount) {
    const target = Math.max(0, Math.min(MAX_BUILTIN_CHARACTERS, Math.round(targetCount)));
    const characters = builtInCharacters();
    const existingIndexes = new Set(characters.map((item) => item.characterIndex));
    const pendingIndexes = new Set([...pendingCharacterIndexes()].filter((index) => !existingIndexes.has(index)));
    const effectiveCount = characters.length + pendingIndexes.size;

    if (effectiveCount < target) {
        for (let needed = target - effectiveCount; needed > 0; needed--) {
            const index = firstAvailableCharacterIndex();
            if (!index) break;
            loadBodyVariant(currentBodyKey, null, {
                characterIndex: index,
                autoOffset: true,
                resetCamera: false,
                countWhilePending: true
            });
        }
    } else if (effectiveCount > target) {
        const removable = [...characters].sort((a, b) => (b.characterIndex || 0) - (a.characterIndex || 0));
        const removeCount = Math.min(removable.length, effectiveCount - target);
        for (let index = 0; index < removeCount; index++) {
            removeRegistryItem(removable[index]);
        }
        const remaining = builtInCharacters();
        if (!activeItem && remaining.length) setActiveItem(remaining[0]);
        refreshSceneGraph();
        markSceneDirty();
    }
}

function replaceCharacterBody(item, key, options = {}) {
    if (!item?.isPoserCharacter || !BODY_VARIANTS[key] || item.bodyVariant === key) return;
    if (item.locked === true) {
        showStatus(`${item.name} is locked`, "error");
        return;
    }
    const pose = captureBonePose(item.root);
    const position = vectorMetadata(item.root.position);
    const scale = vectorMetadata(item.root.scale);
    const crossingChildBoundary = (item.bodyVariant === 'child') !== (key === 'child');
    if (crossingChildBoundary) {
        const nextScale = BODY_VARIANTS[key].defaultScale || 1;
        const baseHalfHeight = item.baseHalfHeight || 0.875;
        const bottomY = position[1] - baseHalfHeight * (item.root.scale.y || 1);
        position[1] = bottomY + baseHalfHeight * nextScale;
        scale[0] = nextScale;
        scale[1] = nextScale;
        scale[2] = nextScale;
    }
    loadBodyVariant(key, pose, {
        ...options,
        characterIndex: item.characterIndex,
        replaceItem: item,
        transform: {
            position,
            quaternion: quaternionMetadata(item.root.quaternion),
            scale
        },
        resetCamera: false,
        autoOffset: false,
        countWhilePending: false
    });
}

function switchBody(key, options = {}) {
    if (!BODY_VARIANTS[key]) return;
    const characters = builtInCharacters();
    const target = activeItem?.isPoserCharacter ? activeItem : (characters.length === 1 ? characters[0] : null);
    if (!target) {
        currentBodyKey = key;
        return;
    }
    if (target.bodyVariant === key) return;
    replaceCharacterBody(target, key, options);
}

if (bodySelector) {
    bodySelector.addEventListener('change', () => {
        switchBody(bodySelector.value);
        showStatus('Body: ' + BODY_VARIANTS[bodySelector.value].label);
        updateChildSizeControls();
    });
}

if (childSizeSlider) {
    childSizeSlider.addEventListener('input', () => {
        const target = childSizeTarget();
        if (target) setCharacterUniformScale(target, Number(childSizeSlider.value) / 100);
    });
    childSizeSlider.addEventListener('change', () => {
        const target = childSizeTarget();
        if (target) setCharacterUniformScale(target, Number(childSizeSlider.value) / 100, { announce: true });
    });
}
window.addEventListener("poser3d:active-item-changed", updateChildSizeControls);

if (characterCountSelector) {
    characterCountSelector.addEventListener('change', () => {
        const target = Number(characterCountSelector.value);
        setDesiredCharacterCount(target);
        enforceCharacterCount(target);
        showStatus(target === 1 ? '1 character' : `${target} characters`);
    });
}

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

// ============================================================
// USER MODEL UPLOAD
// ============================================================
const modelUploadInput = document.getElementById("model-upload");
const btnLoadModel = document.getElementById("btn-load");

if (materialToggle) {
    materialToggle.addEventListener("change", () => {
        const mode = materialToggle.checked ? "original" : "clay";
        setMaterialMode(mode);
        showStatus(mode === "original" ? "Original skins/materials restored" : "Neutral clay display enabled");
    });
}

if (btnLoadModel && modelUploadInput) {
    btnLoadModel.addEventListener("click", () => modelUploadInput.click());

    modelUploadInput.addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const ext = modelExtension(file.name);
        if (!SUPPORTED_MODEL_EXTENSIONS.has(ext)) {
            showStatus("Please upload a .glb, .gltf, .fbx, or .obj file", "error");
            return;
        }

        const modelName = file.name.replace(/\.[^/.]+$/, "");
        const asset = registerPortableAsset(file, modelName, "model");
        asset.external_dependencies = ext === "gltf" ? await gltfExternalDependencies(file) : [];
        const url = URL.createObjectURL(file);
        showStatus("Processing 3D model...");

        loadModelAsset(url, ext, (loadedModel) => {
            URL.revokeObjectURL(url);
            insertGLTFIntoScene(loadedModel, modelName, false, modelName, asset.id, file.name);

            // Save to the backend so it persists across sessions
            const formData = new FormData();
            formData.append("file", file);
            fetch("/Poser3D/UploadGLB", { method: "POST", body: formData })
                .then(r => r.json())
                .then(d => { if (d.status === "success") showStatus(`${modelName} saved permanently!`); })
                .catch(err => console.error("Error saving GLB:", err));

        }, (error) => {
            URL.revokeObjectURL(url);
            console.error(error);
            showStatus(`Failed to read the ${ext.toUpperCase()} file`, "error");
        });

        // Clear the input so the same file can be loaded again
        e.target.value = "";
    });
}

// ============================================================
// MOUSE DRAG — move the ACTIVE object selected in the scene graph
// Left button: drag the active object across the ground plane
// Hold Shift before dragging to adjust object height instead
// Left button with no active object: Orbit/Rotate (default behavior)
// ============================================================
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const dragPlane = new THREE.Plane();
const verticalDragPlane = new THREE.Plane();
const planeIntersect = new THREE.Vector3();
const dragOffset = new THREE.Vector3();
const dragStartPosition = new THREE.Vector3();
const worldUp = new THREE.Vector3(0, 1, 0);
const cameraFlatNormal = new THREE.Vector3();

let isDragging = false;
let dragTarget = null;
let dragVertical = false;
let verticalGrabOffsetY = 0;

function setMouseFromEvent(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;

    // Pose editing owns the pointer while the rig is visible. Use the rig badge's
    // Move object button first; it hides the rig and enables whole-object placement.
    if (!activeItem || e.target !== renderer.domElement || (window.SkeletonRig?.isActive() && window.SkeletonRig.isVisible())) return;
    if (activeItem.locked === true) return;

    setMouseFromEvent(e);

    raycaster.setFromCamera(mouse, camera);

    // Check whether the click hit the active object
    const intersects = raycaster.intersectObject(activeItem.root, true);

    if (intersects.length > 0) {
        isDragging = true;
        dragTarget = activeItem.root;
        dragVertical = e.shiftKey;
        controls.enabled = false;
        dragStartPosition.copy(dragTarget.position);

        if (dragVertical) {
            // Height adjustment uses a vertical plane facing the camera, but only
            // applies the Y component so lateral character placement stays stable.
            camera.getWorldDirection(cameraFlatNormal);
            cameraFlatNormal.y = 0;
            if (cameraFlatNormal.lengthSq() < 1e-6) cameraFlatNormal.set(0, 0, 1);
            cameraFlatNormal.normalize();
            verticalDragPlane.setFromNormalAndCoplanarPoint(cameraFlatNormal, dragTarget.position);
            verticalGrabOffsetY = 0;
            if (raycaster.ray.intersectPlane(verticalDragPlane, planeIntersect)) {
                verticalGrabOffsetY = planeIntersect.y - dragTarget.position.y;
            }
        } else {
            // Normal placement stays on the ground plane through the object root:
            // horizontal mouse movement changes X/Z, including depth, without
            // accidentally lifting the character off the floor.
            dragPlane.setFromNormalAndCoplanarPoint(worldUp, dragTarget.position);
            dragOffset.set(0, 0, 0);
            if (raycaster.ray.intersectPlane(dragPlane, planeIntersect)) {
                dragOffset.copy(planeIntersect).sub(dragTarget.position);
                dragOffset.y = 0;
            }
        }
    }
});

window.addEventListener("pointerup", () => {
    if (!isDragging) return;
    isDragging = false;
    dragTarget = null;
    dragVertical = false;
    controls.enabled = true;
    markSceneDirty();
});

window.addEventListener("pointermove", (e) => {
    if (!isDragging || !dragTarget) return;

    setMouseFromEvent(e);

    raycaster.setFromCamera(mouse, camera);
    if (dragVertical) {
        if (raycaster.ray.intersectPlane(verticalDragPlane, planeIntersect)) {
            dragTarget.position.x = dragStartPosition.x;
            dragTarget.position.z = dragStartPosition.z;
            dragTarget.position.y = planeIntersect.y - verticalGrabOffsetY;
        }
    } else if (raycaster.ray.intersectPlane(dragPlane, planeIntersect)) {
        let nextX = planeIntersect.x - dragOffset.x;
        let nextZ = planeIntersect.z - dragOffset.z;
        if (planViewEnabled && gridSnapEnabled) {
            nextX = Math.round(nextX / PLAN_GRID_STEP) * PLAN_GRID_STEP;
            nextZ = Math.round(nextZ / PLAN_GRID_STEP) * PLAN_GRID_STEP;
        }
        dragTarget.position.x = nextX;
        dragTarget.position.z = nextZ;
        dragTarget.position.y = dragStartPosition.y;
    }
});

// ============================================================
// RESOLUTION + RESIZE
// ============================================================
const resSelector = document.getElementById("res-selector");
let targetWidth = 1024;
let targetHeight = 1024;

function updateResolution() {
    if (resSelector) {
        const [w, h] = resSelector.value.split("x").map(Number);
        targetWidth = w;
        targetHeight = h;
    }

    camera.aspect = targetWidth / targetHeight;
    camera.updateProjectionMatrix();
    renderCamera.aspect = camera.aspect;
    renderCamera.updateProjectionMatrix();
    syncRenderCameraState();

    // At cramped iframe sizes the floating chrome (scene panel, dock, brand
    // chip) would cover the centered canvas — letterbox the viewport into
    // the space those overlays actually leave free instead.
    const cramped = window.innerWidth < 760 || window.innerHeight < 560;
    const dockEl = document.getElementById("bottom-dock");
    const panelEl = document.getElementById("scene-panel");
    const lensEl = document.getElementById("lens-panel");
    const topReserve   = cramped ? 56 : 0;
    const dockReserve  = cramped && dockEl  ? dockEl.offsetHeight + 20 : 0;
    const panelReserve = cramped && panelEl ? panelEl.offsetWidth + 28 : 0;
    // The floating lens panel is allowed to overlap the scene edge. Reserving
    // its full width would needlessly shrink the embedded preview even while
    // the panel is collapsed.
    const lensReserve  = 0;
    const dockChromeReserve = dockEl ? dockEl.offsetHeight + 18 : 28;
    document.documentElement.style.setProperty("--dock-reserve", `${dockChromeReserve}px`);

    const availW = Math.max(window.innerWidth - panelReserve - lensReserve, 80);
    const availH = Math.max(window.innerHeight - topReserve - dockReserve, 80);

    const scale = Math.min(availW / targetWidth, availH / targetHeight) * 0.95;

    renderer.setSize(targetWidth, targetHeight);

    const shownW = targetWidth  * scale;
    const shownH = targetHeight * scale;
    renderer.domElement.style.position = "absolute";
    renderer.domElement.style.width  = `${shownW}px`;
    renderer.domElement.style.height = `${shownH}px`;
    renderer.domElement.style.left   = `${(availW - shownW) / 2}px`;
    renderer.domElement.style.top    = `${topReserve + (availH - shownH) / 2}px`;
}

if (resSelector) resSelector.addEventListener("change", () => {
    updateResolution();
    markSceneDirty();
});
window.addEventListener("resize", updateResolution);
// The dock wraps to extra rows at narrow widths and the scene panel can
// change width under the small-viewport media queries — refit the viewport
// when their boxes change without a window resize.
if (window.ResizeObserver) {
    for (const el of [document.getElementById("bottom-dock"), document.getElementById("scene-panel")]) {
        if (el) new ResizeObserver(updateResolution).observe(el);
    }
}
updateResolution();

// ============================================================
// CAMERA FRAMING + BACKGROUND-FIT CONTROLS
// ============================================================
const btnFrameSelected = document.getElementById("btn-frame-selected");
const btnFrameAll = document.getElementById("btn-frame-all");
const btnFitBackgroundResolution = document.getElementById("btn-fit-bg-resolution");

function frameableSceneItems(selectedOnly) {
    const items = selectedOnly && activeItem?.root ? [activeItem] : sceneRegistry;
    return items.filter((item) => item?.root && item.root.visible !== false);
}

function unionObjectBounds(items) {
    const union = new THREE.Box3();
    const scratch = new THREE.Box3();
    let found = false;
    items.forEach((item) => {
        scratch.setFromObject(item.root);
        if (scratch.isEmpty()) return;
        if (!found) union.copy(scratch);
        else union.union(scratch);
        found = true;
    });
    return found ? union : null;
}

function frameSceneItems(items, label) {
    const bounds = unionObjectBounds(items);
    if (!bounds) {
        showStatus("No visible object to frame", "error");
        return false;
    }
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const center = sphere.center;
    const radius = Math.max(sphere.radius, 0.05);
    const currentDirection = camera.position.clone().sub(controls.target);
    if (currentDirection.lengthSq() < 1e-8) currentDirection.set(0.7, 0.35, 1);
    currentDirection.normalize();

    // Bounding-sphere fitting is conservative at grazing angles, then one
    // projected-corner correction tightens it without changing view direction.
    const verticalFov = THREE.MathUtils.degToRad(camera.fov);
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
    let distance = radius / Math.tan(Math.min(verticalFov, horizontalFov) / 2) * 1.12;
    for (let iteration = 0; iteration < 3; iteration++) {
        controls.target.copy(center);
        camera.position.copy(center).addScaledVector(currentDirection, distance);
        camera.lookAt(controls.target);
        camera.updateMatrixWorld(true);
        let maxX = 0;
        let maxY = 0;
        for (const x of [bounds.min.x, bounds.max.x]) {
            for (const y of [bounds.min.y, bounds.max.y]) {
                for (const z of [bounds.min.z, bounds.max.z]) {
                    const projected = new THREE.Vector3(x, y, z).project(camera);
                    if (Number.isFinite(projected.x) && Number.isFinite(projected.y)) {
                        maxX = Math.max(maxX, Math.abs(projected.x));
                        maxY = Math.max(maxY, Math.abs(projected.y));
                    }
                }
            }
        }
        const needed = Math.max(maxX / 0.90, maxY / 0.90);
        if (needed > 1.001) distance *= needed * 1.04;
        else if (needed < 0.68) distance *= Math.max(needed / 0.78, 0.72);
        else break;
    }
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(currentDirection, distance);
    camera.lookAt(controls.target);
    controls.update();
    markSceneDirty();
    showStatus(label);
    return true;
}

function frameSelectedObject() {
    return frameSceneItems(frameableSceneItems(true), activeItem?.root ? `Framed ${activeItem.name}` : "No object selected");
}

function frameAllObjects() {
    return frameSceneItems(frameableSceneItems(false), "Framed all scene objects");
}

function backgroundImageDimensions() {
    const image = scene.background?.image;
    const width = Number(currentBgAsset?.width || image?.naturalWidth || image?.width);
    const height = Number(currentBgAsset?.height || image?.naturalHeight || image?.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) return null;
    return { width: Math.round(width), height: Math.round(height) };
}

function ensureResolutionOption(width, height) {
    if (!resSelector) return;
    const value = `${width}x${height}`;
    if (![...resSelector.options].some((option) => option.value === value)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = `${width} × ${height}`;
        resSelector.appendChild(option);
    }
    resSelector.value = value;
}

function fitResolutionToBackground() {
    const dimensions = backgroundImageDimensions();
    if (!dimensions) {
        showStatus("Load a background image before fitting output dimensions", "error");
        return false;
    }
    let { width, height } = dimensions;
    const largest = Math.max(width, height);
    if (largest > 2048) {
        const scale = 2048 / largest;
        width = Math.max(8, Math.round(width * scale / 8) * 8);
        height = Math.max(8, Math.round(height * scale / 8) * 8);
    }
    ensureResolutionOption(width, height);
    updateResolution();
    markSceneDirty();
    showStatus(`Output fitted to background: ${width} × ${height}`);
    return true;
}

if (btnFrameSelected) btnFrameSelected.addEventListener("click", frameSelectedObject);
if (btnFrameAll) btnFrameAll.addEventListener("click", frameAllObjects);
if (btnFitBackgroundResolution) {
    btnFitBackgroundResolution.disabled = true;
    btnFitBackgroundResolution.addEventListener("click", fitResolutionToBackground);
}

window.Poser3DFraming = {
    frameSelected: frameSelectedObject,
    frameAll: frameAllObjects,
    fitToBackground: fitResolutionToBackground
};

const btnRenderCameraLock = document.getElementById("btn-render-camera-lock");
if (btnRenderCameraLock) {
    btnRenderCameraLock.addEventListener("click", () => setRenderCameraLocked(!renderCameraLocked));
}

window.Poser3DCamera = {
    isLocked: function () { return renderCameraLocked; },
    setLocked: setRenderCameraLocked,
    renderCameraState: renderCameraState,
    captureControlBundle: captureRenderControlBundle,
    helperVisible: function () { return renderCameraHelper.visible === true; },
    sync: syncRenderCameraState
};

// ============================================================
// CONSTRAINTS — prop attachments, contact pins, and layout aids
// ============================================================
let sceneConstraints = [];
let layoutAidsEnabled = false;
const layoutAidHelpers = new Map();
const constraintObjectSelect = document.getElementById("constraint-object-select");
const constraintBoneSelect = document.getElementById("constraint-bone-select");
const btnAttachConstraint = document.getElementById("btn-attach-constraint");
const btnPinContact = document.getElementById("btn-pin-contact");
const layoutAidsToggle = document.getElementById("layout-aids-toggle");

function normalizedConstraintBoneName(name) {
    return String(name || "").toLowerCase().replace(/^mixamorig\d*:/, "").replace(/[\s_:\-.]/g, "");
}

function constraintBoneKey(effectorName) {
    const normalized = normalizedConstraintBoneName(effectorName);
    if (["lefthand", "handl", "leftwrist"].includes(normalized)) return "left_wrist";
    if (["righthand", "handr", "rightwrist"].includes(normalized)) return "right_wrist";
    if (["leftfoot", "footl", "leftankle"].includes(normalized)) return "left_ankle";
    if (["rightfoot", "footr", "rightankle"].includes(normalized)) return "right_ankle";
    if (normalized === "head") return "head";
    return null;
}

function findSceneItemById(objectId) {
    return sceneRegistry.find((item) => String(item.id) === String(objectId)) || null;
}

function findConstraintHost(options = {}) {
    if (options.hostObjectId || options.objectId) {
        const explicit = findSceneItemById(options.hostObjectId || options.objectId);
        if (explicit) return explicit;
    }
    if (activeItem?.isPoserCharacter) return activeItem;
    return sceneRegistry.find((item) => item.isPoserCharacter) || null;
}

function findEffectorBoneInItem(item, effectorName) {
    if (!item?.root) return null;
    const key = constraintBoneKey(effectorName);
    if (!key) return null;
    const bones = [];
    item.root.traverse((child) => { if (child.isBone) bones.push(child); });
    const mappedName = item.boneMap?.[key];
    if (mappedName) {
        const mapped = bones.find((bone) => bone.name === mappedName);
        if (mapped) return mapped;
    }
    const wanted = {
        left_wrist: ["handl", "lefthand"],
        right_wrist: ["handr", "righthand"],
        left_ankle: ["footl", "leftfoot"],
        right_ankle: ["footr", "rightfoot"],
        head: ["head"]
    }[key] || [];
    return bones.find((bone) => wanted.includes(normalizedConstraintBoneName(bone.name))) || null;
}

function constraintVector(vector) {
    return [vector.x, vector.y, vector.z];
}

function constraintQuaternion(quaternion) {
    return [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
}

function constraintFailure(reason) {
    return { ok: false, reason };
}

function createAttachmentConstraint(objectId, effectorName, options = {}) {
    const item = findSceneItemById(objectId);
    if (!item) return constraintFailure("object-not-found");
    if (item.locked) return constraintFailure("object-locked");
    const host = findConstraintHost(options);
    if (!host || host === item) return constraintFailure("host-not-found");
    if (host.locked) return constraintFailure("host-locked");
    const bone = findEffectorBoneInItem(host, effectorName);
    if (!bone) return constraintFailure("effector-not-found");

    host.root.updateMatrixWorld(true);
    item.root.updateMatrixWorld(true);
    bone.updateMatrixWorld(true);
    const worldPosition = item.root.getWorldPosition(new THREE.Vector3());
    const worldQuaternion = item.root.getWorldQuaternion(new THREE.Quaternion());
    const localPosition = bone.worldToLocal(worldPosition.clone());
    const boneQuaternion = bone.getWorldQuaternion(new THREE.Quaternion());
    const localQuaternion = boneQuaternion.clone().invert().multiply(worldQuaternion);
    const constraint = {
        id: `attachment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        type: "attachment",
        object_id: String(item.id),
        host_object_id: String(host.id),
        effector: constraintBoneKey(effectorName),
        bone_name: bone.name,
        offset_position: constraintVector(localPosition),
        offset_quaternion: constraintQuaternion(localQuaternion),
        enabled: true,
        residual: 0
    };
    sceneConstraints = sceneConstraints.filter((entry) => !(entry.type === "attachment" && entry.object_id === constraint.object_id));
    sceneConstraints.push(constraint);
    refreshConstraintDiagnostics();
    markSceneDirty();
    showStatus(`${item.name} attached to ${bone.name}`);
    return { ok: true, constraint };
}

function pinContactConstraint(effectorName, targetPosition = null, options = {}) {
    const host = findConstraintHost(options);
    if (!host) return constraintFailure("host-not-found");
    if (host.locked) return constraintFailure("host-locked");
    const bone = findEffectorBoneInItem(host, effectorName);
    if (!bone) return constraintFailure("effector-not-found");
    bone.updateMatrixWorld(true);
    const target = Array.isArray(targetPosition)
        ? new THREE.Vector3().fromArray(targetPosition)
        : (targetPosition?.clone ? targetPosition.clone() : bone.getWorldPosition(new THREE.Vector3()));
    const key = constraintBoneKey(effectorName);
    const constraint = {
        id: `contact-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        type: "contact",
        host_object_id: String(host.id),
        effector: key,
        bone_name: bone.name,
        target: constraintVector(target),
        tolerance: Number.isFinite(options.tolerance) ? options.tolerance : 0.01,
        enabled: true,
        residual: 0
    };
    sceneConstraints = sceneConstraints.filter((entry) => !(entry.type === "contact" && entry.host_object_id === constraint.host_object_id && entry.effector === key));
    sceneConstraints.push(constraint);
    applyContactConstraint(constraint);
    markSceneDirty();
    showStatus(`${key.replace("_", " ")} contact pinned`);
    return { ok: true, constraint };
}

function applyAttachmentConstraint(constraint) {
    if (constraint.enabled === false) return;
    const item = findSceneItemById(constraint.object_id);
    const host = findSceneItemById(constraint.host_object_id);
    if (!item || !host) return;
    const bone = findEffectorBoneInItem(host, constraint.effector) || (() => {
        let found = null;
        host.root.traverse((child) => { if (child.isBone && child.name === constraint.bone_name) found = child; });
        return found;
    })();
    if (!bone) return;
    bone.updateMatrixWorld(true);
    item.root.updateMatrixWorld(true);

    const desiredWorldPosition = new THREE.Vector3().fromArray(constraint.offset_position).applyMatrix4(bone.matrixWorld);
    const beforeWorldPosition = item.root.getWorldPosition(new THREE.Vector3());
    constraint.residual = beforeWorldPosition.distanceTo(desiredWorldPosition);

    const parent = item.root.parent || scene;
    parent.updateMatrixWorld(true);
    const desiredLocalPosition = desiredWorldPosition.clone();
    parent.worldToLocal(desiredLocalPosition);
    item.root.position.copy(desiredLocalPosition);

    const boneWorldQuaternion = bone.getWorldQuaternion(new THREE.Quaternion());
    const desiredWorldQuaternion = boneWorldQuaternion.multiply(new THREE.Quaternion().fromArray(constraint.offset_quaternion));
    const parentWorldQuaternion = parent.getWorldQuaternion(new THREE.Quaternion());
    item.root.quaternion.copy(parentWorldQuaternion.invert().multiply(desiredWorldQuaternion));
    item.root.updateMatrixWorld(true);
}

function applyContactConstraint(constraint) {
    if (constraint.enabled === false) return;
    const host = findSceneItemById(constraint.host_object_id);
    if (!host) return;
    const bone = findEffectorBoneInItem(host, constraint.effector) || (() => {
        let found = null;
        host.root.traverse((child) => { if (child.isBone && child.name === constraint.bone_name) found = child; });
        return found;
    })();
    if (!bone) return;
    const target = new THREE.Vector3().fromArray(constraint.target);
    const chainLength = constraint.effector === "head" ? 2 : 3;
    window.SkeletonRig?.solveDynamicIK?.(bone, target, chainLength, 4);
    bone.updateMatrixWorld(true);
    constraint.residual = bone.getWorldPosition(new THREE.Vector3()).distanceTo(target);
}

function applySceneConstraints() {
    sceneConstraints.forEach((constraint) => {
        if (constraint.type === "attachment") applyAttachmentConstraint(constraint);
        else if (constraint.type === "contact") applyContactConstraint(constraint);
    });
}

function characterLayoutRegions() {
    return sceneRegistry.filter((item) => item.isPoserCharacter && item.root?.visible !== false).map((item) => {
        const box = new THREE.Box3().setFromObject(item.root);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        return {
            object_id: String(item.id),
            name: item.name,
            character_index: item.characterIndex,
            center: vectorMetadata(center),
            size: vectorMetadata(size),
            min: vectorMetadata(box.min),
            max: vectorMetadata(box.max)
        };
    });
}

function refreshConstraintDiagnostics() {
    const attachments = sceneConstraints.filter((entry) => entry.type === "attachment").map((entry) => ({
        id: entry.id,
        object_id: entry.object_id,
        host_object_id: entry.host_object_id,
        effector: entry.effector,
        residual: +(entry.residual || 0).toFixed(5),
        enabled: entry.enabled !== false
    }));
    const contacts = sceneConstraints.filter((entry) => entry.type === "contact").map((entry) => ({
        id: entry.id,
        host_object_id: entry.host_object_id,
        effector: entry.effector,
        target: entry.target.slice(0, 3),
        tolerance: entry.tolerance,
        residual: +(entry.residual || 0).toFixed(5),
        within_tolerance: (entry.residual || 0) <= (entry.tolerance || 0.01) + 0.025,
        enabled: entry.enabled !== false
    }));
    return {
        schema: "poser3d-constraints/v1",
        attachment_count: attachments.length,
        contact_count: contacts.length,
        max_attachment_residual: attachments.reduce((best, entry) => Math.max(best, entry.residual), 0),
        max_contact_residual: contacts.reduce((best, entry) => Math.max(best, entry.residual), 0),
        attachments,
        contacts,
        character_regions: characterLayoutRegions(),
        layout_aids_enabled: layoutAidsEnabled
    };
}

function serializedConstraints() {
    return sceneConstraints.map((entry) => JSON.parse(JSON.stringify({ ...entry, residual: undefined })));
}

function updateLayoutAids() {
    const characters = sceneRegistry.filter((item) => item.isPoserCharacter && item.root);
    const activeIds = new Set(characters.map((item) => String(item.id)));
    layoutAidHelpers.forEach((helper, id) => {
        if (!layoutAidsEnabled || !activeIds.has(id)) {
            scene.remove(helper);
            layoutAidHelpers.delete(id);
        }
    });
    if (!layoutAidsEnabled) return;
    characters.forEach((item) => {
        const id = String(item.id);
        let helper = layoutAidHelpers.get(id);
        if (!helper) {
            helper = new THREE.Box3Helper(new THREE.Box3(), 0x56c2ff);
            helper.userData.poser3dEnvironment = true;
            helper.name = `__Poser3DLayoutAid_${id}__`;
            layoutAidHelpers.set(id, helper);
            scene.add(helper);
        }
        helper.box.setFromObject(item.root);
        helper.visible = item.root.visible !== false;
    });
}

function setLayoutAidsVisible(enabled, options = {}) {
    layoutAidsEnabled = enabled === true;
    if (layoutAidsToggle) layoutAidsToggle.checked = layoutAidsEnabled;
    updateLayoutAids();
    if (options.markDirty !== false) markSceneDirty();
    return layoutAidsEnabled;
}

function populateConstraintObjectOptions() {
    if (!constraintObjectSelect) return;
    const previous = constraintObjectSelect.value;
    constraintObjectSelect.replaceChildren();
    const objects = sceneRegistry.filter((item) => !item.isPoserCharacter);
    if (!objects.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No prop objects";
        constraintObjectSelect.appendChild(option);
        return;
    }
    objects.forEach((item) => {
        const option = document.createElement("option");
        option.value = String(item.id);
        option.textContent = item.name;
        constraintObjectSelect.appendChild(option);
    });
    if (objects.some((item) => String(item.id) === previous)) constraintObjectSelect.value = previous;
}

if (btnAttachConstraint) {
    btnAttachConstraint.addEventListener("click", () => {
        createAttachmentConstraint(constraintObjectSelect?.value, constraintBoneSelect?.value || "left_hand");
    });
}
if (btnPinContact) {
    btnPinContact.addEventListener("click", () => {
        pinContactConstraint(constraintBoneSelect?.value || "left_hand");
    });
}
if (layoutAidsToggle) {
    layoutAidsToggle.addEventListener("change", () => setLayoutAidsVisible(layoutAidsToggle.checked));
}

window.Poser3DConstraints = {
    list: function () { return serializedConstraints(); },
    createAttachment: createAttachmentConstraint,
    pinContact: pinContactConstraint,
    diagnostics: refreshConstraintDiagnostics,
    clear: function (options = {}) {
        sceneConstraints = [];
        if (options.markDirty !== false && !options.silent) markSceneDirty();
    },
    setLayoutAidsVisible,
    layoutAidsVisible: function () { return layoutAidsEnabled; },
    apply: applySceneConstraints
};

// Compact embedded-node wording: the dock wraps at narrow widths, so long
// action labels are shortened while their tooltips retain the full meaning.
const compactDockMedia = window.matchMedia("(max-width: 760px), (max-height: 560px)");
function updateCompactDockLabels() {
    const compact = compactDockMedia.matches;
    const labels = {
        "autosync-label": compact ? "Auto" : "Auto-sync",
        "send-memory-label": compact ? "Send" : "Send to node",
        "load-label": compact ? "Load" : "Load 3D model",
        "keep-materials-label": compact ? "Skins" : "Keep skins/materials",
        "clear-label": compact ? "Clear" : "Clear scene",
        "bg-load-label": compact ? "Image" : "+ Image"
    };
    Object.entries(labels).forEach(([id, text]) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    });
}
if (compactDockMedia.addEventListener) compactDockMedia.addEventListener("change", updateCompactDockLabels);
updateCompactDockLabels();

const scenePanelToggle = document.getElementById("scene-panel-toggle");
const scenePanel = document.getElementById("scene-panel");
if (scenePanelToggle && scenePanel) {
    scenePanelToggle.addEventListener("click", () => {
        scenePanel.classList.toggle("scene-panel-open");
        updateResolution();
    });
}

// ============================================================
// LIGHT SLIDER
// ============================================================
const lightSlider = document.getElementById("light-intensity");
const lightValEl  = document.getElementById("light-val");

if (lightSlider) {
    if (savedLight !== null) {
        lightSlider.value = savedLight;
        if (lightValEl) lightValEl.innerText = parseFloat(savedLight).toFixed(1);
    }

    lightSlider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value);
        dirLight.intensity  = val;
        ambientLight.intensity = val * 0.5;
        poser3dStorageSet("poser3d_light", val);
        if (lightValEl) lightValEl.innerText = val.toFixed(1);
        markSceneDirty();
    });
}

// ============================================================
// STATUS TOAST
// ============================================================
const statusMsg = document.getElementById("status-message");
function showStatus(msg, type = "success") {
    statusMsg.innerText = msg;
    statusMsg.className = `status ${type} show`;
    setTimeout(() => { statusMsg.className = `status ${type}`; }, 3500);
}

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

// ============================================================
// EXPORT HELPER — respects the background export toggle
// ============================================================
function renderForExport() {
    const draw = () => {
        const helperWasVisible = renderCameraHelper.visible;
        const layoutAidVisibility = [...layoutAidHelpers.values()].map((helper) => helper.visible);
        renderCameraHelper.visible = false;
        [...layoutAidHelpers.values()].forEach((helper) => { helper.visible = false; });
        try {
            if (bgExportEnabled) {
                // Include the background in the output
                renderer.render(scene, renderCamera);
            } else {
                // Visual-only background — export with a solid color
                const savedBg = scene.background;
                scene.background = SCENE_BG_SOLID;
                renderer.render(scene, renderCamera);
                scene.background = savedBg;
            }
        } finally {
            renderCameraHelper.visible = helperWasVisible;
            [...layoutAidHelpers.values()].forEach((helper, index) => { helper.visible = layoutAidVisibility[index]; });
        }
    };
    if (window.SkeletonRig && typeof window.SkeletonRig.withoutHelpers === "function") {
        window.SkeletonRig.withoutHelpers(draw);
    } else {
        draw();
    }
}


// ============================================================
// SAVE /input
// ============================================================
const btnSaveInput = document.getElementById("btn-save-input");
if (btnSaveInput) {
    btnSaveInput.addEventListener("click", async () => {
        const orig = btnSaveInput.innerHTML;
        btnSaveInput.textContent = "Saving...";
        renderForExport();
        const dataURL = renderer.domElement.toDataURL("image/png");
        try {
            const res = await fetch("/Poser3D/SaveInput", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ image_base64: dataURL })
            });
            if (res.ok) showStatus("Saved to /input!");
            else throw Error();
        } catch { showStatus("Error saving to /input", "error"); }
        finally { btnSaveInput.innerHTML = orig; }
    });
}

// ============================================================
// NODE IDENTITY — this iframe belongs to one graph node. The host
// extension answers our handshake with that node's id, and every
// /Poser3D push is tagged with it so multiple 3D Poser nodes
// each keep their own pose instead of sharing one global buffer.
// ============================================================
let POSER3D_NODE_ID = "";
let _nodeIdResolve = null;
window.addEventListener("message", (event) => {
    if (event.data?.type === "poser3d:node_id") {
        POSER3D_NODE_ID = String(event.data.node_id ?? "");
        if (_nodeIdResolve) {
            const r = _nodeIdResolve;
            _nodeIdResolve = null;
            r(POSER3D_NODE_ID);
        }
    }
});
function ensureNodeId(timeoutMs = 800) {
    if (POSER3D_NODE_ID) return Promise.resolve(POSER3D_NODE_ID);
    try {
        window.parent.postMessage({ type: "poser3d:request_node_id" }, "*");
    } catch {
        return Promise.resolve("");
    }
    return Promise.race([
        new Promise((res) => { _nodeIdResolve = res; }),
        new Promise((res) => setTimeout(() => res(""), timeoutMs)),
    ]);
}
ensureNodeId(); // warm up as soon as the editor loads

// ============================================================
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

// ============================================================
// SCENE METADATA — JSON metadata sent alongside the rendered pose
// ============================================================
function metadataNumber(value, digits = 4) {
    const number = Number(value);
    return Number.isFinite(number) ? +number.toFixed(digits) : 0;
}

function vectorMetadata(vector) {
    return [metadataNumber(vector.x), metadataNumber(vector.y), metadataNumber(vector.z)];
}

function quaternionMetadata(quaternion) {
    return [
        metadataNumber(quaternion.x),
        metadataNumber(quaternion.y),
        metadataNumber(quaternion.z),
        metadataNumber(quaternion.w)
    ];
}

function cameraMetadata() {
    const offset = camera.position.clone().sub(controls.target);
    const distance = Math.max(offset.length(), 0.0001);
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(offset.x, offset.z));
    const elevation = THREE.MathUtils.radToDeg(Math.asin(offset.y / distance));
    return {
        position: vectorMetadata(camera.position),
        target: vectorMetadata(controls.target),
        azimuth: metadataNumber(azimuth, 2),
        elevation: metadataNumber(elevation, 2),
        distance: metadataNumber(distance, 3),
        fov: metadataNumber(camera.fov, 2)
    };
}

function renderCameraMetadata() {
    syncRenderCameraState();
    return {
        locked: renderCameraLocked,
        position: vectorMetadata(renderCamera.position),
        quaternion: quaternionMetadata(renderCamera.quaternion),
        fov: metadataNumber(renderCamera.fov, 2),
        aspect: metadataNumber(renderCamera.aspect, 5)
    };
}

function objectMetadata() {
    return sceneRegistry.map((item) => {
        const bonePose = captureBonePose(item.root);
        return {
            object_id: String(item.id),
            name: item.name,
            root_name: item.root.name || item.name,
            asset_id: item.assetId || null,
            is_character: item.isPoserCharacter === true,
            body_variant: item.isPoserCharacter ? item.bodyVariant : null,
            character_index: item.isPoserCharacter ? item.characterIndex : null,
            primitive_type: item.primitiveType || null,
            semantic_tag: objectSemanticTag(item),
            role: cleanObjectText(item.role, 80) || null,
            description: cleanObjectText(item.description, 240) || null,
            locked: item.locked === true,
            pose_label: item.isPoserCharacter ? (item.poseLabel || null) : null,
            facing_degrees: item.isPoserCharacter ? objectYawDegrees(item) : null,
            facing_label: item.isPoserCharacter ? facingLabel(objectYawDegrees(item)) : null,
            visible: item.root.visible !== false,
            spatial: window.Poser3DControlPasses?.projectObjectSpatial?.(item, renderCamera, targetWidth, targetHeight) || undefined,
            material_mode: currentMaterialMode(),
            asset_report: item.assetReport || undefined,
            animation_clip_count: Array.isArray(item.animationClips) ? item.animationClips.length : 0,
            bone_map: item.boneMap && Object.keys(item.boneMap).length ? { ...item.boneMap } : undefined,
            position: vectorMetadata(item.root.position),
            quaternion: quaternionMetadata(item.root.quaternion),
            scale: vectorMetadata(item.root.scale),
            bone_pose: bonePose.length ? bonePose : undefined
        };
    });
}

function buildPromptHint(camera, objects, rig) {
    const parts = [
        "Preserve the exact body pose, body orientation, viewpoint, perspective, framing, scale, grounding, object placement, and occlusions from the visual control references."
    ];
    const visibleObjects = objects.filter((object) => object.visible !== false);
    const visibleCharacters = visibleObjects
        .filter((object) => object.is_character)
        .sort((a, b) => (a.character_index || 0) - (b.character_index || 0));
    if (visibleCharacters.length > 0) {
        const count = visibleCharacters.length;
        parts.push(`Use exactly ${count} human figure${count === 1 ? "" : "s"}; do not add extra people, crowd members, reflections, or background passersby.`);
        if (count > 1) {
            parts.push("Preserve the distinct pose, order, spacing, orientation, and occlusion relationship of every controlled character.");
        }
        const facing = visibleCharacters.map((object, index) => `character ${object.character_index || index + 1}: ${object.facing_label || "front view"}`).join("; ");
        parts.push(`Facing guidance: ${facing}.`);
    }
    if (visibleObjects.length > visibleCharacters.length) {
        parts.push(visibleCharacters.length ? "Keep the controlled character arrangement in the same spatial relationship to the other scene objects." : "Preserve the arrangement, scale, orientation, and occlusions of the controlled scene objects.");
    }
    return parts.join("\n");
}

function buildSceneMetadata(nodeId, options = {}) {
    const includePortableAssets = options.includePortableAssets === true;
    syncRenderCameraState();
    const camera = cameraMetadata();
    const objects = objectMetadata();
    const rig = window.SkeletonRig?.getPoseMetadata?.() || { active: false, bone_count: 0, bones: [] };
    const metadata = {
        schema: "poser3d-scene/v1",
        node_id: String(nodeId || ""),
        body: {
            variant: builtInCharacters()[0]?.bodyVariant || currentBodyKey,
            label: BODY_VARIANTS[builtInCharacters()[0]?.bodyVariant || currentBodyKey]?.label || currentBodyKey,
            character_count: builtInCharacters().length
        },
        render: {
            width: targetWidth,
            height: targetHeight,
            background_included: bgExportEnabled
        },
        camera,
        render_camera: renderCameraMetadata(),
        lighting: {
            key_intensity: metadataNumber(dirLight.intensity, 3),
            ambient_intensity: metadataNumber(ambientLight.intensity, 3)
        },
        materials: {
            mode: currentMaterialMode(),
            keep_original: keepOriginalMaterials,
            semantics: "original preserves imported skins/materials in editor and pose_image; clay is a reversible neutral display mode. Control passes are material-independent overrides either way."
        },
        lens: window.LensCamera?.getState?.() || {
            focal_length_mm: 50,
            fov: metadataNumber(camera.fov, 2),
            mode: "normal",
            postprocess_enabled: false
        },
        background: {
            present: Boolean(currentBgBase64),
            include_in_export: bgExportEnabled,
            asset_id: currentBgAsset?.id || null,
            file_name: currentBgAsset?.file_name || null
        },
        scene_building: {
            plan_view: planViewEnabled,
            grid_snap: gridSnapEnabled,
            grid_step: PLAN_GRID_STEP
        },
        constraints: {
            schema: "poser3d-constraints/v1",
            constraints: serializedConstraints(),
            layout_aids_enabled: layoutAidsEnabled,
            diagnostics: refreshConstraintDiagnostics()
        },
        objects,
        active_object: activeItem ? {
            object_id: String(activeItem.id),
            name: activeItem.name,
            root_name: activeItem.root.name || activeItem.name,
            asset_id: activeItem.assetId || null,
            is_character: activeItem.isPoserCharacter === true,
            body_variant: activeItem.isPoserCharacter ? activeItem.bodyVariant : null,
            character_index: activeItem.isPoserCharacter ? activeItem.characterIndex : null
        } : null,
        rig
    };
    if (includePortableAssets) metadata.assets = portableAssetsMetadata();
    metadata.prompt_hint = buildPromptHint(camera, objects, rig);
    return metadata;
}

window.Poser3DSceneMetadata = { build: buildSceneMetadata };

// ============================================================
// WORKFLOW STATE RESTORE — rehydrate pose/camera/settings saved
// in the ComfyUI workflow by the host node widget.
// ============================================================
function arrayIsVector(value, length = 3) {
    return Array.isArray(value) && value.length >= length && value.slice(0, length).every(Number.isFinite);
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

function characterIndexFromState(objectState) {
    if (!objectState) return null;
    if (objectState.is_character && Number.isFinite(objectState.character_index)) {
        return Math.max(1, Math.min(MAX_BUILTIN_CHARACTERS, Math.round(objectState.character_index)));
    }
    if (objectState.is_character === false) return null;
    if (objectState.root_name === "BodyMannequin" || /mannequin/i.test(objectState.name || "")) return 1;
    return null;
}

function objectMatchesState(item, objectState) {
    if (!item || !objectState) return false;
    if (objectState.object_id && String(item.id) === String(objectState.object_id)) return true;
    const characterIndex = characterIndexFromState(objectState);
    if (characterIndex !== null || item.isPoserCharacter) {
        return item.isPoserCharacter === true && item.characterIndex === characterIndex;
    }
    if (objectState.asset_id) return item.assetId === objectState.asset_id;
    return item.name === objectState.name ||
        item.root.name === objectState.root_name ||
        item.root.name === objectState.name;
}

function disposeMaterial(material) {
    Object.values(material).forEach((value) => {
        if (value?.isTexture) value.dispose();
    });
    material.dispose?.();
}

function disposeObject3D(root) {
    const materials = new Set();
    root.traverse((object) => {
        object.geometry?.dispose?.();
        materialList(object.material).forEach((material) => materials.add(material));
        materialList(object.userData?.poser3dOriginalMaterial).forEach((material) => materials.add(material));
    });
    materials.forEach((material) => {
        if (material !== neutralClayMaterial) disposeMaterial(material);
    });
}

function removeRegistryItem(item) {
    scene.remove(item.root);
    disposeObject3D(item.root);
    const index = sceneRegistry.indexOf(item);
    if (index !== -1) sceneRegistry.splice(index, 1);
    if (activeItem === item) setActiveItem(null);
    if (bodyItem === item) bodyItem = builtInCharacters()[0] || null;
    if (item.assetId && !sceneRegistry.some((entry) => entry.assetId === item.assetId)) {
        retainOrphanedAsset(item.assetId);
    }
}

function ensureWorkflowAssets(sceneData) {
    const assets = sceneData.assets || {};
    let waiting = false;
    (sceneData.objects || []).forEach((objectState) => {
        const assetId = objectState.asset_id;
        if (!assetId) return;
        if (sceneRegistry.some((item) => item.assetId === assetId)) {
            clearAssetRestoreIssue(`missing-${assetId}`);
            return;
        }
        const asset = assets[assetId] || portableAssets.get(assetId);
        const objectName = objectState.name || asset?.file_name || asset?.name || assetId;
        if (!asset?.data_url) {
            waiting = true;
            const reason = objectState.asset_report?.portability_warning || asset?.omitted_reason || "the workflow does not contain embedded asset data for this object";
            warnAssetRestoreOnce(
                `missing-${assetId}`,
                `${objectName} cannot be restored: ${reason}`,
                { object_name: objectName, asset_id: assetId, reason }
            );
            return;
        }
        clearAssetRestoreIssue(`missing-${assetId}`);
        const externalWarning = objectState.asset_report?.portability_warning || "";
        if ((objectState.asset_report?.external_dependency_count || 0) > 0 || /external \.gltf/i.test(externalWarning)) {
            warnAssetRestoreOnce(
                `external-${assetId}`,
                `${objectName} cannot be fully restored: ${externalWarning || "external asset dependencies are not embedded in the workflow"}`,
                { object_name: objectName, asset_id: assetId, reason: externalWarning }
            );
        }
        if (!pendingAssetLoads.has(assetId)) {
            pendingAssetLoads.add(assetId);
            portableAssets.set(assetId, { ...asset });
            loadModelAsset(asset.data_url, modelExtension(asset.file_name || asset.name), (loadedModel) => {
                pendingAssetLoads.delete(assetId);
                insertGLTFIntoScene(loadedModel, asset.name || objectState.name || "Model", false, asset.name || objectState.name || "Model", assetId, asset.file_name || null);
            }, (error) => {
                pendingAssetLoads.delete(assetId);
                console.warn("3D Poser workflow model restore failed:", error);
            });
        }
        waiting = true;
    });
    return !waiting;
}

function ensurePrimitivesForScene(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    objectStates.forEach((objectState) => {
        const kind = String(objectState?.primitive_type || "").toLowerCase();
        if (!PRIMITIVE_TYPES.has(kind)) return;
        if (sceneRegistry.some((item) => objectMatchesState(item, objectState))) return;
        addPrimitive(kind, {
            objectId: objectState.object_id,
            position: objectState.position,
            markDirty: false,
            announce: false
        });
    });
}

function reconcileSceneObjects(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    [...sceneRegistry].forEach((item) => {
        if (!objectStates.some((objectState) => objectMatchesState(item, objectState))) {
            removeRegistryItem(item);
        }
    });
    refreshSceneGraph();
}

function ensureCharactersForScene(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    const characterEntries = [];
    const seenIndexes = new Set();
    objectStates.forEach((objectState) => {
        const characterIndex = characterIndexFromState(objectState);
        if (characterIndex === null || seenIndexes.has(characterIndex)) return;
        seenIndexes.add(characterIndex);
        characterEntries.push({ objectState, characterIndex });
    });

    setDesiredCharacterCount(characterEntries.length);
    if (!characterEntries.length) return bodyLoadsPending === 0;

    const fallbackVariant = BODY_VARIANTS[sceneData.body?.variant] ? sceneData.body.variant : currentBodyKey;
    let waiting = false;
    characterEntries.forEach(({ objectState, characterIndex }) => {
        const desiredBody = BODY_VARIANTS[objectState.body_variant] ? objectState.body_variant : fallbackVariant;
        const existing = builtInCharacters().find((item) => item.characterIndex === characterIndex);
        if (!existing) {
            loadBodyVariant(desiredBody, null, {
                characterIndex,
                resetCamera: false,
                countWhilePending: true
            });
            waiting = true;
            return;
        }
        if (existing.bodyVariant !== desiredBody) {
            replaceCharacterBody(existing, desiredBody, { resetCamera: false });
            waiting = true;
        }
    });

    return !waiting && bodyLoadsPending === 0;
}

function updateBackgroundControls(hasBackground) {
    if (btnBgRemove) btnBgRemove.style.display = hasBackground ? "" : "none";
    if (btnBgExportToggle) btnBgExportToggle.style.display = hasBackground ? "" : "none";
    if (btnBgLoad) btnBgLoad.style.opacity = hasBackground ? "0.65" : "";
    if (btnFitBackgroundResolution) btnFitBackgroundResolution.disabled = !hasBackground;
}

function restoreBackgroundState(sceneData) {
    const background = sceneData.background || {};
    if (!background.present) {
        if (currentBgBase64) {
            scene.background = SCENE_BG_SOLID;
            currentBgBase64 = "";
            if (currentBgAsset) retainOrphanedAsset(currentBgAsset.id);
            currentBgAsset = null;
        }
        bgExportEnabled = false;
        updateBackgroundControls(false);
        return;
    }

    const asset = (sceneData.assets || {})[background.asset_id] || portableAssets.get(background.asset_id);
    if (!asset?.data_url) {
        const objectName = background.file_name || "background image";
        const reason = asset?.omitted_reason || "the workflow does not contain embedded image data for the background";
        warnAssetRestoreOnce(
            `missing-${background.asset_id || "background"}`,
            `${objectName} cannot be restored: ${reason}`,
            { object_name: objectName, asset_id: background.asset_id || "background", reason }
        );
        return;
    }

    const key = `${asset.id}:${asset.size}:${asset.data_url.length}`;
    if (restoredBackgroundKey !== key || currentBgBase64 !== asset.data_url) {
        restoredBackgroundKey = key;
        currentBgBase64 = asset.data_url;
        currentBgAsset = { ...asset };
        unretainOrphanedAsset(asset.id);
        portableAssets.set(asset.id, currentBgAsset);
        new THREE.TextureLoader().load(asset.data_url, (texture) => {
            if (currentBgAsset) {
                currentBgAsset.width = currentBgAsset.width || texture.image?.naturalWidth || texture.image?.width || null;
                currentBgAsset.height = currentBgAsset.height || texture.image?.naturalHeight || texture.image?.height || null;
            }
            scene.background = texture;
            markSceneDirty();
        }, undefined, (error) => {
            console.warn("3D Poser workflow background restore failed:", error);
        });
    }

    bgExportEnabled = background.include_in_export === true;
    if (btnBgExportToggle) {
        btnBgExportToggle.classList.toggle("bg-export-toggle--on", bgExportEnabled);
        btnBgExportToggle.title = bgExportEnabled ?
            "Background INCLUDED in export — click to disable" :
            "Include background in export for ComfyUI";
    }
    updateBackgroundControls(true);
}

function restoreSceneState(sceneData) {
    if (!sceneData || !["poser3d-scene/v1"].includes(sceneData.schema)) return true;

    const render = sceneData.render || {};
    if (resSelector && render.width && render.height) {
        ensureResolutionOption(Math.round(render.width), Math.round(render.height));
        updateResolution();
    }

    const light = sceneData.lighting || {};
    if (Number.isFinite(light.key_intensity) && lightSlider) {
        lightSlider.value = light.key_intensity;
        dirLight.intensity = light.key_intensity;
        ambientLight.intensity = Number.isFinite(light.ambient_intensity) ? light.ambient_intensity : light.key_intensity * 0.5;
        if (lightValEl) lightValEl.innerText = Number(light.key_intensity).toFixed(1);
    }

    if (sceneData.materials && typeof sceneData.materials === "object") {
        const mode = sceneData.materials.mode || (sceneData.materials.keep_original === false ? "clay" : "original");
        setMaterialMode(mode, { silent: true });
    }

    if (sceneData.lens && window.LensCamera?.setState) {
        window.LensCamera.setState(sceneData.lens);
    }

    if (sceneData.render_camera && typeof sceneData.render_camera === "object") {
        const renderState = sceneData.render_camera;
        setRenderCameraLocked(renderState.locked === true, { markDirty: false, announce: false });
        if (arrayIsVector(renderState.position)) renderCamera.position.fromArray(renderState.position.slice(0, 3));
        if (Array.isArray(renderState.quaternion) && renderState.quaternion.length >= 4) renderCamera.quaternion.fromArray(renderState.quaternion.slice(0, 4));
        if (Number.isFinite(renderState.fov)) renderCamera.fov = renderState.fov;
        renderCamera.aspect = targetWidth / targetHeight;
        renderCamera.updateProjectionMatrix();
        renderCamera.updateMatrixWorld(true);
        syncRenderCameraState();
    } else {
        setRenderCameraLocked(false, { markDirty: false, announce: false });
    }

    restoreBackgroundState(sceneData);

    if (!ensureWorkflowAssets(sceneData)) return false;
    ensurePrimitivesForScene(sceneData);
    reconcileSceneObjects(sceneData);
    if (!ensureCharactersForScene(sceneData)) return false;

    if (Array.isArray(sceneData.objects)) {
        let objectLockChanged = false;
        sceneData.objects.forEach((objectState) => {
            const item = sceneRegistry.find((entry) => objectMatchesState(entry, objectState));
            if (!item) return;
            adoptObjectId(item, objectState.object_id);
            const wasLocked = item.locked === true;
            item.semanticTag = cleanObjectText(objectState.semantic_tag, 80);
            item.role = cleanObjectText(objectState.role, 80);
            item.description = cleanObjectText(objectState.description, 240);
            item.locked = objectState.locked === true;
            if (typeof objectState.primitive_type === "string" && PRIMITIVE_TYPES.has(objectState.primitive_type)) item.primitiveType = objectState.primitive_type;
            objectLockChanged = objectLockChanged || wasLocked !== item.locked;
            if (arrayIsVector(objectState.position)) item.root.position.fromArray(objectState.position.slice(0, 3));
            if (arrayIsVector(objectState.quaternion, 4)) item.root.quaternion.fromArray(objectState.quaternion.slice(0, 4));
            if (arrayIsVector(objectState.scale)) item.root.scale.fromArray(objectState.scale.slice(0, 3));
            if (typeof objectState.pose_label === "string" || objectState.pose_label === null) item.poseLabel = objectState.pose_label || null;
            if (typeof objectState.visible === "boolean") item.root.visible = objectState.visible;
            item.boneMap = normalizeBoneMapValue(objectState.bone_map);
            refreshItemAssetReport(item);
            if (Array.isArray(objectState.bone_pose)) applyBonePose(item.root, objectState.bone_pose);
        });
        if (objectLockChanged) window.dispatchEvent(new CustomEvent("poser3d:object-lock-changed"));
    }

    if (sceneData.active_object) {
        const activeState = sceneData.active_object;
        const item = sceneRegistry.find((entry) => objectMatchesState(entry, activeState));
        if (item) setActiveItem(item);
    }

    const rig = sceneData.rig || {};
    const rigNeeded = rig.active && Array.isArray(rig.bones) && rig.bones.length > 0;
    if (rigNeeded) {
        const applied = window.SkeletonRig?.applyPoseMetadata?.(rig);
        if (!applied) return false;
    }

    const cameraState = sceneData.camera || {};
    if (arrayIsVector(cameraState.position)) camera.position.fromArray(cameraState.position.slice(0, 3));
    if (arrayIsVector(cameraState.target)) controls.target.fromArray(cameraState.target.slice(0, 3));

    const building = sceneData.scene_building || {};
    if (typeof building.grid_snap === "boolean") {
        gridSnapEnabled = building.grid_snap;
        if (gridSnapToggle) gridSnapToggle.checked = gridSnapEnabled;
    }
    if (building.plan_view === true || planViewEnabled) {
        setPlanViewEnabled(building.plan_view === true, { announce: false, markDirty: false });
    }

    const constraintState = sceneData.constraints || {};
    sceneConstraints = Array.isArray(constraintState.constraints)
        ? constraintState.constraints.map((entry) => ({ ...entry, residual: 0 }))
        : [];
    setLayoutAidsVisible(constraintState.layout_aids_enabled === true, { markDirty: false });
    applySceneConstraints();

    sceneRegistry.forEach((entry) => entry.root.updateMatrixWorld(true));
    updateFacingControls();
    updateChildSizeControls();
    controls.update();
    return true;
}

function beginSceneRestore(sceneData) {
    let attempts = 0;
    const tryRestore = () => {
        attempts += 1;
        let done = false;
        try {
            done = restoreSceneState(sceneData);
        } catch (err) {
            console.warn("3D Poser scene restore failed:", err);
        }
        if (done) {
            clearInterval(timer);
            // Initial fallback model loads can finish just after the first
            // successful pass; reconcile once more before settling.
            setTimeout(() => {
                try { restoreSceneState(sceneData); } catch (err) { console.warn("3D Poser final scene reconcile failed:", err); }
            }, 1000);
            markSceneDirty();
            showStatus("Workflow pose restored.");
        } else if (attempts >= 30) {
            clearInterval(timer);
            console.warn("3D Poser scene restore timed out waiting for the model/rig.");
        }
    };
    const timer = setInterval(tryRestore, 400);
    setTimeout(tryRestore, 100);
}

window.addEventListener("message", (event) => {
    if (event.data?.type === "poser3d:restore_scene" && event.data.scene) {
        beginSceneRestore(event.data.scene);
    }
});

// ============================================================
// SEND TO NODE MEMORY
// ============================================================
async function sendMemoryToNode() {
    renderForExport();
    const dataURL = renderer.domElement.toDataURL("image/png");
    const node_id = await ensureNodeId();
    let controlBundle = null;
    let controlCaptureError = "";
    try {
        controlBundle = captureRenderControlBundle({ width: targetWidth, height: targetHeight });
    } catch (error) {
        controlCaptureError = error?.message || String(error);
        console.warn("3D Poser control-pack capture failed:", error);
    }
    const backendSceneMetadata = buildSceneMetadata(node_id);
    const sendReport = buildSendReport(controlBundle, { capture_error: controlCaptureError });
    backendSceneMetadata.send_report = sendReport;
    backendSceneMetadata.validation = sendReport.validation;
    if (controlBundle) {
        backendSceneMetadata.control_pack = {
            schema: controlBundle.schema,
            width: controlBundle.width,
            height: controlBundle.height,
            object_count: controlBundle.objects.length,
            people_count: controlBundle.keypoints.people.length,
            passes: Object.keys(controlBundle.passes),
            depth_range: controlBundle.depth_range
        };
    }
    const workflowSceneMetadata = buildSceneMetadata(node_id, { includePortableAssets: true });
    const res = await fetch("/Poser3D", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
            image_base64: dataURL,
            background_base64: currentBgBase64,
            scene: backendSceneMetadata,
            control_bundle: controlBundle,
            node_id: node_id
        })
    });
    if (!res.ok) throw new Error("3D Poser POST failed");
    window.parent?.postMessage({ type: "poser3d:scene_state", scene: workflowSceneMetadata }, "*");
    return sendReport;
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
            quaternion: exactQuaternionState(object.quaternion),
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
        const item = sceneRegistry[index];
        if (!item || String(item.id) !== String(entry.object_id)) return;
        entry.position = exactVectorState(item.root.position);
        entry.quaternion = exactQuaternionState(item.root.quaternion);
        entry.scale = exactVectorState(item.root.scale);
        const bonePose = captureExactBonePose(item.root);
        if (bonePose.length) entry.bone_pose = bonePose;
    });
    return cloneHistoryState(state);
}

function historyStateKey(state) {
    return JSON.stringify(state);
}

function updateHistoryButtons() {
    const undoButton = document.getElementById("btn-undo");
    const redoButton = document.getElementById("btn-redo");
    if (undoButton) undoButton.disabled = historyPast.length === 0;
    if (redoButton) redoButton.disabled = historyFuture.length === 0;
}

function resetHistoryBaseline() {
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
    if (historyStateKey(next) === historyStateKey(historyCurrent)) return false;
    historyPast.push(historyCurrent);
    while (historyPast.length > HISTORY_LIMIT) historyPast.shift();
    historyFuture = [];
    historyCurrent = next;
    updateHistoryButtons();
    return true;
}

function scheduleHistoryCommit() {
    if (historyApplying) return;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(commitHistory, HISTORY_COMMIT_DELAY);
}

let historyRestoreToken = 0;

function applyHistoryState(state) {
    const next = cloneHistoryState(state);
    const token = ++historyRestoreToken;
    let attempts = 0;
    historyApplying = true;

    const finish = (completed) => {
        if (token !== historyRestoreToken) return;
        historyApplying = false;
        historyCurrent = next;
        updateHistoryButtons();
        markSceneDirty();
        if (!completed) console.warn("3D Poser history restore timed out waiting for asynchronous scene assets.");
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
    if (!historyPast.length || !historyCurrent) return false;
    clearTimeout(historyTimer);
    commitHistory();
    const previous = historyPast.pop();
    if (!previous) return false;
    historyFuture.push(historyCurrent);
    while (historyFuture.length > HISTORY_LIMIT) historyFuture.shift();
    applyHistoryState(previous);
    showStatus("Undo");
    return true;
}

function redoHistory() {
    if (!historyFuture.length || !historyCurrent) return false;
    clearTimeout(historyTimer);
    commitHistory();
    const next = historyFuture.pop();
    if (!next) return false;
    historyPast.push(historyCurrent);
    while (historyPast.length > HISTORY_LIMIT) historyPast.shift();
    applyHistoryState(next);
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
    reset: resetHistoryBaseline,
    canUndo: () => historyPast.length > 0,
    canRedo: () => historyFuture.length > 0,
    debugInfo: () => ({
        entries: historyPast.length,
        redoEntries: historyFuture.length,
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

// ComfyUI users expect Run to use the node's current state. Sync editor
// changes automatically after interactions settle; the manual Send button
// remains available as an explicit fallback.
let autoSyncEnabled = true;
let autoSyncTimer = null;
let autoSyncInFlight = false;
let autoSyncQueued = false;

async function autoSyncScene() {
    if (autoSyncInFlight) {
        autoSyncQueued = true;
        return;
    }
    autoSyncInFlight = true;
    try {
        await sendMemoryToNode();
    } catch (err) {
        console.warn("3D Poser auto-sync failed:", err);
    } finally {
        autoSyncInFlight = false;
        if (autoSyncQueued) {
            autoSyncQueued = false;
            markSceneDirty();
        }
    }
}

function markSceneDirty() {
    scheduleHistoryCommit();
    if (!autoSyncEnabled) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(autoSyncScene, 800);
}

window.Poser3DSceneChanged = markSceneDirty;

const autoSyncToggle = document.getElementById("autosync-toggle");
if (autoSyncToggle) {
    autoSyncEnabled = autoSyncToggle.checked;
    autoSyncToggle.addEventListener("change", () => {
        autoSyncEnabled = autoSyncToggle.checked;
        if (autoSyncEnabled) markSceneDirty();
    });
}

controls.addEventListener("end", markSceneDirty);
setTimeout(markSceneDirty, 1200);

const btnSendMemory = document.getElementById("btn-send-memory");
if (btnSendMemory) {
    btnSendMemory.addEventListener("click", async () => {
        const orig = btnSendMemory.innerHTML;
        btnSendMemory.textContent = "Sending...";
        try {
            const report = await sendMemoryToNode();
            if (report?.validation?.errors?.length) {
                showStatus(`Sent pose, but ${report.validation.errors[0]}`, "error");
            } else {
                showStatus("Sent to node!");
            }
        } catch { showStatus("Failed to update node", "error"); }
        finally { btnSendMemory.innerHTML = orig; }
    });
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

/**
 * Quick background-only synchronization
 */
async function syncBgWithBackend() {
    try {
        await sendMemoryToNode();
    } catch (e) {
        console.error("Error synchronizing background:", e);
    }
}

// ============================================================
// GENERATE (Queue)
// ============================================================
const btnGenerate = document.getElementById("btn-generate");
if (btnGenerate) {
    btnGenerate.addEventListener("click", async () => {
        const orig = btnGenerate.innerHTML;
        btnGenerate.textContent = "Sending...";
        btnGenerate.disabled = true;
        try {
            const preflight = validateSceneForSend();
            if (preflight.errors.length) {
                showStatus(preflight.errors[0], "error");
                showSendReport();
                return;
            }
            // Wait for the pose to reach the node before queueing, otherwise the
            // prompt can run with the previous frame still in memory.
            const sendReport = await sendMemoryToNode();
            if (sendReport?.validation?.errors?.length) {
                showStatus(sendReport.validation.errors[0], "error");
                showSendReport();
                return;
            }
            const parentApp = window.parent?.comfyAPI?.app?.app || window.parent?.app;
            if (parentApp?.queuePrompt) {
                parentApp.queuePrompt(0, 1);
                showStatus("Workflow queued!");
            } else {
                showStatus("ComfyUI context not detected.", "error");
            }
        } catch {
            showStatus("Failed to update node", "error");
        } finally {
            btnGenerate.innerHTML = orig;
            btnGenerate.disabled = false;
        }
    });
}

// ============================================================
// CLEAR SCENE MODAL
// ============================================================
const btnClear        = document.getElementById("btn-clear");
const modal           = document.getElementById("clear-modal");
const btnCancel       = document.getElementById("btn-cancel");
const btnConfirmClear = document.getElementById("btn-confirm-clear");

if (btnClear  && modal) btnClear.addEventListener("click",  () => modal.classList.add("active"));
if (btnCancel && modal) btnCancel.addEventListener("click", () => modal.classList.remove("active"));

if (btnConfirmClear && modal) {
    btnConfirmClear.addEventListener("click", () => {
        modal.classList.remove("active");

        [...sceneRegistry].forEach(removeRegistryItem);
        sceneRegistry.length = 0;
        setActiveItem(null);
        setDesiredCharacterCount(0);

        isDragging = false;
        dragTarget = null;
        controls.enabled = true;

        pruneRetainedOrphanedAssets();
        refreshSceneGraph();

        fetch("/Poser3D/ClearGLB", { method: "POST" }).catch(() => {});
        markSceneDirty();
        showStatus("Scene cleared successfully!");
    });
}

// ============================================================
// QUICK START ONBOARDING
// ============================================================
const quickstartOverlay = document.getElementById("quickstart-overlay");
const btnQuickstart = document.getElementById("btn-quickstart");
const btnQuickstartClose = document.getElementById("btn-quickstart-close");
const QUICKSTART_STORAGE_KEY = "poser3d_quickstart_seen_v1";

function openQuickstart() {
    if (!quickstartOverlay) return;
    quickstartOverlay.classList.add("active");
    quickstartOverlay.setAttribute("aria-hidden", "false");
}

function closeQuickstart() {
    if (!quickstartOverlay) return;
    quickstartOverlay.classList.remove("active");
    quickstartOverlay.setAttribute("aria-hidden", "true");
    try { localStorage.setItem(QUICKSTART_STORAGE_KEY, "1"); } catch (e) { /* storage may be unavailable in embedded contexts */ }
}

if (btnQuickstart) btnQuickstart.addEventListener("click", openQuickstart);
if (btnQuickstartClose) btnQuickstartClose.addEventListener("click", closeQuickstart);
if (quickstartOverlay) {
    quickstartOverlay.addEventListener("click", (event) => {
        if (event.target === quickstartOverlay) closeQuickstart();
    });
    window.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && quickstartOverlay.classList.contains("active")) closeQuickstart();
    });
    try {
        if (!localStorage.getItem(QUICKSTART_STORAGE_KEY)) setTimeout(openQuickstart, 700);
    } catch (e) {
        // Embedded browsers can deny localStorage; the button remains available.
    }
}

// ============================================================
// BACKGROUND PLATE — background image with export option
// ============================================================
const bgUploadInput      = document.getElementById("bg-upload");
const btnBgLoad          = document.getElementById("btn-bg-load");
const btnBgRemove        = document.getElementById("btn-bg-remove");
const btnBgExportToggle  = document.getElementById("btn-bg-export-toggle");

let bgExportEnabled = false; // false = visual only, true = include in export
let currentBgBase64 = "";   // Background base64 for the separate output
let currentBgAsset = null;  // Portable workflow metadata for the background image

if (btnBgLoad && bgUploadInput) {
    btnBgLoad.addEventListener("click", () => bgUploadInput.click());

    bgUploadInput.addEventListener("change", (e) => {
        const file = e.target.files[0];
        if (!file) return;

        // Convert to Base64 to synchronize with the node
        const reader = new FileReader();
        reader.onload = (re) => {
            const previousBackgroundId = currentBgAsset?.id || null;
            currentBgBase64 = String(re.target.result || "");
            currentBgAsset = {
                id: `background-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
                kind: "background",
                name: file.name.replace(/\.[^/.]+$/, "") || "background",
                file_name: file.name,
                mime_type: file.type || "image/png",
                size: file.size || 0,
                portable: file.size <= PORTABLE_ASSET_FILE_LIMIT,
                omitted_reason: file.size <= PORTABLE_ASSET_FILE_LIMIT ? "" : `File exceeds the ${Math.round(PORTABLE_ASSET_FILE_LIMIT / 1024 / 1024)} MiB per-asset workflow embedding limit.`,
                data_url: currentBgBase64
            };
            portableAssets.set(currentBgAsset.id, currentBgAsset);
            unretainOrphanedAsset(currentBgAsset.id);
            if (previousBackgroundId && previousBackgroundId !== currentBgAsset.id) retainOrphanedAsset(previousBackgroundId);
            // Immediately synchronize with the server for the node secondary output
            syncBgWithBackend();
            markSceneDirty();
        };
        reader.readAsDataURL(file);

        const url = URL.createObjectURL(file);
        const loader = new THREE.TextureLoader();
        loader.load(url, (texture) => {
            URL.revokeObjectURL(url);
            if (currentBgAsset) {
                currentBgAsset.width = texture.image?.naturalWidth || texture.image?.width || null;
                currentBgAsset.height = texture.image?.naturalHeight || texture.image?.height || null;
            }
            scene.background = texture;
            if (btnBgRemove)       btnBgRemove.style.display       = "";
            if (btnBgExportToggle) btnBgExportToggle.style.display = "";
            updateBackgroundControls(true);
            btnBgLoad.style.opacity = "0.65";
            showStatus(`Background '${file.name}' loaded.`);
        }, undefined, () => {
            URL.revokeObjectURL(url);
            showStatus("Failed to load the background image.", "error");
        });

        e.target.value = "";
    });
}

if (btnBgExportToggle) {
    btnBgExportToggle.addEventListener("click", () => {
        bgExportEnabled = !bgExportEnabled;
        if (bgExportEnabled) {
            btnBgExportToggle.classList.add("bg-export-toggle--on");
            btnBgExportToggle.title = "Background INCLUDED in export — click to disable";
            showStatus("Background will be INCLUDED in exports!");
        } else {
            btnBgExportToggle.classList.remove("bg-export-toggle--on");
            btnBgExportToggle.title = "Include background in export for ComfyUI";
            showStatus("Background is now only a visual guide.");
        }
        markSceneDirty();
    });
}

if (btnBgRemove) {
    btnBgRemove.addEventListener("click", () => {
        scene.background = SCENE_BG_SOLID;
        currentBgBase64 = ""; // Clear the background reference
        if (currentBgAsset) retainOrphanedAsset(currentBgAsset.id);
        currentBgAsset = null;
        syncBgWithBackend(); // Synchronize the removal (sends an empty string)
        markSceneDirty();
        
        if (btnBgLoad)          btnBgLoad.style.opacity          = "";
        if (btnBgRemove)        btnBgRemove.style.display        = "none";
        if (btnBgExportToggle)  btnBgExportToggle.style.display  = "none";
        updateBackgroundControls(false);
        // Reset the toggle when removing the background
        bgExportEnabled = false;
        btnBgExportToggle.classList.remove("bg-export-toggle--on");
        showStatus("Background removed.");
    });
}

// ============================================================
// CAMERA DISTANCE HUD
// ============================================================
const hudDistVal = document.getElementById("hud-dist-val");
const hudFill    = document.getElementById("hud-fill");
const HUD_MAX_DIST = 30; // Three.js units (scene meters)

function updateHUD() {
    if (!hudDistVal || !hudFill) return;
    const dist = camera.position.distanceTo(controls.target);
    hudDistVal.textContent = dist.toFixed(2);
    const pct = Math.min((dist / HUD_MAX_DIST) * 100, 100);
    hudFill.style.width = pct + "%";

    // Bar color: green → amber → red with distance
    hudFill.dataset.level = pct < 40 ? "near" : (pct < 75 ? "mid" : "far");
}

// ============================================================
// ANIMATION LOOP
// ============================================================
function animate() {
    requestAnimationFrame(animate);
    if (document.hidden) return;
    controls.update();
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
