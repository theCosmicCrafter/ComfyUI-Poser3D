import argparse
import json
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright


def write_obj_fixture(path):
    path.write_text(
        "\n".join([
            "o undo_asset_cube",
            "v -0.2 -0.2 -0.2", "v 0.2 -0.2 -0.2", "v 0.2 0.2 -0.2", "v -0.2 0.2 -0.2",
            "v -0.2 -0.2 0.2", "v 0.2 -0.2 0.2", "v 0.2 0.2 0.2", "v -0.2 0.2 0.2",
            "f 1 2 3 4", "f 5 8 7 6", "f 1 5 6 2", "f 2 6 7 3", "f 3 7 8 4", "f 5 1 4 8",
            "",
        ]),
        encoding="utf-8",
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with tempfile.TemporaryDirectory() as tmp:
        obj_path = Path(tmp) / "undo_asset_cube.obj"
        write_obj_fixture(obj_path)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
            page = browser.new_page(viewport={"width": 1100, "height": 800})
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.route("**/Poser3D/UploadGLB", lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body='{"status":"success","test_double":true}'
            ))
            page.goto(base_url + "/poser3d_ui/index.html?history-asset-restore=1", timeout=90000)
            page.wait_for_load_state("networkidle", timeout=90000)
            page.evaluate("""() => {
                const toggle = document.getElementById('autosync-toggle');
                if (toggle?.checked) toggle.click();
            }""")
            if page.locator("#btn-quickstart-close").count():
                page.click("#btn-quickstart-close", force=True)
            page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
            page.wait_for_timeout(1200)

            page.set_input_files("#model-upload", str(obj_path))
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'obj')", timeout=15000)
            page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'obj');
                item.root.position.set(1.35, 0, -0.8);
                item.root.updateMatrixWorld(true);
                window.Poser3DHistory.reset();
            }""")

            removed = page.evaluate("""() => {
                const rows = [...document.querySelectorAll('#scene-list li')];
                const row = rows.find((entry) => entry.textContent.includes('undo_asset_cube'));
                row?.querySelector('.scene-item-remove')?.click();
                window.Poser3DHistory.commit();
                return !sceneRegistry.some((item) => item.assetReport?.format === 'obj');
            }""")
            assert removed, "asset object was not removed before undo"

            assert page.evaluate("window.Poser3DHistory.undo()") is True
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'obj')", timeout=10000)
            page.wait_for_function("""() => {
                const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'obj');
                return item && Math.abs(item.root.position.x - 1.35) < 0.001 && Math.abs(item.root.position.z + 0.8) < 0.001;
            }""", timeout=10000)
            restored = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'obj');
                let meshes = 0;
                item?.root.traverse((object) => { if (object.isMesh) meshes += 1; });
                return { name: item?.name || null, meshes, assetId: item?.assetId || null, position: item ? item.root.position.toArray() : null };
            }""")
            assert restored["meshes"] >= 1, restored
            assert abs(restored["position"][0] - 1.35) < 0.001 and abs(restored["position"][2] + 0.8) < 0.001, restored
            page.wait_for_function("window.Poser3DHistory.debugInfo().applying === false", timeout=10000)

            assert page.evaluate("window.Poser3DHistory.redo()") is True
            page.wait_for_timeout(500)
            redo_removed = page.evaluate("!sceneRegistry.some((item) => item.assetReport?.format === 'obj')")
            assert redo_removed, "redo did not remove the asset object again"
            browser.close()

    assert not errors, errors
    print(json.dumps({"restored_asset": restored, "redo_removed": redo_removed, "console_errors": errors}))


if __name__ == "__main__":
    main()
