// Hardened analytic two-bone IK utilities.
// Backports stable pole-plane handling, canonical-space conversion, exact reach
// clamping, and pinned effector orientation from seypose for Three.js r128.
(function () {
    "use strict";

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
        bone.updateMatrixWorld(true);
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
    }

    function rotateBoneSegment(bone, jointWorld, currentEndWorld, desiredEndWorld) {
        const current = currentEndWorld.clone().sub(jointWorld);
        const desired = desiredEndWorld.clone().sub(jointWorld);
        if (current.lengthSq() < 1e-10 || desired.lengthSq() < 1e-10) return false;
        current.normalize();
        desired.normalize();
        const delta = safeSetFromUnitVectors(current, desired, new THREE.Quaternion());
        applyWorldRotationDelta(bone, delta);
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

    // Nonuniform inherited scale makes analytic world-space length assumptions approximate.
    // Correct only the positional residual numerically with a damped finite-difference
    // chain Jacobian, preserving as much of the requested pole plane as possible.
    function correctEffectorPosition(upperBone, lowerBone, effectorBone, desiredEndWorld, updateRoot) {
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

    function currentPoleDirection(rootPos, midPos, endPos) {
        const axis = endPos.clone().sub(rootPos);
        if (axis.lengthSq() < 1e-10) return perpendicularVector(new THREE.Vector3(0, 1, 0));
        axis.normalize();
        const rootToMid = midPos.clone().sub(rootPos);
        const pole = rootToMid.addScaledVector(axis, -rootToMid.dot(axis));
        if (pole.lengthSq() < 1e-8) return perpendicularVector(axis);
        return pole.normalize();
    }

    // Per-limb pole plane memory with hysteresis around the straight-limb singularity.
    function createPolePlaneStabilizer() {
        const previous = Object.create(null);
        const hasPrevious = Object.create(null);
        const inFallbackBand = Object.create(null);
        const enterSinThreshold = 0.22;
        const exitSinThreshold = 0.34;

        function reset(limb) {
            if (limb) {
                delete previous[limb];
                delete hasPrevious[limb];
                delete inFallbackBand[limb];
            } else {
                Object.keys(previous).forEach((key) => delete previous[key]);
                Object.keys(hasPrevious).forEach((key) => delete hasPrevious[key]);
                Object.keys(inFallbackBand).forEach((key) => delete inFallbackBand[key]);
            }
        }

        function seed(limb, poleDirection) {
            if (!limb || !poleDirection || poleDirection.lengthSq() < 1e-8) return;
            previous[limb] = poleDirection.clone().normalize();
            hasPrevious[limb] = true;
            inFallbackBand[limb] = false;
        }

        function anatomicalFallback(limb, limbDirection, forwardWorld) {
            const isKnee = limb === "leftLeg" || limb === "rightLeg";
            const fallback = (forwardWorld?.clone?.() || new THREE.Vector3(0, 0, 1)).multiplyScalar(isKnee ? 1 : -1);
            fallback.addScaledVector(limbDirection, -fallback.dot(limbDirection));
            if (fallback.lengthSq() < 1e-4) {
                fallback.set(0, isKnee ? 1 : -1, 0);
                fallback.addScaledVector(limbDirection, -fallback.dot(limbDirection));
            }
            if (fallback.lengthSq() < 1e-4) {
                fallback.set(limb === "leftArm" || limb === "leftLeg" ? 1 : -1, 0, 0);
                fallback.addScaledVector(limbDirection, -fallback.dot(limbDirection));
            }
            return fallback.lengthSq() > 1e-8 ? fallback.normalize() : perpendicularVector(limbDirection);
        }

        function stabilize(limb, limbDirection, desiredPoleDirection, forwardWorld, out = new THREE.Vector3()) {
            const axis = limbDirection.clone();
            if (axis.lengthSq() < 1e-10) {
                return out.copy(hasPrevious[limb] ? previous[limb] : (forwardWorld || new THREE.Vector3(0, 0, 1)));
            }
            axis.normalize();

            const candidate = desiredPoleDirection?.clone?.() || anatomicalFallback(limb, axis, forwardWorld);
            if (candidate.lengthSq() < 1e-10) candidate.copy(anatomicalFallback(limb, axis, forwardWorld));
            else candidate.normalize();
            candidate.addScaledVector(axis, -candidate.dot(axis));
            const candidateLength = candidate.length();

            let validPrevious = null;
            if (hasPrevious[limb]) {
                const transported = previous[limb].clone();
                transported.addScaledVector(axis, -transported.dot(axis));
                if (transported.lengthSq() > 1e-6) validPrevious = transported.normalize();
            }

            const wasHeld = Boolean(inFallbackBand[limb]);
            const nowHeld = wasHeld
                ? candidateLength < exitSinThreshold
                : candidateLength < enterSinThreshold;
            inFallbackBand[limb] = nowHeld;

            if (candidateLength >= exitSinThreshold) {
                candidate.divideScalar(candidateLength);
                if (validPrevious && candidate.dot(validPrevious) < -0.96) out.copy(validPrevious);
                else out.copy(candidate);
            } else if (validPrevious) {
                if (candidateLength > 1e-5) {
                    candidate.divideScalar(candidateLength);
                    if (candidate.dot(validPrevious) < 0) candidate.negate();
                    const rawBlend = nowHeld
                        ? Math.max(0, (candidateLength - enterSinThreshold * 0.5) / exitSinThreshold)
                        : (candidateLength - enterSinThreshold) / Math.max(1e-4, exitSinThreshold - enterSinThreshold);
                    const t = THREE.MathUtils.clamp(rawBlend, 0, 1);
                    out.copy(validPrevious).lerp(candidate, t * t * (3 - 2 * t));
                    if (out.lengthSq() < 1e-8) out.copy(validPrevious);
                    else out.normalize();
                } else {
                    out.copy(validPrevious);
                }
            } else {
                out.copy(anatomicalFallback(limb, axis, forwardWorld));
            }

            previous[limb] = out.clone().normalize();
            hasPrevious[limb] = true;
            return out;
        }

        return { reset, seed, stabilize };
    }

    function slotForBone(humanoidRig, bone) {
        if (!humanoidRig || !bone) return null;
        const mapping = humanoidRig.boneToSlot;
        if (!mapping) return null;
        if (mapping instanceof Map) return mapping.get(bone) || mapping.get(bone.name) || null;
        return mapping[bone.name] || null;
    }

    function inferCanonicalSlots(humanoidRig, upperBone, lowerBone, effectorBone) {
        const slots = [upperBone, lowerBone, effectorBone].map((bone) => slotForBone(humanoidRig, bone));
        return slots.every(Boolean) ? slots : null;
    }

    function limbKeyForSlots(slots) {
        if (!slots) return null;
        if (slots[1] === "LeftForeArm") return "leftArm";
        if (slots[1] === "RightForeArm") return "rightArm";
        if (slots[1] === "LeftLeg") return "leftLeg";
        if (slots[1] === "RightLeg") return "rightLeg";
        return null;
    }

    function basisQuaternion(xAxis, yAxis, out = new THREE.Quaternion()) {
        const x = xAxis.clone().normalize();
        const y = yAxis.clone().normalize();
        const z = new THREE.Vector3().crossVectors(x, y);
        if (z.lengthSq() < 1e-10) return out.identity();
        z.normalize();
        x.crossVectors(y, z).normalize();
        return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).normalize();
    }

    function hingedCanonicalOrientation(direction, hingeWorld, frame, isKnee) {
        const canonical = basisQuaternion(hingeWorld, direction, new THREE.Quaternion());
        if (frame?.hingeAxisCanonical) {
            const hingeFrom = new THREE.Vector3(
                frame.hingeAxisCanonical.x,
                0,
                frame.hingeAxisCanonical.z
            );
            if (hingeFrom.lengthSq() > 1e-6) {
                hingeFrom.normalize();
                const hingeTo = new THREE.Vector3(isKnee ? -1 : 1, 0, 0);
                const align = safeSetFromUnitVectors(hingeFrom, hingeTo, new THREE.Quaternion());
                canonical.multiply(align).normalize();
            }
        }
        return canonical;
    }

    function canonicalRollAngle(neutralCanonical, actualCanonical) {
        const relative = neutralCanonical.clone().invert().multiply(actualCanonical).normalize();
        if (relative.w < 0) relative.set(-relative.x, -relative.y, -relative.z, -relative.w);
        return Math.atan2(
            2 * (relative.w * relative.y + relative.x * relative.z),
            1 - 2 * (relative.y * relative.y + relative.x * relative.x)
        );
    }

    function applyCanonicalRoll(canonical, angle) {
        if (!Number.isFinite(angle) || Math.abs(angle) < 1e-8) return canonical;
        return canonical.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle)).normalize();
    }

    function canonicalLimbSolve(upperBone, lowerBone, targetBundle, slots, adapter) {
        const rootFrame = adapter?.getFrame?.(slots[0]) || adapter?.getSlotFrame?.(slots[0]);
        const midFrame = adapter?.getFrame?.(slots[1]) || adapter?.getSlotFrame?.(slots[1]);
        const setter = adapter?.setBoneFromCanonicalWorldQuaternion;
        if (!rootFrame || !midFrame || typeof setter !== "function") return false;

        const isKnee = slots[1] === "LeftLeg" || slots[1] === "RightLeg";
        const hingeWorld = new THREE.Vector3().crossVectors(targetBundle.pole, targetBundle.axis);
        if (isKnee) hingeWorld.negate();
        if (hingeWorld.lengthSq() < 1e-8) hingeWorld.set(1, 0, 0);
        else hingeWorld.normalize();

        let upperRoll = 0;
        let lowerRoll = 0;
        if (typeof adapter.getCanonicalWorldQuaternion === "function" && targetBundle.current) {
            const current = targetBundle.current;
            const currentHinge = new THREE.Vector3().crossVectors(current.pole, current.axis);
            if (isKnee) currentHinge.negate();
            if (currentHinge.lengthSq() > 1e-8) {
                currentHinge.normalize();
                const upperNeutral = hingedCanonicalOrientation(current.upperDirection, currentHinge, rootFrame, isKnee);
                const lowerNeutral = hingedCanonicalOrientation(current.lowerDirection, currentHinge, midFrame, isKnee);
                upperRoll = canonicalRollAngle(
                    upperNeutral,
                    adapter.getCanonicalWorldQuaternion(slots[0], upperBone, new THREE.Quaternion())
                );
                lowerRoll = canonicalRollAngle(
                    lowerNeutral,
                    adapter.getCanonicalWorldQuaternion(slots[1], lowerBone, new THREE.Quaternion())
                );
            }
        }

        const upperCanonical = applyCanonicalRoll(
            hingedCanonicalOrientation(targetBundle.upperDirection, hingeWorld, rootFrame, isKnee),
            upperRoll
        );
        setter.call(adapter, slots[0], upperBone, upperCanonical);
        upperBone.updateMatrixWorld(true);

        const lowerCanonical = applyCanonicalRoll(
            hingedCanonicalOrientation(targetBundle.lowerDirection, hingeWorld, midFrame, isKnee),
            lowerRoll
        );
        setter.call(adapter, slots[1], lowerBone, lowerCanonical);
        lowerBone.updateMatrixWorld(true);
        return true;
    }

    function solveTwoBoneIK(upperBone, lowerBone, effectorBone, targetPosition, poleDirection, options = {}) {
        if (!upperBone || !lowerBone || !effectorBone || !targetPosition) {
            return { ok: false, reason: "missing-chain" };
        }
        upperBone.updateMatrixWorld(true);
        lowerBone.updateMatrixWorld(true);
        effectorBone.updateMatrixWorld(true);

        const rootPos = boneWorldPosition(upperBone);
        const midPos = boneWorldPosition(lowerBone);
        const endPos = boneWorldPosition(effectorBone);
        const upperLen = rootPos.distanceTo(midPos);
        const lowerLen = midPos.distanceTo(endPos);
        if (upperLen < 1e-7 || lowerLen < 1e-7) return { ok: false, reason: "degenerate-chain" };

        const toTarget = targetPosition.clone().sub(rootPos);
        const rawDistance = toTarget.length();
        if (rawDistance < 1e-8) return { ok: false, reason: "target-at-root" };
        const axis = toTarget.clone().divideScalar(rawDistance);
        const minReach = Math.abs(upperLen - lowerLen) + 1e-5;
        const maxReach = upperLen + lowerLen - 1e-5;
        const distance = THREE.MathUtils.clamp(rawDistance, minReach, maxReach);
        const clampedTarget = rootPos.clone().addScaledVector(axis, distance);

        const noOpError = endPos.distanceTo(targetPosition);
        let orientationSettled = true;
        if (options.effectorWorldQuat) {
            const currentEffectorWorld = extractWorldRotationQuat(effectorBone, new THREE.Quaternion());
            const desiredEffectorWorld = options.effectorWorldQuat.clone().normalize();
            orientationSettled = 1 - Math.abs(quaternionDot(currentEffectorWorld, desiredEffectorWorld)) < 1e-7;
        }
        let poleSettled = true;
        if (poleDirection && poleDirection.lengthSq() > 1e-8) {
            const settledAxis = endPos.clone().sub(rootPos);
            if (settledAxis.lengthSq() > 1e-10) {
                settledAxis.normalize();
                const desiredPole = poleDirection.clone().normalize();
                desiredPole.addScaledVector(settledAxis, -desiredPole.dot(settledAxis));
                if (desiredPole.lengthSq() > 1e-8) {
                    desiredPole.normalize();
                    poleSettled = currentPoleDirection(rootPos, midPos, endPos).dot(desiredPole) > 0.999999;
                }
            }
        }
        if (!options.anatomicalLimits && noOpError < 1e-5 && orientationSettled && poleSettled) {
            return {
                ok: true,
                method: "analytic",
                error: noOpError,
                clampedDistance: rootPos.distanceTo(endPos),
                requestedDistance: noOpError,
                clampedTarget: targetPosition.clone(),
                midTarget: midPos.clone(),
                pole: currentPoleDirection(rootPos, midPos, endPos),
                slots: null,
                canonical: false,
                settled: true
            };
        }

        const humanoidRig = options.humanoidRig || null;
        const slots = options.slots || inferCanonicalSlots(humanoidRig, upperBone, lowerBone, effectorBone);
        const limbKey = options.limbKey || limbKeyForSlots(slots);
        const forwardWorld = options.forwardWorld || humanoidRig?.restForwardWorld || new THREE.Vector3(0, 0, 1);
        const fallbackPole = currentPoleDirection(rootPos, midPos, endPos);
        let pole = poleDirection?.clone?.() || fallbackPole;
        if (pole.lengthSq() < 1e-8) pole.copy(fallbackPole);
        else pole.normalize();

        if (options.poleStabilizer && limbKey) {
            pole = options.poleStabilizer.stabilize(limbKey, axis, pole, forwardWorld, new THREE.Vector3()).clone();
        } else {
            pole.addScaledVector(axis, -pole.dot(axis));
            if (pole.lengthSq() < 1e-8) pole.copy(fallbackPole).addScaledVector(axis, -fallbackPole.dot(axis));
            if (pole.lengthSq() < 1e-8) pole.copy(perpendicularVector(axis));
            pole.normalize();
        }

        const projected = (upperLen * upperLen - lowerLen * lowerLen + distance * distance) / (2 * distance);
        const bendRadius = Math.sqrt(Math.max(0, upperLen * upperLen - projected * projected));
        const midTarget = rootPos.clone()
            .addScaledVector(axis, projected)
            .addScaledVector(pole, bendRadius);
        const upperDirection = midTarget.clone().sub(rootPos).normalize();
        const lowerDirection = clampedTarget.clone().sub(midTarget);
        if (lowerDirection.lengthSq() < 1e-8) lowerDirection.copy(axis);
        else lowerDirection.normalize();

        const adapter = humanoidRig?.adapter || humanoidRig?.rigAdapter || null;
        const currentAxis = endPos.clone().sub(rootPos);
        if (currentAxis.lengthSq() > 1e-10) currentAxis.normalize();
        else currentAxis.copy(axis);
        const currentUpperDirection = midPos.clone().sub(rootPos);
        if (currentUpperDirection.lengthSq() > 1e-10) currentUpperDirection.normalize();
        else currentUpperDirection.copy(upperDirection);
        const currentLowerDirection = endPos.clone().sub(midPos);
        if (currentLowerDirection.lengthSq() > 1e-10) currentLowerDirection.normalize();
        else currentLowerDirection.copy(lowerDirection);
        const canonical = slots && canonicalLimbSolve(upperBone, lowerBone, {
            axis,
            pole,
            upperDirection,
            lowerDirection,
            current: {
                axis: currentAxis,
                pole: fallbackPole,
                upperDirection: currentUpperDirection,
                lowerDirection: currentLowerDirection
            }
        }, slots, adapter);

        if (!canonical) {
            rotateBoneSegment(upperBone, rootPos, midPos, midTarget);
            lowerBone.updateMatrixWorld(true);
            effectorBone.updateMatrixWorld(true);
            rotateBoneSegment(lowerBone, boneWorldPosition(lowerBone), boneWorldPosition(effectorBone), clampedTarget);
        }

        const updateRoot = options.updateRoot || upperBone;
        if (updateRoot?.updateMatrixWorld) updateRoot.updateMatrixWorld(true);
        let endError = clampedTarget.distanceTo(boneWorldPosition(effectorBone));
        if (endError > 1e-5) {
            correctEffectorPosition(upperBone, lowerBone, effectorBone, clampedTarget, updateRoot);
            if (updateRoot?.updateMatrixWorld) updateRoot.updateMatrixWorld(true);
            endError = clampedTarget.distanceTo(boneWorldPosition(effectorBone));
        }

        if (options.effectorWorldQuat) {
            setBoneWorldQuatScaleSafe(effectorBone, options.effectorWorldQuat);
        }
        effectorBone.updateMatrixWorld(true);

        if (options.anatomicalLimits && adapter && typeof adapter.clampSlotInCanonicalFrame === "function" && slots) {
            [upperBone, lowerBone, effectorBone].forEach((bone, index) => {
                if (!adapter.clampSlotInCanonicalFrame(slots[index], bone)) return;
                if (typeof options.limitHitBones?.add === "function") options.limitHitBones.add(bone.uuid);
                else if (Array.isArray(options.limitHitBones) && !options.limitHitBones.includes(bone.uuid)) {
                    options.limitHitBones.push(bone.uuid);
                }
            });
            if (updateRoot?.updateMatrixWorld) updateRoot.updateMatrixWorld(true);
            endError = clampedTarget.distanceTo(boneWorldPosition(effectorBone));
        }

        return {
            ok: endError < (options.tolerance || 0.006),
            method: canonical ? "canonical-analytic" : "analytic",
            error: endError,
            clampedDistance: distance,
            requestedDistance: rawDistance,
            clampedTarget,
            midTarget,
            pole,
            slots: slots || null,
            canonical: Boolean(canonical)
        };
    }

    window.Poser3DIKHardening = {
        createPolePlaneStabilizer,
        solveTwoBoneIK,
        correctEffectorPosition,
        currentPoleDirection,
        setBoneWorldQuatScaleSafe
    };
}());
