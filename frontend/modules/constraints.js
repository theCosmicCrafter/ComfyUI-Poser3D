// ============================================================
// CONSTRAINTS — prop attachments, contact pins, and layout aids
// ============================================================
let sceneConstraints = [];
let layoutAidsEnabled = false;
const layoutAidHelpers = new Map();
let lookAtBaseQuats = new WeakMap();
const constraintObjectSelect = document.getElementById("constraint-object-select");
const constraintBoneSelect = document.getElementById("constraint-bone-select");
const btnAttachConstraint = document.getElementById("btn-attach-constraint");
const btnPinContact = document.getElementById("btn-pin-contact");
const layoutAidsToggle = document.getElementById("layout-aids-toggle");
const lookAtTargetSelect = document.getElementById("lookat-target-select");
const btnSetLookAt = document.getElementById("btn-set-lookat");
const btnClearLookAt = document.getElementById("btn-clear-lookat");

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
    if (normalized === "neck") return "neck";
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
        head: ["head"],
        neck: ["neck"]
    }[key] || [];
    return bones.find((bone) => wanted.includes(normalizedConstraintBoneName(bone.name))) || null;
}

function constraintVector(vector) {
    return [vector.x, vector.y, vector.z];
}

function constraintQuaternion(quaternion) {
    return [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
}

function scaleSafeWorldQuaternion(object) {
    if (window.Poser3DHumanoidRig?.extractWorldRotationQuat) {
        return window.Poser3DHumanoidRig.extractWorldRotationQuat(object, new THREE.Quaternion());
    }
    return object.getWorldQuaternion(new THREE.Quaternion());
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
        target_quaternion: constraintQuaternion(scaleSafeWorldQuaternion(bone)),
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
    constraint.residual = item.root.getWorldPosition(new THREE.Vector3()).distanceTo(desiredWorldPosition);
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
    const targetQuaternion = Array.isArray(constraint.target_quaternion) && constraint.target_quaternion.length >= 4
        ? new THREE.Quaternion().fromArray(constraint.target_quaternion.slice(0, 4)).normalize()
        : null;
    const chainLength = constraint.effector === "head" ? 2 : 3;
    window.SkeletonRig?.solveDynamicIK?.(bone, target, chainLength, 4, { effectorWorldQuat: targetQuaternion });
    bone.updateMatrixWorld(true);
    constraint.residual = bone.getWorldPosition(new THREE.Vector3()).distanceTo(target);
}

function getLookAtBaseQuat(bone) {
    if (!bone) return null;
    if (!lookAtBaseQuats.has(bone)) {
        lookAtBaseQuats.set(bone, bone.quaternion.clone());
    }
    return lookAtBaseQuats.get(bone);
}

function restoreLookAtBase(host, constraint = null) {
    if (!host?.root) return;
    const headBone = findEffectorBoneInItem(host, "head");
    const neckBone = findEffectorBoneInItem(host, "neck");
    if (neckBone) {
        if (lookAtBaseQuats.has(neckBone)) {
            neckBone.quaternion.copy(lookAtBaseQuats.get(neckBone));
            lookAtBaseQuats.delete(neckBone);
        } else if (Array.isArray(constraint?.base_neck_quat) && constraint.base_neck_quat.length >= 4) {
            neckBone.quaternion.fromArray(constraint.base_neck_quat);
        }
    }
    if (headBone) {
        if (lookAtBaseQuats.has(headBone)) {
            headBone.quaternion.copy(lookAtBaseQuats.get(headBone));
            lookAtBaseQuats.delete(headBone);
        } else if (Array.isArray(constraint?.base_head_quat) && constraint.base_head_quat.length >= 4) {
            headBone.quaternion.fromArray(constraint.base_head_quat);
        }
    }
    host.root.updateMatrixWorld(true);
}

function resolveLookAtTargetWorld(constraint) {
    if (!constraint) return null;
    if (constraint.target_kind === "camera") {
        const cam = (typeof renderCamera !== "undefined" && typeof renderCameraLocked !== "undefined" && renderCameraLocked)
            ? renderCamera
            : camera;
        return cam?.position ? cam.position.clone() : null;
    }
    if (constraint.target_kind === "object" && constraint.target_object_id) {
        const targetItem = findSceneItemById(constraint.target_object_id);
        if (!targetItem?.root) return null;
        targetItem.root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(targetItem.root);
        return box.isEmpty() ? targetItem.root.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
    }
    if (Array.isArray(constraint.target_position) && constraint.target_position.length >= 3) {
        return new THREE.Vector3().fromArray(constraint.target_position.slice(0, 3));
    }
    return null;
}

function setLookAtConstraint(target, options = {}) {
    const host = findConstraintHost(options);
    if (!host) return constraintFailure("host-not-found");
    if (host.locked) return constraintFailure("host-locked");
    const headBone = findEffectorBoneInItem(host, "head");
    if (!headBone) return constraintFailure("effector-not-found");

    let targetKind = "camera";
    let targetObjectId = null;
    let targetPosition = null;
    if (Array.isArray(target) && target.length >= 3) {
        targetKind = "point";
        targetPosition = target.slice(0, 3).map(Number);
    } else if (typeof target === "string" && target.startsWith("object:")) {
        targetKind = "object";
        targetObjectId = target.slice("object:".length);
    } else if (target && typeof target === "object" && target.id !== undefined) {
        targetKind = "object";
        targetObjectId = String(target.id);
    } else if (typeof target === "string" && target !== "camera") {
        const itemMatch = findSceneItemById(target);
        if (itemMatch) {
            targetKind = "object";
            targetObjectId = String(itemMatch.id);
        }
    }

    if (targetKind === "object" && (!targetObjectId || targetObjectId === String(host.id) || !findSceneItemById(targetObjectId))) {
        return constraintFailure("target-not-found");
    }

    const maxYawDeg = Number.isFinite(options.maxYawDeg) ? Math.max(5, Math.min(85, options.maxYawDeg)) : 65;
    const maxPitchDeg = Number.isFinite(options.maxPitchDeg) ? Math.max(5, Math.min(60, options.maxPitchDeg)) : 35;
    const neckBone = findEffectorBoneInItem(host, "neck");
    const baseHeadQuat = getLookAtBaseQuat(headBone);
    const baseNeckQuat = neckBone ? getLookAtBaseQuat(neckBone) : null;

    const constraint = {
        id: `lookat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        type: "look_at",
        host_object_id: String(host.id),
        target_kind: targetKind,
        target_object_id: targetObjectId,
        target_position: targetPosition,
        max_yaw_deg: maxYawDeg,
        max_pitch_deg: maxPitchDeg,
        base_head_quat: baseHeadQuat ? constraintQuaternion(baseHeadQuat) : null,
        base_neck_quat: baseNeckQuat ? constraintQuaternion(baseNeckQuat) : null,
        enabled: true,
        clamped: false,
        angle_error_deg: 0
    };
    sceneConstraints = sceneConstraints.filter((entry) => !(entry.type === "look_at" && entry.host_object_id === constraint.host_object_id));
    sceneConstraints.push(constraint);
    applyLookAtConstraint(constraint);
    if (options.markDirty !== false) markSceneDirty();
    showStatus(`Gaze look-at set (${targetKind})`);
    return { ok: true, constraint };
}

function clearLookAtConstraint(options = {}) {
    const host = findConstraintHost(options);
    if (host?.locked) return constraintFailure("host-locked");
    const hostId = host ? String(host.id) : null;
    const before = sceneConstraints.length;
    sceneConstraints = sceneConstraints.filter((entry) => {
        if (entry.type !== "look_at") return true;
        if (hostId && entry.host_object_id !== hostId) return true;
        const targetHost = findSceneItemById(entry.host_object_id);
        if (targetHost) restoreLookAtBase(targetHost, entry);
        return false;
    });
    if (sceneConstraints.length !== before && options.markDirty !== false) markSceneDirty();
    return { ok: true, removed: before - sceneConstraints.length };
}

function applyLookAtConstraint(constraint) {
    if (constraint.enabled === false) return;
    const host = findSceneItemById(constraint.host_object_id);
    if (!host?.root) return;
    const headBone = findEffectorBoneInItem(host, "head");
    if (!headBone) return;
    const neckBone = findEffectorBoneInItem(host, "neck");
    const targetPos = resolveLookAtTargetWorld(constraint);
    if (!targetPos) return;

    const baseHeadQuat = Array.isArray(constraint.base_head_quat) && constraint.base_head_quat.length >= 4
        ? new THREE.Quaternion().fromArray(constraint.base_head_quat)
        : getLookAtBaseQuat(headBone);
    const baseNeckQuat = neckBone
        ? (Array.isArray(constraint.base_neck_quat) && constraint.base_neck_quat.length >= 4
            ? new THREE.Quaternion().fromArray(constraint.base_neck_quat)
            : getLookAtBaseQuat(neckBone))
        : null;
    if (neckBone && baseNeckQuat) neckBone.quaternion.copy(baseNeckQuat);
    headBone.quaternion.copy(baseHeadQuat);
    host.root.updateMatrixWorld(true);

    const headWorldPos = headBone.getWorldPosition(new THREE.Vector3());
    const desiredWorldDir = targetPos.clone().sub(headWorldPos);
    if (desiredWorldDir.lengthSq() < 1e-6) return;
    desiredWorldDir.normalize();

    const hostWorldQuat = host.root.getWorldQuaternion(new THREE.Quaternion());
    const localDir = desiredWorldDir.clone().applyQuaternion(hostWorldQuat.clone().invert()).normalize();

    const rawYaw = Math.atan2(localDir.x, localDir.z);
    const horiz = Math.hypot(localDir.x, localDir.z);
    const rawPitch = -Math.atan2(localDir.y, Math.max(1e-5, horiz));

    const maxYawRad = THREE.MathUtils.degToRad(Number.isFinite(constraint.max_yaw_deg) ? constraint.max_yaw_deg : 65);
    const maxPitchRad = THREE.MathUtils.degToRad(Number.isFinite(constraint.max_pitch_deg) ? constraint.max_pitch_deg : 35);
    const yaw = Math.max(-maxYawRad, Math.min(maxYawRad, rawYaw));
    const pitch = Math.max(-maxPitchRad, Math.min(maxPitchRad, rawPitch));
    constraint.clamped = Math.abs(rawYaw - yaw) > 1e-4 || Math.abs(rawPitch - pitch) > 1e-4;

    if (neckBone && baseNeckQuat) {
        const neckWorldDelta = hostWorldQuat.clone()
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * 0.35, yaw * 0.35, 0, "YXZ")))
            .multiply(hostWorldQuat.clone().invert());
        const neckParentWorldQuat = neckBone.parent ? neckBone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
        const neckLocalDelta = neckParentWorldQuat.clone().invert().multiply(neckWorldDelta).multiply(neckParentWorldQuat);
        neckBone.quaternion.copy(neckLocalDelta).multiply(baseNeckQuat);
        neckBone.updateMatrixWorld(true);

        const headWorldDelta = hostWorldQuat.clone()
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * 0.65, yaw * 0.65, 0, "YXZ")))
            .multiply(hostWorldQuat.clone().invert());
        const headParentWorldQuat = headBone.parent ? headBone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
        const headLocalDelta = headParentWorldQuat.clone().invert().multiply(headWorldDelta).multiply(headParentWorldQuat);
        headBone.quaternion.copy(headLocalDelta).multiply(baseHeadQuat);
    } else {
        const headWorldDelta = hostWorldQuat.clone()
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")))
            .multiply(hostWorldQuat.clone().invert());
        const headParentWorldQuat = headBone.parent ? headBone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
        const headLocalDelta = headParentWorldQuat.clone().invert().multiply(headWorldDelta).multiply(headParentWorldQuat);
        headBone.quaternion.copy(headLocalDelta).multiply(baseHeadQuat);
    }
    host.root.updateMatrixWorld(true);

    const achievedWorldDir = new THREE.Vector3(0, 0, 1)
        .applyEuler(new THREE.Euler(pitch, yaw, 0, "YXZ"))
        .applyQuaternion(hostWorldQuat)
        .normalize();
    constraint.angle_error_deg = +THREE.MathUtils.radToDeg(achievedWorldDir.angleTo(desiredWorldDir)).toFixed(2);
}

function applySceneConstraints() {
    // Bone constraints determine the skeleton pose; attachments ride on the
    // resolved bones. Contacts run before gaze so a pinned head can keep its
    // position while camera/object gaze owns the final head orientation.
    // A second fixed-point pass lets those layers settle without depending on
    // constraint creation order.
    for (let pass = 0; pass < 2; pass++) {
        sceneConstraints.forEach((constraint) => {
            if (constraint.type === "contact") applyContactConstraint(constraint);
        });
        sceneConstraints.forEach((constraint) => {
            if (constraint.type === "look_at") applyLookAtConstraint(constraint);
        });
        sceneConstraints.forEach((constraint) => {
            if (constraint.type === "attachment") applyAttachmentConstraint(constraint);
        });
    }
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
    const lookAts = sceneConstraints.filter((entry) => entry.type === "look_at").map((entry) => ({
        id: entry.id,
        host_object_id: entry.host_object_id,
        target_kind: entry.target_kind,
        target_object_id: entry.target_object_id || null,
        clamped: Boolean(entry.clamped),
        angle_error_deg: +(entry.angle_error_deg || 0).toFixed(2),
        enabled: entry.enabled !== false
    }));
    return {
        schema: "poser3d-constraints/v1",
        attachment_count: attachments.length,
        contact_count: contacts.length,
        look_at_count: lookAts.length,
        max_attachment_residual: attachments.reduce((best, entry) => Math.max(best, entry.residual), 0),
        max_contact_residual: contacts.reduce((best, entry) => Math.max(best, entry.residual), 0),
        attachments,
        contacts,
        look_ats: lookAts,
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
    if (constraintObjectSelect) {
        const previous = constraintObjectSelect.value;
        constraintObjectSelect.replaceChildren();
        const objects = sceneRegistry.filter((item) => !item.isPoserCharacter);
        if (!objects.length) {
            const option = document.createElement("option");
            option.value = "";
            option.textContent = "No prop objects";
            constraintObjectSelect.appendChild(option);
        } else {
            objects.forEach((item) => {
                const option = document.createElement("option");
                option.value = String(item.id);
                option.textContent = item.name;
                constraintObjectSelect.appendChild(option);
            });
            if (objects.some((item) => String(item.id) === previous)) constraintObjectSelect.value = previous;
        }
    }
    if (lookAtTargetSelect) {
        const previousLookAt = lookAtTargetSelect.value || "camera";
        lookAtTargetSelect.replaceChildren();
        const camOpt = document.createElement("option");
        camOpt.value = "camera";
        camOpt.textContent = "Camera";
        lookAtTargetSelect.appendChild(camOpt);
        const currentHost = findConstraintHost();
        sceneRegistry.forEach((item) => {
            if (currentHost && item === currentHost) return;
            const option = document.createElement("option");
            option.value = `object:${item.id}`;
            option.textContent = item.name;
            lookAtTargetSelect.appendChild(option);
        });
        const hasPrev = [...lookAtTargetSelect.options].some((opt) => opt.value === previousLookAt);
        lookAtTargetSelect.value = hasPrev ? previousLookAt : "camera";
    }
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
if (btnSetLookAt) {
    btnSetLookAt.addEventListener("click", () => {
        setLookAtConstraint(lookAtTargetSelect?.value || "camera");
    });
}
if (btnClearLookAt) {
    btnClearLookAt.addEventListener("click", () => {
        clearLookAtConstraint();
        showStatus("Cleared gaze look-at");
    });
}
if (layoutAidsToggle) {
    layoutAidsToggle.addEventListener("change", () => setLayoutAidsVisible(layoutAidsToggle.checked));
}
window.addEventListener("poser3d:active-item-changed", populateConstraintObjectOptions);

window.Poser3DConstraints = {
    list: function () { return serializedConstraints(); },
    createAttachment: createAttachmentConstraint,
    pinContact: pinContactConstraint,
    setLookAt: setLookAtConstraint,
    clearLookAt: clearLookAtConstraint,
    diagnostics: refreshConstraintDiagnostics,
    clear: function (options = {}) {
        sceneConstraints.forEach((entry) => {
            if (entry.type === "look_at") {
                const host = findSceneItemById(entry.host_object_id);
                if (host) restoreLookAtBase(host, entry);
            }
        });
        sceneConstraints = [];
        if (options.markDirty !== false && !options.silent) markSceneDirty();
    },
    setLayoutAidsVisible,
    layoutAidsVisible: function () { return layoutAidsEnabled; },
    apply: applySceneConstraints,
    resetCache: function () { lookAtBaseQuats = new WeakMap(); }
};
