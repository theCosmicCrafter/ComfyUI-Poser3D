// Humanoid skeleton estimation for unrigged static meshes. Produces preview-only
// canonical joint positions; no bones, skin weights, pose state, or mesh mutation.
(function () {
    "use strict";

    const BODY_SLOTS = window.Poser3DHumanoidRig?.CORE_SLOTS || [
        "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
        "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
        "RightShoulder", "RightArm", "RightForeArm", "RightHand",
        "LeftUpLeg", "LeftLeg", "LeftFoot",
        "RightUpLeg", "RightLeg", "RightFoot", "LeftToeBase", "RightToeBase"
    ];

    const PARENT = {
        Hips: null,
        Spine: "Hips",
        Spine1: "Spine",
        Spine2: "Spine1",
        Neck: "Spine2",
        Head: "Neck",
        LeftShoulder: "Spine2",
        LeftArm: "LeftShoulder",
        LeftForeArm: "LeftArm",
        LeftHand: "LeftForeArm",
        RightShoulder: "Spine2",
        RightArm: "RightShoulder",
        RightForeArm: "RightArm",
        RightHand: "RightForeArm",
        LeftUpLeg: "Hips",
        LeftLeg: "LeftUpLeg",
        LeftFoot: "LeftLeg",
        LeftToeBase: "LeftFoot",
        RightUpLeg: "Hips",
        RightLeg: "RightUpLeg",
        RightFoot: "RightLeg",
        RightToeBase: "RightFoot"
    };

    function clamp01(value) {
        return Math.max(0, Math.min(1, value));
    }

    function median(values, fallback = 0) {
        if (!values.length) return fallback;
        const sorted = values.slice().sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) * 0.5;
    }

    function minValue(values, fallback = Infinity) {
        if (!values.length) return fallback;
        let out = Infinity;
        values.forEach((value) => { out = Math.min(out, value); });
        return out;
    }

    function maxValue(values, fallback = -Infinity) {
        if (!values.length) return fallback;
        let out = -Infinity;
        values.forEach((value) => { out = Math.max(out, value); });
        return out;
    }

    function meanVector(points, fallback) {
        if (!points.length) return fallback.clone();
        const out = new THREE.Vector3();
        points.forEach((point) => out.add(point));
        return out.multiplyScalar(1 / points.length);
    }

    function collectSamples(root) {
        const points = [];
        const vertex = new THREE.Vector3();
        const triA = new THREE.Vector3();
        const triB = new THREE.Vector3();
        const triC = new THREE.Vector3();
        const sample = new THREE.Vector3();
        root.updateMatrixWorld(true);
        const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
        const bounds = new THREE.Box3();
        root.traverse((object) => {
            if (object.userData?.poser3dEnvironment || object.userData?.poser3dAutoRigPreview) return;
            if (!object.isMesh || object.isSkinnedMesh) return;
            const position = object.geometry?.getAttribute?.("position");
            if (!position) return;
            const localMatrix = new THREE.Matrix4().multiplyMatrices(rootInverse, object.matrixWorld);
            const readVertex = (index, target) => target.fromBufferAttribute(position, index).applyMatrix4(localMatrix);
            const stride = Math.max(1, Math.ceil(position.count / 2500));
            for (let index = 0; index < position.count; index += stride) {
                readVertex(index, vertex);
                points.push(vertex.clone());
                bounds.expandByPoint(vertex);
            }

            const indexAttribute = object.geometry.index;
            const triangleCount = Math.floor((indexAttribute ? indexAttribute.count : position.count) / 3);
            const triangleStride = Math.max(1, Math.ceil(triangleCount / 625));
            for (let triangle = 0; triangle < triangleCount; triangle += triangleStride) {
                const offset = triangle * 3;
                const indexA = indexAttribute ? indexAttribute.getX(offset) : offset;
                const indexB = indexAttribute ? indexAttribute.getX(offset + 1) : offset + 1;
                const indexC = indexAttribute ? indexAttribute.getX(offset + 2) : offset + 2;
                readVertex(indexA, triA);
                readVertex(indexB, triB);
                readVertex(indexC, triC);
                sample.copy(triA).add(triB).add(triC).multiplyScalar(1 / 3);
                points.push(sample.clone());
                sample.copy(triA).add(triB).multiplyScalar(0.5);
                points.push(sample.clone());
                sample.copy(triB).add(triC).multiplyScalar(0.5);
                points.push(sample.clone());
                sample.copy(triC).add(triA).multiplyScalar(0.5);
                points.push(sample.clone());
            }
        });
        return { points, bounds };
    }

    function horizontalYaw(points, centerX, centerZ) {
        let count = 0;
        let meanX = 0;
        let meanZ = 0;
        points.forEach((point) => {
            meanX += point.x - centerX;
            meanZ += point.z - centerZ;
            count += 1;
        });
        if (!count) return 0;
        meanX /= count;
        meanZ /= count;
        let xx = 0;
        let zz = 0;
        let xz = 0;
        points.forEach((point) => {
            const x = point.x - centerX - meanX;
            const z = point.z - centerZ - meanZ;
            xx += x * x;
            zz += z * z;
            xz += x * z;
        });
        return 0.5 * Math.atan2(2 * xz, xx - zz);
    }

    function estimate(root, options = {}) {
        if (!root?.traverse) return null;
        const { points: sourcePoints, bounds } = collectSamples(root);
        if (sourcePoints.length < 40 || bounds.isEmpty()) return null;

        const size = bounds.getSize(new THREE.Vector3());
        const height = Math.max(1e-8, size.y);
        const centerX = (bounds.min.x + bounds.max.x) * 0.5;
        const centerZ = (bounds.min.z + bounds.max.z) * 0.5;
        const baseYaw = horizontalYaw(sourcePoints, centerX, centerZ);
        const yawSteps = ((Number(options.yawSteps) || 0) % 4 + 4) % 4;
        const yaw = baseYaw + yawSteps * Math.PI * 0.5;
        const cos = Math.cos(yaw);
        const sin = Math.sin(yaw);
        const forwardSign = options.forwardSign === -1 ? -1 : 1;
        const mirror = (options.mirrorX ? -1 : 1) * forwardSign;

        const points = sourcePoints.map((point) => {
            const dx = point.x - centerX;
            const dz = point.z - centerZ;
            return new THREE.Vector3(
                mirror * (cos * dx + sin * dz),
                point.y,
                forwardSign * (-sin * dx + cos * dz)
            );
        });

        let minY = Infinity;
        let maxY = -Infinity;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        points.forEach((point) => {
            minY = Math.min(minY, point.y);
            maxY = Math.max(maxY, point.y);
            minX = Math.min(minX, point.x);
            maxX = Math.max(maxX, point.x);
            minZ = Math.min(minZ, point.z);
            maxZ = Math.max(maxZ, point.z);
        });
        const orientedHeight = Math.max(1e-8, maxY - minY);
        const orientedWidth = Math.max(1e-8, maxX - minX);
        const orientedDepth = Math.max(1e-8, maxZ - minZ);
        const yAt = (fraction) => minY + orientedHeight * fraction;
        const zCenter = median(points.map((point) => point.z), 0);

        function inBand(from, to) {
            const low = yAt(from);
            const high = yAt(to);
            return points.filter((point) => point.y >= low && point.y <= high);
        }

        const lower = inBand(0.05, 0.28);
        const leftLower = lower.filter((point) => point.x > orientedWidth * 0.018);
        const rightLower = lower.filter((point) => point.x < -orientedWidth * 0.018);
        const defaultLegX = orientedWidth * 0.105;
        const leftLegX = median(leftLower.map((point) => point.x), defaultLegX);
        const rightLegX = median(rightLower.map((point) => point.x), -defaultLegX);
        const footLevel = inBand(0.0, 0.13);
        const leftFootLevel = footLevel.filter((point) => point.x > 0);
        const rightFootLevel = footLevel.filter((point) => point.x < 0);
        const leftAnkleX = median(leftFootLevel.map((point) => point.x), leftLegX);
        const rightAnkleX = median(rightFootLevel.map((point) => point.x), rightLegX);
        const legEvidence = Math.min(leftLower.length, rightLower.length) / Math.max(1, Math.max(leftLower.length, rightLower.length));
        const legCountScore = clamp01(Math.min(leftLower.length, rightLower.length) / 35);
        const legConfidence = clamp01(legEvidence * 0.55 + legCountScore * 0.45);
        const legColumnBinWidth = Math.max(orientedHeight * 0.022, 1e-6);
        const legColumnKey = (x, z) => `${Math.round(x / legColumnBinWidth)}|${Math.round(z / legColumnBinWidth)}`;

        function legColumnMask(sign) {
            const rowsByBin = new Map();
            const floorBins = new Set();
            const lowCutoff = yAt(0.55);
            const floorCutoff = yAt(0.14);
            points.forEach((point) => {
                if (point.y > lowCutoff || Math.sign(point.x || sign) !== sign) return;
                const key = legColumnKey(point.x, point.z);
                if (!rowsByBin.has(key)) rowsByBin.set(key, new Set());
                rowsByBin.get(key).add(Math.floor(((point.y - minY) / orientedHeight) * 28));
                if (point.y <= floorCutoff) floorBins.add(key);
            });
            const rowsTouch = (a, b) => {
                for (const row of a) {
                    if (b.has(row) || b.has(row - 1) || b.has(row + 1)) return true;
                }
                return false;
            };
            const connected = new Set(floorBins);
            const queue = [...floorBins];
            while (queue.length) {
                const key = queue.shift();
                const [binX, binZ] = key.split("|").map(Number);
                const rows = rowsByBin.get(key);
                for (let xOffset = -1; xOffset <= 1; xOffset += 1) {
                    for (let zOffset = -1; zOffset <= 1; zOffset += 1) {
                        if (!xOffset && !zOffset) continue;
                        const neighborKey = `${binX + xOffset}|${binZ + zOffset}`;
                        if (connected.has(neighborKey)) continue;
                        const neighborRows = rowsByBin.get(neighborKey);
                        if (!neighborRows || !rowsTouch(rows, neighborRows)) continue;
                        connected.add(neighborKey);
                        queue.push(neighborKey);
                    }
                }
            }

            const mask = new Set();
            connected.forEach((key) => {
                const [binX, binZ] = key.split("|").map(Number);
                for (let xOffset = -1; xOffset <= 1; xOffset += 1) {
                    for (let zOffset = -1; zOffset <= 1; zOffset += 1) {
                        mask.add(`${binX + xOffset}|${binZ + zOffset}`);
                    }
                }
            });
            return mask;
        }

        const leftLegColumnMask = legColumnMask(1);
        const rightLegColumnMask = legColumnMask(-1);

        function sideFoot(legX, otherLegX) {
            const reach = orientedHeight * 0.10;
            const footBand = inBand(0.0, 0.13).filter((point) => {
                const distance = Math.abs(point.x - legX);
                return distance <= reach && distance <= Math.abs(point.x - otherLegX);
            });
            if (!footBand.length) {
                return {
                    z: zCenter,
                    front: zCenter + orientedDepth * 0.18
                };
            }
            const zs = footBand.map((point) => point.z);
            const back = minValue(zs, 0);
            const frontEdge = maxValue(zs, 0);
            const length = frontEdge - back;
            if (length < orientedDepth * 0.025) {
                return {
                    z: zCenter,
                    front: zCenter + orientedDepth * 0.18
                };
            }
            return {
                z: back + length * 0.38,
                front: back + length * 0.82
            };
        }

        const leftFootInfo = sideFoot(leftAnkleX, rightAnkleX);
        const rightFootInfo = sideFoot(rightAnkleX, leftAnkleX);
        const hipY = yAt(0.515);
        const ankleY = yAt(0.065);
        const kneeY = yAt(0.285);
        const toeY = yAt(0.025);
        const upperWidths = [];
        for (let bin = 0; bin < 8; bin += 1) {
            const from = 0.64 + bin * 0.025;
            const band = inBand(from, from + 0.025);
            if (band.length < 5) continue;
            const central = band.filter((point) => Math.abs(point.x) < orientedHeight * 0.13);
            const widthPoints = central.length >= 5 ? central : band;
            const xs = widthPoints.map((point) => point.x);
            upperWidths.push(maxValue(xs, 0) - minValue(xs, 0));
        }
        upperWidths.sort((a, b) => a - b);
        const narrowUpperWidth = upperWidths.length ? upperWidths[Math.floor(upperWidths.length * 0.25)] : orientedWidth * 0.24;
        const torsoHalfWidth = Math.max(orientedWidth * 0.05, Math.min(orientedWidth * 0.25, narrowUpperWidth * 0.5));
        const shoulderY = yAt(0.805);
        const armRootY = yAt(0.775);

        function armChain(sideName, sign) {
            const upperLow = yAt(0.30);
            const upperHigh = yAt(0.86);
            const legColumns = sign > 0 ? leftLegColumnMask : rightLegColumnMask;
            const isLegColumn = (point) => legColumns.has(legColumnKey(point.x, point.z));
            const allLateral = points.filter((point) =>
                point.y >= upperLow && point.y <= upperHigh &&
                sign * point.x > torsoHalfWidth * 1.12
            );
            const lateral = allLateral.filter((point) => !isLegColumn(point));
            const count = lateral.length;
            const shoulder = new THREE.Vector3(sign * torsoHalfWidth * 0.72, shoulderY, zCenter);
            const rootPosition = new THREE.Vector3(sign * torsoHalfWidth, armRootY, zCenter);
            const distanceFromRoot = (point) => Math.hypot(point.x - rootPosition.x, point.y - rootPosition.y);
            const shoulderBand = lateral.filter((point) => point.y > armRootY - orientedHeight * 0.08);
            const shoulderReach = shoulderBand.length
                ? maxValue(shoulderBand.map((point) => Math.abs(point.x) - torsoHalfWidth), 0)
                : 0;
            const horizontalArm = shoulderReach > orientedHeight * 0.22;
            const rankingPool = horizontalArm
                ? lateral.filter((point) => point.y > armRootY - orientedHeight * 0.16)
                : lateral;
            const distances = rankingPool.map(distanceFromRoot);
            let maximumDistance = maxValue(distances, 0);
            const distalTolerance = orientedHeight * 0.045;
            let usedLowContinuation = false;
            let ambiguousLowEvidence = false;
            if (horizontalArm && rankingPool.length) {
                const upperOuterX = maxValue(rankingPool.map((point) => sign * point.x), 0);
                const lowContinuation = lateral.filter((point) =>
                    point.y <= armRootY - orientedHeight * 0.16 &&
                    sign * point.x > upperOuterX - orientedHeight * 0.09
                );
                const lowDistances = lowContinuation.map(distanceFromRoot);
                const lowMaximumDistance = maxValue(lowDistances, 0);
                if (lowContinuation.length >= 3 && lowMaximumDistance > maximumDistance + orientedHeight * 0.025) {
                    maximumDistance = lowMaximumDistance;
                    usedLowContinuation = true;
                } else {
                    ambiguousLowEvidence = lowContinuation.some((point) =>
                        distanceFromRoot(point) > maximumDistance + orientedHeight * 0.025
                    );
                }
            }
            const distalAll = allLateral.filter((point) =>
                (!horizontalArm || usedLowContinuation || point.y > armRootY - orientedHeight * 0.20) &&
                maximumDistance - distanceFromRoot(point) <= distalTolerance);
            const distalClean = distalAll.filter((point) => !isLegColumn(point));
            const canUseOccludedDistal = count >= 8 && distalClean.length >= 2;
            const distalEvidence = distalClean.length >= 4 || !canUseOccludedDistal ? distalClean : distalAll;
            const overlapRatio = distalAll.length ? (distalAll.length - distalClean.length) / distalAll.length : 0;
            let wrist;
            let distalUsed = false;
            if (count >= 8 && distalEvidence.length >= 3) {
                wrist = meanVector(distalEvidence, new THREE.Vector3(sign * orientedWidth * 0.31, yAt(0.48), zCenter));
                wrist.z = median(distalEvidence.map((point) => point.z), wrist.z);
                distalUsed = true;
            } else {
                wrist = new THREE.Vector3(sign * orientedWidth * 0.19, yAt(0.39), zCenter);
            }
            // Distal evidence is fingertip-like, while the canonical Hand slot is the wrist.
            const fingertip = wrist.clone();
            const handDirection = fingertip.clone().sub(rootPosition);
            const armLength = Math.max(handDirection.length(), 1e-8);
            handDirection.normalize();
            const handLength = Math.min(orientedHeight * 0.068, Math.max(orientedHeight * 0.028, armLength * 0.20));
            wrist = fingertip.clone().addScaledVector(handDirection, -handLength);
            const elbow = new THREE.Vector3().lerpVectors(rootPosition, wrist, 0.52);
            elbow.x += sign * orientedWidth * 0.012;
            let confidence = clamp01(count / 42);
            if (!distalUsed) confidence = Math.min(confidence, 0.25);
            if (distalUsed && (overlapRatio > 0.25 || ambiguousLowEvidence)) confidence = Math.min(confidence, 0.30);
            return {
                confidence,
                fingertip,
                handLength,
                slots: {
                    [`${sideName}Shoulder`]: shoulder,
                    [`${sideName}Arm`]: rootPosition,
                    [`${sideName}ForeArm`]: elbow,
                    [`${sideName}Hand`]: wrist
                }
            };
        }

        const leftArm = armChain("Left", 1);
        const rightArm = armChain("Right", -1);

        function detectFingerChains(sideName, arm) {
            const hand = arm.slots[`${sideName}Hand`];
            const tip = arm.fingertip;
            const handLength = Math.max(arm.handLength || orientedHeight * 0.06, orientedHeight * 0.025);
            const axis = tip.clone().sub(hand);
            const axisLength = axis.length();
            const status = {
                state: "mitten",
                separated_count: 0,
                confidence: 0,
                reason: "insufficient_separation"
            };
            if (axisLength < handLength * 0.55) {
                status.reason = "hand_direction_ambiguous";
                return { joints: {}, status };
            }
            axis.normalize();
            const reference = Math.abs(axis.z) < 0.82 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
            const across = new THREE.Vector3().crossVectors(axis, reference);
            if (across.lengthSq() < 1e-8) across.set(1, 0, 0);
            across.normalize();
            const secondary = new THREE.Vector3().crossVectors(axis, across).normalize();
            const handPoints = [];
            points.forEach((point) => {
                const relative = point.clone().sub(hand);
                const along = relative.dot(axis) / handLength;
                if (along < 0.16 || along > 1.75) return;
                const spread = relative.dot(across);
                const vertical = relative.dot(secondary);
                const radial = Math.hypot(spread, vertical);
                if (radial > handLength * 1.15) return;
                handPoints.push({ point, along, spread, vertical });
            });
            if (handPoints.length < 14) {
                status.reason = "sparse_hand_geometry";
                return { joints: {}, status };
            }

            let meanSpread = 0;
            let meanVertical = 0;
            handPoints.forEach((sample) => {
                meanSpread += sample.spread;
                meanVertical += sample.vertical;
            });
            meanSpread /= handPoints.length;
            meanVertical /= handPoints.length;
            let xx = 0;
            let xy = 0;
            let yy = 0;
            handPoints.forEach((sample) => {
                const x = sample.spread - meanSpread;
                const y = sample.vertical - meanVertical;
                xx += x * x;
                xy += x * y;
                yy += y * y;
            });
            const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
            const spreadAxis = across.clone().multiplyScalar(Math.cos(angle)).addScaledVector(secondary, Math.sin(angle)).normalize();
            const orthAxis = across.clone().multiplyScalar(-Math.sin(angle)).addScaledVector(secondary, Math.cos(angle)).normalize();
            const distal = handPoints.filter((sample) => sample.along > 0.42).map((sample) => ({
                ...sample,
                projection: sample.point.clone().sub(hand).dot(spreadAxis),
                orthogonal: sample.point.clone().sub(hand).dot(orthAxis)
            }));
            if (distal.length < 8) {
                status.reason = "sparse_fingertip_geometry";
                return { joints: {}, status };
            }
            const projections = distal.map((sample) => sample.projection);
            const minProjection = Math.min(...projections);
            const maxProjection = Math.max(...projections);
            const span = maxProjection - minProjection;
            if (span < handLength * 0.42) {
                status.reason = "fused_or_mitten_hand";
                return { joints: {}, status };
            }
            const binSize = Math.max(handLength * 0.07, span / 28, 1e-6);
            const binCount = Math.ceil(span / binSize) + 1;
            const bins = Array.from({ length: binCount }, () => []);
            distal.forEach((sample) => {
                const bin = Math.min(binCount - 1, Math.max(0, Math.floor((sample.projection - minProjection) / binSize)));
                bins[bin].push(sample);
            });
            const groups = [];
            let current = [];
            let emptyRun = 0;
            bins.forEach((bin) => {
                if (bin.length) {
                    current.push(...bin);
                    emptyRun = 0;
                } else if (current.length) {
                    emptyRun += 1;
                    if (emptyRun >= 1) {
                        groups.push(current);
                        current = [];
                        emptyRun = 0;
                    }
                }
            });
            if (current.length) groups.push(current);
            const clusters = groups
                .filter((group) => group.length >= 2)
                .map((group) => {
                    const projection = group.reduce((sum, sample) => sum + sample.projection, 0) / group.length;
                    const orthogonal = group.reduce((sum, sample) => sum + sample.orthogonal, 0) / group.length;
                    const along = group.reduce((sum, sample) => sum + sample.along, 0) / group.length;
                    return { group, projection, orthogonal, along, count: group.length };
                })
                .sort((a, b) => a.projection - b.projection);
            status.separated_count = clusters.length;
            if (clusters.length < 4) {
                status.confidence = clamp01(clusters.length / 5 * span / Math.max(handLength, 1e-6));
                status.reason = clusters.length ? "too_few_separated_finger_clusters" : "fused_or_mitten_hand";
                return { joints: {}, status };
            }

            const totalSpan = Math.abs(clusters[clusters.length - 1].projection - clusters[0].projection);
            const spacingScore = clamp01(totalSpan / Math.max(handLength * 0.72, 1e-6));
            const countScore = clamp01(clusters.length / 5);
            const confidence = clamp01(spacingScore * 0.58 + countScore * 0.42);
            if (confidence < 0.55) {
                status.confidence = confidence;
                status.reason = "finger_spacing_low_confidence";
                return { joints: {}, status };
            }

            const thumbCandidate = clusters.reduce((best, cluster) => {
                if (!best) return cluster;
                if (cluster.along < best.along - 0.10) return cluster;
                if (Math.abs(cluster.orthogonal) > Math.abs(best.orthogonal) + handLength * 0.12) return cluster;
                return best;
            }, null);
            const ordered = clusters.filter((cluster) => cluster !== thumbCandidate);
            if (thumbCandidate && thumbCandidate.projection > (clusters[0].projection + clusters[clusters.length - 1].projection) * 0.5) ordered.reverse();
            const fingerNames = ordered.length >= 4 ? ["Index", "Middle", "Ring", "Pinky"] : ["Index", "Middle", "Ring"];
            const assignments = ordered.slice(0, fingerNames.length).map((cluster, index) => [fingerNames[index], cluster]);
            if (thumbCandidate) assignments.unshift(["Thumb", thumbCandidate]);

            const joints = {};
            assignments.forEach(([finger, cluster]) => {
                const baseAlong = Math.max(0.24, Math.min(cluster.along - 0.30, 0.52));
                const midAlong = Math.max(baseAlong + 0.22, cluster.along - 0.12);
                const distalAlong = Math.max(midAlong + 0.18, Math.min(cluster.along + 0.12, 1.55));
                [baseAlong, midAlong, distalAlong].forEach((along, jointIndex) => {
                    const taper = jointIndex === 0 ? 0.92 : jointIndex === 1 ? 1.0 : 0.96;
                    const position = hand.clone()
                        .addScaledVector(axis, along * handLength)
                        .addScaledVector(spreadAxis, cluster.projection * taper)
                        .addScaledVector(orthAxis, cluster.orthogonal * (jointIndex === 0 ? 0.88 : 0.96));
                    joints[`${sideName}Hand${finger}${jointIndex + 1}`] = {
                        position,
                        confidence: clamp01(confidence * (finger === "Thumb" ? 0.86 : 1))
                    };
                });
            });
            status.state = "detected";
            status.confidence = confidence;
            status.reason = null;
            return { joints, status };
        }

        const leftFingers = detectFingerChains("Left", leftArm);
        const rightFingers = detectFingerChains("Right", rightArm);
        const spineZ = zCenter;
        const leftHipX = orientedHeight * 0.055;
        const rightHipX = -orientedHeight * 0.055;
        const leftKneeX = (leftHipX + leftAnkleX) * 0.5;
        const rightKneeX = (rightHipX + rightAnkleX) * 0.5;
        const jointPositions = {
            Hips: new THREE.Vector3(0, hipY, spineZ),
            Spine: new THREE.Vector3(0, yAt(0.595), spineZ),
            Spine1: new THREE.Vector3(0, yAt(0.685), spineZ),
            Spine2: new THREE.Vector3(0, yAt(0.765), spineZ),
            Neck: new THREE.Vector3(0, yAt(0.86), spineZ),
            Head: new THREE.Vector3(0, yAt(0.93), spineZ),
            LeftUpLeg: new THREE.Vector3(leftHipX, hipY, spineZ),
            LeftLeg: new THREE.Vector3(leftKneeX, kneeY, spineZ),
            LeftFoot: new THREE.Vector3(leftAnkleX, ankleY, leftFootInfo.z),
            LeftToeBase: new THREE.Vector3(leftAnkleX, toeY, leftFootInfo.front),
            RightUpLeg: new THREE.Vector3(rightHipX, hipY, spineZ),
            RightLeg: new THREE.Vector3(rightKneeX, kneeY, spineZ),
            RightFoot: new THREE.Vector3(rightAnkleX, ankleY, rightFootInfo.z),
            RightToeBase: new THREE.Vector3(rightAnkleX, toeY, rightFootInfo.front)
        };
        Object.assign(jointPositions, leftArm.slots, rightArm.slots);

        const joints = {};
        BODY_SLOTS.forEach((slot) => {
            const position = jointPositions[slot];
            if (!position) return;
            const side = slot.startsWith("Left") ? "Left" : slot.startsWith("Right") ? "Right" : null;
            const armConfidence = side === "Left" ? leftArm.confidence : rightArm.confidence;
            const isArmSlot = /Shoulder|Arm|Hand/.test(slot) && !/UpLeg|Leg|Foot|Toe/.test(slot);
            const confidence = side
                ? (isArmSlot ? armConfidence : legConfidence)
                : clamp01(0.55 + (options.analysis?.humanoid_confidence || 0.65) * 0.35);
            const canonicalAcross = mirror * position.x;
            const canonicalForward = forwardSign * position.z;
            const inverseX = cos * canonicalAcross - sin * canonicalForward;
            const inverseZ = sin * canonicalAcross + cos * canonicalForward;
            joints[slot] = {
                position: [inverseX + centerX, position.y, inverseZ + centerZ],
                normalized: [position.x / orientedHeight, (position.y - minY) / orientedHeight, position.z / orientedHeight],
                confidence,
                estimated: true
            };
        });

        const dynamicParent = { ...PARENT };
        [
            ["Left", leftFingers],
            ["Right", rightFingers]
        ].forEach(([sideName, detected]) => {
            Object.entries(detected.joints).forEach(([slot, fingerJoint]) => {
                const match = slot.match(new RegExp(`^${sideName}Hand(.+)([123])$`));
                if (match) dynamicParent[slot] = match[2] === "1" ? `${sideName}Hand` : `${sideName}Hand${match[1]}${Number(match[2]) - 1}`;
                const position = fingerJoint.position;
                const canonicalAcross = mirror * position.x;
                const canonicalForward = forwardSign * position.z;
                const inverseX = cos * canonicalAcross - sin * canonicalForward;
                const inverseZ = sin * canonicalAcross + cos * canonicalForward;
                joints[slot] = {
                    position: [inverseX + centerX, position.y, inverseZ + centerZ],
                    normalized: [position.x / orientedHeight, (position.y - minY) / orientedHeight, position.z / orientedHeight],
                    confidence: fingerJoint.confidence,
                    estimated: true
                };
            });
        });

        const limbConfidences = BODY_SLOTS
            .filter((slot) => slot.startsWith("Left") || slot.startsWith("Right"))
            .map((slot) => joints[slot]?.confidence ?? 0);
        const minimumLimbConfidence = minValue(limbConfidences, 0);
        const meanConfidence = BODY_SLOTS.reduce((sum, slot) => sum + (joints[slot]?.confidence ?? 0), 0) / Math.max(1, BODY_SLOTS.length);
        const warnings = [];
        if (minimumLimbConfidence < 0.35) warnings.push("One or more limbs have weak geometric evidence; drag those preview joints manually before any future binding step.");
        if (Math.abs(yaw) > 0.08) warnings.push("Body symmetry was rotated into the estimation frame; use the orientation controls if the preview faces the wrong way.");
        const fingerStatus = { Left: leftFingers.status, Right: rightFingers.status };
        ["Left", "Right"].forEach((side) => {
            if (fingerStatus[side].state !== "detected") {
                warnings.push(`${side} hand remains a mitten rig: ${describeMittenReason(fingerStatus[side].reason)}.`);
            }
        });

        return {
            schema: "poser3d-autorig-estimate/v1",
            joints,
            parent: dynamicParent,
            requiredSlots: BODY_SLOTS.slice(),
            confidence: clamp01(meanConfidence * 0.65 + minimumLimbConfidence * 0.35),
            complete: minimumLimbConfidence >= 0.35,
            finger_status: fingerStatus,
            normalization: {
                height,
                width: orientedWidth,
                depth: orientedDepth,
                floorY: minY,
                center: [centerX, minY, centerZ],
                baseYawDegrees: baseYaw * 180 / Math.PI,
                yawDegrees: yaw * 180 / Math.PI,
                yawSteps,
                forwardSign,
                mirrorX: Boolean(options.mirrorX)
            },
            warnings
        };
    }


    function describeMittenReason(reason) {
        const descriptions = {
            insufficient_separation: "the fingers are too close together",
            hand_direction_ambiguous: "the hand direction is uncertain",
            sparse_hand_geometry: "there is not enough hand geometry",
            sparse_fingertip_geometry: "the fingertips are too sparse",
            fused_or_mitten_hand: "the fingers appear fused",
            too_few_separated_finger_clusters: "fewer than four separated fingers were found",
            finger_spacing_low_confidence: "the finger spacing is uncertain"
        };
        return descriptions[reason] || "not enough separated finger evidence";
    }

    window.Poser3DAutoRigSkeleton = {
        estimate,
        parent: () => ({ ...PARENT }),
        slots: () => BODY_SLOTS.slice(),
        describeMittenReason
    };
})();
