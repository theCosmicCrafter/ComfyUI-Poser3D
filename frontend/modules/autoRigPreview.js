// Editable skeleton-estimation preview. Preview state is intentionally outside
// bone_pose, scene serialization, and undo history until the later binding slice.
(function () {
    "use strict";

    let current = null;
    let panel = null;
    let dragging = null;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dragPlane = new THREE.Plane();
    const planeHit = new THREE.Vector3();
    const cameraNormal = new THREE.Vector3();

    function requestRender() {
        window.Poser3DRequestRender?.("autorig-preview");
    }

    function ensurePanel() {
        if (panel) return panel;
        panel = document.createElement("div");
        panel.id = "autorig-preview-panel";
        panel.className = "autorig-preview-panel";
        panel.hidden = true;
        panel.innerHTML = `
            <div class="autorig-preview-title">Skeleton estimate preview</div>
            <div id="autorig-preview-summary" class="autorig-preview-summary"></div>
            <label class="autorig-preview-control">Rotate
                <select id="autorig-yaw-select">
                    <option value="0">0°</option>
                    <option value="1">90°</option>
                    <option value="2">180°</option>
                    <option value="3">270°</option>
                </select>
            </label>
            <label class="autorig-preview-control">Forward
                <select id="autorig-forward-select">
                    <option value="1">+Z</option>
                    <option value="-1">−Z</option>
                </select>
            </label>
            <label class="autorig-preview-control autorig-preview-checkbox">
                <input id="autorig-mirror-toggle" type="checkbox"> Flip left/right estimate
            </label>
            <label class="autorig-preview-control autorig-preview-checkbox">
                <input id="autorig-mirror-edit-toggle" type="checkbox" checked> Mirror joint edits
            </label>
            <div class="autorig-preview-actions">
                <button id="btn-autorig-generate" type="button" class="dock-btn dock-btn--accent">Generate rig</button>
                <button id="btn-autorig-reestimate" type="button" class="dock-btn">Re-estimate</button>
                <button id="btn-autorig-clear-preview" type="button" class="dock-btn">Clear</button>
            </div>
            <div class="autorig-preview-note">Drag joints to correct the estimate. Generate creates a reversible skinned rig.</div>`;
        document.body.appendChild(panel);
        document.getElementById("btn-autorig-generate")?.addEventListener("click", () => {
            if (!current || !window.Poser3DAutoRigBinding?.generate) return;
            if (current.item.locked === true) {
                if (typeof showStatus === "function") showStatus("Unlock this object before generating an auto-rig", "error");
                return;
            }
            const generationItem = current.item;
            const vertexCount = Number(generationItem.assetReport?.vertex_count || generationItem.assetReport?.autorig_analysis?.vertex_count || 0);
            if (vertexCount > 100000) {
                const veryDense = vertexCount > 500000;
                const message = veryDense ?
                    `This asset has about ${vertexCount.toLocaleString()} vertices. Auto-rigging may be slow or exceed browser memory; a decimated proxy is recommended. Generate anyway?` :
                    `This asset has about ${vertexCount.toLocaleString()} vertices. Auto-rig weight generation may take longer than usual. Generate anyway?`;
                if (!window.confirm(message)) return;
            }
            const state = serializedState();
            const rebind = current.rebind === true;
            const changedSlots = rebind ? [...current.jointStates.entries()]
                .filter(([slot, position]) => {
                    const original = current.originalPositions?.get(slot);
                    return original && original.distanceToSquared(position) > 1e-10;
                })
                .map(([slot]) => slot) : [];
            const button = document.getElementById("btn-autorig-generate");
            button.disabled = true;
            button.textContent = rebind ? "Rebinding…" : "Generating…";
            window.Poser3DHistory?.commit?.();
            const operation = rebind ?
                window.Poser3DAutoRigBinding.recomputeTargeted(generationItem, state, changedSlots) :
                window.Poser3DAutoRigBinding.generate(generationItem, state);
            operation.then((result) => {
                if (current?.item === generationItem) stop();
                if (typeof markSceneDirty === "function") markSceneDirty();
                window.Poser3DHistory?.commit?.();
                const issueCount = result?.validation?.issues?.length || 0;
                if (typeof showStatus === "function") {
                    const action = rebind ? "Auto-rig joints updated" : "Auto-rig generated";
                    showStatus(issueCount ? `${action} with ${issueCount} validation warning${issueCount === 1 ? "" : "s"}.` : `${action}.`);
                }
            }).catch((error) => {
                if (/cancelled/i.test(error?.message || "")) return;
                console.warn("3D Poser auto-rig generation failed:", error);
                if (typeof showStatus === "function") showStatus(`Auto-rig generation failed: ${error?.message || error}`);
            }).finally(() => {
                button.disabled = false;
                button.textContent = rebind ? "Rebind edited joints" : "Generate rig";
            });
        });
        document.getElementById("btn-autorig-clear-preview")?.addEventListener("click", stop);
        document.getElementById("btn-autorig-reestimate")?.addEventListener("click", () => {
            if (!current) return;
            start(current.item, current.options, { preserveCorrections: false });
        });
        document.getElementById("autorig-yaw-select")?.addEventListener("change", (event) => {
            if (!current) return;
            start(current.item, { ...current.options, yawSteps: Number(event.target.value) });
        });
        document.getElementById("autorig-forward-select")?.addEventListener("change", (event) => {
            if (!current) return;
            start(current.item, { ...current.options, forwardSign: Number(event.target.value) });
        });
        document.getElementById("autorig-mirror-edit-toggle")?.addEventListener("change", (event) => {
            if (current) current.mirrorEdit = event.target.checked;
        });
        document.getElementById("autorig-mirror-toggle")?.addEventListener("change", (event) => {
            if (!current) return;
            start(current.item, { ...current.options, mirrorX: event.target.checked });
        });
        return panel;
    }

    function updatePanel() {
        ensurePanel();
        if (!current) {
            panel.hidden = true;
            return;
        }
        panel.hidden = false;
        document.getElementById("autorig-yaw-select").value = String(current.options.yawSteps || 0);
        document.getElementById("autorig-forward-select").value = String(current.options.forwardSign === -1 ? -1 : 1);
        document.getElementById("autorig-mirror-toggle").checked = Boolean(current.options.mirrorX);
        document.getElementById("autorig-mirror-edit-toggle").checked = current.mirrorEdit !== false;
        const percent = Math.round((current.estimate?.confidence || 0) * 100);
        const completeness = current.estimate?.complete ? "complete" : "low-confidence limbs";
        const fingerSummary = current.estimate?.finger_status ? ["Left", "Right"].map((side) => {
            const status = current.estimate.finger_status[side];
            return status?.state === "detected" ?
                `${side} hand: ${status.separated_count} separated finger chains` :
                `${side} hand: mitten rig (${window.Poser3DAutoRigSkeleton?.describeMittenReason?.(status?.reason) || "low confidence"})`;
        }).join("; ") : "";
        document.getElementById("autorig-preview-summary").textContent = current.rebind ?
            `${current.item.name}: adjust bind joints, then recompute affected weights` :
            `${current.item.name}: ${percent}% confidence, ${completeness}${fingerSummary ? `. ${fingerSummary}` : ""}`;
        const orientationDisabled = current.rebind === true;
        ["autorig-yaw-select", "autorig-forward-select", "autorig-mirror-toggle"].forEach((id) => {
            const control = document.getElementById(id);
            if (control) control.disabled = orientationDisabled;
        });
        const reestimate = document.getElementById("btn-autorig-reestimate");
        if (reestimate) reestimate.hidden = orientationDisabled;
        const generate = document.getElementById("btn-autorig-generate");
        if (generate && !generate.disabled) generate.textContent = orientationDisabled ? "Rebind edited joints" : "Generate rig";
        const note = panel.querySelector(".autorig-preview-note");
        if (note) note.textContent = orientationDisabled ?
            "Drag joints to correct the bind skeleton. Only vertices near edited bones are recomputed." :
            "Drag joints to correct the estimate. Generate creates a reversible skinned rig.";
    }

    function colorFor(slot, confidence) {
        if (confidence < 0.35) return 0xff6b62;
        if (slot.startsWith("Left")) return 0x63d6ff;
        if (slot.startsWith("Right")) return 0x9dff8a;
        return 0xffd166;
    }

    function syncVisuals() {
        if (!current) return;
        current.handles.forEach((mesh, slot) => {
            const position = current.jointStates.get(slot);
            if (!position) return;
            mesh.position.copy(position);
            mesh.material.color.setHex(colorFor(slot, current.estimate.joints[slot]?.confidence ?? 1));
        });
        const positions = current.lineGeometry.getAttribute("position");
        let cursor = 0;
        current.parentPairs.forEach(([child, parent]) => {
            const a = current.jointStates.get(child);
            const b = current.jointStates.get(parent);
            if (!a || !b) return;
            positions.setXYZ(cursor, a.x, a.y, a.z);
            positions.setXYZ(cursor + 1, b.x, b.y, b.z);
            cursor += 2;
        });
        positions.needsUpdate = true;
        current.lineGeometry.computeBoundingSphere();
        requestRender();
    }

    function clearVisuals() {
        if (!current?.group) return;
        current.group.parent?.remove(current.group);
        current.group.traverse((object) => {
            if (object.geometry) object.geometry.dispose?.();
            if (object.material) {
                if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.());
                else object.material.dispose?.();
            }
        });
    }

    function buildVisuals(item, estimate) {
        const group = new THREE.Group();
        group.name = `${item.name}_autorig_preview`;
        group.userData.poser3dAutoRigPreview = true;
        group.userData.poser3dEnvironment = true;
        const handles = new Map();
        const jointStates = new Map();
        const radius = Math.max(0.012, (estimate.normalization?.height || 1.7) * 0.012);
        Object.entries(estimate.joints).forEach(([slot, joint]) => {
            const position = new THREE.Vector3().fromArray(joint.position);
            jointStates.set(slot, position);
            const mesh = new THREE.Mesh(
                new THREE.SphereGeometry(radius, 12, 8),
                new THREE.MeshBasicMaterial({ color: colorFor(slot, joint.confidence), depthTest: false, transparent: true, opacity: 0.92 })
            );
            mesh.name = `autorig_${slot}`;
            mesh.userData.poser3dAutoRigPreview = true;
            mesh.userData.poser3dEnvironment = true;
            mesh.userData.autoRigSlot = slot;
            mesh.renderOrder = 999;
            mesh.position.copy(position);
            handles.set(slot, mesh);
            group.add(mesh);
        });
        const parentPairs = Object.entries(estimate.parent || {})
            .filter(([child, parent]) => parent && estimate.joints[child] && estimate.joints[parent]);
        const lineGeometry = new THREE.BufferGeometry();
        lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(parentPairs.length * 6), 3));
        const lines = new THREE.LineSegments(
            lineGeometry,
            new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false, transparent: true, opacity: 0.72 })
        );
        lines.name = "autorig_skeleton_preview_lines";
        lines.userData.poser3dAutoRigPreview = true;
        lines.userData.poser3dEnvironment = true;
        lines.raycast = () => {};
        lines.renderOrder = 998;
        group.add(lines);
        item.root.add(group);
        return { group, handles, jointStates, parentPairs, lineGeometry };
    }

    function start(item, options = {}, settings = {}) {
        if (!item?.root) return null;
        const previousMirrorEdit = current?.mirrorEdit;
        const correctedPositions = new Map();
        if (settings.preserveCorrections !== false && current?.item === item) {
            Object.entries(current.estimate?.joints || {}).forEach(([slot, joint]) => {
                const position = current.jointStates.get(slot);
                if (joint?.corrected && position) correctedPositions.set(slot, position.clone());
            });
        }
        const estimate = window.Poser3DAutoRigSkeleton?.estimate?.(item.root, {
            analysis: item.assetReport?.autorig_analysis || null,
            forwardSign: options.forwardSign === -1 ? -1 : 1,
            mirrorX: Boolean(options.mirrorX),
            yawSteps: options.yawSteps
        });
        if (!estimate) return null;
        window.Poser3DFreeformRigEditor?.stop?.();
        stop();
        current = {
            item,
            estimate,
            options: {
                forwardSign: options.forwardSign === -1 ? -1 : 1,
                mirrorX: Boolean(options.mirrorX),
                yawSteps: ((Number(options.yawSteps) || 0) % 4 + 4) % 4
            },
            mirrorEdit: previousMirrorEdit !== undefined ? previousMirrorEdit : options.mirrorEdit !== false,
            rebind: false,
            ...buildVisuals(item, estimate)
        };
        correctedPositions.forEach((position, slot) => {
            const target = current.jointStates.get(slot);
            if (!target || !current.estimate.joints[slot]) return;
            target.copy(position);
            current.estimate.joints[slot].position = target.toArray();
            current.estimate.joints[slot].corrected = true;
        });
        syncVisuals();
        updatePanel();
        return current;
    }

    function startFromState(item, skeletonState) {
        if (!item?.root || !skeletonState?.joints) return null;
        const joints = {};
        Object.entries(skeletonState.joints).forEach(([slot, joint]) => {
            joints[slot] = {
                position: joint.position.slice(),
                confidence: Number(joint.confidence) || 1,
                corrected: joint.corrected === true || undefined,
                mirroredFrom: joint.mirroredFrom || undefined,
                estimated: true
            };
        });
        const estimate = {
            schema: "poser3d-autorig-estimate/v1",
            joints,
            parent: { ...(skeletonState.parent || {}) },
            bone_slots: skeletonState.bone_slots?.slice?.() || null,
            rig_type: skeletonState.rig_type || "humanoid",
            template_id: skeletonState.template_id || null,
            corrective_profile: skeletonState.corrective_profile || null,
            confidence: 1,
            complete: true,
            normalization: skeletonState.normalization || null,
            finger_status: skeletonState.finger_status || null,
            warnings: []
        };
        window.Poser3DFreeformRigEditor?.stop?.();
        stop();
        current = {
            item,
            estimate,
            options: { forwardSign: 1, mirrorX: false, yawSteps: 0 },
            mirrorEdit: false,
            rebind: true,
            ...buildVisuals(item, estimate)
        };
        current.originalPositions = new Map();
        current.jointStates.forEach((position, slot) => current.originalPositions.set(slot, position.clone()));
        syncVisuals();
        updatePanel();
        return current;
    }

    function stop() {
        if (current?.item) window.Poser3DAutoRigBinding?.cancel?.(current.item);
        if (!current) return;
        if (dragging) controls.enabled = true;
        clearVisuals();
        current = null;
        dragging = null;
        updatePanel();
        requestRender();
    }

    function active() {
        return current;
    }

    function setExportHidden(hidden) {
        if (current?.group) current.group.visible = !hidden;
    }

    function serializedState() {
        if (!current) return null;
        const joints = {};
        current.jointStates.forEach((position, slot) => {
            joints[slot] = {
                position: position.toArray(),
                confidence: current.estimate.joints[slot]?.confidence ?? 0,
                corrected: current.estimate.joints[slot]?.corrected === true || undefined,
                mirroredFrom: current.estimate.joints[slot]?.mirroredFrom || undefined
            };
        });
        return {
            schema: "poser3d-autorig-preview/v1",
            objectId: current.item.id,
            joints,
            confidence: current.estimate.confidence,
            complete: current.estimate.complete,
            normalization: current.estimate.normalization,
            parent: { ...(current.estimate.parent || {}) },
            bone_slots: current.estimate.bone_slots?.slice?.() || null,
            rig_type: current.estimate.rig_type || "humanoid",
            template_id: current.estimate.template_id || null,
            corrective_profile: current.estimate.corrective_profile || null,
            finger_status: current.estimate.finger_status || null,
            orientation: { ...current.options },
            warnings: current.estimate.warnings.slice()
        };
    }

    function setPointer(event) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    }

    function counterpartSlot(slot) {
        if (slot.startsWith("Left")) return `Right${slot.slice(4)}`;
        if (slot.startsWith("Right")) return `Left${slot.slice(5)}`;
        return null;
    }

    function mirroredPosition(position) {
        const normalization = current?.estimate?.normalization || {};
        const center = normalization.center || [0, 0, 0];
        const yaw = (normalization.yawDegrees || 0) * Math.PI / 180;
        const acrossX = Math.cos(yaw);
        const acrossZ = Math.sin(yaw);
        const forwardX = -Math.sin(yaw);
        const forwardZ = Math.cos(yaw);
        const dx = position.x - center[0];
        const dz = position.z - center[2];
        const across = dx * acrossX + dz * acrossZ;
        const forward = dx * forwardX + dz * forwardZ;
        return new THREE.Vector3(
            center[0] - across * acrossX + forward * forwardX,
            position.y,
            center[2] - across * acrossZ + forward * forwardZ
        );
    }

    function applyMirroredEdit(slot, position) {
        if (current?.mirrorEdit === false) return;
        const counterpart = counterpartSlot(slot);
        const target = counterpart ? current.jointStates.get(counterpart) : null;
        if (!target) return;
        target.copy(mirroredPosition(position));
        if (current.estimate.joints[counterpart]) {
            current.estimate.joints[counterpart].position = target.toArray();
            current.estimate.joints[counterpart].corrected = true;
            current.estimate.joints[counterpart].mirroredFrom = slot;
        }
    }

    function pointerDown(event) {
        if (!current || event.button !== 0 || event.target !== renderer.domElement) return;
        setPointer(event);
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects([...current.handles.values()], false);
        if (!hits.length) return;
        const mesh = hits[0].object;
        const slot = mesh.userData.autoRigSlot;
        const worldPosition = mesh.getWorldPosition(new THREE.Vector3());
        camera.getWorldDirection(cameraNormal);
        dragPlane.setFromNormalAndCoplanarPoint(cameraNormal, worldPosition);
        dragging = { slot, pointerId: event.pointerId };
        controls.enabled = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function pointerMove(event) {
        if (!dragging || !current || event.pointerId !== dragging.pointerId) return;
        setPointer(event);
        raycaster.setFromCamera(pointer, camera);
        if (!raycaster.ray.intersectPlane(dragPlane, planeHit)) return;
        const local = current.group.worldToLocal(planeHit.clone());
        current.jointStates.get(dragging.slot)?.copy(local);
        if (current.estimate.joints[dragging.slot]) {
            current.estimate.joints[dragging.slot].position = local.toArray();
            current.estimate.joints[dragging.slot].corrected = true;
        }
        applyMirroredEdit(dragging.slot, local);
        syncVisuals();
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function pointerUp(event) {
        if (!dragging || event.pointerId !== dragging.pointerId) return;
        dragging = null;
        controls.enabled = true;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("pointermove", pointerMove, true);
    window.addEventListener("pointerup", pointerUp, true);
    window.addEventListener("pointercancel", pointerUp, true);
    window.addEventListener("poser3d:active-item-changed", updatePanel);

    window.Poser3DAutoRigPreview = {
        start,
        startFromState,
        stop,
        active,
        setExportHidden,
        state: serializedState
    };
})();
