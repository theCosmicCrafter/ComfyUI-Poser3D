// ============================================================
// BODY PROPORTIONS — non-destructive canonical rig scaling
// ============================================================

const PROPORTION_FIELDS = {
    height: { min: 0.65, max: 1.45, defaultValue: 1 },
    headSize: { min: 0.65, max: 1.7, defaultValue: 1 },
    shoulderWidth: { min: 0.75, max: 1.35, defaultValue: 1 },
    armLength: { min: 0.75, max: 1.35, defaultValue: 1 },
    legLength: { min: 0.75, max: 1.35, defaultValue: 1 },
    torsoLength: { min: 0.75, max: 1.35, defaultValue: 1 },
    adultChild: { min: 0, max: 1, defaultValue: 0 },
    limbThickness: { min: 0.6, max: 1.6, defaultValue: 1 },
    upperArmThickness: { min: 0.6, max: 1.6, defaultValue: 1 },
    lowerArmThickness: { min: 0.6, max: 1.6, defaultValue: 1 },
    handScale: { min: 0.65, max: 1.5, defaultValue: 1 },
    thighThickness: { min: 0.6, max: 1.6, defaultValue: 1 },
    lowerLegThickness: { min: 0.6, max: 1.6, defaultValue: 1 }
};

const DEFAULT_PROPORTIONS = Object.freeze(Object.fromEntries(
    Object.entries(PROPORTION_FIELDS).map(([key, field]) => [key, field.defaultValue])
));

function clampProportionValue(key, value) {
    const field = PROPORTION_FIELDS[key];
    const numeric = Number(value);
    if (!field || !Number.isFinite(numeric)) return field ? field.defaultValue : 0;
    return Math.max(field.min, Math.min(field.max, numeric));
}

function normalizeProportions(input = {}, base = DEFAULT_PROPORTIONS) {
    const source = input && typeof input === "object" ? input : {};
    const merged = { ...base, ...source };
    const legacyThickness = Number(merged.limbThickness);
    if (Number.isFinite(legacyThickness)) {
        ["upperArmThickness", "lowerArmThickness", "thighThickness", "lowerLegThickness"].forEach((key) => {
            if (!Number.isFinite(Number(source[key]))) merged[key] = legacyThickness;
        });
    }
    const normalized = {};
    Object.keys(PROPORTION_FIELDS).forEach((key) => {
        normalized[key] = clampProportionValue(key, merged[key]);
    });
    return normalized;
}

function effectiveProportions(proportions = DEFAULT_PROPORTIONS) {
    const source = normalizeProportions(proportions);
    const raw = proportions && typeof proportions === "object" ? proportions : {};
    const child = source.adultChild;
    const lerp = (adult, childValue) => adult + (childValue - adult) * child;
    const legacyThickness = Number.isFinite(Number(raw.limbThickness))
        ? clampProportionValue("limbThickness", raw.limbThickness)
        : 1;
    const thicknessOrLegacy = (key) => Number.isFinite(Number(raw[key]))
        ? clampProportionValue(key, raw[key])
        : legacyThickness;
    const childFullness = lerp(1, 1.1);
    return {
        height: source.height * lerp(1, 0.72),
        headSize: source.headSize * lerp(1, 1.46),
        torsoLength: source.torsoLength * lerp(1, 0.9),
        shoulderWidth: source.shoulderWidth * lerp(1, 0.84),
        armLength: source.armLength * lerp(1, 0.88),
        legLength: source.legLength * lerp(1, 0.78),
        neckLengthCompensation: lerp(1, 0.86),
        upperArmThickness: Math.max(0.55, Math.min(1.8, thicknessOrLegacy("upperArmThickness") * childFullness)),
        lowerArmThickness: Math.max(0.55, Math.min(1.8, thicknessOrLegacy("lowerArmThickness") * childFullness)),
        handScale: Math.max(0.55, Math.min(1.7, source.handScale)),
        thighThickness: Math.max(0.55, Math.min(1.8, thicknessOrLegacy("thighThickness") * childFullness)),
        lowerLegThickness: Math.max(0.55, Math.min(1.8, thicknessOrLegacy("lowerLegThickness") * childFullness))
    };
}

