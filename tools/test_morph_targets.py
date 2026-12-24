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
            const morphPositions = new Float32Array(position.array.length);
            for (let index = 0; index < morphPositions.length; index += 3) morphPositions[index] = position.array[index] * 0.6;
            const morphAttribute = new THREE.BufferAttribute(morphPositions, 3);
            morphAttribute.name = 'wide';
            mesh.geometry.morphTargetsRelative = true;
            mesh.geometry.morphAttributes.position = [morphAttribute];
            mesh.updateMorphTargets();
            mesh.material.morphTargets = true;
            mesh.material.needsUpdate = true;
            const pairedMesh = new THREE.Mesh(mesh.geometry, mesh.material);
            pairedMesh.position.copy(mesh.position);
            pairedMesh.quaternion.copy(mesh.quaternion);
            pairedMesh.scale.copy(mesh.scale);
            mesh.parent.add(pairedMesh);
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
        assert setup["rows"] == 1, setup
        assert setup["discovered"] and setup["discovered"][0]["name"] == "wide", setup

        visual = page.evaluate("""() => {
            const characters = builtInCharacters();
            const visibility = characters.map((item) => item.root.visible);
            characters.forEach((item) => { item.root.visible = false; });
            window.Poser3DFraming.frameAll();
            const capture = () => window.Poser3DControlPasses.capture({ scene, camera: renderCamera, renderer, registry: sceneRegistry.filter((item) => item.root.visible !== false), width: 256, height: 256 });
            const before = capture();
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { wide: 0.75 }, { markDirty: false });
            const after = capture();
            window.Poser3DMorphTargets.apply(window.__morphTestItem, { wide: 0 }, { markDirty: false });
            characters.forEach((item, index) => { item.root.visible = visibility[index]; });
            window.Poser3DHistory.reset();
            return { before, after };
        }""")
        before_bbox = foreground_bbox(decode_pass(visual["before"], "depth"))
        after_bbox = foreground_bbox(decode_pass(visual["after"], "depth"))
        assert before_bbox and after_bbox, {"before": before_bbox, "after": after_bbox}
        before_width = before_bbox[2] - before_bbox[0] + 1
        after_width = after_bbox[2] - after_bbox[0] + 1
        assert after_width / before_width > 1.2, {"before": before_bbox, "after": after_bbox, "ratio": after_width / before_width}
        spatial_ratio = world_width(visual["after"], setup["itemId"]) / world_width(visual["before"], setup["itemId"])
        assert spatial_ratio > 1.2, {"spatial_ratio": spatial_ratio}

        slider = page.locator(".morph-target-row input[type=range]")
        assert slider.count() == 1
        slider.evaluate("""(input) => {
            input.value = '0.75';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        state = page.evaluate("""() => ({
            influence: window.__morphTestMesh.morphTargetInfluences[0],
            pairedInfluence: window.__morphTestPairedMesh.morphTargetInfluences[0],
            stored: window.__morphTestItem.morphTargetWeights.wide,
            output: document.querySelector('.morph-target-value')?.textContent,
            serialized: window.Poser3DSceneMetadata.build('morph-test').objects.find((object) => object.object_id === String(window.__morphTestItem.id))?.morph_target_weights
        })""")
        assert abs(state["influence"] - 0.75) < 1e-6, state
        assert abs(state["pairedInfluence"] - 0.75) < 1e-6, state
        assert abs(state["stored"] - 0.75) < 1e-6, state
        assert state["output"] == "75%", state
        assert abs(state["serialized"]["wide"] - 0.75) < 1e-6, state

        restore_scene = page.evaluate("""() => JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('morph-restore')))""")
        slider.evaluate("""(input) => {
            input.value = '0.2';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.2) < 1e-6", timeout=5000)
        page.evaluate("""(scene) => restoreSceneState(scene)""", arg=restore_scene)
        page.wait_for_function("Math.abs(window.__morphTestMesh.morphTargetInfluences[0] - 0.75) < 1e-6", timeout=5000)
        restored = page.evaluate("""() => ({
            influence: window.__morphTestMesh.morphTargetInfluences[0],
            slider: document.querySelector('.morph-target-row input[type=range]')?.value,
            output: document.querySelector('.morph-target-value')?.textContent
        })""")
        assert abs(restored["influence"] - 0.75) < 1e-6, restored
        assert abs(float(restored["slider"]) - 0.75) < 1e-6, restored
        assert restored["output"] == "75%", restored

        page.evaluate("window.Poser3DHistory.reset()")
        slider = page.locator(".morph-target-row input[type=range]")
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

        page.click("#object-lock-toggle")
        locked = page.evaluate("""() => ({
            sliderDisabled: document.querySelector('.morph-target-row input[type=range]')?.disabled,
            resetDisabled: document.getElementById('btn-reset-morph-targets')?.disabled
        })""")
        assert locked == {"sliderDisabled": True, "resetDisabled": True}, locked

        result = {
            "setup": setup,
            "state": state,
            "restored": restored,
            "locked": locked,
            "console_errors": errors
        }
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
