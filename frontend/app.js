function poser3dStorageSet(key, value) {
    try {
        localStorage.setItem(key, String(value));
    } catch (_) {}
}
window.poser3dStorageSet = poser3dStorageSet;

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
    renderCamera.zoom = camera.zoom;
    renderCamera.aspect = camera.aspect;
    renderCamera.near = camera.near;
    renderCamera.far = camera.far;
    renderCamera.isOrthographicCamera = !!camera.isOrthographicCamera;
    renderCamera.isPerspectiveCamera = !renderCamera.isOrthographicCamera;
    if (renderCamera.userData) {
        delete renderCamera.userData.poser3dLockedOrthoHalfHeight;
    }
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
    if (renderCamera.userData) {
        if (next && renderCamera.isOrthographicCamera) {
            const lockedHalfH = renderCamera.top > 0
                ? renderCamera.top
                : Number(renderCamera.userData.poser3dLastOrthoHalfHeight || 0);
            if (lockedHalfH > 0) {
                renderCamera.userData.poser3dLockedOrthoHalfHeight = lockedHalfH;
            }
        } else if (!next) {
            delete renderCamera.userData.poser3dLockedOrthoHalfHeight;
        }
    }
    syncRenderCameraState();
    window.LensCamera?.refreshUI?.({ notify: false });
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
        zoom: renderCamera.zoom || 1,
        ortho_half_height: renderCamera.isOrthographicCamera
            ? (renderCamera.userData?.poser3dLockedOrthoHalfHeight || renderCamera.top || 0)
            : undefined,
        aspect: renderCamera.aspect
    };
}

function flushCameraDamping() {
    if (typeof controls === "undefined" || !controls || typeof controls.update !== "function") return false;
    const prevDamping = controls.enableDamping;
    controls.enableDamping = false;
    let moved = false;
    try {
        moved = Boolean(controls.update());
    } finally {
        controls.enableDamping = prevDamping;
    }
    camera.updateMatrixWorld(true);
    return moved;
}

function prepareSceneForDirectRender() {
    flushCameraDamping();
    if (typeof applySceneConstraints === "function") applySceneConstraints();
    if (typeof updateLayoutAids === "function") updateLayoutAids();
    syncRenderCameraState();
    window.SkeletonRig?.updateFrame?.();
}

let depthFloorEnabled = true;

function captureRenderControlBundle(options = {}) {
    prepareSceneForDirectRender();
    return window.Poser3DControlPasses?.capture({
        scene,
        camera: renderCamera,
        renderer,
        registry: sceneRegistry,
        width: options.width || targetWidth,
        height: options.height || targetHeight,
        includeFloorInDepth: typeof options.includeFloorInDepth === "boolean" ? options.includeFloorInDepth : depthFloorEnabled,
        floorCenter: { x: renderCamera.position.x || 0, z: renderCamera.position.z || 0 }
    }) || null;
}

