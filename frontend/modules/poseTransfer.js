// ============================================================
// POSE JSON TRANSFER — portable single-pose & library schemas
// ============================================================
(function () {
    "use strict";

    const POSE_SCHEMA = "poser3d-pose/v1";
    const LIBRARY_SCHEMA = "poser3d-pose-library/v1";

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
        const order = typeof rot[3] === "string" && /^[XYZ]{3}$/.test(rot[3]) ? rot[3] : "XYZ";
        return [x, y, z, order];
    }

    function normalizeBonesMap(bones) {
        if (!bones || typeof bones !== "object" || Array.isArray(bones)) return null;
        const normalized = {};
        Object.entries(bones).forEach(([name, entry]) => {
            if (!name || !entry || typeof entry !== "object") return;
            normalized[String(name)] = {
                pos: cleanVector(entry.pos, [0, 0, 0]),
                rot: cleanRotation(entry.rot),
                scl: cleanVector(entry.scl, [1, 1, 1])
            };
        });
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
                const cleanBones = normalizeBonesMap(entry?.bones || entry);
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
                    const cleanBones = normalizeBonesMap(entry?.bones || entry);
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
