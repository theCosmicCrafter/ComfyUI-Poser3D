import argparse
import base64
import io
import json

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright


def decode_pass(pack, name):
    data = pack["passes"][name]
    return np.array(Image.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1]))).convert("RGB"))


def foreground_bbox(image):
    mask = image.mean(axis=2) > 3
    ys, xs = np.where(mask)
    if not len(xs):
        return None
    return [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]


def world_width(pack, object_id):
    spatial = next((item for item in pack["spatial"]["objects"] if str(item["object_id"]) == str(object_id)), None)
    assert spatial and spatial["world_bbox"], pack["spatial"]["objects"]
    return spatial["world_bbox"]["max"][0] - spatial["world_bbox"]["min"][0]


def screen_width(pack, object_id):
    spatial = next((item for item in pack["spatial"]["objects"] if str(item["object_id"]) == str(object_id)), None)
    assert spatial and spatial["screen_bbox"], pack["spatial"]["objects"]
    return spatial["screen_bbox"]["width"]


def label_bbox(pack, object_id):
    object_index = next((index for index, item in enumerate(pack["objects"]) if str(item["object_id"]) == str(object_id)), None)
    assert object_index is not None, pack["objects"]
    image = decode_pass(pack, "label_id")
    label = object_index + 1
    mask = (image[:, :, 0] == label) & (image[:, :, 1] == 0) & (image[:, :, 2] == 0)
    ys, xs = np.where(mask)
    if not len(xs):
        return None
    return [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]


