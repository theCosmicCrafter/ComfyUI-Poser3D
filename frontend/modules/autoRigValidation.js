// Validation for generated auto-rig skinning. Probes are synchronous, restore the
// exact bind pose, and never create history entries or a persistent render loop.
(function () {
    "use strict";

    function inspectMeshWeights(mesh) {
        const weights = mesh.geometry?.getAttribute?.("skinWeight");
        const indices = mesh.geometry?.getAttribute?.("skinIndex");
        const vertexCount = mesh.geometry?.getAttribute?.("position")?.count || 0;
        const report = {
            mesh: mesh.name || mesh.uuid,
            vertex_count: vertexCount,
            rows: 0,
            max_weight_error: 0,
            over_influence_count: 0,
            unweighted_count: 0,
            nan_count: 0,
            max_influences: 0,
            max_bind_error: 0
        };
        if (!weights || !indices || weights.itemSize < 4 || indices.itemSize < 4) {
            report.unweighted_count = vertexCount;
            return report;
        }
        const positions = mesh.geometry.getAttribute("position");
        if (positions?.array && mesh.skeleton) {
            mesh.skeleton.update?.();
            const skinned = new THREE.Vector3();
            const stride = Math.max(1, Math.floor(vertexCount / 256));
            for (let vertex = 0; vertex < vertexCount; vertex += stride) {
                mesh.boneTransform(vertex, skinned);
                const base = vertex * positions.itemSize;
                const dx = skinned.x - positions.array[base];
                const dy = skinned.y - positions.array[base + 1];
                const dz = skinned.z - positions.array[base + 2];
                report.max_bind_error = Math.max(report.max_bind_error, Math.sqrt(dx * dx + dy * dy + dz * dz));
            }
        }
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            let total = 0;
            let influences = 0;
            let invalid = false;
            for (let influence = 0; influence < 4; influence += 1) {
                const weight = weights.array[vertex * weights.itemSize + influence];
                if (!Number.isFinite(weight)) invalid = true;
                else {
                    total += weight;
                    if (weight > 1e-5) influences += 1;
                }
            }
            report.rows += 1;
            report.nan_count += invalid ? 1 : 0;
            report.max_weight_error = Math.max(report.max_weight_error, Math.abs(total - 1));
            report.max_influences = Math.max(report.max_influences, influences);
            report.over_influence_count += influences > 4 ? 1 : 0;
            report.unweighted_count += total <= 1e-6 ? 1 : 0;
        }
        return report;
    }

    function captureBoneTransforms(root) {
        const transforms = [];
        root.traverse((object) => {
            if (!object.isBone) return;
            transforms.push({
                bone: object,
                position: object.position.clone(),
                quaternion: object.quaternion.clone(),
                scale: object.scale.clone()
            });
        });
        return transforms;
    }

    function restoreBoneTransforms(transforms) {
        transforms.forEach((entry) => {
            entry.bone.position.copy(entry.position);
            entry.bone.quaternion.copy(entry.quaternion);
            entry.bone.scale.copy(entry.scale);
        });
    }

    function skinnedMeshes(root) {
        const meshes = [];
        root?.traverse?.((object) => {
            if (object.isSkinnedMesh && object.userData?.poser3dAutoRigMesh) meshes.push(object);
        });
        return meshes;
    }

    function influencedVertexSamples(mesh, bone, maximum = 24) {
        const boneIndex = mesh.skeleton?.bones?.indexOf(bone) ?? -1;
        const skinIndices = mesh.geometry?.getAttribute?.("skinIndex");
        const skinWeights = mesh.geometry?.getAttribute?.("skinWeight");
        const count = mesh.geometry?.getAttribute?.("position")?.count || 0;
        if (boneIndex < 0 || !skinIndices || !skinWeights) return { indices: [], count: 0 };
        const matches = [];
        for (let vertex = 0; vertex < count; vertex += 1) {
            for (let influence = 0; influence < 4; influence += 1) {
                const offset = vertex * skinIndices.itemSize + influence;
                if (skinIndices.array[offset] === boneIndex && skinWeights.array[offset] > 1e-4) {
                    matches.push(vertex);
                    break;
                }
            }
        }
        if (!matches.length) return { indices: [], count: 0 };
        const stride = Math.max(1, Math.floor(matches.length / maximum));
        const indices = [];
        for (let index = 0; index < matches.length && indices.length < maximum; index += stride) {
            indices.push(matches[index]);
        }
        return { indices, count: matches.length };
    }

    function probeBend(root, meshes, slot) {
        const bone = root.getObjectByName(slot);
        if (!bone?.isBone) return null;
        const before = captureBoneTransforms(root);
        const samples = [];
        const edgeSamples = [];
        const rest = new THREE.Vector3();
        const restB = new THREE.Vector3();
        const posed = new THREE.Vector3();
        const posedB = new THREE.Vector3();
        let influencedVertices = 0;
        meshes.forEach((mesh) => {
            mesh.skeleton?.update?.();
            const count = mesh.geometry.getAttribute("position")?.count || 0;
            const influenced = influencedVertexSamples(mesh, bone);
            influencedVertices += influenced.count;
            const stride = Math.max(1, Math.floor(count / 24));
            const vertexIndices = influenced.indices.length ?
                influenced.indices :
                Array.from({ length: Math.ceil(count / stride) }, (_, index) => index * stride).filter((vertex) => vertex < count);
            vertexIndices.forEach((vertex) => {
                mesh.boneTransform(vertex, rest);
                samples.push({ mesh, vertex, rest: rest.clone() });
            });
            const index = mesh.geometry.index;
            const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(count / 3);
            const triangleStride = Math.max(1, Math.floor(triangleCount / 8));
            for (let triangle = 0; triangle < triangleCount && edgeSamples.length < 96; triangle += triangleStride) {
                const a = index ? index.getX(triangle * 3) : triangle * 3;
                const b = index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1;
                if (a >= count || b >= count) continue;
                mesh.boneTransform(a, rest);
                mesh.boneTransform(b, restB);
                const restLength = rest.distanceTo(restB);
                if (restLength > 1e-7) edgeSamples.push({ mesh, a, b, restLength });
            }
        });
        const axis = /Leg|Foot|Spine|Neck|Head/.test(slot) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
        bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, 0.18));
        root.updateMatrixWorld(true);
        let maximumDisplacement = 0;
        let minimumDisplacement = Infinity;
        meshes.forEach((mesh) => mesh.skeleton?.update?.());
        samples.forEach((sample) => {
            sample.mesh.boneTransform(sample.vertex, posed);
            const displacement = sample.rest.distanceTo(posed);
            maximumDisplacement = Math.max(maximumDisplacement, displacement);
            minimumDisplacement = Math.min(minimumDisplacement, displacement);
        });
        let maximumStretch = 1;
        let minimumStretch = 1;
        edgeSamples.forEach((sample) => {
            sample.mesh.boneTransform(sample.a, posed);
            sample.mesh.boneTransform(sample.b, posedB);
            const ratio = posed.distanceTo(posedB) / sample.restLength;
            if (Number.isFinite(ratio)) {
                maximumStretch = Math.max(maximumStretch, ratio);
                minimumStretch = Math.min(minimumStretch, ratio);
            }
        });
        restoreBoneTransforms(before);
        root.updateMatrixWorld(true);
        meshes.forEach((mesh) => mesh.skeleton?.update?.());
        return {
            slot,
            maximum_displacement: +maximumDisplacement.toFixed(5),
            minimum_displacement: Number.isFinite(minimumDisplacement) ? +minimumDisplacement.toFixed(5) : 0,
            maximum_stretch: +maximumStretch.toFixed(4),
            minimum_stretch: +minimumStretch.toFixed(4),
            influenced_vertices: influencedVertices,
            moved: influencedVertices > 0 && maximumDisplacement > 1e-5
        };
    }

    function validate(item, options = {}) {
        const meshes = skinnedMeshes(item?.root);
        const meshReports = meshes.map(inspectMeshWeights);
        const totals = meshReports.reduce((sum, report) => {
            sum.vertex_count += report.vertex_count;
            sum.unweighted_count += report.unweighted_count;
            sum.nan_count += report.nan_count;
            sum.max_weight_error = Math.max(sum.max_weight_error, report.max_weight_error);
            sum.max_influences = Math.max(sum.max_influences, report.max_influences);
            sum.max_bind_error = Math.max(sum.max_bind_error, report.max_bind_error);
            return sum;
        }, { vertex_count: 0, unweighted_count: 0, nan_count: 0, max_weight_error: 0, max_influences: 0, max_bind_error: 0 });

        const defaultProbeSlots = [
            "LeftArm", "LeftForeArm", "LeftHand",
            "RightArm", "RightForeArm", "RightHand",
            "LeftUpLeg", "LeftLeg", "LeftFoot",
            "RightUpLeg", "RightLeg", "RightFoot"
        ];
        const probeSlots = Array.isArray(options.probeSlots) && options.probeSlots.length ? options.probeSlots : defaultProbeSlots;
        const requireCanonical = options.requireCanonical !== false;
        const rootPositionBefore = item?.root?.position?.clone?.() || null;
        const rootQuaternionBefore = item?.root?.quaternion?.clone?.() || null;
        const probes = probeSlots.map((slot) => probeBend(item.root, meshes, slot)).filter(Boolean);
        const floorDelta = item?.root && rootPositionBefore ? item.root.position.distanceTo(rootPositionBefore) : 0;
        const rotationDelta = item?.root && rootQuaternionBefore ? item.root.quaternion.angleTo(rootQuaternionBefore) : 0;
        const coverage = requireCanonical ? (item?.humanoidRig?.summary?.() || null) : null;
        const issues = [];
        if (!meshes.length) issues.push("no_generated_skinned_meshes");
        if (totals.unweighted_count) issues.push("unweighted_vertices");
        if (totals.nan_count) issues.push("nan_skin_weights");
        if (totals.max_influences > 4) issues.push("too_many_influences");
        if (totals.max_weight_error > 0.002) issues.push("weight_rows_not_normalized");
        if (totals.max_bind_error > 0.002) issues.push("bind_pose_mesh_displacement");
        probes.forEach((probe) => {
            if (!probe.moved) issues.push(`probe_no_motion_${probe.slot}`);
        });
        if (requireCanonical && coverage?.missing_required?.length) issues.push("canonical_required_slots_missing");
        if (floorDelta > 1e-7 || rotationDelta > 1e-7) issues.push("probe_floor_transform_changed");
        return {
            schema: "poser3d-autorig-validation/v1",
            passed: issues.length === 0,
            issues,
            totals,
            meshes: meshReports,
            probes,
            canonical_coverage: coverage,
            floor_y: item?.root ? +item.root.position.y.toFixed(5) : 0,
            floor_delta: +floorDelta.toFixed(8),
            rotation_delta: +rotationDelta.toFixed(8)
        };
    }

    window.Poser3DAutoRigValidation = {
        validate,
        inspectMeshWeights
    };
})();