const depthFloorToggle = document.getElementById("depth-floor-toggle");
if (depthFloorToggle) {
    depthFloorEnabled = depthFloorToggle.checked;
    depthFloorToggle.addEventListener("change", () => {
        depthFloorEnabled = depthFloorToggle.checked;
        if (typeof markSceneDirty === "function") markSceneDirty();
    });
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
dirLight.shadow.camera.left = -7;
dirLight.shadow.camera.right = 7;
dirLight.shadow.camera.top = 7;
dirLight.shadow.camera.bottom = -7;
dirLight.shadow.camera.near = 0.5;
dirLight.shadow.camera.far = 30;
dirLight.shadow.camera.updateProjectionMatrix();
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
plane.userData.poser3dGroundPlane = true;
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

const planVisibleIds = new Set();

function updatePlanLabels() {
    if (!planLabelsEl) return;
    planLabelsEl.hidden = !planViewEnabled;
    if (!planViewEnabled) {
        if (planLabelElements.size > 0) {
            planLabelElements.forEach((label) => label.remove());
            planLabelElements.clear();
        }
        return;
    }

    const rect = renderer.domElement.getBoundingClientRect();
    planVisibleIds.clear();
    sceneRegistry.forEach((item) => {
        if (!item?.root || item.root.visible === false) return;
        const id = String(item.id);
        planVisibleIds.add(id);
        let label = planLabelElements.get(id);
        if (!label) {
            label = document.createElement("div");
            label.className = "scene-plan-label";
            planLabelElements.set(id, label);
            planLabelsEl.appendChild(label);
        }
        if (label.textContent !== item.name) label.textContent = item.name;
        item.root.getWorldPosition(planLabelWorldPosition);
        planLabelWorldPosition.project(camera);
        const outside = planLabelWorldPosition.z < -1 || planLabelWorldPosition.z > 1;
        const x = Math.round(rect.left + (planLabelWorldPosition.x + 1) * rect.width / 2);
        const y = Math.round(rect.top + (1 - planLabelWorldPosition.y) * rect.height / 2);
        const nextDisplay = outside ? "none" : "";
        if (label.style.display !== nextDisplay) label.style.display = nextDisplay;
        if (!outside) {
            const nextLeft = `${x}px`;
            const nextTop = `${y}px`;
            if (label.style.left !== nextLeft) label.style.left = nextLeft;
            if (label.style.top !== nextTop) label.style.top = nextTop;
        }
    });

    for (const [id, label] of planLabelElements.entries()) {
        if (!planVisibleIds.has(id)) {
            label.remove();
            planLabelElements.delete(id);
        }
    }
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

function characterWorldForwardXZ(item) {
    const forward = new THREE.Vector3(0, 0, 1);
    if (!item?.root) return forward;
    item.root.updateWorldMatrix(true, true);
    if (item.isPoserCharacter) {
        let hips = null;
        let neck = null;
        let leftShoulder = null;
        let rightShoulder = null;
        item.root.traverse((obj) => {
            if (!obj.isBone) return;
            const norm = String(obj.name || "").toLowerCase().replace(/^mixamorig\d*:/, "").replace(/[\s_:\-.]/g, "");
            if (!hips && (norm === "hips" || norm === "pelvis" || norm === "j_bip_c_hips" || norm === "jbipchips")) hips = obj;
            else if (!neck && (norm === "neck" || norm === "neck01" || norm === "jbipcneck")) neck = obj;
            else if (!leftShoulder && (norm === "shoulderl" || norm === "leftshoulder" || norm === "upperarml" || norm === "jbiplupperarm")) leftShoulder = obj;
            else if (!rightShoulder && (norm === "shoulderr" || norm === "rightshoulder" || norm === "upperarmr" || norm === "jbiprupperarm")) rightShoulder = obj;
        });
        if (hips && neck && leftShoulder && rightShoulder) {
            const pHips = hips.getWorldPosition(new THREE.Vector3());
            const pNeck = neck.getWorldPosition(new THREE.Vector3());
            const pL = leftShoulder.getWorldPosition(new THREE.Vector3());
            const pR = rightShoulder.getWorldPosition(new THREE.Vector3());
            const up = pNeck.sub(pHips);
            const lateral = pR.sub(pL);
            if (up.lengthSq() > 1e-6 && lateral.lengthSq() > 1e-6) {
                up.normalize();
                lateral.normalize();
                const torsoFwd = new THREE.Vector3().crossVectors(up, lateral);
                torsoFwd.y = 0;
                if (torsoFwd.lengthSq() > 1e-6) return torsoFwd.normalize();
            }
        }
    }
    const worldQuat = item.root.getWorldQuaternion(new THREE.Quaternion());
    forward.applyQuaternion(worldQuat);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) return new THREE.Vector3(0, 0, 1);
    return forward.normalize();
}

function cameraRelativeYawDegrees(item, activeCamera) {
    const cam = activeCamera || (typeof renderCamera !== "undefined" ? renderCamera : null) || camera;
    if (!item?.root || !cam) return objectYawDegrees(item);
    item.root.updateWorldMatrix(true, true);
    cam.updateMatrixWorld(true);
    let toCam;
    if (cam.isOrthographicCamera) {
        toCam = cam.getWorldDirection(new THREE.Vector3()).negate();
    } else {
        const charPos = item.root.getWorldPosition(new THREE.Vector3());
        const camPos = cam.getWorldPosition(new THREE.Vector3());
        toCam = camPos.sub(charPos);
    }
    toCam.y = 0;
    if (toCam.lengthSq() < 1e-6) return objectYawDegrees(item);
    toCam.normalize();
    const fwd = characterWorldForwardXZ(item);
    const dot = THREE.MathUtils.clamp(toCam.dot(fwd), -1, 1);
    const crossY = toCam.z * fwd.x - toCam.x * fwd.z;
    return normalizeYawDegrees(THREE.MathUtils.radToDeg(Math.atan2(crossY, dot)));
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
    cameraYawDegrees: cameraRelativeYawDegrees,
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
    item.root.updateMatrixWorld(true);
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

// ============================================================
// INSERT GLTF INTO SCENE
// ============================================================
function insertGLTFIntoScene(gltf, modelName = "Model", isFallback = false, storageName = modelName, assetId = null, sourceFileName = null, options = {}) {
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
    window.Poser3DAutoRigBinding?.consumeSceneRestore?.(item, options);
    item.humanoidRig = window.Poser3DHumanoidRig?.build?.(rootGroup, item.boneMap) || null;
    window.dispatchEvent(new CustomEvent("poser3d:humanoid-rig-changed"));
    if (item === activeItem) window.Poser3DProportions?.refresh?.(item);
    item.assetReport = inspectLoadedAsset(gltf, rootGroup, assetId, storageName, item.boneMap, sourceFileName, { objectKind: options.autoRigObjectKind || null });
    applyMaterialModeToItem(item, currentMaterialMode());
    window.Poser3DAnimation?.refreshUI?.();
    window.Poser3DBoneMappingUI?.refreshButton?.();
    window.Poser3DAutoRigUI?.refreshButton?.();

    if (!isFallback) showStatus(`${modelName} loaded!`);
    if (options.markDirty !== false) markSceneDirty();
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
const pendingBodyPoseTimers = new Set();

window.Poser3DCancelPendingBodyPoses = () => {
    pendingBodyPoseTimers.forEach((timerId) => clearTimeout(timerId));
    pendingBodyPoseTimers.clear();
};
const characterPoseMutationSerials = new Map();
const characterLoadState = new Map();

function characterPoseSerial(characterIndex) {
    return characterPoseMutationSerials.get(Number(characterIndex) || 0) || 0;
}

window.addEventListener("poser3d:bone-pose-changed", () => {
    const idx = Number(activeItem?.characterIndex) || 0;
    characterPoseMutationSerials.set(idx, characterPoseSerial(idx) + 1);
});

const bodySelector = document.getElementById('body-selector');
const characterCountSelector = document.getElementById('character-count');
const childSizeGroup = document.getElementById('child-size-group');
const childSizeSlider = document.getElementById('child-size');
const childSizeValue = document.getElementById('child-size-value');

function childSizeTarget() {
    return activeItem?.isPoserCharacter && activeItem.bodyVariant === 'child' ? activeItem : null;
}

function proportionHeightFactor(item) {
    const factor = window.Poser3DProportions?.effectiveHeight?.(item?.proportions);
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

function updateChildSizeControls() {
    if (!childSizeGroup || !childSizeSlider || !childSizeValue) return;
    const target = childSizeTarget();
    childSizeGroup.hidden = !target;
    if (!target) return;
    const percent = Math.round(((target.root.scale.y || 1) / proportionHeightFactor(target)) * 100);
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
    const heightFactor = proportionHeightFactor(item);
    const nextScale = clamped * heightFactor;
    const baseHalfHeight = item.baseHalfHeight || 0.875;
    const bottomY = item.root.position.y - baseHalfHeight * (item.root.scale.y || 1);
    item.root.scale.setScalar(nextScale);
    item.root.position.y = bottomY + baseHalfHeight * nextScale;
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
            quaternion: quaternionMetadata(window.Poser3DAutoRigInspect?.authoritativeQuaternion?.(object) || object.quaternion),
            scale: vectorMetadata(object.scale)
        });
    });
    return bones;
}