function proportionsSupported(item) {
    const rig = item?.humanoidRig;
    if (!rig || typeof rig.getBone !== "function") return false;
    return Boolean(rig.getBone("Hips") && (
        rig.getBone("Spine") || rig.getBone("LeftArm") || rig.getBone("RightArm") ||
        rig.getBone("LeftUpLeg") || rig.getBone("RightUpLeg")
    ));
}

function proportionsAreDefault(proportions) {
    const normalized = normalizeProportions(proportions);
    return Object.keys(PROPORTION_FIELDS).every((key) => Math.abs(normalized[key] - DEFAULT_PROPORTIONS[key]) < 1e-6);
}

function itemProportions(item) {
    return normalizeProportions(item?.proportions || DEFAULT_PROPORTIONS);
}

function itemHasCustomProportions(item) {
    return Boolean(item?.proportions) && !proportionsAreDefault(item.proportions);
}

function writeBoneProportions(item, next, manualOffsets = new Map(), manualScaleRatios = new Map()) {
    const rig = item.humanoidRig;
    const effective = effectiveProportions(next);
    const applied = new Map();
    const appliedMatrices = new Map();
    const positionBases = new Map();
    const scaleBases = new Map();
    const ONE = new THREE.Vector3(1, 1, 1);
    const ZERO = new THREE.Vector3(0, 0, 0);

    const writeScale = (slot, bone, baseScale) => {
        scaleBases.set(slot, baseScale.clone());
        bone.scale.copy(baseScale);
        const manualRatio = manualScaleRatios.get(slot);
        if (manualRatio) bone.scale.multiply(manualRatio);
    };

    const restFor = (bone) => bone && rig.restPoseByUuid?.[bone.uuid];
    const restorePosition = (slot, bone, rest) => {
        bone.position.copy(rest.localPosition);
    };
    const proportionedPosition = (slot, bone, rest, parentScale, lengthFactor) => {
        const basePosition = new THREE.Vector3(
            (rest.localPosition.x * lengthFactor) / Math.max(parentScale.x, 0.2),
            (rest.localPosition.y * lengthFactor) / Math.max(parentScale.y, 0.2),
            (rest.localPosition.z * lengthFactor) / Math.max(parentScale.z, 0.2)
        );
        positionBases.set(slot, basePosition);
        bone.position.copy(basePosition).add(manualOffsets.get(slot) || ZERO);
    };
    const resetPosAndScale = (slot) => {
        const bone = rig.getBone(slot);
        const rest = restFor(bone);
        if (!bone || !rest) return;
        restorePosition(slot, bone, rest);
        bone.scale.copy(rest.localScale);
    };

    const getLongitudinalAxis = (bone, childSlot) => {
        const childBone = childSlot ? rig.getBone(childSlot) : null;
        const refChild = childBone || bone.children.find((child) => child.isBone);
        const rest = refChild ? rig.restPoseByUuid?.[refChild.uuid] : null;
        const position = rest?.localPosition || refChild?.position;
        if (!position) return 1;
        const ax = Math.abs(position.x);
        const ay = Math.abs(position.y);
        const az = Math.abs(position.z);
        if (ax >= ay && ax >= az) return 0;
        if (az >= ax && az >= ay) return 2;
        return 1;
    };

    const scaleForBoneParent = (bone, fallbackSlot) => {
        let ancestor = bone?.parent;
        while (ancestor?.isBone) {
            const ancestorSlot = rig.boneToSlot?.get(ancestor);
            if (ancestorSlot && applied.has(ancestorSlot)) return applied.get(ancestorSlot);
            ancestor = ancestor.parent;
        }
        return (fallbackSlot ? applied.get(fallbackSlot) : null) || ONE;
    };

    const rotationMatrix3 = (q) => new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));

    const computeBoneInputTransform = (bone, fallbackSlot) => {
        if (!bone) return new THREE.Matrix3();
        const chain = [bone];
        let ancestor = bone.parent;
        let parentMat = null;
        while (ancestor?.isBone) {
            const ancestorSlot = rig.boneToSlot?.get(ancestor);
            if (ancestorSlot && appliedMatrices.has(ancestorSlot)) {
                parentMat = appliedMatrices.get(ancestorSlot);
                break;
            }
            chain.push(ancestor);
            ancestor = ancestor.parent;
        }
        if (!parentMat) {
            parentMat = (fallbackSlot ? appliedMatrices.get(fallbackSlot) : null) || new THREE.Matrix3();
        }
        const inputMat = parentMat.clone();
        for (let i = chain.length - 1; i >= 0; i--) {
            inputMat.multiply(rotationMatrix3(chain[i].quaternion));
        }
        return inputMat;
    };

    const columnAxisLengths = (mat) => {
        const e = mat.elements;
        return new THREE.Vector3(
            Math.max(Math.hypot(e[0], e[1], e[2]), 0.2),
            Math.max(Math.hypot(e[3], e[4], e[5]), 0.2),
            Math.max(Math.hypot(e[6], e[7], e[8]), 0.2)
        );
    };

    const scaleMatrixColumns = (mat, sx, sy, sz) => {
        const out = mat.clone();
        const e = out.elements;
        e[0] *= sx; e[1] *= sx; e[2] *= sx;
        e[3] *= sy; e[4] *= sy; e[5] *= sy;
        e[6] *= sz; e[7] *= sz; e[8] *= sz;
        return out;
    };

    const applySegmentScale = (slot, childSlot, parentSlot, lengthFactor, radialFactor, positionLengthFactor = null) => {
        const bone = rig.getBone(slot);
        const rest = restFor(bone);
        const parentScale = scaleForBoneParent(bone, parentSlot);
        const inputMat = computeBoneInputTransform(bone, parentSlot);
        if (!bone || !rest) {
            applied.set(slot, parentScale.clone());
            appliedMatrices.set(slot, inputMat);
            return parentScale.clone();
        }
        proportionedPosition(slot, bone, rest, parentScale, positionLengthFactor ?? lengthFactor);
        const inheritedScale = columnAxisLengths(inputMat);
        const axis = getLongitudinalAxis(bone, childSlot);
        const desired = new THREE.Vector3(
            axis === 0 ? lengthFactor : radialFactor,
            axis === 1 ? lengthFactor : radialFactor,
            axis === 2 ? lengthFactor : radialFactor
        );
        const propScale = new THREE.Vector3(
            desired.x / inheritedScale.x,
            desired.y / inheritedScale.y,
            desired.z / inheritedScale.z
        );
        writeScale(slot, bone, new THREE.Vector3(
            rest.localScale.x * propScale.x,
            rest.localScale.y * propScale.y,
            rest.localScale.z * propScale.z
        ));
        applied.set(slot, desired);
        appliedMatrices.set(slot, scaleMatrixColumns(inputMat, propScale.x, propScale.y, propScale.z));
        return desired;
    };

    const applyUniformEndScale = (slot, parentSlot, uniformFactor, positionLengthFactor = 1) => {
        const bone = rig.getBone(slot);
        const rest = restFor(bone);
        const parentScale = scaleForBoneParent(bone, parentSlot);
        if (!bone || !rest) return;
        proportionedPosition(slot, bone, rest, parentScale, positionLengthFactor);
        const inputMat = computeBoneInputTransform(bone, parentSlot);
        const inheritedScale = columnAxisLengths(inputMat);
        const propScale = new THREE.Vector3(
            uniformFactor / inheritedScale.x,
            uniformFactor / inheritedScale.y,
            uniformFactor / inheritedScale.z
        );
        writeScale(slot, bone, new THREE.Vector3(
            rest.localScale.x * propScale.x,
            rest.localScale.y * propScale.y,
            rest.localScale.z * propScale.z
        ));
        applied.set(slot, new THREE.Vector3(uniformFactor, uniformFactor, uniformFactor));
        appliedMatrices.set(slot, scaleMatrixColumns(inputMat, propScale.x, propScale.y, propScale.z));
    };

    const hipsBone = rig.getBone("Hips");
    const hipsRest = restFor(hipsBone);
    if (hipsBone && hipsRest) writeScale("Hips", hipsBone, hipsRest.localScale);
    applied.set("Hips", ONE.clone());
    appliedMatrices.set("Hips", new THREE.Matrix3());

    applySegmentScale("Spine", "Spine1", "Hips", effective.torsoLength, 1);
    applySegmentScale("Spine1", "Spine2", "Spine", effective.torsoLength, 1);
    applySegmentScale("Spine2", "Neck", "Spine1", effective.torsoLength, 1);
    applySegmentScale("Neck", "Head", "Spine2", effective.torsoLength * effective.neckLengthCompensation, 1);
    applyUniformEndScale("Head", "Neck", effective.headSize, effective.torsoLength * effective.neckLengthCompensation);

    ["Left", "Right"].forEach((side) => {
        const shoulderSlot = `${side}Shoulder`;
        const upperArmSlot = `${side}Arm`;
        const forearmSlot = `${side}ForeArm`;
        const handSlot = `${side}Hand`;
        const hasShoulder = Boolean(rig.getBone(shoulderSlot));
        if (hasShoulder) applySegmentScale(shoulderSlot, upperArmSlot, "Spine2", effective.shoulderWidth, 1);
        else resetPosAndScale(shoulderSlot);
        const armParent = hasShoulder ? shoulderSlot : "Spine2";
        applySegmentScale(upperArmSlot, forearmSlot, armParent, effective.armLength, effective.upperArmThickness, effective.shoulderWidth);
        applySegmentScale(forearmSlot, handSlot, upperArmSlot, effective.armLength, effective.lowerArmThickness);
        applyUniformEndScale(handSlot, forearmSlot, effective.handScale, effective.armLength);
    });

    ["Left", "Right"].forEach((side) => {
        const thighSlot = `${side}UpLeg`;
        const lowerLegSlot = `${side}Leg`;
        const footSlot = `${side}Foot`;
        applySegmentScale(thighSlot, lowerLegSlot, "Hips", effective.legLength, effective.thighThickness);
        applySegmentScale(lowerLegSlot, footSlot, thighSlot, effective.legLength, effective.lowerLegThickness);
        applyUniformEndScale(footSlot, lowerLegSlot, 1, effective.legLength);
    });
    enforceProportionedLimbLengths(item, effective, manualOffsets, manualScaleRatios, positionBases);
    return { positionBases, scaleBases };
}

