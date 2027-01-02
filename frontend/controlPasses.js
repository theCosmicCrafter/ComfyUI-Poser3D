// Browser-side aligned control-pass renderer for 3D Poser.
// Produces exact camera-aligned control planes from scene state; no pose
// detector or external inference service is involved.
(function () {
    const OPENPOSE_NAMES = [
        "nose", "neck", "right_shoulder", "right_elbow", "right_wrist",
        "left_shoulder", "left_elbow", "left_wrist", "right_hip", "right_knee", "right_ankle",
        "left_hip", "left_knee", "left_ankle", "right_eye", "left_eye", "right_ear", "left_ear"
    ];
    const OPENPOSE_LIMBS = [
        [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8],
        [8, 9], [9, 10], [1, 11], [11, 12], [12, 13], [1, 0],
        [0, 14], [14, 16], [0, 15], [15, 17]
    ];
    const OPENPOSE_COLORS = [
        [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0],
        [170, 255, 0], [85, 255, 0], [0, 255, 0], [0, 255, 85],
        [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255],
        [0, 0, 255], [85, 0, 255], [170, 0, 255], [255, 0, 255],
        [255, 0, 170], [255, 0, 85]
    ];
    const HAND_COLORS = [
        [255, 80, 80], [255, 160, 60], [255, 230, 60], [80, 220, 90], [60, 160, 255]
    ];
    const BODY_BONE_ALIASES = {
        hips: ["hips", "pelvis", "root", "j_bip_c_hips"],
        neck: ["neck", "neck_01", "j_bip_c_neck"],
        head: ["head", "j_bip_c_head"],
        left_shoulder: ["shoulder_l", "leftshoulder", "leftarmshoulder", "leftarm", "upperarm_l", "clavicle_l", "j_bip_l_shoulder", "j_bip_l_upperarm"],
        right_shoulder: ["shoulder_r", "rightshoulder", "rightarmshoulder", "rightarm", "upperarm_r", "clavicle_r", "j_bip_r_shoulder", "j_bip_r_upperarm"],
        left_elbow: ["forearm_l", "leftforearm", "leftelbow", "lowerarm_l", "j_bip_l_lowerarm"],
        right_elbow: ["forearm_r", "rightforearm", "rightelbow", "lowerarm_r", "j_bip_r_lowerarm"],
        left_wrist: ["hand_l", "lefthand", "leftwrist", "j_bip_l_hand"],
        right_wrist: ["hand_r", "righthand", "rightwrist", "j_bip_r_hand"],
        left_hip: ["thigh_l", "leftupleg", "lefthip", "j_bip_l_upperleg"],
        right_hip: ["thigh_r", "rightupleg", "righthip", "j_bip_r_upperleg"],
        left_knee: ["shin_l", "leftleg", "leftknee", "calf_l", "j_bip_l_lowerleg"],
        right_knee: ["shin_r", "rightleg", "rightknee", "calf_r", "j_bip_r_lowerleg"],
        left_ankle: ["foot_l", "leftfoot", "leftankle", "j_bip_l_foot"],
        right_ankle: ["foot_r", "rightfoot", "rightankle", "j_bip_r_foot"],
        left_toe: ["toebase_l", "lefttoebase", "toe_l", "lefttoe", "ball_l", "j_bip_l_toebase"],
        right_toe: ["toebase_r", "righttoebase", "toe_r", "righttoe", "ball_r", "j_bip_r_toebase"]
    };
    const CORE_OPENPOSE_JOINTS = [
        "neck", "right_shoulder", "right_elbow", "right_wrist",
        "left_shoulder", "left_elbow", "left_wrist", "right_hip", "right_knee", "right_ankle",
        "left_hip", "left_knee", "left_ankle"
    ];
    const CONTROL_TO_HUMANOID_SLOT = {
        hips: "Hips",
        neck: "Neck",
        head: "Head",
        left_shoulder: "LeftArm",
        right_shoulder: "RightArm",
        left_elbow: "LeftForeArm",
        right_elbow: "RightForeArm",
        left_wrist: "LeftHand",
        right_wrist: "RightHand",
        left_hip: "LeftUpLeg",
        right_hip: "RightUpLeg",
        left_knee: "LeftLeg",
        right_knee: "RightLeg",
        left_ankle: "LeftFoot",
        right_ankle: "RightFoot",
        left_toe: "LeftToeBase",
        right_toe: "RightToeBase"
    };

    function humanoidSlotForControlKey(canonical) {
        const key = String(canonical || "").toLowerCase();
        if (CONTROL_TO_HUMANOID_SLOT[key]) return CONTROL_TO_HUMANOID_SLOT[key];
        const finger = /^(left|right)_(thumb|index|middle|ring|pinky)([123])$/.exec(key);
        if (!finger) return null;
        const side = finger[1] === "left" ? "Left" : "Right";
        const fingerName = finger[2][0].toUpperCase() + finger[2].slice(1);
        return `${side}Hand${fingerName}${finger[3]}`;
    }

    function rgb(color, scale = 1) {
        return `rgb(${Math.round(color[0] * scale)},${Math.round(color[1] * scale)},${Math.round(color[2] * scale)})`;
    }

    function flattenKeypoints(points) {
        const flat = [];
        points.forEach((point) => {
            if (point && Number.isFinite(point[0]) && Number.isFinite(point[1])) flat.push(point[0], point[1], 1);
            else flat.push(0, 0, 0);
        });
        return flat;
    }

    function projectPoint(world, camera, width, height) {
        const ndc = world.clone().project(camera);
        if (![ndc.x, ndc.y, ndc.z].every(Number.isFinite) || ndc.z < -1 || ndc.z > 1) return null;
        return [(ndc.x + 1) * width / 2, (1 - ndc.y) * height / 2];
    }

    function normalizedBoneName(name) {
        return String(name || "").toLowerCase().replace(/^mixamorig\d*:/, "").replace(/[\s_:\-.]/g, "");
    }

    function normalizeBoneMap(map) {
        const normalized = {};
        if (!map || typeof map !== "object" || Array.isArray(map)) return normalized;
        Object.entries(map).forEach(([canonical, actual]) => {
            const key = String(canonical || "").trim().toLowerCase();
            const value = String(actual || "").trim();
            if (!/^[a-z][a-z0-9_]*$/.test(key) || !value || value.length > 160) return;
            normalized[key] = value;
        });
        return normalized;
    }

    function collectBones(root) {
        const bones = [];
        root.updateWorldMatrix(true, true);
        root.traverse((child) => {
            if (child.isBone) bones.push(child);
        });
        const byNorm = new Map();
        bones.forEach((bone) => {
            const key = normalizedBoneName(bone.name);
            if (!byNorm.has(key)) byNorm.set(key, bone);
        });
        const humanoidRig = window.Poser3DHumanoidRig;
        const mhrRig = humanoidRig?.detectMhrRig?.(bones) || null;
        const rigifyRig = mhrRig ? null : humanoidRig?.detectRigifyRig?.(bones) || null;
        return { bones, byNorm, mhrRig, rigifyRig, familyRig: mhrRig || rigifyRig };
    }

    function findMappedBone(rig, boneMap, canonical) {
        const mapped = boneMap && canonical ? boneMap[String(canonical).toLowerCase()] : null;
        if (!mapped) return null;
        const exactNameMatch = Array.isArray(rig.bones)
            ? rig.bones.find((bone) => bone.name === mapped)
            : null;
        if (exactNameMatch) return exactNameMatch;
        const wanted = normalizedBoneName(mapped);
        const exact = rig.byNorm.get(wanted);
        if (exact) return exact;
        for (const [key, bone] of rig.byNorm) {
            if (key.endsWith(wanted)) return bone;
        }
        return null;
    }

    function findBone(rig, names, boneMap = null, canonical = null) {
        const mapped = findMappedBone(rig, boneMap, canonical);
        if (mapped) return mapped;
        const familySlot = humanoidSlotForControlKey(canonical);
        const familyName = familySlot ? rig.familyRig?.slotToBoneName?.[familySlot] : null;
        if (familyName) {
            const exactNameMatch = rig.bones.find((bone) => bone.name === familyName);
            if (exactNameMatch) return exactNameMatch;
        }
        for (const name of names) {
            const bone = rig.byNorm.get(normalizedBoneName(name));
            if (bone) return bone;
        }
        for (const name of names) {
            const wanted = normalizedBoneName(name);
            for (const [key, bone] of rig.byNorm) {
                if (key.endsWith(wanted)) return bone;
            }
        }
        return null;
    }

    function boneWorld(bone) {
        return bone ? bone.getWorldPosition(new THREE.Vector3()) : null;
    }

    function midpoint(a, b) {
        return a && b ? a.clone().add(b).multiplyScalar(0.5) : null;
    }

    function extrapolateJoint(a, b, amount = 0.75) {
        if (!a || !b) return b ? b.clone() : null;
        return b.clone().add(b.clone().sub(a).multiplyScalar(amount));
    }

    function computeBoneWorldDeltaQuat(bone, item) {
        if (!bone || !item?.humanoidRig?.restPoseByUuid) return null;
        const rest = item.humanoidRig.restPoseByUuid[bone.uuid];
        if (!rest?.localQuaternion) return null;
        const qDeltaLocal = bone.quaternion.clone().multiply(rest.localQuaternion.clone().invert());
        if (Math.abs(qDeltaLocal.w) > 0.999999) return null;
        if (bone.parent) {
            const pWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
            return pWorld.clone().multiply(qDeltaLocal).multiply(pWorld.clone().invert()).normalize();
        }
        return qDeltaLocal.normalize();
    }

    function faceApproximation(head, neck, hips, leftShoulder, rightShoulder, camera = null, headBoneObj = null, neckBoneObj = null, item = null) {
        if (!head) return {};
        const up = neck && hips ? neck.clone().sub(hips) : new THREE.Vector3(0, 1, 0);
        if (up.lengthSq() < 1e-8) up.set(0, 1, 0);
        up.normalize();
        let lateral = leftShoulder && rightShoulder ? rightShoulder.clone().sub(leftShoulder) : new THREE.Vector3(1, 0, 0);
        if (lateral.lengthSq() < 1e-8) lateral.set(1, 0, 0);
        lateral.normalize();
        let forward = new THREE.Vector3().crossVectors(up, lateral);
        if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1);
        forward.normalize();

        const neckDelta = computeBoneWorldDeltaQuat(neckBoneObj, item);
        const headDelta = computeBoneWorldDeltaQuat(headBoneObj, item);
        const combinedDelta = new THREE.Quaternion();
        if (headDelta) combinedDelta.premultiply(headDelta);
        if (neckDelta) combinedDelta.multiply(neckDelta);
        if (headDelta || neckDelta) {
            up.applyQuaternion(combinedDelta).normalize();
            lateral.applyQuaternion(combinedDelta).normalize();
            forward.applyQuaternion(combinedDelta).normalize();
        }

        const headSize = neck ? Math.max(head.distanceTo(neck), 0.08) : 0.16;
        const nosePos = head.clone().addScaledVector(forward, headSize * 0.55);
        const eyeBase = head.clone().addScaledVector(forward, headSize * 0.42).addScaledVector(up, headSize * 0.12);
        const rightEyePos = eyeBase.clone().addScaledVector(lateral, headSize * 0.20);
        const leftEyePos = eyeBase.clone().addScaledVector(lateral, -headSize * 0.20);
        const rightEarPos = head.clone().addScaledVector(lateral, headSize * 0.48).addScaledVector(up, headSize * 0.02);
        const leftEarPos = head.clone().addScaledVector(lateral, -headSize * 0.48).addScaledVector(up, headSize * 0.02);

        if (camera) {
            camera.updateMatrixWorld(true);
            const toCam = camera.isOrthographicCamera
                ? camera.getWorldDirection(new THREE.Vector3()).negate()
                : camera.getWorldPosition(new THREE.Vector3()).sub(head);
            if (toCam.lengthSq() > 1e-8) {
                toCam.normalize();
                const frontDot = forward.dot(toCam);
                const rightDot = lateral.dot(toCam);
                return {
                    nose: frontDot >= -0.15 ? nosePos : null,
                    right_eye: (frontDot >= -0.15 && (frontDot > 0.35 || rightDot > -0.25)) ? rightEyePos : null,
                    left_eye: (frontDot >= -0.15 && (frontDot > 0.35 || -rightDot > -0.25)) ? leftEyePos : null,
                    right_ear: rightDot > -0.35 ? rightEarPos : null,
                    left_ear: -rightDot > -0.35 ? leftEarPos : null
                };
            }
        }
        return {
            nose: nosePos,
            right_eye: rightEyePos,
            left_eye: leftEyePos,
            right_ear: rightEarPos,
            left_ear: leftEarPos
        };
    }

    function footKeypointsForSide(rig, side, anklePos, kneePos, boneMap, torsoForward) {
        if (!anklePos) return [null, null, null];
        const toeBone = findBone(rig, BODY_BONE_ALIASES[`${side}_toe`] || [], boneMap, `${side}_toe`);
        const footBone = findBone(rig, BODY_BONE_ALIASES[`${side}_ankle`] || [], boneMap, `${side}_ankle`);
        const footLen = kneePos ? Math.max(0.14, Math.min(0.28, anklePos.distanceTo(kneePos) * 0.48)) : 0.20;
        let dir;
        if (toeBone) {
            dir = boneWorld(toeBone).sub(anklePos);
        } else if (footBone) {
            dir = new THREE.Vector3(0, 0, 1).applyQuaternion(footBone.getWorldQuaternion(new THREE.Quaternion()));
        } else {
            dir = torsoForward ? torsoForward.clone() : new THREE.Vector3(0, 0, 1);
        }
        dir.y *= 0.25;
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize();
        const sideVec = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
        if (sideVec.lengthSq() < 1e-6) sideVec.set(1, 0, 0);
        sideVec.normalize();
        const lateralSign = side === "left" ? 1 : -1;
        const bigToe = toeBone ? boneWorld(toeBone).addScaledVector(dir, footLen * 0.22) : anklePos.clone().addScaledVector(dir, footLen * 0.85);
        const smallToe = bigToe.clone().addScaledVector(sideVec, lateralSign * footLen * 0.22);
        const heel = anklePos.clone().addScaledVector(dir, -footLen * 0.30);
        return [bigToe, smallToe, heel];
    }

    function handPoints(rig, side, boneMap = null) {
        const prefix = side === "left" ? "left" : "right";
        const shortSide = side === "left" ? "l" : "r";
        const wrist = boneWorld(findBone(rig, [`hand_${shortSide}`, `${prefix}hand`, `${prefix}wrist`], boneMap, `${prefix}_wrist`));
        if (!wrist) return null;
        const fingers = [
            ["thumb", ["thumb1", "thumb2", "thumb3"]],
            ["index", ["index1", "index2", "index3"]],
            ["middle", ["middle1", "middle2", "middle3"]],
            ["ring", ["ring1", "ring2", "ring3"]],
            ["pinky", ["pinky1", "pinky2", "pinky3"]]
        ];
        const points = [wrist];
        let complete = true;
        fingers.forEach(([, joints]) => {
            const positions = joints.map((joint) => boneWorld(findBone(rig, [
                `${prefix}hand${joint}`,
                `${prefix}hand${joint.replace(/\d$/, "")}${joint.slice(-1)}`,
                `${prefix}${joint}`,
                `${joint}_${shortSide}`
            ], boneMap, `${prefix}_${joint}`)));
            if (positions.some((point) => !point)) complete = false;
            const base = positions[0] || wrist;
            positions.forEach((point) => points.push(point || base));
            const tip = positions[1] && positions[2] ? extrapolateJoint(positions[1], positions[2]) : positions[2];
            points.push(tip || positions[2] || base);
        });
        return complete ? points.slice(0, 21) : null;
    }

    function inspectRig(root, boneMap = null) {
        const rig = collectBones(root);
        if (!rig.bones.length) {
            return {
                bone_count: 0,
                keypoint_status: "none",
                matched_core_joint_count: 0,
                core_joint_count: CORE_OPENPOSE_JOINTS.length,
                missing_joints: CORE_OPENPOSE_JOINTS.slice(),
                missing_hand_keypoints: []
            };
        }
        const jointBones = {};
        CORE_OPENPOSE_JOINTS.forEach((joint) => {
            jointBones[joint] = findBone(rig, BODY_BONE_ALIASES[joint] || [], boneMap, joint);
        });
        const missingJoints = CORE_OPENPOSE_JOINTS.filter((joint) => !jointBones[joint]);
        const matched = CORE_OPENPOSE_JOINTS.length - missingJoints.length;
        const missingHands = [];
        if (!handPoints(rig, "left", boneMap)) missingHands.push("left_hand");
        if (!handPoints(rig, "right", boneMap)) missingHands.push("right_hand");
        let status = "none";
        if (matched > 0) status = missingJoints.length || missingHands.length ? "partial" : "complete";
        return {
            bone_count: rig.bones.length,
            keypoint_status: status,
            matched_core_joint_count: matched,
            core_joint_count: CORE_OPENPOSE_JOINTS.length,
            missing_joints: missingJoints,
            missing_hand_keypoints: missingHands
        };
    }

    function isPointOccluded(worldPoint, projected, camera, charLabel, occlusionCtx, checkSelfOcclusion = false, checkInterObject = true) {
        if (!occlusionCtx || !projected || !worldPoint) return false;
        const width = occlusionCtx.width;
        const height = occlusionCtx.height;
        const cx = Math.max(0, Math.min(width - 1, Math.round(projected[0])));
        const cy = Math.max(0, Math.min(height - 1, Math.round(projected[1])));

        if (checkInterObject && occlusionCtx.labelData && charLabel > 0) {
            let totalSamples = 0;
            let otherObjectSamples = 0;
            for (const dy of [-2, 0, 2]) {
                const sy = Math.max(0, Math.min(height - 1, cy + dy));
                for (const dx of [-2, 0, 2]) {
                    const sx = Math.max(0, Math.min(width - 1, cx + dx));
                    const sampleLabel = occlusionCtx.labelData[(sy * width + sx) * 4];
                    totalSamples += 1;
                    if (sampleLabel > 0 && sampleLabel !== charLabel) otherObjectSamples += 1;
                }
            }
            if (totalSamples > 0 && otherObjectSamples === totalSamples) return true;
        }

        if (checkSelfOcclusion && occlusionCtx.depthData && occlusionCtx.decodeViewZ) {
            const jointViewZ = -worldPoint.clone().applyMatrix4(camera.matrixWorldInverse).z;
            if (Number.isFinite(jointViewZ) && jointViewZ > 0) {
                let totalSamples = 0;
                let occludedSelfSamples = 0;
                for (const dy of [-1, 0, 1]) {
                    const sy = Math.max(0, Math.min(height - 1, cy + dy));
                    for (const dx of [-1, 0, 1]) {
                        const sx = Math.max(0, Math.min(width - 1, cx + dx));
                        const offset = (sy * width + sx) * 4;
                        totalSamples += 1;
                        if (occlusionCtx.labelData && charLabel > 0) {
                            const sampleLabel = occlusionCtx.labelData[offset];
                            if (sampleLabel !== charLabel) continue;
                        }
                        const lum = (occlusionCtx.depthData[offset] + occlusionCtx.depthData[offset + 1] + occlusionCtx.depthData[offset + 2]) / (3 * 255);
                        const surfaceViewZ = occlusionCtx.decodeViewZ(lum);
                        if (surfaceViewZ !== null && (jointViewZ - surfaceViewZ) > 0.22) {
                            occludedSelfSamples += 1;
                        }
                    }
                }
                if (totalSamples > 0 && occludedSelfSamples === totalSamples) return true;
            }
        }
        return false;
    }

    const EXTREMITY_OCCLUSION_JOINTS = new Set([
        "left_wrist", "right_wrist", "left_elbow", "right_elbow", "left_ankle", "right_ankle"
    ]);

    function personKeypoints(item, camera, width, height, occlusionCtx = null, renderOverlays = null) {
        const rig = collectBones(item.root);
        if (!rig.bones.length) return null;
        const boneMap = item.boneMap || null;
        const pick = (names, canonical) => boneWorld(findBone(rig, names, boneMap, canonical));
        const hips = pick(BODY_BONE_ALIASES.hips, "hips");
        const neckBoneObj = findBone(rig, BODY_BONE_ALIASES.neck, boneMap, "neck");
        const neckBone = boneWorld(neckBoneObj);
        const headBoneObj = findBone(rig, BODY_BONE_ALIASES.head, boneMap, "head");
        const head = boneWorld(headBoneObj);
        const leftShoulder = pick(BODY_BONE_ALIASES.left_shoulder, "left_shoulder");
        const rightShoulder = pick(BODY_BONE_ALIASES.right_shoulder, "right_shoulder");
        const leftElbow = pick(BODY_BONE_ALIASES.left_elbow, "left_elbow");
        const rightElbow = pick(BODY_BONE_ALIASES.right_elbow, "right_elbow");
        const leftWrist = pick(BODY_BONE_ALIASES.left_wrist, "left_wrist");
        const rightWrist = pick(BODY_BONE_ALIASES.right_wrist, "right_wrist");
        const leftHip = pick(BODY_BONE_ALIASES.left_hip, "left_hip");
        const rightHip = pick(BODY_BONE_ALIASES.right_hip, "right_hip");
        const leftKnee = pick(BODY_BONE_ALIASES.left_knee, "left_knee");
        const rightKnee = pick(BODY_BONE_ALIASES.right_knee, "right_knee");
        const leftAnkle = pick(BODY_BONE_ALIASES.left_ankle, "left_ankle");
        const rightAnkle = pick(BODY_BONE_ALIASES.right_ankle, "right_ankle");
        const rigReport = inspectRig(item.root, boneMap);
        if (!rigReport.matched_core_joint_count) return null;
        const face = faceApproximation(head, neckBone, hips, leftShoulder, rightShoulder, camera, headBoneObj, neckBoneObj, item);
        const worldPoints = {
            nose: ("nose" in face) ? face.nose : head,
            neck: midpoint(leftShoulder, rightShoulder) || neckBone,
            right_shoulder: rightShoulder,
            right_elbow: rightElbow,
            right_wrist: rightWrist,
            left_shoulder: leftShoulder,
            left_elbow: leftElbow,
            left_wrist: leftWrist,
            right_hip: rightHip,
            right_knee: rightKnee,
            right_ankle: rightAnkle,
            left_hip: leftHip,
            left_knee: leftKnee,
            left_ankle: leftAnkle,
            right_eye: face.right_eye,
            left_eye: face.left_eye,
            right_ear: face.right_ear,
            left_ear: face.left_ear
        };
        const charLabel = occlusionCtx?.labelByItem?.get(item) || 0;
        const projectBodyPoints = (checkInterObject) => OPENPOSE_NAMES.map((name) => {
            const point = worldPoints[name];
            if (!point) return null;
            const projected = projectPoint(point, camera, width, height);
            if (!projected) return null;
            if (isPointOccluded(point, projected, camera, charLabel, occlusionCtx, EXTREMITY_OCCLUSION_JOINTS.has(name), checkInterObject)) {
                return null;
            }
            return projected;
        });
        const points = projectBodyPoints(true);
        const renderPoints = occlusionCtx?.labelData ? projectBodyPoints(false) : points;
        const leftHandWorld = handPoints(rig, "left", boneMap);
        const rightHandWorld = handPoints(rig, "right", boneMap);
        const projectHandList = (list, wristIndex, refBodyPoints, checkInterObject) => {
            if (!list) return null;
            if (!refBodyPoints[wristIndex]) return null;
            let visibleCount = 0;
            const projectedList = list.map((point) => {
                if (!point) return null;
                const projected = projectPoint(point, camera, width, height);
                if (!projected) return null;
                if (isPointOccluded(point, projected, camera, charLabel, occlusionCtx, true, checkInterObject)) return null;
                visibleCount += 1;
                return projected;
            });
            return visibleCount >= 5 ? projectedList : null;
        };
        const leftWristIdx = OPENPOSE_NAMES.indexOf("left_wrist");
        const rightWristIdx = OPENPOSE_NAMES.indexOf("right_wrist");
        const leftHandProjected = projectHandList(leftHandWorld, leftWristIdx, points, true);
        const rightHandProjected = projectHandList(rightHandWorld, rightWristIdx, points, true);
        if (Array.isArray(renderOverlays)) {
            const renderLeftHand = occlusionCtx?.labelData ? projectHandList(leftHandWorld, leftWristIdx, renderPoints, false) : leftHandProjected;
            const renderRightHand = occlusionCtx?.labelData ? projectHandList(rightHandWorld, rightWristIdx, renderPoints, false) : rightHandProjected;
            renderOverlays.push({
                charLabel,
                pose_keypoints_2d: flattenKeypoints(renderPoints),
                hand_left_keypoints_2d: renderLeftHand ? flattenKeypoints(renderLeftHand) : null,
                hand_right_keypoints_2d: renderRightHand ? flattenKeypoints(renderRightHand) : null
            });
        }
        const leftFootPts = footKeypointsForSide(rig, "left", leftAnkle, leftKnee, boneMap, null);
        const rightFootPts = footKeypointsForSide(rig, "right", rightAnkle, rightKnee, boneMap, null);
        const footProjected = [...leftFootPts, ...rightFootPts].map((point) => {
            if (!point) return null;
            const projected = projectPoint(point, camera, width, height);
            if (!projected) return null;
            if (isPointOccluded(point, projected, camera, charLabel, occlusionCtx, true, true)) return null;
            return projected;
        });
        const camFacingDeg = window.Poser3DFacing?.cameraYawDegrees
            ? window.Poser3DFacing.cameraYawDegrees(item, camera)
            : (window.Poser3DFacing?.yawDegrees ? window.Poser3DFacing.yawDegrees(item) : null);
        return {
            object_name: item.name,
            object_id: item.id,
            character_index: item.isPoserCharacter ? item.characterIndex : null,
            body_variant: item.isPoserCharacter ? item.bodyVariant : null,
            pose_label: item.poseLabel || null,
            facing_degrees: camFacingDeg,
            facing_label: camFacingDeg !== null && window.Poser3DFacing?.label ? window.Poser3DFacing.label(camFacingDeg) : null,
            keypoint_status: rigReport.keypoint_status,
            missing_joints: rigReport.missing_joints,
            missing_hand_keypoints: rigReport.missing_hand_keypoints,
            pose_keypoints_2d: flattenKeypoints(points),
            face_keypoints_2d: null,
            hand_left_keypoints_2d: leftHandProjected ? flattenKeypoints(leftHandProjected) : null,
            hand_right_keypoints_2d: rightHandProjected ? flattenKeypoints(rightHandProjected) : null,
            foot_keypoints_2d: flattenKeypoints(footProjected)
        };
    }

    function triples(flat) {
        const points = [];
        for (let i = 0; i + 2 < flat.length; i += 3) points.push(flat[i + 2] >= 1 ? [flat[i], flat[i + 1]] : null);
        return points;
    }

    function drawEllipseLimb(ctx, a, b, radius, color) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const length = Math.hypot(dx, dy);
        if (length < 1) return;
        ctx.beginPath();
        ctx.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, length / 2, radius, Math.atan2(dy, dx), 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
    }

    function drawPersonSkeleton(ctx, person, limbRadius, jointRadius) {
        const points = triples(person.pose_keypoints_2d || []);
        OPENPOSE_LIMBS.forEach(([start, end], index) => {
            const a = points[start];
            const b = points[end];
            if (a && b) drawEllipseLimb(ctx, a, b, limbRadius, rgb(OPENPOSE_COLORS[index], 0.6));
        });
        points.forEach((point, index) => {
            if (!point) return;
            ctx.beginPath();
            ctx.arc(point[0], point[1], jointRadius, 0, Math.PI * 2);
            ctx.fillStyle = rgb(OPENPOSE_COLORS[index] || [255, 255, 255]);
            ctx.fill();
        });
        [["hand_left_keypoints_2d", -1], ["hand_right_keypoints_2d", 1]].forEach(([key]) => {
            const hand = triples(person[key] || []);
            if (!hand.length) return;
            const fingerStarts = [1, 5, 9, 13, 17];
            fingerStarts.forEach((start, fingerIndex) => {
                const color = rgb(HAND_COLORS[fingerIndex] || [255, 255, 255], 0.8);
                for (let i = start; i < start + 3; i++) {
                    if (hand[i] && hand[i + 1]) drawEllipseLimb(ctx, hand[i], hand[i + 1], Math.max(1, limbRadius - 1), color);
                }
                if (hand[0] && hand[start]) drawEllipseLimb(ctx, hand[0], hand[start], Math.max(1, limbRadius - 1), color);
            });
        });
    }

    function drawOpenPose(keypointFrame, width, height, occlusionCtx = null, renderOverlays = null) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "black";
        ctx.fillRect(0, 0, width, height);
        const limbRadius = Math.max(1, Math.round(4 * Math.min(width, height) / 512));
        const jointRadius = limbRadius;
        const people = keypointFrame.people || [];
        const canPixelClip = Boolean(occlusionCtx?.labelData && Array.isArray(renderOverlays) && renderOverlays.length === people.length);
        if (canPixelClip) {
            const personCanvas = document.createElement("canvas");
            personCanvas.width = width;
            personCanvas.height = height;
            const personCtx = personCanvas.getContext("2d", { willReadFrequently: true });
            const labelData = occlusionCtx.labelData;
            people.forEach((person, index) => {
                const overlay = renderOverlays[index] || person;
                const charLabel = overlay.charLabel || 0;
                personCtx.clearRect(0, 0, width, height);
                drawPersonSkeleton(personCtx, overlay, limbRadius, jointRadius);
                if (charLabel > 0) {
                    const imgData = personCtx.getImageData(0, 0, width, height);
                    const pixels = imgData.data;
                    const total = width * height;
                    for (let p = 0; p < total; p++) {
                        const off = p * 4;
                        if (pixels[off + 3] === 0) continue;
                        const lbl = labelData[off];
                        if (lbl > 0 && lbl !== charLabel) {
                            pixels[off] = 0;
                            pixels[off + 1] = 0;
                            pixels[off + 2] = 0;
                            pixels[off + 3] = 0;
                        }
                    }
                    personCtx.putImageData(imgData, 0, 0);
                }
                ctx.drawImage(personCanvas, 0, 0);
            });
        } else {
            people.forEach((person) => {
                drawPersonSkeleton(ctx, person, limbRadius, jointRadius);
            });
        }
        return canvas.toDataURL("image/png");
    }

    function colorForIndex(index) {
        const hue = (index * 137.508) % 360;
        const color = new THREE.Color();
        color.setHSL(hue / 360, 0.82, 0.56);
        return `#${color.getHexString()}`;
    }

    const cpuSkinBasePosition = new THREE.Vector3();
    const cpuSkinBonePosition = new THREE.Vector3();
    const cpuSkinIndex = new THREE.Vector4();
    const cpuSkinWeight = new THREE.Vector4();
    const cpuSkinMatrix = new THREE.Matrix4();

    function meshHasMorphTargets(mesh) {
        return Boolean(mesh?.geometry?.morphAttributes?.position?.length && mesh.morphTargetInfluences?.length);
    }

    function meshUsesActiveMorphNormals(mesh) {
        return Boolean(mesh?.geometry?.morphAttributes?.normal?.length && mesh.morphTargetInfluences?.some((value) => Boolean(Number(value))));
    }

    function renderedMorphState(mesh) {
        const influences = mesh.morphTargetInfluences || [];
        const ranked = influences.map((value, index) => [index, Number(value) || 0]);
        ranked.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
        const slots = [];
        for (let slot = 0; slot < 8; slot++) {
            const candidate = ranked[slot];
            slots.push(candidate && candidate[1] ? candidate : [Number.MAX_SAFE_INTEGER, 0]);
        }
        slots.sort((a, b) => a[0] - b[0]);
        const limit = meshUsesActiveMorphNormals(mesh) ? 4 : 8;
        const selected = new Map();
        let influenceSum = 0;
        for (let slot = 0; slot < 8; slot++) {
            const [morphIndex, influence] = slots[slot];
            if (morphIndex === Number.MAX_SAFE_INTEGER || !influence) continue;
            influenceSum += influence;
            if (slot < limit) selected.set(morphIndex, influence);
        }
        return {
            influences: selected,
            baseInfluence: mesh.geometry.morphTargetsRelative ? 1 : 1 - influenceSum
        };
    }

    function morphedVertexPosition(mesh, index, target, morphState = null) {
        const position = mesh.geometry.attributes.position;
        const baseX = position.getX(index);
        const baseY = position.getY(index);
        const baseZ = position.getZ(index);
        const state = morphState || renderedMorphState(mesh);
        let x = baseX * state.baseInfluence;
        let y = baseY * state.baseInfluence;
        let z = baseZ * state.baseInfluence;
        const morphs = mesh.geometry.morphAttributes.position || [];
        state.influences.forEach((influence, morphIndex) => {
            const morph = morphs[morphIndex];
            if (!morph) return;
            x += morph.getX(index) * influence;
            y += morph.getY(index) * influence;
            z += morph.getZ(index) * influence;
        });
        return target.set(x, y, z);
    }

    function meshVertexPosition(mesh, index, target, morphState = null) {
        morphedVertexPosition(mesh, index, target, morphState);
        if (!mesh.isSkinnedMesh || !mesh.skeleton || !mesh.geometry.attributes.skinIndex || !mesh.geometry.attributes.skinWeight) return target;
        cpuSkinIndex.fromBufferAttribute(mesh.geometry.attributes.skinIndex, index);
        cpuSkinWeight.fromBufferAttribute(mesh.geometry.attributes.skinWeight, index);
        cpuSkinBasePosition.copy(target).applyMatrix4(mesh.bindMatrix);
        target.set(0, 0, 0);
        for (let influenceIndex = 0; influenceIndex < 4; influenceIndex++) {
            const weight = cpuSkinWeight.getComponent(influenceIndex);
            if (!weight) continue;
            const boneIndex = cpuSkinIndex.getComponent(influenceIndex);
            const bone = mesh.skeleton.bones[boneIndex];
            const inverse = mesh.skeleton.boneInverses[boneIndex];
            if (!bone || !inverse) continue;
            cpuSkinMatrix.multiplyMatrices(bone.matrixWorld, inverse);
            cpuSkinBonePosition.copy(cpuSkinBasePosition).applyMatrix4(cpuSkinMatrix);
            target.addScaledVector(cpuSkinBonePosition, weight);
        }
        return target.applyMatrix4(mesh.bindMatrixInverse);
    }

    function computeDepthRange(registry, camera) {
        camera.updateMatrixWorld(true);
        let near = Infinity;
        let far = -Infinity;
        const viewMatrix = camera.matrixWorldInverse;
        const vertex = new THREE.Vector3();
        registry.forEach((item) => {
            if (!item.root || item.root.visible === false) return;
            item.root.updateWorldMatrix(true, true);
            item.root.traverse((mesh) => {
                if (!mesh.isMesh || mesh.visible === false || !mesh.geometry?.attributes?.position) return;
                const position = mesh.geometry.attributes.position;
                const isDynamic = mesh.isSkinnedMesh || meshHasMorphTargets(mesh);
                const stride = isDynamic
                    ? Math.max(1, Math.floor(position.count / 6000))
                    : (position.count <= 12000 ? 1 : Math.ceil(position.count / 12000));
                const morphState = renderedMorphState(mesh);
                for (let index = 0; index < position.count; index += stride) {
                    meshVertexPosition(mesh, index, vertex, morphState);
                    vertex.applyMatrix4(mesh.matrixWorld).applyMatrix4(viewMatrix);
                    const depth = -vertex.z;
                    if (!Number.isFinite(depth)) continue;
                    near = Math.min(near, depth);
                    far = Math.max(far, depth);
                }
                if (!isDynamic) {
                    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
                    const bbox = mesh.geometry.boundingBox;
                    if (bbox && !bbox.isEmpty()) {
                        for (const bx of [bbox.min.x, bbox.max.x]) {
                            for (const by of [bbox.min.y, bbox.max.y]) {
                                for (const bz of [bbox.min.z, bbox.max.z]) {
                                    vertex.set(bx, by, bz).applyMatrix4(mesh.matrixWorld).applyMatrix4(viewMatrix);
                                    const depth = -vertex.z;
                                    if (!Number.isFinite(depth)) continue;
                                    near = Math.min(near, depth);
                                    far = Math.max(far, depth);
                                }
                            }
                        }
                    }
                }
            });
        });
        if (!Number.isFinite(near) || !Number.isFinite(far) || far <= near) return { near: camera.near, far: Math.max(camera.far, camera.near + 1), approximate: true, method: "camera_clip_fallback" };
        const span = Math.max(far - near, 0.05);
        const pad = Math.max(0.05, span * 0.08);
        near = Math.max(camera.near, near - pad);
        far = Math.max(near + 0.05, far + pad);
        return { near, far, approximate: true, method: "skinned_mesh_vertex_bounds", space: "view", normalized: "disparity_fg_band" };
    }

    function rounded(value, digits = 4) {
        return Number.isFinite(value) ? +value.toFixed(digits) : null;
    }

    function vectorArray(vector, digits = 4) {
        return [rounded(vector.x, digits), rounded(vector.y, digits), rounded(vector.z, digits)];
    }

    function semanticTagForItem(item) {
        if (typeof item.semanticTag === "string" && item.semanticTag.trim()) return item.semanticTag.trim().slice(0, 80);
        return item.isPoserCharacter ? "character" : "object";
    }

    function measureObjectWorldBounds(item) {
        const root = item?.root;
        if (!root) return null;
        root.updateWorldMatrix(true, true);
        const box = new THREE.Box3();
        const vertex = new THREE.Vector3();

        root.traverse((mesh) => {
            if (!mesh.isMesh || mesh.visible === false || !mesh.geometry?.attributes?.position) return;
            const position = mesh.geometry.attributes.position;
            if (mesh.isSkinnedMesh || meshHasMorphTargets(mesh)) {
                const morphState = renderedMorphState(mesh);
                for (let index = 0; index < position.count; index++) {
                    meshVertexPosition(mesh, index, vertex, morphState);
                    vertex.applyMatrix4(mesh.matrixWorld);
                    box.expandByPoint(vertex);
                }
                return;
            }
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty()) {
                box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
            }
        });
        return box.isEmpty() ? null : box;
    }

    function computeObjectWorldGeometry(item, camera) {
        const root = item?.root;
        if (!root) return null;
        root.updateWorldMatrix(true, true);
        camera.updateMatrixWorld(true);
        const box = new THREE.Box3();
        const viewMatrix = camera.matrixWorldInverse;
        const vertex = new THREE.Vector3();
        let depthNear = Infinity;
        let depthFar = -Infinity;
        let approximate = false;
        let vertexCount = 0;

        root.traverse((mesh) => {
            if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
            if (mesh.userData?.poser3dEnvironment || mesh.userData?.poser3dAutoRigPreview) return;
            let visibleNode = mesh;
            while (visibleNode && visibleNode !== root) {
                if (visibleNode.visible === false) return;
                visibleNode = visibleNode.parent;
            }
            const position = mesh.geometry.attributes.position;
            if (mesh.isSkinnedMesh || meshHasMorphTargets(mesh)) {
                const stride = Math.max(1, Math.ceil(position.count / (mesh.isSkinnedMesh ? 20000 : 3000)));
                const morphState = renderedMorphState(mesh);
                approximate = approximate || stride > 1;
                for (let index = 0; index < position.count; index += stride) {
                    meshVertexPosition(mesh, index, vertex, morphState);
                    vertex.applyMatrix4(mesh.matrixWorld);
                    box.expandByPoint(vertex);
                    const depth = -vertex.clone().applyMatrix4(viewMatrix).z;
                    if (Number.isFinite(depth)) {
                        depthNear = Math.min(depthNear, depth);
                        depthFar = Math.max(depthFar, depth);
                    }
                    vertexCount += 1;
                }
                return;
            }
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty()) {
                const meshBox = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
                box.union(meshBox);
            }
            const stride = Math.max(1, Math.ceil(position.count / 3000));
            approximate = approximate || stride > 1;
            for (let index = 0; index < position.count; index += stride) {
                vertex.fromBufferAttribute(position, index).applyMatrix4(mesh.matrixWorld).applyMatrix4(viewMatrix);
                const depth = -vertex.z;
                if (Number.isFinite(depth)) {
                    depthNear = Math.min(depthNear, depth);
                    depthFar = Math.max(depthFar, depth);
                }
                vertexCount += 1;
            }
        });

        if (box.isEmpty()) return null;
        if (!Number.isFinite(depthNear) || !Number.isFinite(depthFar)) {
            depthNear = camera.near;
            depthFar = Math.max(camera.far, camera.near + 1);
            approximate = true;
        }
        return { box, depthNear, depthFar, approximate, vertexCount };
    }

    function projectObjectSpatial(item, camera, width, height) {
        const visible = Boolean(item?.root) && item.root.visible !== false;
        const base = {
            object_id: item?.id ?? null,
            object_name: item?.name || item?.root?.name || null,
            root_name: item?.root?.name || item?.name || null,
            asset_id: item?.assetId || null,
            character_index: item?.isPoserCharacter ? item.characterIndex : null,
            primitive_type: item?.primitiveType || null,
            semantic_tag: semanticTagForItem(item || {}),
            role: typeof item?.role === "string" && item.role.trim() ? item.role.trim().slice(0, 80) : null,
            description: typeof item?.description === "string" && item.description.trim() ? item.description.trim().slice(0, 240) : null,
            locked: item?.locked === true,
            visible,
            world_bbox: null,
            screen_bbox: null,
            normalized_bbox: null,
            corners_screen: [],
            depth_range: null,
            in_frame: false
        };
        const geometry = visible && item?.root ? computeObjectWorldGeometry(item, camera) : null;
        if (!visible) return base;
        if (!geometry) return base;

        const box = geometry.box;
        base.world_bbox = {
            min: vectorArray(box.min),
            max: vectorArray(box.max),
            space: "world"
        };
        base.depth_range = {
            near: rounded(geometry.depthNear),
            far: rounded(geometry.depthFar),
            space: "view",
            approximate: geometry.approximate,
            method: geometry.vertexCount ? "mesh_vertex_depth" : "camera_clip_fallback"
        };

        const projected = [];
        for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
                for (const z of [box.min.z, box.max.z]) {
                    const world = new THREE.Vector3(x, y, z);
                    const viewDepth = -world.clone().applyMatrix4(camera.matrixWorldInverse).z;
                    if (!Number.isFinite(viewDepth) || viewDepth <= 0.0001) continue;
                    const ndc = world.clone().project(camera);
                    if (![ndc.x, ndc.y, ndc.z].every(Number.isFinite)) continue;
                    projected.push([(ndc.x + 1) * width / 2, (1 - ndc.y) * height / 2]);
                }
            }
        }
        base.corners_screen = projected.map((point) => [rounded(point[0], 3), rounded(point[1], 3)]);
        if (!projected.length) return base;

        const xs = projected.map((point) => point[0]);
        const ys = projected.map((point) => point[1]);
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        const x1 = Math.max(...xs);
        const y1 = Math.max(...ys);
        base.screen_bbox = {
            x0: rounded(x0, 3),
            y0: rounded(y0, 3),
            x1: rounded(x1, 3),
            y1: rounded(y1, 3),
            width: rounded(x1 - x0, 3),
            height: rounded(y1 - y0, 3),
            center: [rounded((x0 + x1) / 2, 3), rounded((y0 + y1) / 2, 3)]
        };
        base.normalized_bbox = {
            x0: rounded(x0 / width, 6),
            y0: rounded(y0 / height, 6),
            x1: rounded(x1 / width, 6),
            y1: rounded(y1 / height, 6),
            width: rounded((x1 - x0) / width, 6),
            height: rounded((y1 - y0) / height, 6),
            center: [rounded((x0 + x1) / 2 / width, 6), rounded((y0 + y1) / 2 / height, 6)]
        };
        base.in_frame = x1 >= 0 && x0 <= width && y1 >= 0 && y0 <= height;
        return base;
    }

    function meshMaterialFlags(mesh) {
        const skinning = Boolean(mesh?.isSkinnedMesh && mesh?.skeleton);
        const morphTargets = meshHasMorphTargets(mesh);
        const morphNormals = morphTargets && meshUsesActiveMorphNormals(mesh);
        return { skinning, morphTargets, morphNormals };
    }

    function applyMeshMaterialFlags(material, flags = {}) {
        const isObj = flags && typeof flags === "object";
        material.skinning = isObj ? Boolean(flags.skinning) : false;
        material.morphTargets = isObj ? Boolean(flags.morphTargets) : Boolean(flags);
        material.morphNormals = isObj ? Boolean(flags.morphNormals) : Boolean(flags);
        return material;
    }

    function makeAnimaShadedMaterial(flags = {}) {
        const material = new THREE.MeshPhongMaterial({
            color: 0xd9b77f,
            specular: 0x333333,
            shininess: 22
        });
        return applyMeshMaterialFlags(material, flags);
    }

    function makeLabelMaterial(label, flags = {}) {
        const material = new THREE.ShaderMaterial({
            uniforms: { labelColor: { value: new THREE.Color(label / 255, 0, 0) } },
            vertexShader: `
                #include <common>
                #include <skinning_pars_vertex>
                #include <morphtarget_pars_vertex>
                void main() {
                    #include <skinbase_vertex>
                    #include <begin_vertex>
                    #include <morphtarget_vertex>
                    #include <skinning_vertex>
                    #include <project_vertex>
                }`,
            fragmentShader: `
                uniform vec3 labelColor;
                void main() { gl_FragColor = vec4(labelColor, 1.0); }`
        });
        return applyMeshMaterialFlags(material, flags);
    }

    function makeLinearDepthMaterial(near, far, flags = {}) {
        const material = new THREE.ShaderMaterial({
            uniforms: {
                depthNear: { value: near },
                depthFar: { value: far }
            },
            vertexShader: `
                #include <common>
                #include <skinning_pars_vertex>
                #include <morphtarget_pars_vertex>
                varying float vViewZ;
                void main() {
                    #include <skinbase_vertex>
                    #include <begin_vertex>
                    #include <morphtarget_vertex>
                    #include <skinning_vertex>
                    #include <project_vertex>
                    vViewZ = -mvPosition.z;
                }`,
            fragmentShader: `
                uniform float depthNear;
                uniform float depthFar;
                varying float vViewZ;
                void main() {
                    float safeNear = max(depthNear, 0.05);
                    float safeFar = max(depthFar, safeNear + 0.05);
                    float dispNear = 1.0 / safeNear;
                    float dispFar = 1.0 / safeFar;
                    float disp = 1.0 / max(vViewZ, safeNear);
                    float t = clamp((disp - dispFar) / max(dispNear - dispFar, 0.000001), 0.0, 1.0);
                    float intensity = mix(0.32, 0.96, t);
                    gl_FragColor = vec4(vec3(intensity), 1.0);
                }`
        });
        return applyMeshMaterialFlags(material, flags);
    }

    function makeSceneFloorDepthMaterial(floorNear, floorFar, flags = {}) {
        const material = new THREE.ShaderMaterial({
            uniforms: {
                depthNear: { value: floorNear },
                depthFar: { value: floorFar }
            },
            side: THREE.DoubleSide,
            vertexShader: `
                #include <common>
                #include <skinning_pars_vertex>
                #include <morphtarget_pars_vertex>
                varying float vViewZ;
                void main() {
                    #include <skinbase_vertex>
                    #include <begin_vertex>
                    #include <morphtarget_vertex>
                    #include <skinning_vertex>
                    #include <project_vertex>
                    vViewZ = -mvPosition.z;
                }`,
            fragmentShader: `
                uniform float depthNear;
                uniform float depthFar;
                varying float vViewZ;
                void main() {
                    float safeNear = max(depthNear, 0.05);
                    float safeFar = max(depthFar, safeNear + 0.05);
                    float dispNear = 1.0 / safeNear;
                    float dispFar = 1.0 / safeFar;
                    float disp = 1.0 / max(vViewZ, safeNear);
                    float t = clamp((disp - dispFar) / max(dispNear - dispFar, 0.000001), 0.0, 1.0);
                    float intensity = mix(0.06, 0.88, t);
                    gl_FragColor = vec4(vec3(intensity), 1.0);
                }`
        });
        return applyMeshMaterialFlags(material, flags);
    }


    function makeOpticalFlowMaterial(prevViewProj, width, height, maxFlowPx, flags = {}) {
        const material = new THREE.ShaderMaterial({
            uniforms: {
                prevViewProj: { value: prevViewProj },
                resolution: { value: new THREE.Vector2(width, height) },
                maxFlowPx: { value: Math.max(1.0, Number(maxFlowPx) || 48.0) }
            },
            side: THREE.DoubleSide,
            vertexShader: `
                #include <common>
                #include <skinning_pars_vertex>
                #include <morphtarget_pars_vertex>
                attribute vec3 prevWorldPos;
                uniform mat4 prevViewProj;
                uniform vec2 resolution;
                varying vec4 vCurrClip;
                varying vec4 vPrevClip;
                void main() {
                    #include <skinbase_vertex>
                    #include <begin_vertex>
                    #include <morphtarget_vertex>
                    #include <skinning_vertex>
                    vCurrClip = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
                    vPrevClip = prevViewProj * vec4(prevWorldPos, 1.0);
                    gl_Position = vCurrClip;
                }`,
            fragmentShader: `
                uniform vec2 resolution;
                uniform float maxFlowPx;
                varying vec4 vCurrClip;
                varying vec4 vPrevClip;
                vec3 hsv2rgb(vec3 c) {
                    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
                    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
                    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
                }
                void main() {
                    vec2 currNdc = abs(vCurrClip.w) > 1e-5 ? vCurrClip.xy / vCurrClip.w : vec2(0.0);
                    vec2 prevNdc = abs(vPrevClip.w) > 1e-5 ? vPrevClip.xy / vPrevClip.w : currNdc;
                    vec2 flowPx = vec2(
                        (currNdc.x - prevNdc.x) * 0.5 * resolution.x,
                        -(currNdc.y - prevNdc.y) * 0.5 * resolution.y
                    );
                    float mag = clamp(length(flowPx) / max(maxFlowPx, 1.0), 0.0, 1.0);
                    float hue = fract(atan(flowPx.y, flowPx.x) / 6.2831853 + 1.0);
                    vec3 col = mag > 0.002 ? hsv2rgb(vec3(hue, 1.0, mag)) : vec3(0.0);
                    gl_FragColor = vec4(col, 1.0);
                }`
        });
        return applyMeshMaterialFlags(material, flags);
    }

    function captureMotionSnapshot(registry, camera) {
        camera.updateMatrixWorld(true);
        const viewProj = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        const meshPositions = new Map();
        const vertex = new THREE.Vector3();
        (registry || []).forEach((item) => {
            if (!item?.root || item.root.visible === false) return;
            item.root.updateWorldMatrix(true, true);
            item.root.traverse((mesh) => {
                if (!mesh.isMesh || mesh.visible === false || !mesh.geometry?.attributes?.position) return;
                const posAttr = mesh.geometry.attributes.position;
                const arr = new Float32Array(posAttr.count * 3);
                const morphState = renderedMorphState(mesh);
                for (let i = 0; i < posAttr.count; i++) {
                    meshVertexPosition(mesh, i, vertex, morphState);
                    vertex.applyMatrix4(mesh.matrixWorld);
                    arr[i * 3] = vertex.x;
                    arr[i * 3 + 1] = vertex.y;
                    arr[i * 3 + 2] = vertex.z;
                }
                meshPositions.set(mesh, arr);
            });
        });
        return { viewProj, meshPositions };
    }

    function blankBlackDataUrl(width, height) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "black";
        ctx.fillRect(0, 0, width, height);
        return canvas.toDataURL("image/png");
    }

    function copyRendererCanvas(renderer, width, height) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(renderer.domElement, 0, 0, width, height);
        return canvas;
    }

    function smoothstep(edge0, edge1, value) {
        const t = Math.max(0, Math.min(1, (value - edge0) / Math.max(edge1 - edge0, 1e-8)));
        return t * t * (3 - 2 * t);
    }

    function generateLineArtPass(normalCanvas, depthCanvas, labelCanvas, width, height) {
        const normalCtx = normalCanvas.getContext("2d", { willReadFrequently: true });
        const depthCtx = depthCanvas.getContext("2d", { willReadFrequently: true });
        const labelCtx = labelCanvas ? labelCanvas.getContext("2d", { willReadFrequently: true }) : null;
        const normalData = normalCtx.getImageData(0, 0, width, height).data;
        const depthData = depthCtx.getImageData(0, 0, width, height).data;
        const labelData = labelCtx ? labelCtx.getImageData(0, 0, width, height).data : null;
        const foreground = new Uint8Array(width * height);
        const depthLum = new Float32Array(width * height);
        const objectLabels = new Uint8Array(width * height);
        const normalX = new Float32Array(width * height);
        const normalY = new Float32Array(width * height);
        const normalZ = new Float32Array(width * height);
        for (let index = 0; index < width * height; index++) {
            const offset = index * 4;
            const lum = (depthData[offset] + depthData[offset + 1] + depthData[offset + 2]) / (3 * 255);
            depthLum[index] = lum;
            objectLabels[index] = labelData ? labelData[offset] : 0;
            foreground[index] = labelData ? (objectLabels[index] > 0 ? 1 : 0) : (lum > 0.012 ? 1 : 0);
            const x = normalData[offset] / 127.5 - 1;
            const y = normalData[offset + 1] / 127.5 - 1;
            const z = normalData[offset + 2] / 127.5 - 1;
            const length = Math.sqrt(x * x + y * y + z * z);
            if (length > 1e-5) {
                normalX[index] = x / length;
                normalY[index] = y / length;
                normalZ[index] = z / length;
            }
        }

        function normalCrease(x, y) {
            const centerIndex = y * width + x;
            const cx = normalX[centerIndex];
            const cy = normalY[centerIndex];
            const cz = normalZ[centerIndex];
            let crease = 0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy) continue;
                    const neighborIndex = (y + dy) * width + x + dx;
                    const dot = cx * normalX[neighborIndex] + cy * normalY[neighborIndex] + cz * normalZ[neighborIndex];
                    crease = Math.max(crease, 1 - dot);
                }
            }
            return crease;
        }

        function objectBoundary(x, y) {
            const centerIndex = y * width + x;
            const centerLabel = objectLabels[centerIndex];
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy) continue;
                    const neighborLabel = objectLabels[(y + dy) * width + x + dx];
                    if (centerLabel && neighborLabel && centerLabel !== neighborLabel) return true;
                }
            }
            return false;
        }

        function depthStep(x, y) {
            const centerIndex = y * width + x;
            const center = depthLum[centerIndex];
            let strongest = 0;
            const pairs = [
                [0, -1, 0, 1],
                [-1, 0, 1, 0],
                [-1, -1, 1, 1],
                [-1, 1, 1, -1]
            ];
            pairs.forEach(([ay, ax, by, bx]) => {
                const aIndex = (y + ay) * width + x + ax;
                const bIndex = (y + by) * width + x + bx;
                if (!foreground[aIndex] || !foreground[bIndex]) return;
                const aDelta = Math.abs(center - depthLum[aIndex]);
                const bDelta = Math.abs(center - depthLum[bIndex]);
                const separation = Math.max(aDelta, bDelta);
                const gradual = Math.min(aDelta, bDelta);
                if (separation > 0.11 && gradual < separation * 0.45) strongest = Math.max(strongest, separation);
            });
            return smoothstep(0.11, 0.28, strongest);
        }

        const scores = new Float32Array(width * height);
        for (let y = 1; y < height - 1; y++) {
            for (let x = 1; x < width - 1; x++) {
                const index = y * width + x;
                const centerFg = foreground[index] === 1;
                let foregroundNeighbors = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        if (dx || dy) foregroundNeighbors += foreground[(y + dy) * width + x + dx];
                    }
                }
                if (!centerFg && foregroundNeighbors === 0) continue;

                let score = 0;
                if (centerFg && foregroundNeighbors < 8) score = 1;
                else if (!centerFg && foregroundNeighbors > 0) score = 0.92;
                if (objectBoundary(x, y)) score = Math.max(score, 0.96);

                if (centerFg) {
                    const creaseEdge = smoothstep(0.12, 0.38, normalCrease(x, y));
                    score = Math.max(score, creaseEdge * 0.82, depthStep(x, y) * 0.86);
                }
                scores[index] = score;
            }
        }

        const radius = width >= 768 ? 1 : 0;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        const image = ctx.createImageData(width, height);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                let ink = 0;
                for (let dy = -radius; dy <= radius; dy++) {
                    const yy = y + dy;
                    if (yy < 0 || yy >= height) continue;
                    for (let dx = -radius; dx <= radius; dx++) {
                        const xx = x + dx;
                        if (xx < 0 || xx >= width) continue;
                        ink = Math.max(ink, scores[yy * width + xx]);
                    }
                }
                ink = smoothstep(0.2, 0.72, ink);
                const value = Math.round(255 - ink * 232);
                const offset = (y * width + x) * 4;
                image.data[offset] = value;
                image.data[offset + 1] = value;
                image.data[offset + 2] = value;
                image.data[offset + 3] = 255;
            }
        }
        ctx.putImageData(image, 0, 0);
        return canvas.toDataURL("image/png");
    }

    function encodeRenderTarget(renderer, target, width, height) {
        const pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        const image = ctx.createImageData(width, height);
        for (let y = 0; y < height; y++) {
            const source = y * width * 4;
            const targetY = (height - 1 - y) * width * 4;
            image.data.set(pixels.subarray(source, source + width * 4), targetY);
        }
        ctx.putImageData(image, 0, 0);
        return canvas;
    }

    function hideControlExcludedObjects(scene) {
        const hidden = [];
        scene.traverse((object) => {
            if (!object.visible) return;
            if (object.userData?.poser3dEnvironment || object.isGridHelper || object.name === "__SkeletonRigOverlay__") {
                hidden.push(object);
                object.visible = false;
            }
        });
        return hidden;
    }

    function renderWithMeshMaterials(renderer, scene, camera, registry, createMaterial) {
        const cache = new Map();
        const replacements = [];
        const materialForMesh = (mesh) => {
            const flags = meshMaterialFlags(mesh);
            const key = `${flags.skinning ? "s" : "r"}:${flags.morphTargets ? "m" : "n"}:${flags.morphNormals ? "mn" : "nn"}`;
            if (!cache.has(key)) cache.set(key, createMaterial(flags));
            const material = cache.get(key);
            const count = Array.isArray(mesh.material) ? Math.max(mesh.material.length, 1) : 1;
            return count > 1 ? Array.from({ length: count }, () => material) : material;
        };
        (registry || []).forEach((item) => {
            item?.root?.traverse?.((object) => {
                if (!object.isMesh && !object.isLine) return;
                replacements.push([object, object.material]);
                object.material = materialForMesh(object);
            });
        });
        try {
            renderer.render(scene, camera);
        } finally {
            replacements.forEach(([mesh, material]) => { mesh.material = material; });
            cache.forEach((material) => material.dispose());
        }
    }

    function captureLabelPass(renderer, scene, camera, registry, width, height) {
        if (registry.length > 254) throw new Error("3D Poser control passes support at most 254 objects.");
        const replacements = [];
        const materials = [];
        const objects = registry.map((item, index) => ({
            index,
            label: index + 1,
            id: item.id,
            object_id: String(item.id),
            name: item.name,
            root_name: item.root.name || item.name,
            asset_id: item.assetId || null,
            character_index: item.isPoserCharacter ? item.characterIndex : null,
            primitive_type: item.primitiveType || null,
            body_variant: item.isPoserCharacter ? item.bodyVariant : null,
            pose_label: item.poseLabel || null,
            facing_degrees: window.Poser3DFacing?.cameraYawDegrees ? window.Poser3DFacing.cameraYawDegrees(item, camera) : (window.Poser3DFacing?.yawDegrees ? window.Poser3DFacing.yawDegrees(item) : null),
            semantic_tag: semanticTagForItem(item),
            role: typeof item.role === "string" && item.role.trim() ? item.role.trim().slice(0, 80) : null,
            description: typeof item.description === "string" && item.description.trim() ? item.description.trim().slice(0, 240) : null,
            locked: item.locked === true,
            visible: item.root.visible !== false,
            color: colorForIndex(index)
        }));
        registry.forEach((item, index) => {
            const itemMaterials = new Map();
            item.root.traverse((child) => {
                if (!child.isMesh) return;
                const flags = meshMaterialFlags(child);
                const key = `${flags.skinning ? "s" : "r"}:${flags.morphTargets ? "m" : "n"}:${flags.morphNormals ? "mn" : "nn"}`;
                if (!itemMaterials.has(key)) {
                    const mat = makeLabelMaterial(index + 1, flags);
                    itemMaterials.set(key, mat);
                    materials.push(mat);
                }
                replacements.push([child, child.material]);
                child.material = itemMaterials.get(key);
            });
        });
        const target = new THREE.WebGLRenderTarget(width, height, {
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            format: THREE.RGBAFormat,
            depthBuffer: true,
            stencilBuffer: false
        });
        const oldTarget = renderer.getRenderTarget ? renderer.getRenderTarget() : null;
        try {
            renderer.setRenderTarget(target);
            renderer.clear();
            renderer.render(scene, camera);
            const canvas = encodeRenderTarget(renderer, target, width, height);
            return { dataUrl: canvas.toDataURL("image/png"), objects, canvas };
        } finally {
            renderer.setRenderTarget(oldTarget);
            replacements.forEach(([mesh, material]) => { mesh.material = material; });
            materials.forEach((material) => material.dispose());
            target.dispose();
        }
    }

    function captureControlPack(options) {
        const { scene, camera, renderer, registry, width, height, passes: requestedPasses, includeFloorInDepth, floorCenter, prevMotionSnapshot } = options;
        const hasFilter = Array.isArray(requestedPasses) && requestedPasses.length > 0;
        const needSet = hasFilter ? new Set(requestedPasses) : null;
        const needLineArt = !needSet || needSet.has("line_art");
        const needShaded = !needSet || needSet.has("shaded_mesh");
        const needLightingShadow = !needSet || needSet.has("lighting_shadow");
        const needOpenpose = !needSet || needSet.has("openpose");
        const needDepth = !needSet || needSet.has("depth") || needLineArt || needOpenpose;
        const needNormal = !needSet || needSet.has("normal") || needLineArt;
        const needLabel = !needSet || needSet.has("label_id") || needSet.has("color_id") || needLineArt || needOpenpose;
        const needOpticalFlow = Boolean(needSet && needSet.has("optical_flow"));

        const hidden = hideControlExcludedObjects(scene);
        const oldBackground = scene.background;
        const oldOverride = scene.overrideMaterial;
        const oldEncoding = renderer.outputEncoding;
        const oldShadows = renderer.shadowMap.enabled;
        const oldSortObjects = renderer.sortObjects;
        const oldSize = renderer.getSize(new THREE.Vector2());
        const oldPixelRatio = typeof renderer.getPixelRatio === "function" ? renderer.getPixelRatio() : 1;
        const needsResize = renderer.domElement.width !== width || renderer.domElement.height !== height;
        const drawCapture = () => {
            try {
                if (needsResize) {
                    if (typeof renderer.setPixelRatio === "function") renderer.setPixelRatio(1);
                    renderer.setSize(width, height, false);
                }
                scene.background = new THREE.Color(0x000000);
                renderer.shadowMap.enabled = false;
                renderer.outputEncoding = THREE.LinearEncoding;
                renderer.sortObjects = false;

                const visibleRegistry = registry.filter((item) => item.root && item.root.visible !== false);
                let shaded = "";
                if (needShaded) {
                    const shadedLights = new THREE.Group();
                    shadedLights.name = "__Poser3DShadedControlLights__";
                    const shadedAmbient = new THREE.AmbientLight(0xffffff, 0.26);
                    const shadedKey = new THREE.DirectionalLight(0xffffff, 0.82);
                    shadedKey.position.set(-2.5, 4.0, 3.0);
                    const shadedFill = new THREE.DirectionalLight(0xdce6ff, 0.30);
                    shadedFill.position.set(2.5, 1.5, 3.0);
                    const shadedRim = new THREE.DirectionalLight(0xfff1dc, 0.28);
                    shadedRim.position.set(0.0, 3.0, -3.5);
                    shadedLights.add(shadedAmbient, shadedKey, shadedFill, shadedRim);
                    const savedLightVisibility = [];
                    scene.traverse((obj) => {
                        if (obj.isLight && obj.visible) {
                            savedLightVisibility.push([obj, obj.visible]);
                            obj.visible = false;
                        }
                    });
                    scene.add(shadedLights);
                    try {
                        renderWithMeshMaterials(renderer, scene, camera, visibleRegistry, (flags) => makeAnimaShadedMaterial(flags));
                        const shadedCanvas = copyRendererCanvas(renderer, width, height);
                        shaded = shadedCanvas.toDataURL("image/png");
                    } finally {
                        scene.remove(shadedLights);
                        savedLightVisibility.forEach(([obj, vis]) => { obj.visible = vis; });
                    }
                }

                let lightingShadow = "";
                if (needLightingShadow) {
                    const groundPlanes = [];
                    const shadowStates = [];
                    const savedLights = [];
                    const prevBg = scene.background;
                    scene.traverse((obj) => {
                        if (obj.userData?.poser3dGroundPlane) {
                            groundPlanes.push({ obj, vis: obj.visible });
                        }
                        if (obj.isLight) {
                            savedLights.push({ light: obj, intensity: obj.intensity, castShadow: obj.castShadow });
                        }
                    });
                    visibleRegistry.forEach((item) => {
                        item.root.traverse((mesh) => {
                            if (mesh.isMesh) {
                                shadowStates.push({ mesh, cast: mesh.castShadow, recv: mesh.receiveShadow });
                                mesh.castShadow = true;
                                mesh.receiveShadow = true;
                            }
                        });
                    });

                    const isEffectivelyVisible = (obj) => {
                        for (let cur = obj; cur; cur = cur.parent) {
                            if (cur.visible === false) return false;
                        }
                        return true;
                    };

                    // Apply one shared exposure scale across all directional lights so relative
                    // key/fill/rim balance (e.g. Dramatic Rim) and dimming monotonicity are preserved,
                    // while suppressing non-directional ambient/hemi fill for crisp cast shadows.
                    const dirLights = savedLights.filter((entry) => entry.light.isDirectionalLight && isEffectivelyVisible(entry.light));
                    const maxDir = dirLights.reduce((m, entry) => Math.max(m, Number(entry.intensity) || 0), 0);
                    const dirScale = maxDir > 1.25 ? (1.25 / maxDir) : 1.0;
                    let maxFill = 0;
                    savedLights.forEach((entry) => {
                        if (!isEffectivelyVisible(entry.light)) return;
                        if (entry.light.isDirectionalLight) {
                            entry.light.intensity = entry.intensity * dirScale;
                        } else if (entry.light.isAmbientLight) {
                            entry.light.intensity = Math.min(entry.intensity * 0.15, 0.06);
                            maxFill = Math.max(maxFill, entry.light.intensity);
                        } else if (entry.light.isHemisphereLight) {
                            entry.light.intensity = Math.min(entry.intensity * 0.15, 0.06);
                            maxFill = Math.max(maxFill, entry.light.intensity);
                        } else {
                            maxFill = Math.max(maxFill, Number(entry.intensity) || 0);
                        }
                    });

                    const domEntry = maxDir > 0.01
                        ? dirLights.reduce((best, cur) => (!best || cur.intensity > best.intensity ? cur : best), null)
                        : null;
                    let savedShadowCam = null;
                    let savedShadowBias = null;
                    if (domEntry) {
                        domEntry.light.castShadow = true;
                        if (domEntry.light.shadow) {
                            const sc = domEntry.light.shadow.camera;
                            if (sc) {
                                savedShadowCam = {
                                    left: sc.left,
                                    right: sc.right,
                                    top: sc.top,
                                    bottom: sc.bottom,
                                    near: sc.near,
                                    far: sc.far
                                };
                                sc.left = -16;
                                sc.right = 16;
                                sc.top = 16;
                                sc.bottom = -16;
                                sc.near = 0.5;
                                sc.far = 50;
                                sc.updateProjectionMatrix();
                            }
                            savedShadowBias = domEntry.light.shadow.bias;
                            if (!domEntry.light.shadow.bias) {
                                domEntry.light.shadow.bias = -0.001;
                            }
                            domEntry.light.shadow.needsUpdate = true;
                        }
                    }

                    const floorGeo = new THREE.PlaneGeometry(120, 120);
                    const floorMat = new THREE.MeshStandardMaterial({ color: 0x8c8c8c, roughness: 1.0, metalness: 0.0 });
                    const shadowCatcher = new THREE.Mesh(floorGeo, floorMat);
                    shadowCatcher.rotation.x = -Math.PI / 2;
                    shadowCatcher.position.set(0, 0, 0);
                    shadowCatcher.receiveShadow = true;
                    shadowCatcher.castShadow = false;
                    groundPlanes.forEach((gp) => { gp.obj.visible = false; });
                    scene.add(shadowCatcher);

                    const allLightsDisabled = maxDir <= 0.01 && maxFill <= 0.001;
                    scene.background = new THREE.Color(allLightsDisabled ? 0x000000 : 0x46464a);
                    renderer.shadowMap.enabled = true;
                    renderer.shadowMap.needsUpdate = true;
                    renderer.outputEncoding = THREE.sRGBEncoding;
                    try {
                        renderWithMeshMaterials(renderer, scene, camera, visibleRegistry, (flags) => applyMeshMaterialFlags(new THREE.MeshStandardMaterial({
                            color: 0xb0b0b0,
                            roughness: 0.90,
                            metalness: 0.0,
                            side: THREE.DoubleSide
                        }), flags));
                        lightingShadow = copyRendererCanvas(renderer, width, height).toDataURL("image/png");
                    } finally {
                        scene.background = prevBg;
                        scene.remove(shadowCatcher);
                        floorGeo.dispose();
                        floorMat.dispose();
                        groundPlanes.forEach((gp) => { gp.obj.visible = gp.vis; });
                        if (domEntry?.light?.shadow) {
                            if (savedShadowCam && domEntry.light.shadow.camera) {
                                Object.assign(domEntry.light.shadow.camera, savedShadowCam);
                                domEntry.light.shadow.camera.updateProjectionMatrix();
                            }
                            if (savedShadowBias !== null) {
                                domEntry.light.shadow.bias = savedShadowBias;
                            }
                        }
                        savedLights.forEach(({ light, intensity, castShadow }) => {
                            light.intensity = intensity;
                            light.castShadow = castShadow;
                        });
                        renderer.shadowMap.enabled = false;
                        renderer.outputEncoding = THREE.LinearEncoding;
                        shadowStates.forEach(({ mesh, cast, recv }) => {
                            mesh.castShadow = cast;
                            mesh.receiveShadow = recv;
                        });
                    }
                }

                const range = needDepth
                    ? computeDepthRange(visibleRegistry, camera)
                    : { near: 0.1, far: 10, space: "camera_view_linear", normalized: true, approximate: false, method: "skipped" };
                let depthCanvas = null;
                let depth = "";
                let decodeViewZ = null;
                const useFloorDepth = Boolean(needDepth && includeFloorInDepth && visibleRegistry.length > 0);
                if (needDepth) {
                    if (useFloorDepth) {
                        camera.updateMatrixWorld(true);
                        let frustumFloorNear = range.near * 0.65;
                        const camPos = camera.getWorldPosition(new THREE.Vector3());
                        const bottomWorld = new THREE.Vector3(0, -1, 0.5).unproject(camera);
                        const bottomDir = bottomWorld.sub(camPos);
                        if (bottomDir.y < -0.01 && camPos.y > 0.01) {
                            const tHit = -camPos.y / bottomDir.y;
                            if (tHit > 0) {
                                const hitPoint = camPos.clone().addScaledVector(bottomDir, tHit);
                                const hitViewZ = -hitPoint.applyMatrix4(camera.matrixWorldInverse).z;
                                if (Number.isFinite(hitViewZ) && hitViewZ > camera.near + 0.05) {
                                    frustumFloorNear = Math.min(range.near, hitViewZ);
                                }
                            }
                        }
                        const floorNear = Math.max(camera.near + 0.1, Math.min(range.near * 0.95, frustumFloorNear));
                        const floorFar = Math.max(range.far + 0.5, range.far * 1.9);
                        const safeFloorNear = Math.max(floorNear, 0.05);
                        const safeFloorFar = Math.max(floorFar, safeFloorNear + 0.05);
                        const dispFloorNear = 1.0 / safeFloorNear;
                        const dispFloorFar = 1.0 / safeFloorFar;
                        decodeViewZ = (lum) => {
                            if (lum <= 0.012) return null;
                            const t = Math.max(0, Math.min(1, (lum - 0.06) / 0.82));
                            const disp = dispFloorFar + t * (dispFloorNear - dispFloorFar);
                            return disp > 1e-6 ? 1.0 / disp : null;
                        };
                        const floorGeo = new THREE.PlaneGeometry(240, 240);
                        const floorMat = makeSceneFloorDepthMaterial(floorNear, floorFar, { skinning: false, morphTargets: false, morphNormals: false });
                        const floorMesh = new THREE.Mesh(floorGeo, floorMat);
                        floorMesh.rotation.x = -Math.PI / 2;
                        floorMesh.position.set(Number(floorCenter?.x) || 0, 0, Number(floorCenter?.z) || 0);
                        floorMesh.name = "__Poser3DDepthFloorPlane__";
                        const floorItem = { root: floorMesh };
                        scene.add(floorMesh);
                        try {
                            renderWithMeshMaterials(renderer, scene, camera, [...visibleRegistry, floorItem], (flags) => makeSceneFloorDepthMaterial(floorNear, floorFar, flags));
                            depthCanvas = copyRendererCanvas(renderer, width, height);
                        } finally {
                            scene.remove(floorMesh);
                            floorGeo.dispose();
                            floorMat.dispose();
                        }
                        range.floor_included = true;
                    } else {
                        const safeNear = Math.max(range.near, 0.05);
                        const safeFar = Math.max(range.far, safeNear + 0.05);
                        const dispNear = 1.0 / safeNear;
                        const dispFar = 1.0 / safeFar;
                        decodeViewZ = (lum) => {
                            if (lum <= 0.012) return null;
                            const t = Math.max(0, Math.min(1, (lum - 0.32) / 0.64));
                            const disp = dispFar + t * (dispNear - dispFar);
                            return disp > 1e-6 ? 1.0 / disp : null;
                        };
                        renderWithMeshMaterials(renderer, scene, camera, visibleRegistry, (flags) => makeLinearDepthMaterial(range.near, range.far, flags));
                        depthCanvas = copyRendererCanvas(renderer, width, height);
                    }
                    if (!needSet || needSet.has("depth")) {
                        depth = depthCanvas.toDataURL("image/png");
                    }
                }

                let normalCanvas = null;
                let normal = "";
                if (needNormal) {
                    renderWithMeshMaterials(renderer, scene, camera, visibleRegistry, (flags) => {
                        return applyMeshMaterialFlags(new THREE.MeshNormalMaterial(), flags);
                    });
                    normalCanvas = copyRendererCanvas(renderer, width, height);
                    if (!needSet || needSet.has("normal")) {
                        normal = normalCanvas.toDataURL("image/png");
                    }
                }

                const labelPass = needLabel
                    ? captureLabelPass(renderer, scene, camera, visibleRegistry, width, height)
                    : { canvas: null, dataUrl: "", objects: [] };
                const lineArt = needLineArt
                    ? generateLineArtPass(normalCanvas, depthCanvas, labelPass.canvas, width, height)
                    : "";
                const spatialObjects = visibleRegistry.map((item) => projectObjectSpatial(item, camera, width, height));
                labelPass.objects.forEach((entry, index) => {
                    entry.spatial = spatialObjects[index] || null;
                });
                let occlusionCtx = null;
                if (needOpenpose && (labelPass.canvas || depthCanvas)) {
                    const labelByItem = new Map();
                    visibleRegistry.forEach((item, index) => labelByItem.set(item, index + 1));
                    occlusionCtx = {
                        width,
                        height,
                        labelData: labelPass.canvas ? labelPass.canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data : null,
                        depthData: depthCanvas ? depthCanvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data : null,
                        decodeViewZ,
                        labelByItem
                    };
                }
                const renderOverlays = [];
                const people = needOpenpose
                    ? visibleRegistry.map((item) => personKeypoints(item, camera, width, height, occlusionCtx, renderOverlays)).filter(Boolean)
                    : [];
                const keypoints = {
                    version: "poser3d-openpose/v1",
                    canvas_width: width,
                    canvas_height: height,
                    people
                };
                const openpose = needOpenpose ? drawOpenPose(keypoints, width, height, occlusionCtx, renderOverlays) : "";
                let opticalFlow = "";
                if (needOpticalFlow) {
                    if (!prevMotionSnapshot?.viewProj || !prevMotionSnapshot?.meshPositions) {
                        opticalFlow = blankBlackDataUrl(width, height);
                    } else {
                        const swappedGeometries = [];
                        const currSnapshot = captureMotionSnapshot(visibleRegistry, camera);
                        visibleRegistry.forEach((item) => {
                            item.root.traverse((mesh) => {
                                if (!mesh.isMesh || mesh.visible === false || !mesh.geometry?.attributes?.position) return;
                                const prevArr = prevMotionSnapshot.meshPositions.get(mesh) || currSnapshot.meshPositions.get(mesh);
                                if (!prevArr) return;
                                const origGeom = mesh.geometry;
                                const flowGeom = new THREE.BufferGeometry();
                                const prevAttr = new THREE.BufferAttribute(prevArr, 3);
                                flowGeom.attributes = Object.assign({}, origGeom.attributes);
                                flowGeom.index = origGeom.index;
                                flowGeom.morphAttributes = origGeom.morphAttributes;
                                flowGeom.morphTargetsRelative = origGeom.morphTargetsRelative;
                                flowGeom.groups = origGeom.groups;
                                flowGeom.setAttribute("prevWorldPos", prevAttr);
                                mesh.geometry = flowGeom;
                                swappedGeometries.push({ mesh, origGeom, flowGeom, prevAttr });
                            });
                        });
                        const maxFlowPx = Math.max(24, Math.round(Math.min(width, height) * 0.08));
                        try {
                            renderWithMeshMaterials(renderer, scene, camera, visibleRegistry, (flags) => makeOpticalFlowMaterial(prevMotionSnapshot.viewProj, width, height, maxFlowPx, flags));
                            opticalFlow = copyRendererCanvas(renderer, width, height).toDataURL("image/png");
                        } finally {
                            swappedGeometries.forEach(({ mesh, origGeom, flowGeom, prevAttr }) => {
                                mesh.geometry = origGeom;
                                flowGeom.index = null;
                                flowGeom.morphAttributes = {};
                                flowGeom.attributes = { prevWorldPos: prevAttr };
                                flowGeom.dispose();
                            });
                        }
                    }
                }
                const returnLabelUrl = (!needSet || needSet.has("label_id") || needSet.has("color_id")) ? labelPass.dataUrl : "";
                return {
                    schema: "poser3d-control-pack/v1",
                    revision: new Date().toISOString(),
                    width,
                    height,
                    passes: {
                        shaded_mesh: shaded,
                        lighting_shadow: lightingShadow,
                        openpose,
                        depth,
                        normal,
                        line_art: lineArt,
                        optical_flow: opticalFlow,
                        label_id: returnLabelUrl
                    },
                    objects: labelPass.objects,
                    spatial: {
                        schema: "poser3d-spatial/v1",
                        coordinate_space: {
                            screen_origin: "top_left",
                            x_axis: "right",
                            y_axis: "down",
                            units: "pixels",
                            bbox_edges: "continuous canvas coordinates in the range [0,width] x [0,height]"
                        },
                        width,
                        height,
                        objects: spatialObjects
                    },
                    keypoints,
                    depth_range: {
                        near: +range.near.toFixed(4),
                        far: +range.far.toFixed(4),
                        space: range.space,
                        normalized: range.normalized,
                        approximate: range.approximate,
                        method: range.method,
                        floor_included: Boolean(range.floor_included)
                    }
                };
            } finally {
                if (needsResize) {
                    if (typeof renderer.setPixelRatio === "function") renderer.setPixelRatio(oldPixelRatio);
                    renderer.setSize(oldSize.x, oldSize.y, false);
                }
                scene.background = oldBackground;
                scene.overrideMaterial = oldOverride;
                renderer.outputEncoding = oldEncoding;
                renderer.shadowMap.enabled = oldShadows;
                renderer.sortObjects = oldSortObjects;
                hidden.forEach((object) => { object.visible = true; });
            }
        };
        const lensPostprocessWasEnabled = window.LensCamera && typeof window.LensCamera.suspendPostprocess === "function"
            ? window.LensCamera.suspendPostprocess()
            : false;
        try {
            if (window.SkeletonRig && typeof window.SkeletonRig.withoutHelpers === "function") {
                return window.SkeletonRig.withoutHelpers(drawCapture);
            }
            return drawCapture();
        } finally {
            if (window.LensCamera && typeof window.LensCamera.restorePostprocess === "function") {
                window.LensCamera.restorePostprocess(lensPostprocessWasEnabled);
            }
            if (typeof window.Poser3DRequestRender === "function") {
                window.Poser3DRequestRender("control-capture-complete");
            }
        }
    }

    window.Poser3DControlPasses = { capture: captureControlPack, captureMotionSnapshot, inspectRig, measureObjectWorldBounds, normalizeBoneMap, projectObjectSpatial };
})();
