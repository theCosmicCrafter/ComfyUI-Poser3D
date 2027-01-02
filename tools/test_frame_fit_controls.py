import argparse
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    fixture_path = Path(__file__).resolve().parents[1] / "test-results" / "frame-fit-background-640x960.png"
    fixture_path.parent.mkdir(parents=True, exist_ok=True)
    if not fixture_path.exists():
        Image.new("RGB", (640, 960), (48, 64, 92)).save(fixture_path)

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?frame-fit=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = {"controls": page.evaluate("""() => ({
            api: Boolean(window.Poser3DFraming),
            frameSelected: Boolean(document.getElementById('btn-frame-selected')),
            frameAll: Boolean(document.getElementById('btn-frame-all')),
            fitBackground: Boolean(document.getElementById('btn-fit-bg-resolution'))
        })""")}
        assert result["controls"] == {
            "api": True, "frameSelected": True, "frameAll": True, "fitBackground": True
        }, result["controls"]

        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            item.root.position.set(2.5, item.root.position.y, -2.0);
            item.root.updateMatrixWorld(true);
        }""")
        page.click('[data-dock-tab="camera"]')
        page.click("#btn-frame-selected")
        page.wait_for_timeout(200)
        result["frame_selected"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const center = new THREE.Box3().setFromObject(item.root).getCenter(new THREE.Vector3());
            const projected = center.project(camera);
            return {
                ndc: projected.toArray(),
                camera: camera.position.toArray(),
                target: controls.target.toArray()
            };
        }""")
        assert abs(result["frame_selected"]["ndc"][0]) < 0.15, result["frame_selected"]
        assert abs(result["frame_selected"]["ndc"][1]) < 0.15, result["frame_selected"]
        assert 0 < result["frame_selected"]["ndc"][2] < 1, result["frame_selected"]

        page.evaluate("""() => {
            window.Poser3DPrimitives.add('box', { position: [-3, 0, 2], objectId: 'frame-test-box', markDirty: false, announce: false });
        }""")
        page.click("#btn-frame-all")
        page.wait_for_timeout(200)
        result["frame_all"] = page.evaluate("""() => {
            function projectedCenter(item) {
                const box = new THREE.Box3().setFromObject(item.root);
                const center = box.getCenter(new THREE.Vector3()).project(camera);
                return center.toArray();
            }
            const first = projectedCenter(builtInCharacters()[0]);
            const second = projectedCenter(sceneRegistry.find((item) => item.id === 'frame-test-box'));
            return {
                character: first,
                primitive: second,
                camera: camera.position.toArray(),
                target: controls.target.toArray()
            };
        }""")
        for key in ("character", "primitive"):
            ndc = result["frame_all"][key]
            assert -1 <= ndc[0] <= 1 and -1 <= ndc[1] <= 1 and 0 < ndc[2] < 1, result["frame_all"]

        camera_once = result["frame_all"]["camera"]
        page.click("#btn-frame-all")
        page.wait_for_timeout(150)
        camera_twice = page.evaluate("camera.position.toArray()")
        result["frame_repeat"] = {"first": camera_once, "second": camera_twice}
        assert sum(abs(a - b) for a, b in zip(camera_once, camera_twice)) < 0.05, result["frame_repeat"]

        page.set_input_files("#bg-upload", str(fixture_path))
        page.wait_for_function("""() => {
            const metadata = window.Poser3DSceneMetadata.build('frame-fit-test');
            return metadata.background.present === true;
        }""", timeout=10000)
        page.wait_for_timeout(300)
        page.click('[data-dock-tab="backdrop"]')
        page.click("#btn-fit-bg-resolution")
        page.wait_for_timeout(150)
        result["fit_background"] = page.evaluate("""() => ({
            width: targetWidth,
            height: targetHeight,
            selector: document.getElementById('res-selector').value,
            options: [...document.getElementById('res-selector').options].map((option) => option.value),
            metadata: window.Poser3DSceneMetadata.build('frame-fit-test').render
        })""")
        assert result["fit_background"]["width"] == 640, result["fit_background"]
        assert result["fit_background"]["height"] == 960, result["fit_background"]
        assert result["fit_background"]["selector"] == "640x960", result["fit_background"]
        assert "640x960" in result["fit_background"]["options"], result["fit_background"]
        assert result["fit_background"]["metadata"]["width"] == 640, result["fit_background"]
        assert result["fit_background"]["metadata"]["height"] == 960, result["fit_background"]

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
