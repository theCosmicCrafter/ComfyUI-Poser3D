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
