// Assisted non-humanoid rig templates. Template slots use the NR prefix so
// generated creature/mechanical chains stay outside the canonical humanoid rig.
(function () {
    "use strict";

    function clamp01(value) {
        return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    }

    function collectMetrics(root) {
        const bounds = {
            minX: Infinity, maxX: -Infinity,
            minY: Infinity, maxY: -Infinity,
            minZ: Infinity, maxZ: -Infinity
        };
        const vertex = new THREE.Vector3();
        const rootInverse = new THREE.Matrix4();
        root.updateMatrixWorld(true);
        rootInverse.copy(root.matrixWorld).invert();
        root.traverse((object) => {
            if (!object.isMesh || object.isSkinnedMesh || object.userData?.poser3dEnvironment) return;
            const position = object.geometry?.getAttribute?.("position");
            if (!position) return;
            const localMatrix = new THREE.Matrix4().multiplyMatrices(rootInverse, object.matrixWorld);
            for (let index = 0; index < position.count; index += 1) {
                vertex.fromBufferAttribute(position, index).applyMatrix4(localMatrix);
                bounds.minX = Math.min(bounds.minX, vertex.x);
                bounds.maxX = Math.max(bounds.maxX, vertex.x);
                bounds.minY = Math.min(bounds.minY, vertex.y);
                bounds.maxY = Math.max(bounds.maxY, vertex.y);
                bounds.minZ = Math.min(bounds.minZ, vertex.z);
                bounds.maxZ = Math.max(bounds.maxZ, vertex.z);
            }
        });
        if (!Number.isFinite(bounds.minX)) {
            bounds.minX = bounds.maxX = bounds.minY = bounds.maxY = bounds.minZ = bounds.maxZ = 0;
        }
        return {
            bounds,
            width: Math.max(1e-8, bounds.maxX - bounds.minX),
            height: Math.max(1e-8, bounds.maxY - bounds.minY),
            depth: Math.max(1e-8, bounds.maxZ - bounds.minZ)
        };
    }

    function axisData(metrics) {
        const xLong = metrics.width >= metrics.depth;
        return {
            longAxis: xLong ? "x" : "z",
            lateralAxis: xLong ? "z" : "x",
            long: xLong ? metrics.width : metrics.depth,
            lateral: xLong ? metrics.depth : metrics.width,
            centerLong: xLong ? (metrics.bounds.minX + metrics.bounds.maxX) * 0.5 : (metrics.bounds.minZ + metrics.bounds.maxZ) * 0.5,
            centerLateral: xLong ? (metrics.bounds.minZ + metrics.bounds.maxZ) * 0.5 : (metrics.bounds.minX + metrics.bounds.maxX) * 0.5,
            centerX: (metrics.bounds.minX + metrics.bounds.maxX) * 0.5,
            centerZ: (metrics.bounds.minZ + metrics.bounds.maxZ) * 0.5,
            centerY: (metrics.bounds.minY + metrics.bounds.maxY) * 0.5
        };
    }

    function pointOnAxes(metrics, along, lateral, y) {
        const axes = axisData(metrics);
        const point = [0, y, 0];
        if (axes.longAxis === "x") {
            point[0] = axes.centerLong + along;
            point[2] = axes.centerLateral + lateral;
        } else {
            point[2] = axes.centerLong + along;
            point[0] = axes.centerLateral + lateral;
        }
        return point;
    }

    function finishTemplate(metrics, templateId, joints, parent, boneSlots, confidence, notes = []) {
        const jointMap = {};
        boneSlots.forEach((slot) => {
            jointMap[slot] = {
                position: joints[slot],
                confidence,
                estimated: true
            };
        });
        const height = Math.max(metrics.height, metrics.width, metrics.depth);
        return {
            schema: "poser3d-autorig-freeform/v1",
            rig_type: "nonhumanoid",
            template_id: templateId,
            corrective_profile: "generic",
            joints: jointMap,
            parent,
            bone_slots: boneSlots.slice(),
            normalization: {
                height,
                center: [
                    (metrics.bounds.minX + metrics.bounds.maxX) * 0.5,
                    (metrics.bounds.minY + metrics.bounds.maxY) * 0.5,
                    (metrics.bounds.minZ + metrics.bounds.maxZ) * 0.5
                ]
            },
            confidence,
            complete: true,
            warnings: notes
        };
    }

    function chainSlots(prefix, count) {
        const slots = [`${prefix}Root`];
        for (let index = 1; index < count; index += 1) slots.push(`${prefix}${index}`);
        return slots;
    }

    function buildSerpent(metrics, count = 8) {
        const jointCount = Math.max(3, Math.min(24, Math.round(count) || 8));
        const axes = axisData(metrics);
        const slots = chainSlots("NRChain", jointCount);
        const joints = {};
        const parent = {};
        const vertical = metrics.height > axes.long * 1.6;
        for (let index = 0; index < jointCount; index += 1) {
            const t = jointCount === 1 ? 0 : index / (jointCount - 1);
            if (vertical) {
                joints[slots[index]] = [
                    axes.centerX,
                    metrics.bounds.minY + metrics.height * (0.08 + t * 0.84),
                    axes.centerZ
                ];
            } else {
                joints[slots[index]] = pointOnAxes(
                    metrics,
                    (t - 0.5) * axes.long * 0.86,
                    0,
                    metrics.bounds.minY + metrics.height * 0.5
                );
            }
            if (index) parent[slots[index]] = slots[index - 1];
        }
        return finishTemplate(metrics, "serpent", joints, parent, slots, 0.78,
            ["Assisted serpent/tentacle chain: drag joints onto the creature centerline before binding."]);
    }

    function buildHinge(metrics, count = 4) {
        const jointCount = Math.max(2, Math.min(12, Math.round(count) || 4));
        const axes = axisData(metrics);
        const slots = [`NRHingeBase`];
        for (let index = 1; index < jointCount; index += 1) slots.push(`NRHinge${index}`);
        const joints = {};
        const parent = {};
        const vertical = metrics.height >= axes.long;
        for (let index = 0; index < jointCount; index += 1) {
            const t = jointCount === 1 ? 0 : index / (jointCount - 1);
            joints[slots[index]] = vertical ? [
                axes.centerX,
                metrics.bounds.minY + metrics.height * (0.08 + t * 0.84),
                axes.centerZ
            ] : pointOnAxes(metrics, (t - 0.5) * axes.long * 0.84, 0, axes.centerY);
            if (index) parent[slots[index]] = slots[index - 1];
        }
        return finishTemplate(metrics, "hinge", joints, parent, slots, 0.68,
            ["Assisted mechanical hinge chain: place each joint at a real pivot before binding."]);
    }

    function buildQuadruped(metrics) {
        const axes = axisData(metrics);
        const long = axes.long;
        const lateral = axes.lateral;
        const minY = metrics.bounds.minY;
        const height = metrics.height;
        const joints = {};
        const parent = {};
        function point(name, along, side, y) {
            joints[name] = pointOnAxes(metrics, along, side, y);
        }
        const bodyY = minY + height * 0.58;
        point("NRRoot", -long * 0.31, 0, bodyY);
        point("NRSpine1", -long * 0.10, 0, bodyY + height * 0.03);
        point("NRSpine2", long * 0.15, 0, bodyY + height * 0.04);
        point("NRNeck", long * 0.34, 0, bodyY + height * 0.10);
        point("NRHead", long * 0.47, 0, bodyY + height * 0.16);
        parent.NRSpine1 = "NRRoot";
        parent.NRSpine2 = "NRSpine1";
        parent.NRNeck = "NRSpine2";
        parent.NRHead = "NRNeck";
        const slots = ["NRRoot", "NRSpine1", "NRSpine2", "NRNeck", "NRHead"];
        [
            ["FrontLeft", long * 0.24, -lateral * 0.28],
            ["FrontRight", long * 0.24, lateral * 0.28],
            ["BackLeft", -long * 0.25, -lateral * 0.28],
            ["BackRight", -long * 0.25, lateral * 0.28]
        ].forEach(([label, along, side]) => {
            const upper = `NR${label}UpperLeg`;
            const lower = `NR${label}LowerLeg`;
            const foot = `NR${label}Foot`;
            point(upper, along, side, minY + height * 0.52);
            point(lower, along, side, minY + height * 0.28);
            point(foot, along + long * 0.018, side, minY + height * 0.06);
            parent[upper] = along > 0 ? "NRSpine2" : "NRRoot";
            parent[lower] = upper;
            parent[foot] = lower;
            slots.push(upper, lower, foot);
        });
        return finishTemplate(metrics, "quadruped", joints, parent, slots, 0.72,
            ["Assisted quadruped template: correct the spine, neck, and all leg joints before binding."]);
    }

    function buildWinged(metrics) {
        const height = metrics.height;
        const minY = metrics.bounds.minY;
        const centerX = (metrics.bounds.minX + metrics.bounds.maxX) * 0.5;
        const centerZ = (metrics.bounds.minZ + metrics.bounds.maxZ) * 0.5;
        const spanAxis = metrics.width >= metrics.depth ? "x" : "z";
        const span = Math.max(metrics.width, metrics.depth);
        const joints = {};
        const parent = {};
        function point(name, spanOffset, y, bodyOffset = 0) {
            const point = [centerX, y, centerZ];
            if (spanAxis === "x") {
                point[0] += spanOffset;
                point[2] += bodyOffset;
            } else {
                point[2] += spanOffset;
                point[0] += bodyOffset;
            }
            joints[name] = point;
        }
        point("NRRoot", 0, minY + height * 0.35);
        point("NRSpine1", 0, minY + height * 0.52);
        point("NRNeck", 0, minY + height * 0.68);
        point("NRHead", 0, minY + height * 0.82);
        parent.NRSpine1 = "NRRoot";
        parent.NRNeck = "NRSpine1";
        parent.NRHead = "NRNeck";
        const slots = ["NRRoot", "NRSpine1", "NRNeck", "NRHead"];
        ["Left", "Right"].forEach((sideName) => {
            const sign = sideName === "Left" ? -1 : 1;
            const root = `NR${sideName}WingRoot`;
            const mid = `NR${sideName}WingMid`;
            const tip = `NR${sideName}WingTip`;
            point(root, sign * span * 0.10, minY + height * 0.62);
            point(mid, sign * span * 0.32, minY + height * 0.64);
            point(tip, sign * span * 0.48, minY + height * 0.56);
            parent[root] = "NRSpine1";
            parent[mid] = root;
            parent[tip] = mid;
            slots.push(root, mid, tip);
        });
        return finishTemplate(metrics, "winged", joints, parent, slots, 0.64,
            ["Assisted winged-creature template: wing joints are approximate until corrected onto the wing bones."]);
    }

    function build(item, templateId, options = {}) {
        if (!item?.root) return null;
        const metrics = collectMetrics(item.root);
        if (templateId === "serpent") return buildSerpent(metrics, options.jointCount);
        if (templateId === "quadruped") return buildQuadruped(metrics);
        if (templateId === "winged") return buildWinged(metrics);
        if (templateId === "hinge") return buildHinge(metrics, options.jointCount);
        return null;
    }

    function infer(item) {
        const analysis = item?.assetReport?.autorig_analysis || window.Poser3DAutoRigAnalysis?.inspect?.(item?.root, { boneMap: item?.boneMap || {} });
        if (!item?.root || !analysis || analysis.rig_state === "unrigged_humanoid_candidate") return null;
        const metrics = collectMetrics(item.root);
        const axes = axisData(metrics);
        const horizontalLongRatio = axes.long / Math.max(axes.lateral, 1e-8);
        const heightRatio = metrics.height / Math.max(axes.long, 1e-8);
        const symmetry = Number(analysis.symmetry_score) || 0;
        const serpent = clamp01((horizontalLongRatio - 1.8) / 1.8) * clamp01((0.62 - heightRatio) / 0.42);
        const quadruped = clamp01((horizontalLongRatio - 1.15) / 1.2) * clamp01((heightRatio - 0.18) / 0.22) * clamp01((0.95 - heightRatio) / 0.45) * (0.45 + symmetry * 0.55);
        const hinge = analysis.rig_state === "static_prop" ? clamp01((Math.max(horizontalLongRatio, heightRatio) - 1.25) / 1.4) * 0.62 : 0;
        const candidates = [
            { template: "quadruped", confidence: quadruped, reason: " elongated symmetric body with leg-like vertical extent" },
            { template: "serpent", confidence: serpent, reason: "long narrow centerline" },
            { template: "hinge", confidence: hinge, reason: "elongated static object" }
        ].sort((a, b) => b.confidence - a.confidence);
        const best = candidates[0];
        if (!best || best.confidence < 0.42) return null;
        return {
            template: best.template,
            confidence: +best.confidence.toFixed(3),
            reason: best.reason.trim()
        };
    }

    window.Poser3DAutoRigTemplates = {
        build,
        infer,
        collectMetrics
    };
})();