function enforceProportionedLimbLengths(item, effective, manualOffsets, manualScaleRatios, positionBases) {
    const rig = item.humanoidRig;
    if (!item?.root || !rig) return;
    const restScale = rig.rootRestTransform?.scale?.y;
    const initialScale = Number.isFinite(restScale) && Math.abs(restScale) > 1e-8 ? Math.abs(restScale) : 1;
    const enforce = (parentSlot, childSlot, restLength, factor) => {
        if (!Number.isFinite(restLength) || restLength <= 1e-8) return;
        if (manualOffsets.has(childSlot) || manualScaleRatios.has(parentSlot)) return;
        const parent = rig.getBone(parentSlot);
        const child = rig.getBone(childSlot);
        if (!parent || !child) return;
        item.root.updateMatrixWorld(true);
        const rootInverse = item.root.matrixWorld.clone().invert();
        const parentPosition = parent.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInverse);
        const childPosition = child.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInverse);
        const currentLength = parentPosition.distanceTo(childPosition);
        if (currentLength <= 1e-8) return;
        const desiredLength = (restLength / initialScale) * factor;
        if (Math.abs(currentLength - desiredLength) <= Math.max(1e-5, desiredLength * 1e-4)) return;
        child.position.multiplyScalar(desiredLength / currentLength);
        item.root.updateMatrixWorld(true);
        positionBases.set(childSlot, child.position.clone());
    };

    ["Left", "Right"].forEach((side) => {
        const prefix = side.toLowerCase();
        const armLengths = rig.restLimbLengths?.[`${prefix}Arm`];
        const legLengths = rig.restLimbLengths?.[`${prefix}Leg`];
        enforce(`${side}Arm`, `${side}ForeArm`, armLengths?.upper, effective.armLength);
        enforce(`${side}ForeArm`, `${side}Hand`, armLengths?.lower, effective.armLength);
        enforce(`${side}UpLeg`, `${side}Leg`, legLengths?.upper, effective.legLength);
        enforce(`${side}Leg`, `${side}Foot`, legLengths?.lower, effective.legLength);
    });
}

