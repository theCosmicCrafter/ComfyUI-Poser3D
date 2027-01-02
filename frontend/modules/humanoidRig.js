// Canonical humanoid rig adapter foundation.
// Maps Mixamo-style and manually mapped skeletons into a shared 52-slot model.
(function () {
    const REQUIRED_SLOTS = [
        "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
        "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
        "RightShoulder", "RightArm", "RightForeArm", "RightHand",
        "LeftUpLeg", "LeftLeg", "LeftFoot",
        "RightUpLeg", "RightLeg", "RightFoot"
    ];
    const CORE_SLOTS = [...REQUIRED_SLOTS, "LeftToeBase", "RightToeBase"];
    const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"];
    const FINGER_SLOTS = [];
    ["Left", "Right"].forEach((side) => {
        FINGERS.forEach((finger) => {
            for (let joint = 1; joint <= 3; joint += 1) {
                FINGER_SLOTS.push(`${side}Hand${finger}${joint}`);
            }
        });
    });
    const CANONICAL_SLOTS = [...CORE_SLOTS, ...FINGER_SLOTS];

    // Canonical swing-twist joint limits in degrees relative to the captured rest pose.
    // Flexion is measured around the limb-plane hinge where available; side is
    // abduction/adduction with sign normalized across left/right sides.
    const CANONICAL_JOINT_LIMITS = {
        Spine: { minFlex: -35, maxFlex: 45, minAbduct: -28, maxAbduct: 28, minTwist: -35, maxTwist: 35 },
        Spine1: { minFlex: -30, maxFlex: 40, minAbduct: -25, maxAbduct: 25, minTwist: -35, maxTwist: 35 },
        Spine2: { minFlex: -25, maxFlex: 35, minAbduct: -22, maxAbduct: 22, minTwist: -30, maxTwist: 30 },
        Neck: { minFlex: -45, maxFlex: 50, minAbduct: -35, maxAbduct: 35, minTwist: -50, maxTwist: 50 },
        Head: { minFlex: -45, maxFlex: 50, minAbduct: -35, maxAbduct: 35, minTwist: -70, maxTwist: 70 },
        LeftShoulder: { minFlex: -30, maxFlex: 30, minAbduct: -20, maxAbduct: 35, minTwist: -25, maxTwist: 25 },
        RightShoulder: { minFlex: -30, maxFlex: 30, minAbduct: -20, maxAbduct: 35, minTwist: -25, maxTwist: 25 },
        LeftArm: { minFlex: -65, maxFlex: 145, minAbduct: -105, maxAbduct: 165, minTwist: -100, maxTwist: 100 },
        RightArm: { minFlex: -65, maxFlex: 145, minAbduct: -105, maxAbduct: 165, minTwist: -100, maxTwist: 100 },
        LeftForeArm: { minFlex: -6, maxFlex: 150, minAbduct: -1.5, maxAbduct: 1.5, minTwist: -90, maxTwist: 90, isHinge: true },
        RightForeArm: { minFlex: -6, maxFlex: 150, minAbduct: -1.5, maxAbduct: 1.5, minTwist: -90, maxTwist: 90, isHinge: true },
        LeftHand: { minFlex: -80, maxFlex: 80, minAbduct: -55, maxAbduct: 55, minTwist: -45, maxTwist: 45 },
        RightHand: { minFlex: -80, maxFlex: 80, minAbduct: -55, maxAbduct: 55, minTwist: -45, maxTwist: 45 },
        LeftUpLeg: { minFlex: -55, maxFlex: 135, minAbduct: -38, maxAbduct: 80, minTwist: -60, maxTwist: 60 },
        RightUpLeg: { minFlex: -55, maxFlex: 135, minAbduct: -38, maxAbduct: 80, minTwist: -60, maxTwist: 60 },
        LeftLeg: { minFlex: -6, maxFlex: 152, minAbduct: -1.5, maxAbduct: 1.5, minTwist: -25, maxTwist: 25, isHinge: true },
        RightLeg: { minFlex: -6, maxFlex: 152, minAbduct: -1.5, maxAbduct: 1.5, minTwist: -25, maxTwist: 25, isHinge: true },
        LeftFoot: { minFlex: -55, maxFlex: 68, minAbduct: -32, maxAbduct: 32, minTwist: -30, maxTwist: 30 },
        RightFoot: { minFlex: -55, maxFlex: 68, minAbduct: -32, maxAbduct: 32, minTwist: -30, maxTwist: 30 },
        LeftToeBase: { minFlex: -45, maxFlex: 65, minAbduct: -15, maxAbduct: 15, minTwist: -15, maxTwist: 15 },
        RightToeBase: { minFlex: -45, maxFlex: 65, minAbduct: -15, maxAbduct: 15, minTwist: -15, maxTwist: 15 }
    };
    Object.setPrototypeOf(CANONICAL_JOINT_LIMITS, null);

    const OPENPOSE_TO_CANONICAL = {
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
        right_ankle: "RightFoot"
    };

    const PREFERRED_CHILD_SLOT = {
        Hips: "Spine",
        Spine: "Spine1",
        Spine1: "Spine2",
        Spine2: "Neck",
        Neck: "Head",
        LeftShoulder: "LeftArm",
        LeftArm: "LeftForeArm",
        LeftForeArm: "LeftHand",
        LeftHand: "LeftHandMiddle1",
        RightShoulder: "RightArm",
        RightArm: "RightForeArm",
        RightForeArm: "RightHand",
        RightHand: "RightHandMiddle1",
        LeftUpLeg: "LeftLeg",
        LeftLeg: "LeftFoot",
        LeftFoot: "LeftToeBase",
        RightUpLeg: "RightLeg",
        RightLeg: "RightFoot",
        RightFoot: "RightToeBase"
    };

    function normalizeBoneName(raw) {
        let name = String(raw || "").trim().toLowerCase();
        if (name.includes("|")) name = name.split("|").pop() || name;
        name = name.replace(/\.\d+$/, "");
        name = name.replace(/^mixamorig\d*[:_]?/, "");
        name = name.replace(/^mixamorig\d*/, "");
        return name.replace(/[:_.\s-]+/g, "");
    }

    const NORMALIZED_SLOT_MAP = Object.create(null);
    CANONICAL_SLOTS.forEach((slot) => {
        NORMALIZED_SLOT_MAP[normalizeBoneName(slot)] = slot;
    });

    const ALIAS_MAP = {
        pelvis: "Hips",
        root: "Hips",
        hip: "Hips",
        spine01: "Spine",
        spine02: "Spine1",
        spine03: "Spine2",
        chest: "Spine1",
        upperchest: "Spine2",

        claviclel: "LeftShoulder",
        lclavicle: "LeftShoulder",
        leftclavicle: "LeftShoulder",
        shoulderl: "LeftShoulder",
        lshoulder: "LeftShoulder",
        upperarml: "LeftArm",
        lupperarm: "LeftArm",
        leftupperarm: "LeftArm",
        arml: "LeftArm",
        larm: "LeftArm",
        lowerarml: "LeftForeArm",
        llowerarm: "LeftForeArm",
        leftlowerarm: "LeftForeArm",
        forearml: "LeftForeArm",
        lforearm: "LeftForeArm",
        handl: "LeftHand",
        lhand: "LeftHand",

        clavicler: "RightShoulder",
        rclavicle: "RightShoulder",
        rightclavicle: "RightShoulder",
        shoulderr: "RightShoulder",
        rshoulder: "RightShoulder",
        upperarmr: "RightArm",
        rupperarm: "RightArm",
        rightupperarm: "RightArm",
        armr: "RightArm",
        rarm: "RightArm",
        lowerarmr: "RightForeArm",
        rlowerarm: "RightForeArm",
        rightlowerarm: "RightForeArm",
        forearmr: "RightForeArm",
        rforearm: "RightForeArm",
        handr: "RightHand",
        rhand: "RightHand",

        thighl: "LeftUpLeg",
        lthigh: "LeftUpLeg",
        leftthigh: "LeftUpLeg",
        uplegl: "LeftUpLeg",
        lupleg: "LeftUpLeg",
        calfl: "LeftLeg",
        lcalf: "LeftLeg",
        leftcalf: "LeftLeg",
        shinl: "LeftLeg",
        lshin: "LeftLeg",
        leftshin: "LeftLeg",
        lowerlegl: "LeftLeg",
        llowerleg: "LeftLeg",
        leftlowerleg: "LeftLeg",
        legl: "LeftLeg",
        lleg: "LeftLeg",
        footl: "LeftFoot",
        lfoot: "LeftFoot",
        toel: "LeftToeBase",
        ltoe: "LeftToeBase",
        lefttoe: "LeftToeBase",
        toebasel: "LeftToeBase",
        ltoebase: "LeftToeBase",

        thighr: "RightUpLeg",
        rthigh: "RightUpLeg",
        rightthigh: "RightUpLeg",
        uplegr: "RightUpLeg",
        rupleg: "RightUpLeg",
        calfr: "RightLeg",
        rcalf: "RightLeg",
        rightcalf: "RightLeg",
        shinr: "RightLeg",
        rshin: "RightLeg",
        rightshin: "RightLeg",
        lowerlegr: "RightLeg",
        rlowerleg: "RightLeg",
        rightlowerleg: "RightLeg",
        legr: "RightLeg",
        rleg: "RightLeg",
        footr: "RightFoot",
        rfoot: "RightFoot",
        toer: "RightToeBase",
        rtoe: "RightToeBase",
        righttoe: "RightToeBase",
        toebaser: "RightToeBase",
        rtoebase: "RightToeBase"
    };

    ["Left", "Right"].forEach((side) => {
        const sideLower = side.toLowerCase();
        const sideLetter = sideLower[0];
        FINGERS.forEach((finger) => {
            const fingerLower = finger.toLowerCase();
            for (let joint = 1; joint <= 3; joint += 1) {
                const slot = `${side}Hand${finger}${joint}`;
                ALIAS_MAP[`${sideLower}${fingerLower}${joint}`] = slot;
                ALIAS_MAP[`${fingerLower}${joint}${sideLetter}`] = slot;
                ALIAS_MAP[`${fingerLower}${sideLetter}${joint}`] = slot;
            }
        });
    });

    Object.setPrototypeOf(OPENPOSE_TO_CANONICAL, null);
    Object.setPrototypeOf(NORMALIZED_SLOT_MAP, null);
    Object.setPrototypeOf(ALIAS_MAP, null);

    // MHR skeletons exported by ComfyUI SAM3D/MeRiTA use stable joint indices but
    // generic glTF node names (bone_000 ... bone_126). The parent array is part of
    // the rig identity and prevents unrelated generic bone names from mapping.
    const MHR_EXPECTED_PARENTS = [
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 3, 3, 3, 3, 2, 2, 2, 2, 2,
        1, 18, 19, 20, 21, 22, 23, 19, 19, 19, 19, 18, 18, 18, 18, 18,
        1, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 42, 48, 49, 50,
        42, 52, 53, 54, 42, 56, 57, 58, 42, 60, 61, 62, 63, 40, 40, 40, 40,
        39, 39, 39, 39, 39, 37, 74, 75, 76, 77, 78, 79, 80, 81, 82, 78, 84, 85,
        86, 78, 88, 89, 90, 78, 92, 93, 94, 78, 96, 97, 98, 99, 76, 76, 76, 76,
        75, 75, 75, 75, 75, 37, 110, 110, 110, 113, 114, 114, 114, 117, 118, 119,
        120, 113, 122, 113, 124, 113
    ];
    const MHR_SLOT_INDEX = {
        Hips: 1,
        Spine: 34,
        Spine1: 35,
        Spine2: 37,
        Neck: 110,
        Head: 113,
        LeftShoulder: 74,
        LeftArm: 75,
        LeftForeArm: 76,
        LeftHand: 78,
        RightShoulder: 38,
        RightArm: 39,
        RightForeArm: 40,
        RightHand: 42,
        LeftUpLeg: 2,
        LeftLeg: 3,
        LeftFoot: 4,
        RightUpLeg: 18,
        RightLeg: 19,
        RightFoot: 20,
        LeftToeBase: 8,
        RightToeBase: 24,

        LeftHandThumb1: 97,
        LeftHandThumb2: 98,
        LeftHandThumb3: 99,
        LeftHandIndex1: 92,
        LeftHandIndex2: 93,
        LeftHandIndex3: 94,
        LeftHandMiddle1: 88,
        LeftHandMiddle2: 89,
        LeftHandMiddle3: 90,
        LeftHandRing1: 84,
        LeftHandRing2: 85,
        LeftHandRing3: 86,
        LeftHandPinky1: 80,
        LeftHandPinky2: 81,
        LeftHandPinky3: 82,

        RightHandThumb1: 61,
        RightHandThumb2: 62,
        RightHandThumb3: 63,
        RightHandIndex1: 56,
        RightHandIndex2: 57,
        RightHandIndex3: 58,
        RightHandMiddle1: 52,
        RightHandMiddle2: 53,
        RightHandMiddle3: 54,
        RightHandRing1: 48,
        RightHandRing2: 49,
        RightHandRing3: 50,
        RightHandPinky1: 44,
        RightHandPinky2: 45,
        RightHandPinky3: 46
    };
    Object.setPrototypeOf(MHR_SLOT_INDEX, null);

    const RIGIFY_SLOT_BONES = {
        Hips: "DEF-spine_rig",
        Spine: "DEF-spine001_rig",
        Spine1: "DEF-spine002_rig",
        Spine2: "DEF-spine003_rig",
        Neck: "DEF-spine004_rig",
        Head: "DEF-spine006_rig",
        LeftShoulder: "DEF-shoulderL_rig",
        LeftArm: "DEF-upper_armL_rig",
        LeftForeArm: "DEF-forearmL_rig",
        LeftHand: "DEF-handL_rig",
        RightShoulder: "DEF-shoulderR_rig",
        RightArm: "DEF-upper_armR_rig",
        RightForeArm: "DEF-forearmR_rig",
        RightHand: "DEF-handR_rig",
        LeftUpLeg: "DEF-thighL_rig",
        LeftLeg: "DEF-shinL_rig",
        LeftFoot: "DEF-footL_rig",
        RightUpLeg: "DEF-thighR_rig",
        RightLeg: "DEF-shinR_rig",
        RightFoot: "DEF-footR_rig",
        LeftToeBase: "DEF-toeL_rig",
        RightToeBase: "DEF-toeR_rig",
        LeftHandThumb1: "DEF-thumb01L_rig",
        LeftHandThumb2: "DEF-thumb02L_rig",
        LeftHandThumb3: "DEF-thumb03L_rig",
        LeftHandIndex1: "DEF-f_index01L_rig",
        LeftHandIndex2: "DEF-f_index02L_rig",
        LeftHandIndex3: "DEF-f_index03L_rig",
        LeftHandMiddle1: "DEF-f_middle01L_rig",
        LeftHandMiddle2: "DEF-f_middle02L_rig",
        LeftHandMiddle3: "DEF-f_middle03L_rig",
        LeftHandRing1: "DEF-f_ring01L_rig",
        LeftHandRing2: "DEF-f_ring02L_rig",
        LeftHandRing3: "DEF-f_ring03L_rig",
        LeftHandPinky1: "DEF-f_pinky01L_rig",
        LeftHandPinky2: "DEF-f_pinky02L_rig",
        LeftHandPinky3: "DEF-f_pinky03L_rig",
        RightHandThumb1: "DEF-thumb01R_rig",
        RightHandThumb2: "DEF-thumb02R_rig",
        RightHandThumb3: "DEF-thumb03R_rig",
        RightHandIndex1: "DEF-f_index01R_rig",
        RightHandIndex2: "DEF-f_index02R_rig",
        RightHandIndex3: "DEF-f_index03R_rig",
        RightHandMiddle1: "DEF-f_middle01R_rig",
        RightHandMiddle2: "DEF-f_middle02R_rig",
        RightHandMiddle3: "DEF-f_middle03R_rig",
        RightHandRing1: "DEF-f_ring01R_rig",
        RightHandRing2: "DEF-f_ring02R_rig",
        RightHandRing3: "DEF-f_ring03R_rig",
        RightHandPinky1: "DEF-f_pinky01R_rig",
        RightHandPinky2: "DEF-f_pinky02R_rig",
        RightHandPinky3: "DEF-f_pinky03R_rig"
    };
    Object.setPrototypeOf(RIGIFY_SLOT_BONES, null);

    function detectRigifyRig(bones) {
        if (!Array.isArray(bones)) return null;
        const byName = new Map(bones.map((bone) => [String(bone?.name || ""), bone]));
        const slotToBoneName = Object.create(null);
        let matched = 0;
        let requiredMatched = 0;
        Object.entries(RIGIFY_SLOT_BONES).forEach(([slot, boneName]) => {
            if (!byName.has(boneName)) return;
            slotToBoneName[slot] = boneName;
            matched += 1;
            if (REQUIRED_SLOTS.includes(slot)) requiredMatched += 1;
        });
        if (requiredMatched < 18 || matched < 40) return null;
        return {
            family: "rigify",
            jointCount: matched,
            extraBoneCount: Math.max(0, bones.length - matched),
            slotToBoneName
        };
    }

    function detectMhrRig(bones) {
        if (!Array.isArray(bones) || bones.length < 127) return null;
        const indexed = new Array(127);
        const occupied = new Uint8Array(127);
        bones.forEach((bone) => {
            const match = /^(?:bone|joint)_(\d{3})$/i.exec(String(bone?.name || ""));
            if (!match) return;
            const index = Number(match[1]);
            if (index < 0 || index >= 127 || occupied[index]) return;
            occupied[index] = 1;
            indexed[index] = bone;
        });
        for (let index = 0; index < 127; index += 1) {
            if (!indexed[index]) return null;
        }
        for (let index = 1; index < 127; index += 1) {
            const parentIndex = MHR_EXPECTED_PARENTS[index];
            if (parentIndex >= 0 && indexed[index].parent !== indexed[parentIndex]) return null;
        }
        const slotToBoneName = Object.create(null);
        Object.entries(MHR_SLOT_INDEX).forEach(([slot, index]) => {
            slotToBoneName[slot] = indexed[index].name;
        });
        return {
            family: "mhr",
            jointCount: 127,
            extraBoneCount: Math.max(0, bones.length - 127),
            slotToBoneName
        };
    }

    function hasPelvisDescendant(object, canUseBone = null) {
        return (object?.children || []).some((child) => {
            const norm = normalizeBoneName(child.name);
            const isPelvis = child.isBone && (norm === "pelvis" || norm === "hips" || norm === "hip");
            if (isPelvis && (!canUseBone || canUseBone(child))) return true;
            return hasPelvisDescendant(child, canUseBone);
        });
    }

    function resolveAliasSlot(rawName, bone = null, canUseBone = null) {
        const norm = normalizeBoneName(rawName);
        const directSlot = ALIAS_MAP[norm];
        if (directSlot) {
            if (directSlot === "Hips" && norm === "root" && hasPelvisDescendant(bone, canUseBone)) return undefined;
            return directSlot;
        }

        const cleaned = String(rawName || "").trim().toLowerCase().replace(/\.\d+$/, "");
        const isLeft = /(^|[._\s-])(l|left)($|[._\s-])/.test(cleaned) || cleaned.includes("left");
        const isRight = /(^|[._\s-])(r|right)($|[._\s-])/.test(cleaned) || cleaned.includes("right");
        if (isLeft && !isRight) {
            const core = cleaned
                .replace(/(^|[._\s-])(l|left)($|[._\s-])/g, "")
                .replace(/[:_.\s-]+/g, "");
            return ALIAS_MAP[`left${core}`] || ALIAS_MAP[`${core}l`];
        }
        if (isRight && !isLeft) {
            const core = cleaned
                .replace(/(^|[._\s-])(r|right)($|[._\s-])/g, "")
                .replace(/[:_.\s-]+/g, "");
            return ALIAS_MAP[`right${core}`] || ALIAS_MAP[`${core}r`];
        }
        return undefined;
    }

    function collectBones(root) {
        const bones = [];
        root.updateWorldMatrix(true, true);
        root.traverse((child) => {
            if (child.isBone) bones.push(child);
        });
        return bones;
    }

    function resolveBoneByName(bones, wantedName) {
        const wanted = String(wantedName || "").trim();
        if (!wanted) return null;
        const exact = bones.find((bone) => bone.name === wanted);
        if (exact) return exact;
        const wantedNorm = normalizeBoneName(wanted);
        const normalized = bones.find((bone) => normalizeBoneName(bone.name) === wantedNorm);
        if (normalized) return normalized;
        if (wantedNorm.length >= 3) {
            return bones.find((bone) => normalizeBoneName(bone.name).endsWith(wantedNorm)) || null;
        }
        return null;
    }

    function canonicalSlotForMapKey(key) {
        const raw = String(key || "").trim().toLowerCase();
        if (OPENPOSE_TO_CANONICAL[raw]) return OPENPOSE_TO_CANONICAL[raw];
        return NORMALIZED_SLOT_MAP[normalizeBoneName(raw)] || null;
    }

    function validateRigBones(bones, boneMap = null) {
        const slotToBoneName = Object.create(null);
        const slotToBoneIndex = Object.create(null);
        const usedBones = new Set();
        const availableBoneNames = bones.map((bone) => bone.name);

        function assign(slot, bone) {
            const boneIndex = bones.indexOf(bone);
            if (!slot || !bone || boneIndex < 0 || slotToBoneName[slot] || usedBones.has(bone)) return false;
            slotToBoneName[slot] = bone.name;
            slotToBoneIndex[slot] = boneIndex;
            usedBones.add(bone);
            return true;
        }

        if (boneMap && typeof boneMap === "object") {
            Object.entries(boneMap).forEach(([key, boneName]) => {
                const slot = canonicalSlotForMapKey(key);
                assign(slot, resolveBoneByName(bones, boneName));
            });
        }

        const mhrRig = detectMhrRig(bones);
        const rigifyRig = mhrRig ? null : detectRigifyRig(bones);
        const familyRig = mhrRig || rigifyRig;
        if (familyRig) {
            Object.entries(familyRig.slotToBoneName).forEach(([slot, boneName]) => {
                assign(slot, resolveBoneByName(bones, boneName));
            });
        }

        bones.forEach((bone) => {
            if (usedBones.has(bone)) return;
            const exactSlot = NORMALIZED_SLOT_MAP[normalizeBoneName(bone.name)];
            assign(exactSlot, bone);
        });

        bones.forEach((bone) => {
            if (usedBones.has(bone)) return;
            assign(resolveAliasSlot(bone.name, bone, (candidate) => !usedBones.has(candidate)), bone);
        });

        const spine1 = bones[slotToBoneIndex.Spine1];
        if (spine1 && !slotToBoneName.Spine2 && normalizeBoneName(spine1.name) === "chest") {
            const childNames = (spine1.children || []).map((child) => normalizeBoneName(child.name));
            const carriesUpperBody = childNames.some((name) => (
                name === "neck" || name.startsWith("shoulder") || name.startsWith("clavicle")
            ));
            if (carriesUpperBody) {
                delete slotToBoneName.Spine1;
                slotToBoneName.Spine2 = spine1.name;
                slotToBoneIndex.Spine2 = slotToBoneIndex.Spine1;
                delete slotToBoneIndex.Spine1;
            }
        }

        const missingRequiredBones = REQUIRED_SLOTS.filter((slot) => !slotToBoneName[slot]);
        const missingSlots = CANONICAL_SLOTS.filter((slot) => !slotToBoneName[slot]);
        const requiredMatched = REQUIRED_SLOTS.length - missingRequiredBones.length;
        let status = "unknown";
        if (!missingRequiredBones.length) status = "mixamo";
        else if (requiredMatched >= 8) status = "partial";
        return {
            status,
            rigFamily: familyRig?.family || null,
            rigFamilyJointCount: familyRig?.jointCount || 0,
            rigFamilyExtraBoneCount: familyRig?.extraBoneCount || 0,
            matchedCount: CANONICAL_SLOTS.length - missingSlots.length,
            totalExpected: CANONICAL_SLOTS.length,
            missingBones: missingRequiredBones.slice(),
            missingRequiredBones: missingRequiredBones.slice(),
            missingSlots,
            requiredMatched,
            requiredTotal: REQUIRED_SLOTS.length,
            hasFingers: FINGER_SLOTS.some((slot) => Boolean(slotToBoneName[slot])),
            slotToBoneName,
            slotToBoneIndex,
            availableBoneNames
        };
    }

    function suggestBoneMapping(availableBoneNames) {
        const pseudoBones = availableBoneNames.map((name) => ({ name, isBone: true }));
        return { ...validateRigBones(pseudoBones).slotToBoneName };
    }

    function transpose3(m) {
        return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
    }

    function inverse3(m) {
        const a = m[0];
        const b = m[1];
        const c = m[2];
        const d = m[3];
        const e = m[4];
        const f = m[5];
        const g = m[6];
        const h = m[7];
        const i = m[8];
        const c00 = e * i - f * h;
        const c10 = -(d * i - f * g);
        const c20 = d * h - e * g;
        const det = a * c00 + b * c10 + c * c20;
        if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
        const invDet = 1 / det;
        return [
            c00 * invDet,
            -(b * i - c * h) * invDet,
            (b * f - c * e) * invDet,
            c10 * invDet,
            (a * i - c * g) * invDet,
            -(a * f - c * d) * invDet,
            c20 * invDet,
            -(a * h - b * g) * invDet,
            (a * e - b * d) * invDet
        ];
    }

    function polarOrthogonal3(matrix) {
        const norm = Math.sqrt(matrix.reduce((total, value) => total + value * value, 0));
        if (!Number.isFinite(norm) || norm < 1e-12) return null;
        let current = matrix.map((value) => value / norm);
        for (let iteration = 0; iteration < 32; iteration += 1) {
            const inverse = inverse3(current);
            if (!inverse) return null;
            const inverseTranspose = transpose3(inverse);
            const next = current.map((value, index) => (value + inverseTranspose[index]) * 0.5);
            let delta = 0;
            for (let index = 0; index < 9; index += 1) {
                delta = Math.max(delta, Math.abs(next[index] - current[index]));
            }
            current = next;
            if (delta < 1e-11) break;
        }
        return current;
    }

    function orthonormalizeColumns(cx, cy) {
        const ux = cx.lengthSq() > 1e-10 ? cx.clone().normalize() : new THREE.Vector3(1, 0, 0);
        const uy = cy.clone().addScaledVector(ux, -cy.dot(ux));
        if (uy.lengthSq() > 1e-10) uy.normalize();
        else {
            uy.set(0, 1, 0).addScaledVector(ux, -ux.y);
            if (uy.lengthSq() < 1e-6) uy.set(0, 0, 1).addScaledVector(ux, -ux.z);
            uy.normalize();
        }
        const uz = new THREE.Vector3().crossVectors(ux, uy).normalize();
        return { ux, uy, uz };
    }

    function extractWorldRotationQuat(obj, outQuat = new THREE.Quaternion(), outFlags = null) {
        const e = obj.matrixWorld.elements;
        const cx = new THREE.Vector3(e[0], e[1], e[2]);
        const cy = new THREE.Vector3(e[4], e[5], e[6]);
        const cz = new THREE.Vector3(e[8], e[9], e[10]);
        const sx = cx.length();
        const sy = cy.length();
        const sz = cz.length();
        const det = cx.dot(new THREE.Vector3().crossVectors(cy, cz));
        const minScale = Math.min(sx, sy, sz);
        const maxScale = Math.max(sx, sy, sz);
        const hasNegativeScale = det < -1e-9 || obj.scale.x < 0 || obj.scale.y < 0 || obj.scale.z < 0;
        const hasNonUniformScale = minScale < 1e-6 || maxScale / Math.max(minScale, 1e-9) > 1.02;
        if (outFlags) {
            outFlags.hasNegativeScale = hasNegativeScale;
            outFlags.hasNonUniformScale = hasNonUniformScale;
            outFlags.worldScale = [sx, sy, sz];
        }

        let basisVectors = null;
        if (det > 1e-12 && minScale > 1e-10) {
            const rows = [
                e[0], e[4], e[8],
                e[1], e[5], e[9],
                e[2], e[6], e[10]
            ];
            const polar = polarOrthogonal3(rows);
            if (polar) {
                basisVectors = orthonormalizeColumns(
                    new THREE.Vector3(polar[0], polar[3], polar[6]),
                    new THREE.Vector3(polar[1], polar[4], polar[7])
                );
            }
        }
        if (!basisVectors) basisVectors = orthonormalizeColumns(cx, cy);
        const basis = new THREE.Matrix4().makeBasis(basisVectors.ux, basisVectors.uy, basisVectors.uz);
        outQuat.setFromRotationMatrix(basis);
        if (![outQuat.x, outQuat.y, outQuat.z, outQuat.w].every(Number.isFinite) || outQuat.lengthSq() < 1e-12) {
            outQuat.identity();
        } else {
            outQuat.normalize();
        }
        return outQuat;
    }

    function buildCanonicalBasisQuat(yDirWorld, forwardWorld, outQuat = new THREE.Quaternion()) {
        const uy = yDirWorld.lengthSq() < 1e-10 ? new THREE.Vector3(0, 1, 0) : yDirWorld.clone().normalize();
        let ux = new THREE.Vector3().crossVectors(uy, forwardWorld);
        if (ux.lengthSq() < 1e-4) {
            ux.crossVectors(uy, new THREE.Vector3(0, 1, 0));
            if (ux.lengthSq() < 1e-4) ux.crossVectors(uy, new THREE.Vector3(1, 0, 0));
        }
        ux.normalize();
        const uz = new THREE.Vector3().crossVectors(ux, uy).normalize();
        const basis = new THREE.Matrix4().makeBasis(ux, uy, uz);
        return outQuat.setFromRotationMatrix(basis).normalize();
    }

    function firstBoneChild(bone) {
        return bone.children.find((child) => child.isBone) || null;
    }

    function scaleCompensatedWorldDirection(root, fromWorld, toWorld) {
        const worldDirection = toWorld.clone().sub(fromWorld);
        if (!root || worldDirection.lengthSq() < 1e-12) return worldDirection;
        const fromLocal = root.worldToLocal(fromWorld.clone());
        const toLocal = root.worldToLocal(toWorld.clone());
        const localDirection = toLocal.sub(fromLocal);
        if (![localDirection.x, localDirection.y, localDirection.z].every(Number.isFinite) || localDirection.lengthSq() < 1e-12) {
            return worldDirection;
        }
        const rootRotation = extractWorldRotationQuat(root, new THREE.Quaternion());
        return localDirection.applyQuaternion(rootRotation);
    }

    function resolveSlotChildDirectionWorld(slot, bone, slots, forwardWorld, root = null) {
        const bonePos = bone.getWorldPosition(new THREE.Vector3());
        const preferred = PREFERRED_CHILD_SLOT[slot];
        let childBone = preferred ? slots[preferred] : null;
        if (!childBone && /Hand(Thumb|Index|Middle|Ring|Pinky)[12]$/.test(slot)) {
            const joint = Number(slot.slice(-1));
            childBone = slots[`${slot.slice(0, -1)}${joint + 1}`];
        }
        if (!childBone) childBone = firstBoneChild(bone);
        if (childBone) {
            const childPos = childBone.getWorldPosition(new THREE.Vector3());
            const direction = scaleCompensatedWorldDirection(root, bonePos, childPos);
            if (direction.lengthSq() > 1e-7) return direction.normalize();
        }

        if ((slot === "LeftHand" && slots.LeftForeArm) || (slot === "RightHand" && slots.RightForeArm)) {
            const forearm = slot === "LeftHand" ? slots.LeftForeArm : slots.RightForeArm;
            const parentPos = forearm.getWorldPosition(new THREE.Vector3());
            const direction = scaleCompensatedWorldDirection(root, parentPos, bonePos);
            if (direction.lengthSq() > 1e-7) return direction.normalize();
        }
        if (/Hand(Thumb|Index|Middle|Ring|Pinky)3$/.test(slot) && bone.parent) {
            const parentPos = bone.parent.getWorldPosition(new THREE.Vector3());
            const direction = scaleCompensatedWorldDirection(root, parentPos, bonePos);
            if (direction.lengthSq() > 1e-7) return direction.normalize();
        }
        if (slot === "LeftFoot" || slot === "RightFoot") {
            return new THREE.Vector3(forwardWorld.x, -0.55, forwardWorld.z).normalize();
        }
        if (slot === "LeftToeBase" || slot === "RightToeBase") return forwardWorld.clone().normalize();
        return new THREE.Vector3(0, 1, 0);
    }

    function computeLimbPlaneHingeWorld(slot, slots, forwardWorld, root = null) {
        let rootSlot = null;
        let midSlot = null;
        let endSlot = null;
        let isKnee = false;
        if (slot === "LeftArm" || slot === "LeftForeArm") {
            rootSlot = "LeftArm";
            midSlot = "LeftForeArm";
            endSlot = "LeftHand";
        } else if (slot === "RightArm" || slot === "RightForeArm") {
            rootSlot = "RightArm";
            midSlot = "RightForeArm";
            endSlot = "RightHand";
        } else if (slot === "LeftUpLeg" || slot === "LeftLeg") {
            rootSlot = "LeftUpLeg";
            midSlot = "LeftLeg";
            endSlot = "LeftFoot";
            isKnee = true;
        } else if (slot === "RightUpLeg" || slot === "RightLeg") {
            rootSlot = "RightUpLeg";
            midSlot = "RightLeg";
            endSlot = "RightFoot";
            isKnee = true;
        }
        if (!rootSlot || !slots[rootSlot] || !slots[midSlot] || !slots[endSlot]) return null;

        const rootPos = slots[rootSlot].getWorldPosition(new THREE.Vector3());
        const midPos = slots[midSlot].getWorldPosition(new THREE.Vector3());
        const endPos = slots[endSlot].getWorldPosition(new THREE.Vector3());
        const upperDir = scaleCompensatedWorldDirection(root, rootPos, midPos);
        const lowerDir = scaleCompensatedWorldDirection(root, midPos, endPos);
        if (upperDir.lengthSq() < 1e-8 || lowerDir.lengthSq() < 1e-8) return null;
        upperDir.normalize();
        lowerDir.normalize();

        const flexTargetDir = isKnee ? forwardWorld.clone().negate() : forwardWorld.clone();
        const anatomicalReference = new THREE.Vector3().crossVectors(upperDir, flexTargetDir);
        if (anatomicalReference.lengthSq() < 1e-6) anatomicalReference.set(1, 0, 0);
        else anatomicalReference.normalize();

        const limbCross = new THREE.Vector3().crossVectors(upperDir, lowerDir);
        if (limbCross.length() > 0.0087) {
            limbCross.normalize();
            if (limbCross.dot(anatomicalReference) < 0) limbCross.negate();
            return limbCross;
        }
        return anatomicalReference;
    }

    function captureLocalTransforms(root) {
        const snapshot = {};
        root.traverse((obj) => {
            if (!obj.isBone) return;
            snapshot[obj.uuid] = {
                position: obj.position.clone(),
                quaternion: obj.quaternion.clone(),
                scale: obj.scale.clone()
            };
        });
        return snapshot;
    }

    function restoreLocalTransforms(root, snapshot) {
        root.traverse((obj) => {
            const saved = obj.isBone ? snapshot[obj.uuid] : null;
            if (!saved) return;
            obj.position.copy(saved.position);
            obj.quaternion.copy(saved.quaternion);
            obj.scale.copy(saved.scale);
        });
        root.updateMatrixWorld(true);
    }

    function captureObjectTransform(object) {
        return {
            position: object.position.clone(),
            quaternion: object.quaternion.clone(),
            scale: object.scale.clone()
        };
    }

    function restoreObjectTransform(object, transform) {
        object.position.copy(transform.position);
        object.quaternion.copy(transform.quaternion);
        object.scale.copy(transform.scale);
        object.updateMatrixWorld(true);
    }

    function measurePair(slots, s0, s1, s2) {
        const b0 = slots[s0];
        const b1 = slots[s1];
        const b2 = slots[s2];
        if (!b0 || !b1 || !b2) return { upper: 0, lower: 0 };
        const p0 = b0.getWorldPosition(new THREE.Vector3());
        const p1 = b1.getWorldPosition(new THREE.Vector3());
        const p2 = b2.getWorldPosition(new THREE.Vector3());
        return { upper: p0.distanceTo(p1), lower: p1.distanceTo(p2) };
    }

    function measureChainLengths(bones) {
        const chain = bones.filter(Boolean);
        const lengths = [];
        for (let index = 0; index < chain.length - 1; index += 1) {
            lengths.push(chain[index].getWorldPosition(new THREE.Vector3()).distanceTo(
                chain[index + 1].getWorldPosition(new THREE.Vector3())
            ));
        }
        return lengths;
    }

    function measureAppendageChains(slots) {
        const fingerChains = {};
        ["Left", "Right"].forEach((side) => {
            FINGERS.forEach((finger) => {
                const key = `${side.toLowerCase()}_${finger.toLowerCase()}`;
                fingerChains[key] = measureChainLengths([1, 2, 3].map((joint) => slots[`${side}Hand${finger}${joint}`]));
            });
        });
        return {
            fingers: fingerChains,
            left_toe: measureChainLengths([slots.LeftFoot, slots.LeftToeBase]),
            right_toe: measureChainLengths([slots.RightFoot, slots.RightToeBase])
        };
    }

    function captureRestPose(bones, slots, boneToSlot, charLeftWorld, root) {
        const restPose = Object.create(null);
        const restPoseByUuid = Object.create(null);
        const worldUp = new THREE.Vector3(0, 1, 0);
        bones.forEach((bone) => {
            const worldPosition = bone.getWorldPosition(new THREE.Vector3());
            const worldQuaternion = extractWorldRotationQuat(bone, new THREE.Quaternion());
            const slot = boneToSlot.get(bone);
            const preferredChildSlot = slot ? PREFERRED_CHILD_SLOT[slot] : null;
            const childBone = (preferredChildSlot && slots[preferredChildSlot]) || firstBoneChild(bone);
            const twistAxisLocal = new THREE.Vector3(0, 1, 0);
            if (childBone) {
                const childPos = childBone.getWorldPosition(new THREE.Vector3());
                const direction = scaleCompensatedWorldDirection(root, worldPosition, childPos);
                if (direction.lengthSq() > 1e-7) {
                    direction.normalize().applyQuaternion(worldQuaternion.clone().invert());
                    twistAxisLocal.copy(direction).normalize();
                }
            }

            const twistWorld = twistAxisLocal.clone().applyQuaternion(worldQuaternion).normalize();
            const reference = Math.abs(twistWorld.dot(charLeftWorld)) < 0.82 ? charLeftWorld : worldUp;
            const flexWorld = reference.clone().addScaledVector(twistWorld, -reference.dot(twistWorld));
            if (flexWorld.lengthSq() < 1e-6) flexWorld.set(0, 0, 1).addScaledVector(twistWorld, -twistWorld.z);
            flexWorld.normalize();
            const flexAxisLocal = flexWorld.applyQuaternion(worldQuaternion.clone().invert()).normalize();

            const restTransform = {
                localPosition: bone.position.clone(),
                localQuaternion: bone.quaternion.clone(),
                localScale: bone.scale.clone(),
                worldPosition,
                worldQuaternion,
                twistAxisLocal,
                flexAxisLocal
            };
            if (!restPose[bone.name]) restPose[bone.name] = restTransform;
            restPoseByUuid[bone.uuid] = restTransform;
        });
        return { restPose, restPoseByUuid };
    }

    function buildCanonicalFrames(slots, restPoseByUuid, forwardWorld, root) {
        const frames = {};
        const scaleAnomalies = [];
        Object.entries(slots).forEach(([slot, bone]) => {
            const childDirWorld = resolveSlotChildDirectionWorld(slot, bone, slots, forwardWorld, root);
            const canonicalRestWorldQuat = buildCanonicalBasisQuat(childDirWorld, forwardWorld, new THREE.Quaternion());
            const flags = {};
            const boneRestWorldQuat = extractWorldRotationQuat(bone, new THREE.Quaternion(), flags);
            const parentRestWorldQuat = bone.parent
                ? extractWorldRotationQuat(bone.parent, new THREE.Quaternion())
                : new THREE.Quaternion();
            if (flags.hasNonUniformScale || flags.hasNegativeScale) {
                scaleAnomalies.push({
                    slot,
                    boneName: bone.name,
                    hasNonUniformScale: flags.hasNonUniformScale,
                    hasNegativeScale: flags.hasNegativeScale,
                    worldScale: flags.worldScale.slice()
                });
            }
            const restOffset = canonicalRestWorldQuat.clone().invert().multiply(boneRestWorldQuat).normalize();
            const hingeWorld = computeLimbPlaneHingeWorld(slot, slots, forwardWorld, root);
            const hingeAxisLocal = hingeWorld
                ? hingeWorld.clone().applyQuaternion(boneRestWorldQuat.clone().invert()).normalize()
                : null;
            const hingeAxisCanonical = hingeWorld
                ? hingeWorld.clone().applyQuaternion(canonicalRestWorldQuat.clone().invert()).normalize()
                : null;
            frames[slot] = {
                slot,
                canonicalRestWorldQuat,
                restOffset,
                boneRestWorldQuat,
                parentRestWorldQuat,
                childDirWorld,
                hingeAxisLocal,
                hingeAxisCanonical,
                hasNonUniformScale: flags.hasNonUniformScale,
                hasNegativeScale: flags.hasNegativeScale
            };
            const rest = restPoseByUuid[bone.uuid];
            if (rest) rest.worldQuaternion.copy(boneRestWorldQuat);
        });
        return { frames, scaleAnomalies };
    }

    function decomposeSwingTwistCanonical(deltaQ, twistAxis, flexAxis) {
        const u = twistAxis.clone().normalize();
        const e1 = flexAxis.clone().addScaledVector(u, -flexAxis.dot(u));
        if (e1.lengthSq() < 1e-6) e1.set(1, 0, 0);
        e1.normalize();
        const e2 = new THREE.Vector3().crossVectors(u, e1).normalize();

        const q = deltaQ.clone().normalize();
        if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        const projection = q.x * u.x + q.y * u.y + q.z * u.z;
        const qTwist = new THREE.Quaternion(u.x * projection, u.y * projection, u.z * projection, q.w);
        if (qTwist.lengthSq() < 1e-10) qTwist.identity();
        else qTwist.normalize();
        const qSwing = q.clone().multiply(qTwist.clone().invert()).normalize();
        if (qSwing.w < 0) qSwing.set(-qSwing.x, -qSwing.y, -qSwing.z, -qSwing.w);

        const twistRad = 2 * Math.atan2(
            qTwist.x * u.x + qTwist.y * u.y + qTwist.z * u.z,
            qTwist.w
        );
        const swingSinHalf = Math.hypot(qSwing.x, qSwing.y, qSwing.z);
        const swingRad = 2 * Math.atan2(swingSinHalf, qSwing.w);
        let flexRad = 0;
        let sideRad = 0;
        if (swingSinHalf > 1e-6) {
            const swingAxis = new THREE.Vector3(
                qSwing.x / swingSinHalf,
                qSwing.y / swingSinHalf,
                qSwing.z / swingSinHalf
            );
            flexRad = swingRad * swingAxis.dot(e1);
            sideRad = swingRad * swingAxis.dot(e2);
        }
        return {
            twistAngleDeg: THREE.MathUtils.radToDeg(twistRad),
            flexAngleDeg: THREE.MathUtils.radToDeg(flexRad),
            sideAngleDeg: THREE.MathUtils.radToDeg(sideRad)
        };
    }

    function createRigAdapter(slots, frames) {
        function getCanonicalWorldQuaternion(slot, bone, out = new THREE.Quaternion()) {
            const frame = frames[slot];
            const boneWorld = extractWorldRotationQuat(bone, new THREE.Quaternion());
            if (!frame) return out.copy(boneWorld);
            return out.copy(boneWorld).multiply(frame.restOffset.clone().invert()).normalize();
        }

        function setBoneFromCanonicalWorldQuaternion(slot, bone, canonicalWorldQuat) {
            const frame = frames[slot];
            const boneWorld = frame
                ? canonicalWorldQuat.clone().multiply(frame.restOffset).normalize()
                : canonicalWorldQuat.clone().normalize();
            if (bone.parent) {
                bone.parent.updateWorldMatrix(true, false);
                const parentWorld = extractWorldRotationQuat(bone.parent, new THREE.Quaternion());
                bone.quaternion.copy(parentWorld.invert().multiply(boneWorld)).normalize();
            } else {
                bone.quaternion.copy(boneWorld).normalize();
            }
        }

        function evaluateOrClampCanonicalLimit(slot, bone, mutate) {
            const limit = CANONICAL_JOINT_LIMITS[slot];
            const frame = frames[slot];
            if (!limit || !frame || !bone) return false;

            bone.parent?.updateWorldMatrix(true, false);
            bone.updateWorldMatrix(true, false);
            const boneWorld = extractWorldRotationQuat(bone, new THREE.Quaternion());
            const parentWorld = bone.parent
                ? extractWorldRotationQuat(bone.parent, new THREE.Quaternion())
                : new THREE.Quaternion();

            const parentWorldDelta = parentWorld.clone()
                .multiply(frame.parentRestWorldQuat.clone().invert())
                .normalize();
            const boneWorldDelta = boneWorld.clone()
                .multiply(frame.boneRestWorldQuat.clone().invert())
                .normalize();
            const relativeWorldDelta = parentWorldDelta.clone().invert()
                .multiply(boneWorldDelta)
                .normalize();
            const canonicalDelta = frame.canonicalRestWorldQuat.clone().invert()
                .multiply(relativeWorldDelta)
                .multiply(frame.canonicalRestWorldQuat)
                .normalize();

            const twistAxis = new THREE.Vector3(0, 1, 0);
            const flexAxis = limit.isHinge && frame.hingeAxisCanonical
                ? frame.hingeAxisCanonical.clone()
                : new THREE.Vector3(1, 0, 0);
            const angles = decomposeSwingTwistCanonical(canonicalDelta, twistAxis, flexAxis);
            const sideSign = slot.startsWith("Right") ? 1 : -1;
            const abductionDeg = angles.sideAngleDeg * sideSign;
            const clampedFlex = THREE.MathUtils.clamp(angles.flexAngleDeg, limit.minFlex, limit.maxFlex);
            const clampedAbduction = THREE.MathUtils.clamp(abductionDeg, limit.minAbduct, limit.maxAbduct);
            const clampedSide = clampedAbduction * sideSign;
            const clampedTwist = THREE.MathUtils.clamp(angles.twistAngleDeg, limit.minTwist, limit.maxTwist);
            const epsilon = mutate ? 1e-4 : 1.0;
            const hitLimit = mutate
                ? (Math.abs(clampedFlex - angles.flexAngleDeg) > epsilon
                    || Math.abs(clampedSide - angles.sideAngleDeg) > epsilon
                    || Math.abs(clampedTwist - angles.twistAngleDeg) > epsilon)
                : (angles.flexAngleDeg <= limit.minFlex + epsilon
                    || angles.flexAngleDeg >= limit.maxFlex - epsilon
                    || abductionDeg <= limit.minAbduct + epsilon
                    || abductionDeg >= limit.maxAbduct - epsilon
                    || angles.twistAngleDeg <= limit.minTwist + epsilon
                    || angles.twistAngleDeg >= limit.maxTwist - epsilon);

            if (mutate && hitLimit) {
                const u = new THREE.Vector3(0, 1, 0);
                const e1 = flexAxis.clone().addScaledVector(u, -flexAxis.dot(u));
                if (e1.lengthSq() < 1e-6) e1.set(1, 0, 0);
                e1.normalize();
                const e2 = new THREE.Vector3().crossVectors(u, e1).normalize();
                const swingVector = new THREE.Vector3()
                    .addScaledVector(e1, THREE.MathUtils.degToRad(clampedFlex))
                    .addScaledVector(e2, THREE.MathUtils.degToRad(clampedSide));
                const swingAngle = swingVector.length();
                const qSwing = swingAngle > 1e-6
                    ? new THREE.Quaternion().setFromAxisAngle(swingVector.divideScalar(swingAngle), swingAngle)
                    : new THREE.Quaternion();
                const qTwist = new THREE.Quaternion().setFromAxisAngle(u, THREE.MathUtils.degToRad(clampedTwist));
                const clampedCanonicalDelta = qSwing.multiply(qTwist).normalize();
                const rebuiltParentDelta = parentWorld.clone()
                    .multiply(frame.parentRestWorldQuat.clone().invert())
                    .normalize();
                const targetCanonicalWorld = rebuiltParentDelta
                    .multiply(frame.canonicalRestWorldQuat)
                    .multiply(clampedCanonicalDelta)
                    .normalize();
                setBoneFromCanonicalWorldQuaternion(slot, bone, targetCanonicalWorld);
                bone.updateMatrixWorld(true);
            }
            return hitLimit;
        }

        return {
            frames,
            getFrame: (slot) => frames[slot] || null,
            extractWorldRotationQuat,
            getCanonicalWorldQuaternion,
            setBoneFromCanonicalWorldQuaternion,
            clampSlotInCanonicalFrame: (slot, bone) => evaluateOrClampCanonicalLimit(slot, bone, true),
            isSlotAtCanonicalLimit: (slot, bone) => evaluateOrClampCanonicalLimit(slot, bone, false)
        };
    }

    function mirrorSlot(slot) {
        if (slot.startsWith("Left")) return `Right${slot.slice(4)}`;
        if (slot.startsWith("Right")) return `Left${slot.slice(5)}`;
        return null;
    }

    function remapHumanoidRig(existingRig, boneMap = null) {
        if (!existingRig?.root) return null;
        const root = existingRig.root;
        const currentRootTransform = captureObjectTransform(root);
        const currentBoneTransforms = captureLocalTransforms(root);
        if (existingRig.rootRestTransform) restoreObjectTransform(root, existingRig.rootRestTransform);
        existingRig.applyRestPose();
        const remapped = buildHumanoidRig(root, boneMap || {});
        restoreLocalTransforms(root, currentBoneTransforms);
        restoreObjectTransform(root, currentRootTransform);
        return remapped;
    }

    function buildHumanoidRig(root, boneMap = null) {
        if (!root) return null;
        root.updateMatrixWorld(true);
        const bones = collectBones(root);
        const validation = validateRigBones(bones, boneMap || {});
        const slots = Object.create(null);
        const boneToSlot = new Map();
        Object.entries(validation.slotToBoneName).forEach(([slot, boneName]) => {
            const bone = bones[validation.slotToBoneIndex[slot]];
            if (!bone || bone.name !== boneName) return;
            slots[slot] = bone;
            boneToSlot.set(bone, slot);
        });

        const charLeftWorld = new THREE.Vector3(1, 0, 0);
        if (slots.LeftUpLeg && slots.RightUpLeg) {
            const left = slots.LeftUpLeg.getWorldPosition(new THREE.Vector3());
            const right = slots.RightUpLeg.getWorldPosition(new THREE.Vector3());
            const lateral = scaleCompensatedWorldDirection(root, right, left);
            lateral.y = 0;
            if (lateral.lengthSq() > 1e-5) charLeftWorld.copy(lateral.normalize());
        }
        const worldUp = new THREE.Vector3(0, 1, 0);
        const restForwardWorld = new THREE.Vector3().crossVectors(charLeftWorld, worldUp);
        if (restForwardWorld.lengthSq() < 1e-5) restForwardWorld.set(0, 0, 1);
        restForwardWorld.normalize();

        const { restPose, restPoseByUuid } = captureRestPose(bones, slots, boneToSlot, charLeftWorld, root);
        const { frames, scaleAnomalies } = buildCanonicalFrames(slots, restPoseByUuid, restForwardWorld, root);
        const adapter = createRigAdapter(slots, frames);
        const restLimbLengths = {
            leftArm: measurePair(slots, "LeftArm", "LeftForeArm", "LeftHand"),
            rightArm: measurePair(slots, "RightArm", "RightForeArm", "RightHand"),
            leftLeg: measurePair(slots, "LeftUpLeg", "LeftLeg", "LeftFoot"),
            rightLeg: measurePair(slots, "RightUpLeg", "RightLeg", "RightFoot")
        };
        const spineChain = ["Spine", "Spine1", "Spine2", "Neck", "Head"].map((slot) => slots[slot]);
        const appendageChains = measureAppendageChains(slots);

        function applyRestPose() {
            let applied = 0;
            bones.forEach((bone) => {
                const rest = restPoseByUuid[bone.uuid];
                if (!rest) return;
                bone.position.copy(rest.localPosition);
                bone.quaternion.copy(rest.localQuaternion);
                bone.scale.copy(rest.localScale);
                applied += 1;
            });
            root.updateMatrixWorld(true);
            return applied;
        }

        function summary() {
            return {
                status: validation.status,
                matched_count: validation.matchedCount,
                total_expected: validation.totalExpected,
                required_matched: validation.requiredMatched,
                required_total: validation.requiredTotal,
                missing_required: validation.missingRequiredBones.slice(),
                missing_slots: validation.missingSlots.slice(),
                has_fingers: validation.hasFingers,
                scale_anomaly_count: scaleAnomalies.length
            };
        }

        return {
            root,
            rootRestTransform: captureObjectTransform(root),
            rootRestMatrixWorld: root.matrixWorld.clone(),
            slots,
            boneToSlot,
            validation,
            restPose,
            restPoseByUuid,
            restLimbLengths,
            restSpineLengths: measureChainLengths(spineChain),
            appendageChains,
            restForwardWorld,
            restUpWorld: worldUp.clone(),
            charLeftWorld,
            frames,
            scaleAnomalies,
            adapter,
            hasFingers: validation.hasFingers,
            getBone: (slot) => slots[slot] || null,
            getMirrorBone: (slot) => {
                const mirror = mirrorSlot(slot);
                return mirror ? slots[mirror] || null : null;
            },
            applyRestPose,
            summary
        };
    }

    window.Poser3DHumanoidRig = {
        REQUIRED_SLOTS,
        CORE_SLOTS,
        FINGER_SLOTS,
        CANONICAL_SLOTS,
        OPENPOSE_TO_CANONICAL,
        CANONICAL_JOINT_LIMITS,
        normalizeBoneName,
        resolveAliasSlot,
        validateRigBones,
        suggestBoneMapping,
        detectMhrRig,
        detectRigifyRig,
        MHR_SLOT_INDEX,
        extractWorldRotationQuat,
        buildCanonicalBasisQuat,
        build: buildHumanoidRig,
        remap: remapHumanoidRig
    };
})();
