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
        "Fist": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[38, 10, 27], [3, -12, 22], [0, -8, 15]]
        },
        "Point": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[38, 10, 27], [3, -12, 22], [0, -8, 15]],
            overrides: { index: [0, 0, 0] },
            naturalizeOverrides: { index: 0 }
        },
        "Thumbs Up": {
            defaultCurl: [80, 100, 60],
            naturalize: 0.25,
            thumbCurl: [[-19, 43, 12], [-2, -10, 0], [-2, -7, 0]]
        }
    };

    window.Poser3DPosePresets = {
        BUILTIN_POSES: BUILTIN_POSES,
        HAND_PRESETS: HAND_PRESETS
    };
})();