function captureBoneTransforms(rig) {
    const transforms = new Map();
    Object.keys(rig.slots || {}).forEach((slot) => {
        const bone = rig.getBone(slot);
        if (bone) transforms.set(slot, { position: bone.position.clone(), scale: bone.scale.clone() });
    });
    return transforms;
}

function storeProportionTransformBases(item, bases) {
    item.proportionPositionBase = {};
    item.proportionScaleBase = {};
    bases.positionBases.forEach((position, slot) => {
        item.proportionPositionBase[slot] = position.toArray();
    });
    bases.scaleBases.forEach((scale, slot) => {
        item.proportionScaleBase[slot] = scale.toArray();
    });
}

function storedVectorBases(stored) {
    if (!stored || typeof stored !== "object") return null;
    const vectors = new Map();
    Object.entries(stored).forEach(([slot, value]) => {
        if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite)) {
            vectors.set(slot, new THREE.Vector3(value[0], value[1], value[2]));
        }
    });
    return vectors.size ? vectors : null;
}

function manualScaleRatio(current, base) {
    const ratio = new THREE.Vector3(
        Math.abs(base.x) > 1e-8 ? current.x / base.x : 1,
        Math.abs(base.y) > 1e-8 ? current.y / base.y : 1,
        Math.abs(base.z) > 1e-8 ? current.z / base.z : 1
    );
    if (!Number.isFinite(ratio.x) || !Number.isFinite(ratio.y) || !Number.isFinite(ratio.z)) return null;
    return ratio;
}

