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
        page.goto(base_url + "/poser3d_ui/index.html?scene-plan-view=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.evaluate("""() => {
            if (window.SkeletonRig?.isActive() && window.SkeletonRig.isVisible()) window.SkeletonRig.toggle();
        }""")

        result = {"controls": page.evaluate("""() => ({
            plan: document.getElementById('plan-view-toggle') !== null,
            snap: document.getElementById('grid-snap-toggle') !== null
        })""")}
        assert all(result["controls"].values()), result["controls"]

        before = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            return {
                camera: camera.position.toArray(),
                target: controls.target.toArray(),
                up: camera.up.toArray(),
                rotate: controls.enableRotate,
                object: item.root.position.toArray()
            };
        }""")
        page.evaluate("""() => {
            document.getElementById('plan-view-toggle')?.closest('details')?.setAttribute('open', '');
        }""")
        page.click("#plan-view-toggle")
        page.wait_for_timeout(250)
        plan = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const metadata = window.Poser3DSceneMetadata.build('plan-test');
            const labels = [...document.querySelectorAll('.scene-plan-label')].map((label) => ({
                text: label.textContent,
                visible: label.offsetParent !== null
            }));
            return {
                camera: camera.position.toArray(),
                target: controls.target.toArray(),
                up: camera.up.toArray(),
                rotate: controls.enableRotate,
                object: item.root.position.toArray(),
                labels,
                building: metadata.scene_building
            };
        }""")
        result["plan"] = plan
        assert plan["building"]["plan_view"] is True, plan
        assert plan["building"]["grid_snap"] is True, plan
        assert plan["building"]["grid_step"] == 0.5, plan
        assert plan["camera"][1] > plan["target"][1] + 8, plan
        assert abs(plan["camera"][0] - plan["target"][0]) < 0.001, plan
        assert abs(plan["camera"][2] - plan["target"][2]) < 0.001, plan
        assert plan["rotate"] is False, plan
        assert all(abs(a - b) < 1e-7 for a, b in zip(before["object"], plan["object"])), plan
        assert len(plan["labels"]) >= 1 and all(label["visible"] for label in plan["labels"]), plan["labels"]

        point = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rect = renderer.domElement.getBoundingClientRect();
            const world = item.root.position.clone().add(new THREE.Vector3(0, 1, 0)).project(camera);
            return {
                x: rect.left + (world.x + 1) * rect.width / 2,
                y: rect.top + (1 - world.y) * rect.height / 2,
                position: item.root.position.toArray()
            };
        }""")
        page.mouse.move(point["x"], point["y"])
        page.mouse.down()
        page.mouse.move(point["x"] + 120, point["y"] + 45, steps=8)
        page.mouse.up()
        page.wait_for_timeout(150)
        dragged = page.evaluate("builtInCharacters()[0].root.position.toArray()")
        result["dragged"] = {"before": point["position"], "after": dragged}
        assert abs(dragged[0] - point["position"][0]) + abs(dragged[2] - point["position"][2]) > 0.5, result["dragged"]
        assert abs(dragged[0] / 0.5 - round(dragged[0] / 0.5)) < 1e-7, dragged
        assert abs(dragged[2] / 0.5 - round(dragged[2] / 0.5)) < 1e-7, dragged

        page.click("#plan-view-toggle")
        page.wait_for_timeout(250)
        restored = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('plan-test');
            return {
                camera: camera.position.toArray(),
                target: controls.target.toArray(),
                up: camera.up.toArray(),
                rotate: controls.enableRotate,
                object: builtInCharacters()[0].root.position.toArray(),
                labelsVisible: [...document.querySelectorAll('.scene-plan-label')].some((label) => label.offsetParent !== null),
                building: metadata.scene_building
            };
        }""")
        result["restored"] = restored
        assert restored["building"]["plan_view"] is False, restored
        assert all(abs(a - b) < 1e-5 for a, b in zip(before["camera"], restored["camera"])), {"before": before, "restored": restored}
        assert all(abs(a - b) < 1e-5 for a, b in zip(before["target"], restored["target"])), {"before": before, "restored": restored}
        assert restored["rotate"] is True, restored
        assert restored["labelsVisible"] is False, restored
        assert all(abs(a - b) < 1e-7 for a, b in zip(dragged, restored["object"])), {"dragged": dragged, "restored": restored}

        page.evaluate("""() => {
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('plan-test')));
            scene.scene_building.plan_view = true;
            scene.scene_building.grid_snap = true;
            window.postMessage({ type: 'poser3d:restore_scene', scene }, '*');
        }""")
        page.wait_for_function("window.Poser3DPlanView.isEnabled() === true", timeout=10000)
        page.evaluate("""() => {
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('plan-test')));
            scene.scene_building.plan_view = false;
            window.postMessage({ type: 'poser3d:restore_scene', scene }, '*');
        }""")
        page.wait_for_function("window.Poser3DPlanView.isEnabled() === false", timeout=10000)
        result["scene_building_restore"] = {"enabled_then_disabled": True}

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
