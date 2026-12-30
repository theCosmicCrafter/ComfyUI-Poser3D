// ============================================================
// VIDEO SEQUENCE TIMELINE — Keyframe SLERP, Procedural Cycles, BVH, & Batch Export
// ============================================================
(function () {
    "use strict";

    const PASS_ORDER = ["openpose", "depth", "shaded_mesh", "normal", "line_art", "optical_flow"];
    const UPLOAD_BATCH_SIZE = 8;
    const FLOOR_EXEMPT_RE = /lying|prone|back|side|swim/i;

    const MOTION_PRESETS = {
        walk_cycle: [
            { pose: "Walking", mirror: false },
            { pose: "Attention", mirror: false },
            { pose: "Walking", mirror: true },
            { pose: "Attention", mirror: false }
        ],
        run_cycle: [
            { pose: "Running", mirror: false },
            { pose: "Lunge", mirror: false },
            { pose: "Running", mirror: true },
            { pose: "Lunge", mirror: true }
        ],
        idle_breathe: [
            { pose: "A-Pose / Relaxed", mirror: false },
            { pose: "Hands on Hips", mirror: false },
            { pose: "A-Pose / Relaxed", mirror: false }
        ],
        dance_groove: [
            { pose: "A-Pose / Relaxed", mirror: false },
            { pose: "Dance / Contrapposto", mirror: false },
            { pose: "Arms Raised", mirror: false },
            { pose: "Dance / Contrapposto", mirror: true },
            { pose: "A-Pose / Relaxed", mirror: false }
        ],
        fight_combo: [
            { pose: "Guard / Boxing", mirror: false },
            { pose: "Lunge", mirror: false },
            { pose: "Guard / Boxing", mirror: true },
            { pose: "Pointing Forward", mirror: false },
            { pose: "Guard / Boxing", mirror: false }
        ],
        wave_loop: [
            { pose: "A-Pose / Relaxed", mirror: false },
            { pose: "Waving", mirror: false },
            { pose: "Waving", mirror: true },
            { pose: "A-Pose / Relaxed", mirror: false }
        ],
        sit_stand: [
            { pose: "A-Pose / Relaxed", mirror: false },
            { pose: "Crouching", mirror: false },
            { pose: "Seated", mirror: false },
            { pose: "Crouching", mirror: false },
            { pose: "A-Pose / Relaxed", mirror: false }
        ],
        action_showcase: [
            { pose: "A-Pose / Relaxed", mirror: false },
            { pose: "Waving", mirror: false },
            { pose: "Arms Raised", mirror: false },
            { pose: "Guard / Boxing", mirror: false },
            { pose: "Dance / Contrapposto", mirror: false },
            { pose: "A-Pose / Relaxed", mirror: false }
        ]
    };

    const state = {
        keyframes: [],
        frameCount: 39,
        fps: 24,
        currentFrame: 0,
        playing: false,
        sourceMode: "keyframes", // "keyframes" | "clip"
        easing: "ease_in_out",   // "ease_in_out" | "linear" | "ease_in" | "ease_out"
        animateCamera: true,
        groundFeet: true,
        exporting: false,
        exportAbort: false,
        lastSequenceId: ""
    };

    const tmpVecA = new THREE.Vector3();
    const tmpVecB = new THREE.Vector3();
    const tmpVecOut = new THREE.Vector3();
    const tmpQuatA = new THREE.Quaternion();
    const tmpQuatB = new THREE.Quaternion();
    const tmpBox = new THREE.Box3();

    function clampFrame(frame) {
        const maxFrame = Math.max(0, state.frameCount - 1);
        const n = Number(frame);
        if (!Number.isFinite(n)) return 0;
        return Math.max(0, Math.min(maxFrame, n));
    }

    function applyEasing(u, mode = state.easing) {
        const t = Math.max(0, Math.min(1, u));
        if (mode === "linear") return t;
        if (mode === "ease_in") return t * t;
        if (mode === "ease_out") return 1 - (1 - t) * (1 - t);
        return t * t * (3 - 2 * t);
    }

    function captureSceneKeyframe(frameIndex, label = "") {
        const idx = Math.round(clampFrame(frameIndex));
        const objects = {};
        if (Array.isArray(sceneRegistry)) {
            sceneRegistry.forEach((item) => {
                if (!item?.root) return;
                const key = String(item.id);
                const bones = typeof captureBonePose === "function" ? captureBonePose(item.root) : [];
                const morphState = window.Poser3DMorphTargets?.serializeState?.(item);
                objects[key] = {
                    object_id: key,
                    pose_label: item.poseLabel || null,
                    position: [item.root.position.x, item.root.position.y, item.root.position.z],
                    quaternion: [item.root.quaternion.x, item.root.quaternion.y, item.root.quaternion.z, item.root.quaternion.w],
                    scale: [item.root.scale.x, item.root.scale.y, item.root.scale.z],
                    visible: item.root.visible !== false,
                    bones,
                    morph_weights: morphState?.weights ? { ...morphState.weights } : null
                };
            });
        }
        const camPos = typeof camera !== "undefined" ? [camera.position.x, camera.position.y, camera.position.z] : [0, 1.4, 3.2];
        const camTarget = typeof controls !== "undefined" ? [controls.target.x, controls.target.y, controls.target.z] : [0, 1.0, 0];
        const camFov = typeof camera !== "undefined" ? Number(camera.fov || 45) : 45;
        return {
            frame: idx,
            label: String(label || `Key ${idx}`),
            camera: { position: camPos, target: camTarget, fov: camFov },
            objects
        };
    }

    function addKeyframe(frameIndex = state.currentFrame, label = "") {
        const snap = captureSceneKeyframe(frameIndex, label);
        const existingIdx = state.keyframes.findIndex((kf) => kf.frame === snap.frame);
        if (existingIdx >= 0) {
            state.keyframes[existingIdx] = snap;
        } else {
            state.keyframes.push(snap);
            state.keyframes.sort((a, b) => a.frame - b.frame);
        }
        if (typeof markSceneDirty === "function") markSceneDirty();
        refreshUI();
        return snap;
    }

    function removeKeyframe(frameIndex = state.currentFrame) {
        const idx = Math.round(clampFrame(frameIndex));
        const before = state.keyframes.length;
        state.keyframes = state.keyframes.filter((kf) => kf.frame !== idx);
        if (state.keyframes.length < before && typeof markSceneDirty === "function") markSceneDirty();
        refreshUI();
        return state.keyframes.length < before;
    }

    function clearKeyframes() {
        state.keyframes = [];
        state.playing = false;
        if (typeof markSceneDirty === "function") markSceneDirty();
        refreshUI();
    }

    function interpolateCamera(kfA, kfB, u) {
        if (!state.animateCamera || typeof camera === "undefined" || typeof controls === "undefined") return;
        const cA = kfA?.camera;
        const cB = kfB?.camera || cA;
        if (!cA) return;
        tmpVecA.fromArray(cA.position);
        tmpVecB.fromArray(cB.position);
        camera.position.lerpVectors(tmpVecA, tmpVecB, u);

        tmpVecA.fromArray(cA.target);
        tmpVecB.fromArray(cB.target);
        controls.target.lerpVectors(tmpVecA, tmpVecB, u);

        const fovA = Number(cA.fov || 45);
        const fovB = Number(cB.fov || fovA);
        camera.fov = fovA + (fovB - fovA) * u;
        camera.updateProjectionMatrix();
        controls.update();
    }

    function clampItemToGround(item, poseLabel) {
        if (!state.groundFeet || !item?.isPoserCharacter || !item?.root) return;
        if (FLOOR_EXEMPT_RE.test(String(poseLabel || item.poseLabel || ""))) return;
        item.root.updateMatrixWorld(true);
        tmpBox.setFromObject(item.root);
        if (!tmpBox.isEmpty() && tmpBox.min.y < -0.005) {
            item.root.position.y -= tmpBox.min.y;
            item.root.updateMatrixWorld(true);
        }
    }

    function interpolateObject(item, objA, objB, u) {
        if (!item?.root || !objA) return;
        const b = objB || objA;

        tmpVecA.fromArray(objA.position);
        tmpVecB.fromArray(b.position);
        item.root.position.lerpVectors(tmpVecA, tmpVecB, u);

        tmpQuatA.fromArray(objA.quaternion);
        tmpQuatB.fromArray(b.quaternion);
        item.root.quaternion.slerpQuaternions(tmpQuatA, tmpQuatB, u);

        tmpVecA.fromArray(objA.scale);
        tmpVecB.fromArray(b.scale);
        item.root.scale.lerpVectors(tmpVecA, tmpVecB, u);

        item.root.visible = u < 0.5 ? objA.visible !== false : b.visible !== false;

        if (Array.isArray(objA.bones) && objA.bones.length) {
            const byName = new Map();
            item.root.traverse((node) => {
                if (node.isBone) byName.set(node.name || node.uuid, node);
            });
            const bonesB = new Map();
            if (Array.isArray(b.bones)) {
                b.bones.forEach((entry) => bonesB.set(entry.name, entry));
            }
            objA.bones.forEach((boneA) => {
                const target = byName.get(boneA.name);
                if (!target) return;
                const boneB = bonesB.get(boneA.name) || boneA;
                if (Array.isArray(boneA.position) && Array.isArray(boneB.position)) {
                    tmpVecA.fromArray(boneA.position);
                    tmpVecB.fromArray(boneB.position);
                    target.position.lerpVectors(tmpVecA, tmpVecB, u);
                }
                if (Array.isArray(boneA.quaternion) && Array.isArray(boneB.quaternion)) {
                    tmpQuatA.fromArray(boneA.quaternion);
                    tmpQuatB.fromArray(boneB.quaternion);
                    target.quaternion.slerpQuaternions(tmpQuatA, tmpQuatB, u);
                }
                if (Array.isArray(boneA.scale) && Array.isArray(boneB.scale)) {
                    tmpVecA.fromArray(boneA.scale);
                    tmpVecB.fromArray(boneB.scale);
                    tmpVecOut.lerpVectors(tmpVecA, tmpVecB, u);
                    target.scale.copy(tmpVecOut);
                }
            });
        }

        if (objA.morph_weights && window.Poser3DMorphTargets?.apply) {
            const mwB = b.morph_weights || objA.morph_weights;
            const blended = {};
            Object.keys(objA.morph_weights).forEach((k) => {
                const va = Number(objA.morph_weights[k]) || 0;
                const vb = Number(mwB[k] ?? va) || 0;
                blended[k] = va + (vb - va) * u;
            });
            window.Poser3DMorphTargets.apply(item, blended, { markDirty: false });
        }

        item.root.updateMatrixWorld(true);
        clampItemToGround(item, u < 0.5 ? objA.pose_label : b.pose_label);
    }

    function surroundingKeyframes(frameFloat) {
        const kfs = state.keyframes;
        if (!kfs.length) return [null, null, 0];
        if (kfs.length === 1 || frameFloat <= kfs[0].frame) return [kfs[0], kfs[0], 0];
        const last = kfs[kfs.length - 1];
        if (frameFloat >= last.frame) return [last, last, 0];
        for (let i = 0; i < kfs.length - 1; i += 1) {
            const a = kfs[i];
            const b = kfs[i + 1];
            if (frameFloat >= a.frame && frameFloat <= b.frame) {
                const span = Math.max(1e-6, b.frame - a.frame);
                const rawU = (frameFloat - a.frame) / span;
                return [a, b, applyEasing(rawU)];
            }
        }
        return [last, last, 0];
    }

    function applyInterpolatedFrame(frameFloat) {
        const f = clampFrame(frameFloat);
        state.currentFrame = f;

        if (state.sourceMode === "clip") {
            const anim = window.Poser3DAnimation;
            const targetItem = (typeof activeItem !== "undefined" && activeItem?.animationClips?.length)
                ? activeItem
                : (Array.isArray(sceneRegistry) ? sceneRegistry.find((entry) => entry?.animationClips?.length) : null);
            if (targetItem && anim?.getState && anim?.seek) {
                const st = anim.getState(targetItem) || (anim.getClips?.(targetItem)?.length ? { clipIndex: 0 } : null);
                const clips = anim.getClips?.(targetItem) || [];
                const clip = clips[st?.clipIndex || 0] || clips[0];
                const dur = Math.max(0, Number(clip?.duration) || 0);
                const frac = state.frameCount > 1 ? (f / (state.frameCount - 1)) : 0;
                anim.seek(frac * dur, { markDirty: false });
                clampItemToGround(targetItem);
            }
            if (state.animateCamera && state.keyframes.length >= 2) {
                const [kfA, kfB, u] = surroundingKeyframes(f);
                interpolateCamera(kfA, kfB, u);
            }
        } else if (state.keyframes.length > 0) {
            const [kfA, kfB, u] = surroundingKeyframes(f);
            if (kfA && Array.isArray(sceneRegistry)) {
                sceneRegistry.forEach((item) => {
                    if (!item?.root) return;
                    const key = String(item.id);
                    const objA = kfA.objects?.[key];
                    const objB = kfB?.objects?.[key];
                    if (objA) interpolateObject(item, objA, objB, u);
                });
            }
            interpolateCamera(kfA, kfB, u);
            if (typeof applySceneConstraints === "function") applySceneConstraints();
            if (typeof syncRenderCameraState === "function") syncRenderCameraState();
            window.dispatchEvent(new CustomEvent("poser3d:bone-pose-changed"));
        }

        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("sequence-frame");
        }
        updateTimelineReadout();
    }

    function applyMotionPreset(presetKey, options = {}) {
        const steps = MOTION_PRESETS[presetKey];
        if (!steps || !steps.length) {
            throw new Error(`Unknown motion preset: ${presetKey}`);
        }
        if (!window.SkeletonRig?.applyBuiltinPose) {
            throw new Error("SkeletonRig.applyBuiltinPose is unavailable.");
        }
        const loops = Math.max(1, Math.min(4, Math.round(Number(options.loops) || 1)));
        const expanded = [];
        for (let l = 0; l < loops; l += 1) {
            const slice = l === 0 ? steps : steps.slice(1);
            expanded.push(...slice);
        }

        state.playing = false;
        state.sourceMode = "keyframes";
        state.keyframes = [];

        const maxFrame = Math.max(1, state.frameCount - 1);
        const count = expanded.length;
        for (let i = 0; i < count; i += 1) {
            const frameIdx = count === 1 ? 0 : Math.round((i / (count - 1)) * maxFrame);
            const entry = expanded[i];
            window.SkeletonRig.applyBuiltinPose(entry.pose);
            if (entry.mirror && window.SkeletonRig.mirrorPose) {
                window.SkeletonRig.mirrorPose();
            }
            addKeyframe(frameIdx, `${entry.pose}${entry.mirror ? " (M)" : ""}`);
        }

        seekFrame(0);
        if (typeof recordHistorySnapshot === "function") recordHistorySnapshot();
        if (typeof showStatus === "function") {
            showStatus(`Applied '${presetKey}' (${state.keyframes.length} keyframes, ${loops}x loop).`);
        }
        return state.keyframes;
    }

    function applyCameraPreset(presetKey) {
        if (!presetKey || presetKey === "none") return false;
        if (typeof camera === "undefined" || typeof controls === "undefined") return false;

        if (state.keyframes.length < 2) {
            addKeyframe(0, "Cam Start");
            addKeyframe(Math.round((state.frameCount - 1) / 2), "Cam Mid");
            addKeyframe(state.frameCount - 1, "Cam End");
        }

        const basePos = camera.position.clone();
        const baseTarget = controls.target.clone();
        const offset = basePos.clone().sub(baseTarget);
        const maxFrame = Math.max(1, state.frameCount - 1);

        state.keyframes.forEach((kf) => {
            const u = kf.frame / maxFrame;
            const pos = basePos.clone();
            const tgt = baseTarget.clone();
            if (presetKey === "push_in") {
                pos.copy(baseTarget).addScaledVector(offset, 1 - 0.22 * u);
            } else if (presetKey === "pull_out") {
                pos.copy(baseTarget).addScaledVector(offset, 1 + 0.25 * u);
            } else if (presetKey === "orbit_right" || presetKey === "orbit_left") {
                const deg = (presetKey === "orbit_right" ? 30 : -30) * u;
                const rot = offset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
                pos.copy(baseTarget).add(rot);
            } else if (presetKey === "crane_up") {
                pos.y += 0.45 * u;
                tgt.y += 0.12 * u;
            }
            kf.camera = {
                position: [pos.x, pos.y, pos.z],
                target: [tgt.x, tgt.y, tgt.z],
                fov: Number(camera.fov || 45)
            };
        });

        state.animateCamera = true;
        applyInterpolatedFrame(state.currentFrame);
        if (typeof markSceneDirty === "function") markSceneDirty();
        if (typeof showStatus === "function") {
            showStatus(`Applied camera move '${presetKey}' across ${state.keyframes.length} keyframes.`);
        }
        return true;
    }

    function seekFrame(frameIndex) {
        state.playing = false;
        applyInterpolatedFrame(frameIndex);
        refreshUI();
    }

    function play() {
        if (state.sourceMode === "keyframes" && state.keyframes.length < 2) {
            if (typeof showStatus === "function") showStatus("Add at least 2 keyframes (or apply a Motion Cycle) to play.", "error");
            return false;
        }
        state.playing = true;
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("sequence-play");
        }
        refreshUI();
        return true;
    }

    function pause() {
        if (!state.playing) return;
        state.playing = false;
        refreshUI();
    }

    function tick(dt) {
        if (!state.playing) return 0;
        const step = Math.max(0, Number(dt) || 0) * Math.max(1, Number(state.fps) || 24);
        let next = state.currentFrame + step;
        if (next >= state.frameCount) next = next % Math.max(1, state.frameCount);
        applyInterpolatedFrame(next);
        return 1;
    }

    function selectedPassesFromUI() {
        const chosen = [];
        PASS_ORDER.forEach((p) => {
            const el = document.getElementById(`seq-pass-${p}`);
            if (el?.checked) chosen.push(p);
        });
        return chosen.length ? chosen : ["openpose"];
    }

    async function flushBatch(sequenceId, batch) {
        if (!batch.length) return;
        const res = await fetch("/Poser3D/Sequence/FramesBatch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sequence_id: sequenceId, frames: batch })
        });
        if (res.status === 404) {
            // Backwards-compatible fallback for older backend processes
            for (const entry of batch) {
                const r = await fetch("/Poser3D/Sequence/Frame", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ sequence_id: sequenceId, frame_index: entry.frame_index, passes: entry.passes })
                });
                const d = await r.json();
                if (!r.ok || d.status !== "success") throw new Error(d.message || "Frame upload failed");
            }
            return;
        }
        const data = await res.json();
        if (!res.ok || data.status !== "success") {
            throw new Error(data.message || "Batch frame upload failed");
        }
    }

    async function exportSequence(options = {}) {
        if (state.exporting) return { ok: false, reason: "already-exporting" };
        if (!window.Poser3DControlPasses?.capture) {
            if (typeof showStatus === "function") showStatus("Control pass renderer is unavailable.", "error");
            return { ok: false, reason: "control-passes-unavailable" };
        }
        if (state.sourceMode === "keyframes" && state.keyframes.length < 1) {
            addKeyframe(0, "Start");
        }

        const passes = Array.isArray(options.passes) && options.passes.length
            ? options.passes.filter((p) => PASS_ORDER.includes(p))
            : selectedPassesFromUI();
        const width = Number.isFinite(options.width) && options.width >= 32 ? Math.round(options.width) : targetWidth;
        const height = Number.isFinite(options.height) && options.height >= 32 ? Math.round(options.height) : targetHeight;
        const node_id = typeof ensureNodeId === "function" ? await ensureNodeId() : "";

        const savedSnapshot = captureSceneKeyframe(state.currentFrame, "restore");
        const savedRenderPos = renderCamera.position.clone();
        const savedRenderQuat = renderCamera.quaternion.clone();
        const savedRenderFov = renderCamera.fov;
        const savedRenderAspect = renderCamera.aspect;
        const savedFrame = state.currentFrame;
        const wasPlaying = state.playing;
        state.playing = false;
        state.exporting = true;
        state.exportAbort = false;
        refreshUI();

        try {
            const beginRes = await fetch("/Poser3D/Sequence/Begin", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    node_id,
                    fps: state.fps,
                    frame_count: state.frameCount,
                    width,
                    height,
                    passes,
                    mode: state.sourceMode
                })
            });
            const beginData = await beginRes.json();
            if (!beginRes.ok || beginData.status !== "success") {
                throw new Error(beginData.message || "Failed to start sequence session");
            }
            const sequenceId = beginData.sequence_id;
            const pendingBatch = [];
            const wantOpticalFlow = passes.includes("optical_flow") && typeof window.Poser3DControlPasses?.captureMotionSnapshot === "function";
            let prevMotionSnapshot = null;

            for (let f = 0; f < state.frameCount; f += 1) {
                if (state.exportAbort) {
                    throw new Error("Sequence export cancelled.");
                }
                applyInterpolatedFrame(f);
                if (typeof syncRenderCameraState === "function") syncRenderCameraState();
                renderCamera.aspect = width / height;
                renderCamera.updateProjectionMatrix();
                renderCamera.updateMatrixWorld(true);

                const bundle = window.Poser3DControlPasses.capture({
                    scene,
                    camera: renderCamera,
                    renderer,
                    registry: sceneRegistry,
                    width,
                    height,
                    passes,
                    prevMotionSnapshot
                });
                if (wantOpticalFlow) {
                    prevMotionSnapshot = window.Poser3DControlPasses.captureMotionSnapshot(sceneRegistry, renderCamera);
                }
                const framePasses = {};
                passes.forEach((p) => {
                    if (bundle?.passes?.[p]) framePasses[p] = bundle.passes[p];
                });

                pendingBatch.push({ frame_index: f, passes: framePasses });
                if (pendingBatch.length >= UPLOAD_BATCH_SIZE || f === state.frameCount - 1) {
                    await flushBatch(sequenceId, pendingBatch.splice(0, pendingBatch.length));
                    setExportProgress(`Exporting ${f + 1}/${state.frameCount}…`);
                    await new Promise((r) => setTimeout(r, 0));
                }
            }

            const finRes = await fetch("/Poser3D/Sequence/Finish", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sequence_id: sequenceId, node_id })
            });
            const finData = await finRes.json();
            if (!finRes.ok || finData.status !== "success") {
                throw new Error(finData.message || "Failed to finalize sequence");
            }

            state.lastSequenceId = sequenceId;
            setExportProgress(`Exported ${finData.frame_count} frames (${sequenceId})`);
            if (typeof showStatus === "function") {
                showStatus(`Exported ${finData.frame_count}f sequence (${passes.join(", ")}) for Poser3DSequenceBatch!`);
            }
            return { ok: true, sequence_id: sequenceId, manifest: finData };
        } finally {
            if (Array.isArray(sceneRegistry)) {
                sceneRegistry.forEach((item) => {
                    const obj = savedSnapshot.objects?.[String(item?.id)];
                    if (obj) interpolateObject(item, obj, obj, 0);
                });
            }
            interpolateCamera(savedSnapshot, savedSnapshot, 0);
            renderCamera.position.copy(savedRenderPos);
            renderCamera.quaternion.copy(savedRenderQuat);
            renderCamera.fov = savedRenderFov;
            renderCamera.aspect = savedRenderAspect || (targetWidth / targetHeight);
            renderCamera.updateProjectionMatrix();
            renderCamera.updateMatrixWorld(true);
            state.currentFrame = savedFrame;
            state.playing = wasPlaying;
            state.exporting = false;
            state.exportAbort = false;
            refreshUI();
            if (typeof window.Poser3DRequestRender === "function") {
                window.Poser3DRequestRender("sequence-export-restore");
            }
        }
    }

    function setConfig(cfg = {}) {
        if (Number.isFinite(Number(cfg.frameCount))) {
            state.frameCount = Math.max(2, Math.min(2048, Math.round(Number(cfg.frameCount))));
            state.currentFrame = clampFrame(state.currentFrame);
        }
        if (Number.isFinite(Number(cfg.fps))) {
            state.fps = Math.max(1, Math.min(60, Number(cfg.fps)));
        }
        if (cfg.sourceMode === "keyframes" || cfg.sourceMode === "clip") {
            state.sourceMode = cfg.sourceMode;
        }
        if (["ease_in_out", "linear", "ease_in", "ease_out"].includes(cfg.easing)) {
            state.easing = cfg.easing;
        }
        if (typeof cfg.animateCamera === "boolean") {
            state.animateCamera = cfg.animateCamera;
        }
        if (typeof cfg.groundFeet === "boolean") {
            state.groundFeet = cfg.groundFeet;
        }
        refreshUI();
    }

    function serializeState() {
        return {
            schema: "poser3d-timeline/v1",
            frameCount: state.frameCount,
            fps: state.fps,
            sourceMode: state.sourceMode,
            easing: state.easing,
            animateCamera: state.animateCamera,
            groundFeet: state.groundFeet,
            keyframes: state.keyframes.map((kf) => ({
                frame: kf.frame,
                label: kf.label,
                camera: kf.camera,
                objects: kf.objects
            }))
        };
    }

    function restoreState(data) {
        if (!data || typeof data !== "object") return false;
        state.playing = false;
        setConfig({
            frameCount: data.frameCount ?? state.frameCount,
            fps: data.fps ?? state.fps,
            sourceMode: data.sourceMode ?? state.sourceMode,
            easing: data.easing ?? state.easing,
            animateCamera: typeof data.animateCamera === "boolean" ? data.animateCamera : state.animateCamera,
            groundFeet: typeof data.groundFeet === "boolean" ? data.groundFeet : state.groundFeet
        });
        if (Array.isArray(data.keyframes)) {
            state.keyframes = data.keyframes
                .filter((kf) => kf && Number.isFinite(Number(kf.frame)))
                .map((kf) => ({
                    frame: Math.round(clampFrame(Number(kf.frame))),
                    label: String(kf.label || `Key ${kf.frame}`),
                    camera: kf.camera || null,
                    objects: kf.objects || {}
                }))
                .sort((a, b) => a.frame - b.frame);
        }
        refreshUI();
        return true;
    }

    // ---- UI bindings ----
    const modeEl = document.getElementById("seq-mode-select");
    const framesEl = document.getElementById("seq-frame-count");
    const fpsEl = document.getElementById("seq-fps");
    const easingEl = document.getElementById("seq-easing");
    const camToggleEl = document.getElementById("seq-animate-camera");
    const groundToggleEl = document.getElementById("seq-ground-feet");
    const sliderEl = document.getElementById("seq-frame-slider");
    const readoutEl = document.getElementById("seq-frame-readout");
    const playBtnEl = document.getElementById("btn-seq-play");
    const addKeyBtnEl = document.getElementById("btn-seq-add-key");
    const delKeyBtnEl = document.getElementById("btn-seq-del-key");
    const clearKeysBtnEl = document.getElementById("btn-seq-clear-keys");
    const keyListEl = document.getElementById("seq-keyframe-list");
    const motionPresetEl = document.getElementById("seq-motion-preset");
    const motionLoopsEl = document.getElementById("seq-motion-loops");
    const applyMotionBtnEl = document.getElementById("btn-seq-apply-motion");
    const camPresetEl = document.getElementById("seq-camera-preset");
    const applyCamBtnEl = document.getElementById("btn-seq-apply-camera");
    const bvhUploadEl = document.getElementById("bvh-upload");
    const loadBvhBtnEl = document.getElementById("btn-seq-load-bvh");
    const saveJsonBtnEl = document.getElementById("btn-seq-save-json");
    const jsonUploadEl = document.getElementById("seq-json-upload");
    const loadJsonBtnEl = document.getElementById("btn-seq-load-json");
    const exportBtnEl = document.getElementById("btn-seq-export");
    const cancelBtnEl = document.getElementById("btn-seq-cancel");
    const progressEl = document.getElementById("seq-export-progress");

    function setExportProgress(text) {
        if (progressEl) progressEl.textContent = text || "";
    }

    function updateTimelineReadout() {
        const idx = Math.round(state.currentFrame);
        if (sliderEl) {
            sliderEl.max = String(Math.max(0, state.frameCount - 1));
            sliderEl.value = String(idx);
        }
        if (readoutEl) {
            readoutEl.textContent = `${idx} / ${Math.max(0, state.frameCount - 1)}`;
        }
    }

    function refreshUI() {
        updateTimelineReadout();
        if (modeEl) modeEl.value = state.sourceMode;
        if (easingEl) easingEl.value = state.easing;
        if (camToggleEl) camToggleEl.checked = state.animateCamera;
        if (groundToggleEl) groundToggleEl.checked = state.groundFeet;
        if (playBtnEl) playBtnEl.textContent = state.playing ? "Pause" : "Play";
        if (exportBtnEl) {
            exportBtnEl.disabled = state.exporting;
            exportBtnEl.textContent = state.exporting ? "Exporting…" : "Export Sequence";
        }
        if (cancelBtnEl) cancelBtnEl.hidden = !state.exporting;
        if (keyListEl) {
            keyListEl.replaceChildren();
            if (!state.keyframes.length) {
                const empty = document.createElement("span");
                empty.className = "seq-key-empty";
                empty.textContent = state.sourceMode === "clip" ? "Clip mode (optional camera keys)" : "No keyframes yet (+ Key or Motion Cycle)";
                keyListEl.appendChild(empty);
            } else {
                state.keyframes.forEach((kf) => {
                    const chip = document.createElement("button");
                    chip.type = "button";
                    chip.className = "seq-key-chip" + (Math.round(state.currentFrame) === kf.frame ? " is-active" : "");
                    chip.textContent = `f${kf.frame}`;
                    chip.title = `${kf.label || "Key"} (frame ${kf.frame})`;
                    chip.addEventListener("click", () => seekFrame(kf.frame));
                    keyListEl.appendChild(chip);
                });
            }
        }
    }

    if (modeEl) modeEl.addEventListener("change", () => setConfig({ sourceMode: modeEl.value }));
    if (framesEl) framesEl.addEventListener("change", () => setConfig({ frameCount: Number(framesEl.value) }));
    if (fpsEl) fpsEl.addEventListener("change", () => setConfig({ fps: Number(fpsEl.value) }));
    if (easingEl) easingEl.addEventListener("change", () => setConfig({ easing: easingEl.value }));
    if (camToggleEl) camToggleEl.addEventListener("change", () => setConfig({ animateCamera: camToggleEl.checked }));
    if (groundToggleEl) groundToggleEl.addEventListener("change", () => setConfig({ groundFeet: groundToggleEl.checked }));
    if (sliderEl) sliderEl.addEventListener("input", () => seekFrame(Number(sliderEl.value)));
    if (playBtnEl) playBtnEl.addEventListener("click", () => { if (state.playing) pause(); else play(); });
    if (addKeyBtnEl) addKeyBtnEl.addEventListener("click", () => addKeyframe(state.currentFrame));
    if (delKeyBtnEl) delKeyBtnEl.addEventListener("click", () => removeKeyframe(state.currentFrame));
    if (clearKeysBtnEl) clearKeysBtnEl.addEventListener("click", () => clearKeyframes());

    if (applyMotionBtnEl) {
        applyMotionBtnEl.addEventListener("click", () => {
            try {
                const preset = motionPresetEl?.value || "walk_cycle";
                const loops = Number(motionLoopsEl?.value || 1);
                applyMotionPreset(preset, { loops });
            } catch (err) {
                if (typeof showStatus === "function") showStatus(err?.message || "Motion cycle failed", "error");
            }
        });
    }
    if (applyCamBtnEl) {
        applyCamBtnEl.addEventListener("click", () => {
            applyCameraPreset(camPresetEl?.value || "orbit_right");
        });
    }
    if (loadBvhBtnEl && bvhUploadEl) {
        loadBvhBtnEl.addEventListener("click", () => bvhUploadEl.click());
        bvhUploadEl.addEventListener("change", async (ev) => {
            const file = ev.target?.files?.[0];
            bvhUploadEl.value = "";
            if (!file || !window.Poser3DBVHMocap?.loadBVHFile) return;
            try {
                await window.Poser3DBVHMocap.loadBVHFile(file);
                refreshUI();
            } catch (err) {
                if (typeof showStatus === "function") showStatus(err?.message || "BVH import failed", "error");
            }
        });
    }
    if (saveJsonBtnEl) {
        saveJsonBtnEl.addEventListener("click", () => {
            const blob = new Blob([JSON.stringify(serializeState(), null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `poser3d-timeline-${state.frameCount}f.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        });
    }
    if (loadJsonBtnEl && jsonUploadEl) {
        loadJsonBtnEl.addEventListener("click", () => jsonUploadEl.click());
        jsonUploadEl.addEventListener("change", async (ev) => {
            const file = ev.target?.files?.[0];
            jsonUploadEl.value = "";
            if (!file) return;
            try {
                const parsed = JSON.parse(await file.text());
                restoreState(parsed);
                if (state.keyframes.length) seekFrame(state.keyframes[0].frame);
                if (typeof showStatus === "function") showStatus(`Loaded timeline (${state.keyframes.length} keyframes).`);
            } catch (err) {
                if (typeof showStatus === "function") showStatus(err?.message || "Timeline JSON load failed", "error");
            }
        });
    }
    if (exportBtnEl) {
        exportBtnEl.addEventListener("click", () => {
            exportSequence().catch((err) => {
                setExportProgress(err?.message || "Export failed");
                if (typeof showStatus === "function") showStatus(err?.message || "Sequence export failed", "error");
            });
        });
    }
    if (cancelBtnEl) {
        cancelBtnEl.addEventListener("click", () => { state.exportAbort = true; });
    }

    refreshUI();

    window.Poser3DSequenceTimeline = {
        MOTION_PRESETS,
        addKeyframe,
        removeKeyframe,
        clearKeyframes,
        getKeyframes: () => state.keyframes.map((kf) => ({ ...kf })),
        applyMotionPreset,
        applyCameraPreset,
        seekFrame,
        play,
        pause,
        tick,
        exportSequence,
        setConfig,
        serializeState,
        restoreState,
        getState: () => ({
            frameCount: state.frameCount,
            fps: state.fps,
            currentFrame: state.currentFrame,
            playing: state.playing,
            sourceMode: state.sourceMode,
            easing: state.easing,
            animateCamera: state.animateCamera,
            groundFeet: state.groundFeet,
            exporting: state.exporting,
            lastSequenceId: state.lastSequenceId,
            keyframeCount: state.keyframes.length
        })
    };
})();