function applyBoneProportions(item, next, options = {}) {
    if (options.preserveManualPositions === false) {
        const bases = writeBoneProportions(item, next, new Map());
        storeProportionTransformBases(item, bases);
        return;
    }
    const rig = item.humanoidRig;
    const before = captureBoneTransforms(rig);
    let positionBaseline = storedVectorBases(item.proportionPositionBase);
    let scaleBaseline = storedVectorBases(item.proportionScaleBase);
    if (!positionBaseline || !scaleBaseline) {
        const baselineProportions = item.proportions ? itemProportions(item) : DEFAULT_PROPORTIONS;
        const generated = writeBoneProportions(item, baselineProportions, new Map());
        positionBaseline = generated.positionBases;
        scaleBaseline = generated.scaleBases;
    }
    const excludedSlots = new Set(options.excludeManualSlots || []);
    const manualOffsets = new Map();
    const manualScaleRatios = new Map();
    before.forEach((transform, slot) => {
        if (excludedSlots.has(slot)) return;
        const positionBase = positionBaseline.get(slot);
        if (positionBase) {
            const offset = transform.position.clone().sub(positionBase);
            if (offset.lengthSq() > 1e-12) manualOffsets.set(slot, offset);
        }
        const scaleBase = scaleBaseline.get(slot);
        if (scaleBase) {
            const ratio = manualScaleRatio(transform.scale, scaleBase);
            if (ratio && (Math.abs(ratio.x - 1) > 1e-8 || Math.abs(ratio.y - 1) > 1e-8 || Math.abs(ratio.z - 1) > 1e-8)) {
                manualScaleRatios.set(slot, ratio);
            }
        }
    });
    const bases = writeBoneProportions(item, next, manualOffsets, manualScaleRatios);
    storeProportionTransformBases(item, bases);
}

function divideVectorScalar(vector, scalar) {
    const safe = Math.max(Math.abs(scalar), 0.0001) * (scalar < 0 ? -1 : 1);
    return new THREE.Vector3(vector.x / safe, vector.y / safe, vector.z / safe);
}

