// Deterministic direct surface posing solver.
// Adapted from seypose's hybrid chain mapping for Poser3D's Three.js r128 runtime.
(function () {
    const FINGER_SLOT_RE = /^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)([1234]?)$/;

    function slotForBone(humanoidRig, bone) {
        if (!humanoidRig || !bone) return null;
        const mapping = humanoidRig.boneToSlot;
        if (!mapping) return null;
        if (mapping instanceof Map) return mapping.get(bone) || mapping.get(bone.name) || null;
        return mapping[bone.name] || null;
    }

    function hasChain(rig, slots) {
        return slots.every((slot) => Boolean(rig.getBone(slot)));
    }

    function resolveChain(humanoidRig, boneOrSlot) {
        if (!humanoidRig) return null;
        const slot = typeof boneOrSlot === "string" ? boneOrSlot : slotForBone(humanoidRig, boneOrSlot);
        if (!slot) return null;

        const fingerMatch = FINGER_SLOT_RE.exec(slot);
        if (fingerMatch) {
            const side = fingerMatch[1] === "Left" ? "left" : "right";
            const finger = fingerMatch[2].toLowerCase();
            const prefix = fingerMatch[1] + "Hand" + fingerMatch[2];
            if (!hasChain(humanoidRig, [prefix + "1", prefix + "2", prefix + "3"])) return null;
            const oppositePrefix = (side === "left" ? "RightHand" : "LeftHand") + fingerMatch[2];
            return {
                kind: "finger",
                grabbedSlot: slot,
                anchorSlot: prefix + "1",
                effectorSlot: prefix + "3",
                side,
                finger,
                mirrorSlot: oppositePrefix + (fingerMatch[3] || "3"),
                label: (side === "left" ? "Left" : "Right") + " " + fingerMatch[2]
            };
        }

        const limbSpecs = {
            LeftHand: ["limb", "LeftArm", "LeftForeArm", "LeftHand", "leftArm", "left", "Left Hand"],
            RightHand: ["limb", "RightArm", "RightForeArm", "RightHand", "rightArm", "right", "Right Hand"],
            LeftFoot: ["limb", "LeftUpLeg", "LeftLeg", "LeftFoot", "leftLeg", "left", "Left Foot"],
            LeftToeBase: ["limb", "LeftUpLeg", "LeftLeg", "LeftFoot", "leftLeg", "left", "Left Foot"],
            RightFoot: ["limb", "RightUpLeg", "RightLeg", "RightFoot", "rightLeg", "right", "Right Foot"],
            RightToeBase: ["limb", "RightUpLeg", "RightLeg", "RightFoot", "rightLeg", "right", "Right Foot"],
            LeftForeArm: ["pole", "LeftArm", "LeftForeArm", "LeftHand", "leftArm", "left", "Left Elbow Pole"],
            RightForeArm: ["pole", "RightArm", "RightForeArm", "RightHand", "rightArm", "right", "Right Elbow Pole"],
            LeftLeg: ["pole", "LeftUpLeg", "LeftLeg", "LeftFoot", "leftLeg", "left", "Left Knee Pole"],
            RightLeg: ["pole", "RightUpLeg", "RightLeg", "RightFoot", "rightLeg", "right", "Right Knee Pole"]
        };
        const limbSpec = limbSpecs[slot];
        if (limbSpec) {
            const [kind, anchorSlot, midSlot, effectorSlot, limb, side, label] = limbSpec;
            if (!hasChain(humanoidRig, [anchorSlot, midSlot, effectorSlot])) return null;
            return {
                kind,
                grabbedSlot: slot,
                anchorSlot,
                midSlot,
                effectorSlot,
                limb,
                side,
                mirrorSlot: mirrorCanonicalSlot(slot),
                label
            };
        }

        const upperSpecs = {
            LeftArm: ["LeftArm", "LeftForeArm", "leftArm", "left", "Left Upper Arm"],
            RightArm: ["RightArm", "RightForeArm", "rightArm", "right", "Right Upper Arm"],
            LeftUpLeg: ["LeftUpLeg", "LeftLeg", "leftLeg", "left", "Left Thigh"],
            RightUpLeg: ["RightUpLeg", "RightLeg", "rightLeg", "right", "Right Thigh"]
        };
        const upperSpec = upperSpecs[slot];
        if (upperSpec) {
            const [anchorSlot, effectorSlot, limb, side, label] = upperSpec;
            if (!hasChain(humanoidRig, [anchorSlot, effectorSlot])) return null;
            return {
                kind: "upperLimb",
                grabbedSlot: slot,
                anchorSlot,
                effectorSlot,
                limb,
                side,
                mirrorSlot: mirrorCanonicalSlot(slot),
                label
            };
        }

        if (slot === "LeftShoulder" || slot === "RightShoulder") {
            const side = slot === "LeftShoulder" ? "left" : "right";
            const armSlot = side === "left" ? "LeftArm" : "RightArm";
            if (!hasChain(humanoidRig, [slot, armSlot])) return null;
            return {
                kind: "clavicle",
                grabbedSlot: slot,
                anchorSlot: slot,
                effectorSlot: armSlot,
                side,
                mirrorSlot: mirrorCanonicalSlot(slot),
                label: side === "left" ? "Left Shoulder" : "Right Shoulder"
            };
        }

        if (slot === "Hips") {
            if (!humanoidRig.getBone("Hips")) return null;
            return {
                kind: "hips",
                grabbedSlot: slot,
                anchorSlot: "Hips",
                effectorSlot: "Hips",
                label: "Pelvis / Hips"
            };
        }

        if (slot === "Spine" || slot === "Spine1" || slot === "Spine2") {
            const chainSlots = ["Spine", "Spine1", "Spine2"]
                .slice(0, slot === "Spine" ? 1 : slot === "Spine1" ? 2 : 3)
                .filter((entry) => Boolean(humanoidRig.getBone(entry)));
            if (!chainSlots.length) return null;
            return {
                kind: "spine",
                grabbedSlot: slot,
                anchorSlot: humanoidRig.getBone("Hips") ? "Hips" : chainSlots[0],
                effectorSlot: slot,
                spineSlots: chainSlots,
                label: slot === "Spine" ? "Lower Torso" : slot === "Spine1" ? "Mid Torso" : "Upper Torso"
            };
        }

        if (slot === "Neck" || slot === "Head") {
            const neckBone = humanoidRig.getBone("Neck");
            const headBone = humanoidRig.getBone("Head");
            if (!neckBone && !headBone) return null;
            return {
                kind: "head",
                grabbedSlot: slot,
                anchorSlot: neckBone ? "Neck" : "Head",
                effectorSlot: headBone ? "Head" : "Neck",
                label: slot
            };
        }

        return null;
    }

    function mirrorCanonicalSlot(slot) {
        if (!slot) return null;
        if (slot.indexOf("Left") === 0) return "Right" + slot.slice(4);
        if (slot.indexOf("Right") === 0) return "Left" + slot.slice(5);
        return null;
    }

    function boneWorldPosition(bone, out = new THREE.Vector3()) {
        return bone.getWorldPosition(out);
    }

    function extractWorldRotationQuat(object, out) {
        if (window.Poser3DHumanoidRig?.extractWorldRotationQuat) {
            return window.Poser3DHumanoidRig.extractWorldRotationQuat(object, out || new THREE.Quaternion());
        }
        return object.getWorldQuaternion(out || new THREE.Quaternion());
    }

    function quaternionDot(a, b) {
        return a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    }

    function ensureQuaternionHemisphere(quaternion, reference) {
        if (quaternionDot(quaternion, reference) < 0) {
            quaternion.set(-quaternion.x, -quaternion.y, -quaternion.z, -quaternion.w);
        }
        return quaternion;
    }

    function quaternionLog(quaternion) {
        const q = quaternion.clone().normalize();
        if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        const sinHalf = Math.hypot(q.x, q.y, q.z);
        if (sinHalf < 1e-10) return new THREE.Vector3();
        const angle = 2 * Math.atan2(sinHalf, q.w);
        return new THREE.Vector3(q.x / sinHalf, q.y / sinHalf, q.z / sinHalf).multiplyScalar(angle);
    }

    function worldQuatErrorVector(desiredWorldQuat, currentWorldQuat) {
        return quaternionLog(desiredWorldQuat.clone().multiply(currentWorldQuat.clone().invert()));
    }

    function refineBoneWorldQuatScaleSafe(bone, desiredWorldQuat) {
        const axes = [
            new THREE.Vector3(1, 0, 0),
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(0, 0, 1)
        ];
        const epsilon = 1e-4;

        function measureWorldQuat() {
            bone.updateWorldMatrix(true, false);
            return extractWorldRotationQuat(bone, new THREE.Quaternion());
        }

        let bestQuaternion = bone.quaternion.clone();
        let bestError = worldQuatErrorVector(desiredWorldQuat, measureWorldQuat()).length();
        for (let iteration = 0; iteration < 6; iteration += 1) {
            const currentWorld = measureWorldQuat();
            const errorVector = worldQuatErrorVector(desiredWorldQuat, currentWorld);
            const errorLength = errorVector.length();
            if (errorLength < bestError) {
                bestError = errorLength;
                bestQuaternion = bone.quaternion.clone();
            }
            if (errorLength < 1e-5) break;

            const baseQuaternion = bone.quaternion.clone();
            const columns = [];
            axes.forEach((axis) => {
                bone.quaternion.copy(baseQuaternion)
                    .multiply(new THREE.Quaternion().setFromAxisAngle(axis, epsilon))
                    .normalize();
                const perturbedWorld = measureWorldQuat();
                columns.push(quaternionLog(perturbedWorld.multiply(currentWorld.clone().invert())).divideScalar(epsilon));
            });
            bone.quaternion.copy(baseQuaternion);

            const normalMatrix = [[1e-8, 0, 0], [0, 1e-8, 0], [0, 0, 1e-8]];
            const normalTarget = [0, 0, 0];
            columns.forEach((column) => {
                for (let row = 0; row < 3; row += 1) {
                    normalTarget[row] += column.getComponent(row) * errorVector.getComponent(row);
                    for (let columnIndex = 0; columnIndex < 3; columnIndex += 1) {
                        normalMatrix[row][columnIndex] += column.getComponent(row) * column.getComponent(columnIndex);
                    }
                }
            });
            const deltas = solve3x3(normalMatrix, normalTarget);
            if (!deltas) break;

            let accepted = false;
            [1, 0.5, 0.25, 0.1].forEach((stepScale) => {
                if (accepted) return;
                bone.quaternion.copy(baseQuaternion);
                axes.forEach((axis, axisIndex) => {
                    const angle = deltas[axisIndex] * stepScale;
                    if (Math.abs(angle) > 1e-12) {
                        bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
                    }
                });
                bone.quaternion.normalize();
                const nextError = worldQuatErrorVector(desiredWorldQuat, measureWorldQuat()).length();
                if (nextError < errorLength) {
                    accepted = true;
                    if (nextError < bestError) {
                        bestError = nextError;
                        bestQuaternion = bone.quaternion.clone();
                    }
                }
            });
            if (!accepted) {
                bone.quaternion.copy(baseQuaternion);
                break;
            }
        }
        bone.quaternion.copy(bestQuaternion);
        bone.updateWorldMatrix(true, false);
    }

    function setBoneWorldQuatScaleSafe(bone, desiredWorldQuat) {
        const previous = bone.quaternion.clone();
        if (bone.parent) {
            bone.parent.updateMatrixWorld(true);
            const parentWorld = extractWorldRotationQuat(bone.parent, new THREE.Quaternion());
            bone.quaternion.copy(parentWorld).invert().multiply(desiredWorldQuat).normalize();
        } else {
            bone.quaternion.copy(desiredWorldQuat).normalize();
        }
        ensureQuaternionHemisphere(bone.quaternion, previous);
        bone.updateWorldMatrix(true, false);
        const initialError = worldQuatErrorVector(
            desiredWorldQuat,
            extractWorldRotationQuat(bone, new THREE.Quaternion())
        ).length();
        if (initialError > 1e-4) refineBoneWorldQuatScaleSafe(bone, desiredWorldQuat);
    }

    function perpendicularVector(axis) {
        const seed = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        return new THREE.Vector3().crossVectors(axis, seed).normalize();
    }

    function safeSetFromUnitVectors(from, to, out) {
        const cross = new THREE.Vector3().crossVectors(from, to);
        const w = from.dot(to) + 1;
        if (w < 1e-8) {
            const axis = perpendicularVector(from);
            return out.set(axis.x, axis.y, axis.z, 0);
        }
        return out.set(cross.x, cross.y, cross.z, w).normalize();
    }

    function applyWorldRotationDelta(bone, deltaWorld) {
        const world = extractWorldRotationQuat(bone, new THREE.Quaternion());
        const desired = deltaWorld.clone().multiply(world).normalize();
        setBoneWorldQuatScaleSafe(bone, desired);
        bone.updateMatrixWorld(true);
    }

    function rotateBoneSegment(bone, jointWorld, currentEndWorld, desiredEndWorld, maxAngle) {
        const current = currentEndWorld.clone().sub(jointWorld);
        const desired = desiredEndWorld.clone().sub(jointWorld);
        if (current.lengthSq() < 1e-10 || desired.lengthSq() < 1e-10) return false;
        current.normalize();
        desired.normalize();
        const delta = safeSetFromUnitVectors(current, desired, new THREE.Quaternion());
        if (Number.isFinite(maxAngle)) {
            const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(delta.w), 0, 1));
            if (angle > maxAngle && angle > 1e-6) {
                delta.slerp(new THREE.Quaternion(), 1 - maxAngle / angle).normalize();
            }
        }
        applyWorldRotationDelta(bone, delta);
        return true;
    }

    function solveSingleBoneAim(bone, anchorWorld, startEffectorWorld, targetWorld, maxAngle) {
        if (!bone) return false;
        return rotateBoneSegment(bone, anchorWorld, startEffectorWorld, targetWorld, maxAngle || Math.PI * 0.92);
    }

    function currentPoleDirection(rootPos, midPos, endPos) {
        const axis = endPos.clone().sub(rootPos);
        if (axis.lengthSq() < 1e-10) return perpendicularVector(new THREE.Vector3(0, 1, 0));
        axis.normalize();
        const pole = midPos.clone().sub(rootPos).addScaledVector(axis, -midPos.clone().sub(rootPos).dot(axis));
        if (pole.lengthSq() < 1e-8) return perpendicularVector(axis);
        return pole.normalize();
    }

    function solveTwoBoneIK(upperBone, lowerBone, effectorBone, targetPosition, poleDirection, solveOptions = null) {
        if (window.Poser3DIKHardening?.solveTwoBoneIK && solveOptions?.useHardened !== false) {
            return window.Poser3DIKHardening.solveTwoBoneIK(
                upperBone,
                lowerBone,
                effectorBone,
                targetPosition,
                poleDirection,
                {
                    humanoidRig: solveOptions?.humanoidRig || null,
                    updateRoot: solveOptions?.updateRoot || upperBone,
                    effectorWorldQuat: solveOptions?.effectorWorldQuat || null,
                    anatomicalLimits: window.SkeletonRig?.isAnatomicalLimitsEnabled?.() === true
                }
            ).ok;
        }
        if (!upperBone || !lowerBone || !effectorBone) return false;
        upperBone.updateMatrixWorld(true);
        lowerBone.updateMatrixWorld(true);
        effectorBone.updateMatrixWorld(true);

        let rootPos = boneWorldPosition(upperBone);
        let midPos = boneWorldPosition(lowerBone);
        let endPos = boneWorldPosition(effectorBone);
        const upperLen = rootPos.distanceTo(midPos);
        const lowerLen = midPos.distanceTo(endPos);
        if (upperLen < 1e-7 || lowerLen < 1e-7) return false;

        const toTarget = targetPosition.clone().sub(rootPos);
        const rawDistance = toTarget.length();
        if (rawDistance < 1e-8) return false;
        const axis = toTarget.clone().divideScalar(rawDistance);
        const minReach = Math.abs(upperLen - lowerLen) + 1e-5;
        const maxReach = upperLen + lowerLen - 1e-5;
        const distance = THREE.MathUtils.clamp(rawDistance, minReach, maxReach);
        const clampedTarget = rootPos.clone().addScaledVector(axis, distance);

        const projected = (upperLen * upperLen - lowerLen * lowerLen + distance * distance) / (2 * distance);
        const bendRadius = Math.sqrt(Math.max(0, upperLen * upperLen - projected * projected));
        let pole = poleDirection && poleDirection.lengthSq() > 1e-8
            ? poleDirection.clone().normalize()
            : currentPoleDirection(rootPos, midPos, endPos);
        pole.addScaledVector(axis, -pole.dot(axis));
        if (pole.lengthSq() < 1e-8) pole = perpendicularVector(axis);
        pole.normalize();

        const midTarget = rootPos.clone()
            .addScaledVector(axis, projected)
            .addScaledVector(pole, bendRadius);
        rotateBoneSegment(upperBone, rootPos, midPos, midTarget, Math.PI);

        lowerBone.updateMatrixWorld(true);
        effectorBone.updateMatrixWorld(true);
        midPos = boneWorldPosition(lowerBone);
        endPos = boneWorldPosition(effectorBone);
        rotateBoneSegment(lowerBone, midPos, endPos, clampedTarget, Math.PI);
        effectorBone.updateMatrixWorld(true);
        return true;
    }

    function solve3x3(matrix, rhs) {
        const a = matrix[0][0];
        const b = matrix[0][1];
        const c = matrix[0][2];
        const d = matrix[1][0];
        const e = matrix[1][1];
        const f = matrix[1][2];
        const g = matrix[2][0];
        const h = matrix[2][1];
        const i = matrix[2][2];
        const c00 = e * i - f * h;
        const c01 = -(d * i - f * g);
        const c02 = d * h - e * g;
        const c10 = -(b * i - c * h);
        const c11 = a * i - c * g;
        const c12 = -(a * h - b * g);
        const c20 = b * f - c * e;
        const c21 = -(a * f - c * d);
        const c22 = a * e - b * d;
        const determinant = a * c00 + b * c01 + c * c02;
        if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-14) return null;
        return [
            (c00 * rhs[0] + c10 * rhs[1] + c20 * rhs[2]) / determinant,
            (c01 * rhs[0] + c11 * rhs[1] + c21 * rhs[2]) / determinant,
            (c02 * rhs[0] + c12 * rhs[1] + c22 * rhs[2]) / determinant
        ];
    }

    // Nonuniform inherited scale makes the analytic two-bone solve approximate rather than
    // exact. Correct only the fixed-end residual numerically, using the minimum rotation
    // step suggested by the measured chain Jacobian so most of the pole motion survives.
    function correctFixedEndEffector(upperBone, lowerBone, effectorBone, desiredEndWorld, updateRoot) {
        if (!upperBone || !lowerBone || !effectorBone || !desiredEndWorld) return false;
        const bones = [upperBone, lowerBone];
        const axes = [
            new THREE.Vector3(1, 0, 0),
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(0, 0, 1)
        ];
        const epsilon = 1e-4;
        const tolerance = 1e-5;
        const damping = 1e-5;

        function updateChain() {
            if (updateRoot?.updateMatrixWorld) updateRoot.updateMatrixWorld(true);
            else {
                upperBone.updateMatrixWorld(true);
                lowerBone.updateMatrixWorld(true);
                effectorBone.updateMatrixWorld(true);
            }
        }

        function restoreQuaternions(quaternions) {
            bones.forEach((bone, index) => bone.quaternion.copy(quaternions[index]));
            updateChain();
        }

        function applyRotationStep(deltas, scale) {
            bones.forEach((bone, boneIndex) => {
                axes.forEach((axis, axisIndex) => {
                    const angle = deltas[boneIndex * axes.length + axisIndex] * scale;
                    if (Math.abs(angle) < 1e-12) return;
                    bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
                });
                bone.quaternion.normalize();
            });
            updateChain();
        }

        updateChain();
        for (let iteration = 0; iteration < 8; iteration += 1) {
            updateChain();
            const actualEnd = boneWorldPosition(effectorBone);
            const residual = desiredEndWorld.clone().sub(actualEnd);
            const error = residual.length();
            if (error < tolerance) return true;

            const baseQuaternions = bones.map((bone) => bone.quaternion.clone());
            const columns = [];
            bones.forEach((bone) => {
                axes.forEach((axis) => {
                    restoreQuaternions(baseQuaternions);
                    bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, epsilon)).normalize();
                    updateChain();
                    columns.push(boneWorldPosition(effectorBone).sub(actualEnd).divideScalar(epsilon));
                });
            });
            restoreQuaternions(baseQuaternions);

            const normalMatrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
            columns.forEach((column) => {
                for (let row = 0; row < 3; row += 1) {
                    for (let columnIndex = 0; columnIndex < 3; columnIndex += 1) {
                        normalMatrix[row][columnIndex] += column.getComponent(row) * column.getComponent(columnIndex);
                    }
                }
            });
            for (let index = 0; index < 3; index += 1) normalMatrix[index][index] += damping;
            const normalY = solve3x3(normalMatrix, [residual.x, residual.y, residual.z]);
            if (!normalY) return false;
            const deltas = columns.map((column) => (
                column.x * normalY[0] + column.y * normalY[1] + column.z * normalY[2]
            ));
            if (!deltas.every(Number.isFinite)) return false;
            const deltaNorm = Math.sqrt(deltas.reduce((sum, value) => sum + value * value, 0));
            if (deltaNorm < 1e-10) return false;

            const initialScale = Math.min(1, 0.35 / deltaNorm);
            let bestError = error;
            let bestQuaternions = null;
            for (let attempt = 0; attempt < 5; attempt += 1) {
                const scale = initialScale * Math.pow(0.35, attempt);
                restoreQuaternions(baseQuaternions);
                applyRotationStep(deltas, scale);
                const candidateError = desiredEndWorld.distanceTo(boneWorldPosition(effectorBone));
                if (candidateError < bestError) {
                    bestError = candidateError;
                    bestQuaternions = bones.map((bone) => bone.quaternion.clone());
                }
                if (candidateError < tolerance || candidateError < error * 0.82) break;
            }
            if (!bestQuaternions) {
                restoreQuaternions(baseQuaternions);
                return false;
            }
            restoreQuaternions(bestQuaternions);
        }
        updateChain();
        return desiredEndWorld.distanceTo(boneWorldPosition(effectorBone)) < tolerance;
    }

    function mirrorWorldPoint(root, pointWorld) {
        root.updateMatrixWorld(true);
        const local = root.worldToLocal(pointWorld.clone());
        local.x = -local.x;
        return root.localToWorld(local);
    }

    function mirrorWorldVector(root, vectorWorld) {
        const rootRotation = extractWorldRotationQuat(root, new THREE.Quaternion());
        const local = vectorWorld.clone().applyQuaternion(rootRotation.clone().invert());
        local.x = -local.x;
        return local.applyQuaternion(rootRotation);
    }

    function limbBones(rig, limb) {
        const slots = limb === "leftArm"
            ? ["LeftArm", "LeftForeArm", "LeftHand"]
            : limb === "rightArm"
                ? ["RightArm", "RightForeArm", "RightHand"]
                : limb === "leftLeg"
                    ? ["LeftUpLeg", "LeftLeg", "LeftFoot"]
                    : ["RightUpLeg", "RightLeg", "RightFoot"];
        return slots.map((slot) => rig.getBone(slot));
    }

    function solveLimb(session, targetWorld, mirror) {
        const rig = session.humanoidRig;
        const [rootBone, midBone, endBone] = limbBones(rig, session.descriptor.limb);
        if (!rootBone || !midBone || !endBone) return;
        const rootPos = boneWorldPosition(rootBone);
        const midPos = boneWorldPosition(midBone);
        const endPos = boneWorldPosition(endBone);
        const pole = currentPoleDirection(rootPos, midPos, endPos);
        solveTwoBoneIK(rootBone, midBone, endBone, targetWorld, pole, {
            humanoidRig: rig,
            updateRoot: session.root
        });

        if (!mirror) return;
        const oppositeLimb = session.descriptor.limb === "leftArm" ? "rightArm"
            : session.descriptor.limb === "rightArm" ? "leftArm"
                : session.descriptor.limb === "leftLeg" ? "rightLeg" : "leftLeg";
        const [oppRoot, oppMid, oppEnd] = limbBones(rig, oppositeLimb);
        if (!oppRoot || !oppMid || !oppEnd) return;
        const oppRootPos = boneWorldPosition(oppRoot);
        const oppMidPos = boneWorldPosition(oppMid);
        const oppEndPos = boneWorldPosition(oppEnd);
        solveTwoBoneIK(
            oppRoot,
            oppMid,
            oppEnd,
            mirrorWorldPoint(session.root, targetWorld),
            mirrorWorldVector(session.root, currentPoleDirection(oppRootPos, oppMidPos, oppEndPos)),
            {
                humanoidRig: rig,
                updateRoot: session.root
            }
        );
    }

    function solvePole(session, targetWorld, mirror) {
        const rig = session.humanoidRig;
        const [rootBone, midBone, endBone] = limbBones(rig, session.descriptor.limb);
        if (!rootBone || !midBone || !endBone) return;

        function solveFixedEnd(root, mid, end, poleTarget) {
            const rootPos = boneWorldPosition(root);
            const endPos = boneWorldPosition(end);
            const endWorldQuat = extractWorldRotationQuat(end, new THREE.Quaternion());
            const axis = endPos.clone().sub(rootPos);
            if (axis.lengthSq() < 1e-10) return;
            axis.normalize();
            const pole = poleTarget.clone().sub(rootPos);
            pole.addScaledVector(axis, -pole.dot(axis));
            if (pole.lengthSq() < 1e-8) return;
            const desiredPole = pole.normalize().clone();
            const poleDotTolerance = Math.cos(THREE.MathUtils.degToRad(1));
            for (let iteration = 0; iteration < 5; iteration += 1) {
                if (!solveTwoBoneIK(root, mid, end, endPos, desiredPole, {
                    humanoidRig: rig,
                    updateRoot: session.root,
                    effectorWorldQuat: endWorldQuat,
                    useHardened: false
                })) return;
                correctFixedEndEffector(root, mid, end, endPos, session.root);
                setBoneWorldQuatScaleSafe(end, endWorldQuat);
                session.root?.updateMatrixWorld?.(true);
                const endError = endPos.distanceTo(boneWorldPosition(end));
                const actualPole = currentPoleDirection(rootPos, boneWorldPosition(mid), endPos);
                if (endError < 2e-5 && actualPole.dot(desiredPole) > poleDotTolerance) return;
            }
        }

        solveFixedEnd(rootBone, midBone, endBone, targetWorld);
        if (!mirror) return;
        const oppositeLimb = session.descriptor.limb === "leftArm" ? "rightArm"
            : session.descriptor.limb === "rightArm" ? "leftArm"
                : session.descriptor.limb === "leftLeg" ? "rightLeg" : "leftLeg";
        const [oppRoot, oppMid, oppEnd] = limbBones(rig, oppositeLimb);
        if (oppRoot && oppMid && oppEnd) {
            solveFixedEnd(oppRoot, oppMid, oppEnd, mirrorWorldPoint(session.root, targetWorld));
        }
    }

    function solveUpperLimb(session, targetWorld, mirror) {
        const rig = session.humanoidRig;
        const anchor = rig.getBone(session.descriptor.anchorSlot);
        if (!anchor) return;
        const anchorPos = boneWorldPosition(anchor);
        const effector = rig.getBone(session.descriptor.effectorSlot);
        const currentEnd = effector ? boneWorldPosition(effector) : session.startTargetWorld.clone();
        solveSingleBoneAim(anchor, anchorPos, currentEnd, targetWorld, Math.PI * 0.92);

        if (!mirror || !session.descriptor.mirrorSlot) return;
        const oppAnchor = rig.getBone(session.descriptor.mirrorSlot);
        const oppEffectorSlot = session.descriptor.mirrorSlot === "LeftArm" ? "LeftForeArm"
            : session.descriptor.mirrorSlot === "RightArm" ? "RightForeArm"
                : session.descriptor.mirrorSlot === "LeftUpLeg" ? "LeftLeg" : "RightLeg";
        const oppEffector = rig.getBone(oppEffectorSlot);
        if (!oppAnchor || !oppEffector) return;
        solveSingleBoneAim(
            oppAnchor,
            boneWorldPosition(oppAnchor),
            boneWorldPosition(oppEffector),
            mirrorWorldPoint(session.root, targetWorld),
            Math.PI * 0.92
        );
    }

    function solveClavicle(session, targetWorld, mirror) {
        const rig = session.humanoidRig;
        const anchor = rig.getBone(session.descriptor.anchorSlot);
        const arm = rig.getBone(session.descriptor.effectorSlot);
        if (!anchor) return;
        let savedArmWorld = null;
        if (arm) savedArmWorld = extractWorldRotationQuat(arm, new THREE.Quaternion());
        solveSingleBoneAim(
            anchor,
            boneWorldPosition(anchor),
            arm ? boneWorldPosition(arm) : session.startTargetWorld.clone(),
            targetWorld,
            THREE.MathUtils.degToRad(40)
        );
        if (arm && savedArmWorld) {
            setBoneWorldQuatScaleSafe(arm, savedArmWorld);
            arm.updateMatrixWorld(true);
        }

        if (!mirror || !session.descriptor.mirrorSlot) return;
        const oppAnchor = rig.getBone(session.descriptor.mirrorSlot);
        const oppArm = rig.getBone(session.descriptor.mirrorSlot === "LeftShoulder" ? "LeftArm" : "RightArm");
        if (!oppAnchor || !oppArm) return;
        const oppStart = boneWorldPosition(oppArm);
        const oppSaved = extractWorldRotationQuat(oppArm, new THREE.Quaternion());
        solveSingleBoneAim(
            oppAnchor,
            boneWorldPosition(oppAnchor),
            oppStart,
            mirrorWorldPoint(session.root, targetWorld),
            THREE.MathUtils.degToRad(40)
        );
        setBoneWorldQuatScaleSafe(oppArm, oppSaved);
        oppArm.updateMatrixWorld(true);
    }

    function solveSpine(session, targetWorld) {
        const rig = session.humanoidRig;
        const spineSlots = session.descriptor.spineSlots || [];
        const base = rig.getBone(session.descriptor.anchorSlot) || rig.getBone(spineSlots[0]);
        if (!base || !spineSlots.length) return;
        const anchorPos = boneWorldPosition(base);
        const effector = rig.getBone(session.descriptor.effectorSlot);
        const currentEnd = effector ? boneWorldPosition(effector) : session.startTargetWorld.clone();
        const current = currentEnd.clone().sub(anchorPos);
        const desired = targetWorld.clone().sub(anchorPos);
        if (current.lengthSq() < 1e-8 || desired.lengthSq() < 1e-8) return;
        current.normalize();
        desired.normalize();
        const delta = safeSetFromUnitVectors(current, desired, new THREE.Quaternion());
        const maxBend = Math.PI * 0.5;
        const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(delta.w), 0, 1));
        if (angle > maxBend && angle > 1e-6) {
            delta.slerp(new THREE.Quaternion(), 1 - maxBend / angle).normalize();
        }

        spineSlots.forEach((slot, index) => {
            const bone = rig.getBone(slot);
            if (!bone) return;
            const weight = spineSlots.length === 1 ? 1
                : spineSlots.length === 2 ? (index === 0 ? 0.45 : 0.55)
                    : index === 0 ? 0.26 : index === 1 ? 0.4 : 0.34;
            bone.updateMatrixWorld(true);
            const partial = new THREE.Quaternion().slerp(delta, weight);
            applyWorldRotationDelta(bone, partial);
        });
    }

    function solveHead(session, targetWorld) {
        const rig = session.humanoidRig;
        const neck = rig.getBone("Neck");
        const head = rig.getBone("Head");
        const base = neck || head;
        if (!base) return;
        const anchorPos = boneWorldPosition(base);
        const currentEnd = new THREE.Vector3();
        if (!headControlPosition(rig, session.descriptor, currentEnd)) currentEnd.copy(session.startTargetWorld);
        const current = currentEnd.clone().sub(anchorPos);
        const desired = targetWorld.clone().sub(anchorPos);
        if (current.lengthSq() < 1e-8 || desired.lengthSq() < 1e-8) return;
        current.normalize();
        desired.normalize();
        const delta = safeSetFromUnitVectors(current, desired, new THREE.Quaternion());
        const maxHead = THREE.MathUtils.degToRad(75);
        const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(delta.w), 0, 1));
        if (angle > maxHead && angle > 1e-6) {
            delta.slerp(new THREE.Quaternion(), 1 - maxHead / angle).normalize();
        }

        if (neck && head) {
            const neckDelta = new THREE.Quaternion().slerp(delta, 0.35);
            applyWorldRotationDelta(neck, neckDelta);
            const headDelta = new THREE.Quaternion().slerp(delta, 0.65);
            applyWorldRotationDelta(head, headDelta);
        } else {
            applyWorldRotationDelta(base, delta);
        }
    }

    function solveHips(session, targetWorld) {
        const hips = session.humanoidRig.getBone("Hips");
        if (!hips || !hips.parent) return;
        const delta = targetWorld.clone().sub(session.startTargetWorld);
        const desiredWorld = boneWorldPosition(hips).add(delta);
        hips.parent.updateMatrixWorld(true);
        hips.parent.worldToLocal(desiredWorld);
        hips.position.copy(desiredWorld);
        hips.updateMatrixWorld(true);
    }

    function fingerChain(rig, side, finger) {
        const cap = finger.charAt(0).toUpperCase() + finger.slice(1);
        const prefix = (side === "left" ? "LeftHand" : "RightHand") + cap;
        const b1 = rig.getBone(prefix + "1");
        const b2 = rig.getBone(prefix + "2");
        const b3 = rig.getBone(prefix + "3");
        if (!b1 || !b2 || !b3) return null;
        const b4 = rig.getBone(prefix + "4") || (b3.children || []).find((child) => child.isBone) || null;
        return { b1, b2, b3, b4, bones: [b1, b2, b3] };
    }

    function fingerTipPosition(chain, out = new THREE.Vector3()) {
        const p2 = boneWorldPosition(chain.b2);
        const p3 = boneWorldPosition(chain.b3);
        if (chain.b4) return boneWorldPosition(chain.b4, out);
        const direction = p3.clone().sub(p2);
        if (direction.lengthSq() < 1e-10) direction.set(0, 1, 0);
        direction.normalize();
        const length = Math.max(p2.distanceTo(p3) * 0.78, 0.005);
        return out.copy(p3).addScaledVector(direction, length);
    }

    function solveFinger(session, targetWorld, mirror) {
        const rig = session.humanoidRig;
        function solveSide(side, target) {
            const chain = fingerChain(rig, side, session.descriptor.finger);
            if (!chain) return;
            for (let iteration = 0; iteration < 7; iteration += 1) {
                for (let boneIndex = chain.bones.length - 1; boneIndex >= 0; boneIndex -= 1) {
                    const bone = chain.bones[boneIndex];
                    const joint = boneWorldPosition(bone);
                    const tip = fingerTipPosition(chain);
                    const current = tip.clone().sub(joint);
                    const desired = target.clone().sub(joint);
                    if (current.lengthSq() < 1e-10 || desired.lengthSq() < 1e-10) continue;
                    current.normalize();
                    desired.normalize();
                    const delta = safeSetFromUnitVectors(current, desired, new THREE.Quaternion());
                    const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(delta.w), 0, 1));
                    const maxStep = 0.32;
                    if (angle > maxStep && angle > 1e-6) {
                        delta.slerp(new THREE.Quaternion(), 1 - maxStep / angle).normalize();
                    }
                    applyWorldRotationDelta(bone, delta);
                }
            }
        }
        solveSide(session.descriptor.side, targetWorld);
        if (mirror) {
            solveSide(session.descriptor.side === "left" ? "right" : "left", mirrorWorldPoint(session.root, targetWorld));
        }
    }

    function headControlPosition(humanoidRig, descriptor, outTarget) {
        const effectorBone = humanoidRig?.getBone(descriptor?.effectorSlot);
        if (!effectorBone) return false;
        boneWorldPosition(effectorBone, outTarget);
        if (descriptor.grabbedSlot !== "Head") return true;
        const neck = humanoidRig.getBone("Neck");
        if (neck) {
            const neckPos = boneWorldPosition(neck);
            const direction = outTarget.clone().sub(neckPos);
            const length = direction.length();
            if (length > 1e-4) outTarget.addScaledVector(direction.divideScalar(length), Math.max(0.11, length * 0.85));
            else outTarget.y += 0.12;
        } else {
            outTarget.y += 0.12;
        }
        return true;
    }

    function computeTargetAndAnchor(humanoidRig, descriptor, outTarget, outAnchor) {
        if (!humanoidRig || !descriptor) return false;
        if (descriptor.kind === "finger") {
            const chain = fingerChain(humanoidRig, descriptor.side, descriptor.finger);
            if (!chain) return false;
            boneWorldPosition(chain.b1, outAnchor);
            fingerTipPosition(chain, outTarget);
            return true;
        }

        const anchorBone = humanoidRig.getBone(descriptor.anchorSlot);
        const effectorBone = humanoidRig.getBone(descriptor.effectorSlot);
        if (!anchorBone && !effectorBone) return false;
        if (anchorBone) boneWorldPosition(anchorBone, outAnchor);
        else boneWorldPosition(effectorBone, outAnchor);

        if (descriptor.kind === "pole" && descriptor.midSlot) {
            const midBone = humanoidRig.getBone(descriptor.midSlot);
            if (!midBone) return false;
            boneWorldPosition(midBone, outTarget);
            return true;
        }
        if (descriptor.kind === "head") {
            if (!headControlPosition(humanoidRig, descriptor, outTarget)) return false;
        } else if (effectorBone) boneWorldPosition(effectorBone, outTarget);
        else outTarget.copy(outAnchor);
        return true;
    }

    function capturePose(root) {
        const entries = [];
        root?.traverse?.((child) => {
            if (!child.isBone) return;
            entries.push({
                bone: child,
                position: child.position.clone(),
                quaternion: child.quaternion.clone(),
                scale: child.scale.clone()
            });
        });
        return { root, entries };
    }

    function restorePose(snapshot) {
        snapshot?.entries?.forEach((entry) => {
            entry.bone.position.copy(entry.position);
            entry.bone.quaternion.copy(entry.quaternion);
            entry.bone.scale.copy(entry.scale);
        });
        if (snapshot?.root) snapshot.root.updateMatrixWorld(true);
        else if (snapshot?.entries?.length) snapshot.entries[0].bone.updateMatrixWorld(true);
    }

    function solveFrame(session, targetWorld, options = {}) {
        if (!session?.descriptor || !session.humanoidRig) return false;
        restorePose(session.poseSnapshot);
        if (targetWorld.distanceToSquared(session.startTargetWorld) < 1e-12) return true;
        const autoposeDragState = window.Poser3DAutoposeLite?.captureDragState?.(session) || null;
        const mirror = options.mirrorMode === true;
        const solvePrimary = () => {
            switch (session.descriptor.kind) {
                case "limb":
                    solveLimb(session, targetWorld, mirror);
                    break;
                case "pole":
                    solvePole(session, targetWorld, mirror);
                    break;
                case "upperLimb":
                    solveUpperLimb(session, targetWorld, mirror);
                    break;
                case "clavicle":
                    solveClavicle(session, targetWorld, mirror);
                    break;
                case "spine":
                    solveSpine(session, targetWorld);
                    break;
                case "head":
                    solveHead(session, targetWorld);
                    break;
                case "hips":
                    solveHips(session, targetWorld);
                    break;
                case "finger":
                    solveFinger(session, targetWorld, mirror);
                    break;
                default:
                    return false;
            }
            return true;
        };
        if (session.descriptor.kind === "spine") {
            window.Poser3DAutoposeLite?.applyBeforeSolve?.(session, targetWorld);
        }
        if (!solvePrimary()) return false;
        window.Poser3DAutoposeLite?.applyAfterSolve?.(session, autoposeDragState, options, solvePrimary);
        session.root?.updateMatrixWorld?.(true);
        return true;
    }

    window.Poser3DDirectPose = {
        resolveChain,
        computeTargetAndAnchor,
        capturePose,
        restorePose,
        solveFrame,
        solveTwoBoneIK,
        mirrorWorldPoint
    };
}());
