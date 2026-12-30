// ============================================================
// SMART IMPORT & NUMERIC SCRUBBING
// ============================================================
(function () {
    "use strict";

    function parsePayload(payload) {
        if (typeof payload === "string") {
            try {
                const parsed = JSON.parse(payload);
                if (!parsed || typeof parsed !== "object") {
                    return { ok: false, reason: "invalid-json", error: "Parsed JSON is not an object" };
                }
                return { ok: true, data: parsed };
            } catch (err) {
                return { ok: false, reason: "invalid-json", error: err && err.message ? err.message : String(err) };
            }
        }
        if (payload && typeof payload === "object" && !Array.isArray(payload)) {
            return { ok: true, data: payload };
        }
        return { ok: false, reason: "invalid-json", error: "Payload must be a JSON string or object" };
    }

    function importJSON(payload, options = {}) {
        const parsed = parsePayload(payload);
        if (!parsed.ok) return parsed;

        const data = parsed.data;
        const schema = typeof data.schema === "string" ? data.schema : "";

        if (schema.startsWith("poser3d-scene/")) {
            if (schema !== "poser3d-scene/v1") {
                return { ok: false, reason: "unsupported-scene-schema", kind: "scene", schema };
            }
            if (typeof beginSceneRestore === "function") {
                beginSceneRestore(data);
                return { ok: true, kind: "scene", schema, async: true };
            }
            if (typeof restoreSceneState !== "function") {
                return { ok: false, reason: "missing-handler", kind: "scene", schema };
            }
            const res = restoreSceneState(data);
            return { ok: res !== false, kind: "scene", schema, result: res };
        }

        if (schema.startsWith("poser3d-pose/") || schema === "figurestudio.pose" || schema === "poser3d-pose-library/v1") {
            const kind = schema === "poser3d-pose-library/v1" ? "pose-library" : "pose";
            if (typeof window.SkeletonRig?.importPoseJSON !== "function") {
                return { ok: false, reason: "missing-handler", kind, schema };
            }
            const res = window.SkeletonRig.importPoseJSON(data, options);
            const ok = res && typeof res === "object" ? res.ok !== false : res !== false;
            return { ok, kind, schema, result: res };
        }

        if (schema === "poser3d-hand/v1") {
            const presetsApi = window.Poser3DPosePresets;
            let handRes = null;
            if (typeof presetsApi?.parseHandJSON === "function") {
                handRes = presetsApi.parseHandJSON(data);
                if (handRes && handRes.ok === false) {
                    return { ok: false, kind: "hand", schema, reason: handRes.reason || "invalid-hand", result: handRes };
                }
            }
            const handName = handRes?.name || data.name;
            if (typeof presetsApi?.saveCustomHand === "function" && handName) {
                const saveRes = presetsApi.saveCustomHand(handName, handRes?.preset || data.preset || handRes?.hand || data.hand || data);
                if (saveRes && saveRes.ok === false) {
                    return { ok: false, kind: "hand", schema, reason: "save-failed", error: saveRes.error, result: saveRes };
                }
                window.SkeletonRig?.refreshHandPresets?.();
            }
            return { ok: true, kind: "hand", schema, result: handRes || data };
        }

        if (schema === "poser3d-proportions/v1") {
            if (typeof window.Poser3DProportions?.apply !== "function") {
                return { ok: false, reason: "missing-handler", kind: "proportions", schema };
            }
            const target = options.item || (typeof activeItem !== "undefined" ? activeItem : null);
            const applyOpts = { ...options, markDirty: options.markDirty !== false };
            const res = window.Poser3DProportions.apply(target, data.proportions || data, applyOpts);
            const ok = res && typeof res === "object" ? res.ok !== false : res !== false;
            return { ok, kind: "proportions", schema, result: res };
        }

        if (schema === "poser3d-lighting/v1") {
            if (typeof window.Poser3DLightingPresets?.restore !== "function") {
                return { ok: false, reason: "missing-handler", kind: "lighting", schema };
            }
            const res = window.Poser3DLightingPresets.restore(data, options);
            const ok = res && typeof res === "object" ? res.ok !== false : res !== false;
            return { ok, kind: "lighting", schema, result: res };
        }

        return { ok: false, reason: "unsupported-schema", schema: schema || null };
    }

    function countDecimals(num) {
        const s = String(num);
        const idx = s.indexOf(".");
        return idx === -1 ? 0 : Math.min(s.length - idx - 1, 6);
    }

    function commitInputValue(input, nextVal, step, emitChange) {
        const min = input.min !== "" && Number.isFinite(Number(input.min)) ? Number(input.min) : -Infinity;
        const max = input.max !== "" && Number.isFinite(Number(input.max)) ? Number(input.max) : Infinity;
        const clamped = Math.min(max, Math.max(min, nextVal));
        const decimals = Math.max(countDecimals(step), 1);
        const rounded = Number(clamped.toFixed(decimals));
        input.value = String(rounded);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        if (emitChange) {
            input.dispatchEvent(new Event("change", { bubbles: true }));
        }
    }

    function attachNumericScrub(input, options = {}) {
        if (!input || input.disabled || input.dataset.scrubBound === "1") {
            return false;
        }
        input.dataset.scrubBound = "1";

        function getStep() {
            const attrStep = Number(input.step);
            if (Number.isFinite(attrStep) && attrStep > 0) return attrStep;
            const optStep = Number(options.step);
            return Number.isFinite(optStep) && optStep > 0 ? optStep : 1;
        }

        function getSnapStep(step) {
            const optSnap = Number(options.snapStep);
            return Number.isFinite(optSnap) && optSnap > 0 ? optSnap : step * 5;
        }

        input.addEventListener("pointerdown", (e) => {
            if (input.disabled || e.button !== 0) return;

            const startX = e.clientX;
            const startVal = Number(input.value);
            const baseVal = Number.isFinite(startVal) ? startVal : 0;
            const step = getStep();
            let dragging = false;
            let cancelled = false;

            function onMove(ev) {
                if (cancelled) return;
                const dx = ev.clientX - startX;
                if (!dragging && Math.abs(dx) < 2) return;
                dragging = true;

                const effStep = ev.shiftKey ? step * 0.1 : step;
                let nextVal = baseVal + (dx / 4) * effStep;
                if (ev.ctrlKey || ev.metaKey) {
                    const snap = getSnapStep(step);
                    nextVal = Math.round(nextVal / snap) * snap;
                }
                commitInputValue(input, nextVal, effStep, false);
            }

            function cleanup() {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
                window.removeEventListener("pointercancel", onUp);
                window.removeEventListener("keydown", onKeyDown);
            }

            function onKeyDown(ev) {
                if (ev.key === "Escape" && dragging) {
                    cancelled = true;
                    commitInputValue(input, baseVal, step, false);
                    cleanup();
                }
            }

            function onUp() {
                if (dragging && !cancelled) {
                    input.dispatchEvent(new Event("change", { bubbles: true }));
                }
                cleanup();
            }

            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
            window.addEventListener("pointercancel", onUp);
            window.addEventListener("keydown", onKeyDown);
        });

        input.addEventListener("wheel", (e) => {
            if (!e.altKey || input.disabled) return;
            e.preventDefault();
            const step = getStep();
            const current = Number(input.value);
            const baseVal = Number.isFinite(current) ? current : 0;
            const dir = e.deltaY < 0 ? 1 : -1;
            const effStep = e.shiftKey ? step * 0.1 : (e.ctrlKey || e.metaKey ? getSnapStep(step) : step);
            commitInputValue(input, baseVal + dir * effStep, effStep, true);
        }, { passive: false });

        return true;
    }

    function bindAllNumericInputs() {
        if (typeof document === "undefined") return;
        document.querySelectorAll('input[type="number"]').forEach((input) => {
            attachNumericScrub(input);
        });
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", bindAllNumericInputs, { once: true });
        } else {
            bindAllNumericInputs();
        }
    }

    window.Poser3DSmartImport = {
        importJSON,
        attachNumericScrub
    };
})();
