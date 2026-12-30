// ============================================================
// POSE JSON TRANSFER — portable single-pose & library schemas
// v2 keeps exact raw bone transforms for lossless same-rig restore and adds
// canonical rest-space slot deltas for cross-rig transfer.
// ============================================================
(function () {
    "use strict";

    const POSE_SCHEMA_V1 = "poser3d-pose/v1";
    const POSE_SCHEMA = "poser3d-pose/v2";
    const LIBRARY_SCHEMA = "poser3d-pose-library/v1";
    const VALID_EULER_ORDERS = new Set(["XYZ", "YXZ", "ZXY", "ZYX", "YZX", "XZY"]);
    const FIGURESTUDIO_POSE_SCHEMA = "figurestudio.pose";
    const CANONICAL_FORMAT = "poser3d-canonical-rest-delta/v2";
    const FIGURESTUDIO_CANONICAL_FORMAT = "figurestudio-character-rest-delta/v1";

    function cleanVector(vec, fallback) {
        if (!Array.isArray(vec) || vec.length < 3) return fallback.slice();
        const out = vec.slice(0, 3).map((v, idx) => (Number.isFinite(Number(v)) ? Number(v) : fallback[idx]));
        return out;
    }

    function cleanRotation(rot) {
        if (!Array.isArray(rot) || rot.length < 3) return [0, 0, 0, "XYZ"];
        const x = Number.isFinite(Number(rot[0])) ? Number(rot[0]) : 0;
        const y = Number.isFinite(Number(rot[1])) ? Number(rot[1]) : 0;
        const z = Number.isFinite(Number(rot[2])) ? Number(rot[2]) : 0;
        if (rot[3] !== undefined && rot[3] !== null) {
            const candidate = String(rot[3]);
            if (!VALID_EULER_ORDERS.has(candidate)) return null;
            return [x, y, z, candidate];
        }
        return [x, y, z, "XYZ"];
    }

    function extractPoseBones(entry) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
        if (
            entry.bones &&
            typeof entry.bones === "object" &&
            !Array.isArray(entry.bones) &&
            !(Array.isArray(entry.bones.pos) && Array.isArray(entry.bones.rot))
        ) {
            return entry.bones;
        }
        return entry;
    }

    function cleanQuaternion(value) {
        if (!Array.isArray(value) || value.length < 4) return null;
        const q = value.slice(0, 4).map((component) => Number(component));
        if (!q.every(Number.isFinite)) return null;
        const length = Math.hypot(q[0], q[1], q[2], q[3]);
        if (length < 1e-8) return [0, 0, 0, 1];
        return q.map((component) => component / length);
    }

    function normalizeBonesMap(bones) {
        if (!bones || typeof bones !== "object" || Array.isArray(bones)) return null;
        const normalized = {};
        for (const [name, entry] of Object.entries(bones)) {
            if (!name || !entry || typeof entry !== "object") continue;
            const rot = cleanRotation(entry.rot);
            if (!rot) return null;
            normalized[String(name)] = {
                pos: cleanVector(entry.pos, [0, 0, 0]),
                rot,
                scl: cleanVector(entry.scl, [1, 1, 1])
            };
        }
        return Object.keys(normalized).length ? normalized : null;
    }

    function normalizeCanonicalSlots(slots) {
        if (!slots || typeof slots !== "object" || Array.isArray(slots)) return null;
        const normalized = {};
        Object.entries(slots).forEach(([slot, quaternion]) => {
            const clean = cleanQuaternion(quaternion);
            if (slot && clean) normalized[String(slot)] = clean;
        });
        return Object.keys(normalized).length ? normalized : null;
    }

    function normalizeCanonicalPose(canonical) {
        if (!canonical || typeof canonical !== "object" || Array.isArray(canonical)) return null;
        const slots = normalizeCanonicalSlots(canonical.slots || canonical.bones);
        if (!slots) return null;
        return {
            format: typeof canonical.format === "string" ? canonical.format : CANONICAL_FORMAT,
            slots,
            hips_offset: cleanVector(canonical.hips_offset || canonical.hipsPosition, [0, 0, 0]),
            hips_offset_space: typeof canonical.hips_offset_space === "string" ? canonical.hips_offset_space : "hips-parent-local",
            reference_length: Number.isFinite(Number(canonical.reference_length)) ? Number(canonical.reference_length) : null
        };
    }

    function mirrorSlot(slot) {
        if (slot.startsWith("Left")) return `Right${slot.slice(4)}`;
        if (slot.startsWith("Right")) return `Left${slot.slice(5)}`;
        return null;
    }

    function characterBasisQuaternion(humanoidRig) {
        if (!humanoidRig || typeof THREE === "undefined") return new THREE.Quaternion();
        const x = (humanoidRig.charLeftWorld || new THREE.Vector3(1, 0, 0)).clone();
        const y = (humanoidRig.restUpWorld || new THREE.Vector3(0, 1, 0)).clone();
        const z = (humanoidRig.restForwardWorld || new THREE.Vector3(0, 0, 1)).clone();
        if (x.lengthSq() < 1e-8 || y.lengthSq() < 1e-8 || z.lengthSq() < 1e-8) return new THREE.Quaternion();
        x.normalize();
        y.normalize();
        z.normalize();
        y.addScaledVector(z, -y.dot(z)).normalize();
        x.crossVectors(y, z).normalize();
        z.crossVectors(x, y).normalize();
        return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).normalize();
    }



    function transformVectorByMatrix(matrix, vector) {
        const origin = new THREE.Vector3().applyMatrix4(matrix);
        return vector.clone().applyMatrix4(matrix).sub(origin);
    }

    function inverseTransformVectorByMatrix(matrix, vector) {
        return transformVectorByMatrix(matrix.clone().invert(), vector);
    }

    function rootRestMatrixWorld(humanoidRig) {
        return humanoidRig.rootRestMatrixWorld ? humanoidRig.rootRestMatrixWorld.clone() : new THREE.Matrix4();
    }

    function restWorldPosition(humanoidRig, slot) {
        const bone = humanoidRig.getBone(slot);
        const rest = bone && humanoidRig.restPoseByUuid?.[bone.uuid];
        return rest ? rest.worldPosition.clone() : null;
    }

    function canonicalReferenceLength(humanoidRig) {
        const legLengths = ["Left", "Right"].map((side) => {
            const thigh = restWorldPosition(humanoidRig, `${side}UpLeg`);
            const knee = restWorldPosition(humanoidRig, `${side}Leg`);
            const ankle = restWorldPosition(humanoidRig, `${side}Foot`);
            if (!thigh || !knee || !ankle) return 0;
            return thigh.distanceTo(knee) + knee.distanceTo(ankle);
        }).filter((length) => length > 1e-6);
        if (legLengths.length) {
            return legLengths.reduce((sum, length) => sum + length, 0) / legLengths.length;
        }
        const hips = restWorldPosition(humanoidRig, "Hips");
        const head = restWorldPosition(humanoidRig, "Head") || restWorldPosition(humanoidRig, "Neck");
        const fallback = hips && head ? hips.distanceTo(head) : 0;
        return Math.max(fallback, 1e-6);
    }

    function serializeCanonicalPose(humanoidRig) {
        if (!humanoidRig || typeof THREE === "undefined") return null;
        const slots = {};
        const characterBasis = characterBasisQuaternion(humanoidRig);
        const characterBasisInverse = characterBasis.clone().invert();
        Object.keys(humanoidRig.frames || {}).forEach((slot) => {
            const bone = humanoidRig.getBone(slot);
            const rest = bone && humanoidRig.restPoseByUuid?.[bone.uuid];
            if (!bone || !rest) return;
            const localDelta = rest.localQuaternion.clone().invert().multiply(bone.quaternion).normalize();
            const worldDelta = rest.worldQuaternion.clone()
                .multiply(localDelta)
                .multiply(rest.worldQuaternion.clone().invert())
                .normalize();
            const canonicalDelta = characterBasisInverse.clone()
                .multiply(worldDelta)
                .multiply(characterBasis)
                .normalize();
            slots[slot] = [canonicalDelta.x, canonicalDelta.y, canonicalDelta.z, canonicalDelta.w];
        });
        if (!Object.keys(slots).length) return null;
        const hips = humanoidRig.getBone("Hips");
        const hipsRest = hips && humanoidRig.restPoseByUuid?.[hips.uuid];
        const referenceLength = canonicalReferenceLength(humanoidRig);
        let hipsOffset = [0, 0, 0];
        if (hips && hipsRest && humanoidRig.root) {
            humanoidRig.root.updateMatrixWorld(true);
            hips.updateWorldMatrix(true, false);
            const restRootMatrix = rootRestMatrixWorld(humanoidRig);
            const currentHipRootLocal = hips.getWorldPosition(new THREE.Vector3())
                .applyMatrix4(humanoidRig.root.matrixWorld.clone().invert());
            const restHipRootLocal = hipsRest.worldPosition.clone()
                .applyMatrix4(restRootMatrix.clone().invert());
            const rootLocalOffset = currentHipRootLocal.sub(restHipRootLocal);
            const worldOffset = transformVectorByMatrix(restRootMatrix, rootLocalOffset);
            worldOffset.applyQuaternion(characterBasisInverse).divideScalar(referenceLength);
            hipsOffset = [worldOffset.x, worldOffset.y, worldOffset.z];
        }
        return {
            format: CANONICAL_FORMAT,
            slots,
            hips_offset: hipsOffset,
            hips_offset_space: "canonical-normalized",
            reference_length: referenceLength
        };
    }

    const FALLBACK_REGION_SLOTS = {
        head_neck: ["Neck", "Head"],
        torso: ["Spine", "Spine1", "Spine2"],
        hips: ["Hips"],
        left_arm: ["LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand"],
        right_arm: ["RightShoulder", "RightArm", "RightForeArm", "RightHand"],
        left_hand: [
            "LeftHandThumb1", "LeftHandThumb2", "LeftHandThumb3",
            "LeftHandIndex1", "LeftHandIndex2", "LeftHandIndex3",
            "LeftHandMiddle1", "LeftHandMiddle2", "LeftHandMiddle3",
            "LeftHandRing1", "LeftHandRing2", "LeftHandRing3",
            "LeftHandPinky1", "LeftHandPinky2", "LeftHandPinky3"
        ],
        right_hand: [
            "RightHandThumb1", "RightHandThumb2", "RightHandThumb3",
            "RightHandIndex1", "RightHandIndex2", "RightHandIndex3",
            "RightHandMiddle1", "RightHandMiddle2", "RightHandMiddle3",
            "RightHandRing1", "RightHandRing2", "RightHandRing3",
            "RightHandPinky1", "RightHandPinky2", "RightHandPinky3"
        ],
        left_leg: ["LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase"],
        right_leg: ["RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"]
    };

    function resolveAllowedSlots(regions) {
        if (!regions) return null;
        if (window.Poser3DPosePresets && typeof window.Poser3DPosePresets.slotsForRegions === "function") {
            return window.Poser3DPosePresets.slotsForRegions(regions);
        }
        const ids = regions instanceof Set
            ? Array.from(regions)
            : (Array.isArray(regions) ? regions : [regions]);
        if (ids.length === 0) return null;
        const allowed = new Set();
        ids.forEach((id) => {
            const list = FALLBACK_REGION_SLOTS[id];
            if (Array.isArray(list)) list.forEach((slot) => allowed.add(slot));
        });
        return allowed;
    }

    function applyCanonicalPose(humanoidRig, canonical, options = {}) {
        if (!humanoidRig || typeof THREE === "undefined") return { ok: false, applied: 0, reason: "no-humanoid-rig" };
        const normalized = normalizeCanonicalPose(canonical);
        if (!normalized) return { ok: false, applied: 0, reason: "missing-canonical-slots" };
        const mirrored = options.mirrored === true;
        const strength = THREE.MathUtils.clamp(Number.isFinite(Number(options.strength)) ? Number(options.strength) : 1, 0, 1);
        const allowedSlots = resolveAllowedSlots(options.regions);
        const allowHipsOffset = !allowedSlots || allowedSlots.has("Hips");
        const useCharacterBasis = normalized.format !== FIGURESTUDIO_CANONICAL_FORMAT;
        const characterBasis = useCharacterBasis ? characterBasisQuaternion(humanoidRig) : new THREE.Quaternion();
        const characterBasisInverse = characterBasis.clone().invert();
        let applied = 0;

        Object.entries(normalized.slots).forEach(([sourceSlot, quaternionArray]) => {
            const targetSlot = mirrored ? (mirrorSlot(sourceSlot) || sourceSlot) : sourceSlot;
            if (allowedSlots && !allowedSlots.has(targetSlot)) return;
            const bone = humanoidRig.getBone(targetSlot);
            const rest = bone && humanoidRig.restPoseByUuid?.[bone.uuid];
            if (!bone || !rest) return;
            const canonicalDelta = new THREE.Quaternion().fromArray(quaternionArray).normalize();
            if (mirrored) {
                canonicalDelta.set(canonicalDelta.x, -canonicalDelta.y, -canonicalDelta.z, canonicalDelta.w).normalize();
            }
            const worldDelta = useCharacterBasis
                ? characterBasis.clone().multiply(canonicalDelta).multiply(characterBasisInverse).normalize()
                : canonicalDelta;
            const localDelta = rest.worldQuaternion.clone().invert()
                .multiply(worldDelta)
                .multiply(rest.worldQuaternion)
                .normalize();
            const targetQuaternion = rest.localQuaternion.clone().multiply(localDelta).normalize();
            if (strength >= 0.999) bone.quaternion.copy(targetQuaternion);
            else bone.quaternion.slerp(targetQuaternion, strength).normalize();
            applied += 1;
        });

        const hips = humanoidRig.getBone("Hips");
        const hipsRest = hips && humanoidRig.restPoseByUuid?.[hips.uuid];
        if (allowHipsOffset && applied > 0 && hips && hipsRest && Array.isArray(normalized.hips_offset)) {
            let targetPosition;
            if (normalized.format === CANONICAL_FORMAT && normalized.hips_offset_space === "canonical-normalized") {
                const canonicalOffset = new THREE.Vector3(
                    mirrored ? -normalized.hips_offset[0] : normalized.hips_offset[0],
                    normalized.hips_offset[1],
                    normalized.hips_offset[2]
                ).multiplyScalar(canonicalReferenceLength(humanoidRig));
                const worldOffset = canonicalOffset.applyQuaternion(characterBasis);
                const restRootMatrix = rootRestMatrixWorld(humanoidRig);
                const rootLocalOffset = inverseTransformVectorByMatrix(restRootMatrix, worldOffset);
                let localOffset = rootLocalOffset;
                if (hips.parent && humanoidRig.root) {
                    humanoidRig.root.updateMatrixWorld(true);
                    hips.parent.updateWorldMatrix(true, false);
                    const parentRelativeToRoot = humanoidRig.root.matrixWorld.clone().invert()
                        .multiply(hips.parent.matrixWorld);
                    localOffset = inverseTransformVectorByMatrix(parentRelativeToRoot, rootLocalOffset);
                }
                targetPosition = hipsRest.localPosition.clone().add(localOffset);
            } else {
                targetPosition = new THREE.Vector3(
                    hipsRest.localPosition.x + (mirrored ? -normalized.hips_offset[0] : normalized.hips_offset[0]),
                    hipsRest.localPosition.y + normalized.hips_offset[1],
                    hipsRest.localPosition.z + normalized.hips_offset[2]
                );
            }
            if (strength >= 0.999) hips.position.copy(targetPosition);
            else hips.position.lerp(targetPosition, strength);
        }

        humanoidRig.root?.updateMatrixWorld?.(true);
        return { ok: applied > 0, applied, reason: applied ? null : "no-matching-slots" };
    }

    function buildSinglePosePayload(name, bones, humanoidRig) {
        const cleanBones = normalizeBonesMap(bones);
        if (!cleanBones) return null;
        const canonical = serializeCanonicalPose(humanoidRig);
        const rigSignature = computeRigSignature(humanoidRig);
        return {
            schema: POSE_SCHEMA,
            name: String(name || "Exported pose").trim() || "Exported pose",
            exported_at: new Date().toISOString(),
            rig_signature: rigSignature || undefined,
            bones: cleanBones,
            canonical
        };
    }

    function computeRigSignature(humanoidRig) {
        if (!humanoidRig || !humanoidRig.restPoseByUuid) return null;
        const entries = [];
        const slotNames = Object.keys(humanoidRig.slots || humanoidRig.frames || {}).sort();
        slotNames.forEach((slot) => {
            const bone = typeof humanoidRig.getBone === "function"
                ? humanoidRig.getBone(slot)
                : humanoidRig.slots?.[slot];
            const rest = bone && humanoidRig.restPoseByUuid[bone.uuid];
            if (!rest) return;
            const q = rest.localQuaternion;
            const p = rest.localPosition;
            entries.push(
                `${slot}:${bone.name || ""}:${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}:${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)},${q.w.toFixed(3)}`
            );
        });
        if (!entries.length) return null;
        let hash = 2166136261;
        const text = entries.join("|");
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return `rig-${(hash >>> 0).toString(16)}`;
    }

    function buildLibraryPayload(poses, groups) {
        const cleanPoses = {};
        if (poses && typeof poses === "object" && !Array.isArray(poses)) {
            Object.entries(poses).forEach(([name, entry]) => {
                const cleanBones = normalizeBonesMap(extractPoseBones(entry));
                if (cleanBones) cleanPoses[String(name)] = cleanBones;
            });
        }
        const cleanGroups = {};
        if (groups && typeof groups === "object" && !Array.isArray(groups)) {
            Object.entries(groups).forEach(([name, list]) => {
                if (Array.isArray(list)) {
                    cleanGroups[String(name)] = list.map((b) => String(b)).filter(Boolean);
                }
            });
        }
        return {
            schema: LIBRARY_SCHEMA,
            exported_at: new Date().toISOString(),
            poses: cleanPoses,
            groups: cleanGroups
        };
    }

    function parseAndValidate(payload) {
        let data = payload;
        if (typeof payload === "string") {
            try {
                data = JSON.parse(payload);
            } catch (error) {
                return { ok: false, reason: "invalid-json", error: error?.message || "Invalid JSON" };
            }
        }
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            return { ok: false, reason: "invalid-payload", error: "Pose JSON must be an object." };
        }
        if (data.schema === POSE_SCHEMA_V1 || data.schema === POSE_SCHEMA) {
            const bones = normalizeBonesMap(data.bones);
            if (!bones) {
                return { ok: false, reason: "missing-bones", error: "Pose JSON contains no valid bone transforms." };
            }
            const canonical = data.schema === POSE_SCHEMA ? normalizeCanonicalPose(data.canonical) : null;
            return {
                ok: true,
                kind: "pose",
                schema: data.schema,
                name: String(data.name || "Imported pose").trim() || "Imported pose",
                rig_signature: typeof data.rig_signature === "string" && data.rig_signature.trim() ? data.rig_signature.trim() : null,
                bones,
                canonical
            };
        }
        if (data.schema === FIGURESTUDIO_POSE_SCHEMA) {
            const slots = normalizeCanonicalSlots(data.bones);
            if (!slots) {
                return { ok: false, reason: "missing-bones", error: "FigureStudio pose contains no valid canonical bone rotations." };
            }
            return {
                ok: true,
                kind: "pose",
                schema: FIGURESTUDIO_POSE_SCHEMA,
                name: String(data.name || "FigureStudio pose").trim() || "FigureStudio pose",
                bones: null,
                canonical: {
                    format: FIGURESTUDIO_CANONICAL_FORMAT,
                    slots,
                    hips_offset: cleanVector(data.hipsPosition, [0, 0, 0])
                }
            };
        }
        if (data.schema === LIBRARY_SCHEMA) {
            const poses = {};
            if (data.poses && typeof data.poses === "object" && !Array.isArray(data.poses)) {
                Object.entries(data.poses).forEach(([name, entry]) => {
                    const cleanBones = normalizeBonesMap(extractPoseBones(entry));
                    if (cleanBones) poses[String(name)] = cleanBones;
                });
            }
            const groups = {};
            if (data.groups && typeof data.groups === "object" && !Array.isArray(data.groups)) {
                Object.entries(data.groups).forEach(([name, list]) => {
                    if (Array.isArray(list)) groups[String(name)] = list.map((b) => String(b)).filter(Boolean);
                });
            }
            if (!Object.keys(poses).length && !Object.keys(groups).length) {
                return { ok: false, reason: "empty-library", error: "Pose library JSON contains no poses or groups." };
            }
            return {
                ok: true,
                kind: "library",
                schema: LIBRARY_SCHEMA,
                poses,
                groups
            };
        }
        return {
            ok: false,
            reason: "unsupported-schema",
            error: `Unsupported pose JSON schema: ${String(data.schema || "none")}`
        };
    }

    function downloadJSON(filename, data) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    window.Poser3DPoseTransfer = {
        POSE_SCHEMA,
        POSE_SCHEMA_V1,
        LIBRARY_SCHEMA,
        FIGURESTUDIO_POSE_SCHEMA,
        CANONICAL_FORMAT,
        FIGURESTUDIO_CANONICAL_FORMAT,
        serializeCanonicalPose,
        computeRigSignature,
        applyCanonicalPose,
        buildSinglePosePayload,
        buildLibraryPayload,
        parseAndValidate,
        downloadJSON
    };
})();