function applyBonePose(root, bones) {
    if (!root || !Array.isArray(bones)) return 0;
    window.Poser3DAutoRigInspect?.externalPoseApplied?.(root);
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
    const ownerItem = sceneRegistry.find((entry) => entry.root === root);
    if (ownerItem) {
        ownerItem.proportionPositionBase = null;
        ownerItem.proportionScaleBase = null;
    }
    if (applied) {
        root.updateMatrixWorld(true);
        if (!window.Poser3DIsRestoring?.()) markSceneDirty();
    }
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
    const poseSerialAtLoad = characterPoseSerial(characterIndex);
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
        if (options.proportions && typeof options.proportions === "object") {
            item.proportions = window.Poser3DProportions?.normalize?.(options.proportions) || { ...options.proportions };
        }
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
            const preservedId = options.existingObjectId || options.replaceItem.id;
            removeRegistryItem(options.replaceItem);
            if (preservedId) adoptObjectId(item, preservedId);
            setActiveItem(item);
        }

        // Apply after the rig observer rescans so it snapshots the rest pose
        // for reset before the restored or transferred pose is applied.
        if (pose) {
            const applyPoseIfUnchanged = () => {
                if (characterPoseSerial(characterIndex) === poseSerialAtLoad) applyBonePose(item.root, pose);
            };
            [400, 1000].forEach((delay) => {
                const timerId = setTimeout(() => {
                    pendingBodyPoseTimers.delete(timerId);
                    applyPoseIfUnchanged();
                }, delay);
                pendingBodyPoseTimers.add(timerId);
            });
        }
        if (resetCamera) {
            controls.target.set(0, 0.86, 0);
            camera.position.set(0.70, 1.05, 5.10);
            controls.update();
        }
        refreshSceneGraph();
        enforceCharacterCount(desiredBuiltInCharacterCount);
        if (typeof scheduleStartupHistoryBaseline === "function") {
            scheduleStartupHistoryBaseline(120);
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
    const proportions = item.proportions ? { ...item.proportions } : null;
    const position = vectorMetadata(item.root.position);
    const scale = vectorMetadata(item.root.scale);
    const crossingChildBoundary = (item.bodyVariant === 'child') !== (key === 'child');
    if (crossingChildBoundary) {
        const nextScale = (BODY_VARIANTS[key].defaultScale || 1) * proportionHeightFactor(item);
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
        existingObjectId: item.id,
        proportions,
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
// USER MODEL UPLOAD
// ============================================================
const modelUploadInput = document.getElementById("model-upload");
const btnLoadModel = document.getElementById("btn-load");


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
                .then(d => {
                    if (d.status === "success") {
                        if (d.url && typeof portableAssets !== "undefined") {
                            portableAssets.forEach((entry) => {
                                if (entry && entry.id !== asset.id && entry.source_url === d.url) {
                                    entry.source_url = "";
                                    if (!entry.data_url) entry.omitted_reason = "Replaced by a newer uploaded model.";
                                }
                            });
                        }
                        showStatus(`${modelName} saved permanently!`);
                    }
                })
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
let dragHistoryBatching = false;
let dragPointerId = null;

function setMouseFromEvent(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || isDragging) return;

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
        if (window.Poser3DHistory && typeof window.Poser3DHistory.beginBatch === "function") {
            dragHistoryBatching = window.Poser3DHistory.beginBatch() === true;
        }
        dragPointerId = e.pointerId;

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

function finishObjectDrag(e) {
    if (!isDragging) return;
    if (e && typeof e.pointerId !== "undefined" && e.pointerId !== dragPointerId) return;
    isDragging = false;
    dragTarget = null;
    dragVertical = false;
    dragPointerId = null;
    controls.enabled = true;
    markSceneDirty();
    if (dragHistoryBatching && window.Poser3DHistory && typeof window.Poser3DHistory.endBatch === "function") {
        window.Poser3DHistory.endBatch();
    }
    dragHistoryBatching = false;
}

window.addEventListener("pointerup", finishObjectDrag);
window.addEventListener("pointercancel", finishObjectDrag);

window.addEventListener("pointermove", (e) => {
    if (!isDragging || !dragTarget || e.pointerId !== dragPointerId) return;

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
    window.LensCamera?.syncRenderTargetSize?.();

    const shownW = targetWidth  * scale;
    const shownH = targetHeight * scale;
    renderer.domElement.style.position = "absolute";
    renderer.domElement.style.width  = `${shownW}px`;
    renderer.domElement.style.height = `${shownH}px`;
    renderer.domElement.style.left   = `${(availW - shownW) / 2}px`;
    renderer.domElement.style.top    = `${topReserve + (availH - shownH) / 2}px`;
    if (typeof window.Poser3DRequestRender === "function") {
        window.Poser3DRequestRender("resolution");
    }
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
    flushCameraDamping();
    syncRenderCameraState();
    markSceneDirty();
    if (renderCameraLocked) {
        showStatus(`${label} (Render cam locked — output unchanged)`, "error");
    } else {
        showStatus(label);
    }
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
    sync: syncRenderCameraState,
    flushDamping: flushCameraDamping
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
        window.dispatchEvent(new CustomEvent("poser3d:lighting-changed"));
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
// EXPORT HELPER — respects the background export toggle
// ============================================================
function renderForExport() {
    window.Poser3DAnimation?.pauseAll?.();
    prepareSceneForDirectRender();
    window.LensCamera?.syncRenderTargetSize?.();
    const draw = () => {
        const helperWasVisible = renderCameraHelper.visible;
        const layoutAidVisibility = [...layoutAidHelpers.values()].map((helper) => helper.visible);
        renderCameraHelper.visible = false;
        [...layoutAidHelpers.values()].forEach((helper) => { helper.visible = false; });
        window.Poser3DStudioTools?.setExportHidden?.(true);
        window.Poser3DAutoRigPreview?.setExportHidden?.(true);
        window.Poser3DFreeformRigEditor?.setExportHidden?.(true);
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
            window.Poser3DStudioTools?.setExportHidden?.(false);
            window.Poser3DAutoRigPreview?.setExportHidden?.(false);
            window.Poser3DFreeformRigEditor?.setExportHidden?.(false);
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
let POSER3D_NODE_ID = new URLSearchParams(window.location.search).get("node_id") || "";
let _nodeIdResolve = null;
window.addEventListener("message", (event) => {
    if (event.data?.type === "poser3d:node_id") {
        POSER3D_NODE_ID = String(event.data.node_id ?? "");
        if (_nodeIdResolve) {
            const r = _nodeIdResolve;
            _nodeIdResolve = null;
            r(POSER3D_NODE_ID);
        }
        return;
    }
    if (event.data?.type === "poser3d:flush_sync") {
        const requestId = event.data.request_id || "";
        flushSyncForQueue()
            .then(() => {
                event.source?.postMessage?.({ type: "poser3d:flush_done", request_id: requestId, ok: true }, "*");
            })
            .catch((err) => {
                event.source?.postMessage?.({ type: "poser3d:flush_done", request_id: requestId, ok: false, error: String(err?.message || err) }, "*");
            });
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
// POP-OUT SEPARATE BROWSER WINDOW SYNC
// ============================================================
const POSER3D_WINDOW_ID = `p3d_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const POPOUT_SESSION_ID = (() => {
    try {
        return new URLSearchParams(window.location.search).get("session_id") || "";
    } catch {
        return "";
    }
})();
const IS_POPOUT_WINDOW = (() => {
    try {
        const params = new URLSearchParams(window.location.search);
        return params.get("popout") === "1" || window.self === window.top;
    } catch {
        return true;
    }
})();
const poser3dSyncChannel = typeof BroadcastChannel === "function"
    ? new BroadcastChannel("poser3d-window-sync")
    : null;
const popoutSessionStorageKey = (nid) => "poser3d_popout_session_" + (nid || "default");
let linkedPopoutWindow = null;
let linkedPopoutSessionId = "";
let pendingPopoutHandoffScene = null;

(() => {
    const btnPopout = document.getElementById("btn-popout-window");
    const popoutBadge = document.getElementById("popout-link-badge");
    let popoutHandoffReceived = false;

    const applyPopoutHandoff = (scene) => {
        if (popoutHandoffReceived || !scene || typeof scene !== "object") return;
        popoutHandoffReceived = true;
        if (typeof beginSceneRestore === "function") {
            beginSceneRestore(scene, { markDirty: false });
        } else if (typeof restoreSceneState === "function") {
            restoreSceneState(scene);
        }
        showStatus?.("Loaded scene from ComfyUI node");
    };

    if (IS_POPOUT_WINDOW) {
        if (btnPopout) btnPopout.hidden = true;
        if (popoutBadge) {
            popoutBadge.hidden = false;
            popoutBadge.textContent = (POSER3D_NODE_ID && POPOUT_SESSION_ID)
                ? `Linked · Node #${POSER3D_NODE_ID}`
                : "Standalone window";
        }
        if (POPOUT_SESSION_ID) {
            const requestHandoff = () => {
                if (popoutHandoffReceived) return;
                const payload = {
                    type: "poser3d:popout_ready",
                    sender_id: POSER3D_WINDOW_ID,
                    session_id: POPOUT_SESSION_ID,
                    node_id: POSER3D_NODE_ID
                };
                poser3dSyncChannel?.postMessage(payload);
                try {
                    window.opener?.postMessage?.(payload, window.location.origin);
                } catch { /* cross-origin or closed opener */ }
            };
            setTimeout(requestHandoff, 120);
            setTimeout(requestHandoff, 450);
        }
    } else if (btnPopout) {
        ensureNodeId().then((nid) => {
            if (!linkedPopoutSessionId) {
                try {
                    linkedPopoutSessionId = sessionStorage.getItem(popoutSessionStorageKey(nid)) || "";
                } catch { /* storage disabled */ }
            }
        });
        btnPopout.addEventListener("click", async () => {
            if (linkedPopoutWindow && !linkedPopoutWindow.closed) {
                linkedPopoutWindow.focus();
                return;
            }
            const nid = await ensureNodeId();
            linkedPopoutSessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            try {
                sessionStorage.setItem(popoutSessionStorageKey(nid), linkedPopoutSessionId);
            } catch { /* storage disabled */ }
            pendingPopoutHandoffScene = typeof buildSceneMetadata === "function"
                ? buildSceneMetadata(nid, { includePortableAssets: true })
                : null;
            const url = `/poser3d_ui/index.html?node_id=${encodeURIComponent(nid || "")}&popout=1&session_id=${encodeURIComponent(linkedPopoutSessionId)}`;
            const targetName = `poser3d_node_${linkedPopoutSessionId}`;
            const win = window.open(url, targetName);
            if (win) {
                linkedPopoutWindow = win;
            } else if (typeof showStatus === "function") {
                showStatus("Pop-up blocked — allow pop-ups or open /poser3d_ui/index.html directly.", "error");
            }
        });
    }

    const handleSyncMessage = (msg, sourceWindow) => {
        if (!msg || msg.sender_id === POSER3D_WINDOW_ID) return;
        if (IS_POPOUT_WINDOW && POPOUT_SESSION_ID && msg.type === "poser3d:popout_handoff") {
            if (msg.session_id === POPOUT_SESSION_ID) {
                applyPopoutHandoff(msg.scene);
            }
            return;
        }
        if (!IS_POPOUT_WINDOW && linkedPopoutSessionId && msg.session_id === linkedPopoutSessionId) {
            if (msg.type === "poser3d:popout_ready") {
                const handoffScene = pendingPopoutHandoffScene || (
                    typeof buildSceneMetadata === "function"
                        ? buildSceneMetadata(POSER3D_NODE_ID, { includePortableAssets: true })
                        : null
                );
                if (handoffScene) {
                    const reply = {
                        type: "poser3d:popout_handoff",
                        sender_id: POSER3D_WINDOW_ID,
                        session_id: linkedPopoutSessionId,
                        scene: handoffScene
                    };
                    poser3dSyncChannel?.postMessage(reply);
                    try {
                        sourceWindow?.postMessage?.(reply, window.location.origin);
                    } catch { /* ignore */ }
                }
                return;
            }
            if (msg.type === "poser3d:popout_sent") {
                sceneDirtySinceLastSync = false;
                autoSyncQueued = false;
                if (msg.scene) {
                    pendingPopoutHandoffScene = msg.scene;
                }
                if (msg.scene && window.parent && window.parent !== window) {
                    window.parent.postMessage({ type: "poser3d:scene_state", scene: msg.scene }, "*");
                }
                if (msg.scene && typeof beginSceneRestore === "function") {
                    beginSceneRestore(msg.scene, { markDirty: false });
                } else if (msg.scene && typeof restoreSceneState === "function") {
                    restoreSceneState(msg.scene);
                }
                return;
            }
            if (msg.type === "poser3d:trigger_queue") {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({ type: "poser3d:trigger_queue", node_id: POSER3D_NODE_ID }, "*");
                }
            }
        }
    };

    if (poser3dSyncChannel) {
        poser3dSyncChannel.addEventListener("message", (event) => handleSyncMessage(event.data, null));
    }
    window.addEventListener("message", (event) => {
        if (event.origin === window.location.origin && event.data?.type?.startsWith("poser3d:popout_")) {
            handleSyncMessage(event.data, event.source);
        }
    });
})();

// ============================================================
// ============================================================
// SEND TO NODE MEMORY
// ============================================================
async function sendMemoryToNode() {
    if (autoSyncTimer) {
        clearTimeout(autoSyncTimer);
        autoSyncTimer = null;
    }
    sceneDirtySinceLastSync = false;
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
    if (!window.Poser3DIsRestoring?.()) {
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: "poser3d:scene_state", scene: workflowSceneMetadata }, "*");
        }
        if (IS_POPOUT_WINDOW && POPOUT_SESSION_ID && poser3dSyncChannel) {
            poser3dSyncChannel.postMessage({
                type: "poser3d:popout_sent",
                sender_id: POSER3D_WINDOW_ID,
                session_id: POPOUT_SESSION_ID,
                node_id: node_id,
                scene: workflowSceneMetadata
            });
        }
    }
    return sendReport;
}


// ComfyUI users expect Run to use the node's current state. Sync editor
// changes automatically after interactions settle; the manual Send button
// remains available as an explicit fallback.
let autoSyncEnabled = true;
let autoSyncTimer = null;
let autoSyncInFlight = false;
let autoSyncQueued = false;
let autoSyncPromise = null;
let sceneDirtySinceLastSync = true;

async function autoSyncScene() {
    if (autoSyncInFlight) {
        autoSyncQueued = true;
        return;
    }
    autoSyncInFlight = true;
    const run = (async () => {
        try {
            await sendMemoryToNode();
        } catch (err) {
            console.warn("3D Poser auto-sync failed:", err);
        } finally {
            autoSyncInFlight = false;
            autoSyncPromise = null;
            if (autoSyncQueued) {
                autoSyncQueued = false;
                markSceneDirty({ history: false });
            }
        }
    })();
    autoSyncPromise = run;
    await run;
}

async function flushSyncForQueue() {
    const moved = flushCameraDamping();
    if (moved) sceneDirtySinceLastSync = true;
    if (autoSyncTimer) {
        clearTimeout(autoSyncTimer);
        autoSyncTimer = null;
    }
    if (autoSyncInFlight && autoSyncPromise) {
        try {
            await autoSyncPromise;
        } catch {
            // Keep going so we still attempt a fresh send if dirty.
        }
    }
    if (sceneDirtySinceLastSync || autoSyncQueued || moved) {
        autoSyncQueued = false;
        await sendMemoryToNode();
    }
}

function markSceneDirty(options = {}) {
    sceneDirtySinceLastSync = true;
    if (typeof window.Poser3DRequestRender === "function") {
        window.Poser3DRequestRender("scene-change");
    }
    if (options.history !== false) scheduleHistoryCommit();
    if (!autoSyncEnabled) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(autoSyncScene, 250);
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
            const parentApp = window.parent?.comfyAPI?.app?.app
                || window.parent?.app
                || window.opener?.parent?.comfyAPI?.app?.app
                || window.opener?.parent?.app
                || window.opener?.comfyAPI?.app?.app
                || window.opener?.app;
            if (parentApp?.queuePrompt) {
                parentApp.queuePrompt(0, 1);
                showStatus("Workflow queued!");
            } else if (IS_POPOUT_WINDOW && POPOUT_SESSION_ID && poser3dSyncChannel) {
                poser3dSyncChannel.postMessage({
                    type: "poser3d:trigger_queue",
                    sender_id: POSER3D_WINDOW_ID,
                    session_id: POPOUT_SESSION_ID,
                    node_id: await ensureNodeId()
                });
                showStatus("Sent & queued in ComfyUI!");
            } else {
                showStatus("Pose sent to ComfyUI! Click Queue Prompt in ComfyUI to render.");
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
const bgOpacitySlider    = document.getElementById("bg-opacity-slider");

let bgExportEnabled = false; // false = visual only, true = include in export
let currentBgBase64 = "";   // Background base64 for the separate output
let currentBgAsset = null;  // Portable workflow metadata for the background image
let currentBgImage = null;  // Decoded HTMLImageElement/canvas source for opacity compositing
let bgOpacity = 1.0;

function applyBackgroundTextureWithOpacity(imageSource = currentBgImage) {
    if (!imageSource) return;
    currentBgImage = imageSource;
    const width = imageSource.naturalWidth || imageSource.width || 1;
    const height = imageSource.naturalHeight || imageSource.height || 1;
    const alpha = Math.max(0.1, Math.min(1.0, Number(bgOpacity) || 1.0));
    if (alpha >= 0.999 && imageSource instanceof THREE.Texture) {
        scene.background = imageSource;
    } else {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = `#${SCENE_BG_SOLID.getHexString()}`;
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = alpha;
        ctx.drawImage(imageSource.image || imageSource, 0, 0, width, height);
        const tex = new THREE.CanvasTexture(canvas);
        if (scene.background && scene.background !== SCENE_BG_SOLID && scene.background !== currentBgImage) {
            scene.background.dispose?.();
        }
        scene.background = tex;
    }
    if (typeof window.Poser3DRequestRender === "function") {
        window.Poser3DRequestRender("background-opacity");
    }
}

function setBackgroundOpacity(value, options = {}) {
    const clamped = Math.max(0.1, Math.min(1.0, Number(value) || 1.0));
    bgOpacity = clamped;
    if (bgOpacitySlider) bgOpacitySlider.value = String(Math.round(clamped * 100));
    if (currentBgImage) applyBackgroundTextureWithOpacity(currentBgImage);
    if (options.markDirty !== false) markSceneDirty();
    return bgOpacity;
}

function loadBackgroundFromDataUrl(dataUrl, fileName) {
    if (typeof dataUrl !== "string" || !dataUrl) return false;
    const previousBackgroundId = currentBgAsset?.id || null;
    currentBgBase64 = dataUrl;
    currentBgAsset = {
        id: `background-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        kind: "background",
        name: String(fileName || "background").replace(/\.[^/.]+$/, "") || "background",
        file_name: fileName || "background.png",
        mime_type: "image/png",
        size: Math.floor(dataUrl.length * 0.75),
        portable: true,
        omitted_reason: "",
        data_url: dataUrl
    };
    if (previousBackgroundId && previousBackgroundId !== currentBgAsset.id) {
        retainOrphanedAsset(previousBackgroundId);
    }
    portableAssets.set(currentBgAsset.id, currentBgAsset);
    const loadId = currentBgAsset.id;
    new THREE.TextureLoader().load(dataUrl, (texture) => {
        if (!currentBgAsset || currentBgAsset.id !== loadId) return;
        currentBgAsset.width = texture.image?.naturalWidth || texture.image?.width || null;
        currentBgAsset.height = texture.image?.naturalHeight || texture.image?.height || null;
        applyBackgroundTextureWithOpacity(texture.image || texture);
        updateBackgroundControls(true);
        markSceneDirty();
    });
    return true;
}

window.Poser3DBackground = {
    getOpacity: () => bgOpacity,
    setOpacity: setBackgroundOpacity,
    loadDataUrl: loadBackgroundFromDataUrl
};

if (bgOpacitySlider) {
    bgOpacitySlider.addEventListener("input", () => {
        setBackgroundOpacity(Number(bgOpacitySlider.value) / 100, { markDirty: false });
    });
    bgOpacitySlider.addEventListener("change", () => {
        setBackgroundOpacity(Number(bgOpacitySlider.value) / 100, { markDirty: true });
    });
}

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
            if (bgOpacity >= 0.999) {
                currentBgImage = texture.image || texture;
                scene.background = texture;
                if (typeof window.Poser3DRequestRender === "function") {
                    window.Poser3DRequestRender("background-texture");
                }
            } else {
                applyBackgroundTextureWithOpacity(texture.image || texture);
            }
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
        currentBgImage = null;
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

let lastHudDistText = "";
let lastHudPct = "";
let lastHudLevel = "";

function updateHUD() {
    if (!hudDistVal || !hudFill) return;
    const dist = camera.position.distanceTo(controls.target);
    const distText = dist.toFixed(2);
    if (distText !== lastHudDistText) {
        hudDistVal.textContent = distText;
        lastHudDistText = distText;
    }
    const pct = Math.min((dist / HUD_MAX_DIST) * 100, 100);
    const pctText = `${pct.toFixed(1)}%`;
    if (pctText !== lastHudPct) {
        hudFill.style.width = pctText;
        lastHudPct = pctText;
    }

    // Bar color: green → amber → red with distance
    const level = pct < 40 ? "near" : (pct < 75 ? "mid" : "far");
    if (level !== lastHudLevel) {
        hudFill.dataset.level = level;
        lastHudLevel = level;
    }
}

