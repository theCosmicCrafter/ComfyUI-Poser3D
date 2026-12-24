// Autopose-lite: deterministic planted feet, balance follow, and support visualization.
// Adapted from seypose's balance/support math without its full constrained solver.
(function () {
    const BODY_MASS = {
        Hips: 0.16,
        Spine: 0.14,
        Spine1: 0.16,
        Spine2: 0.16,
        Neck: 0.02,
        Head: 0.08,
        LeftShoulder: 0.015,
        LeftArm: 0.03,
        LeftForeArm: 0.02,
        LeftHand: 0.008,
        RightShoulder: 0.015,
        RightArm: 0.03,
        RightForeArm: 0.02,
        RightHand: 0.008,
        LeftUpLeg: 0.06,
        LeftLeg: 0.03,
        LeftFoot: 0.012,
        RightUpLeg: 0.06,
        RightLeg: 0.03,
        RightFoot: 0.012
    };
    const BODY_SLOTS = Object.keys(BODY_MASS);
    const SPINE_SLOTS = ["Spine", "Spine1", "Spine2"];
    const FLOOR_Y = 0.004;

    const settings = {
        enabled: false,
        plantFeet: true,
        showOverlay: false,
        bodyFollow: 0.7
    };

    let overlayGroup = null;
    let supportLine = null;
    let comMarker = null;
    let plumbLine = null;
    let balancedMaterial = null;
    let offBalanceMaterial = null;
    let supportMaterial = null;
    let lastMeasurement = null;

    function activeSceneItem() {
        return typeof activeItem !== "undefined" ? activeItem : null;
    }

    function supported(item) {
        const rig = item?.humanoidRig;
        if (!item?.root || item.root.visible === false) return false;
        if (!rig || typeof rig.getBone !== "function") return false;
        return Boolean(rig.getBone("Hips") && (rig.getBone("LeftFoot") || rig.getBone("RightFoot")));
    }

    function scaleForItem(item) {
        const scale = Math.abs(item?.root?.scale?.y || 1);
        return Number.isFinite(scale) && scale > 1e-6 ? scale : 1;
    }

    function boneWorldPosition(bone, out = new THREE.Vector3()) {
        return bone.getWorldPosition(out);
    }

    function extractWorldRotationQuat(object, out = new THREE.Quaternion()) {
        if (window.Poser3DHumanoidRig?.extractWorldRotationQuat) {
            return window.Poser3DHumanoidRig.extractWorldRotationQuat(object, out);
        }
        return object.getWorldQuaternion(out);
    }

    function effectiveMasses(rig) {
        const masses = new Map();
        BODY_SLOTS.forEach((slot) => {
            if (rig.getBone(slot)) masses.set(slot, BODY_MASS[slot]);
        });

        const spineBaseTotal = SPINE_SLOTS.reduce((sum, slot) => sum + BODY_MASS[slot], 0);
        const availableSpine = SPINE_SLOTS.filter((slot) => rig.getBone(slot));
        const availableSpineBase = availableSpine.reduce((sum, slot) => sum + BODY_MASS[slot], 0);
        if (availableSpine.length && availableSpineBase > 1e-8 && availableSpine.length < SPINE_SLOTS.length) {
            const correction = spineBaseTotal / availableSpineBase;
            availableSpine.forEach((slot) => masses.set(slot, BODY_MASS[slot] * correction));
        }
        return masses;
    }

    function horizontalForward(item, toeDirection = null) {
        const forward = new THREE.Vector3();
        if (toeDirection) {
            forward.copy(toeDirection);
            forward.y = 0;
        }
        if (forward.lengthSq() < 1e-8 && item?.root) {
            forward.set(0, 0, 1).applyQuaternion(item.root.getWorldQuaternion(new THREE.Quaternion()));
            forward.y = 0;
        }
        if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1);
        return forward.normalize();
    }

    function footBones(rig, side) {
        const prefix = side === "left" ? "Left" : "Right";
        return {
            upper: rig.getBone(`${prefix}UpLeg`),
            lower: rig.getBone(`${prefix}Leg`),
            foot: rig.getBone(`${prefix}Foot`),
            toe: rig.getBone(`${prefix}ToeBase`)
        };
    }

    function footPositions(rig, side) {
        const bones = footBones(rig, side);
        const foot = bones.foot ? boneWorldPosition(bones.foot) : null;
        const toe = bones.toe ? boneWorldPosition(bones.toe) : null;
        return { bones, foot, toe, lowest: Math.min(foot?.y ?? Infinity, toe?.y ?? Infinity) };
    }

    function groundedFoot(item, rig, side) {
        const positions = footPositions(rig, side);
        if (!positions.foot) return null;
        const scale = scaleForItem(item);
        const grounded = positions.lowest <= 0.12 * scale;
        return { ...positions, side, grounded };
    }

    function convexHullXZ(points) {
        const sorted = points
            .map((point) => ({ x: point.x, z: point.z }))
            .sort((a, b) => a.x === b.x ? a.z - b.z : a.x - b.x);
        if (sorted.length < 3) return [];
        const unique = [];
        sorted.forEach((point) => {
            const last = unique[unique.length - 1];
            if (!last || Math.abs(last.x - point.x) > 1e-9 || Math.abs(last.z - point.z) > 1e-9) unique.push(point);
        });
        if (unique.length < 3) return [];
        const cross = (origin, a, b) => (a.x - origin.x) * (b.z - origin.z) - (a.z - origin.z) * (b.x - origin.x);
        const lower = [];
        unique.forEach((point) => {
            while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
            lower.push(point);
        });
        const upper = [];
        for (let index = unique.length - 1; index >= 0; index -= 1) {
            const point = unique[index];
            while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
            upper.push(point);
        }
        lower.pop();
        upper.pop();
        return lower.concat(upper).map((point) => new THREE.Vector3(point.x, FLOOR_Y, point.z));
    }

    function supportPointsForFoot(item, positions) {
        if (!positions?.foot) return [];
        const scale = scaleForItem(item);
        const toeDirection = positions.toe ? positions.toe.clone().sub(positions.foot) : null;
        const forward = horizontalForward(item, toeDirection);
        const halfWidth = 0.048 * scale;
        const toe = positions.toe || positions.foot.clone().addScaledVector(forward, 0.14 * scale);
        const heel = positions.foot.clone().addScaledVector(forward, -0.045 * scale);
        const side = new THREE.Vector3(-forward.z, 0, forward.x).multiplyScalar(halfWidth);
        return [
            heel.clone().add(side),
            heel.clone().sub(side),
            new THREE.Vector3(toe.x, positions.foot.y, toe.z).add(side),
            new THREE.Vector3(toe.x, positions.foot.y, toe.z).sub(side)
        ];
    }

    function pointInPolygonXZ(x, z, hull) {
        if (!hull || hull.length < 3) return true;
        let inside = false;
        for (let i = 0, j = hull.length - 1; i < hull.length; j = i, i += 1) {
            const xi = hull[i].x;
            const zi = hull[i].z;
            const xj = hull[j].x;
            const zj = hull[j].z;
            if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
        }
        return inside;
    }

    function closestHullPointXZ(x, z, hull, insetDistance) {
        if (!hull || hull.length < 3) return { x, z };
        if (pointInPolygonXZ(x, z, hull)) return { x, z };
        let cx = 0;
        let cz = 0;
        hull.forEach((point) => {
            cx += point.x;
            cz += point.z;
        });
        cx /= hull.length;
        cz /= hull.length;

        let bestX = cx;
        let bestZ = cz;
        let bestDistanceSq = Infinity;
        for (let i = 0, j = hull.length - 1; i < hull.length; j = i, i += 1) {
            const ax = hull[j].x;
            const az = hull[j].z;
            const bx = hull[i].x;
            const bz = hull[i].z;
            const abx = bx - ax;
            const abz = bz - az;
            const lengthSq = abx * abx + abz * abz;
            let t = 0;
            if (lengthSq > 1e-9) {
                t = THREE.MathUtils.clamp(((x - ax) * abx + (z - az) * abz) / lengthSq, 0, 1);
            }
            const px = ax + t * abx;
            const pz = az + t * abz;
            const distanceSq = (x - px) * (x - px) + (z - pz) * (z - pz);
            if (distanceSq < bestDistanceSq) {
                bestDistanceSq = distanceSq;
                bestX = px;
                bestZ = pz;
            }
        }

        const toCenterX = cx - bestX;
        const toCenterZ = cz - bestZ;
        const centerDistance = Math.hypot(toCenterX, toCenterZ);
        if (centerDistance > 1e-5) {
            const inset = Math.min(insetDistance, centerDistance * 0.35) / centerDistance;
            bestX += toCenterX * inset;
            bestZ += toCenterZ * inset;
        }
        return { x: bestX, z: bestZ };
    }

    function measure(item) {
        const rig = item?.humanoidRig;
        if (!item?.root || !rig) return null;
        item.root.updateMatrixWorld(true);

        const masses = effectiveMasses(rig);
        const com = new THREE.Vector3();
        let totalMass = 0;
        masses.forEach((mass, slot) => {
            const position = boneWorldPosition(rig.getBone(slot));
            com.addScaledVector(position, mass);
            totalMass += mass;
        });
        if (totalMass <= 1e-8) return null;
        com.divideScalar(totalMass);

        const left = groundedFoot(item, rig, "left");
        const right = groundedFoot(item, rig, "right");
        let useLeft = left?.grounded === true;
        let useRight = right?.grounded === true;
        if (!useLeft && !useRight && (left || right)) {
            if (left && right) {
                useLeft = left.lowest <= right.lowest + 0.05 * scaleForItem(item);
                useRight = right.lowest <= left.lowest + 0.05 * scaleForItem(item);
            } else {
                useLeft = Boolean(left);
                useRight = Boolean(right);
            }
        }

        const rawPoints = [];
        if (useLeft) rawPoints.push(...supportPointsForFoot(item, left));
        if (useRight) rawPoints.push(...supportPointsForFoot(item, right));
        const hull = convexHullXZ(rawPoints);
        const scale = scaleForItem(item);
        const closest = closestHullPointXZ(com.x, com.z, hull, 0.018 * scale);
        const balanced = hull.length >= 3 ? pointInPolygonXZ(com.x, com.z, hull) : null;
        return {
            com,
            supportHull: hull,
            balanced,
            closest,
            leftGrounded: useLeft,
            rightGrounded: useRight,
            scale
        };
    }

    function ensureOverlay() {
        if (overlayGroup || typeof scene === "undefined" || !scene) return overlayGroup;
        overlayGroup = new THREE.Group();
        overlayGroup.name = "__Poser3DAutoposeOverlay__";
        overlayGroup.userData.poser3dEnvironment = true;
        overlayGroup.renderOrder = 998;

        balancedMaterial = new THREE.MeshBasicMaterial({ color: 0x4ade80, depthTest: false, transparent: true, opacity: 0.9 });
        offBalanceMaterial = new THREE.MeshBasicMaterial({ color: 0xef4444, depthTest: false, transparent: true, opacity: 0.95 });
        supportMaterial = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true, opacity: 0.82 });
        const plumbMaterial = new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true, opacity: 0.9 });

        const supportGeometry = new THREE.BufferGeometry();
        supportGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
        supportGeometry.setDrawRange(0, 0);
        supportLine = new THREE.LineLoop(supportGeometry, supportMaterial);
        supportLine.renderOrder = 998;
        supportLine.frustumCulled = false;
        overlayGroup.add(supportLine);

        comMarker = new THREE.Mesh(new THREE.SphereGeometry(0.025, 16, 10), balancedMaterial);
        comMarker.renderOrder = 999;
        comMarker.frustumCulled = false;
        overlayGroup.add(comMarker);

        const plumbGeometry = new THREE.BufferGeometry();
        plumbGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(2 * 3), 3));
        plumbLine = new THREE.Line(plumbGeometry, plumbMaterial);
        plumbLine.renderOrder = 998;
        plumbLine.frustumCulled = false;
        overlayGroup.add(plumbLine);

        scene.add(overlayGroup);
        return overlayGroup;
    }

    function setOverlayVisible(visible) {
        if (!overlayGroup) return;
        overlayGroup.visible = visible;
    }

    function updateOverlay(measurement, visible) {
        if (!ensureOverlay()) return;
        if (!visible || !measurement) {
            setOverlayVisible(false);
            return;
        }
        overlayGroup.visible = true;
        const scaledRadius = 0.025 * measurement.scale;
        comMarker.scale.setScalar(scaledRadius / 0.025);
        comMarker.position.copy(measurement.com);
        comMarker.material = measurement.balanced === false ? offBalanceMaterial : balancedMaterial;
        const plumbPositions = plumbLine.geometry.attributes.position;
        plumbPositions.setXYZ(0, measurement.com.x, measurement.com.y, measurement.com.z);
        plumbPositions.setXYZ(1, measurement.com.x, FLOOR_Y, measurement.com.z);
        plumbPositions.needsUpdate = true;
        if (measurement.supportHull.length >= 3) {
            supportLine.visible = true;
            const supportPositions = supportLine.geometry.attributes.position;
            measurement.supportHull.slice(0, 8).forEach((point, index) => {
                supportPositions.setXYZ(index, point.x, point.y, point.z);
            });
            supportPositions.needsUpdate = true;
            supportLine.geometry.setDrawRange(0, Math.min(8, measurement.supportHull.length));
        } else {
            supportLine.visible = false;
            supportLine.geometry.setDrawRange(0, 0);
        }
    }

    function refreshPanel(measurement) {
        const section = document.getElementById("autopose-section");
        if (!section) return;
        const item = activeSceneItem();
        const hasSupport = supported(item);
        const locked = item?.locked === true;
        section.hidden = !hasSupport;
        ["autopose-enable", "autopose-plant-feet", "autopose-overlay-toggle", "autopose-follow-slider"].forEach((id) => {
            const element = document.getElementById(id);
            if (element) element.disabled = !hasSupport || locked;
        });
        const status = document.getElementById("autopose-balance-status");
        if (status) {
            if (!measurement || measurement.balanced === null) {
                status.textContent = "Balance --";
                status.dataset.tone = "idle";
            } else {
                status.textContent = measurement.balanced ? "Balanced" : "Off balance";
                status.dataset.tone = measurement.balanced ? "balanced" : "off_balance";
            }
        }
    }

    function refresh() {
        const item = activeSceneItem();
        const measurement = supported(item) ? measure(item) : null;
        lastMeasurement = measurement;
        updateOverlay(measurement, Boolean(settings.showOverlay && measurement));
        refreshPanel(measurement);
        if (typeof window.Poser3DRequestRender === "function") window.Poser3DRequestRender("autopose-lite");
        return measurement;
    }

    function involvedLegSides(descriptor, mirrorMode = false) {
        if (descriptor?.kind !== "limb" && descriptor?.kind !== "upperLimb") return [];
        const limb = descriptor.limb;
        const side = limb === "leftLeg" ? "left" : limb === "rightLeg" ? "right" : null;
        if (!side) return [];
        const sides = [side];
        if (mirrorMode) sides.push(side === "left" ? "right" : "left");
        return sides;
    }

    function captureDragState(session) {
        if (!settings.enabled || !session?.humanoidRig || session.item?.locked === true) return null;
        if (!supported(session.item)) return null;
        const rig = session.humanoidRig;
        session.root?.updateMatrixWorld?.(true);
        const state = { feet: {} };
        ["left", "right"].forEach((side) => {
            const positions = groundedFoot(session.item, rig, side);
            if (!positions?.foot || !positions.grounded) return;
            state.feet[side] = {
                position: positions.foot.clone(),
                quaternion: positions.bones.foot ? extractWorldRotationQuat(positions.bones.foot, new THREE.Quaternion()) : null,
                grounded: true
            };
        });
        return Object.keys(state.feet).length ? state : null;
    }

    function currentPoleDirection(rootPos, midPos, endPos) {
        const axis = endPos.clone().sub(rootPos);
        if (axis.lengthSq() < 1e-10) return new THREE.Vector3(0, 0, 1);
        axis.normalize();
        const pole = midPos.clone().sub(rootPos).addScaledVector(axis, -midPos.clone().sub(rootPos).dot(axis));
        if (pole.lengthSq() < 1e-8) {
            const fallback = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
            return fallback.addScaledVector(axis, -fallback.dot(axis)).normalize();
        }
        return pole.normalize();
    }

    function solvePlantedFoot(session, side, target) {
        const rig = session.humanoidRig;
        const bones = footBones(rig, side);
        if (!bones.upper || !bones.lower || !bones.foot || !target?.position) return false;
        session.root?.updateMatrixWorld?.(true);
        const rootPos = boneWorldPosition(bones.upper);
        const midPos = boneWorldPosition(bones.lower);
        const endPos = boneWorldPosition(bones.foot);
        const pole = currentPoleDirection(rootPos, midPos, endPos);
        return window.Poser3DDirectPose?.solveTwoBoneIK?.(
            bones.upper,
            bones.lower,
            bones.foot,
            target.position,
            pole,
            {
                humanoidRig: rig,
                updateRoot: session.root,
                effectorWorldQuat: target.quaternion || null
            }
        ) === true;
    }

    function translateHipsWorld(session, offsetWorld) {
        const hips = session.humanoidRig?.getBone("Hips");
        if (!hips?.parent || offsetWorld.lengthSq() < 1e-12) return false;
        const world = boneWorldPosition(hips).add(offsetWorld);
        hips.parent.updateMatrixWorld(true);
        hips.parent.worldToLocal(world);
        hips.position.copy(world);
        hips.updateMatrixWorld(true);
        session.root?.updateMatrixWorld?.(true);
        return true;
    }

    function applyTorsoFollow(session, targetWorld) {
        if (!settings.enabled || settings.bodyFollow <= 0.001) return false;
        if (session?.descriptor?.kind !== "spine" || !targetWorld || !session.startTargetWorld) return false;
        const follow = THREE.MathUtils.clamp(settings.bodyFollow, 0, 1);
        const delta = targetWorld.clone().sub(session.startTargetWorld);
        if (delta.lengthSq() < 1e-10) return false;
        const forward = horizontalForward(session.item);
        const downward = Math.max(0, -delta.y);
        const offset = new THREE.Vector3(
            delta.x * follow * 0.45,
            delta.y * follow * 0.72,
            delta.z * follow * 0.30
        ).addScaledVector(forward, -downward * follow * 0.22);

        const hips = session.humanoidRig?.getBone("Hips");
        if (!hips?.parent) return false;
        const world = boneWorldPosition(hips).add(offset);
        const minimumY = 0.18 * scaleForItem(session.item);
        if (world.y < minimumY) world.y = minimumY;
        hips.parent.updateMatrixWorld(true);
        hips.parent.worldToLocal(world);
        hips.position.copy(world);
        hips.updateMatrixWorld(true);
        session.root?.updateMatrixWorld?.(true);
        return true;
    }

    function applyBalanceFollow(session) {
        if (!settings.enabled || settings.bodyFollow <= 0.001) return false;
        if (!session?.descriptor || session.descriptor.kind === "hips" || session.descriptor.kind === "finger") return false;
        const measurement = measure(session.item);
        if (!measurement || measurement.balanced !== false || !measurement.supportHull.length) return false;
        const dx = measurement.closest.x - measurement.com.x;
        const dz = measurement.closest.z - measurement.com.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.006 * measurement.scale) return false;
        const strength = THREE.MathUtils.clamp(settings.bodyFollow, 0, 1) * 0.75;
        return translateHipsWorld(session, new THREE.Vector3(dx * strength, 0, dz * strength));
    }

    function applyBeforeSolve(session, targetWorld) {
        if (!settings.enabled || !session?.humanoidRig || session.item?.locked === true) return false;
        return applyTorsoFollow(session, targetWorld);
    }

    function applyAfterSolve(session, dragState, options = {}, resolvePrimary = null) {
        if (!settings.enabled || !session?.humanoidRig || session.item?.locked === true) return false;
        const involvedSides = new Set(involvedLegSides(session.descriptor, options.mirrorMode === true));
        const plantCapturedFeet = () => {
            if (!settings.plantFeet || !dragState?.feet) return false;
            let planted = false;
            ["left", "right"].forEach((side) => {
                if (involvedSides.has(side)) return;
                const target = dragState.feet[side];
                if (!target) return;
                planted = solvePlantedFoot(session, side, target) || planted;
            });
            session.root?.updateMatrixWorld?.(true);
            return planted;
        };

        let changed = plantCapturedFeet();
        const balanceChanged = applyBalanceFollow(session);
        changed = balanceChanged || changed;
        if (balanceChanged) {
            if (typeof resolvePrimary === "function" && resolvePrimary() === true) changed = true;
            changed = plantCapturedFeet() || changed;
        }
        session.root?.updateMatrixWorld?.(true);
        return changed;
    }

    function bindControls() {
        const enableToggle = document.getElementById("autopose-enable");
        const plantToggle = document.getElementById("autopose-plant-feet");
        const overlayToggle = document.getElementById("autopose-overlay-toggle");
        const followSlider = document.getElementById("autopose-follow-slider");
        const followValue = document.getElementById("autopose-follow-value");
        if (enableToggle) {
            enableToggle.checked = settings.enabled;
            enableToggle.addEventListener("change", () => {
                settings.enabled = enableToggle.checked === true;
                refresh();
            });
        }
        if (plantToggle) {
            plantToggle.checked = settings.plantFeet;
            plantToggle.addEventListener("change", () => {
                settings.plantFeet = plantToggle.checked === true;
                refresh();
            });
        }
        if (overlayToggle) {
            overlayToggle.checked = settings.showOverlay;
            overlayToggle.addEventListener("change", () => {
                settings.showOverlay = overlayToggle.checked === true;
                refresh();
            });
        }
        if (followSlider) {
            followSlider.value = String(Math.round(settings.bodyFollow * 100));
            followSlider.addEventListener("input", () => {
                settings.bodyFollow = THREE.MathUtils.clamp(Number(followSlider.value) / 100, 0, 1);
                if (followValue) followValue.textContent = `${Math.round(settings.bodyFollow * 100)}%`;
                refresh();
            });
        }
        if (followValue) followValue.textContent = `${Math.round(settings.bodyFollow * 100)}%`;
    }

    window.Poser3DAutoposeLite = {
        settings,
        supported,
        measure,
        refresh,
        captureDragState,
        applyBeforeSolve,
        applyAfterSolve,
        getOverlayGroup: () => overlayGroup,
        lastMeasurement: () => lastMeasurement
    };

    bindControls();
    window.addEventListener("poser3d:active-item-changed", refresh);
    window.addEventListener("poser3d:humanoid-rig-changed", refresh);
    window.addEventListener("poser3d:object-lock-changed", refresh);
    window.addEventListener("poser3d:bone-pose-changed", refresh);
    window.addEventListener("poser3d:object-transform-changed", refresh);
    refresh();
}());
