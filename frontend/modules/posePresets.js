// ============================================================
// BUILT-IN POSE & HAND PRESETS
// ============================================================
(function () {
    "use strict";

    var BUILTIN_POSES = {
        "T-Pose / Neutral": {
            description: "Bind-pose reference with arms horizontal",
            targets: {}
        },
        "A-Pose / Relaxed": {
            description: "Natural relaxed standing pose",
            targets: {
                hand_l: { p: [0.3215, 0.9111, 0.0276] },
                hand_r: { p: [-0.3215, 0.9111, 0.0276] }
            }
        },
        "Attention": {
            description: "Feet together, arms straight at the sides",
            targets: {
                foot_l: { p: [0.07, 0.00, -0.02] },
                foot_r: { p: [-0.07, 0.00, -0.02] },
                hand_l: { p: [0.2641, 0.8973, -0.0008] },
                hand_r: { p: [-0.2641, 0.8973, -0.0008] }
            }
        },
        "Walking": {
            description: "Mid-stride with counter-swinging arms",
            hipsOffset: [0, 0, 0.03],
            targets: {
                foot_l: { p: [0.1297, 0.025, 0.246] },
                foot_r: { p: [-0.13, 0.035, -0.17] },
                hand_l: { p: [0.236, 0.9177, -0.1381], pole: [0.15, -0.35, -0.95] },
                hand_r: { p: [-0.237, 0.9186, 0.143], pole: [-0.15, -0.35, -0.95] }
            }
        },
        "Running": {
            description: "Compact airborne running stride",
            hipsY: 0.93,
            hipsOffset: [0, 0, 0.06],
            bones: {
                hips:{rx:0.16,ry:0,rz:0}, spine:{rx:0.08,ry:0,rz:-0.1207}, neck:{rx:-0.05,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [0.13, 0.15, 0.34] },
                foot_r: { p: [-0.13, 0.02, -0.31] },
                hand_l: { p: [0.26, 1.08, -0.15] },
                hand_r: { p: [-0.26, 1.12, 0.17] }
            }
        },
        "Lunge": {
            description: "Deep forward lunge",
            hipsY: 0.78,
            hipsOffset: [0, 0, 0.10],
            targets: {
                foot_l: { p: [0.13, 0.00, 0.39] },
                foot_r: { p: [-0.13, 0.00, -0.29] },
                hand_l: { p: [0.28, 0.72, 0.04] },
                hand_r: { p: [-0.28, 0.72, 0.04] }
            }
        },
        "Crouching": {
            description: "Low balanced crouch with hands forward",
            hipsY: 0.56,
            hipsOffset: [0, 0, -0.12],
            bones: {
                hips:{rx:0.24,ry:0,rz:0}, spine:{rx:0.10,ry:0,rz:-0.1207}, neck:{rx:-0.10,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [0.15, 0.00, 0.03] },
                foot_r: { p: [-0.15, 0.00, 0.03] },
                hand_l: { p: [0.18, 0.55, 0.30] },
                hand_r: { p: [-0.18, 0.55, 0.30] }
            }
        },
        "Seated": {
            description: "Upright seated pose with feet forward",
            hipsY: 0.64,
            hipsOffset: [0, 0, -0.08],
            targets: {
                foot_l: { p: [0.13, 0.00, 0.40] },
                foot_r: { p: [-0.13, 0.00, 0.40] },
                hand_l: { p: [0.2174, 0.6323, 0.2076] },
                hand_r: { p: [-0.2174, 0.6323, 0.2076] }
            }
        },
        "Kneeling": {
            description: "Low kneel with lower legs folded behind",
            hipsY: 0.45,
            targets: {
                foot_l: { p: [0.13, 0.00, -0.20], foot: [0, 0, -1] },
                foot_r: { p: [-0.13, 0.00, -0.20], foot: [0, 0, -1] },
                hand_l: { p: [0.24, 0.44, 0.06] },
                hand_r: { p: [-0.24, 0.44, 0.06] }
            }
        },
        "Lying Prone": {
            description: "Face-down lying pose with legs extended behind and arms reaching forward",
            hipsY: 0.24,
            bones: {
                hips:{rx:1.50,ry:0,rz:0}, neck:{rx:-0.12,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [0.11, 0.00, -1.16], reach: 1, pole: [0, 0, -1], foot: [0, 0, 1] },
                foot_r: { p: [-0.11, 0.00, -1.16], reach: 1, pole: [0, 0, -1], foot: [0, 0, 1] },
                hand_l: { p: [0.25, 0.05, 0.84], pole: [0.90, 0.15, 0.05] },
                hand_r: { p: [-0.25, 0.05, 0.84], pole: [-0.90, 0.15, 0.05] }
            }
        },
        "Lying on Back": {
            description: "Face-up lying pose with legs extended forward and arms resting at the sides",
            hipsY: 0.08,
            bones: {
                hips:{rx:-1.50,ry:0,rz:0}, spine:{rx:-0.10,ry:0,rz:0}, chest:{rx:0,ry:0,rz:0}, neck:{rx:-0.40,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [0.11, 0.00, 1.02], reach: 1, pole: [0, 0, 1], foot: [0, 1, 0] },
                foot_r: { p: [-0.11, 0.00, 1.02], reach: 1, pole: [0, 0, 1], foot: [0, 1, 0] },
                hand_l: { p: [0.34, 0.05, -0.18], pole: [0.85, 0.20, 0.10] },
                hand_r: { p: [-0.34, 0.05, -0.18], pole: [-0.85, 0.20, 0.10] }
            }
        },
        "Lying on Side": {
            description: "Side-lying pose with stacked legs and hands near the head",
            hipsY: 0.22,
            bones: {
                hips:{rx:0,ry:0,rz:1.52}, neck:{rx:0,ry:0,rz:-0.10}
            },
            targets: {
                foot_l: { p: [0.82, 0.01, -0.05], pole: [0.15, 0, 1], foot: [1, 0, 0] },
                foot_r: { p: [0.75, 0.06, 0.17], pole: [0.15, 0, 1], foot: [1, 0, 0] },
                hand_l: { p: [-0.43, 0.08, 0.12], pole: [0, -0.5, 0.75] },
                hand_r: { p: [-0.34, 0.18, 0.25], pole: [0, -0.5, 0.75] }
            }
        },
        "Floor Sit / Cross-Legged": {
            description: "Floor-seated cross-legged pose with hands resting toward the knees",
            hipsY: 0.28,
            bones: {
                hips:{rx:0.10,ry:0,rz:0}, spine:{rx:0.04,ry:0,rz:0}, neck:{rx:-0.04,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [-0.10, 0.00, 0.27], pole: [0.85, -0.15, 0.45], foot: [0, 0, 1] },
                foot_r: { p: [0.10, 0.00, 0.24], pole: [-0.85, -0.15, 0.45], foot: [0, 0, 1] },
                hand_l: { p: [0.24, 0.32, 0.26], pole: [0.75, -0.25, 0.20] },
                hand_r: { p: [-0.24, 0.32, 0.26], pole: [-0.75, -0.25, 0.20] }
            }
        },
        "Waving": {
            description: "Right hand raised in a wave",
            targets: {
                hand_l: { p: [0.30, 1.00, 0.03] },
                hand_r: { p: [-0.31, 1.58, 0.05] }
            }
        },
        "Pointing Forward": {
            description: "Right arm extended toward the camera/front",
            targets: {
                hand_l: { p: [0.30, 1.00, 0.03] },
                hand_r: { p: [-0.16, 1.25, 0.42] }
            }
        },
        "Arms Raised": {
            description: "Both hands lifted in a celebratory V",
            targets: {
                hand_l: { p: [0.33, 1.62, 0.03] },
                hand_r: { p: [-0.33, 1.62, 0.03] }
            }
        },
        "Hands on Hips": {
            description: "Confident akimbo stance",
            targets: {
                foot_l: { p: [0.18, 0.00, 0.00] },
                foot_r: { p: [-0.18, 0.00, 0.00] },
                hand_l: { p: [0.25, 0.96, 0.06] },
                hand_r: { p: [-0.25, 0.96, 0.06] }
            }
        },
        "Guard / Boxing": {
            description: "Hands up protecting the face",
            targets: {
                foot_l: { p: [0.15, 0.00, 0.15] },
                foot_r: { p: [-0.15, 0.00, -0.10] },
                hand_l: { p: [0.15, 1.30, 0.25] },
                hand_r: { p: [-0.15, 1.30, 0.25] }
            }
        },
        "Dance / Contrapposto": {
            description: "Asymmetric expressive dance pose",
            hipsY: 0.97,
            targets: {
                foot_l: { p: [0.23, 0.00, 0.09] },
                foot_r: { p: [-0.08, 0.00, -0.03] },
                hand_l: { p: [0.28, 1.55, 0.05] },
                hand_r: { p: [-0.42, 1.15, 0.05] }
            }
        },
        "Swimming": {
            description: "Horizontal freestyle stroke with alternating flutter legs",
            hipsY: 0.78,
            bones: {
                hips:{rx:1.45,ry:0,rz:0}
            },
            targets: {
                foot_l: { p: [0.10, 0.77, -0.84], pole: [0, -1, 0], foot: [0, 0, -1] },
                foot_r: { p: [-0.11, 0.69, -0.84], pole: [0, -1, 0], foot: [0, 0, -1] },
                hand_l: { p: [0.1615, 0.7716, 0.9251], pole: [0.15, -1, 0] },
                hand_r: { p: [-0.12, 0.55, 0.25], pole: [-0.55, -0.75, 0] }
            }
        }
    };

    var FINGER_NAMES = ["Thumb", "Index", "Middle", "Ring", "Pinky"];

    function buildHandSlots(side) {
        var slots = [];
        FINGER_NAMES.forEach(function (finger) {
            for (var j = 1; j <= 3; j += 1) {
                slots.push(side + "Hand" + finger + j);
            }
        });
        return slots;
    }

    function buildHandBones(sidePrefix) {
        var bones = [];
        FINGER_NAMES.forEach(function (finger) {
            var lower = finger.toLowerCase();
            for (var j = 1; j <= 3; j += 1) {
                bones.push(sidePrefix + lower + j);
            }
        });
        return bones;
    }

    var POSE_REGIONS = {
        head_neck: {
            id: "head_neck",
            label: "Head & Neck",
            slots: ["Neck", "Head"],
            mannequinBones: ["neck", "head"]
        },
        torso: {
            id: "torso",
            label: "Torso",
            slots: ["Spine", "Spine1", "Spine2"],
            mannequinBones: ["spine", "chest"]
        },
        hips: {
            id: "hips",
            label: "Root & Hips",
            slots: ["Hips"],
            mannequinBones: ["hips"]
        },
        left_arm: {
            id: "left_arm",
            label: "Left Arm",
            slots: ["LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand"],
            mannequinBones: ["shoulder_l", "upperarm_l", "forearm_l", "hand_l"]
        },
        right_arm: {
            id: "right_arm",
            label: "Right Arm",
            slots: ["RightShoulder", "RightArm", "RightForeArm", "RightHand"],
            mannequinBones: ["shoulder_r", "upperarm_r", "forearm_r", "hand_r"]
        },
        left_hand: {
            id: "left_hand",
            label: "Left Hand",
            slots: buildHandSlots("Left"),
            mannequinBones: buildHandBones("lefthand")
        },
        right_hand: {
            id: "right_hand",
            label: "Right Hand",
            slots: buildHandSlots("Right"),
            mannequinBones: buildHandBones("righthand")
        },
        left_leg: {
            id: "left_leg",
            label: "Left Leg",
            slots: ["LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase"],
            mannequinBones: ["thigh_l", "shin_l", "foot_l", "toe_l"]
        },
        right_leg: {
            id: "right_leg",
            label: "Right Leg",
            slots: ["RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"],
            mannequinBones: ["thigh_r", "shin_r", "foot_r", "toe_r"]
        }
    };

    function normalizeRegionIds(regionIds) {
        if (!regionIds) return null;
        var list;
        if (typeof regionIds === "string") {
            list = regionIds.trim() ? [regionIds.trim()] : [];
        } else if (regionIds instanceof Set) {
            list = Array.from(regionIds);
        } else if (Array.isArray(regionIds)) {
            list = regionIds;
        } else {
            return null;
        }
        return list.length > 0 ? list : null;
    }

    function collectRegionField(regionIds, fieldName) {
        var ids = normalizeRegionIds(regionIds);
        if (!ids) return null;
        var result = new Set();
        ids.forEach(function (id) {
            var region = POSE_REGIONS[id];
            if (region && Array.isArray(region[fieldName])) {
                region[fieldName].forEach(function (item) {
                    result.add(item);
                });
            }
        });
        return result;
    }

    function slotsForRegions(regionIds) {
        return collectRegionField(regionIds, "slots");
    }

    function bonesForRegions(regionIds) {
        return collectRegionField(regionIds, "mannequinBones");
    }

    var FAVORITE_POSES_STORAGE_KEY = "poser3d_favorite_poses_v1";

    function readStorageJson(key, fallback) {
        try {
            if (typeof localStorage === "undefined") return fallback;
            var raw = localStorage.getItem(key);
            if (!raw) return fallback;
            return JSON.parse(raw);
        } catch (e) {
            return fallback;
        }
    }

    function writeStorageJson(key, value) {
        try {
            if (typeof localStorage === "undefined") return false;
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (e) {
            return false;
        }
    }

    function getFavoritePoses() {
        var parsed = readStorageJson(FAVORITE_POSES_STORAGE_KEY, []);
        if (!Array.isArray(parsed)) return [];
        var seen = new Set();
        var out = [];
        parsed.forEach(function (item) {
            var name = String(item || "").trim();
            if (name && !seen.has(name)) {
                seen.add(name);
                out.push(name);
            }
        });
        return out;
    }

    function isFavoritePose(name) {
        var target = String(name || "").trim();
        if (!target) return false;
        return getFavoritePoses().indexOf(target) !== -1;
    }

    function toggleFavoritePose(name) {
        var target = String(name || "").trim();
        if (!target) return false;
        var current = getFavoritePoses();
        var idx = current.indexOf(target);
        var nextState;
        if (idx !== -1) {
            current.splice(idx, 1);
            nextState = false;
        } else {
            current.push(target);
            nextState = true;
        }
        writeStorageJson(FAVORITE_POSES_STORAGE_KEY, current);
        return nextState;
    }

    function filterPoses(query, favoritesOnly, customPoseNames) {
        var q = String(query || "").trim().toLowerCase();
        var favOnly = Boolean(favoritesOnly);
        var favSet = new Set(getFavoritePoses());
        var entries = [];

        Object.keys(BUILTIN_POSES).forEach(function (name) {
            var meta = BUILTIN_POSES[name] || {};
            entries.push({
                name: name,
                description: meta.description || "",
                builtin: true,
                favorite: favSet.has(name)
            });
        });

        if (Array.isArray(customPoseNames)) {
            customPoseNames.forEach(function (rawName) {
                var name = String(rawName || "").trim();
                if (!name || Object.prototype.hasOwnProperty.call(BUILTIN_POSES, name)) return;
                entries.push({
                    name: name,
                    description: "Custom pose",
                    builtin: false,
                    favorite: favSet.has(name)
                });
            });
        }

        return entries.filter(function (entry) {
            if (favOnly && !entry.favorite) return false;
            if (!q) return true;
            return (
                entry.name.toLowerCase().indexOf(q) !== -1 ||
                entry.description.toLowerCase().indexOf(q) !== -1
            );
        });
    }

    var HAND_PRESETS = {
        "Open": {
            defaultCurl: [-4, -6, -3],
            spread: { index: 8, middle: 0, ring: -6, pinky: -12 },
            thumbCurl: [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
        },
        "Relaxed": {
            defaultCurl: [5, 8, 4],
            naturalize: 0.22,
            spread: { index: 3, middle: 0, ring: -2, pinky: -4 },
            thumbCurl: [[0, 0, 8], [0, 0, 10], [0, 0, 10]]
        },
        "Spread": {
            defaultCurl: [-6, -8, -4],
            naturalize: 0.05,
            spread: { index: 16, middle: 2, ring: -12, pinky: -22 },
            thumbCurl: [[-10, -18, -8], [0, -6, 0], [0, -4, 0]]
        },
        "Fist": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[38, 10, 27], [3, -12, 22], [0, -8, 15]]
        },
        "Loose Fist": {
            defaultCurl: [52, 68, 42],
            naturalize: 0.24,
            spread: { index: 1, middle: 0, ring: -1, pinky: -2 },
            thumbCurl: [[26, 8, 18], [2, -8, 14], [0, -5, 10]]
        },
        "Cupped": {
            defaultCurl: [34, 42, 24],
            naturalize: 0.14,
            spread: { index: 2, middle: 0, ring: -2, pinky: -3 },
            thumbCurl: [[18, 6, 12], [6, 4, 10], [4, 2, 8]]
        },
        "Claw": {
            defaultCurl: [14, 72, 64],
            naturalize: 0.18,
            spread: { index: 9, middle: 1, ring: -7, pinky: -14 },
            thumbCurl: [[12, -10, 16], [10, -6, 24], [8, -4, 22]]
        },
        "Point": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[38, 10, 27], [3, -12, 22], [0, -8, 15]],
            overrides: { index: [0, 0, 0] },
            naturalizeOverrides: { index: 0 }
        },
        "Peace": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            spread: { index: 12, middle: -8, ring: 0, pinky: 0 },
            thumbCurl: [[36, 14, 28], [8, -10, 24], [4, -6, 16]],
            overrides: { index: [2, 2, 0], middle: [2, 2, 0] },
            naturalizeOverrides: { index: 0, middle: 0 }
        },
        "OK": {
            defaultCurl: [8, 10, 6],
            naturalize: 0.16,
            spread: { index: 2, middle: 4, ring: -4, pinky: -8 },
            thumbCurl: [[28, 16, 22], [18, 10, 24], [14, 6, 22]],
            overrides: { index: [46, 56, 36] },
            naturalizeOverrides: { index: 0.05 }
        },
        "Thumbs Up": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[-19, 43, 12], [-2, -10, 0], [-2, -7, 0]]
        },
        "Rock": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            spread: { index: 10, middle: 0, ring: 0, pinky: -14 },
            thumbCurl: [[32, 12, 24], [6, -10, 20], [2, -6, 14]],
            overrides: { index: [2, 2, 0], pinky: [4, 4, 0] },
            naturalizeOverrides: { index: 0, pinky: 0 }
        },
        "Stop": {
            defaultCurl: [-2, -2, -2],
            naturalize: 0.04,
            spread: { index: 2, middle: 0, ring: -2, pinky: -4 },
            thumbCurl: [[-8, -14, -6], [0, -4, 0], [0, -2, 0]]
        },
        "Snap": {
            defaultCurl: [76, 94, 56],
            naturalize: 0.2,
            thumbCurl: [[24, 14, 18], [14, 8, 18], [10, 4, 14]],
            overrides: { index: [14, 18, 10], middle: [34, 44, 28] },
            naturalizeOverrides: { index: 0.08, middle: 0.08 }
        },
        "Reach": {
            defaultCurl: [12, 16, 10],
            naturalize: 0.14,
            spread: { index: 10, middle: 2, ring: -6, pinky: -12 },
            thumbCurl: [[-6, -12, 4], [4, 0, 6], [2, 0, 4]]
        },
        "Grip": {
            defaultCurl: [60, 78, 48],
            naturalize: 0.16,
            spread: { index: 2, middle: 0, ring: -2, pinky: -4 },
            thumbCurl: [[28, 12, 20], [12, 4, 18], [8, 2, 14]]
        },
        "Handle Grip": {
            defaultCurl: [54, 72, 44],
            naturalize: 0.14,
            spread: { index: 3, middle: 0, ring: -2, pinky: -4 },
            thumbCurl: [[24, 10, 16], [10, 6, 14], [6, 4, 12]]
        },
        "Ball Grip": {
            defaultCurl: [38, 46, 28],
            naturalize: 0.12,
            spread: { index: 10, middle: 2, ring: -6, pinky: -12 },
            thumbCurl: [[18, -8, 14], [12, 4, 14], [8, 2, 12]]
        },
        "Pencil Grip": {
            defaultCurl: [74, 88, 52],
            naturalize: 0.2,
            spread: { index: 3, middle: -2, ring: -3, pinky: -5 },
            thumbCurl: [[26, 14, 20], [14, 8, 18], [10, 4, 14]],
            overrides: { index: [36, 46, 28], middle: [44, 54, 34] },
            naturalizeOverrides: { index: 0.06, middle: 0.08 }
        },
        "Phone Grip": {
            defaultCurl: [44, 54, 32],
            naturalize: 0.12,
            spread: { index: 4, middle: 0, ring: -3, pinky: -6 },
            thumbCurl: [[14, 8, 10], [6, 6, 8], [4, 4, 6]],
            overrides: { index: [26, 32, 18] },
            naturalizeOverrides: { index: 0.08 }
        },
        "Pinch": {
            defaultCurl: [58, 72, 44],
            naturalize: 0.18,
            spread: { index: 3, middle: -2, ring: -4, pinky: -6 },
            thumbCurl: [[28, 16, 22], [18, 10, 22], [14, 6, 20]],
            overrides: { index: [42, 52, 34] },
            naturalizeOverrides: { index: 0.05 }
        }
    };

    var HAND_PRESET_CATEGORIES = {
        "Basics": ["Open", "Relaxed", "Spread", "Fist", "Loose Fist", "Cupped", "Claw"],
        "Gestures": ["Point", "Peace", "OK", "Thumbs Up", "Rock", "Stop", "Snap", "Reach"],
        "Object Grips": ["Grip", "Handle Grip", "Ball Grip", "Pencil Grip", "Phone Grip", "Pinch"]
    };

    var HAND_SCHEMA = "poser3d-hand/v1";
    var CUSTOM_HANDS_STORAGE_KEY = "poser3d_custom_hands_v1";

    function cloneHandData(data) {
        try {
            return JSON.parse(JSON.stringify(data));
        } catch (e) {
            return null;
        }
    }

    function listCustomHands() {
        var raw = readStorageJson(CUSTOM_HANDS_STORAGE_KEY, {});
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        return raw;
    }

    function saveCustomHand(name, handData) {
        var cleanName = String(name || "").trim();
        if (!cleanName) return { ok: false, error: "Hand preset name is required." };
        if (!handData || typeof handData !== "object" || Array.isArray(handData)) {
            return { ok: false, error: "Hand preset data must be an object." };
        }
        var cloned = cloneHandData(handData);
        if (!cloned) return { ok: false, error: "Hand preset data is not serializable." };
        var map = listCustomHands();
        map[cleanName] = cloned;
        if (!writeStorageJson(CUSTOM_HANDS_STORAGE_KEY, map)) {
            return { ok: false, error: "Could not persist custom hand preset." };
        }
        return { ok: true, name: cleanName, preset: cloned };
    }

    function deleteCustomHand(name) {
        var cleanName = String(name || "").trim();
        if (!cleanName) return false;
        var map = listCustomHands();
        if (!Object.prototype.hasOwnProperty.call(map, cleanName)) return false;
        delete map[cleanName];
        writeStorageJson(CUSTOM_HANDS_STORAGE_KEY, map);
        return true;
    }

    function exportHandJSON(name, side, handData) {
        var cleanName = String(name || "Custom Hand").trim() || "Custom Hand";
        var cleanSide = side === "left" || side === "right" ? side : "both";
        return {
            schema: HAND_SCHEMA,
            name: cleanName,
            side: cleanSide,
            exported_at: new Date().toISOString(),
            preset: cloneHandData(handData) || {}
        };
    }

    function parseHandJSON(payload) {
        var obj = payload;
        if (typeof payload === "string") {
            try {
                obj = JSON.parse(payload);
            } catch (e) {
                return { ok: false, error: "Invalid JSON syntax." };
            }
        }
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
            return { ok: false, error: "Hand payload must be a JSON object." };
        }
        if (obj.schema !== HAND_SCHEMA) {
            return { ok: false, error: "Unsupported hand schema: expected " + HAND_SCHEMA + "." };
        }
        if (!obj.preset || typeof obj.preset !== "object" || Array.isArray(obj.preset)) {
            return { ok: false, error: "Missing or invalid 'preset' object." };
        }
        var cleanName = String(obj.name || "Imported Hand").trim() || "Imported Hand";
        var cleanSide = obj.side === "left" || obj.side === "right" ? obj.side : "both";
        return {
            ok: true,
            schema: HAND_SCHEMA,
            name: cleanName,
            side: cleanSide,
            preset: cloneHandData(obj.preset)
        };
    }

    window.Poser3DPosePresets = {
        BUILTIN_POSES: BUILTIN_POSES,
        POSE_REGIONS: POSE_REGIONS,
        HAND_PRESETS: HAND_PRESETS,
        HAND_PRESET_CATEGORIES: HAND_PRESET_CATEGORIES,
        HAND_SCHEMA: HAND_SCHEMA,
        slotsForRegions: slotsForRegions,
        bonesForRegions: bonesForRegions,
        getFavoritePoses: getFavoritePoses,
        toggleFavoritePose: toggleFavoritePose,
        isFavoritePose: isFavoritePose,
        filterPoses: filterPoses,
        listCustomHands: listCustomHands,
        saveCustomHand: saveCustomHand,
        deleteCustomHand: deleteCustomHand,
        exportHandJSON: exportHandJSON,
        parseHandJSON: parseHandJSON
    };
})();
