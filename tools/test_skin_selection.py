import argparse
import sys

from playwright.sync_api import sync_playwright


PROBE_HELPER = r"""
window.__skinProbe = function (item, slot, targetItems) {
    const rig = item.humanoidRig;
    const bone = rig?.getBone?.(slot);
    if (!bone) return { ok: false, slot, reason: 'missing-slot' };
    const targets = (targetItems || builtInCharacters()).filter((entry) => entry?.root && entry.humanoidRig && entry.locked !== true)
        .map((entry) => ({ id: entry.id, item: entry, root: entry.root, humanoidRig: entry.humanoidRig }));
    const meshes = [];
    item.root.traverse((child) => {
        if (child.isSkinnedMesh) meshes.push(child);
    });

    const candidates = [];
    const bonePos = bone.getWorldPosition(new THREE.Vector3());
    const childBone = (bone.children || []).find((child) => child.isBone);
    const childPos = childBone ? childBone.getWorldPosition(new THREE.Vector3()) : null;
    const axis = childPos ? childPos.clone().sub(bonePos) : null;
    const axisLenSq = axis ? axis.lengthSq() : 0;
    const cameraPos = camera.getWorldPosition(new THREE.Vector3());
    const rect = renderer.domElement.getBoundingClientRect();
    const boneProjected = bonePos.clone().project(camera);
    const boneScreenX = rect.left + (boneProjected.x + 1) * 0.5 * rect.width;
    const boneScreenY = rect.top + (1 - boneProjected.y) * 0.5 * rect.height;

    meshes.forEach((mesh) => {
        const boneIndex = mesh.skeleton.bones.indexOf(bone);
        if (boneIndex < 0) return;
        const skinIndex = mesh.geometry.getAttribute('skinIndex');
        const skinWeight = mesh.geometry.getAttribute('skinWeight');
        const position = mesh.geometry.getAttribute('position');
        if (!skinIndex || !skinWeight || !position) return;
        const components = Math.min(skinIndex.itemSize, skinWeight.itemSize, 4);
        for (let vertex = 0; vertex < position.count; vertex += 1) {
            let weight = 0;
            for (let component = 0; component < components; component += 1) {
                const index = component === 0 ? skinIndex.getX(vertex)
                    : component === 1 ? skinIndex.getY(vertex)
                        : component === 2 ? skinIndex.getZ(vertex)
                            : skinIndex.getW(vertex);
                if (index !== boneIndex) continue;
                weight += component === 0 ? skinWeight.getX(vertex)
                    : component === 1 ? skinWeight.getY(vertex)
                        : component === 2 ? skinWeight.getZ(vertex)
                            : skinWeight.getW(vertex);
            }
            if (weight < 0.2) continue;
            const local = new THREE.Vector3().fromBufferAttribute(position, vertex);
            mesh.boneTransform(vertex, local);
            const world = mesh.localToWorld(local.clone());
            let axialPenalty = 0;
            if (axis && axisLenSq > 1e-10) {
                const t = world.clone().sub(bonePos).dot(axis) / axisLenSq;
                axialPenalty = Math.abs(t - 0.72);
            }
            const projected = world.clone().project(camera);
            const screenX = rect.left + (projected.x + 1) * 0.5 * rect.width;
            const screenY = rect.top + (1 - projected.y) * 0.5 * rect.height;
            candidates.push({
                weight,
                world,
                axialPenalty,
                cameraDistance: world.distanceTo(cameraPos),
                screenJointDistance: Math.hypot(screenX - boneScreenX, screenY - boneScreenY)
            });
        }
    });
    if (!candidates.length) return { ok: false, slot, reason: 'no-weighted-vertices' };

    const maxWeight = Math.max(...candidates.map((candidate) => candidate.weight));
    const strong = candidates.filter((candidate) => candidate.weight >= maxWeight * 0.55);
    const offJoint = strong.slice().sort((a, b) =>
        (Math.abs(a.screenJointDistance - 42) - Math.abs(b.screenJointDistance - 42)) ||
        (a.axialPenalty - b.axialPenalty) ||
        (a.cameraDistance - b.cameraDistance)
    );
    const nearest = strong.slice().sort((a, b) =>
        (a.axialPenalty - b.axialPenalty) ||
        (a.cameraDistance - b.cameraDistance)
    );

    const raycaster = new THREE.Raycaster();
    const tried = [];
    for (const ordered of [offJoint, nearest]) {
        for (const candidate of ordered.slice(0, 18)) {
            const projected = candidate.world.clone().project(camera);
            if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y) || projected.z < -1 || projected.z > 1) continue;
            const x = rect.left + (projected.x + 1) * 0.5 * rect.width;
            const y = rect.top + (1 - projected.y) * 0.5 * rect.height;
            if (x < rect.left + 2 || x > rect.right - 2 || y < rect.top + 2 || y > rect.bottom - 2) continue;
            const ndc = new THREE.Vector2(
                ((x - rect.left) / rect.width) * 2 - 1,
                -((y - rect.top) / rect.height) * 2 + 1
            );
            raycaster.setFromCamera(ndc, camera);
            const results = window.Poser3DSkinSelection.pickAllBonesBySkinWeights(raycaster, targets);
            const summary = results.slice(0, 6).map((result) => ({
                slot: result.slot,
                boneName: result.bone.name,
                targetId: result.target.id,
                distance: result.distance
            }));
            const first = results[0];
            tried.push({ x, y, weight: candidate.weight, firstSlot: first?.slot || null, firstBone: first?.bone?.name || null, results: summary });
            if (first?.slot === slot && first.target.item === item) {
                return {
                    ok: true,
                    slot,
                    boneName: bone.name,
                    x,
                    y,
                    weight: candidate.weight,
                    targetId: item.id,
                    results: summary,
                    triedCount: tried.length
                };
            }
        }
    }
    return { ok: false, slot, boneName: bone.name, reason: 'no-visible-candidate', tried: tried.slice(0, 5) };
};
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?skin-selection=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && builtInCharacters()[0].humanoidRig", timeout=15000)
        page.evaluate(PROBE_HELPER + "\n0;")

        quantized_state = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const meshes = [];
            item.root.traverse((child) => { if (child.isSkinnedMesh) meshes.push(child); });
            meshes.forEach((mesh) => {
                const attribute = mesh.geometry.getAttribute('skinWeight');
                const values = new Uint8Array(attribute.count * attribute.itemSize);
                for (let index = 0; index < attribute.count; index += 1) {
                    for (let component = 0; component < attribute.itemSize; component += 1) {
                        const value = component === 0 ? attribute.getX(index)
                            : component === 1 ? attribute.getY(index)
                                : component === 2 ? attribute.getZ(index)
                                    : attribute.getW(index);
                        values[index * attribute.itemSize + component] = Math.round(value * 255);
                    }
                }
                mesh.geometry.setAttribute('skinWeight', new THREE.BufferAttribute(values, attribute.itemSize, true));
            });

            const rect = renderer.domElement.getBoundingClientRect();
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
            window.Poser3DSkinSelection.pickAllBonesBySkinWeights(raycaster, [{
                id: item.id,
                item,
                root: item.root,
                humanoidRig: item.humanoidRig
            }]);
            const attribute = meshes[0].geometry.getAttribute('skinWeight');
            let maxWeight = 0;
            for (let index = 0; index < attribute.count; index += 1) {
                maxWeight = Math.max(maxWeight, attribute.getX(index), attribute.getY(index), attribute.getZ(index), attribute.getW(index));
            }
            return { normalized: attribute.normalized, maxWeight, type: attribute.array.constructor.name };
        }""")
        assert quantized_state["normalized"] is False and quantized_state["maxWeight"] <= 1.0, quantized_state

        slots = [
            "LeftArm",
            "LeftForeArm",
            "LeftHand",
            "LeftUpLeg",
            "LeftLeg",
            "LeftFoot",
            "Spine2",
            "Head",
            "LeftHandIndex1",
        ]
        picks = page.evaluate(
            """(slots) => {
                const item = builtInCharacters()[0];
                const output = {};
                slots.forEach((slot) => { output[slot] = window.__skinProbe(item, slot); });
                return output;
            }""",
            slots,
        )
        failures = {slot: result for slot, result in picks.items() if not result.get("ok")}
        assert not failures, f"Surface probe failures: {failures}"

        forearm = picks["LeftForeArm"]
        page.mouse.click(forearm["x"], forearm["y"])
        page.wait_for_timeout(80)
        selected = page.evaluate("() => window.SkeletonRig.getSelectedBoneName()")
        assert selected == forearm["boneName"], {"expected": forearm, "selected": selected}

        head = picks["Head"]
        page.keyboard.down("Shift")
        page.mouse.click(head["x"], head["y"])
        page.keyboard.up("Shift")
        page.wait_for_timeout(80)
        multi_names = page.evaluate("() => window.SkeletonRig.getSelectedBoneNames()")
        assert forearm["boneName"] in multi_names and head["boneName"] in multi_names, {
            "expected": [forearm["boneName"], head["boneName"]],
            "selected": multi_names,
        }

        occlusion = None
        for pick in picks.values():
            same_target = [entry for entry in pick.get("results", []) if entry.get("targetId") == pick.get("targetId")]
            if len(same_target) >= 2:
                occlusion = pick
                break
        if not occlusion:
            page.evaluate("""() => {
                camera.position.set(5.0, 1.1, 0.0);
                controls.target.set(0, 0.9, 0);
                controls.update();
                if (typeof markSceneDirty === 'function') markSceneDirty();
            }""")
            page.wait_for_timeout(120)
            side_picks = page.evaluate(
                """(slots) => {
                    const item = builtInCharacters()[0];
                    const output = {};
                    slots.forEach((slot) => { output[slot] = window.__skinProbe(item, slot); });
                    return output;
                }""",
                ["LeftArm", "LeftForeArm", "LeftUpLeg", "LeftLeg"],
            )
            for pick in side_picks.values():
                same_target = [entry for entry in pick.get("results", []) if entry.get("targetId") == pick.get("targetId")]
                if len(same_target) >= 2:
                    occlusion = pick
                    break
            assert occlusion, f"No same-character occluded bone chain found in front or side probes: {side_picks}"

        page.keyboard.press("Escape")
        page.mouse.click(occlusion["x"], occlusion["y"])
        page.wait_for_timeout(80)
        occluded_first = page.evaluate("() => window.SkeletonRig.getSelectedBoneName()")
        page.mouse.click(occlusion["x"], occlusion["y"])
        page.wait_for_timeout(80)
        occluded_second = page.evaluate("() => window.SkeletonRig.getSelectedBoneName()")
        expected_occluded = [entry["boneName"] for entry in occlusion["results"] if entry.get("targetId") == occlusion.get("targetId")]
        assert occluded_first == expected_occluded[0], {"pick": occlusion, "selected": occluded_first, "expected": expected_occluded}
        assert occluded_second == expected_occluded[1], {"pick": occlusion, "selected": occluded_second, "expected": expected_occluded}

        page.evaluate("""() => {
            camera.position.set(0.70, 1.05, 5.10);
            controls.target.set(0, 0.86, 0);
            controls.update();
            if (typeof markSceneDirty === 'function') markSceneDirty();
        }""")
        page.wait_for_timeout(80)

        page.evaluate("() => { setDesiredCharacterCount(2); enforceCharacterCount(2); }")
        page.wait_for_function("builtInCharacters().length >= 2 && builtInCharacters().every((item) => item.humanoidRig)", timeout=15000)
        page.keyboard.press("Escape")
        page.evaluate("""() => {
            const chars = builtInCharacters();
            const viewDirection = camera.getWorldDirection(new THREE.Vector3());
            chars[1].root.position.copy(chars[0].root.position).addScaledVector(viewDirection, 0.04);
            chars[1].root.quaternion.copy(chars[0].root.quaternion);
            chars[1].root.scale.copy(chars[0].root.scale);
            chars[1].root.updateMatrixWorld(true);
            if (typeof markSceneDirty === 'function') markSceneDirty();
        }""")
        page.wait_for_timeout(80)

        overlapped = page.evaluate("""() => {
            const chars = builtInCharacters();
            const probe = window.__skinProbe(chars[0], 'Head', chars);
            return { probe, activeId: activeItem?.id || null, ids: chars.map((item) => item.id) };
        }""")
        probe = overlapped["probe"]
        assert probe.get("ok"), overlapped
        target_ids = {entry["targetId"] for entry in probe.get("results", [])}
        assert len(target_ids) >= 2, overlapped

        page.mouse.click(probe["x"], probe["y"])
        page.wait_for_timeout(80)
        first_click = page.evaluate("() => ({ bone: window.SkeletonRig.getSelectedBoneName(), activeId: activeItem?.id || null })")
        page.mouse.click(probe["x"], probe["y"])
        page.wait_for_timeout(80)
        second_click = page.evaluate("() => ({ bone: window.SkeletonRig.getSelectedBoneName(), activeId: activeItem?.id || null })")
        assert first_click["bone"] == probe["boneName"], {"probe": probe, "first": first_click}
        assert second_click["bone"] == probe["boneName"], {"probe": probe, "second": second_click}
        assert first_click["activeId"] != second_click["activeId"], {"first": first_click, "second": second_click, "probe": probe}

        reset_state = page.evaluate("""() => {
            const chars = builtInCharacters();
            const item = chars[0];
            setActiveItem(item);
            const bone = item.humanoidRig.getBone('LeftForeArm');
            const original = [bone.rotation.x, bone.rotation.y, bone.rotation.z];
            bone.rotation.x += 0.35;
            bone.updateMatrixWorld(true);
            setActiveItem(chars[1]);
            setActiveItem(chars[0]);
            window.SkeletonRig.resetAll();
            return {
                original,
                restored: [bone.rotation.x, bone.rotation.y, bone.rotation.z]
            };
        }""")
        reset_error = max(abs(a - b) for a, b in zip(reset_state["original"], reset_state["restored"]))
        assert reset_error < 1e-8, reset_state

        cutout_state = page.evaluate("""({x, y}) => {
            const item = builtInCharacters()[0];
            const meshes = [];
            item.root.traverse((child) => { if (child.isSkinnedMesh) meshes.push(child); });
            const originals = meshes.map((mesh) => mesh.material);
            const canvas = document.createElement('canvas');
            canvas.width = 4;
            canvas.height = 4;
            const texture = new THREE.CanvasTexture(canvas);
            meshes.forEach((mesh) => {
                if (!mesh.geometry.getAttribute('uv')) {
                    const uvs = new Float32Array(mesh.geometry.getAttribute('position').count * 2);
                    for (let index = 0; index < uvs.length; index += 2) {
                        uvs[index] = 0.4;
                        uvs[index + 1] = 0.5;
                    }
                    mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
                }
                mesh.material = mesh.material.clone();
                mesh.material.map = texture;
                mesh.material.alphaTest = 0.5;
                mesh.material.needsUpdate = true;
            });

            const rect = renderer.domElement.getBoundingClientRect();
            const ndc = new THREE.Vector2(
                ((x - rect.left) / rect.width) * 2 - 1,
                -((y - rect.top) / rect.height) * 2 + 1
            );
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(ndc, camera);
            const targets = [{ id: item.id, item, root: item.root, humanoidRig: item.humanoidRig }];
            const transparentHits = window.Poser3DSkinSelection.pickAllBonesBySkinWeights(raycaster, targets).length;

            const edgeCanvas = document.createElement('canvas');
            edgeCanvas.width = 2;
            edgeCanvas.height = 1;
            const edgeContext = edgeCanvas.getContext('2d');
            edgeContext.fillStyle = 'rgba(255,255,255,1)';
            edgeContext.fillRect(1, 0, 1, 1);
            const edgeTexture = new THREE.CanvasTexture(edgeCanvas);
            meshes.forEach((mesh) => {
                mesh.material.map = edgeTexture;
                mesh.material.alphaTest = 0.25;
                mesh.material.needsUpdate = true;
            });
            const filteredEdgeHits = window.Poser3DSkinSelection.pickAllBonesBySkinWeights(raycaster, targets).length;

            meshes.forEach((mesh, index) => { mesh.material = originals[index]; });
            const restoredHits = window.Poser3DSkinSelection.pickAllBonesBySkinWeights(raycaster, targets).length;
            return { transparentHits, filteredEdgeHits, restoredHits };
        }""", {"x": forearm["x"], "y": forearm["y"]})
        assert cutout_state["transparentHits"] == 0, cutout_state
        assert cutout_state["filteredEdgeHits"] > 0, cutout_state
        assert cutout_state["restoredHits"] > 0, cutout_state

        page.evaluate("() => setObjectLocked(builtInCharacters()[0], true)")
        page.evaluate("""() => {
            const unlocked = builtInCharacters().find((item) => item.locked !== true);
            if (unlocked) setActiveItem(unlocked);
        }""")
        page.mouse.click(probe["x"], probe["y"])
        page.wait_for_timeout(80)
        locked_click = page.evaluate("() => ({ bone: window.SkeletonRig.getSelectedBoneName(), activeId: activeItem?.id || null, locked: activeItem?.locked === true })")
        assert locked_click["bone"] == probe["boneName"], {"lockedClick": locked_click, "probe": probe}
        assert locked_click["locked"] is False, {"lockedClick": locked_click, "probe": probe}

        page.evaluate("""() => {
            builtInCharacters().forEach((item) => { item.root.visible = false; });
            if (typeof markSceneDirty === 'function') markSceneDirty();
        }""")
        page.mouse.click(probe["x"], probe["y"])
        page.wait_for_timeout(80)
        hidden_selection = page.evaluate("() => window.SkeletonRig.getSelectedBoneName()")
        assert hidden_selection is None, {"hiddenSelection": hidden_selection, "probe": probe}
        page.evaluate("""() => {
            builtInCharacters().forEach((item) => { item.root.visible = true; });
            if (typeof markSceneDirty === 'function') markSceneDirty();
        }""")

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_skin_selection OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
