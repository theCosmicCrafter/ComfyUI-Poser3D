// Web Worker for auto-rig skin-weight generation. Uses only transferable typed
// arrays and plain math so the editor main thread stays responsive.
(function () {
    "use strict";

    function segmentDistanceSquared(px, py, pz, segment) {
        const ax = segment.start[0];
        const ay = segment.start[1];
        const az = segment.start[2];
        const bx = segment.end[0];
        const by = segment.end[1];
        const bz = segment.end[2];
        const abx = bx - ax;
        const aby = by - ay;
        const abz = bz - az;
        const apx = px - ax;
        const apy = py - ay;
        const apz = pz - az;
        const lengthSq = abx * abx + aby * aby + abz * abz;
        const t = lengthSq > 1e-12 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lengthSq)) : 0;
        const cx = ax + abx * t;
        const cy = ay + aby * t;
        const cz = az + abz * t;
        const dx = px - cx;
        const dy = py - cy;
        const dz = pz - cz;
        return dx * dx + dy * dy + dz * dz;
    }

    function writeTopFour(weights, skinWeights, skinIndices, vertex) {
        const sorted = weights
            .map((weight, boneIndex) => ({ weight, boneIndex }))
            .filter((entry) => entry.weight > 1e-12 && Number.isFinite(entry.weight))
            .sort((a, b) => b.weight - a.weight)
            .slice(0, 4);
        let total = sorted.reduce((sum, entry) => sum + entry.weight, 0);
        if (!Number.isFinite(total) || total <= 1e-12) {
            sorted.length = 0;
            sorted.push({ weight: 1, boneIndex: 0 });
            total = 1;
        }
        const offset = vertex * 4;
        for (let influence = 0; influence < 4; influence += 1) {
            const entry = sorted[influence] || { weight: 0, boneIndex: 0 };
            skinIndices[offset + influence] = entry.boneIndex;
            skinWeights[offset + influence] = entry.weight / total;
        }
    }

    function componentAnalysis(mesh, bodyHeight) {
        const vertexCount = Math.floor(mesh.positions.length / 3);
        const parent = new Uint32Array(vertexCount);
        const rank = new Uint8Array(vertexCount);
        for (let index = 0; index < vertexCount; index += 1) parent[index] = index;
        function find(value) {
            while (parent[value] !== value) {
                parent[value] = parent[parent[value]];
                value = parent[value];
            }
            return value;
        }
        function union(a, b) {
            const ra = find(a);
            const rb = find(b);
            if (ra === rb) return;
            if (rank[ra] < rank[rb]) parent[ra] = rb;
            else if (rank[ra] > rank[rb]) parent[rb] = ra;
            else {
                parent[rb] = ra;
                rank[ra] += 1;
            }
        }
        const indices = mesh.indices || [];
        for (let index = 0; index + 2 < indices.length; index += 3) {
            const a = indices[index];
            const b = indices[index + 1];
            const c = indices[index + 2];
            if (a < vertexCount && b < vertexCount && c < vertexCount) {
                union(a, b);
                union(b, c);
            }
        }
        const components = new Map();
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            const root = find(vertex);
            let component = components.get(root);
            if (!component) {
                component = {
                    root,
                    count: 0,
                    min: [Infinity, Infinity, Infinity],
                    max: [-Infinity, -Infinity, -Infinity],
                    centroid: [0, 0, 0],
                    vertices: [],
                    rigid: false
                };
                components.set(root, component);
            }
            component.count += 1;
            component.vertices.push(vertex);
            for (let axis = 0; axis < 3; axis += 1) {
                const value = mesh.positions[vertex * 3 + axis];
                component.min[axis] = Math.min(component.min[axis], value);
                component.max[axis] = Math.max(component.max[axis], value);
                component.centroid[axis] += value;
            }
        }
        components.forEach((component) => {
            for (let axis = 0; axis < 3; axis += 1) component.centroid[axis] /= Math.max(1, component.count);
            const maxDimension = Math.max(
                component.max[0] - component.min[0],
                component.max[1] - component.min[1],
                component.max[2] - component.min[2]
            );
            component.maxDimension = maxDimension;
            component.rigid = component.count <= 5000 && maxDimension <= bodyHeight * 0.115;
        });
        return { parent, components, find };
    }

    function nearestBoneForPoint(point, segments) {
        let bestBone = 0;
        let bestDistance = Infinity;
        segments.forEach((segment) => {
            const distance = segmentDistanceSquared(point[0], point[1], point[2], segment);
            if (distance < bestDistance) {
                bestDistance = distance;
                bestBone = segment.boneIndex;
            }
        });
        return bestBone;
    }

    function rigidWeights(mesh, segments, boneCount) {
        const vertexCount = Math.floor(mesh.positions.length / 3);
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        const centroid = [0, 0, 0];
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            for (let axis = 0; axis < 3; axis += 1) {
                const value = mesh.positions[vertex * 3 + axis];
                min[axis] = Math.min(min[axis], value);
                max[axis] = Math.max(max[axis], value);
                centroid[axis] += value / Math.max(1, vertexCount);
            }
        }
        let bestBone = 0;
        let bestDistance = Infinity;
        segments.forEach((segment) => {
            const distance = segmentDistanceSquared(centroid[0], centroid[1], centroid[2], segment);
            if (distance < bestDistance) {
                bestDistance = distance;
                bestBone = segment.boneIndex;
            }
        });
        const skinIndices = new Uint8Array(vertexCount * 4);
        const skinWeights = new Float32Array(vertexCount * 4);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            skinIndices[vertex * 4] = bestBone;
            skinWeights[vertex * 4] = 1;
        }
        return {
            rigid: true,
            maxDimension: Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
            skinIndices,
            skinWeights
        };
    }

    function initialWeights(mesh, segments, boneCount) {
        const vertexCount = Math.floor(mesh.positions.length / 3);
        const skinIndices = new Uint8Array(vertexCount * 4);
        const skinWeights = new Float32Array(vertexCount * 4);
        if (mesh.existingSkinIndices && mesh.existingSkinWeights) {
            skinIndices.set(mesh.existingSkinIndices);
            skinWeights.set(mesh.existingSkinWeights);
        }
        const weights = new Array(boneCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            if (mesh.targetMask && !mesh.targetMask[vertex]) continue;
            const px = mesh.positions[vertex * 3];
            const py = mesh.positions[vertex * 3 + 1];
            const pz = mesh.positions[vertex * 3 + 2];
            for (let bone = 0; bone < boneCount; bone += 1) weights[bone] = 0;
            for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
                const segment = segments[segmentIndex];
                const distanceSq = segmentDistanceSquared(px, py, pz, segment);
                const radiusSq = segment.radius * segment.radius;
                weights[segment.boneIndex] += 1 / ((distanceSq + radiusSq) * (distanceSq + radiusSq));
            }
            writeTopFour(weights, skinWeights, skinIndices, vertex);
        }
        return { skinIndices, skinWeights };
    }

    function smoothWeights(mesh, skinIndices, skinWeights, boneCount, segments = [], bodyHeight = 1.7, correctiveProfile = "humanoid") {
        const vertexCount = Math.floor(mesh.positions.length / 3);
        if (!mesh.indices || mesh.indices.length < 3) return { skinIndices, skinWeights };
        const degrees = new Uint16Array(vertexCount);
        const indices = mesh.indices;
        for (let index = 0; index + 2 < indices.length; index += 3) {
            const a = indices[index];
            const b = indices[index + 1];
            const c = indices[index + 2];
            if (a < vertexCount && b < vertexCount && c < vertexCount) {
                degrees[a] += 2;
                degrees[b] += 2;
                degrees[c] += 2;
            }
        }

        const dense = new Float32Array(vertexCount * boneCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            for (let influence = 0; influence < 4; influence += 1) {
                const weight = skinWeights[vertex * 4 + influence];
                if (weight > 0) dense[vertex * boneCount + skinIndices[vertex * 4 + influence]] = weight;
            }
        }
        const smooth = new Float32Array(vertexCount * boneCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            for (let bone = 0; bone < boneCount; bone += 1) {
                smooth[vertex * boneCount + bone] = dense[vertex * boneCount + bone] * 0.65;
            }
        }
        for (let index = 0; index + 2 < indices.length; index += 3) {
            const tri = [indices[index], indices[index + 1], indices[index + 2]];
            for (let edge = 0; edge < 3; edge += 1) {
                const a = tri[edge];
                const b = tri[(edge + 1) % 3];
                if (a >= vertexCount || b >= vertexCount) continue;
                const aScale = degrees[a] ? 0.35 / degrees[a] : 0;
                const bScale = degrees[b] ? 0.35 / degrees[b] : 0;
                for (let bone = 0; bone < boneCount; bone += 1) {
                    smooth[a * boneCount + bone] += dense[b * boneCount + bone] * aScale;
                    smooth[b * boneCount + bone] += dense[a * boneCount + bone] * bScale;
                }
            }
        }

        const regional = new Uint8Array(vertexCount);
        let contralateralVertexCount = 0;
        let appendageVertexCount = 0;
        let faceVertexCount = 0;
        if (correctiveProfile === "humanoid") {
            const segmentBySlot = Object.create(null);
            segments.forEach((segment) => {
                segmentBySlot[segment.slot] = segment;
            });
            const hips = segmentBySlot.Hips?.start || [0, bodyHeight * 0.5, 0];
            const neck = segmentBySlot.Neck?.start || null;
            const shoulders = [segmentBySlot.LeftShoulder?.start, segmentBySlot.RightShoulder?.start].filter(Boolean);
            const toePairs = [
                [segmentBySlot.LeftFoot, segmentBySlot.LeftToeBase],
                [segmentBySlot.RightFoot, segmentBySlot.RightToeBase]
            ].filter((pair) => pair[0] && pair[1]);
            let forwardX = 0;
            let forwardZ = 0;
            toePairs.forEach(([foot, toe]) => {
                forwardX += toe.start[0] - foot.start[0];
                forwardZ += toe.start[2] - foot.start[2];
            });
            const forwardLength = Math.hypot(forwardX, forwardZ);
            if (forwardLength > 1e-8) {
                forwardX /= forwardLength;
                forwardZ /= forwardLength;
            }

            let lateralX = 1;
            let lateralZ = 0;
            const lateralPair = shoulders.length === 2 ? shoulders : [segmentBySlot.LeftUpLeg?.start, segmentBySlot.RightUpLeg?.start].filter(Boolean);
            if (lateralPair.length === 2) {
                const dx = lateralPair[1][0] - lateralPair[0][0];
                const dz = lateralPair[1][2] - lateralPair[0][2];
                const length = Math.hypot(dx, dz);
                if (length > 1e-8) {
                    lateralX = dx / length;
                    lateralZ = dz / length;
                }
            }
            if (forwardLength <= 1e-8) {
                forwardX = lateralZ;
                forwardZ = -lateralX;
            }
            const lateralOffset = (x, z, center) => (x - center[0]) * lateralX + (z - center[2]) * lateralZ;
            const forwardOffset = (x, z, center) => (x - center[0]) * forwardX + (z - center[2]) * forwardZ;

            for (let vertex = 0; vertex < vertexCount; vertex += 1) {
                const x = mesh.positions[vertex * 3];
                const y = mesh.positions[vertex * 3 + 1];
                const z = mesh.positions[vertex * 3 + 2];
                const neckRegion = neck && Math.abs(y - neck[1]) < bodyHeight * 0.045 &&
                    Math.abs(lateralOffset(x, z, neck)) < bodyHeight * 0.095 && Math.abs(forwardOffset(x, z, neck)) < bodyHeight * 0.095;
                const shoulderRegion = shoulders.some((shoulder) =>
                    Math.hypot(x - shoulder[0], y - shoulder[1], z - shoulder[2]) < bodyHeight * 0.105
                );
                const crotchRegion = Math.abs(y - hips[1]) < bodyHeight * 0.085 &&
                    Math.abs(lateralOffset(x, z, hips)) < bodyHeight * 0.085 && Math.abs(forwardOffset(x, z, hips)) < bodyHeight * 0.11;
                if (neckRegion || shoulderRegion || crotchRegion) regional[vertex] = 1;
            }
            if (regional.some((value) => value)) {
                const corrected = new Float32Array(smooth);
                for (let vertex = 0; vertex < vertexCount; vertex += 1) {
                    if (!regional[vertex]) continue;
                    for (let bone = 0; bone < boneCount; bone += 1) {
                        corrected[vertex * boneCount + bone] = smooth[vertex * boneCount + bone] * 0.58;
                    }
                }
                for (let index = 0; index + 2 < indices.length; index += 3) {
                    const tri = [indices[index], indices[index + 1], indices[index + 2]];
                    for (let edge = 0; edge < 3; edge += 1) {
                        const a = tri[edge];
                        const b = tri[(edge + 1) % 3];
                        if (a >= vertexCount || b >= vertexCount) continue;
                        if (regional[a] && degrees[a]) {
                            const scale = 0.42 / degrees[a];
                            for (let bone = 0; bone < boneCount; bone += 1) corrected[a * boneCount + bone] += smooth[b * boneCount + bone] * scale;
                        }
                        if (regional[b] && degrees[b]) {
                            const scale = 0.42 / degrees[b];
                            for (let bone = 0; bone < boneCount; bone += 1) corrected[b * boneCount + bone] += smooth[a * boneCount + bone] * scale;
                        }
                    }
                }
                smooth.set(corrected);
            }

            const lateralBones = segments
                .filter((segment) => /^(Left|Right)(Arm|ForeArm|Hand|UpLeg|Leg|Foot|ToeBase)/.test(segment.slot || ""))
                .map((segment) => {
                    const sideSign = segment.slot.startsWith("Left") ? -1 : 1;
                    const geometricSign = Math.sign(lateralOffset(segment.start[0], segment.start[2], hips)) || sideSign;
                    return { boneIndex: segment.boneIndex, sideSign: geometricSign };
                });
            if (lateralBones.length) {
                for (let vertex = 0; vertex < vertexCount; vertex += 1) {
                    const dx = lateralOffset(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 2], hips);
                    let touched = false;
                    lateralBones.forEach((bone) => {
                        if (dx * bone.sideSign >= -bodyHeight * 0.004) return;
                        const offset = vertex * boneCount + bone.boneIndex;
                        if (smooth[offset] <= 1e-8) return;
                        const fade = Math.max(0, Math.min(1, Math.abs(dx) / (bodyHeight * 0.045)));
                        smooth[offset] *= 0.10 + 0.90 * fade;
                        touched = true;
                    });
                    if (touched) contralateralVertexCount += 1;
                }
            }

            const head = segmentBySlot.Head?.start || null;
            const headBone = segmentBySlot.Head?.boneIndex;
            const neckBone = segmentBySlot.Neck?.boneIndex;
            const handSegments = [segmentBySlot.LeftHand, segmentBySlot.RightHand].filter(Boolean);
            const handsBelowNeck = neck && handSegments.length === 2 && handSegments.every((segment) => segment.start[1] < neck[1] - bodyHeight * 0.025);
            if ((handsBelowNeck || (head && forwardLength > bodyHeight * 0.018)) && headBone != null && neckBone != null) {
                const limbBones = segments
                    .filter((segment) => /^(Left|Right)(Arm|ForeArm|Hand|UpLeg|Leg|Foot|ToeBase)/.test(segment.slot || ""))
                    .map((segment) => segment.boneIndex);
                for (let vertex = 0; vertex < vertexCount; vertex += 1) {
                    const x = mesh.positions[vertex * 3];
                    const y = mesh.positions[vertex * 3 + 1];
                    const z = mesh.positions[vertex * 3 + 2];
                    const denseOffset = vertex * boneCount;
                    if (handsBelowNeck && y > neck[1] - bodyHeight * 0.008) {
                        let limbWeight = 0;
                        limbBones.forEach((bone) => {
                            limbWeight += smooth[denseOffset + bone];
                            smooth[denseOffset + bone] *= 0.06;
                        });
                        if (limbWeight > 0.01) appendageVertexCount += 1;
                    }
                    if (head && forwardLength > bodyHeight * 0.018) {
                        const dx = x - head[0];
                        const dy = y - head[1];
                        const dz = z - head[2];
                        const forwardOffset = dx * forwardX + dz * forwardZ;
                        const lateralX = dx - forwardX * forwardOffset;
                        const lateralZ = dz - forwardZ * forwardOffset;
                        const lateralDistance = Math.hypot(lateralX, lateralZ);
                        const faceRegion = dy > -bodyHeight * 0.055 && dy < bodyHeight * 0.085 &&
                            forwardOffset > bodyHeight * 0.012 && forwardOffset < bodyHeight * 0.095 &&
                            lateralDistance < bodyHeight * 0.075;
                        const anchorWeight = smooth[denseOffset + headBone] + smooth[denseOffset + neckBone];
                        if (faceRegion && anchorWeight > 0.01) {
                            for (let bone = 0; bone < boneCount; bone += 1) {
                                if (bone !== headBone && bone !== neckBone) smooth[denseOffset + bone] *= 0.08;
                            }
                            faceVertexCount += 1;
                        }
                    }
                }
            }

        }

        const outIndices = new Uint8Array(vertexCount * 4);
        const outWeights = new Float32Array(vertexCount * 4);
        const weights = new Array(boneCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            for (let bone = 0; bone < boneCount; bone += 1) weights[bone] = smooth[vertex * boneCount + bone];
            writeTopFour(weights, outWeights, outIndices, vertex);
        }
        return {
            skinIndices: outIndices,
            skinWeights: outWeights,
            contralateralVertexCount,
            appendageVertexCount,
            faceVertexCount,
            regionalVertexCount: regional.reduce((sum, value) => sum + value, 0)
        };
    }

    function computeTargetVertexMask(mesh, segments, target, bodyHeight) {
        if (!target || !mesh.existingSkinIndices || !mesh.existingSkinWeights) return null;
        const vertexCount = Math.floor(mesh.positions.length / 3);
        const targetBones = new Set(target.boneIndices || []);
        if (!targetBones.size) return null;
        const targetSegments = segments.filter((segment) => targetBones.has(segment.boneIndex));
        const radius = Number(target.radius) || bodyHeight * 0.16;
        const radiusSq = radius * radius;
        const mask = new Uint8Array(vertexCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            const offset = vertex * 4;
            let affected = false;
            for (let influence = 0; influence < 4; influence += 1) {
                if (mesh.existingSkinWeights[offset + influence] > 0.0001 && targetBones.has(mesh.existingSkinIndices[offset + influence])) {
                    affected = true;
                    break;
                }
            }
            if (!affected) {
                const x = mesh.positions[vertex * 3];
                const y = mesh.positions[vertex * 3 + 1];
                const z = mesh.positions[vertex * 3 + 2];
                affected = targetSegments.some((segment) => segmentDistanceSquared(x, y, z, segment) <= radiusSq);
            }
            if (affected) mask[vertex] = 1;
        }
        return mask;
    }

    function applyTargetedExistingWeights(mesh, result) {
        if (!mesh.targetMask || !mesh.existingSkinIndices || !mesh.existingSkinWeights) return result;
        const vertexCount = Math.floor(mesh.positions.length / 3);
        let updatedVertexCount = 0;
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            const offset = vertex * 4;
            if (!mesh.targetMask[vertex]) {
                for (let influence = 0; influence < 4; influence += 1) {
                    result.skinIndices[offset + influence] = mesh.existingSkinIndices[offset + influence] || 0;
                    result.skinWeights[offset + influence] = mesh.existingSkinWeights[offset + influence] || 0;
                }
            } else {
                updatedVertexCount += 1;
            }
        }
        result.targeted = true;
        result.updatedVertexCount = updatedVertexCount;
        return result;
    }

    function compute(mesh, segments, boneCount, bodyHeight, correctiveProfile = "humanoid") {
        const vertexCount = Math.floor(mesh.positions.length / 3);
        const analysis = componentAnalysis(mesh, bodyHeight);
        let rigidComponentCount = 0;
        let rigidVertexCount = 0;
        analysis.components.forEach((component) => {
            if (!component.rigid) return;
            rigidComponentCount += 1;
            rigidVertexCount += component.count;
        });
        if (rigidVertexCount === vertexCount && rigidComponentCount === 1) {
            const rigid = rigidWeights(mesh, segments, boneCount);
            const smoothed = smoothWeights(mesh, rigid.skinIndices, rigid.skinWeights, boneCount, segments, bodyHeight, correctiveProfile);
            smoothed.rigid = true;
            return smoothed;
        }
        const initial = initialWeights(mesh, segments, boneCount);
        if (rigidVertexCount) {
            analysis.components.forEach((component) => {
                if (!component.rigid) return;
                const bone = nearestBoneForPoint(component.centroid, segments);
                component.vertices.forEach((vertex) => {
                    const offset = vertex * 4;
                    initial.skinIndices[offset] = bone;
                    initial.skinWeights[offset] = 1;
                    for (let influence = 1; influence < 4; influence += 1) {
                        initial.skinIndices[offset + influence] = 0;
                        initial.skinWeights[offset + influence] = 0;
                    }
                });
            });
        }
        const smoothed = smoothWeights(mesh, initial.skinIndices, initial.skinWeights, boneCount, segments, bodyHeight, correctiveProfile);
        smoothed.rigid = rigidVertexCount === vertexCount;
        smoothed.rigidComponentCount = rigidComponentCount;
        return smoothed;
    }

    self.onmessage = (event) => {
        const job = event.data;
        try {
            const results = job.meshes.map((mesh) => {
                const bodyHeight = Number(job.bodyHeight) || 1.7;
                mesh.targetMask = computeTargetVertexMask(mesh, job.segments, job.target, bodyHeight);
                let weights = compute(mesh, job.segments, job.boneCount, bodyHeight, job.correctiveProfile || "humanoid");
                weights = applyTargetedExistingWeights(mesh, weights);
                return {
                    key: mesh.key,
                    vertexCount: Math.floor(mesh.positions.length / 3),
                    skinIndices: weights.skinIndices,
                    skinWeights: weights.skinWeights,
                    rigid: weights.rigid === true,
                    contralateralVertexCount: weights.contralateralVertexCount || 0,
                    regionalVertexCount: weights.regionalVertexCount || 0,
                    appendageVertexCount: weights.appendageVertexCount || 0,
                    faceVertexCount: weights.faceVertexCount || 0,
                    targeted: weights.targeted === true,
                    updatedVertexCount: weights.updatedVertexCount || 0
                };
            });
            const transfers = [];
            results.forEach((result) => {
                transfers.push(result.skinIndices.buffer, result.skinWeights.buffer);
            });
            self.postMessage({ jobId: job.jobId, ok: true, meshes: results }, transfers);
        } catch (error) {
            self.postMessage({ jobId: job.jobId, ok: false, error: error?.message || String(error) });
        }
    };
})();
