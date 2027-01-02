// Freeform non-humanoid chain editor. Users place or correct explicit chains;
// no universal creature anatomy is inferred or silently imposed.
(function () {
    "use strict";

    let current = null;
    let panel = null;
    let dragging = null;
    let placementMode = "select";
    let strokeActive = false;
    let strokePointerId = null;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dragPlane = new THREE.Plane();
    const planeHit = new THREE.Vector3();
    const cameraNormal = new THREE.Vector3();

    function requestRender() {
        window.Poser3DRequestRender?.("freeform-rig-editor");
    }

    function ensurePanel() {
        if (panel) return panel;
        panel = document.createElement("div");
        panel.id = "freeform-rig-panel";
        panel.className = "autorig-preview-panel freeform-rig-panel";
        panel.hidden = true;
        panel.innerHTML = `
            <div class="autorig-preview-title">Custom chain rig</div>
            <div id="freeform-rig-summary" class="autorig-preview-summary"></div>
            <label class="autorig-preview-control">Template
                <select id="freeform-template-select">
                    <option value="blank">Blank/manual</option>
                    <option value="quadruped">Quadruped</option>
                    <option value="serpent">Serpent/tentacle</option>
                    <option value="winged">Winged creature</option>
                    <option value="hinge">Mechanical hinge</option>
                </select>
            </label>
            <label class="autorig-preview-control">Chain joints
                <input id="freeform-joint-count" type="number" min="2" max="24" value="8">
            </label>
            <div class="autorig-preview-actions">
                <button id="btn-freeform-template" type="button" class="dock-btn">Apply template</button>
                <button id="btn-freeform-place" type="button" class="dock-btn">Place chain</button>
                <button id="btn-freeform-stroke" type="button" class="dock-btn">Stroke chain</button>
                <button id="btn-freeform-delete" type="button" class="dock-btn">Delete last</button>
            </div>
            <div class="autorig-preview-actions">
                <button id="btn-freeform-generate" type="button" class="dock-btn dock-btn--accent">Generate custom rig</button>
                <button id="btn-freeform-clear" type="button" class="dock-btn">Clear</button>
            </div>
            <div class="autorig-preview-note">Drag joints onto the mesh. Place clicks add a chain; stroke drag samples a centerline. Custom NR bones stay outside the humanoid IK and joint-limit rig.</div>`;
        document.body.appendChild(panel);
        document.getElementById("btn-freeform-template")?.addEventListener("click", () => {
            if (!current) return;
            applyTemplate(document.getElementById("freeform-template-select")?.value || "blank");
        });
        document.getElementById("btn-freeform-place")?.addEventListener("click", () => setPlacementMode(placementMode === "place" ? "select" : "place"));
        document.getElementById("btn-freeform-stroke")?.addEventListener("click", () => setPlacementMode(placementMode === "stroke" ? "select" : "stroke"));
        document.getElementById("btn-freeform-delete")?.addEventListener("click", deleteLastJoint);
        document.getElementById("btn-freeform-clear")?.addEventListener("click", stop);
        document.getElementById("btn-freeform-generate")?.addEventListener("click", generate);
        return panel;
    }

    function setPlacementMode(mode) {
        if (dragging || strokeActive) controls.enabled = true;
        dragging = null;
        placementMode = mode;
        strokeActive = false;
        ["place", "stroke"].forEach((name) => {
            const button = document.getElementById(`btn-freeform-${name}`);
            if (button) button.classList.toggle("active", placementMode === name);
        });
        updatePanel();
    }

    function colorFor(slot) {
        if (/Wing/.test(slot)) return 0x9dff8a;
        if (/Hinge/.test(slot)) return 0xffd166;
        if (/Leg|Foot/.test(slot)) return 0x63d6ff;
        return 0xff8a9d;
    }

    function clearVisuals() {
        if (!current?.group) return;
        current.group.parent?.remove(current.group);
        current.group.traverse((object) => {
            object.geometry?.dispose?.();
            if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.());
            else object.material?.dispose?.();
        });
    }

    function syncVisuals() {
        if (!current) return;
        current.handles.forEach((mesh, slot) => {
            const position = current.jointStates.get(slot);
            if (!position) return;
            mesh.position.copy(position);
            mesh.material.color.setHex(colorFor(slot));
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
        updatePanel();
        requestRender();
    }

    function rebuildVisuals() {
        if (!current) return;
        clearVisuals();
        const group = new THREE.Group();
        group.name = `${current.item.name}_freeform_rig_preview`;
        group.userData.poser3dAutoRigPreview = true;
        group.userData.poser3dEnvironment = true;
        const handles = new Map();
        const radius = Math.max(0.012, (current.template?.normalization?.height || 1) * 0.014);
        current.boneSlots.forEach((slot) => {
            const position = current.jointStates.get(slot);
            if (!position) return;
            const mesh = new THREE.Mesh(
                new THREE.SphereGeometry(radius, 12, 8),
                new THREE.MeshBasicMaterial({ color: colorFor(slot), depthTest: false, transparent: true, opacity: 0.92 })
            );
            mesh.name = `freeform_${slot}`;
            mesh.userData.poser3dAutoRigPreview = true;
            mesh.userData.poser3dEnvironment = true;
            mesh.userData.freeformSlot = slot;
            mesh.renderOrder = 999;
            mesh.position.copy(position);
            handles.set(slot, mesh);
            group.add(mesh);
        });
        current.parentPairs = current.boneSlots
            .map((slot) => [slot, current.parent[slot]])
            .filter(([, parent]) => parent && current.jointStates.has(parent));
        const lineGeometry = new THREE.BufferGeometry();
        lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(Math.max(1, current.parentPairs.length) * 6), 3));
        const lines = new THREE.LineSegments(
            lineGeometry,
            new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false, transparent: true, opacity: 0.72 })
        );
        lines.name = "freeform_rig_preview_lines";
        lines.userData.poser3dAutoRigPreview = true;
        lines.userData.poser3dEnvironment = true;
        lines.renderOrder = 998;
        group.add(lines);
        current.item.root.add(group);
        current.group = group;
        current.handles = handles;
        current.lineGeometry = lineGeometry;
        syncVisuals();
    }

    function installTemplate(template) {
        if (!current || !template) return;
        current.template = template;
        current.parent = { ...(template.parent || {}) };
        current.boneSlots = (template.bone_slots || Object.keys(template.joints || {})).slice();
        current.jointStates = new Map();
        current.boneSlots.forEach((slot) => {
            const joint = template.joints?.[slot];
            if (joint?.position) current.jointStates.set(slot, new THREE.Vector3().fromArray(joint.position));
        });
        rebuildVisuals();
    }


    function blankTemplate(item) {
        const metrics = window.Poser3DAutoRigTemplates?.collectMetrics?.(item.root);
        return {
            rig_type: "nonhumanoid",
            template_id: "blank",
            corrective_profile: "generic",
            joints: {},
            parent: {},
            bone_slots: [],
            normalization: { height: Math.max(metrics?.width || 1, metrics?.height || 1, metrics?.depth || 1) },
            warnings: []
        };
    }

    function applyTemplate(templateId) {
        if (!current || current.generationPending) return;
        if (templateId === "blank") {
            installTemplate(blankTemplate(current.item));
            return;
        }
        const template = window.Poser3DAutoRigTemplates?.build?.(current.item, templateId, {
            jointCount: Number(document.getElementById("freeform-joint-count")?.value) || 8
        });
        if (!template) {
            if (typeof showStatus === "function") showStatus("Could not build that template for this mesh", "error");
            return;
        }
        installTemplate(template);
    }

    function start(item, options = {}) {
        if (!item?.root || item.autoRig) return null;
        window.Poser3DAutoRigPreview?.stop?.();
        stop();
        current = {
            item,
            template: null,
            parent: {},
            boneSlots: [],
            jointStates: new Map(),
            parentPairs: [],
            group: null,
            handles: new Map(),
            lineGeometry: null
        };
        placementMode = "select";
        const inference = window.Poser3DAutoRigTemplates?.infer?.(item);
        const templateId = options.template || inference?.template || "blank";
        ensurePanel();
        const select = document.getElementById("freeform-template-select");
        if (select) select.value = templateId;
        if (templateId !== "blank") applyTemplate(templateId);
        else installTemplate(blankTemplate(item));
        updatePanel(inference);
        return current;
    }

    function stop() {
        if (current?.item) window.Poser3DAutoRigBinding?.cancel?.(current.item);
        if (!current) return;
        if (dragging || strokeActive) controls.enabled = true;
        clearVisuals();
        current = null;
        dragging = null;
        strokeActive = false;
        strokePointerId = null;
        placementMode = "select";
        updatePanel();
        requestRender();
    }

    function active() {
        return current;
    }

    function setExportHidden(hidden) {
        if (current?.group) current.group.visible = !hidden;
    }

    function updatePanel(inference = null) {
        if (!panel) return;
        if (!current) {
            panel.hidden = true;
            return;
        }
        panel.hidden = false;
        const count = current.boneSlots.length;
        const templateName = current.template?.template_id || "blank";
        const suggestion = inference?.template ? ` Suggested from geometry: ${inference.template} (${Math.round(inference.confidence * 100)}%).` : "";
        document.getElementById("freeform-rig-summary").textContent =
            `${current.item.name}: ${count} custom joint${count === 1 ? "" : "s"}, ${templateName} template.${suggestion}`;
        const busy = current.generationPending === true;
        const generateButton = document.getElementById("btn-freeform-generate");
        if (generateButton) generateButton.disabled = busy || count < 2;
        ["template", "place", "stroke", "delete", "clear"].forEach((name) => {
            const button = document.getElementById(`btn-freeform-${name}`);
            if (button) button.disabled = busy;
        });
        const templateSelect = document.getElementById("freeform-template-select");
        if (templateSelect) templateSelect.disabled = busy;
        const jointCount = document.getElementById("freeform-joint-count");
        if (jointCount) jointCount.disabled = busy;
    }

    function serializedState() {
        if (!current) return null;
        const joints = {};
        current.jointStates.forEach((position, slot) => {
            joints[slot] = {
                position: position.toArray(),
                confidence: current.template?.joints?.[slot]?.confidence ?? 0.85,
                corrected: true
            };
        });
        return {
            schema: "poser3d-autorig-freeform/v1",
            objectId: current.item.id,
            rig_type: "nonhumanoid",
            template_id: current.template?.template_id || "blank",
            corrective_profile: "generic",
            joints,
            parent: { ...current.parent },
            bone_slots: current.boneSlots.filter((slot) => joints[slot]),
            normalization: current.template?.normalization || null,
            confidence: current.template?.confidence || 0.8,
            complete: current.boneSlots.length >= 2,
            warnings: current.template?.warnings?.slice?.() || []
        };
    }

    function generate() {
        if (!current || current.generationPending || !window.Poser3DAutoRigBinding?.generate) return;
        if (current.item.locked === true) {
            if (typeof showStatus === "function") showStatus("Unlock this object before generating a custom rig", "error");
            return;
        }
        const state = serializedState();
        if (!state || state.bone_slots.length < 2) {
            if (typeof showStatus === "function") showStatus("Place at least two chain joints before generating a rig", "error");
            return;
        }
        const generationItem = current.item;
        current.generationPending = true;
        updatePanel();
        const button = document.getElementById("btn-freeform-generate");
        button.disabled = true;
        button.textContent = "Generating…";
        window.Poser3DHistory?.commit?.();
        window.Poser3DAutoRigBinding.generate(generationItem, state).then((result) => {
            if (current?.item === generationItem) stop();
            if (typeof markSceneDirty === "function") markSceneDirty();
            window.Poser3DHistory?.commit?.();
            const issueCount = result?.validation?.issues?.length || 0;
            if (typeof showStatus === "function") {
                showStatus(issueCount ? `Custom rig generated with ${issueCount} validation warning${issueCount === 1 ? "" : "s"}.` : "Custom rig generated.");
            }
        }).catch((error) => {
            if (!/cancelled/i.test(error?.message || "")) {
                console.warn("3D Poser custom rig generation failed:", error);
                if (typeof showStatus === "function") showStatus(`Custom rig generation failed: ${error?.message || error}`);
            }
        }).finally(() => {
            if (current?.item === generationItem) {
                current.generationPending = false;
                updatePanel();
            }
            button.disabled = false;
            button.textContent = "Generate custom rig";
        });
    }

    function meshHits(event) {
        if (!current) return [];
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const meshes = [];
        current.item.root.traverse((object) => {
            if (!object.isMesh || object.userData?.poser3dEnvironment || object.userData?.poser3dAutoRigPreview) return;
            meshes.push(object);
        });
        return raycaster.intersectObjects(meshes, false);
    }

    function localHitPoint(hit) {
        return current.item.root.worldToLocal(hit.point.clone());
    }

    function nextCustomSlot() {
        let index = 0;
        let slot = "NRCustomRoot";
        while (current.jointStates.has(slot)) {
            index += 1;
            slot = `NRCustom${index}`;
        }
        return slot;
    }

    function addJoint(position) {
        if (!current || current.generationPending) return null;
        const slot = nextCustomSlot();
        current.jointStates.set(slot, position.clone());
        if (!current.template.joints) current.template.joints = {};
        current.template.joints[slot] = { position: position.toArray(), confidence: 0.9, corrected: true };
        const previous = current.boneSlots[current.boneSlots.length - 1];
        if (previous) current.parent[slot] = previous;
        current.boneSlots.push(slot);
        rebuildVisuals();
        return slot;
    }

    function deleteLastJoint() {
        if (!current || current.generationPending || !current.boneSlots.length) return;
        const slot = current.boneSlots.pop();
        current.jointStates.delete(slot);
        delete current.parent[slot];
        delete current.template.joints?.[slot];
        rebuildVisuals();
    }

    function pointerDown(event) {
        if (!current || current.generationPending || event.button !== 0 || event.target !== renderer.domElement) return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const handleHits = raycaster.intersectObjects([...current.handles.values()], false);
        if (handleHits.length) {
            const mesh = handleHits[0].object;
            const slot = mesh.userData.freeformSlot;
            const worldPosition = mesh.getWorldPosition(new THREE.Vector3());
            camera.getWorldDirection(cameraNormal);
            dragPlane.setFromNormalAndCoplanarPoint(cameraNormal, worldPosition);
            dragging = { slot, pointerId: event.pointerId };
            controls.enabled = false;
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if (placementMode === "select") return;
        const hits = meshHits(event);
        if (!hits.length) return;
        const local = localHitPoint(hits[0]);
        if (placementMode === "place") {
            addJoint(local);
        } else if (placementMode === "stroke") {
            strokeActive = true;
            strokePointerId = event.pointerId;
            controls.enabled = false;
            addJoint(local);
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function pointerMove(event) {
        if (!current || current.generationPending) return;
        if (dragging && event.pointerId === dragging.pointerId) {
            const rect = renderer.domElement.getBoundingClientRect();
            pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
            raycaster.setFromCamera(pointer, camera);
            if (!raycaster.ray.intersectPlane(dragPlane, planeHit)) return;
            const local = current.group.worldToLocal(planeHit.clone());
            current.jointStates.get(dragging.slot)?.copy(local);
            if (current.template.joints?.[dragging.slot]) current.template.joints[dragging.slot].position = local.toArray();
            syncVisuals();
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if (!strokeActive || placementMode !== "stroke" || event.pointerId !== strokePointerId) return;
        const hits = meshHits(event);
        if (!hits.length) return;
        const local = localHitPoint(hits[0]);
        const lastSlot = current.boneSlots[current.boneSlots.length - 1];
        const last = lastSlot ? current.jointStates.get(lastSlot) : null;
        const spacing = Math.max(0.025, (current.template?.normalization?.height || 1) * 0.035);
        if (!last || last.distanceTo(local) >= spacing) addJoint(local);
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function pointerUp(event) {
        if (dragging && event.pointerId === dragging.pointerId) {
            dragging = null;
            controls.enabled = true;
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        if (strokeActive && event.pointerId === strokePointerId) {
            strokeActive = false;
            strokePointerId = null;
            controls.enabled = true;
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }

    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("pointermove", pointerMove, true);
    window.addEventListener("pointerup", pointerUp, true);
    window.addEventListener("pointercancel", pointerUp, true);
    window.addEventListener("poser3d:active-item-changed", updatePanel);

    window.Poser3DFreeformRigEditor = {
        start,
        stop,
        active,
        setExportHidden,
        state: serializedState,
        applyTemplate: (templateId) => applyTemplate(templateId),
        addJointAt: (position) => addJoint(new THREE.Vector3().fromArray(position))
    };
})();
