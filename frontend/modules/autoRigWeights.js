// Client-side preparation and worker orchestration for auto-rig skin weights.
(function () {
    "use strict";

    const PREFERRED_CHILD = {
        Hips: "Spine",
        Spine: "Spine1",
        Spine1: "Spine2",
        Spine2: "Neck",
        Neck: "Head",
        LeftShoulder: "LeftArm",
        LeftArm: "LeftForeArm",
        LeftForeArm: "LeftHand",
        RightShoulder: "RightArm",
        RightArm: "RightForeArm",
        RightForeArm: "RightHand",
        LeftUpLeg: "LeftLeg",
        LeftLeg: "LeftFoot",
        LeftFoot: "LeftToeBase",
        RightUpLeg: "RightLeg",
        RightLeg: "RightFoot",
        RightFoot: "RightToeBase"
    };

    function vectorDistance(a, b) {
        return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }

    function buildSegments(joints, parentMap, height, boneSlots) {
        const children = Object.create(null);
        Object.entries(parentMap || {}).forEach(([child, parent]) => {
            if (!parent) return;
            if (!children[parent]) children[parent] = [];
            children[parent].push(child);
        });
        return boneSlots.map((slot, boneIndex) => {
            const joint = joints[slot];
            const start = joint?.position;
            if (!start) return null;
            let preferred = PREFERRED_CHILD[slot];
            if (!preferred && /^(Left|Right)Hand$/.test(slot)) {
                preferred = [`${slot}Middle1`, `${slot}Index1`, `${slot}Ring1`, `${slot}Pinky1`, `${slot}Thumb1`]
                    .find((candidate) => joints[candidate]);
            }
            const childSlot = (children[slot] || []).includes(preferred) ? preferred : (children[slot] || [])[0];
            let end = childSlot && joints[childSlot] ? joints[childSlot].position.slice() : null;
            if (!end) {
                const parent = parentMap?.[slot];
                const parentPosition = parent && joints[parent] ? joints[parent].position : null;
                if (parentPosition) {
                    const direction = [
                        start[0] - parentPosition[0],
                        start[1] - parentPosition[1],
                        start[2] - parentPosition[2]
                    ];
                    const length = Math.hypot(direction[0], direction[1], direction[2]);
                    const extension = /Hand/.test(slot) ? height * 0.045 : /Head/.test(slot) ? height * 0.075 : height * 0.035;
                    const scale = length > 1e-8 ? extension / length : 0;
                    end = [start[0] + direction[0] * scale, start[1] + direction[1] * scale, start[2] + direction[2] * scale];
                } else {
                    end = [start[0], start[1] + height * 0.05, start[2]];
                }
            }
            const length = Math.max(vectorDistance(start, end), height * 0.015);
            const radius = /Hand|Foot|Toe/.test(slot) ? height * 0.028 : /Arm|Leg/.test(slot) ? height * 0.038 : height * 0.052;
            return { slot, boneIndex, start: start.slice(), end, radius, length };
        }).filter(Boolean);
    }

    function generateWithWorker(job) {
        let worker = null;
        let rejectPromise = null;
        let settled = false;
        const task = {
            cancelled: false,
            promise: null,
            cancel() {
                if (settled) return;
                task.cancelled = true;
                settled = true;
                worker?.terminate?.();
                rejectPromise?.(new Error("Auto-rig weight generation cancelled."));
            }
        };
        task.promise = new Promise((resolve, reject) => {
            rejectPromise = reject;
            try {
                worker = new Worker("modules/autoRigWorker.js");
            } catch (error) {
                settled = true;
                reject(error);
                return;
            }
            const transfers = [];
            job.meshes.forEach((mesh) => {
                transfers.push(mesh.positions.buffer);
                if (mesh.indices) transfers.push(mesh.indices.buffer);
                if (mesh.existingSkinIndices) transfers.push(mesh.existingSkinIndices.buffer);
                if (mesh.existingSkinWeights) transfers.push(mesh.existingSkinWeights.buffer);
            });
            worker.onmessage = (event) => {
                if (settled) return;
                settled = true;
                worker.terminate();
                const result = event.data;
                if (!result?.ok) {
                    reject(new Error(result?.error || "auto-rig weight generation failed"));
                    return;
                }
                resolve(result.meshes);
            };
            worker.onerror = (error) => {
                if (settled) return;
                settled = true;
                worker.terminate();
                reject(error.error || new Error(error.message || "auto-rig weight worker failed"));
            };
            try {
                worker.postMessage(job, transfers);
            } catch (error) {
                if (!settled) {
                    settled = true;
                    worker.terminate();
                    reject(error);
                }
            }
        });
        return task;
    }

    function packWeights(meshResults, boneSlots) {
        const bytesPerVertex = 12;
        const totalVertices = meshResults.reduce((sum, mesh) => sum + mesh.vertexCount, 0);
        const buffer = new ArrayBuffer(totalVertices * bytesPerVertex);
        const view = new DataView(buffer);
        const meshes = [];
        let byteOffset = 0;
        meshResults.forEach((mesh) => {
            const byteLength = mesh.vertexCount * bytesPerVertex;
            meshes.push({
                key: mesh.key,
                vertex_count: mesh.vertexCount,
                byte_offset: byteOffset,
                byte_length: byteLength,
                rigid: mesh.rigid === true,
                geometry_hash: mesh.geometry_hash || null,
                contralateral_vertex_count: mesh.contralateralVertexCount || 0,
                regional_vertex_count: mesh.regionalVertexCount || 0,
                appendage_vertex_count: mesh.appendageVertexCount || 0,
                face_vertex_count: mesh.faceVertexCount || 0,
                targeted: mesh.targeted === true || undefined,
                updated_vertex_count: mesh.updatedVertexCount || 0
            });
            for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
                for (let influence = 0; influence < 4; influence += 1) {
                    const offset = byteOffset + (vertex * 4 + influence) * 3;
                    view.setUint8(offset, mesh.skinIndices[(vertex * 4) + influence] || 0);
                    view.setUint16(offset + 1, Math.round(Math.max(0, Math.min(1, mesh.skinWeights[(vertex * 4) + influence] || 0)) * 65535), true);
                }
            }
            byteOffset += byteLength;
        });
        return { buffer, meshes, boneSlots: boneSlots.slice() };
    }

    function base64Encode(bytes) {
        let output = "";
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            output += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        return btoa(output);
    }

    function base64Decode(text) {
        const binary = atob(text || "");
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes;
    }

    function encodePackedWeights(packed) {
        const compressed = fflate.deflateSync(new Uint8Array(packed.buffer));
        return {
            encoding: "fflate-deflate-base64",
            format: "u8-bone-u16-weight-x4-le",
            bone_slots: packed.boneSlots.slice(),
            meshes: packed.meshes.map((mesh) => ({ ...mesh })),
            data: base64Encode(compressed)
        };
    }

    function decodePackedWeights(encoded) {
        if (!encoded || encoded.encoding !== "fflate-deflate-base64" || encoded.format !== "u8-bone-u16-weight-x4-le") return null;
        let expectedBytes = 0;
        for (const meshInfo of encoded.meshes || []) {
            const vertexCount = Number(meshInfo.vertex_count) || 0;
            const base = Number(meshInfo.byte_offset);
            const byteLength = Number(meshInfo.byte_length);
            if (!Number.isSafeInteger(base) || !Number.isSafeInteger(byteLength) || base < 0 || byteLength !== vertexCount * 12) return null;
            expectedBytes = Math.max(expectedBytes, base + byteLength);
        }
        if (!expectedBytes || expectedBytes > 67108864) return null;
        let bytes;
        try {
            const compressed = base64Decode(encoded.data);
            bytes = fflate.inflateSync(compressed, new Uint8Array(expectedBytes));
        } catch (error) {
            return null;
        }
        if (!bytes || bytes.length < expectedBytes) return null;
        const meshes = (encoded.meshes || []).map((meshInfo) => {
            const vertexCount = Number(meshInfo.vertex_count) || 0;
            const skinIndices = new Uint8Array(vertexCount * 4);
            const skinWeights = new Float32Array(vertexCount * 4);
            const rawSkinWeights = new Float32Array(vertexCount * 4);
            const base = Number(meshInfo.byte_offset) || 0;
            for (let vertex = 0; vertex < vertexCount; vertex += 1) {
                let total = 0;
                const row = [];
                for (let influence = 0; influence < 4; influence += 1) {
                    const offset = base + (vertex * 4 + influence) * 3;
                    const boneIndex = bytes[offset] || 0;
                    const weight = ((bytes[offset + 1] || 0) | ((bytes[offset + 2] || 0) << 8)) / 65535;
                    row.push({ boneIndex, weight });
                    total += weight;
                }
                if (total <= 1e-8) row[0].weight = 1;
                row.forEach((entry, influence) => {
                    skinIndices[vertex * 4 + influence] = entry.boneIndex;
                    rawSkinWeights[vertex * 4 + influence] = entry.weight;
                    skinWeights[vertex * 4 + influence] = total > 1e-8 ? entry.weight / total : entry.weight;
                });
            }
            return {
                key: meshInfo.key,
                vertexCount,
                skinIndices,
                skinWeights,
                rawSkinWeights
            };
        });
        return { meshes, boneSlots: (encoded.bone_slots || []).slice() };
    }

    window.Poser3DAutoRigWeights = {
        buildSegments,
        generateWithWorker,
        packWeights,
        encodePackedWeights,
        decodePackedWeights
    };
})();