def center_difference(before, after, center_x, center_y, radius=5):
    sl = np.s_[center_y - radius:center_y + radius + 1, center_x - radius:center_x + radius + 1]
    return float(np.abs(before[sl].astype(float) - after[sl].astype(float)).mean())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(args.base_url.rstrip("/") + "/poser3d_ui/index.html?morph-targets=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        setup = page.evaluate("""() => {
            const item = window.Poser3DPrimitives.add('box', { announce: false, markDirty: false });
            let mesh = null;
            item.root.traverse((object) => { if (object.isMesh && !mesh) mesh = object; });
            const position = mesh.geometry.attributes.position;
            const normal = mesh.geometry.attributes.normal;

            const widePositions = new Float32Array(position.array.length);
            const tallPositions = new Float32Array(position.array.length);
            for (let index = 0; index < position.array.length; index += 3) {
                widePositions[index] = position.array[index] * 0.6;
                tallPositions[index + 1] = position.array[index + 1] * 0.4;
            }
            const wideMorph = new THREE.BufferAttribute(widePositions, 3);
            wideMorph.name = 'wide';
            const tallMorph = new THREE.BufferAttribute(tallPositions, 3);
            tallMorph.name = 'tall';
            const rawMorph = new THREE.BufferAttribute(new Float32Array(position.array.length), 3);
            rawMorph.name = 'raw';

            const wideNormals = new Float32Array(normal.array.length);
            const tallNormals = new Float32Array(normal.array.length);
            const rawNormals = new Float32Array(normal.array.length);
            for (let index = 0; index < normal.array.length; index += 3) wideNormals[index] = 0.8;
            const wideNormalMorph = new THREE.BufferAttribute(wideNormals, 3);
            const tallNormalMorph = new THREE.BufferAttribute(tallNormals, 3);
            const rawNormalMorph = new THREE.BufferAttribute(rawNormals, 3);

            mesh.geometry.morphTargetsRelative = true;
            mesh.geometry.morphAttributes.position = [wideMorph, tallMorph, rawMorph];
            mesh.geometry.morphAttributes.normal = [wideNormalMorph, tallNormalMorph, rawNormalMorph];
            mesh.updateMorphTargets();
            mesh.material.morphTargets = true;
            mesh.material.morphNormals = true;
            mesh.material.needsUpdate = true;
            const pairedMesh = new THREE.Mesh(mesh.geometry, mesh.material);
            pairedMesh.position.copy(mesh.position);
            pairedMesh.quaternion.copy(mesh.quaternion);
            pairedMesh.scale.copy(mesh.scale);
            mesh.parent.add(pairedMesh);
            mesh.morphTargetInfluences[0] = 0.2;
            mesh.morphTargetInfluences[2] = -0.4;
            pairedMesh.morphTargetInfluences[0] = 0.6;
            pairedMesh.morphTargetInfluences[2] = -0.4;
            window.__morphTestItem = item;
            window.__morphTestMesh = mesh;
            window.__morphTestPairedMesh = pairedMesh;
            window.Poser3DMorphTargets.refresh(item);
            window.Poser3DHistory.reset();
            return {
                itemId: String(item.id),
                dictionary: mesh.morphTargetDictionary,
                influences: mesh.morphTargetInfluences.slice(),
                discovered: window.Poser3DMorphTargets.discover(item),
                panelVisible: !document.getElementById('morph-target-section').hidden,
                rows: document.querySelectorAll('.morph-target-row').length
            };
        }""")
        assert setup["panelVisible"], setup
        assert setup["rows"] == 3, setup
        assert {entry["name"] for entry in setup["discovered"]} == {"wide", "tall", "raw"}, setup

        unrelated = page.evaluate("""() => {
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { tall: 0.5 }, { markDirty: false });
            return {
                wide: window.__morphTestMesh.morphTargetInfluences[0],
                pairedWide: window.__morphTestPairedMesh.morphTargetInfluences[0],
                tall: window.__morphTestMesh.morphTargetInfluences[1],
                pairedTall: window.__morphTestPairedMesh.morphTargetInfluences[1]
            };
        }""")
        assert unrelated == {"wide": 0.2, "pairedWide": 0.6, "tall": 0.5, "pairedTall": 0.5}, unrelated

        exact_snapshot = page.evaluate("""() => JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('morph-exact')))""")
        exact_object = next(obj for obj in exact_snapshot["objects"] if obj["object_id"] == setup["itemId"])
        exact_meshes = exact_object["morph_target_mesh_weights"]
        assert abs(exact_meshes[0]["weights"]["wide"] - 0.2) < 1e-6, exact_meshes
        assert abs(exact_meshes[1]["weights"]["wide"] - 0.6) < 1e-6, exact_meshes
        assert abs(exact_object["morph_target_weights"]["tall"] - 0.5) < 1e-6, exact_object
        assert abs(exact_meshes[0]["weights"]["raw"] + 0.4) < 1e-6, exact_meshes

        scrubbed = page.evaluate("""() => {
            window.__morphTestMesh.morphTargetInfluences[0] = 0.85;
            window.__morphTestMesh.morphTargetInfluences[1] = 0.3;
            window.__morphTestPairedMesh.morphTargetInfluences[0] = 0.7;
            window.__morphTestPairedMesh.morphTargetInfluences[1] = 0.3;
            const object = window.Poser3DSceneMetadata.build('morph-scrubbed').objects.find((entry) => entry.object_id === String(window.__morphTestItem.id));
            return object;
        }""")
        assert abs(scrubbed["morph_target_weights"]["wide"] - 0.85) < 1e-6, scrubbed
        assert abs(scrubbed["morph_target_mesh_weights"][1]["weights"]["wide"] - 0.7) < 1e-6, scrubbed
        assert abs(scrubbed["morph_target_mesh_weights"][1]["weights"]["raw"] + 0.4) < 1e-6, scrubbed

        page.evaluate("""(scene) => restoreSceneState(scene)""", arg=exact_snapshot)
        restored_exact = page.evaluate("""() => ({
            wide: window.__morphTestMesh.morphTargetInfluences[0],
            pairedWide: window.__morphTestPairedMesh.morphTargetInfluences[0],
            tall: window.__morphTestMesh.morphTargetInfluences[1],
            pairedTall: window.__morphTestPairedMesh.morphTargetInfluences[1],
            raw: window.__morphTestMesh.morphTargetInfluences[2],
            pairedRaw: window.__morphTestPairedMesh.morphTargetInfluences[2]
        })""")
        assert restored_exact == {"wide": 0.2, "pairedWide": 0.6, "tall": 0.5, "pairedTall": 0.5, "raw": -0.4, "pairedRaw": -0.4}, restored_exact

        reset_state = page.evaluate("""() => {
            window.Poser3DMorphTargets.reset(window.__morphTestItem, { markDirty: false });
            return {
                wide: window.__morphTestMesh.morphTargetInfluences[0],
                pairedWide: window.__morphTestPairedMesh.morphTargetInfluences[0],
                tall: window.__morphTestMesh.morphTargetInfluences[1],
                pairedTall: window.__morphTestPairedMesh.morphTargetInfluences[1],
                raw: window.__morphTestMesh.morphTargetInfluences[2],
                pairedRaw: window.__morphTestPairedMesh.morphTargetInfluences[2]
            };
        }""")
        assert reset_state == {"wide": 0.2, "pairedWide": 0.6, "tall": 0, "pairedTall": 0, "raw": -0.4, "pairedRaw": -0.4}, reset_state

        visual = page.evaluate("""() => {
            const characters = builtInCharacters();
            const visibility = characters.map((item) => item.root.visible);
            characters.forEach((item) => { item.root.visible = false; });
            window.Poser3DFraming.frameAll();
            const capture = () => window.Poser3DControlPasses.capture({ scene, camera: renderCamera, renderer, registry: sceneRegistry.filter((item) => item.root.visible !== false), width: 256, height: 256 });
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { wide: 0, tall: 0 }, { markDirty: false });
            const before = capture();
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { wide: 0.75 }, { markDirty: false });
            const after = capture();
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { wide: 0, tall: 0 }, { markDirty: false });
            characters.forEach((item, index) => { item.root.visible = visibility[index]; });
            window.Poser3DMorphTargets.refresh(window.__morphTestItem);
            window.Poser3DHistory.reset();
            return { before, after };
        }""")
        before_depth_bbox = foreground_bbox(decode_pass(visual["before"], "depth"))
        after_depth_bbox = foreground_bbox(decode_pass(visual["after"], "depth"))
        assert before_depth_bbox and after_depth_bbox, {"before": before_depth_bbox, "after": after_depth_bbox}
        before_width = before_depth_bbox[2] - before_depth_bbox[0] + 1
        after_width = after_depth_bbox[2] - after_depth_bbox[0] + 1
        assert after_width / before_width > 1.2, {"before": before_depth_bbox, "after": after_depth_bbox, "ratio": after_width / before_width}
        spatial_ratio = world_width(visual["after"], setup["itemId"]) / world_width(visual["before"], setup["itemId"])
        assert spatial_ratio > 1.2, {"spatial_ratio": spatial_ratio}
        normal_center_x = (before_depth_bbox[0] + before_depth_bbox[2]) // 2
        normal_center_y = (before_depth_bbox[1] + before_depth_bbox[3]) // 2
        normal_difference = center_difference(decode_pass(visual["before"], "normal"), decode_pass(visual["after"], "normal"), normal_center_x, normal_center_y)
        assert normal_difference > 10, {"normal_difference": normal_difference}

        clay = page.evaluate("""() => {
            const priorMode = window.Poser3DMaterials.mode();
            window.Poser3DMaterials.setMode('clay', { silent: true });
            const state = {
                morphTargets: window.__morphTestMesh.material.morphTargets === true,
                morphNormals: window.__morphTestMesh.material.morphNormals === true
            };
            window.Poser3DMaterials.setMode(priorMode, { silent: true });
            return state;
        }""")
        assert clay == {"morphTargets": True, "morphNormals": True}, clay

        slider = page.locator('input[data-morph-name="wide"]')
        assert slider.count() == 1
        slider.evaluate("""(input) => {
            input.value = '0.75';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        state = page.evaluate("""() => {
            const input = document.querySelector('input[data-morph-name="wide"]');
            const object = window.Poser3DSceneMetadata.build('morph-test').objects.find((entry) => entry.object_id === String(window.__morphTestItem.id));
            return {
                influence: window.__morphTestMesh.morphTargetInfluences[0],
                pairedInfluence: window.__morphTestPairedMesh.morphTargetInfluences[0],
                stored: window.__morphTestItem.morphTargetWeights.wide,
                output: input?.parentElement.querySelector('.morph-target-value')?.textContent,
                serialized: object?.morph_target_weights,
                serializedMeshes: object?.morph_target_mesh_weights
            };
        }""")
        assert abs(state["influence"] - 0.75) < 1e-6, state
        assert abs(state["pairedInfluence"] - 0.75) < 1e-6, state
        assert abs(state["stored"] - 0.75) < 1e-6, state
        assert state["output"] == "75%", state
        assert abs(state["serialized"]["wide"] - 0.75) < 1e-6, state
        assert abs(state["serializedMeshes"][0]["weights"]["wide"] - 0.75) < 1e-6, state
        assert abs(state["serializedMeshes"][0]["weights"]["raw"] + 0.4) < 1e-6, state

        restore_scene = page.evaluate("""() => JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('morph-restore')))""")
        slider.evaluate("""(input) => {
            input.value = '0.2';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.2) < 1e-6", timeout=5000)
        page.evaluate("""(scene) => restoreSceneState(scene)""", arg=restore_scene)
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.75) < 1e-6", timeout=5000)
        restored = page.evaluate("""() => {
            const input = document.querySelector('input[data-morph-name="wide"]');
            return {
                influence: window.__morphTestMesh.morphTargetInfluences[0],
                slider: input?.value,
                output: input?.parentElement.querySelector('.morph-target-value')?.textContent
            };
        }""")
        assert abs(restored["influence"] - 0.75) < 1e-6, restored
        assert abs(float(restored["slider"]) - 0.75) < 1e-6, restored
        assert restored["output"] == "75%", restored

        page.evaluate("window.Poser3DHistory.reset()")
        slider = page.locator('input[data-morph-name="wide"]')
        slider.evaluate("""(input) => {
            input.value = '0.2';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_function("window.Poser3DHistory.canUndo()", timeout=3000)
        page.evaluate("window.Poser3DHistory.undo()")
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.75) < 2e-2", timeout=5000)
        page.evaluate("window.Poser3DHistory.redo()")
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.2) < 2e-2", timeout=5000)

        slider.evaluate("""(input) => {
            input.value = '1';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        compact_layout = page.evaluate("""() => {
            const input = document.querySelector('input[data-morph-name="wide"]');
            const output = input?.parentElement.querySelector('.morph-target-value');
            const section = document.getElementById('morph-target-section');
            const panel = document.getElementById('scene-panel');
            return {
                output: output?.textContent,
                sectionOverflow: section.scrollWidth - section.clientWidth,
                panelOverflow: panel.scrollWidth - panel.clientWidth,
                rowOverflow: input.parentElement.scrollWidth - input.parentElement.clientWidth
            };
        }""")
        assert compact_layout["output"] == "100%", compact_layout
        assert compact_layout["sectionOverflow"] <= 1, compact_layout
        assert compact_layout["panelOverflow"] <= 1, compact_layout
        assert compact_layout["rowOverflow"] <= 1, compact_layout

        page.click("#object-lock-toggle")
        locked = page.evaluate("""() => ({
            sliderDisabled: [...document.querySelectorAll('.morph-target-row input[type=range]')].every((input) => input.disabled),
            resetDisabled: document.getElementById('btn-reset-morph-targets')?.disabled
        })""")
        assert locked == {"sliderDisabled": True, "resetDisabled": True}, locked

        slot_regression = page.evaluate("""() => {
            const created = [];
            const createSlotItem = (x, useMorphNormals) => {
                const item = window.Poser3DPrimitives.add('box', { announce: false, markDirty: false });
                item.root.position.set(x, 0, -1.5);
                let mesh = null;
                item.root.traverse((object) => { if (object.isMesh && !mesh) mesh = object; });
                const position = mesh.geometry.attributes.position;
                const morphs = [];
                const normals = [];
                for (let morphIndex = 0; morphIndex < 5; morphIndex++) {
                    const values = new Float32Array(position.array.length);
                    if (morphIndex === 4) {
                        for (let index = 0; index < values.length; index += 3) values[index] = position.array[index] * 0.8;
                    }
                    const attribute = new THREE.BufferAttribute(values, 3);
                    attribute.name = `slot${morphIndex}`;
                    morphs.push(attribute);
                    normals.push(new THREE.BufferAttribute(new Float32Array(position.array.length), 3));
                }
                mesh.geometry.morphTargetsRelative = true;
                mesh.geometry.morphAttributes.position = morphs;
                if (useMorphNormals) mesh.geometry.morphAttributes.normal = normals;
                mesh.updateMorphTargets();
                mesh.material.morphTargets = true;
                mesh.material.morphNormals = useMorphNormals;
                mesh.material.needsUpdate = true;
                created.push({ item, mesh });
                return { item, mesh };
            };
            const plain = createSlotItem(-0.7, false);
            const morphNormals = createSlotItem(0.9, true);

            const characters = builtInCharacters();
            const visibility = characters.map((entry) => entry.root.visible);
            characters.forEach((entry) => { entry.root.visible = false; });
            const morphItemVisible = window.__morphTestItem.root.visible;
            window.__morphTestItem.root.visible = false;
            window.Poser3DFraming.frameAll();
            renderCamera.position.copy(camera.position);
            renderCamera.quaternion.copy(camera.quaternion);
            renderCamera.updateMatrixWorld(true);
            const capture = () => window.Poser3DControlPasses.capture({ scene, camera: renderCamera, renderer, registry: sceneRegistry.filter((entry) => entry.root.visible !== false), width: 256, height: 256 });
            const before = capture();
            created.forEach(({ mesh }) => {
                for (let morphIndex = 0; morphIndex < 5; morphIndex++) mesh.morphTargetInfluences[morphIndex] = morphIndex === 4 ? 0.3 : 0.2;
            });
            const after = capture();
            created.forEach(({ item, mesh }) => {
                for (let morphIndex = 0; morphIndex < 5; morphIndex++) mesh.morphTargetInfluences[morphIndex] = 0;
                item.root.visible = false;
            });
            window.__morphTestItem.root.visible = morphItemVisible;
            characters.forEach((entry, index) => { entry.root.visible = visibility[index]; });
            return { plainId: String(plain.item.id), morphNormalsId: String(morphNormals.item.id), before, after };
        }""")
        def slot_ratios(object_id):
            before_label = label_bbox(slot_regression["before"], object_id)
            after_label = label_bbox(slot_regression["after"], object_id)
            assert before_label and after_label, {"object_id": object_id, "before": before_label, "after": after_label}
            gpu_ratio = (after_label[2] - after_label[0] + 1) / (before_label[2] - before_label[0] + 1)
            cpu_ratio = screen_width(slot_regression["after"], object_id) / screen_width(slot_regression["before"], object_id)
            return gpu_ratio, cpu_ratio

        plain_gpu_ratio, plain_cpu_ratio = slot_ratios(slot_regression["plainId"])
        normals_gpu_ratio, normals_cpu_ratio = slot_ratios(slot_regression["morphNormalsId"])
        assert plain_gpu_ratio > 1.1, {"gpu_ratio": plain_gpu_ratio, "cpu_ratio": plain_cpu_ratio}
        assert abs(plain_gpu_ratio - plain_cpu_ratio) < 0.08, {"gpu_ratio": plain_gpu_ratio, "cpu_ratio": plain_cpu_ratio}
        assert normals_gpu_ratio < 1.03, {"gpu_ratio": normals_gpu_ratio, "cpu_ratio": normals_cpu_ratio}
        assert normals_cpu_ratio < 1.03, {"gpu_ratio": normals_gpu_ratio, "cpu_ratio": normals_cpu_ratio}

        line_regression = page.evaluate("""() => {
            const item = window.Poser3DPrimitives.add('box', { announce: false, markDirty: false });
            item.root.position.set(0, 0, 0);
            const geometry = new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(-1.0, 1.3, 0),
                new THREE.Vector3(1.0, 1.3, 0)
            ]);
            const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xffffff }));
            window.__lineRegressionMaterials = [];
            line.onBeforeRender = (renderer, scene, camera, geometry, material) => {
                window.__lineRegressionMaterials.push(`${material.type}:${Boolean(material.uniforms?.depthNear)}`);
            };
            item.root.add(line);

            const hidden = [];
            sceneRegistry.forEach((entry) => {
                if (entry === item || entry.root.visible === false) return;
                hidden.push(entry);
                entry.root.visible = false;
            });
            window.Poser3DFraming.frameAll();
            const direction = camera.position.clone().sub(controls.target);
            const distance = direction.length();
            camera.position.copy(controls.target).addScaledVector(direction.normalize(), distance * 1.35);
            camera.lookAt(controls.target);
            camera.updateMatrixWorld(true);
            renderCamera.position.copy(camera.position);
            renderCamera.quaternion.copy(camera.quaternion);
            renderCamera.updateMatrixWorld(true);
            const pack = window.Poser3DControlPasses.capture({ scene, camera: renderCamera, renderer, registry: sceneRegistry.filter((entry) => entry.root.visible !== false), width: 256, height: 256 });
            line.updateWorldMatrix(true, false);
            const midpoint = line.localToWorld(new THREE.Vector3(0.2, 1.3, 0)).project(renderCamera);
            const pixel = [Math.round((midpoint.x + 1) * 128), Math.round((1 - midpoint.y) * 128)];
            item.root.visible = false;
            hidden.forEach((entry) => { entry.root.visible = true; });
            return { pack, pixel, lineMaterials: [...new Set(window.__lineRegressionMaterials)], ndc: [midpoint.x, midpoint.y, midpoint.z], camera: camera.position.toArray(), target: controls.target.toArray(), lineWorld: line.localToWorld(new THREE.Vector3(0.2, 1.3, 0)).toArray() };
        }""")
        depth_image = decode_pass(line_regression["pack"], "depth")
        x, y = line_regression["pixel"]
        window = depth_image[max(0, y - 2):y + 3, max(0, x - 2):x + 3]
        line_max = int(window[:, :, 0].max()) if window.size else 0
        assert 20 < line_max < 230, {"pixel": line_regression["pixel"], "line_max": line_max, "debug": {k: line_regression[k] for k in ("ndc", "camera", "target", "lineWorld")}}
        assert "ShaderMaterial:true" in line_regression["lineMaterials"], line_regression["lineMaterials"]

        result = {
            "setup": setup,
            "unrelated": unrelated,
            "reset_state": reset_state,
            "normal_difference": normal_difference,
            "state": state,
            "restored": restored,
            "locked": locked,
            "compact_layout": compact_layout,
            "line_regression": {"pixel": line_regression["pixel"], "line_max": line_max, "debug": {k: line_regression[k] for k in ("ndc", "camera", "target", "lineWorld")}},
            "slot_regression": {"plain_gpu_ratio": plain_gpu_ratio, "plain_cpu_ratio": plain_cpu_ratio, "normals_gpu_ratio": normals_gpu_ratio, "normals_cpu_ratio": normals_cpu_ratio},
            "console_errors": errors
        }
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
