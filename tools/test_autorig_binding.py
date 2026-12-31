import argparse
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        obj_path = Path(tmp) / "autorig_restore_cube.obj"
        obj_path.write_text("\n".join([
            "o autorig_restore_cube",
            "v -0.2 -0.2 -0.2", "v 0.2 -0.2 -0.2", "v 0.2 0.2 -0.2", "v -0.2 0.2 -0.2",
            "v -0.2 -0.2 0.2", "v 0.2 -0.2 0.2", "v 0.2 0.2 0.2", "v -0.2 0.2 0.2",
            "f 1 2 3 4", "f 5 8 7 6", "f 1 5 6 2", "f 2 6 7 3", "f 3 7 8 4", "f 5 1 4 8",
            "",
        ]), encoding="utf-8")
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?autorig-binding=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        setup = page.evaluate("""() => {
            function addCylinder(root, name, radius, height, position, heightSegments = 8) {
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, height, 12, heightSegments),
                    new THREE.MeshStandardMaterial({ color: 0xc99076, roughness: 0.7 })
                );
                mesh.name = name;
                mesh.position.fromArray(position);
                root.add(mesh);
                return mesh;
            }
            function addSphere(root, name, radius, position, scale = [1, 1, 1]) {
                const mesh = new THREE.Mesh(
                    new THREE.SphereGeometry(radius, 14, 10),
                    new THREE.MeshStandardMaterial({ color: 0xc99076, roughness: 0.7 })
                );
                mesh.name = name;
                mesh.position.fromArray(position);
                mesh.scale.fromArray(scale);
                root.add(mesh);
                return mesh;
            }
            function addLimb(root, name, radius, start, end, heightSegments = 8) {
                const a = new THREE.Vector3().fromArray(start);
                const b = new THREE.Vector3().fromArray(end);
                const direction = b.clone().sub(a);
                const length = direction.length();
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, length, 12, heightSegments),
                    new THREE.MeshStandardMaterial({ color: 0xc99076, roughness: 0.7 })
                );
                mesh.name = name;
                mesh.position.copy(a).add(b).multiplyScalar(0.5);
                mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
                root.add(mesh);
                return mesh;
            }
            const root = new THREE.Group();
            root.name = 'autorig-binding-humanoid-source';
            const torso = addCylinder(root, 'torso', 0.17, 0.72, [0, 1.12, 0], 8);
            const torsoPositions = torso.geometry.getAttribute('position');
            const torsoMorph = new Float32Array(torsoPositions.count * 3);
            for (let index = 0; index < torsoPositions.count; index += 1) torsoMorph[index * 3] = 0.018;
            torso.geometry.morphAttributes.position = [new THREE.BufferAttribute(torsoMorph, 3)];
            torso.updateMorphTargets();
            torso.morphTargetInfluences[0] = 0.35;
            addSphere(root, 'pelvis', 0.16, [0, 0.80, 0], [1.15, 0.75, 0.85]);
            addCylinder(root, 'neck', 0.045, 0.14, [0, 1.48, 0], 8);
            addSphere(root, 'head', 0.12, [0, 1.64, 0.01], [0.9, 1.08, 0.92]);
            addSphere(root, 'glasses', 0.035, [0, 1.66, 0.105], [1.8, 0.45, 0.7]);
            [-1, 1].forEach((sign) => {
                const side = sign > 0 ? 'left' : 'right';
                addLimb(root, `arm_${side}`, 0.042, [sign * 0.20, 1.34, 0], [sign * 0.55, 0.73, 0], 8);
                addSphere(root, `hand_${side}`, 0.052, [sign * 0.56, 0.70, 0], [0.8, 1.1, 0.8]);
                addCylinder(root, `leg_${side}`, 0.064, 0.72, [sign * 0.105, 0.39, 0], 8);
                addSphere(root, `foot_${side}`, 0.07, [sign * 0.105, 0.04, 0.055], [0.9, 0.35, 1.65]);
            });
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Auto-rig binding humanoid', false, 'autorig_binding_humanoid', null, 'autorig_binding_humanoid.glb', { markDirty: false });
            window.__autoRigBindingItem = item;
            const originalMeshes = [];
            window.__originalMeshesByName = new Map();
            item.root.traverse((object) => {
                if (object.isMesh) {
                    window.__originalMeshesByName.set(object.name, object);
                    originalMeshes.push({
                    name: object.name,
                    vertices: object.geometry.getAttribute('position').count,
                    materialType: object.material.type,
                        visible: object.visible,
                        morphInfluence: object.morphTargetInfluences?.[0] || 0,
                        morphCount: object.geometry.morphAttributes?.position?.length || 0
                    });
                }
            });
            window.Poser3DAutoRigPreview.start(item);
            window.Poser3DHistory.reset();
            return {
                originalMeshes,
                objectId: item.id,
                previewStarted: Boolean(window.Poser3DAutoRigPreview.active()),
                estimateComplete: window.Poser3DAutoRigPreview.state().complete,
                adjustDisplayBeforeRig: (() => {
                    window.Poser3DAutoRigUI.open();
                    const display = getComputedStyle(document.getElementById('btn-autorig-adjust')).display;
                    window.Poser3DAutoRigUI.close();
                    return display;
                })()
            };
        }""")
        assert setup["previewStarted"] is True, setup
        assert setup["estimateComplete"] is True, setup
        assert setup["adjustDisplayBeforeRig"] == "none", setup
        assert len(setup["originalMeshes"]) == 13, setup

        panel_layout = page.evaluate("""() => {
            const panel = document.querySelector('.autorig-preview-panel');
            const actions = document.querySelector('.autorig-preview-actions');
            const buttons = [...actions.querySelectorAll('button')].map((button) => {
                const rect = button.getBoundingClientRect();
                const panelRect = panel.getBoundingClientRect();
                return { id: button.id, rightOverflow: rect.right - panelRect.right, width: rect.width };
            });
            const rect = panel.getBoundingClientRect();
            return { horizontalOverflow: panel.scrollWidth - panel.clientWidth, bottomOverflow: rect.bottom - window.innerHeight, buttons };
        }""")
        assert panel_layout["horizontalOverflow"] <= 1, panel_layout
        assert panel_layout["bottomOverflow"] <= 1, panel_layout
        assert all(button["rightOverflow"] <= 1 for button in panel_layout["buttons"]), panel_layout

        page.click("#btn-autorig-generate")
        page.wait_for_function("window.__autoRigBindingItem?.autoRig?.schema === 'poser3d-autorig/v1'", timeout=15000)
        page.wait_for_timeout(150)

        generated = page.evaluate("""() => {
            const item = window.__autoRigBindingItem;
            const meshes = [];
            const bones = [];
            item.root.traverse((object) => {
                if (object.isBone) bones.push(object.name);
                if (object.isSkinnedMesh) {
                    const weights = object.geometry.getAttribute('skinWeight');
                    const indices = object.geometry.getAttribute('skinIndex');
                    let maxError = 0;
                    let maxInfluences = 0;
                    let unweighted = 0;
                    for (let vertex = 0; vertex < weights.count; vertex += 1) {
                        let total = 0;
                        let count = 0;
                        for (let influence = 0; influence < 4; influence += 1) {
                            const weight = weights.array[vertex * weights.itemSize + influence];
                            total += weight;
                            if (weight > 1e-5) count += 1;
                        }
                        maxError = Math.max(maxError, Math.abs(total - 1));
                        maxInfluences = Math.max(maxInfluences, count);
                        if (total < 1e-6) unweighted += 1;
                    }
                    meshes.push({
                        name: object.name,
                        vertices: object.geometry.getAttribute('position').count,
                        materialType: object.material.type,
                        visible: object.visible,
                        sameObject: window.__originalMeshesByName.get(object.name) === object,
                        morphInfluence: object.morphTargetInfluences?.[0] || 0,
                        morphCount: object.geometry.morphAttributes?.position?.length || 0,
                        maxError,
                        maxInfluences,
                        unweighted,
                        skinIndexComponents: indices.itemSize,
                        skinWeightComponents: weights.itemSize
                    });
                }
            });
            return {
                autoRigSchema: item.autoRig.schema,
                skinnedCount: meshes.length,
                meshes,
                bones,
                humanoidStatus: item.humanoidRig?.validation?.status,
                missingRequired: item.humanoidRig?.validation?.missingRequiredBones || [],
                validation: item.autoRig.validation,
                previewActive: Boolean(window.Poser3DAutoRigPreview.active()),
                serialized: window.Poser3DSceneMetadata.build('binding-test').objects.find((entry) => entry.object_id === String(item.id))?.auto_rig || null,
                history: window.Poser3DHistory.debugInfo()
            };
        }""")
        assert generated["autoRigSchema"] == "poser3d-autorig/v1", generated
        assert generated["skinnedCount"] == len(setup["originalMeshes"]), generated
        assert generated["previewActive"] is False, generated
        assert generated["humanoidStatus"] == "mixamo", generated
        assert not generated["missingRequired"], generated
        assert generated["validation"]["passed"] is True, generated["validation"]
        assert len(generated["bones"]) >= 22, generated["bones"]
        for slot in ["Hips", "Spine", "Head", "LeftHand", "RightHand", "LeftFoot", "RightFoot"]:
            assert slot in generated["bones"], generated["bones"]
        for original, mesh in zip(setup["originalMeshes"], generated["meshes"]):
            assert mesh["name"] == original["name"], {"original": original, "mesh": mesh}
            assert mesh["vertices"] == original["vertices"], {"original": original, "mesh": mesh}
            assert mesh["materialType"] == original["materialType"], {"original": original, "mesh": mesh}
            assert mesh["sameObject"] is True, {"original": original, "mesh": mesh}
            assert mesh["visible"] == original["visible"], {"original": original, "mesh": mesh}
            assert mesh["morphInfluence"] == original["morphInfluence"], {"original": original, "mesh": mesh}
            assert mesh["morphCount"] == original["morphCount"], {"original": original, "mesh": mesh}
            assert mesh["maxError"] < 0.002, mesh
            assert mesh["maxInfluences"] <= 4, mesh
            assert mesh["unweighted"] == 0, mesh
        glasses = next(mesh for mesh in generated["meshes"] if mesh["name"] == "glasses")
        assert glasses["maxInfluences"] == 1, glasses
        assert generated["serialized"]["schema"] == "poser3d-autorig/v1", generated["serialized"]
        assert generated["serialized"]["weight_data"]["data"], generated["serialized"]["weight_data"]

        deformation = page.evaluate("""() => {
            const item = window.__autoRigBindingItem;
            const mesh = (() => {
                let found = null;
                item.root.traverse((object) => {
                    if (!found && object.isSkinnedMesh && object.name === 'arm_right') found = object;
                });
                return found;
            })();
            const sample = 12;
            const before = mesh.boneTransform(sample, new THREE.Vector3()).toArray();
            const bone = item.root.getObjectByName('RightForeArm');
            const restQuaternion = bone.quaternion.clone();
            bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.55));
            item.root.updateMatrixWorld(true);
            mesh.skeleton.update();
            const after = mesh.boneTransform(sample, new THREE.Vector3()).toArray();
            bone.quaternion.copy(restQuaternion);
            item.root.updateMatrixWorld(true);
            mesh.skeleton.update();
            const restored = mesh.boneTransform(sample, new THREE.Vector3()).toArray();
            return { before, after, restored };
        }""")
        moved = sum((deformation["after"][i] - deformation["before"][i]) ** 2 for i in range(3)) ** 0.5
        restore_error = max(abs(deformation["restored"][i] - deformation["before"][i]) for i in range(3))
        assert moved > 0.005, deformation
        assert restore_error < 1e-6, deformation

        undo_redo = page.evaluate("""async () => {
            const item = window.__autoRigBindingItem;
            const weightLength = item.autoRig.weight_data.data.length;
            await new Promise((resolve) => setTimeout(resolve, 100));
            window.Poser3DHistory.commit();
            const beforeEntries = window.Poser3DHistory.debugInfo().entries;
            window.Poser3DHistory.undo();
            await new Promise((resolve) => setTimeout(resolve, 100));
            let skinned = 0;
            let plain = 0;
            let bones = 0;
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) skinned += 1;
                else if (object.isMesh) plain += 1;
                if (object.isBone) bones += 1;
            });
            const undone = { skinned, plain, bones, autoRig: Boolean(item.autoRig) };
            window.Poser3DHistory.redo();
            await new Promise((resolve) => setTimeout(resolve, 100));
            skinned = 0;
            plain = 0;
            bones = 0;
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) skinned += 1;
                else if (object.isMesh) plain += 1;
                if (object.isBone) bones += 1;
            });
            return {
                beforeEntries,
                undone,
                redone: { skinned, plain, bones, autoRig: Boolean(item.autoRig), weightLength: item.autoRig?.weight_data?.data?.length || weightLength }
            };
        }""")
        assert undo_redo["undone"]["skinned"] == 0, undo_redo
        assert undo_redo["undone"]["plain"] == len(setup["originalMeshes"]), undo_redo
        assert undo_redo["undone"]["bones"] == 0, undo_redo
        assert undo_redo["undone"]["autoRig"] is False, undo_redo
        assert undo_redo["redone"]["skinned"] == len(setup["originalMeshes"]), undo_redo
        assert undo_redo["redone"]["plain"] == 0, undo_redo
        assert undo_redo["redone"]["bones"] >= 22, undo_redo
        assert undo_redo["redone"]["autoRig"] is True, undo_redo

        restore_check = page.evaluate("""async () => {
            const item = window.__autoRigBindingItem;
            const metadata = window.Poser3DSceneMetadata.build('binding-restore-test');
            const objectState = metadata.objects.find((entry) => entry.object_id === String(item.id));
            window.Poser3DAutoRigBinding.unbind(item);
            window.Poser3DAutoRigBinding.prepareSceneRestore(metadata);
            const alignment = item.root.children.find((child) => child.userData?.poser3dImportAlignment);
            const unitScale = alignment?.children.find((child) => child.userData?.poser3dUnitScale);
            const modelClone = unitScale?.children[0]?.clone(true);
            const originalBuild = window.Poser3DHumanoidRig.build;
            let bonesAtFirstBuild = 0;
            window.Poser3DHumanoidRig.build = function(root, boneMap) {
                root.traverse((object) => { if (object.isBone) bonesAtFirstBuild += 1; });
                return originalBuild.call(this, root, boneMap);
            };
            const reloadedItem = insertGLTFIntoScene(
                { scene: modelClone, animations: [] },
                'Auto-rig restore clone',
                false,
                'autorig_restore_clone',
                'autorig-clone-asset',
                'autorig_restore_clone.glb',
                { markDirty: false, restoreObjectId: objectState.object_id }
            );
            window.Poser3DHumanoidRig.build = originalBuild;
            const cloneRestore = {
                bonesAtFirstBuild,
                autoRig: Boolean(reloadedItem.autoRig),
                status: reloadedItem.humanoidRig?.validation?.status,
                skinned: (() => { let count = 0; reloadedItem.root.traverse((object) => { if (object.isSkinnedMesh) count += 1; }); return count; })(),
                error: null
            };
            const unbound = { skinned: 0, bones: 0 };
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) unbound.skinned += 1;
                if (object.isBone) unbound.bones += 1;
            });
            restoreSceneState(metadata);
            await new Promise((resolve) => setTimeout(resolve, 100));
            const restored = { skinned: 0, bones: 0, autoRig: Boolean(item.autoRig), status: item.humanoidRig?.validation?.status };
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) restored.skinned += 1;
                if (object.isBone) restored.bones += 1;
            });
            return { unbound, restored, cloneRestore, objectHadPayload: objectState.auto_rig?.schema === 'poser3d-autorig/v1' };
        }""")
        assert restore_check["objectHadPayload"] is True, restore_check
        assert restore_check["unbound"]["skinned"] == 0, restore_check
        assert restore_check["restored"]["skinned"] == len(setup["originalMeshes"]), restore_check
        assert restore_check["restored"]["bones"] >= 22, restore_check
        assert restore_check["restored"]["autoRig"] is True, restore_check
        assert restore_check["restored"]["status"] == "mixamo", restore_check
        assert restore_check["cloneRestore"]["bonesAtFirstBuild"] >= 22, restore_check
        assert restore_check["cloneRestore"]["autoRig"] is True, restore_check
        assert restore_check["cloneRestore"]["status"] == "mixamo", restore_check
        assert restore_check["cloneRestore"]["skinned"] == len(setup["originalMeshes"]), restore_check

        integration = page.evaluate("""async () => {
            const item = window.__autoRigBindingItem;
            const hand = item.root.getObjectByName('RightHand');
            const lower = hand?.parent;
            const upper = lower?.parent;
            let ik = null;
            if (hand && lower && upper && window.SkeletonRig?.solveIKTarget) {
                const upperPos = upper.getWorldPosition(new THREE.Vector3());
                const target = upperPos.clone().add(new THREE.Vector3(0.16, -0.05, 0.12));
                const beforeUpper = upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3()));
                const beforeLower = lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3()));
                const solved = window.SkeletonRig.solveIKTarget('righthand', target.toArray(), { itemId: item.id });
                ik = {
                    solved,
                    error: hand.getWorldPosition(new THREE.Vector3()).distanceTo(target),
                    upperDelta: Math.abs(upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3())) - beforeUpper),
                    lowerDelta: Math.abs(lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3())) - beforeLower)
                };
            }
            const proportionsBefore = item.proportions?.armLength || 1;
            const proportionsApplied = window.Poser3DProportions?.apply?.(item, { armLength: 1.12 }, { markDirty: false }) === true;
            const proportionsAfter = item.proportions?.armLength || null;
            let control = null;
            try {
                const pack = window.Poser3DControlPasses.capture({
                    scene,
                    camera: renderCamera,
                    renderer,
                    registry: sceneRegistry,
                    width: 96,
                    height: 96,
                    passes: ['openpose'],
                    includeFloorInDepth: false,
                    floorCenter: new THREE.Vector3()
                });
                control = {
                    schema: pack.schema,
                    keypointObjects: Array.isArray(pack.keypoints) ? pack.keypoints.length : Object.keys(pack.keypoints || {}).length,
                    openposeBytes: typeof pack.passes?.openpose === 'string' ? pack.passes.openpose.length : 0
                };
            } catch (error) {
                control = { error: error?.message || String(error) };
            }
            const directPose = {
                handKind: window.Poser3DDirectPose?.resolveChain?.(item.humanoidRig, 'RightHand')?.kind || null,
                forearmKind: window.Poser3DDirectPose?.resolveChain?.(item.humanoidRig, 'RightForeArm')?.kind || null,
                spineKind: window.Poser3DDirectPose?.resolveChain?.(item.humanoidRig, 'Spine2')?.kind || null
            };
            const forearmBone = item.humanoidRig?.getBone?.('RightForeArm');
            const anatomical = {
                hasClamp: typeof item.humanoidRig?.adapter?.clampSlotInCanonicalFrame === 'function',
                clamped: false,
                atLimit: null
            };
            if (forearmBone && anatomical.hasClamp) {
                forearmBone.quaternion.setFromEuler(new THREE.Euler(1.8, 0.4, 0.2));
                anatomical.clamped = item.humanoidRig.adapter.clampSlotInCanonicalFrame('RightForeArm', forearmBone) === true;
                anatomical.atLimit = item.humanoidRig.adapter.isSlotAtCanonicalLimit('RightForeArm', forearmBone) === true;
                item.humanoidRig.applyRestPose?.();
            }
            const autopose = {
                supported: window.Poser3DAutoposeLite?.supported?.(item) === true,
                measured: Boolean(window.Poser3DAutoposeLite?.measure?.(item)?.scale)
            };
            return { ik, proportionsBefore, proportionsApplied, proportionsAfter, control, directPose, anatomical, autopose };
        }""")
        assert integration["ik"] is not None, integration
        assert integration["ik"]["solved"]["ok"] is True, integration
        assert integration["ik"]["error"] < 0.01, integration
        assert integration["ik"]["upperDelta"] < 0.001, integration
        assert integration["ik"]["lowerDelta"] < 0.001, integration
        assert integration["proportionsApplied"] is True, integration
        assert integration["proportionsAfter"] != integration["proportionsBefore"], integration
        assert integration["control"]["schema"] == "poser3d-control-pack/v1", integration
        assert integration["control"]["keypointObjects"] > 0, integration
        assert integration["control"]["openposeBytes"] > 100, integration
        assert integration["directPose"] == {"handKind": "limb", "forearmKind": "pole", "spineKind": "spine"}, integration
        assert integration["anatomical"]["hasClamp"] is True, integration
        assert integration["anatomical"]["clamped"] is True, integration
        assert integration["autopose"] == {"supported": True, "measured": True}, integration

        multi_entry_redo = page.evaluate("""() => {
            const item = window.__autoRigBindingItem;
            const bone = item.root.getObjectByName('RightArm');
            const rootX = item.root.position.x;
            window.Poser3DHistory.reset();
            bone.rotation.x = 0.2;
            window.Poser3DHistory.commit();
            bone.rotation.x = 0;
            item.root.position.x = rootX + 0.1;
            window.Poser3DHistory.commit();
            window.Poser3DHistory.undo();
            const undone = { boneX: bone.rotation.x, rootX: item.root.position.x };
            window.Poser3DHistory.redo();
            const redone = { boneX: bone.rotation.x, rootX: item.root.position.x };
            item.root.position.x = rootX;
            item.humanoidRig.applyRestPose?.();
            window.Poser3DHistory.reset();
            return { undone, redone, expectedRootX: rootX };
        }""")
        assert abs(multi_entry_redo["undone"]["boneX"] - 0.2) < 1e-6, multi_entry_redo
        assert abs(multi_entry_redo["redone"]["boneX"]) < 1e-6, multi_entry_redo
        assert abs(multi_entry_redo["redone"]["rootX"] - (multi_entry_redo["expectedRootX"] + 0.1)) < 1e-6, multi_entry_redo


        page.set_input_files("#model-upload", str(obj_path))
        page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'obj' && item.name.includes('autorig_restore_cube'))", timeout=15000)
        workflow_reload = page.evaluate("""async () => {
            const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'obj' && entry.name.includes('autorig_restore_cube'));
            const positions = {
                Hips: [0, 0.9, 0], Spine: [0, 1.04, 0], Spine1: [0, 1.17, 0], Spine2: [0, 1.3, 0], Neck: [0, 1.43, 0], Head: [0, 1.56, 0],
                LeftShoulder: [-0.14, 1.34, 0], LeftArm: [-0.24, 1.32, 0], LeftForeArm: [-0.43, 1.04, 0], LeftHand: [-0.56, 0.78, 0],
                RightShoulder: [0.14, 1.34, 0], RightArm: [0.24, 1.32, 0], RightForeArm: [0.43, 1.04, 0], RightHand: [0.56, 0.78, 0],
                LeftUpLeg: [-0.1, 0.82, 0], LeftLeg: [-0.11, 0.47, 0], LeftFoot: [-0.11, 0.12, 0.02], LeftToeBase: [-0.11, 0.04, 0.15],
                RightUpLeg: [0.1, 0.82, 0], RightLeg: [0.11, 0.47, 0], RightFoot: [0.11, 0.12, 0.02], RightToeBase: [0.11, 0.04, 0.15]
            };
            const joints = {};
            Object.entries(positions).forEach(([slot, position]) => { joints[slot] = { position, confidence: 1 }; });
            const state = {
                schema: 'poser3d-autorig-preview/v1',
                joints,
                normalization: { height: 1.7 },
                orientation: { forwardSign: 1, mirrorX: false, yawSteps: 0 },
                warnings: []
            };
            await window.Poser3DAutoRigBinding.generate(item, state);
            const controlBundle = window.Poser3DCamera.captureControlBundle({ width: 96, height: 96, passes: ['openpose', 'depth', 'line_art'] });
            const controlPassLengths = Object.fromEntries(Object.entries(controlBundle.passes || {}).map(([name, value]) => [name, value.length]));
            const metadata = window.Poser3DSceneMetadata.build('binding-workflow-reload', { includePortableAssets: true });
            const objectState = metadata.objects.find((entry) => entry.object_id === String(item.id));
            const assetId = item.assetId;
            const rows = [...document.querySelectorAll('#scene-list li')];
            const row = rows.find((entry) => entry.textContent.includes('autorig_restore_cube'));
            row?.querySelector('.scene-item-remove')?.click();
            const originalBuild = window.Poser3DHumanoidRig.build;
            let bonesAtFirstBuild = 0;
            window.Poser3DHumanoidRig.build = function(root, boneMap) {
                let count = 0;
                root.traverse((object) => { if (object.isBone) count += 1; });
                bonesAtFirstBuild = Math.max(bonesAtFirstBuild, count);
                window.__autoRigWorkflowBonesAtFirstBuild = bonesAtFirstBuild;
                return originalBuild.call(this, root, boneMap);
            };
            restoreSceneState(metadata);
            window.__autoRigWorkflowBuildRestore = () => {
                window.Poser3DHumanoidRig.build = originalBuild;
            };
            return { assetId, objectId: item.id, embedded: Boolean(metadata.assets?.[assetId]?.data_url), hadAutoRig: objectState?.auto_rig?.schema === 'poser3d-autorig/v1', controlPassLengths };
        }""")
        assert workflow_reload["embedded"] is True, workflow_reload
        assert workflow_reload["hadAutoRig"] is True, workflow_reload
        assert all(workflow_reload["controlPassLengths"].get(name, 0) > 500 for name in ["openpose", "depth", "line_art"]), workflow_reload
        page.wait_for_function("""(assetId) => {
            const item = sceneRegistry.find((entry) => entry.assetId === assetId);
            return item?.autoRig?.schema === 'poser3d-autorig/v1';
        }""", arg=workflow_reload["assetId"], timeout=15000)
        workflow_restored = page.evaluate("""(assetId) => {
            window.__autoRigWorkflowBuildRestore?.();
            const item = sceneRegistry.find((entry) => entry.assetId === assetId);
            let skinned = 0;
            let bones = 0;
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) skinned += 1;
                if (object.isBone) bones += 1;
            });
            return { skinned, bones, autoRig: Boolean(item.autoRig), error: null };
        }""", arg=workflow_reload["assetId"])
        assert workflow_restored["autoRig"] is True, workflow_restored
        assert workflow_restored["skinned"] >= 1, workflow_restored
        assert workflow_restored["bones"] >= 22, workflow_restored
        workflow_build_count = page.evaluate("""(assetId) => {
            const item = sceneRegistry.find((entry) => entry.assetId === assetId);
            return {
                status: item?.humanoidRig?.validation?.status || null,
                bonesAtFirstBuild: window.__autoRigWorkflowBonesAtFirstBuild || 0
            };
        }""", arg=workflow_reload["assetId"])
        assert workflow_build_count["status"] == "mixamo", {"workflow_build_count": workflow_build_count, "workflow_restored": workflow_restored}
        assert workflow_build_count["bonesAtFirstBuild"] >= 22, {"workflow_build_count": workflow_build_count, "workflow_restored": workflow_restored}

        browser.close()

    assert not errors, errors


if __name__ == "__main__":
    main()
