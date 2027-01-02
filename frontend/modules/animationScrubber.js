// ============================================================
// ANIMATION CLIP SCRUBBER — preview and freeze imported GLB/FBX clips
// ============================================================
(function () {
    "use strict";

    const sectionEl = document.getElementById("anim-scrubber-section");
    const clipSelectEl = document.getElementById("anim-clip-select");
    const playBtnEl = document.getElementById("btn-anim-play");
    const sliderEl = document.getElementById("anim-time-slider");
    const timeValueEl = document.getElementById("anim-time-value");

    const mixerStates = new WeakMap();

    function activeTarget() {
        return typeof activeItem !== "undefined" ? activeItem : null;
    }

    function itemClips(item) {
        return Array.isArray(item?.animationClips) ? item.animationClips.filter(Boolean) : [];
    }

    function getOrCreateState(item) {
        if (!item?.root) return null;
        const clips = itemClips(item);
        if (!clips.length) return null;
        let state = mixerStates.get(item.root);
        if (!state || state.clipCount !== clips.length) {
            const mixer = new THREE.AnimationMixer(item.root);
            state = {
                mixer,
                clipCount: clips.length,
                clipIndex: 0,
                action: null,
                time: 0,
                playing: false
            };
            mixerStates.set(item.root, state);
            activateClip(item, state, 0);
        }
        return state;
    }

    function activateClip(item, state, clipIndex) {
        const clips = itemClips(item);
        if (!clips.length || !state) return null;
        const clampedIndex = Math.max(0, Math.min(clips.length - 1, Math.floor(Number(clipIndex) || 0)));
        const clip = clips[clampedIndex];
        if (state.action) {
            state.action.stop();
        }
        state.clipIndex = clampedIndex;
        state.action = state.mixer.clipAction(clip);
        state.action.reset();
        state.action.play();
        state.time = Math.max(0, Math.min(clip.duration || 0, state.time || 0));
        return clip;
    }

    function applyPoseTime(item, state, timeSeconds, options = {}) {
        const clips = itemClips(item);
        if (!clips.length || !state) return null;
        const clip = clips[state.clipIndex] || clips[0];
        const duration = Math.max(0, Number(clip?.duration) || 0);
        const clamped = duration > 0 ? Math.max(0, Math.min(duration, Number(timeSeconds) || 0)) : 0;
        state.time = clamped;
        if (!state.action) activateClip(item, state, state.clipIndex);
        state.mixer.setTime(clamped);
        item.root.updateMatrixWorld(true);
        const clipName = clip?.name || `Clip ${state.clipIndex + 1}`;
        item.poseLabel = `Clip: ${clipName} @ ${clamped.toFixed(2)}s`;
        window.dispatchEvent(new CustomEvent("poser3d:bone-pose-changed"));
        if (options.markDirty !== false && typeof markSceneDirty === "function") {
            markSceneDirty();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("animation-seek");
        }
        return { time: clamped, duration, clipName };
    }

    function refreshUI() {
        const item = activeTarget();
        const clips = itemClips(item);
        if (!sectionEl) return;
        if (!item || !clips.length) {
            sectionEl.hidden = true;
            return;
        }
        sectionEl.hidden = false;
        const state = getOrCreateState(item);
        const clip = clips[state.clipIndex] || clips[0];
        const duration = Math.max(0, Number(clip?.duration) || 0);

        if (clipSelectEl) {
            clipSelectEl.replaceChildren();
            clips.forEach((entry, index) => {
                const option = document.createElement("option");
                option.value = String(index);
                const label = entry.name || `Clip ${index + 1}`;
                const dur = Number(entry.duration || 0).toFixed(2);
                option.textContent = `${label} (${dur}s)`;
                clipSelectEl.appendChild(option);
            });
            clipSelectEl.value = String(state.clipIndex);
            clipSelectEl.disabled = Boolean(item.locked);
        }
        if (sliderEl) {
            sliderEl.min = "0";
            sliderEl.max = String(duration > 0 ? duration : 1);
            sliderEl.step = String(duration > 0 ? Math.max(0.001, duration / 200) : 0.01);
            sliderEl.value = String(Math.min(duration > 0 ? duration : 0, state.time || 0));
            sliderEl.disabled = Boolean(item.locked) || duration <= 0;
        }
        if (playBtnEl) {
            playBtnEl.textContent = state.playing ? "Pause" : "Play";
            playBtnEl.disabled = Boolean(item.locked) || duration <= 0;
        }
        if (timeValueEl) {
            timeValueEl.textContent = `${(state.time || 0).toFixed(2)}s / ${duration.toFixed(2)}s`;
        }
    }

    function resolveItem(options = {}) {
        if (options.objectId && typeof findSceneItemById === "function") {
            return findSceneItemById(options.objectId);
        }
        return activeTarget();
    }

    function getClips(options = {}) {
        const item = resolveItem(options);
        return itemClips(item).map((clip, index) => ({
            index,
            name: clip.name || `Clip ${index + 1}`,
            duration: +(Number(clip.duration) || 0).toFixed(4)
        }));
    }

    function setClip(index, options = {}) {
        const item = resolveItem(options);
        if (!item) return { ok: false, reason: "object-not-found" };
        if (item.locked) return { ok: false, reason: "object-locked" };
        const clips = itemClips(item);
        if (!clips.length) return { ok: false, reason: "no-clips" };
        const state = getOrCreateState(item);
        state.playing = false;
        state.time = 0;
        activateClip(item, state, index);
        const applied = applyPoseTime(item, state, 0, options);
        refreshUI();
        return { ok: true, clipIndex: state.clipIndex, ...applied };
    }

    function seek(timeSeconds, options = {}) {
        const item = resolveItem(options);
        if (!item) return { ok: false, reason: "object-not-found" };
        if (item.locked) return { ok: false, reason: "object-locked" };
        const clips = itemClips(item);
        if (!clips.length) return { ok: false, reason: "no-clips" };
        const state = getOrCreateState(item);
        const applied = applyPoseTime(item, state, timeSeconds, options);
        refreshUI();
        return { ok: true, clipIndex: state.clipIndex, ...applied };
    }

    function play(options = {}) {
        const item = resolveItem(options);
        if (!item) return { ok: false, reason: "object-not-found" };
        if (item.locked) return { ok: false, reason: "object-locked" };
        const clips = itemClips(item);
        if (!clips.length) return { ok: false, reason: "no-clips" };
        const state = getOrCreateState(item);
        state.playing = true;
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("animation-play");
        }
        refreshUI();
        return { ok: true, playing: true };
    }

    function pause(options = {}) {
        const item = resolveItem(options);
        if (!item?.root) return { ok: false, reason: "object-not-found" };
        const state = mixerStates.get(item.root);
        if (state && state.playing) {
            state.playing = false;
            if (options.markDirty !== false && typeof markSceneDirty === "function") {
                markSceneDirty();
            }
        }
        refreshUI();
        return { ok: true, playing: false };
    }

    function pauseAll(options = {}) {
        if (typeof sceneRegistry === "undefined") return;
        sceneRegistry.forEach((item) => {
            const state = item?.root ? mixerStates.get(item.root) : null;
            if (state && state.playing) {
                state.playing = false;
                if (options.markDirty && typeof markSceneDirty === "function") markSceneDirty();
            }
        });
        refreshUI();
    }

    function isPlaying(options = {}) {
        const item = resolveItem(options);
        const state = item?.root ? mixerStates.get(item.root) : null;
        return Boolean(state?.playing);
    }

    function getState(options = {}) {
        const item = resolveItem(options);
        const clips = itemClips(item);
        if (!item || !clips.length) {
            return { hasClips: false, clips: [], clipIndex: 0, time: 0, duration: 0, playing: false };
        }
        const state = getOrCreateState(item);
        const clip = clips[state.clipIndex] || clips[0];
        return {
            hasClips: true,
            clips: getClips(options),
            clipIndex: state.clipIndex,
            time: +(state.time || 0).toFixed(4),
            duration: +(Number(clip?.duration) || 0).toFixed(4),
            playing: Boolean(state.playing)
        };
    }

    function serializeItemState(item) {
        const clips = itemClips(item);
        if (!item?.root || !clips.length) return undefined;
        const state = mixerStates.get(item.root);
        return {
            clip_index: state?.clipIndex || 0,
            time: +(state?.time || 0).toFixed(4),
            playing: Boolean(state?.playing)
        };
    }

    function restoreItemState(item, state, options = {}) {
        const clips = itemClips(item);
        if (!item?.root || !clips.length || !state || typeof state !== "object") return false;
        const mixerState = getOrCreateState(item);
        mixerState.playing = false;
        mixerState.time = 0;
        activateClip(item, mixerState, state.clip_index || 0);
        const applied = applyPoseTime(item, mixerState, state.time || 0, { ...options, markDirty: false });
        if (state.playing === true && options.restorePlaying === true) mixerState.playing = true;
        refreshUI();
        return Boolean(applied);
    }

    function tick(dt) {
        if (!Number.isFinite(dt) || dt <= 0 || typeof sceneRegistry === "undefined") return 0;
        let updatedActive = false;
        let activeCount = 0;
        const currentActive = activeTarget();
        sceneRegistry.forEach((item) => {
            if (!item?.root || item.locked) return;
            const state = mixerStates.get(item.root);
            if (!state || !state.playing) return;
            const clips = itemClips(item);
            const clip = clips[state.clipIndex];
            const duration = Number(clip?.duration) || 0;
            if (duration <= 0) {
                state.playing = false;
                return;
            }
            const nextTime = (state.time + dt) % duration;
            applyPoseTime(item, state, nextTime, { markDirty: false });
            activeCount += 1;
            if (item === currentActive) updatedActive = true;
        });
        if (updatedActive) refreshUI();
        return activeCount;
    }

    if (clipSelectEl) {
        clipSelectEl.addEventListener("change", () => {
            setClip(Number(clipSelectEl.value));
        });
    }
    if (playBtnEl) {
        playBtnEl.addEventListener("click", () => {
            if (isPlaying()) pause();
            else play();
        });
    }
    if (sliderEl) {
        sliderEl.addEventListener("input", () => {
            const nextTime = Number(sliderEl.value);
            pause({ markDirty: false });
            seek(nextTime, { markDirty: false });
        });
        sliderEl.addEventListener("change", () => {
            seek(Number(sliderEl.value), { markDirty: true });
        });
    }

    window.addEventListener("poser3d:active-item-changed", () => {
        pauseAll();
        refreshUI();
    });
    window.addEventListener("poser3d:object-lock-changed", () => {
        const item = activeTarget();
        if (item?.locked) pause({ markDirty: false });
        refreshUI();
    });

    window.Poser3DAnimation = {
        getClips,
        setClip,
        seek,
        play,
        pause,
        pauseAll,
        isPlaying,
        getState,
        serializeItemState,
        restoreItemState,
        tick,
        refreshUI
    };
})();
