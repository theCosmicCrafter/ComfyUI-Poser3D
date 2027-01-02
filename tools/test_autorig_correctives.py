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
        page.goto(base_url + "/poser3d_ui/index.html?autorig-correctives=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        setup = page.evaluate("""() => {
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
            root.name = 'autorig-correctives-fingered-humanoid';
            addCylinder(root, 'torso', 0.17, 0.72, [0, 1.12, 0], 8);
            addSphere(root, 'pelvis', 0.16, [0, 0.80, 0], [1.15, 0.75, 0.85]);
            addCylinder(root, 'neck', 0.045, 0.14, [0, 1.48, 0], 8);
            addSphere(root, 'head', 0.12, [0, 1.64, 0.01], [0.9, 1.08, 0.92]);
            [-1, 1].forEach((sign) => {
                const side = sign > 0 ? 'left' : 'right';
                addLimb(root, `upper_arm_${side}`, 0.042, [sign * 0.18, 1.35, 0], [sign * 0.46, 1.35, 0], 8);
                addLimb(root, `forearm_${side}`, 0.038, [sign * 0.46, 1.35, 0], [sign * 0.68, 1.35, 0], 8);
                addSphere(root, `palm_${side}`, 0.052, [sign * 0.72, 1.35, 0], [1.3, 0.65, 1.15]);
                [-0.048, -0.016, 0.016, 0.048].forEach((z, index) => {
                    const length = [0.13, 0.155, 0.145, 0.12][index];
                    addLimb(root, `finger_${side}_${index}`, 0.0075, [sign * 0.745, 1.35, z], [sign * (0.745 + length), 1.35, z], 4);
                });
                addLimb(root, `thumb_${side}`, 0.008, [sign * 0.72, 1.342, sign * 0.046], [sign * 0.81, 1.33, sign * 0.095], 4);
                addCylinder(root, `leg_${side}`, 0.064, 0.72, [sign * 0.105, 0.39, 0], 8);
                addSphere(root, `foot_${side}`, 0.07, [sign * 0.105, 0.04, 0.055], [0.9, 0.35, 1.65]);
            });
            root.updateMatrixWorld(true);
            const item = insertGLTFIntoScene({ scene: root, animations: [] }, 'Auto-rig corrective humanoid', false, 'autorig_corrective_humanoid', null, 'autorig_corrective_humanoid.glb', { markDirty: false });
            window.__autoRigCorrectiveItem = item;
            window.Poser3DAutoRigPreview.start(item);
            window.Poser3DHistory.reset();
            return {
                activeIsItem: activeItem === item,
                previewStarted: Boolean(window.Poser3DAutoRigPreview.active()),
                estimateComplete: window.Poser3DAutoRigPreview.state().complete,
                fingerStatus: window.Poser3DAutoRigPreview.state().finger_status
            };
        }""")
        assert setup["activeIsItem"] is True, setup
        assert setup["previewStarted"] is True, setup
        assert setup["estimateComplete"] is True, setup
        assert setup["fingerStatus"]["Left"]["state"] == "detected", setup
        assert setup["fingerStatus"]["Right"]["state"] == "detected", setup

        page.click("#btn-autorig-generate")
        page.wait_for_function("window.__autoRigCorrectiveItem?.autoRig?.schema === 'poser3d-autorig/v1'", timeout=15000)
        page.wait_for_timeout(100)

        generated = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            const bones = [];
            const meshes = [];
            item.root.traverse((object) => {
                if (object.isBone) bones.push(object.name);
                if (object.isSkinnedMesh) meshes.push(object);
            });
            const boneIndexByName = new Map();
            meshes[0]?.skeleton?.bones?.forEach((bone, index) => boneIndexByName.set(bone.name, index));
            const contralateral = { maxWeight: 0, samples: 0 };
            const rightLeg = meshes.find((mesh) => mesh.name === 'leg_right');
            if (rightLeg) {
                const positions = rightLeg.geometry.getAttribute('position');
                const indices = rightLeg.geometry.getAttribute('skinIndex');
                const weights = rightLeg.geometry.getAttribute('skinWeight');
                const leftBones = ['LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase'].map((slot) => boneIndexByName.get(slot));
                rightLeg.updateMatrixWorld(true);
                const inverseRoot = new THREE.Matrix4().copy(item.root.matrixWorld).invert();
                const world = new THREE.Vector3();
                for (let vertex = 0; vertex < positions.count; vertex += 1) {
                    world.fromBufferAttribute(positions, vertex).applyMatrix4(rightLeg.matrixWorld).applyMatrix4(inverseRoot);
                    if (world.x > -0.12 || world.y > 0.72) continue;
                    let weight = 0;
                    for (let influence = 0; influence < 4; influence += 1) {
                        if (leftBones.includes(indices.array[vertex * 4 + influence])) weight += weights.array[vertex * 4 + influence];
                    }
                    contralateral.maxWeight = Math.max(contralateral.maxWeight, weight);
                    contralateral.samples += 1;
                }
            }
            const handResult = window.Poser3DHandRigController.applyHandPoseWithPalmSpread(item.humanoidRig, 'right', {
                palmSpread: 0,
                curl: { thumb: 0.4, index: 0.65, middle: 0.65, ring: 0.65, pinky: 0.65 },
                spread: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 }
            });
            return {
                bones,
                skinnedCount: meshes.length,
                humanoidStatus: item.humanoidRig?.validation?.status,
                validationPassed: item.autoRig.validation?.passed,
                handResult,
                contralateral,
                correctiveCounts: item.autoRig.weight_data.meshes.map((mesh) => ({
                    key: mesh.key,
                    contralateral: mesh.contralateral_vertex_count || 0,
                    regional: mesh.regional_vertex_count || 0,
                    appendage: mesh.appendage_vertex_count || 0,
                    face: mesh.face_vertex_count || 0
                })),
                payloadBones: item.autoRig.skeleton.bone_slots.length
            };
        }""")
        assert generated["validationPassed"] is True, generated
        assert generated["humanoidStatus"] == "mixamo", generated
        assert generated["payloadBones"] >= 52, generated
        assert generated["handResult"]["ok"] is True, generated["handResult"]
        assert generated["handResult"]["applied"] >= 15, generated["handResult"]
        for side in ["Left", "Right"]:
            for finger in ["Thumb", "Index", "Middle", "Ring", "Pinky"]:
                for joint in [1, 2, 3]:
                    assert f"{side}Hand{finger}{joint}" in generated["bones"], generated["bones"]
        assert generated["contralateral"]["samples"] > 10, generated["contralateral"]
        assert generated["contralateral"]["maxWeight"] < 0.08, generated["contralateral"]
        assert any(entry["contralateral"] > 0 for entry in generated["correctiveCounts"]), generated["correctiveCounts"]
        assert any(entry["regional"] > 0 for entry in generated["correctiveCounts"]), generated["correctiveCounts"]
        assert any(entry["face"] > 0 for entry in generated["correctiveCounts"]), generated["correctiveCounts"]

        inspection = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            const firstMesh = (() => {
                let found = null;
                item.root.traverse((object) => { if (!found && object.isSkinnedMesh) found = object; });
                return found;
            })();
            const originalMaterial = firstMesh.material;
            window.Poser3DAutoRigUI.open();
            const inspectionVisible = document.getElementById('autorig-inspection')?.hidden === false;
            const boneSelect = document.getElementById('autorig-inspect-bone');
            boneSelect.value = 'RightForeArm';
            boneSelect.dispatchEvent(new Event('change', { bubbles: true }));
            const color = firstMesh.geometry.getAttribute('color');
            const colors = color ? Array.from(color.array.slice(0, 90)) : [];
            const heat = {
                inspectionVisible,
                inspectionPresentation: document.getElementById('autorig-modal')?.classList.contains('inspection-active'),
                overlayPointerEvents: getComputedStyle(document.getElementById('autorig-modal')).pointerEvents,
                materialType: firstMesh.material.type,
                skinning: firstMesh.material.skinning === true,
                hasColor: Boolean(color),
                colorVariance: colors.length ? Math.max(...colors) - Math.min(...colors) : 0,
                boneOptions: [...boneSelect.options].length
            };
            const bone = item.root.getObjectByName('RightForeArm');
            const before = bone.quaternion.clone();
            document.getElementById('btn-autorig-inspect-bend').click();
            const bentChanged = bone.quaternion.angleTo(before) > 0.05;
            document.getElementById('btn-autorig-inspect-bend').click();
            const restored = bone.quaternion.angleTo(before) < 1e-7;
            document.getElementById('autorig-inspect-mode').value = 'influences';
            document.getElementById('autorig-inspect-mode').dispatchEvent(new Event('change', { bubbles: true }));
            const influenceMode = window.Poser3DAutoRigInspect.active()?.mode;
            document.getElementById('autorig-inspect-mode').value = 'unweighted';
            document.getElementById('autorig-inspect-mode').dispatchEvent(new Event('change', { bubbles: true }));
            const unweightedMode = window.Poser3DAutoRigInspect.active()?.mode;
            document.getElementById('autorig-inspect-mode').value = 'influences';
            document.getElementById('autorig-inspect-mode').dispatchEvent(new Event('change', { bubbles: true }));
            boneSelect.value = 'LeftForeArm';
            boneSelect.dispatchEvent(new Event('change', { bubbles: true }));
            const modeAfterBoneChange = window.Poser3DAutoRigInspect.active()?.mode;
            const selectorAfterBoneChange = document.getElementById('autorig-inspect-mode').value;
            document.getElementById('btn-autorig-inspect-off').click();
            return {
                heat,
                bentChanged,
                restored,
                influenceMode,
                unweightedMode,
                modeAfterBoneChange,
                selectorAfterBoneChange,
                off: !window.Poser3DAutoRigInspect.active(),
                presentationCleared: !document.getElementById('autorig-modal')?.classList.contains('inspection-active'),
                materialRestored: firstMesh.material === originalMaterial,
                colorRemoved: !firstMesh.geometry.getAttribute('color'),
                modalOverflow: document.querySelector('.autorig-card').scrollWidth - document.querySelector('.autorig-card').clientWidth
            };
        }""")
        assert inspection["heat"]["inspectionVisible"] is True, inspection
        assert inspection["heat"]["inspectionPresentation"] is True, inspection
        assert inspection["heat"]["overlayPointerEvents"] == "none", inspection
        assert inspection["heat"]["materialType"] == "MeshBasicMaterial", inspection
        assert inspection["heat"]["skinning"] is True, inspection
        assert inspection["heat"]["hasColor"] is True, inspection
        assert inspection["heat"]["colorVariance"] > 0.01, inspection
        assert inspection["heat"]["boneOptions"] >= 52, inspection
        assert inspection["bentChanged"] is True, inspection
        assert inspection["restored"] is True, inspection
        assert inspection["influenceMode"] == "influences", inspection
        assert inspection["unweightedMode"] == "unweighted", inspection
        assert inspection["modeAfterBoneChange"] == "heatmap", inspection
        assert inspection["selectorAfterBoneChange"] == "heatmap", inspection
        assert inspection["off"] is True, inspection
        assert inspection["presentationCleared"] is True, inspection
        assert inspection["materialRestored"] is True, inspection
        assert inspection["colorRemoved"] is True, inspection
        assert inspection["modalOverflow"] <= 1, inspection

        interleaved = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            const mesh = (() => {
                let found = null;
                item.root.traverse((object) => { if (!found && object.isSkinnedMesh) found = object; });
                return found;
            })();
            const geometry = mesh.geometry;
            const originalPosition = geometry.getAttribute('position');
            const count = originalPosition.count;
            const interleavedBuffer = new THREE.InterleavedBuffer(new Float32Array(count * 6), 6);
            for (let vertex = 0; vertex < count; vertex += 1) {
                interleavedBuffer.array[vertex * 6] = originalPosition.getX(vertex);
                interleavedBuffer.array[vertex * 6 + 1] = originalPosition.getY(vertex);
                interleavedBuffer.array[vertex * 6 + 2] = originalPosition.getZ(vertex);
                interleavedBuffer.array[vertex * 6 + 3] = 0.25;
                interleavedBuffer.array[vertex * 6 + 4] = 0.5;
                interleavedBuffer.array[vertex * 6 + 5] = 0.75;
            }
            const interleavedPosition = new THREE.InterleavedBufferAttribute(interleavedBuffer, 3, 0);
            const interleavedColor = new THREE.InterleavedBufferAttribute(interleavedBuffer, 3, 3);
            geometry.setAttribute('position', interleavedPosition);
            geometry.setAttribute('color', interleavedColor);
            const before = Array.from(interleavedBuffer.array.slice(0, 18));
            window.Poser3DAutoRigInspect.enable(item, 'heatmap', 'RightForeArm');
            window.Poser3DAutoRigInspect.disable();
            const after = Array.from(interleavedBuffer.array.slice(0, 18));
            const colorRestored = geometry.getAttribute('color') === interleavedColor;
            geometry.setAttribute('position', originalPosition);
            geometry.deleteAttribute('color');
            return { before, after, colorRestored };
        }""")
        assert interleaved["after"] == interleaved["before"], interleaved
        assert interleaved["colorRestored"] is True, interleaved

        material_mode_inspection = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            window.Poser3DAutoRigInspect.enable(item, 'heatmap', 'RightForeArm');
            window.Poser3DMaterials.setMode('clay', { silent: true });
            const inactive = !window.Poser3DAutoRigInspect.active();
            window.Poser3DMaterials.setMode('original', { silent: true });
            return { inactive };
        }""")
        assert material_mode_inspection["inactive"] is True, material_mode_inspection

        bend_capture = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            const bone = item.root.getObjectByName('RightForeArm');
            const original = bone.quaternion.clone();
            window.Poser3DHistory.commit();
            window.Poser3DAutoRigInspect.enable(item, 'heatmap', 'RightForeArm');
            window.Poser3DAutoRigInspect.toggleBend();
            const commitWithBend = window.Poser3DHistory.commit();
            const metadata = window.Poser3DSceneMetadata.build('inspection-bend-probe', { includePortableAssets: false });
            const objectState = metadata.objects.find((entry) => String(entry.object_id) === String(item.id));
            const boneState = objectState.bone_pose.find((entry) => entry.name === 'RightForeArm');
            const originalArray = original.toArray();
            const metadataMaxDelta = Math.max(...boneState.quaternion.map((value, index) => Math.abs(value - originalArray[index])));
            const replacement = original.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.23));
            applyBonePose(item.root, [{
                name: 'RightForeArm',
                position: bone.position.toArray(),
                quaternion: replacement.toArray(),
                scale: bone.scale.toArray()
            }]);
            const bendInvalidated = !window.Poser3DAutoRigInspect.active()?.bend;
            const appliedReplacement = bone.quaternion.angleTo(replacement) < 1e-6;
            window.Poser3DAutoRigInspect.disable();
            const preservedReplacement = bone.quaternion.angleTo(replacement) < 1e-6;
            bone.quaternion.copy(original);
            item.root.updateMatrixWorld(true);
            window.Poser3DHistory.commit();

            window.Poser3DAutoRigInspect.enable(item, 'heatmap', 'RightForeArm');
            window.Poser3DAutoRigInspect.toggleBend();
            const bentAgain = bone.quaternion.angleTo(original) > 0.05;
            const spine = item.root.getObjectByName('Spine');
            window.applyBonePose(item.root, [{
                name: 'Spine',
                position: spine.position.toArray(),
                quaternion: spine.quaternion.toArray(),
                scale: spine.scale.toArray()
            }]);
            const omittedRestored = bone.quaternion.angleTo(original) < 1e-6;
            window.Poser3DAutoRigInspect.disable();
            return { commitWithBend, metadataMaxDelta, bendInvalidated, appliedReplacement, preservedReplacement, bentAgain, omittedRestored };
        }""")
        assert bend_capture["commitWithBend"] is False, bend_capture
        assert bend_capture["metadataMaxDelta"] < 0.001, bend_capture
        assert bend_capture["bendInvalidated"] is True, bend_capture
        assert bend_capture["appliedReplacement"] is True, bend_capture
        assert bend_capture["preservedReplacement"] is True, bend_capture
        assert bend_capture["bentAgain"] is True, bend_capture
        assert bend_capture["omittedRestored"] is True, bend_capture

        before_rebind = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            item.humanoidRig?.applyRestPose?.();
            item.root.traverse((object) => {
                if (object.isSkinnedMesh && object.name === 'leg_left') object.name = '';
            });
            item.root.updateMatrixWorld(true);
            window.__autoRigBeforeRebindData = item.autoRig.weight_data.data;
            const decoded = window.Poser3DAutoRigWeights.decodePackedWeights(item.autoRig.weight_data).meshes;
            const leftLegWeights = decoded.find((mesh) => mesh.key.includes('leg_left'));
            window.__autoRigBeforeLeftLegRows = leftLegWeights ? {
                indices: Array.from(leftLegWeights.skinIndices),
                weights: Array.from(leftLegWeights.skinWeights)
            } : null;
            const bone = item.root.getObjectByName('RightForeArm');
            bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.6));
            item.root.updateMatrixWorld(true);
            window.__autoRigPosedForearmQuat = bone.quaternion.toArray();
            return {
                boneY: bone.position.y,
                totalVertices: item.autoRig.weight_data.meshes.reduce((sum, mesh) => sum + mesh.vertex_count, 0)
            };
        }""")
        page.evaluate("""() => {
            document.getElementById('btn-autorig-adjust').click();
            const preview = window.Poser3DAutoRigPreview.active();
            preview.jointStates.get('RightForeArm').y -= 0.05;
        }""")
        page.click("#btn-autorig-generate")
        page.wait_for_function("window.__autoRigCorrectiveItem?.autoRig?.weight_generation?.targeted === true", timeout=15000)
        rebound = page.evaluate("""() => {
            const item = window.__autoRigCorrectiveItem;
            const bone = item.root.getObjectByName('RightForeArm');
            const decoded = window.Poser3DAutoRigWeights.decodePackedWeights(item.autoRig.weight_data).meshes;
            const leftLegWeights = decoded.find((mesh) => mesh.key.includes('leg_left'));
            let untouchedDiffs = 0;
            let firstUntouchedDiff = null;
            if (leftLegWeights && window.__autoRigBeforeLeftLegRows) {
                for (let index = 0; index < leftLegWeights.skinWeights.length; index += 1) {
                    const indexDiff = leftLegWeights.skinIndices[index] !== window.__autoRigBeforeLeftLegRows.indices[index];
                    const weightDiff = Math.abs(leftLegWeights.skinWeights[index] - window.__autoRigBeforeLeftLegRows.weights[index]) >= 1e-7;
                    if (indexDiff || weightDiff) {
                        untouchedDiffs += 1;
                        if (!firstUntouchedDiff) firstUntouchedDiff = {
                            index,
                            beforeIndex: window.__autoRigBeforeLeftLegRows.indices[index],
                            afterIndex: leftLegWeights.skinIndices[index],
                            beforeWeight: window.__autoRigBeforeLeftLegRows.weights[index],
                            afterWeight: leftLegWeights.skinWeights[index]
                        };
                    }
                }
            }
            const untouchedExact = Boolean(leftLegWeights && window.__autoRigBeforeLeftLegRows && untouchedDiffs === 0);
            const posedQuat = new THREE.Quaternion().fromArray(window.__autoRigPosedForearmQuat);
            const preservedPoseAngle = bone.quaternion.angleTo(posedQuat);
            item.humanoidRig?.applyRestPose?.();
            const resetPoseAngle = bone.quaternion.angleTo(posedQuat);
            bone.quaternion.copy(posedQuat);
            item.root.updateMatrixWorld(true);
            return {
                boneY: bone.position.y,
                preservedPoseAngle,
                resetPoseAngle,
                weightChanged: item.autoRig.weight_data.data !== window.__autoRigBeforeRebindData,
                untouchedExact,
                updatedVertices: item.autoRig.weight_generation.updated_vertices,
                changedSlots: item.autoRig.weight_generation.changed_slots,
                validationPassed: item.autoRig.validation?.passed,
                validationIssues: item.autoRig.validation?.issues || [],
                previewActive: Boolean(window.Poser3DAutoRigPreview.active())
            };
        }""")
        assert rebound["changedSlots"] == ["RightForeArm"], rebound
        assert rebound["preservedPoseAngle"] < 1e-6, rebound
        assert rebound["resetPoseAngle"] > 0.2, rebound
        assert rebound["boneY"] < before_rebind["boneY"] - 0.03, {"before": before_rebind, "after": rebound}
        assert rebound["weightChanged"] is True, rebound
        assert 0 < rebound["updatedVertices"] < before_rebind["totalVertices"], {"rebound": rebound, "total": before_rebind["totalVertices"]}
        assert rebound["validationPassed"] is True, rebound
        assert rebound["untouchedExact"] is True, rebound
        assert rebound["previewActive"] is False, rebound

        undo_redo = page.evaluate("""async () => {
            const item = window.__autoRigCorrectiveItem;
            const afterData = item.autoRig.weight_data.data;
            window.Poser3DHistory.undo();
            await new Promise((resolve) => setTimeout(resolve, 120));
            const bone = item.root.getObjectByName('RightForeArm');
            const undone = {
                boneY: bone?.position.y,
                targeted: item.autoRig?.weight_generation?.targeted === true,
                dataMatchesBefore: item.autoRig?.weight_data?.data === window.__autoRigBeforeRebindData
            };
            window.Poser3DHistory.redo();
            await new Promise((resolve) => setTimeout(resolve, 120));
            const redoneBone = item.root.getObjectByName('RightForeArm');
            const afterUndoHistory = window.Poser3DHistory.debugInfo();
            return {
                undone,
                afterUndoHistory,
                redone: {
                    boneY: redoneBone?.position.y,
                    targeted: item.autoRig?.weight_generation?.targeted === true,
                    dataMatchesAfter: item.autoRig?.weight_data?.data === afterData
                },
                history: window.Poser3DHistory.debugInfo()
            };
        }""")
        assert undo_redo["undone"]["targeted"] is False, undo_redo
        assert undo_redo["undone"]["dataMatchesBefore"] is True, undo_redo
        assert abs(undo_redo["undone"]["boneY"] - before_rebind["boneY"]) < 1e-6, undo_redo
        assert undo_redo["redone"]["targeted"] is True, undo_redo
        assert undo_redo["redone"]["dataMatchesAfter"] is True, undo_redo
        assert abs(undo_redo["redone"]["boneY"] - rebound["boneY"]) < 1e-6, undo_redo

        cache_isolation = page.evaluate("""() => {
            const makePayload = (headX) => ({
                schema: 'poser3d-autorig/v1',
                skeleton: { joints: { Head: { position: [headX, 1.6, 0] } }, parent: {}, bone_slots: ['Head'] },
                weight_data: { encoding: 'test', data: 'same-weight-bytes' }
            });
            const first = makePayload(0);
            const second = makePayload(0.2);
            const firstHistory = window.Poser3DAutoRigBinding.historyPayload(first);
            window.Poser3DAutoRigBinding.cachePayload(second);
            const resolvedFirst = window.Poser3DAutoRigBinding.resolvePayload(firstHistory);
            return {
                firstHeadX: resolvedFirst?.skeleton?.joints?.Head?.position?.[0],
                hasWeights: resolvedFirst?.weight_data?.data === 'same-weight-bytes'
            };
        }""")
        assert cache_isolation == {"firstHeadX": 0, "hasWeights": True}, cache_isolation

        stale_rebind = page.evaluate("""async () => {
            const item = window.__autoRigCorrectiveItem;
            const payload = JSON.parse(JSON.stringify(item.autoRig));
            const state = {
                joints: payload.skeleton.joints,
                parent: payload.skeleton.parent,
                normalization: payload.orientation?.normalization || { height: 1.7 },
                finger_status: payload.finger_status || null
            };
            state.joints.RightForeArm.position[1] -= 0.01;
            const originalGenerate = window.Poser3DAutoRigWeights.generateWithWorker;
            window.Poser3DAutoRigWeights.generateWithWorker = () => {
                let rejectPromise = null;
                const task = {
                    cancelled: false,
                    promise: new Promise((resolve, reject) => { rejectPromise = reject; }),
                    cancel() {
                        this.cancelled = true;
                        rejectPromise?.(new Error('test cancellation'));
                    }
                };
                return task;
            };
            let outcome;
            try {
                const rebind = window.Poser3DAutoRigBinding.recomputeTargeted(item, state, ['RightForeArm']);
                window.Poser3DAutoRigBinding.unbind(item);
                outcome = await rebind.then(
                    () => ({ resolved: true }),
                    (error) => ({ resolved: false, message: error?.message || String(error) })
                );
            } finally {
                window.Poser3DAutoRigWeights.generateWithWorker = originalGenerate;
            }
            let skinned = 0;
            let bones = 0;
            item.root.traverse((object) => {
                if (object.isSkinnedMesh) skinned += 1;
                if (object.isBone) bones += 1;
            });
            return { outcome, autoRig: Boolean(item.autoRig), skinned, bones };
        }""")
        assert stale_rebind["outcome"]["resolved"] is False, stale_rebind
        assert stale_rebind["autoRig"] is False, stale_rebind
        assert stale_rebind["skinned"] == 0, stale_rebind
        assert stale_rebind["bones"] == 0, stale_rebind

        rotation_invariance = page.evaluate("""async () => {
            const slots = window.Poser3DAutoRigSkeleton.slots();
            const parent = window.Poser3DAutoRigSkeleton.parent();
            const basePositions = {
                Hips: [0, 0.82, 0], Spine: [0, 0.98, 0], Spine1: [0, 1.13, 0], Spine2: [0, 1.28, 0], Neck: [0, 1.43, 0], Head: [0, 1.58, 0],
                LeftShoulder: [0.14, 1.34, 0], LeftArm: [0.25, 1.33, 0], LeftForeArm: [0.48, 1.33, 0], LeftHand: [0.69, 1.33, 0],
                RightShoulder: [-0.14, 1.34, 0], RightArm: [-0.25, 1.33, 0], RightForeArm: [-0.48, 1.33, 0], RightHand: [-0.69, 1.33, 0],
                LeftUpLeg: [0.1, 0.78, 0], LeftLeg: [0.11, 0.45, 0], LeftFoot: [0.11, 0.12, 0.02], LeftToeBase: [0.11, 0.04, 0.15],
                RightUpLeg: [-0.1, 0.78, 0], RightLeg: [-0.11, 0.45, 0], RightFoot: [-0.11, 0.12, 0.02], RightToeBase: [-0.11, 0.04, 0.15]
            };
            const rotate = (point, angle) => {
                const cos = Math.cos(angle);
                const sin = Math.sin(angle);
                return [point[0] * cos + point[2] * sin, point[1], -point[0] * sin + point[2] * cos];
            };
            const makeJob = (angle) => {
                const joints = {};
                Object.entries(basePositions).forEach(([slot, point]) => {
                    joints[slot] = { position: rotate(point, angle), confidence: 1 };
                });
                const segments = window.Poser3DAutoRigWeights.buildSegments(joints, parent, 1.7, slots).map((segment) => ({
                    ...segment,
                    start: segment.start.slice(),
                    end: segment.end.slice()
                }));
                const positions = [];
                const indices = [];
                const xSteps = 5;
                const zSteps = 7;
                for (let zIndex = 0; zIndex <= zSteps; zIndex += 1) {
                    for (let xIndex = 0; xIndex <= xSteps; xIndex += 1) {
                        const x = -0.07 + (0.18 * xIndex) / xSteps;
                        const z = -0.11 + (0.24 * zIndex) / zSteps;
                        const y = 0.81 + x * 0.08 + z * 0.03;
                        positions.push(...rotate([x, y, z], angle));
                    }
                }
                for (let zIndex = 0; zIndex < zSteps; zIndex += 1) {
                    for (let xIndex = 0; xIndex < xSteps; xIndex += 1) {
                        const a = zIndex * (xSteps + 1) + xIndex;
                        const b = a + 1;
                        const c = a + xSteps + 1;
                        const d = c + 1;
                        indices.push(a, c, b, b, c, d);
                    }
                }
                return {
                    jobId: `rotation-probe-${angle}`,
                    boneCount: slots.length,
                    bodyHeight: 1.7,
                    segments,
                    meshes: [{ key: 'rotation-probe', positions: new Float32Array(positions), indices: new Uint32Array(indices) }]
                };
            };
            const base = await window.Poser3DAutoRigWeights.generateWithWorker(makeJob(0)).promise;
            const rotated = await window.Poser3DAutoRigWeights.generateWithWorker(makeJob(Math.PI / 2)).promise;
            const baseMesh = base[0];
            const rotatedMesh = rotated[0];
            let maxWeightDelta = 0;
            let indexDiffs = 0;
            for (let index = 0; index < baseMesh.skinWeights.length; index += 1) {
                maxWeightDelta = Math.max(maxWeightDelta, Math.abs(baseMesh.skinWeights[index] - rotatedMesh.skinWeights[index]));
                if (baseMesh.skinIndices[index] !== rotatedMesh.skinIndices[index]) indexDiffs += 1;
            }
            return {
                maxWeightDelta,
                indexDiffs,
                baseRegional: baseMesh.regionalVertexCount,
                rotatedRegional: rotatedMesh.regionalVertexCount,
                baseContralateral: baseMesh.contralateralVertexCount,
                rotatedContralateral: rotatedMesh.contralateralVertexCount
            };
        }""")
        assert rotation_invariance["indexDiffs"] == 0, rotation_invariance
        assert rotation_invariance["maxWeightDelta"] < 1e-5, rotation_invariance
        assert rotation_invariance["baseRegional"] == rotation_invariance["rotatedRegional"], rotation_invariance
        assert rotation_invariance["baseContralateral"] == rotation_invariance["rotatedContralateral"], rotation_invariance

        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
