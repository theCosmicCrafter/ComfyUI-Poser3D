// ============================================================
// POSE JSON TRANSFER — portable single-pose & library schemas
// ============================================================
(function () {
    "use strict";

    const POSE_SCHEMA = "poser3d-pose/v1";
    const LIBRARY_SCHEMA = "poser3d-pose-library/v1";
    const VALID_EULER_ORDERS = new Set(["XYZ", "YXZ", "ZXY", "ZYX", "YZX", "XZY"]);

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

    function buildSinglePosePayload(name, bones) {
        const cleanBones = normalizeBonesMap(bones);
        if (!cleanBones) return null;
        return {
            schema: POSE_SCHEMA,
            name: String(name || "Exported pose").trim() || "Exported pose",
            exported_at: new Date().toISOString(),
            bones: cleanBones
        };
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
        if (data.schema === POSE_SCHEMA) {
            const bones = normalizeBonesMap(data.bones);
            if (!bones) {
                return { ok: false, reason: "missing-bones", error: "Pose JSON contains no valid bone transforms." };
            }
            return {
                ok: true,
                kind: "pose",
                schema: POSE_SCHEMA,
                name: String(data.name || "Imported pose").trim() || "Imported pose",
                bones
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
        LIBRARY_SCHEMA,
        buildSinglePosePayload,
        buildLibraryPayload,
        parseAndValidate,
        downloadJSON
    };
})();