function applyRootHeight(item, previous, next, options = {}) {
    const previousEffective = effectiveProportions(previous);
    const nextEffective = effectiveProportions(next);
    if (!item?.root || !Number.isFinite(nextEffective.height) || nextEffective.height <= 0) return;
    const divisor = options.rootScaleIncludesHeight ? nextEffective.height : previousEffective.height;
    const baseScale = divideVectorScalar(item.root.scale, divisor);
    const baseHalfHeight = Number.isFinite(item.baseHalfHeight) ? item.baseHalfHeight : null;
    const bottomY = baseHalfHeight !== null
        ? item.root.position.y - baseHalfHeight * item.root.scale.y
        : null;
    item.root.scale.set(
        baseScale.x * nextEffective.height,
        baseScale.y * nextEffective.height,
        baseScale.z * nextEffective.height
    );
    if (bottomY !== null) {
        item.root.position.y = bottomY + baseHalfHeight * item.root.scale.y;
    }
}

function lowestFootHeight(item) {
    const rig = item?.humanoidRig;
    if (!item?.root || !rig) return null;
    item.root.updateMatrixWorld(true);
    let lowest = Infinity;
    ["LeftToeBase", "RightToeBase", "LeftFoot", "RightFoot"].forEach((slot) => {
        const bone = rig.getBone(slot);
        if (!bone) return;
        lowest = Math.min(lowest, bone.getWorldPosition(new THREE.Vector3()).y);
    });
    return Number.isFinite(lowest) ? lowest : null;
}

function groundedFootHeight(item) {
    const lowest = lowestFootHeight(item);
    return lowest !== null && Math.abs(lowest) <= 0.12 ? lowest : null;
}

function alignLowestMeshToFloor(item) {
    if (!item?.root || !window.Poser3DControlPasses?.measureObjectWorldBounds) return false;
    const bounds = window.Poser3DControlPasses.measureObjectWorldBounds(item);
    const lowestY = bounds?.min?.y;
    if (!Number.isFinite(lowestY)) return false;
    item.root.position.y -= lowestY;
    item.root.updateMatrixWorld(true);
    return true;
}

function applyProportions(item, patch = {}, options = {}) {
    if (!item?.root || !proportionsSupported(item)) return false;
    if (item.locked === true && options.force !== true) return false;
    const previous = itemProportions(item);
    const next = normalizeProportions(
        options.replace === true ? patch : { ...previous, ...(patch && typeof patch === "object" ? patch : {}) }
    );
    applyRootHeight(item, previous, next, options);
    const groundedBefore = options.groundFeet === false ? null : groundedFootHeight(item);
    applyBoneProportions(item, next, options);
    if (groundedBefore !== null) {
        const groundedAfter = lowestFootHeight(item);
        if (groundedAfter !== null) item.root.position.y += groundedBefore - groundedAfter;
    }
    if (options.alignMeshToFloor === true) alignLowestMeshToFloor(item);
    item.proportions = next;
    item.root.updateMatrixWorld(true);
    if (typeof window.SkeletonRig?.updateFrame === "function") window.SkeletonRig.updateFrame();
    if (typeof updateChildSizeControls === "function") updateChildSizeControls();
    window.dispatchEvent(new CustomEvent("poser3d:bone-pose-changed"));
    window.dispatchEvent(new CustomEvent("poser3d:object-transform-changed"));
    if (options.markDirty && typeof markSceneDirty === "function") markSceneDirty();
    else if (typeof window.Poser3DRequestRender === "function") window.Poser3DRequestRender("proportions");
    return true;
}

function resetProportions(item, options = {}) {
    return applyProportions(item, DEFAULT_PROPORTIONS, { ...options, replace: true });
}

function serializeProportions(item) {
    if (!proportionsSupported(item) || !item?.proportions) return undefined;
    const normalized = normalizeProportions(item.proportions);
    const isDefault = Object.keys(DEFAULT_PROPORTIONS).every(
        (key) => Math.abs((normalized[key] ?? DEFAULT_PROPORTIONS[key]) - DEFAULT_PROPORTIONS[key]) < 1e-4
    );
    return isDefault ? undefined : normalized;
}

