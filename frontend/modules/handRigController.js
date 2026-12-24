// Canonical hand-state controller adapted from seypose.
// Provides deterministic per-finger curl/spread plus weighted palm fan/cupping.
(function () {
    "use strict";

    const FINGER_NAMES = ["thumb", "index", "middle", "ring", "pinky"];
    const FINGER_CAPITALIZED = {
        thumb: "Thumb",
        index: "Index",
        middle: "Middle",
        ring: "Ring",
        pinky: "Pinky"
    };
    const PALM_RAYS = ["index", "middle", "ring", "pinky"];

    function restEntry(humanoidRig, bone) {
        return bone ? humanoidRig.restPoseByUuid?.[bone.uuid] || null : null;
    }

    function handPrefix(side) {
        return side === "left" ? "LeftHand" : "RightHand";
    }

    function createDefaultHandState() {
        const curl = {};
        const spread = {};
        FINGER_NAMES.forEach((finger) => {
            curl[finger] = 0;
            spread[finger] = 0;
        });
        return { curl, spread, palmSpread: 0 };
    }

    function cloneHandState(state) {
        const clean = createDefaultHandState();
        FINGER_NAMES.forEach((finger) => {
            clean.curl[finger] = THREE.MathUtils.clamp(Number(state?.curl?.[finger]) || 0, 0, 1);
            clean.spread[finger] = THREE.MathUtils.clamp(Number(state?.spread?.[finger]) || 0, -1, 1);
        });
        clean.palmSpread = THREE.MathUtils.clamp(Number(state?.palmSpread) || 0, -1, 1);
        return clean;
    }

    function computeHandPalmFrame(humanoidRig, side) {
        const prefix = handPrefix(side);
        const sideSign = side === "left" ? 1 : -1;
        const restPos = (slot) => {
            const bone = humanoidRig.getBone(slot);
            const rest = restEntry(humanoidRig, bone);
            return rest ? rest.worldPosition.clone() : null;
        };

        const pHand = restPos(prefix);
        const pIndex1 = restPos(`${prefix}Index1`);
        const pPinky1 = restPos(`${prefix}Pinky1`);
        const pMiddle1 = restPos(`${prefix}Middle1`);

        const palmForward = new THREE.Vector3(sideSign, 0, 0);
        const acrossPalm = new THREE.Vector3(0, 0, -1);
        if (pHand && (pMiddle1 || pIndex1)) {
            palmForward.copy((pMiddle1 || pIndex1).clone().sub(pHand));
            if (palmForward.lengthSq() > 1e-8) palmForward.normalize();
        }
        let handWidth = 0.064;
        if (pIndex1 && pPinky1) {
            acrossPalm.copy(pPinky1).sub(pIndex1);
            const width = acrossPalm.length();
            if (width > 1e-4) {
                handWidth = width;
                acrossPalm.divideScalar(width);
            } else {
                acrossPalm.set(0, 0, -1);
            }
        }

        const palmNormal = new THREE.Vector3();
        if (side === "left") palmNormal.crossVectors(acrossPalm, palmForward);
        else palmNormal.crossVectors(palmForward, acrossPalm);
        if (palmNormal.lengthSq() < 1e-6) palmNormal.set(0, -1, 0);
        palmNormal.normalize();

        return { palmForward, acrossPalm, palmNormal, handWidth, sideSign, restPos };
    }

    function computeFingerCurlAxisCharSpace(frame, side, finger, phalanx, outDir) {
        const prefix = handPrefix(side);
        const cap = FINGER_CAPITALIZED[finger];
        const curPos = frame.restPos(`${prefix}${cap}${phalanx}`);
        if (!curPos) return null;

        const nextPos = phalanx < 3 ? frame.restPos(`${prefix}${cap}${phalanx + 1}`) : null;
        const prevPos = phalanx > 1 ? frame.restPos(`${prefix}${cap}${phalanx - 1}`) : frame.restPos(prefix);
        const dir = outDir || new THREE.Vector3();
        if (nextPos) dir.copy(nextPos).sub(curPos);
        else if (prevPos) dir.copy(curPos).sub(prevPos);
        else dir.copy(frame.palmForward);
        if (dir.lengthSq() < 1e-6) dir.copy(frame.palmForward);
        dir.normalize();

        const axis = new THREE.Vector3();
        if (finger === "thumb") {
            const pIndex1 = frame.restPos(`${prefix}Index1`);
            const pPinky1 = frame.restPos(`${prefix}Pinky1`);
            if (phalanx === 1 && pIndex1 && pPinky1) {
                const padTarget = pIndex1.clone()
                    .lerp(pPinky1, 0.85)
                    .addScaledVector(frame.palmNormal, 0.28 * frame.handWidth)
                    .addScaledVector(frame.palmForward, -0.12 * frame.handWidth);
                const oppositionDirection = padTarget.sub(curPos);
                if (oppositionDirection.lengthSq() > 1e-7) {
                    axis.crossVectors(dir, oppositionDirection.normalize());
                }
            }
            if (axis.lengthSq() < 1e-6) {
                const foldTarget = frame.acrossPalm.clone()
                    .multiplyScalar(0.9)
                    .addScaledVector(frame.palmNormal, 0.4)
                    .addScaledVector(frame.palmForward, -0.15)
                    .normalize();
                axis.crossVectors(dir, foldTarget);
            }
            if (axis.lengthSq() < 1e-6) axis.copy(frame.palmForward);
            axis.normalize();
        } else {
            axis.crossVectors(dir, frame.palmNormal);
            if (axis.lengthSq() < 1e-6) axis.set(0, 0, -frame.sideSign);
            axis.normalize();
        }
        return axis;
    }

    function isDescendantOf(object, ancestor) {
        let current = object && object.parent;
        while (current) {
            if (current === ancestor) return true;
            current = current.parent;
        }
        return false;
    }

    function resolvePalmRayBones(humanoidRig, side) {
        const prefix = handPrefix(side);
        const hand = humanoidRig.getBone(prefix);
        const bones = {};
        let hasExplicitMetacarpals = false;
        PALM_RAYS.forEach((ray) => {
            const firstPhalanx = humanoidRig.getBone(`${prefix}${FINGER_CAPITALIZED[ray]}1`);
            if (!firstPhalanx) return;
            const parent = firstPhalanx.parent;
            if (hand && parent && parent.isBone && parent !== hand && isDescendantOf(parent, hand)) {
                bones[ray] = parent;
                hasExplicitMetacarpals = true;
            } else {
                bones[ray] = firstPhalanx;
            }
        });
        return { bones, hasExplicitMetacarpals };
    }

    function applyCharacterDeltaFromRest(bone, rest, characterDelta, baseQuaternion) {
        const localDelta = rest.worldQuaternion.clone().invert()
            .multiply(characterDelta)
            .multiply(rest.worldQuaternion)
            .normalize();
        bone.quaternion.copy(baseQuaternion || rest.localQuaternion).multiply(localDelta).normalize();
    }

    function baseQuaternionFor(options, bone) {
        const bases = options && options.baseLocalQuaternions;
        if (!bases || !bone) return null;
        if (bases instanceof Map) return bases.get(bone.uuid) || null;
        return bases[bone.uuid] || null;
    }

    function applyHandPoseWithPalmSpread(humanoidRig, side, handState, options = {}) {
        if (!humanoidRig || !humanoidRig.hasFingers || typeof THREE === "undefined") {
            return { ok: false, applied: 0, reason: "no-finger-rig" };
        }
        const state = cloneHandState(handState);
        const prefix = handPrefix(side);
        const frame = computeHandPalmFrame(humanoidRig, side);
        const palmNormal = frame.palmNormal;
        const acrossPalm = frame.acrossPalm;
        const palmForward = frame.palmForward;
        const sideSign = frame.sideSign;
        const palmSpread = state.palmSpread;
        const openAmt = Math.max(0, palmSpread);
        const crunchAmt = Math.max(0, -palmSpread);
        let applied = 0;

        const cupAxis = new THREE.Vector3().crossVectors(acrossPalm, palmNormal);
        if (cupAxis.lengthSq() < 1e-6) cupAxis.copy(palmForward);
        cupAxis.normalize();

        let thumb1MaxOpp = 0.72;
        const pT1 = frame.restPos(`${prefix}Thumb1`);
        const pT2 = frame.restPos(`${prefix}Thumb2`);
        const pIdx1 = frame.restPos(`${prefix}Index1`);
        const pPnk1 = frame.restPos(`${prefix}Pinky1`);
        if (pT1 && pT2 && pIdx1 && pPnk1) {
            const dirT1 = pT2.clone().sub(pT1).normalize();
            const pad = pIdx1.clone()
                .lerp(pPnk1, 0.85)
                .addScaledVector(palmNormal, 0.28 * frame.handWidth)
                .addScaledVector(palmForward, -0.12 * frame.handWidth);
            const oppositionDirection = pad.sub(pT1).normalize();
            const angle = Math.acos(THREE.MathUtils.clamp(dirT1.dot(oppositionDirection), -1, 1));
            thumb1MaxOpp = THREE.MathUtils.clamp(angle * 0.72, 0.42, 1.05);
        }

        const palmRays = resolvePalmRayBones(humanoidRig, side);
        const palmRayBones = palmRays.bones;
        const hasExplicitMetacarpals = palmRays.hasExplicitMetacarpals;
        const metaOpenFan = { index: 0.04, middle: -0.05, ring: -0.16, pinky: -0.28 };
        const metaCupWeight = { index: 0, middle: 0.14, ring: 0.34, pinky: 0.56 };

        if (hasExplicitMetacarpals) {
            PALM_RAYS.forEach((ray) => {
                const bone = palmRayBones[ray];
                const rest = restEntry(humanoidRig, bone);
                if (!bone || !rest) return;
                const splayRad = openAmt * metaOpenFan[ray] * 0.65
                    - crunchAmt * (ray === "index" ? -0.08 : metaCupWeight[ray] * 0.2);
                const cupRad = crunchAmt * metaCupWeight[ray] * 0.55
                    - openAmt * metaCupWeight[ray] * 0.18;
                const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(palmNormal, sideSign * splayRad);
                const cupQuaternion = new THREE.Quaternion().setFromAxisAngle(cupAxis, cupRad);
                const characterDelta = spreadQuaternion.multiply(cupQuaternion).normalize();
                applyCharacterDeltaFromRest(bone, rest, characterDelta, baseQuaternionFor(options, bone));
                applied += 1;
            });
        }

        const openFanWeights = { thumb: 0.46, index: 0.34, middle: 0.04, ring: -0.24, pinky: -0.48 };
        const crunchTuckWeights = { thumb: -0.35, index: -0.12, middle: 0, ring: 0.14, pinky: 0.28 };

        FINGER_NAMES.forEach((finger) => {
            const cap = FINGER_CAPITALIZED[finger];
            const baseCurl = state.curl[finger];
            const baseSpread = state.spread[finger];
            const effectiveCurl = THREE.MathUtils.clamp(
                baseCurl + crunchAmt * (finger === "thumb" ? 0.48 : 0.62) - openAmt * 0.28,
                0,
                1
            );
            const effectiveSpread = THREE.MathUtils.clamp(
                baseSpread + openAmt * openFanWeights[finger] + crunchAmt * crunchTuckWeights[finger],
                -1.2,
                1.2
            );

            for (let phalanx = 1; phalanx <= 3; phalanx += 1) {
                const slot = `${prefix}${cap}${phalanx}`;
                const bone = humanoidRig.getBone(slot);
                const rest = restEntry(humanoidRig, bone);
                if (!bone || !rest) continue;
                const segmentDirection = new THREE.Vector3();
                const curlAxis = computeFingerCurlAxisCharSpace(frame, side, finger, phalanx, segmentDirection);
                if (!curlAxis) continue;

                let characterDelta;
                if (finger === "thumb") {
                    const curlAngle = effectiveCurl * (phalanx === 1 ? thumb1MaxOpp : phalanx === 2 ? 0.58 : 0.82);
                    const curlQuaternion = new THREE.Quaternion().setFromAxisAngle(curlAxis, curlAngle);
                    if (phalanx === 1) {
                        const spreadAxis = new THREE.Vector3().crossVectors(segmentDirection, curlAxis);
                        if (spreadAxis.lengthSq() < 1e-6) spreadAxis.copy(palmNormal);
                        spreadAxis.normalize();
                        const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(spreadAxis, sideSign * effectiveSpread * 0.42);
                        characterDelta = spreadQuaternion.multiply(curlQuaternion).normalize();
                    } else {
                        characterDelta = curlQuaternion;
                    }
                } else {
                    const curlAngle = effectiveCurl * (phalanx === 1 ? 1.15 : phalanx === 2 ? 1.35 : 1.05);
                    const curlQuaternion = new THREE.Quaternion().setFromAxisAngle(curlAxis, curlAngle);
                    if (phalanx === 1) {
                        const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(
                            palmNormal,
                            sideSign * effectiveSpread * 0.34
                        );
                        if (!hasExplicitMetacarpals) {
                            const ray = finger;
                            const cupAngle = crunchAmt * metaCupWeight[ray] * 0.42
                                - openAmt * metaCupWeight[ray] * 0.14;
                            const cupQuaternion = new THREE.Quaternion().setFromAxisAngle(cupAxis, cupAngle);
                            characterDelta = cupQuaternion.multiply(spreadQuaternion).multiply(curlQuaternion).normalize();
                        } else {
                            characterDelta = spreadQuaternion.multiply(curlQuaternion).normalize();
                        }
                    } else {
                        characterDelta = curlQuaternion;
                    }
                }

                applyCharacterDeltaFromRest(bone, rest, characterDelta, baseQuaternionFor(options, bone));
                applied += 1;
            }
        });

        humanoidRig.root?.updateMatrixWorld?.(true);
        return { ok: applied > 0, applied, reason: applied ? null : "no-matching-finger-bones" };
    }


    function applyIncrementalPalmSpreadDelta(humanoidRig, side, baseLocalQuats, deltaSpread) {
        if (!humanoidRig || !humanoidRig.hasFingers) return { ok: false, applied: 0, reason: "no-finger-rig" };
        const prefix = handPrefix(side);
        const frame = computeHandPalmFrame(humanoidRig, side);
        const palmNormal = frame.palmNormal;
        const acrossPalm = frame.acrossPalm;
        const palmForward = frame.palmForward;
        const sideSign = frame.sideSign;
        const cupAxis = new THREE.Vector3().crossVectors(acrossPalm, palmNormal);
        if (cupAxis.lengthSq() < 1e-6) cupAxis.copy(palmForward);
        cupAxis.normalize();

        const delta = THREE.MathUtils.clamp(Number(deltaSpread) || 0, -2, 2);
        const palmRays = resolvePalmRayBones(humanoidRig, side);
        const palmRayBones = palmRays.bones;
        const hasExplicitMetacarpals = palmRays.hasExplicitMetacarpals;
        const metaFanDelta = { index: 0.04, middle: -0.05, ring: -0.15, pinky: -0.26 };
        const metaCupDelta = { index: 0, middle: 0.12, ring: 0.28, pinky: 0.44 };
        let applied = 0;

        function baseFor(bone) {
            if (!bone) return null;
            if (baseLocalQuats instanceof Map) return baseLocalQuats.get(bone.uuid) || baseLocalQuats.get(bone.name) || null;
            return baseLocalQuats?.[bone.uuid] || baseLocalQuats?.[bone.name] || null;
        }

        function applyDeltaOnBase(bone, rest, characterDelta) {
            const baseQuaternion = baseFor(bone);
            if (!baseQuaternion) return;
            const localDelta = rest.worldQuaternion.clone().invert()
                .multiply(characterDelta)
                .multiply(rest.worldQuaternion)
                .normalize();
            bone.quaternion.copy(baseQuaternion).multiply(localDelta).normalize();
            applied += 1;
        }

        if (hasExplicitMetacarpals) {
            PALM_RAYS.forEach((ray) => {
                const bone = palmRayBones[ray];
                const rest = restEntry(humanoidRig, bone);
                if (!bone || !rest) return;
                const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(
                    palmNormal,
                    sideSign * delta * metaFanDelta[ray] * 0.65
                );
                const cupQuaternion = new THREE.Quaternion().setFromAxisAngle(
                    cupAxis,
                    -delta * metaCupDelta[ray] * 0.36
                );
                applyDeltaOnBase(bone, rest, spreadQuaternion.multiply(cupQuaternion).normalize());
            });
        }

        const fanDeltaWeights = { thumb: 0.44, index: 0.32, middle: 0.04, ring: -0.22, pinky: -0.44 };
        const curlPerSpread = { thumb: -0.24, index: -0.26, middle: -0.28, ring: -0.32, pinky: -0.34 };

        FINGER_NAMES.forEach((finger) => {
            const cap = FINGER_CAPITALIZED[finger];
            for (let phalanx = 1; phalanx <= 3; phalanx += 1) {
                const bone = humanoidRig.getBone(`${prefix}${cap}${phalanx}`);
                const rest = restEntry(humanoidRig, bone);
                if (!bone || !rest) continue;
                const segmentDirection = new THREE.Vector3();
                const curlAxis = computeFingerCurlAxisCharSpace(frame, side, finger, phalanx, segmentDirection);
                if (!curlAxis) continue;
                const curlFraction = phalanx === 1 ? 0.55 : phalanx === 2 ? 0.85 : 0.65;
                const curlQuaternion = new THREE.Quaternion().setFromAxisAngle(
                    curlAxis,
                    delta * curlPerSpread[finger] * curlFraction
                );
                let characterDelta;
                if (phalanx === 1) {
                    if (finger === "thumb") {
                        const spreadAxis = new THREE.Vector3().crossVectors(segmentDirection, curlAxis);
                        if (spreadAxis.lengthSq() < 1e-6) spreadAxis.copy(palmNormal);
                        spreadAxis.normalize();
                        const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(
                            spreadAxis,
                            sideSign * delta * fanDeltaWeights.thumb * 0.45
                        );
                        characterDelta = spreadQuaternion.multiply(curlQuaternion).normalize();
                    } else {
                        const spreadQuaternion = new THREE.Quaternion().setFromAxisAngle(
                            palmNormal,
                            sideSign * delta * fanDeltaWeights[finger] * 0.38
                        );
                        if (!hasExplicitMetacarpals) {
                            const cupQuaternion = new THREE.Quaternion().setFromAxisAngle(
                                cupAxis,
                                -delta * metaCupDelta[finger] * 0.28
                            );
                            characterDelta = cupQuaternion.multiply(spreadQuaternion).multiply(curlQuaternion).normalize();
                        } else {
                            characterDelta = spreadQuaternion.multiply(curlQuaternion).normalize();
                        }
                    }
                } else {
                    characterDelta = curlQuaternion;
                }
                applyDeltaOnBase(bone, rest, characterDelta);
            }
        });

        humanoidRig.root?.updateMatrixWorld?.(true);
        return { ok: applied > 0, applied, reason: applied ? null : "no-matching-finger-bones" };
    }

    window.Poser3DHandRigController = {
        FINGER_NAMES,
        createDefaultHandState,
        cloneHandState,
        computeHandPalmFrame,
        computeFingerCurlAxisCharSpace,
        resolvePalmRayBones,
        applyHandPoseWithPalmSpread,
        applyIncrementalPalmSpreadDelta
    };
}());
