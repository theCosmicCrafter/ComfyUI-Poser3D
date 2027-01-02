// Non-destructive visual inspection for generated auto-rig skin weights.
(function () {
    "use strict";

    let active = null;
    let inspectionMaterial = null;

    function requestRender() {
        window.Poser3DRequestRender?.("autorig-inspect");
    }

    function skinnedMeshes(item) {
        const meshes = [];
        item?.root?.traverse?.((object) => {
            if (object.isSkinnedMesh && object.userData?.poser3dAutoRigMesh) meshes.push(object);
        });
        return meshes;
    }

    function material() {
        if (!inspectionMaterial) {
            inspectionMaterial = new THREE.MeshBasicMaterial({
                color: 0xffffff,
                vertexColors: true,
                side: THREE.DoubleSide
            });
            inspectionMaterial.skinning = true;
        }
        return inspectionMaterial;
    }

    function writeColor(array, vertex, r, g, b) {
        const offset = vertex * 3;
        array[offset] = r;
        array[offset + 1] = g;
        array[offset + 2] = b;
    }

    function heatColor(weight) {
        const value = Math.max(0, Math.min(1, weight));
        if (value <= 0.0001) return [0.055, 0.065, 0.085];
        return [Math.min(1, value * 1.25), Math.max(0.04, 0.35 - value * 0.18), Math.max(0, 0.75 - value * 0.95)];
    }

    function influenceColor(count) {
        return [
            [1, 0, 0.9],
            [0.1, 0.8, 0.2],
            [0.95, 0.8, 0.08],
            [1, 0.42, 0.05],
            [1, 0.08, 0.04]
        ][Math.max(0, Math.min(4, count))];
    }

    function recolor() {
        if (!active) return;
        const boneIndexByName = new Map();
        active.meshes[0]?.skeleton?.bones?.forEach((bone, index) => boneIndexByName.set(bone.name, index));
        const selectedIndex = boneIndexByName.get(active.boneName);
        active.records.forEach((record) => {
            const mesh = record.mesh;
            const position = mesh.geometry.getAttribute("position");
            const skinIndices = mesh.geometry.getAttribute("skinIndex");
            const skinWeights = mesh.geometry.getAttribute("skinWeight");
            if (!position || !skinIndices || !skinWeights) return;
            const colors = record.inspectionColor;
            for (let vertex = 0; vertex < position.count; vertex += 1) {
                let total = 0;
                let influences = 0;
                let selectedWeight = 0;
                for (let influence = 0; influence < 4; influence += 1) {
                    const weight = skinWeights.array[vertex * 4 + influence] || 0;
                    total += weight;
                    if (weight > 1e-5) influences += 1;
                    if (selectedIndex != null && skinIndices.array[vertex * 4 + influence] === selectedIndex) selectedWeight += weight;
                }
                let rgb;
                if (active.mode === "influences") rgb = influenceColor(influences);
                else if (active.mode === "unweighted") rgb = total <= 1e-6 ? [1, 0.02, 0.02] : [0.05, 0.18, 0.08];
                else rgb = heatColor(selectedWeight);
                writeColor(colors.array, vertex, rgb[0], rgb[1], rgb[2]);
            }
            colors.needsUpdate = true;
        });
        requestRender();
    }

    function disable() {
        if (!active) return;
        active.records.forEach((record) => {
            if (record.mesh.geometry === record.geometry) {
                if (record.originalColor) record.geometry.setAttribute("color", record.originalColor);
                else record.geometry.deleteAttribute("color");
            }
            record.mesh.material = record.material;
        });
        if (active.bend) {
            active.bend.bone.quaternion.copy(active.bend.quaternion);
        }
        active = null;
        requestRender();
    }

    function enable(item, mode = "heatmap", boneName = null) {
        disable();
        const meshes = skinnedMeshes(item);
        if (!meshes.length) return false;
        const records = meshes.map((mesh) => {
            const position = mesh.geometry.getAttribute("position");
            const inspectionColor = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
            return {
                mesh,
                geometry: mesh.geometry,
                material: mesh.material,
                originalColor: mesh.geometry.getAttribute("color") || null,
                inspectionColor
            };
        });
        records.forEach((record) => {
            record.geometry.setAttribute("color", record.inspectionColor);
            record.mesh.material = material();
        });
        active = {
            item,
            meshes,
            records,
            mode,
            boneName: boneName || meshes[0]?.skeleton?.bones?.[0]?.name || null,
            bend: null
        };
        recolor();
        return true;
    }

    function setMode(mode) {
        if (!active) return;
        active.mode = mode;
        recolor();
    }

    function setBone(boneName) {
        if (!active) return;
        active.boneName = boneName;
        if (active.mode !== "heatmap") active.mode = "heatmap";
        recolor();
    }

    function objectInRoot(object, root) {
        let current = object;
        while (current) {
            if (current === root) return true;
            current = current.parent;
        }
        return false;
    }

    function externalPoseApplied(root) {
        if (!active?.bend || !objectInRoot(active.bend.bone, root)) return;
        active.bend.bone.quaternion.copy(active.bend.quaternion);
        active.bend = null;
    }

    function authoritativeQuaternion(bone) {
        return active?.bend?.bone === bone ? active.bend.quaternion : bone?.quaternion;
    }

    function toggleBend() {
        if (!active) return false;
        if (active.bend) {
            active.bend.bone.quaternion.copy(active.bend.quaternion);
            active.bend = null;
        } else {
            const bone = active.item.root.getObjectByName(active.boneName);
            if (!bone?.isBone) return false;
            const axis = /Leg|Foot|Spine|Neck|Head/.test(active.boneName) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
            active.bend = {
                bone,
                quaternion: bone.quaternion.clone()
            };
            bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, 0.38));
        }
        active.item.root.updateMatrixWorld(true);
        active.meshes.forEach((mesh) => mesh.skeleton?.update?.());
        requestRender();
        return active.bend ? "bent" : "rest";
    }

    window.Poser3DAutoRigInspect = {
        enable,
        disable,
        setMode,
        setBone,
        toggleBend,
        externalPoseApplied,
        authoritativeQuaternion,
        active: () => active
    };
})();