const PROPORTION_SLIDERS = [
    ["adultChild", "Adult ↔ child", 0, 1, 0.02],
    ["headSize", "Head size", 0.65, 1.7, 0.02],
    ["height", "Height", 0.65, 1.45, 0.02],
    ["shoulderWidth", "Shoulders", 0.75, 1.35, 0.02],
    ["armLength", "Arm length", 0.75, 1.35, 0.02],
    ["legLength", "Leg length", 0.75, 1.35, 0.02],
    ["torsoLength", "Torso length", 0.75, 1.35, 0.02],
    ["upperArmThickness", "Upper arms", 0.6, 1.6, 0.02],
    ["lowerArmThickness", "Lower arms", 0.6, 1.6, 0.02],
    ["handScale", "Hand scale", 0.65, 1.5, 0.02],
    ["thighThickness", "Thighs", 0.6, 1.6, 0.02],
    ["lowerLegThickness", "Lower legs", 0.6, 1.6, 0.02]
];

const proportionSection = document.getElementById("proportion-section");
const proportionRows = document.getElementById("proportion-rows");
const proportionCount = document.getElementById("proportion-count");
const proportionResetButton = document.getElementById("btn-reset-proportions");
let proportionPanelItem = null;

function formatProportionValue(key, value) {
    if (key === "adultChild") return `${Math.round(value * 100)}%`;
    return `${value.toFixed(2)}×`;
}

function refreshProportionPanel(item) {
    if (!proportionSection || !proportionRows || !proportionCount) return;
    proportionPanelItem = item || null;
    proportionRows.replaceChildren();
    if (!proportionsSupported(item)) {
        proportionSection.hidden = true;
        return;
    }
    const values = itemProportions(item);
    proportionSection.hidden = false;
    proportionCount.textContent = String(PROPORTION_SLIDERS.length);
    proportionCount.title = `${PROPORTION_SLIDERS.length} controls`;
    if (proportionResetButton) proportionResetButton.disabled = item.locked === true;

    PROPORTION_SLIDERS.forEach(([key, label, min, max, step]) => {
        const value = values[key];
        const row = document.createElement("div");
        row.className = "proportion-row";
        const labelElement = document.createElement("label");
        labelElement.textContent = label;
        labelElement.title = label;
        const input = document.createElement("input");
        input.type = "range";
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.value = String(value);
        input.disabled = item.locked === true;
        input.dataset.proportionName = key;
        const output = document.createElement("span");
        output.className = "proportion-value";
        output.textContent = formatProportionValue(key, value);

        input.addEventListener("input", () => {
            const next = clampProportionValue(key, input.value);
            output.textContent = formatProportionValue(key, next);
            applyProportions(item, { [key]: next }, { markDirty: false });
        });
        input.addEventListener("change", () => {
            applyProportions(item, { [key]: input.value }, { markDirty: true });
        });

        row.append(labelElement, input, output);
        proportionRows.append(row);
    });
}

if (proportionResetButton) {
    proportionResetButton.addEventListener("click", () => {
        if (!proportionPanelItem?.root || proportionPanelItem.locked === true) return;
        resetProportions(proportionPanelItem, { markDirty: true });
        refreshProportionPanel(proportionPanelItem);
        if (typeof showStatus === "function") showStatus(`${proportionPanelItem.name} proportions reset`);
    });
}

window.addEventListener("poser3d:active-item-changed", () => refreshProportionPanel(activeItem));
window.addEventListener("poser3d:object-lock-changed", () => refreshProportionPanel(activeItem));
if (typeof activeItem !== "undefined" && activeItem) refreshProportionPanel(activeItem);

window.Poser3DProportions = {
    DEFAULTS: { ...DEFAULT_PROPORTIONS },
    normalize: normalizeProportions,
    effective: effectiveProportions,
    effectiveHeight: (proportions) => effectiveProportions(proportions).height,
    isGrounded: (item) => groundedFootHeight(item) !== null,
    alignLowestMeshToFloor,
    supported: proportionsSupported,
    isCustomized: itemHasCustomProportions,
    apply: applyProportions,
    reset: resetProportions,
    serialize: serializeProportions,
    refresh: refreshProportionPanel
};
