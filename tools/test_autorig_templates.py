import argparse

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?autorig-templates=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        setup = page.evaluate("""() => {
            function addLimb(root, name, radius, start, end, heightSegments = 5) {
                const a = new THREE.Vector3().fromArray(start);
                const b = new THREE.Vector3().fromArray(end);
                const direction = b.clone().sub(a);
                const length = direction.length();
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, length, 10, heightSegments),
                    new THREE.MeshStandardMaterial({ color: 0x9a8068, roughness: 0.8 })
                );
                mesh.name = name;
                mesh.position.copy(a).add(b).multiplyScalar(0.5);
                mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
                root.add(mesh);
                return mesh;
            }
            function addSphere(root, name, radius, position, scale = [1, 1, 1]) {
                const mesh = new THREE.Mesh(
                    new THREE.SphereGeometry(radius, 12, 8),
                    new THREE.MeshStandardMaterial({ color: 0x9a8068, roughness: 0.8 })
                );
                mesh.name = name;
                mesh.position.fromArray(position);
                mesh.scale.fromArray(scale);
                root.add(mesh);
                return mesh;
            }
            const quadrupedRoot = new THREE.Group();
            quadrupedRoot.name = 'autorig-quadruped-source';
            addLimb(quadrupedRoot, 'body', 0.14, [0, 0.52, -0.52], [0, 0.52, 0.52], 8);
            addSphere(quadrupedRoot, 'head', 0.15, [0, 0.68, 0.66], [0.85, 0.9, 1.15]);
            [-1, 1].forEach((x) => {
                [-0.31, 0.31].forEach((z) => {
                    addLimb(quadrupedRoot, `leg_${x}_${z}`, 0.045, [x * 0.12, 0.52, z], [x * 0.12, 0.04, z], 5);
                });
            });
            quadrupedRoot.updateMatrixWorld(true);
            const quadruped = insertGLTFIntoScene({ scene: quadrupedRoot, animations: [] }, 'Template quadruped', false, 'template_quadruped', null, 'template_quadruped.glb', { markDirty: false });
            window.__templateQuadruped = quadruped;
            const inference = window.Poser3DAutoRigTemplates.infer(quadruped);
            window.Poser3DFreeformRigEditor.start(quadruped);
            const state = window.Poser3DFreeformRigEditor.state();
            window.Poser3DHistory.reset();
            return {
                inference,
                state: {
                    rigType: state.rig_type,
                    template: state.template_id,
                    correctiveProfile: state.corrective_profile,
                    slots: state.bone_slots,
                    jointCount: Object.keys(state.joints).length
                },
                panelVisible: !document.getElementById('freeform-rig-panel').hidden,
                humanoidCanonicalOverlap: state.bone_slots.filter((slot) => window.Poser3DAutoRigSkeleton.slots().includes(slot))
            };
        }""")
        assert setup["inference"]["template"] == "quadruped", setup
        assert setup["state"]["rigType"] == "nonhumanoid", setup
        assert setup["state"]["template"] == "quadruped", setup
        assert setup["state"]["correctiveProfile"] == "generic", setup
        assert setup["panelVisible"] is True, setup
        assert setup["state"]["jointCount"] == 17, setup
        assert setup["humanoidCanonicalOverlap"] == [], setup
        initial_layout = page.evaluate("""() => {
            const panel = document.getElementById('freeform-rig-panel').getBoundingClientRect();
            const dock = document.getElementById('bottom-dock')?.getBoundingClientRect();
            return { panelBottom: panel.bottom, dockTop: dock?.top || window.innerHeight, overlap: dock ? panel.bottom - dock.top : 0 };
        }""")
        assert initial_layout["overlap"] <= 1, initial_layout
        for slot in ["NRRoot", "NRSpine1", "NRHead", "NRFrontLeftUpperLeg", "NRFrontLeftFoot"]:
            assert slot in setup["state"]["slots"], setup

        page.click("#btn-freeform-generate")
        page.wait_for_function("window.__templateQuadruped?.autoRig?.schema === 'poser3d-autorig/v1'", timeout=15000)
        page.wait_for_timeout(100)
        quadruped = page.evaluate("""() => {
            const item = window.__templateQuadruped;
            const bones = [];
            const meshes = [];
            item.root.traverse((object) => {
                if (object.isBone) bones.push(object.name);
                if (object.isSkinnedMesh) meshes.push(object);
            });
            const validation = item.autoRig.validation;
            const chainInfluences = [];
            meshes.forEach((mesh) => {
                const indices = mesh.geometry.getAttribute('skinIndex');
                const weights = mesh.geometry.getAttribute('skinWeight');
                for (let vertex = 0; vertex < weights.count; vertex += 1) {
                    let count = 0;
                    for (let influence = 0; influence < 4; influence += 1) {
                        const weight = weights.array[vertex * 4 + influence];
                        if (weight > 0.04 && item.autoRig.skeleton.bone_slots[indices.array[vertex * 4 + influence]]?.startsWith('NR')) count += 1;
                    }
                    if (count >= 2) chainInfluences.push(count);
                }
            });
            const rootPosition = item.root.position.toArray();
            window.Poser3DHistory.undo();
            const undoneAutoRig = Boolean(item.autoRig);
            const undoneSkinned = meshes.some((mesh) => mesh.isSkinnedMesh);
            window.Poser3DHistory.redo();
            return {
                rigType: item.autoRig.rig_type,
                template: item.autoRig.template_id,
                correctiveProfile: item.autoRig.corrective_profile,
                validation,
                bones,
                bonesInPayloadOrder: item.autoRig.skeleton.bone_slots.slice(0, 8),
                skinnedCount: meshes.length,
                smoothBlendVertices: chainInfluences.length,
                rootPosition,
                undoneAutoRig,
                undoneSkinned,
                redoneAutoRig: Boolean(item.autoRig),
                serialized: window.Poser3DSceneMetadata.build('template-test').objects.find((entry) => entry.object_id === String(item.id))?.auto_rig || null,
                boneSelectorOptions: [...(document.getElementById('bcp-bone-select')?.options || [])].map((option) => option.value),
                skeletonActive: window.SkeletonRig.isActive(),
                history: window.Poser3DHistory.debugInfo()
            };
        }""")
        assert quadruped["rigType"] == "nonhumanoid", quadruped
        assert quadruped["template"] == "quadruped", quadruped
        assert quadruped["correctiveProfile"] == "generic", quadruped
        assert quadruped["validation"]["passed"] is True, quadruped["validation"]
        assert quadruped["validation"]["canonical_coverage"] is None, quadruped["validation"]
        assert "Hips" not in quadruped["bones"], quadruped["bones"]
        assert "NRFrontLeftUpperLeg" in quadruped["bones"], quadruped["bones"]
        assert quadruped["skinnedCount"] == 6, quadruped
        assert quadruped["smoothBlendVertices"] > 10, quadruped
        assert quadruped["undoneAutoRig"] is False, quadruped
        assert quadruped["undoneSkinned"] is False, quadruped
        assert quadruped["redoneAutoRig"] is True, quadruped
        assert quadruped["serialized"]["rig_type"] == "nonhumanoid", quadruped
        assert quadruped["skeletonActive"] is True, quadruped
        selected = page.evaluate("""() => {
            window.SkeletonRig.selectBone('NRFrontLeftUpperLeg');
            return {
                selected: window.SkeletonRig.getSelectedBoneName(),
                boneSelectorOptions: [...(document.getElementById('bcp-bone-select')?.options || [])].map((option) => option.value)
            };
        }""")
        assert selected["selected"] == "NRFrontLeftUpperLeg", selected
        assert "NRFrontLeftUpperLeg" in selected["boneSelectorOptions"], selected
        generated_modal = page.evaluate("""() => {
            window.Poser3DAutoRigUI.open();
            const result = {
                status: document.getElementById('autorig-status').textContent,
                summary: document.getElementById('autorig-summary').textContent,
                firstReason: document.getElementById('autorig-reasons').firstElementChild?.textContent || ''
            };
            window.Poser3DAutoRigUI.close();
            return result;
        }""")
        assert generated_modal["status"] == "generated custom rig", generated_modal
        assert "custom chain rig" in generated_modal["summary"], generated_modal
        assert "intentionally skip canonical humanoid slots" in generated_modal["firstReason"], generated_modal

        snake_setup = page.evaluate("""() => {
            const root = new THREE.Group();
            root.name = 'autorig-serpent-source';
            const material = new THREE.MeshStandardMaterial({ color: 0x627c58, roughness: 0.8 });
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.6, 12, 18), material);
            body.name = 'snake_body';
            body.rotation.z = Math.PI / 2;
            body.position.set(0, 0.07, 0);
            root.add(body);
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Template serpent', false, 'template_serpent', null, 'template_serpent.glb', { markDirty: false });
            window.__templateSerpent = item;
            const inference = window.Poser3DAutoRigTemplates.infer(item);
            window.Poser3DFreeformRigEditor.start(item, { template: 'serpent' });
            document.getElementById('freeform-joint-count').value = '8';
            window.Poser3DFreeformRigEditor.applyTemplate('serpent');
            const state = window.Poser3DFreeformRigEditor.state();
            window.Poser3DHistory.reset();
            return { inference, slots: state.bone_slots, joints: Object.keys(state.joints).length };
        }""")
        assert snake_setup["joints"] == 8, snake_setup
        assert snake_setup["slots"][0] == "NRChainRoot", snake_setup
        assert snake_setup["inference"] is None or snake_setup["inference"]["template"] in ["serpent", "quadruped"], snake_setup

        page.click("#btn-freeform-generate")
        page.wait_for_function("window.__templateSerpent?.autoRig?.schema === 'poser3d-autorig/v1'", timeout=15000)
        snake = page.evaluate("""() => {
            const item = window.__templateSerpent;
            const slots = item.autoRig.skeleton.bone_slots;
            const parent = item.autoRig.skeleton.parent;
            const validation = item.autoRig.validation;
            const mesh = (() => { let found = null; item.root.traverse((object) => { if (!found && object.isSkinnedMesh) found = object; }); return found; })();
            const indices = mesh.geometry.getAttribute('skinIndex');
            const weights = mesh.geometry.getAttribute('skinWeight');
            let multiChain = 0;
            let maxChainInfluenceSpread = 0;
            for (let vertex = 0; vertex < weights.count; vertex += 1) {
                const used = [];
                for (let influence = 0; influence < 4; influence += 1) {
                    const weight = weights.array[vertex * 4 + influence];
                    if (weight > 0.04) used.push(indices.array[vertex * 4 + influence]);
                }
                if (used.length >= 2) multiChain += 1;
                if (used.length) maxChainInfluenceSpread = Math.max(maxChainInfluenceSpread, Math.max(...used) - Math.min(...used));
            }
            return { slots, parent, validation, multiChain, maxChainInfluenceSpread, probes: validation.probes.map((probe) => probe.slot) };
        }""")
        assert snake["slots"][0] == "NRChainRoot", snake
        assert snake["slots"][-1] == "NRChain7", snake
        assert snake["parent"]["NRChain1"] == "NRChainRoot", snake
        assert all(key.startswith("NR") for key in snake["parent"]), snake["parent"]
        assert snake["validation"]["passed"] is True, snake["validation"]
        assert len(snake["probes"]) == 7, snake
        assert snake["multiChain"] > 0, snake
        assert snake["maxChainInfluenceSpread"] >= 1, snake

        baseline_reset = page.evaluate("""async () => {
            const item = window.__templateSerpent;
            setActiveItem(item);
            const state = JSON.parse(JSON.stringify(item.autoRig.skeleton));
            state.joints.NRChain1.position[0] += 0.035;
            await window.Poser3DAutoRigBinding.recomputeTargeted(item, state, ['NRChain1']);
            let bone = null;
            item.root.traverse((object) => { if (!bone && object.isBone && object.name === 'NRChain1') bone = object; });
            const expected = bone.position.toArray();
            bone.position.x += 0.1;
            window.SkeletonRig.resetAll();
            return { expected, actual: bone.position.toArray() };
        }""")
        assert max(abs(a - e) for a, e in zip(baseline_reset["actual"], baseline_reset["expected"])) < 1e-6, baseline_reset

        manual_setup = page.evaluate("""() => {
            const root = new THREE.Group();
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 0.12, 12, 1, 1), new THREE.MeshStandardMaterial({ color: 0x777777 }));
            mesh.name = 'mechanical_bar';
            mesh.position.y = 0.08;
            root.add(mesh);
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Manual chain bar', false, 'manual_chain_bar', null, 'manual_chain_bar.glb', { markDirty: false });
            window.__manualChainBar = item;
            window.Poser3DFreeformRigEditor.start(item, { template: 'blank' });
            window.Poser3DFreeformRigEditor.addJointAt([-0.5, 0.08, 0]);
            window.Poser3DFreeformRigEditor.addJointAt([0, 0.08, 0]);
            window.Poser3DFreeformRigEditor.addJointAt([0.5, 0.08, 0]);
            const state = window.Poser3DFreeformRigEditor.state();
            window.Poser3DHistory.reset();
            return { slots: state.bone_slots, parent: state.parent, template: state.template_id };
        }""")
        assert manual_setup["slots"] == ["NRCustomRoot", "NRCustom1", "NRCustom2"], manual_setup
        assert manual_setup["parent"]["NRCustom1"] == "NRCustomRoot", manual_setup
        assert manual_setup["parent"]["NRCustom2"] == "NRCustom1", manual_setup
        assert manual_setup["template"] == "blank", manual_setup
        page.click("#btn-freeform-generate")
        pending_edit = page.evaluate("""() => {
            const before = window.Poser3DFreeformRigEditor.state().bone_slots.length;
            window.Poser3DFreeformRigEditor.addJointAt([0.7, 0.08, 0]);
            return {
                before,
                after: window.Poser3DFreeformRigEditor.state().bone_slots.length,
                generateDisabled: document.getElementById('btn-freeform-generate').disabled,
                placeDisabled: document.getElementById('btn-freeform-place').disabled
            };
        }""")
        assert pending_edit["before"] == pending_edit["after"], pending_edit
        assert pending_edit["generateDisabled"] is True, pending_edit
        assert pending_edit["placeDisabled"] is True, pending_edit
        page.wait_for_function("window.__manualChainBar?.autoRig?.schema === 'poser3d-autorig/v1'", timeout=15000)
        manual = page.evaluate("""() => ({
            validation: window.__manualChainBar.autoRig.validation,
            bones: window.__manualChainBar.autoRig.skeleton.bone_slots,
            correctiveProfile: window.__manualChainBar.autoRig.corrective_profile
        })""")
        assert manual["validation"]["passed"] is True, manual
        assert manual["bones"] == ["NRCustomRoot", "NRCustom1", "NRCustom2"], manual
        assert manual["correctiveProfile"] == "generic", manual

        bone_limit = page.evaluate("""async () => {
            const root = new THREE.Group();
            root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 0.1, 2, 1, 1), new THREE.MeshStandardMaterial()));
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Bone limit bar', false, 'bone_limit_bar', null, 'bone_limit_bar.glb', { markDirty: false });
            const joints = {};
            const parent = {};
            const slots = [];
            for (let index = 0; index < 257; index += 1) {
                const slot = index ? `NRLimit${index}` : 'NRLimitRoot';
                slots.push(slot);
                joints[slot] = { position: [index * 0.001, 0.05, 0], confidence: 1 };
                if (index) parent[slot] = slots[index - 1];
            }
            try {
                await window.Poser3DAutoRigBinding.generate(item, {
                    schema: 'poser3d-autorig-freeform/v1', rig_type: 'nonhumanoid', joints, parent, bone_slots: slots,
                    normalization: { height: 1 }, corrective_profile: 'generic'
                });
                return { rejected: false };
            } catch (error) {
                return { rejected: true, message: error.message, rigged: Boolean(item.autoRig) };
            }
        }""")
        assert bone_limit["rejected"] is True, bone_limit
        assert "at most 256 bones" in bone_limit["message"], bone_limit
        assert bone_limit["rigged"] is False, bone_limit

        winged_template = page.evaluate("""() => {
            const root = new THREE.Group();
            const material = new THREE.MeshStandardMaterial({ color: 0x777777 });
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.9, 10, 4), material);
            body.name = 'winged_body';
            body.position.y = 0.5;
            root.add(body);
            [-1, 1].forEach((side) => {
                const wing = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.035, 0.18, 4, 1, 1), material);
                wing.name = `wing_${side}`;
                wing.position.set(side * 0.42, 0.62, 0);
                root.add(wing);
            });
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Winged fixture', false, 'winged_fixture', null, 'winged_fixture.glb', { markDirty: false });
            const template = window.Poser3DAutoRigTemplates.build(item, 'winged');
            return {
                slots: template.bone_slots,
                leftTip: template.joints.NRLeftWingTip.position,
                rightTip: template.joints.NRRightWingTip.position,
                spine: template.joints.NRSpine1.position,
                parent: template.parent
            };
        }""")
        assert "NRLeftWingTip" in winged_template["slots"], winged_template
        assert abs(winged_template["leftTip"][0]) > abs(winged_template["leftTip"][2]), winged_template
        assert winged_template["leftTip"][0] < 0 < winged_template["rightTip"][0], winged_template
        assert winged_template["parent"]["NRLeftWingMid"] == "NRLeftWingRoot", winged_template
        assert abs(winged_template["spine"][0]) < 0.05, winged_template

        interaction_setup = page.evaluate("""() => {
            const root = new THREE.Group();
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 0.12, 12, 1, 1), new THREE.MeshStandardMaterial({ color: 0x777777 }));
            mesh.name = 'interaction_bar';
            mesh.position.y = 0.08;
            root.add(mesh);
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Interaction chain bar', false, 'interaction_chain_bar', null, 'interaction_chain_bar.glb', { markDirty: false });
            window.__interactionChainBar = item;
            window.Poser3DFreeformRigEditor.start(item, { template: 'blank' });
            document.getElementById('btn-freeform-place').click();
            function screenForLocal(point) {
                const world = item.root.localToWorld(new THREE.Vector3().fromArray(point));
                const rect = renderer.domElement.getBoundingClientRect();
                world.project(camera);
                return [
                    rect.left + (world.x + 1) * 0.5 * rect.width,
                    rect.top + (1 - world.y) * 0.5 * rect.height
                ];
            }
            return {
                start: screenForLocal([-0.42, 0, 0]),
                middle: screenForLocal([0, 0, 0]),
                end: screenForLocal([0.42, 0, 0])
            };
        }""")
        def pointer_event(kind, point, pointer_id=99):
            page.evaluate("""([kind, point, pointerId]) => {
                renderer.domElement.dispatchEvent(new PointerEvent(kind, {
                    clientX: point[0], clientY: point[1], button: 0, pointerId,
                    bubbles: true, cancelable: true, isPrimary: true
                }));
            }""", [kind, interaction_setup[point], pointer_id])

        pointer_event("pointerdown", "start")
        pointer_event("pointerup", "start")
        assert page.evaluate("controls.enabled") is True
        placed_count = page.evaluate("window.Poser3DFreeformRigEditor.state().bone_slots.length")
        if placed_count != 1:
            debug_hit = page.evaluate("""([point]) => {
                const rect = renderer.domElement.getBoundingClientRect();
                const pointer = new THREE.Vector2(((point[0] - rect.left) / rect.width) * 2 - 1, -((point[1] - rect.top) / rect.height) * 2 + 1);
                const ray = new THREE.Raycaster();
                ray.setFromCamera(pointer, camera);
                const meshes = [];
                window.__interactionChainBar.root.traverse((object) => { if (object.isMesh && !object.userData?.poser3dEnvironment) meshes.push(object); });
                return {
                    rect: [rect.left, rect.top, rect.width, rect.height],
                    pointer: pointer.toArray(),
                    meshCount: meshes.length,
                    hits: ray.intersectObjects(meshes, false).map((hit) => ({ name: hit.object.name, point: hit.point.toArray(), distance: hit.distance })),
                    buttonActive: document.getElementById('btn-freeform-place').className,
                    editorActive: Boolean(window.Poser3DFreeformRigEditor.active()),
                    cameraPosition: camera.position.toArray(),
                    meshWorld: meshes[0]?.getWorldPosition(new THREE.Vector3()).toArray()
                };
            }""", [interaction_setup["start"]])
            raise AssertionError({"placed_count": placed_count, "points": interaction_setup, "debug_hit": debug_hit})
        page.evaluate("document.getElementById('btn-freeform-delete').click()")
        assert page.evaluate("window.Poser3DFreeformRigEditor.state().bone_slots.length") == 0
        page.evaluate("document.getElementById('btn-freeform-stroke').click()")
        pointer_event("pointerdown", "start")
        stroke_points = []
        for step in range(1, 11):
            t = step / 10
            stroke_points.append([
                interaction_setup["start"][0] + (interaction_setup["end"][0] - interaction_setup["start"][0]) * t,
                interaction_setup["start"][1] + (interaction_setup["end"][1] - interaction_setup["start"][1]) * t,
            ])
        for point in stroke_points:
            page.evaluate("""([point]) => {
                renderer.domElement.dispatchEvent(new PointerEvent('pointermove', {
                    clientX: point[0], clientY: point[1], button: 0, pointerId: 99,
                    bubbles: true, cancelable: true, isPrimary: true
                }));
            }""", [point])
        pointer_event("pointerup", "end")
        assert page.evaluate("controls.enabled") is True
        export_visibility = page.evaluate("""() => {
            const group = window.Poser3DFreeformRigEditor.active()?.group;
            const originalRender = renderer.render.bind(renderer);
            let visibleDuringExport = null;
            renderer.render = (renderScene, renderCamera) => {
                visibleDuringExport = group.visible;
                originalRender(renderScene, renderCamera);
            };
            renderForExport();
            renderer.render = originalRender;
            return { visibleDuringExport, visibleAfterExport: group.visible };
        }""")
        assert export_visibility["visibleDuringExport"] is False, export_visibility
        assert export_visibility["visibleAfterExport"] is True, export_visibility
        interaction = page.evaluate("""() => ({
            count: window.Poser3DFreeformRigEditor.state().bone_slots.length,
            slots: window.Poser3DFreeformRigEditor.state().bone_slots,
            parent: window.Poser3DFreeformRigEditor.state().parent
        })""")
        assert interaction["count"] >= 5, interaction
        assert interaction["slots"][0] == "NRCustomRoot", interaction
        assert interaction["parent"]["NRCustom1"] == "NRCustomRoot", interaction
        editor_transition = page.evaluate("""() => {
            const item = window.__interactionChainBar;
            window.Poser3DFreeformRigEditor.start(item, { template: 'blank' });
            const joints = {
                Hips: { position: [0, 0.08, 0], confidence: 1 },
                Spine: { position: [0.2, 0.08, 0], confidence: 1 }
            };
            window.Poser3DAutoRigPreview.startFromState(item, {
                joints,
                parent: { Spine: 'Hips' },
                bone_slots: ['Hips', 'Spine'],
                normalization: { height: 1 }
            });
            return {
                freeformActive: Boolean(window.Poser3DFreeformRigEditor.active()),
                humanoidPreviewActive: Boolean(window.Poser3DAutoRigPreview.active())
            };
        }""")
        assert editor_transition["freeformActive"] is False, editor_transition
        assert editor_transition["humanoidPreviewActive"] is True, editor_transition
        page.evaluate("window.Poser3DAutoRigPreview.stop()")
        assert page.evaluate("Boolean(window.__interactionChainBar.autoRig)") is False

        removal_cleanup = page.evaluate("""() => {
            const item = window.__interactionChainBar;
            window.Poser3DFreeformRigEditor.start(item, { template: 'blank' });
            removeRegistryItem(item);
            return {
                editorActive: Boolean(window.Poser3DFreeformRigEditor.active()),
                inScene: Boolean(item.root.parent)
            };
        }""")
        assert removal_cleanup["editorActive"] is False, removal_cleanup
        assert removal_cleanup["inScene"] is False, removal_cleanup

        cube = page.evaluate("""() => {
            const root = new THREE.Group();
            root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Template cube', false, 'template_cube', null, 'template_cube.glb', { markDirty: false });
            window.Poser3DAutoRigUI.open();
            const result = {
                analysis: item.assetReport.rig_state,
                buttonShown: window.Poser3DAutoRigUI.shouldShowButton(item),
                estimateHidden: document.getElementById('btn-autorig-estimate').hidden,
                freeformHidden: document.getElementById('btn-autorig-freeform').hidden,
                autoRigBeforeClose: Boolean(item.autoRig),
                summary: document.getElementById('autorig-summary').textContent
            };
            window.Poser3DAutoRigUI.close();
            return result;
        }""")
        assert cube["analysis"] == "static_prop", cube
        assert cube["buttonShown"] is True, cube
        assert cube["estimateHidden"] is True, cube
        assert cube["freeformHidden"] is False, cube
        assert cube["autoRigBeforeClose"] is False, cube
        assert "only if articulation is intentional" in cube["summary"], cube

        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    main()
