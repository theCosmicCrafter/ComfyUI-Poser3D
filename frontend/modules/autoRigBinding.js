// Converts an accepted auto-rig preview into real Poser3D bones and skinned meshes.
// Generated rigs are represented as restorable data plus reversible in-place conversion
// records so undo/redo and workflow restore preserve mesh object identity.
(function () {
    "use strict";

    const payloadCache = new Map();
    const activeWeightJobs = new Map();
    const pendingSceneRestorePayloads = new Map();

    function cloneJson(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function objectPath(root, object) {
        const parts = [];
        let current = object;
        while (current && current !== root) {
            const parent = current.parent;
            if (!parent) break;
            parts.unshift(`${current.name || current.type || "object"}#${parent.children.indexOf(current)}`);
            current = parent;
        }
        return parts.join("/") || `${root.name || root.type || "object"}#root`;
    }

    function sourceModelRoot(root) {
        const alignment = root?.children?.find((child) => child.userData?.poser3dImportAlignment);
        const unitScale = alignment?.children?.find((child) => child.userData?.poser3dUnitScale);
        return unitScale?.children?.[0] || root;
    }

    function hashArrayValues(values, scale = 100000) {
        let hash = 2166136261;
        for (let index = 0; index < values.length; index += 1) {
            hash ^= Math.round(values[index] * scale);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(16);
    }

    function geometryIdentity(positions, indices) {
        return `${positions.length / 3}:${hashArrayValues(positions)}:${indices ? `${indices.length}:${hashArrayValues(indices, 1)}` : "unindexed"}`;
    }

    function collectMeshes(item, includeGeneratedSkinned = false) {
        const root = item?.root;
        if (!root) return [];
        root.updateMatrixWorld(true);
        const scanRoot = sourceModelRoot(root);
        const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
        const meshes = [];
        scanRoot.traverse((object) => {
            if (!object.isMesh) return;
            if (object.isSkinnedMesh && !(includeGeneratedSkinned && object.userData?.poser3dAutoRigMesh)) return;
            if (object.userData?.poser3dEnvironment || object.userData?.poser3dAutoRigPreview) return;
            const position = object.geometry?.getAttribute?.("position");
            if (!position?.count) return;
            const relativeMatrix = new THREE.Matrix4().multiplyMatrices(rootInverse, object.matrixWorld);
            const positions = new Float32Array(position.count * 3);
            const vertex = new THREE.Vector3();
            for (let index = 0; index < position.count; index += 1) {
                vertex.fromBufferAttribute(position, index).applyMatrix4(relativeMatrix);
                positions[index * 3] = vertex.x;
                positions[index * 3 + 1] = vertex.y;
                positions[index * 3 + 2] = vertex.z;
            }
            let indices = null;
            if (object.geometry.index) {
                indices = new Uint32Array(object.geometry.index.count);
                for (let index = 0; index < object.geometry.index.count; index += 1) indices[index] = object.geometry.index.getX(index);
            } else {
                indices = new Uint32Array(position.count);
                for (let index = 0; index < position.count; index += 1) indices[index] = index;
            }
            meshes.push({
                object,
                key: object.userData.poser3dAutoRigSourceKey || objectPath(scanRoot, object),
                vertexCount: position.count,
                geometryHash: geometryIdentity(positions, indices),
                positions,
                indices
            });
        });
        return meshes;
    }

    function orderedBoneSlots(joints, parentMap, preferredSlots) {
        const remaining = new Set((preferredSlots || Object.keys(joints)).filter((slot) => joints[slot]));
        const ordered = [];
        while (remaining.size) {
            let progressed = false;
            [...remaining].forEach((slot) => {
                const parent = parentMap?.[slot] || null;
                if (parent && remaining.has(parent)) return;
                remaining.delete(slot);
                ordered.push(slot);
                progressed = true;
            });
            if (!progressed) {
                ordered.push(...remaining);
                remaining.clear();
            }
        }
        return ordered;
    }


    function stateBoneSlots(state, preferredSlots = null) {
        if (Array.isArray(state?.bone_slots) && state.bone_slots.length) {
            const explicit = state.bone_slots.filter((slot) => state.joints?.[slot]);
            const extras = Object.keys(state.joints || {}).filter((slot) => !explicit.includes(slot));
            return [...explicit, ...extras];
        }
        const baseSlots = (preferredSlots || window.Poser3DAutoRigSkeleton?.slots?.() || []).filter((slot) => state.joints?.[slot]);
        const extras = Object.keys(state.joints || {}).filter((slot) => !baseSlots.includes(slot));
        return [...baseSlots, ...extras];
    }

    function createBones(item, joints, parentMap, boneSlots) {
        const bonesBySlot = new Map();
        const bones = [];
        orderedBoneSlots(joints, parentMap, boneSlots).forEach((slot) => {
            const joint = joints[slot];
            if (!joint?.position) return;
            const bone = new THREE.Bone();
            bone.name = slot;
            bone.userData.poser3dAutoRigBone = true;
            const parentSlot = parentMap?.[slot] || null;
            const parentBone = parentSlot ? bonesBySlot.get(parentSlot) : null;
            const position = new THREE.Vector3().fromArray(joint.position);
            if (parentBone) {
                const parentPosition = new THREE.Vector3().fromArray(joints[parentSlot].position);
                bone.position.copy(position).sub(parentPosition);
                parentBone.add(bone);
            } else {
                bone.position.copy(position);
                item.root.add(bone);
            }
            bonesBySlot.set(slot, bone);
            bones.push(bone);
        });
        return { bones, bonesBySlot };
    }

    function forEachMaterial(material, callback) {
        if (Array.isArray(material)) material.forEach(callback);
        else if (material) callback(material);
    }

    function setMaterialSkinning(material, skinning) {
        forEachMaterial(material, (entry) => {
            entry.skinning = skinning;
            entry.needsUpdate = true;
        });
    }

    function captureMaterialSkinning(material) {
        const states = [];
        forEachMaterial(material, (entry) => states.push({
            material: entry,
            skinning: entry.skinning,
            hadSkinning: Object.prototype.hasOwnProperty.call(entry, "skinning")
        }));
        return states;
    }

    function restoreMaterialSkinning(states) {
        (states || []).forEach((entry) => {
            if (entry.hadSkinning) entry.material.skinning = entry.skinning;
            else delete entry.material.skinning;
            entry.material.needsUpdate = true;
        });
    }

    function convertMeshInPlace(mesh, weights, sharedGeometry, skeleton) {
        const originalGeometry = mesh.geometry;
        const geometry = sharedGeometry ? originalGeometry.clone() : originalGeometry;
        const record = {
            source: mesh,
            key: mesh.userData.poser3dAutoRigSourceKey || null,
            prototype: Object.getPrototypeOf(mesh),
            type: mesh.type,
            originalGeometry,
            generatedGeometry: geometry,
            geometryIsClone: sharedGeometry,
            originalSkinIndex: originalGeometry.getAttribute("skinIndex") || null,
            originalSkinWeight: originalGeometry.getAttribute("skinWeight") || null,
            materialSkinning: captureMaterialSkinning(mesh.material)
        };
        geometry.setAttribute("skinIndex", new THREE.BufferAttribute(weights.skinIndices, 4));
        geometry.setAttribute("skinWeight", new THREE.BufferAttribute(weights.skinWeights, 4));
        mesh.geometry = geometry;
        Object.setPrototypeOf(mesh, THREE.SkinnedMesh.prototype);
        mesh.type = "SkinnedMesh";
        mesh.bindMode = "attached";
        mesh.bindMatrix = new THREE.Matrix4();
        mesh.bindMatrixInverse = new THREE.Matrix4();
        mesh.userData.poser3dAutoRigMesh = true;
        mesh.userData.poser3dAutoRigSourceKey = record.key;
        setMaterialSkinning(mesh.material, true);
        mesh.normalizeSkinWeights();
        mesh.bind(skeleton);
        return record;
    }

    function restoreConvertedMesh(record) {
        const mesh = record.source;
        if (!mesh) return;
        if (!record.geometryIsClone) {
            if (record.originalSkinIndex) mesh.geometry.setAttribute("skinIndex", record.originalSkinIndex);
            else mesh.geometry.deleteAttribute("skinIndex");
            if (record.originalSkinWeight) mesh.geometry.setAttribute("skinWeight", record.originalSkinWeight);
            else mesh.geometry.deleteAttribute("skinWeight");
        } else {
            mesh.geometry = record.originalGeometry;
            record.generatedGeometry?.dispose?.();
        }
        Object.setPrototypeOf(mesh, record.prototype);
        mesh.type = record.type;
        delete mesh.bindMode;
        delete mesh.bindMatrix;
        delete mesh.bindMatrixInverse;
        delete mesh.skeleton;
        delete mesh.userData.poser3dAutoRigMesh;
        if (record.key) mesh.userData.poser3dAutoRigSourceKey = record.key;
        else delete mesh.userData.poser3dAutoRigSourceKey;
        restoreMaterialSkinning(record.materialSkinning);
    }

    function applyRig(item, skeletonState, weightResults) {
        const joints = skeletonState.joints;
        const parentMap = skeletonState.parent || window.Poser3DAutoRigSkeleton?.parent?.() || {};
        const boneSlots = skeletonState.bone_slots || window.Poser3DAutoRigSkeleton?.slots?.() || Object.keys(joints);
        const weightsByKey = new Map(weightResults.map((mesh) => [mesh.key, mesh]));
        const sourceMeshes = collectMeshes(item);
        const missing = [];
        const mismatch = [];
        const sources = [];
        sourceMeshes.forEach((source) => {
            const weights = weightsByKey.get(source.key);
            if (!weights) {
                missing.push(source.key);
                return;
            }
            if (weights.vertexCount !== source.vertexCount ||
                (weights.geometry_hash && weights.geometry_hash !== source.geometryHash)) {
                mismatch.push({ key: source.key, expected: weights.vertexCount, actual: source.vertexCount });
                return;
            }
            source.object.userData.poser3dAutoRigSourceKey = source.key;
            sources.push({ source, weights });
        });
        if (!sources.length) throw new Error("No source meshes matched the generated auto-rig weight data.");
        if (missing.length || mismatch.length) {
            throw new Error(`Auto-rig source mesh identity mismatch (${missing.length} missing, ${mismatch.length} vertex-count mismatches).`);
        }

        const { bones } = createBones(item, joints, parentMap, boneSlots);
        if (!bones.length) throw new Error("Auto-rig skeleton did not contain any bindable bones.");
        const skeleton = new THREE.Skeleton(bones);
        const geometryUse = new Map();
        sources.forEach(({ source }) => {
            const uuid = source.object.geometry?.uuid;
            geometryUse.set(uuid, (geometryUse.get(uuid) || 0) + 1);
        });
        item.root.updateMatrixWorld(true);
        const originals = [];
        item.autoRigOriginals = originals;
        sources.forEach(({ source, weights }) => {
            const sharedGeometry = (geometryUse.get(source.object.geometry?.uuid) || 0) > 1;
            originals.push(convertMeshInPlace(source.object, weights, sharedGeometry, skeleton));
        });
        item.root.updateMatrixWorld(true);
        window.SkeletonRig?.refreshOriginalTransforms?.(bones, item.root);
        return { originals, missing, mismatch, bones };
    }

    function restoreOriginalMeshes(item) {
        const originals = item.autoRigOriginals || [];
        for (let index = originals.length - 1; index >= 0; index -= 1) restoreConvertedMesh(originals[index]);
        item.autoRigOriginals = [];
    }

    function removeGeneratedBones(item) {
        const roots = [];
        item.root?.children?.forEach((child) => {
            if (child.isBone && child.userData?.poser3dAutoRigBone) roots.push(child);
        });
        roots.forEach((bone) => item.root.remove(bone));
    }

    function refreshRigState(item) {
        if (typeof refreshItemAssetReport === "function") refreshItemAssetReport(item);
        else if (window.Poser3DHumanoidRig) item.humanoidRig = window.Poser3DHumanoidRig.build(item.root, item.boneMap || {});
        window.dispatchEvent(new CustomEvent("poser3d:autorig-rig-changed", { detail: { item } }));
        refreshRigUi(item);
    }

    function refreshRigUi(item) {
        window.Poser3DAnimation?.refreshUI?.();
        window.Poser3DBoneMappingUI?.refreshButton?.();
        window.Poser3DAutoRigUI?.refreshButton?.();
        window.Poser3DProportions?.refresh?.(item);
        window.Poser3DRequestRender?.("autorig-rig-state");
    }

    function hasGeneratedBones(item) {
        return Boolean(item?.root?.children?.some((child) => child.isBone && child.userData?.poser3dAutoRigBone));
    }

    function unbind(item) {
        cancel(item);
        if (!item?.autoRig && !(item?.autoRigOriginals || []).length && !hasGeneratedBones(item)) return false;
        if (window.Poser3DAutoRigInspect?.active?.()?.item === item) window.Poser3DAutoRigInspect.disable();
        restoreOriginalMeshes(item);
        removeGeneratedBones(item);
        item.autoRig = null;
        item.root?.updateMatrixWorld?.(true);
        refreshRigState(item);
        if (typeof applyMaterialModeToItem === "function" && typeof currentMaterialMode === "function") {
            applyMaterialModeToItem(item, currentMaterialMode());
        }
        return true;
    }

    function hashPayloadText(text) {
        let hash = 2166136261;
        for (let index = 0; index < text.length; index += 1) {
            hash ^= text.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(16);
    }

    function cachePayload(payload) {
        const data = payload?.weight_data?.data;
        if (!data) return payload;
        const key = `${data.length}:${hashPayloadText(data)}`;
        payload.weight_data.cache_key = key;
        payloadCache.set(key, cloneJson(payload.weight_data));
        return payload;
    }

    function resolvePayload(payload) {
        if (!payload) return null;
        if (payload.weight_data?.data) return payload;
        const key = payload.weight_data?.cache_key;
        const cachedWeights = key ? payloadCache.get(key) : null;
        if (!cachedWeights) return null;
        const copy = cloneJson(payload);
        copy.weight_data = cloneJson(cachedWeights);
        copy.weight_data.cache_key = key;
        return copy;
    }

    function historyPayload(payload) {
        if (!payload?.weight_data?.data) return payload ? cloneJson(payload) : null;
        cachePayload(payload);
        const copy = cloneJson(payload);
        delete copy.weight_data.data;
        return copy;
    }

    function buildPayload(item, state, encodedWeights, conversion, validation) {
        const joints = {};
        Object.entries(state.joints || {}).forEach(([slot, joint]) => {
            joints[slot] = {
                position: joint.position.slice(),
                confidence: Number(joint.confidence) || 0,
                corrected: joint.corrected === true || undefined,
                mirroredFrom: joint.mirroredFrom || undefined
            };
        });
        const parent = state.rig_type === "nonhumanoid" ?
            { ...(state.parent || {}) } :
            { ...(window.Poser3DAutoRigSkeleton?.parent?.() || {}), ...(state.parent || {}) };
        const boneSlots = encodedWeights.bone_slots || window.Poser3DAutoRigSkeleton?.slots?.() || Object.keys(joints);
        return {
            schema: "poser3d-autorig/v1",
            algorithm_version: 2,
            source: {
                asset_id: item.assetId || null,
                file_name: item.sourceFileName || null,
                object_name: item.name || null,
                mesh_count: conversion?.originals?.length || 0
            },
            orientation: {
                ...(state.orientation || {}),
                normalization: state.normalization || null
            },
            rig_type: state.rig_type || "humanoid",
            template_id: state.template_id || null,
            corrective_profile: state.corrective_profile || (state.rig_type === "nonhumanoid" ? "generic" : "humanoid"),
            skeleton: {
                bone_slots: boneSlots.slice(),
                joints,
                parent: { ...parent }
            },
            weight_data: encodedWeights,
            conversion: {
                missing_mesh_keys: conversion?.missing || [],
                mismatched_meshes: conversion?.mismatch || []
            },
            validation: validation || null
        };
    }

    async function generate(item, state) {
        if (!item?.root || !state?.joints) throw new Error("No editable skeleton estimate is available for auto-rig generation.");
        if (item.autoRig) throw new Error("This asset already has a generated auto-rig.");
        if (activeWeightJobs.has(item)) throw new Error("Auto-rig weight generation is already in progress for this asset.");
        const sourceMeshes = collectMeshes(item);
        if (!sourceMeshes.length) throw new Error("No unskinned meshes are available for auto-rig binding.");
        const parent = state.rig_type === "nonhumanoid" ?
            { ...(state.parent || {}) } :
            { ...(window.Poser3DAutoRigSkeleton?.parent?.() || {}), ...(state.parent || {}) };
        const boneSlots = stateBoneSlots(state);
        if (boneSlots.length > 256) throw new Error(`Auto-rig generation supports at most 256 bones; received ${boneSlots.length}.`);
        const height = Math.max(Number(state.normalization?.height) || 1.7, 0.01);
        const segments = window.Poser3DAutoRigWeights.buildSegments(state.joints, parent, height, boneSlots);
        const job = {
            jobId: `autorig-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            boneCount: boneSlots.length,
            bodyHeight: height,
            segments,
            correctiveProfile: state.corrective_profile || (state.rig_type === "nonhumanoid" ? "generic" : "humanoid"),
            meshes: sourceMeshes.map((mesh) => ({
                key: mesh.key,
                positions: mesh.positions,
                indices: mesh.indices
            }))
        };
        const geometryHashByKey = new Map(sourceMeshes.map((mesh) => [mesh.key, mesh.geometryHash]));
        const weightTask = window.Poser3DAutoRigWeights.generateWithWorker(job);
        activeWeightJobs.set(item, weightTask);
        let weightResults;
        try {
            weightResults = await weightTask.promise;
        } finally {
            if (activeWeightJobs.get(item) === weightTask) activeWeightJobs.delete(item);
        }
        weightResults.forEach((mesh) => {
            mesh.geometry_hash = geometryHashByKey.get(mesh.key) || null;
        });
        const packed = window.Poser3DAutoRigWeights.packWeights(weightResults, boneSlots);
        const encodedWeights = window.Poser3DAutoRigWeights.encodePackedWeights(packed);
        const quantizedWeights = window.Poser3DAutoRigWeights.decodePackedWeights(encodedWeights)?.meshes || weightResults;
        const skeletonState = {
            bone_slots: boneSlots,
            joints: state.joints,
            parent
        };
        let conversion = null;
        try {
            conversion = applyRig(item, skeletonState, quantizedWeights);
            refreshRigState(item);
            const nonhumanoid = state.rig_type === "nonhumanoid";
            const probeSlots = nonhumanoid ? boneSlots.filter((slot) => parent[slot]).slice(0, 12) : null;
            const validation = window.Poser3DAutoRigValidation?.validate?.(item, {
                requireCanonical: !nonhumanoid,
                probeSlots
            }) || null;
            const payload = buildPayload(item, state, encodedWeights, conversion, validation);
            payload.finger_status = state.finger_status || null;
            cachePayload(payload);
            item.autoRig = payload;
            refreshRigState(item);
            return { item, payload, validation };
        } catch (error) {
            unbind(item);
            throw error;
        }
    }


    function captureGeneratedBonePose(item, payload) {
        const joints = payload?.skeleton?.joints || {};
        const parentMap = payload?.skeleton?.parent || {};
        const capture = new Map();
        item.root?.traverse?.((object) => {
            if (!object.isBone || !object.userData?.poser3dAutoRigBone) return;
            const joint = joints[object.name]?.position;
            const parent = parentMap[object.name];
            const parentJoint = parent ? joints[parent]?.position : null;
            const restLocal = joint ? new THREE.Vector3().fromArray(joint) : null;
            if (restLocal && parentJoint) restLocal.sub(new THREE.Vector3().fromArray(parentJoint));
            capture.set(object.name, {
                positionDelta: restLocal ? object.position.clone().sub(restLocal) : object.position.clone(),
                quaternion: object.quaternion.clone(),
                scale: object.scale.clone()
            });
        });
        return capture;
    }

    function restoreGeneratedBonePose(item, capture) {
        item.root?.traverse?.((object) => {
            if (!object.isBone || !object.userData?.poser3dAutoRigBone) return;
            const state = capture?.get(object.name);
            if (!state) return;
            object.position.add(state.positionDelta);
            object.quaternion.copy(state.quaternion);
            object.scale.copy(state.scale);
        });
        item.root?.updateMatrixWorld?.(true);
    }

    async function recomputeTargeted(item, state, changedSlots = []) {
        if (!item?.root || !item.autoRig) throw new Error("No generated auto-rig is available for targeted recomputation.");
        if (!state?.joints) throw new Error("No edited skeleton state is available for targeted recomputation.");
        const previousPayload = resolvePayload(item.autoRig);
        const decoded = window.Poser3DAutoRigWeights.decodePackedWeights(previousPayload?.weight_data);
        if (!decoded?.meshes?.length) throw new Error("Stored auto-rig weights could not be decoded.");
        const parent = state.rig_type === "nonhumanoid" || previousPayload.rig_type === "nonhumanoid" ?
            { ...(state.parent || {}) } :
            { ...(window.Poser3DAutoRigSkeleton?.parent?.() || {}), ...(state.parent || {}) };
        const boneSlots = stateBoneSlots(state, previousPayload.skeleton?.bone_slots || []);
        if (boneSlots.length > 256) throw new Error(`Auto-rig generation supports at most 256 bones; received ${boneSlots.length}.`);
        const changed = new Set((changedSlots || []).filter((slot) => state.joints[slot]));
        if (!changed.size) return { item, payload: item.autoRig, validation: item.autoRig.validation, targeted: true, updatedVertices: 0 };
        const targetSlots = new Set();
        changed.forEach((slot) => {
            targetSlots.add(slot);
            if (parent[slot]) targetSlots.add(parent[slot]);
        });
        const targetBoneIndices = boneSlots
            .map((slot, index) => ({ slot, index }))
            .filter((entry) => targetSlots.has(entry.slot))
            .map((entry) => entry.index);
        if (!targetBoneIndices.length) throw new Error("Edited joints are not part of the generated auto-rig skeleton.");

        const sourceMeshes = collectMeshes(item, true);
        const decodedByKey = new Map(decoded.meshes.map((mesh) => [mesh.key, mesh]));
        const missing = sourceMeshes.filter((mesh) => !decodedByKey.has(mesh.key)).map((mesh) => mesh.key);
        if (!sourceMeshes.length || missing.length) throw new Error("Generated auto-rig source meshes no longer match the stored weight data.");
        const height = Math.max(Number(state.normalization?.height) || Number(previousPayload.orientation?.normalization?.height) || 1.7, 0.01);
        const segments = window.Poser3DAutoRigWeights.buildSegments(state.joints, parent, height, boneSlots);
        const job = {
            jobId: `autorig-target-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            boneCount: boneSlots.length,
            bodyHeight: height,
            segments,
            correctiveProfile: state.corrective_profile || previousPayload.corrective_profile || (state.rig_type === "nonhumanoid" || previousPayload.rig_type === "nonhumanoid" ? "generic" : "humanoid"),
            target: {
                boneIndices: targetBoneIndices,
                radius: height * 0.18
            },
            meshes: sourceMeshes.map((mesh) => {
                const existing = decodedByKey.get(mesh.key);
                return {
                    key: mesh.key,
                    positions: mesh.positions,
                    indices: mesh.indices,
                    existingSkinIndices: existing.skinIndices,
                    existingSkinWeights: existing.rawSkinWeights || existing.skinWeights
                };
            })
        };
        const geometryHashByKey = new Map(sourceMeshes.map((mesh) => [mesh.key, mesh.geometryHash]));
        const weightTask = window.Poser3DAutoRigWeights.generateWithWorker(job);
        activeWeightJobs.set(item, weightTask);
        let weightResults;
        try {
            weightResults = await weightTask.promise;
            if (activeWeightJobs.get(item) !== weightTask || !payloadsEquivalent(item.autoRig, previousPayload)) {
                throw new Error("Discarded stale auto-rig rebind results.");
            }
        } finally {
            if (activeWeightJobs.get(item) === weightTask) activeWeightJobs.delete(item);
        }
        weightResults.forEach((mesh) => {
            mesh.geometry_hash = geometryHashByKey.get(mesh.key) || null;
        });
        const packed = window.Poser3DAutoRigWeights.packWeights(weightResults, boneSlots);
        const encodedWeights = window.Poser3DAutoRigWeights.encodePackedWeights(packed);
        const quantizedWeights = window.Poser3DAutoRigWeights.decodePackedWeights(encodedWeights)?.meshes || weightResults;
        const skeletonState = {
            bone_slots: boneSlots,
            joints: state.joints,
            parent
        };
        if (window.Poser3DAutoRigInspect?.active?.()?.item === item) window.Poser3DAutoRigInspect.disable();
        const posedBones = captureGeneratedBonePose(item, previousPayload);
        try {
            unbind(item);
            const conversion = applyRig(item, skeletonState, quantizedWeights);
            refreshRigState(item);
            const nonhumanoid = state.rig_type === "nonhumanoid" || previousPayload.rig_type === "nonhumanoid";
            const probeSlots = nonhumanoid ? boneSlots.filter((slot) => parent[slot]).slice(0, 12) : null;
            const validation = window.Poser3DAutoRigValidation?.validate?.(item, {
                requireCanonical: !nonhumanoid,
                probeSlots
            }) || null;
            restoreGeneratedBonePose(item, posedBones);
            const payload = buildPayload(item, state, encodedWeights, conversion, validation);
            payload.finger_status = state.finger_status || previousPayload.finger_status || null;
            payload.weight_generation = {
                targeted: true,
                changed_slots: [...changed],
                updated_vertices: weightResults.reduce((sum, mesh) => sum + (mesh.updatedVertexCount || 0), 0)
            };
            cachePayload(payload);
            item.autoRig = payload;
            refreshRigUi(item);
            return {
                item,
                payload,
                validation,
                targeted: true,
                updatedVertices: payload.weight_generation.updated_vertices
            };
        } catch (error) {
            try {
                if (restore(item, previousPayload)) restoreGeneratedBonePose(item, posedBones);
            } catch (restoreError) {
                console.warn("3D Poser auto-rig rollback failed:", restoreError);
            }
            throw error;
        }
    }

    function payloadsEquivalent(a, b) {
        return a?.schema === "poser3d-autorig/v1" && b?.schema === "poser3d-autorig/v1" &&
            a?.weight_data?.data === b?.weight_data?.data &&
            (a?.weight_data?.cache_key || "") === (b?.weight_data?.cache_key || "") &&
            JSON.stringify(a?.skeleton || null) === JSON.stringify(b?.skeleton || null) &&
            JSON.stringify(a?.weight_generation || null) === JSON.stringify(b?.weight_generation || null);
    }

    function restore(item, storedPayload, options = {}) {
        const payload = resolvePayload(storedPayload);
        if (!item?.root || payload?.schema !== "poser3d-autorig/v1" || ![1, 2].includes(Number(payload.algorithm_version))) return false;
        const decoded = window.Poser3DAutoRigWeights.decodePackedWeights(payload.weight_data);
        if (!decoded) return false;
        if (payloadsEquivalent(item.autoRig, payload)) return true;
        unbind(item);
        try {
            const conversion = applyRig(item, payload.skeleton, decoded.meshes);
            item.autoRig = cloneJson(payload);
            cachePayload(item.autoRig);
            item.root.updateMatrixWorld(true);
            if (options.deferRefresh !== true) refreshRigState(item);
            if (conversion.missing.length || conversion.mismatch.length) {
                item.autoRig.conversion = {
                    missing_mesh_keys: conversion.missing.slice(),
                    mismatched_meshes: conversion.mismatch.slice()
                };
            }
            return true;
        } catch (error) {
            console.warn("3D Poser auto-rig restore failed:", error);
            unbind(item);
            return false;
        }
    }

    function prepareSceneRestore(sceneData) {
        pendingSceneRestorePayloads.clear();
        (sceneData?.objects || []).forEach((objectState) => {
            if (!objectState?.auto_rig || !objectState.object_id) return;
            const payload = resolvePayload(objectState.auto_rig);
            if (payload) {
                cachePayload(payload);
                pendingSceneRestorePayloads.set(String(objectState.object_id), payload);
            }
        });
    }

    function consumeSceneRestore(item, options = {}) {
        const objectId = String(options.restoreObjectId || "");
        if (!objectId || !pendingSceneRestorePayloads.has(objectId)) return false;
        const payload = pendingSceneRestorePayloads.get(objectId);
        pendingSceneRestorePayloads.delete(objectId);
        return restore(item, payload, { deferRefresh: true });
    }

    function cancel(item) {
        activeWeightJobs.get(item)?.cancel?.();
    }

    function serialize(item) {
        return item?.autoRig ? cloneJson(item.autoRig) : null;
    }

    window.Poser3DAutoRigBinding = {
        generate,
        recomputeTargeted,
        restore,
        unbind,
        cancel,
        prepareSceneRestore,
        consumeSceneRestore,
        serialize,
        historyPayload,
        resolvePayload,
        cachePayload,
        active: (item) => item?.autoRig || null
    };
})();
