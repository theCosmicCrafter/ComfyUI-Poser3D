import argparse
import json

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
        page.goto(base_url + "/poser3d_ui/index.html?scene-primitives=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = {"controls": page.evaluate("""() => ({
            type: document.getElementById('primitive-type') !== null,
            add: document.getElementById('btn-add-primitive') !== null,
            assetPanel: document.getElementById('asset-restore-panel') !== null
        })""")}
        assert all(result["controls"].values()), result["controls"]

        page.evaluate("""() => {
            document.getElementById('primitive-type')?.closest('details')?.setAttribute('open', '');
        }""")
        for kind in ("box", "sphere", "cylinder", "plane"):
            page.select_option("#primitive-type", kind)
            page.click("#btn-add-primitive")
            page.wait_for_function(
                "(kind) => window.Poser3DSceneMetadata.build('primitive-test').objects.some((object) => object.primitive_type === kind)",
                arg=kind,
                timeout=5000,
            )

        created = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('primitive-test');
            const primitives = metadata.objects.filter((object) => object.primitive_type);
            const pack = window.Poser3DControlPasses.capture({ scene, camera, renderer, registry: sceneRegistry, width: 256, height: 180 });
            return {
                primitives,
                controlTypes: pack.objects.map((object) => object.primitive_type).filter(Boolean),
                spatialTypes: pack.spatial.objects.map((object) => object.primitive_type).filter(Boolean),
                objectCount: metadata.objects.length
            };
        }""")
        result["created"] = created
        assert sorted((object["primitive_type"] for object in created["primitives"])) == ["box", "cylinder", "plane", "sphere"], created
        assert len(created["primitives"]) == 4, created
        assert all(object["object_id"] for object in created["primitives"]), created
        assert sorted(created["controlTypes"]) == ["box", "cylinder", "plane", "sphere"], created
        assert sorted(created["spatialTypes"]) == ["box", "cylinder", "plane", "sphere"], created

        page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('primitive-test');
            window.postMessage({ type: 'poser3d:restore_scene', scene: JSON.parse(JSON.stringify(metadata)) }, '*');
        }""")
        before_ids = sorted(object["object_id"] for object in created["primitives"])
        page.wait_for_function(
            """(ids) => {
                const objects = window.Poser3DSceneMetadata.build('primitive-test').objects.filter((object) => object.primitive_type);
                return objects.length === 4 && ids.every((id) => objects.some((object) => object.object_id === id));
            }""",
            arg=before_ids,
            timeout=10000,
        )
        result["primitive_restore"] = {"stable_ids": before_ids}

        page.evaluate("""() => {
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('primitive-test')));
            scene.objects.push({
                object_id: 'missing-prop-1',
                name: 'MissingProp',
                root_name: 'MissingProp',
                asset_id: 'missing-asset-1',
                is_character: false,
                visible: true,
                position: [0, 0, 0],
                quaternion: [0, 0, 0, 1],
                scale: [1, 1, 1],
                asset_report: {
                    portability_warning: 'External .gltf dependency detected (2 reference(s)); workflow portability requires packed .glb or otherwise embedded assets.',
                    external_dependency_count: 2
                }
            });
            window.postMessage({ type: 'poser3d:restore_scene', scene }, '*');
        }""")
        page.wait_for_function("""() => {
            const panel = document.getElementById('asset-restore-panel');
            const text = document.getElementById('asset-restore-list')?.textContent || '';
            return panel && !panel.hidden && text.includes('MissingProp') && text.includes('External .gltf dependency');
        }""", timeout=10000)
        result["missing_asset"] = page.evaluate("""() => ({
            panelVisible: !document.getElementById('asset-restore-panel').hidden,
            text: document.getElementById('asset-restore-list').textContent
        })""")

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
