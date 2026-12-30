// ============================================================
// BVH MOCAP LOADER & HUMANOID RIG RETARGETER
// ============================================================
(function () {
    "use strict";

    const EXTRA_BVH_ALIASES = {
        pelvis: "Hips",
        hip: "Hips",
        hips: "Hips",
        root: "Hips",
        spine01: "Spine",
        spine02: "Spine1",
        spine03: "Spine2",
        lowerback: "Spine",
        thorax: "Spine2",
        chest: "Spine2",
        neck01: "Neck",
        neck1: "Neck",
        clavicle_l: "LeftShoulder",
        clavicle_r: "RightShoulder",
        lcollar: "LeftShoulder",
        rcollar: "RightShoulder",
        upper_arm_l: "LeftArm",
        upper_arm_r: "RightArm",
        lshldr: "LeftArm",
        rshldr: "RightArm",
        forearm_l: "LeftForeArm",
        forearm_r: "RightForeArm",
        lforearm: "LeftForeArm",
        rforearm: "RightForeArm",
        hand_l: "LeftHand",
        hand_r: "RightHand",
        lhand: "LeftHand",
        rhand: "RightHand",
        thigh_l: "LeftUpLeg",
        thigh_r: "RightUpLeg",
        lthigh: "LeftUpLeg",
        rthigh: "RightUpLeg",
        shin_l: "LeftLeg",
        shin_r: "RightLeg",
        lshin: "LeftLeg",
        rshin: "RightLeg",
        foot_l: "LeftFoot",
        foot_r: "RightFoot",
        lfoot: "LeftFoot",
        rfoot: "RightFoot",
        toe_l: "LeftToeBase",
        toe_r: "RightToeBase",
        ltoe: "LeftToeBase",
        rtoe: "RightToeBase"
    };

    const DEG2RAD = Math.PI / 180;
    const AXES = {
        Xrotation: new THREE.Vector3(1, 0, 0),
        Yrotation: new THREE.Vector3(0, 1, 0),
        Zrotation: new THREE.Vector3(0, 0, 1)
    };

    function resolveBvhSlot(jointName) {
        const clean = String(jointName || "").trim();
        if (!clean) return null;
        if (window.Poser3DHumanoidRig?.resolveAliasSlot) {
            const slot = window.Poser3DHumanoidRig.resolveAliasSlot(clean);
            if (slot) return slot;
        }
        const key = clean.toLowerCase().replace(/[^a-z0-9_]/g, "");
        if (EXTRA_BVH_ALIASES[key]) return EXTRA_BVH_ALIASES[key];
        const compact = key.replace(/_/g, "");
        if (EXTRA_BVH_ALIASES[compact]) return EXTRA_BVH_ALIASES[compact];
        return null;
    }

    function parseBVH(text) {
        if (typeof text !== "string" || !text.trim()) {
            throw new Error("BVH file is empty.");
        }
        const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        let cursor = 0;

        function nextTokenLine() {
            while (cursor < lines.length) {
                const raw = lines[cursor].trim();
                cursor += 1;
                if (raw) return raw;
            }
            return null;
        }

        const joints = [];
        const stack = [];
        let channelOffset = 0;
        let inMotion = false;

        while (cursor < lines.length) {
            const line = nextTokenLine();
            if (line === null) break;
            if (line === "MOTION") {
                inMotion = true;
                break;
            }
            const parts = line.split(/\s+/);
            const head = parts[0];

            if (head === "ROOT" || head === "JOINT") {
                const joint = {
                    name: parts.slice(1).join(" "),
                    parent: stack.length ? stack[stack.length - 1] : null,
                    offset: [0, 0, 0],
                    channels: [],
                    channelStart: channelOffset,
                    isEndSite: false
                };
                joints.push(joint);
                stack.push(joint);
            } else if (head === "End" && parts[1] === "Site") {
                const joint = {
                    name: "EndSite",
                    parent: stack.length ? stack[stack.length - 1] : null,
                    offset: [0, 0, 0],
                    channels: [],
                    channelStart: channelOffset,
                    isEndSite: true
                };
                stack.push(joint);
            } else if (head === "OFFSET" && stack.length) {
                stack[stack.length - 1].offset = [
                    parseFloat(parts[1]) || 0,
                    parseFloat(parts[2]) || 0,
                    parseFloat(parts[3]) || 0
                ];
            } else if (head === "CHANNELS" && stack.length) {
                const count = Math.max(0, parseInt(parts[1], 10) || 0);
                const chans = parts.slice(2, 2 + count);
                stack[stack.length - 1].channels = chans;
                stack[stack.length - 1].channelStart = channelOffset;
                channelOffset += chans.length;
            } else if (head === "}") {
                stack.pop();
            }
        }

        if (!inMotion || !joints.length) {
            throw new Error("Invalid BVH: missing HIERARCHY or MOTION section.");
        }

        let frameCount = 0;
        let frameTime = 1 / 24;
        const frames = [];

        while (cursor < lines.length) {
            const line = nextTokenLine();
            if (line === null) break;
            if (line.startsWith("Frames:")) {
                frameCount = Math.max(0, parseInt(line.split(":")[1], 10) || 0);
            } else if (line.startsWith("Frame Time:")) {
                const ft = parseFloat(line.split(":")[1]);
                if (Number.isFinite(ft) && ft > 0) frameTime = ft;
            } else {
                const vals = line.split(/\s+/).map((v) => parseFloat(v));
                if (vals.length >= channelOffset && vals.every((v) => Number.isFinite(v))) {
                    frames.push(vals);
                }
            }
        }

        if (!frames.length) {
            throw new Error("BVH MOTION section contains 0 valid frames.");
        }

        return {
            joints,
            totalChannels: channelOffset,
            frameCount: frames.length,
            frameTime,
            frames
        };
    }

    function frameJointQuaternion(joint, row) {
        const q = new THREE.Quaternion();
        const stepQ = new THREE.Quaternion();
        joint.channels.forEach((chan, i) => {
            const axis = AXES[chan];
            if (!axis) return;
            const angle = (row[joint.channelStart + i] || 0) * DEG2RAD;
            stepQ.setFromAxisAngle(axis, angle);
            q.multiply(stepQ);
        });
        return q;
    }

    function buildClipForItem(bvhData, item, clipName = "BVH Mocap") {
        if (!item?.root) throw new Error("No target character in scene.");
        if (!item.humanoidRig && window.Poser3DHumanoidRig?.build) {
            item.humanoidRig = window.Poser3DHumanoidRig.build(item.root, item.boneMap || {});
        }
        const rig = item.humanoidRig;
        if (!rig || !rig.slots) {
            throw new Error("Target character has no humanoid rig mapping.");
        }

        const dt = bvhData.frameTime || (1 / 24);
        const nFrames = bvhData.frameCount;
        const times = new Float32Array(nFrames);
        for (let f = 0; f < nFrames; f += 1) {
            times[f] = f * dt;
        }

        const tracks = [];
        const matchedSlots = [];
        const invFrame0 = new THREE.Quaternion();
        const deltaQ = new THREE.Quaternion();
        const outQ = new THREE.Quaternion();

        bvhData.joints.forEach((joint) => {
            const hasRot = joint.channels.some((c) => AXES[c]);
            if (!hasRot) return;
            const slot = resolveBvhSlot(joint.name);
            if (!slot) return;
            const targetBone = rig.getBone ? rig.getBone(slot) : rig.slots[slot];
            if (!targetBone) return;

            const restEntry = rig.restPoseByUuid?.[targetBone.uuid];
            const restLocalQ = restEntry?.localQuaternion
                ? restEntry.localQuaternion.clone()
                : targetBone.quaternion.clone();

            const q0 = frameJointQuaternion(joint, bvhData.frames[0]);
            invFrame0.copy(q0).invert();

            const values = new Float32Array(nFrames * 4);
            for (let f = 0; f < nFrames; f += 1) {
                const qf = frameJointQuaternion(joint, bvhData.frames[f]);
                deltaQ.copy(invFrame0).multiply(qf);
                outQ.copy(restLocalQ).multiply(deltaQ).normalize();
                values[f * 4] = outQ.x;
                values[f * 4 + 1] = outQ.y;
                values[f * 4 + 2] = outQ.z;
                values[f * 4 + 3] = outQ.w;
            }
            const trackName = `${targetBone.name || targetBone.uuid}.quaternion`;
            tracks.push(new THREE.QuaternionKeyframeTrack(trackName, times, values));
            matchedSlots.push(slot);
        });

        if (!tracks.length) {
            throw new Error("Could not match any BVH joints to the target character skeleton.");
        }

        const duration = Math.max(dt, (nFrames - 1) * dt);
        const clip = new THREE.AnimationClip(String(clipName || "BVH Mocap"), duration, tracks);
        return { clip, matchedSlots, frameCount: nFrames, fps: Math.round(1 / dt) };
    }

    function loadBVHText(text, clipName = "BVH Mocap") {
        const bvhData = parseBVH(text);
        const targetItem = (typeof activeItem !== "undefined" && activeItem?.root)
            ? activeItem
            : (Array.isArray(sceneRegistry) ? sceneRegistry.find((e) => e?.isPoserCharacter) || sceneRegistry[0] : null);
        if (!targetItem) throw new Error("Load or add a character before importing BVH mocap.");

        const result = buildClipForItem(bvhData, targetItem, clipName);
        if (!Array.isArray(targetItem.animationClips)) targetItem.animationClips = [];
        targetItem.animationClips.push(result.clip);
        const clipIndex = targetItem.animationClips.length - 1;

        if (window.Poser3DAnimation) {
            window.Poser3DAnimation.refreshUI?.();
            window.Poser3DAnimation.setClip?.(clipIndex);
            window.Poser3DAnimation.seek?.(0, { markDirty: true });
        }
        if (window.Poser3DSequenceTimeline && result.frameCount > 1) {
            window.Poser3DSequenceTimeline.setConfig({
                sourceMode: "clip",
                frameCount: Math.min(256, result.frameCount),
                fps: Math.max(12, Math.min(30, result.fps || 24))
            });
        }
        if (typeof showStatus === "function") {
            showStatus(`Loaded BVH '${clipName}' (${result.frameCount}f, ${result.matchedSlots.length} bones mapped).`);
        }
        return result;
    }

    async function loadBVHFile(file) {
        if (!file) return null;
        const text = await file.text();
        const name = String(file.name || "mocap").replace(/\.bvh$/i, "");
        return loadBVHText(text, name);
    }

    window.Poser3DBVHMocap = {
        parseBVH,
        resolveBvhSlot,
        buildClipForItem,
        loadBVHText,
        loadBVHFile
    };
})();
