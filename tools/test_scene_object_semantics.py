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
        page.goto(base_url + "/poser3d_ui/index.html?scene-object-semantics=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = {"fields": page.evaluate("""() => ({
            lock: document.getElementById('object-lock-toggle') !== null,
            tag: document.getElementById('object-tag-input') !== null,
            role: document.getElementById('object-role-input') !== null,
            description: document.getElementById('object-description-input') !== null
        })""")}
        assert all(result["fields"].values()), result["fields"]

        result["initial"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const object = window.Poser3DSceneMetadata.build('semantics-test').objects.find((entry) => entry.is_character);
            return {
                itemId: item.id,
                objectId: object.object_id,
                semanticTag: object.semantic_tag,
                locked: object.locked,
                role: object.role,
                description: object.description
            };
        }""")
        assert isinstance(result["initial"]["objectId"], str) and result["initial"]["objectId"], result["initial"]
        assert result["initial"]["itemId"] == result["initial"]["objectId"], result["initial"]
        assert result["initial"]["semanticTag"] == "character", result["initial"]
        assert result["initial"]["locked"] is False, result["initial"]

        page.evaluate("""() => {
            document.getElementById('object-tag-input')?.closest('details')?.setAttribute('open', '');
        }""")
        page.fill("#object-tag-input", "hero")
        page.fill("#object-role-input", "lead")
        page.fill("#object-description-input", "primary foreground figure")
        page.click("#object-lock-toggle")
        page.wait_for_timeout(150)

        result["edited"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const object = window.Poser3DSceneMetadata.build('semantics-test').objects.find((entry) => entry.is_character);
            const hips = [];
            item.root.traverse((child) => { if (child.isBone && /hips|pelvis/i.test(child.name)) hips.push(child); });
            const beforeQuaternion = hips[0] ? hips[0].quaternion.toArray() : null;
            const beforeYaw = window.Poser3DFacing.yawDegrees(item);
            const facingResult = window.Poser3DFacing.setFacing(item, beforeYaw + 90, { announce: false });
            const poseResult = window.SkeletonRig.applyBuiltinPose('Walking');
            const pack = window.Poser3DControlPasses.capture({ scene, camera, renderer, registry: sceneRegistry, width: 256, height: 180 });
            const controlObject = pack.objects.find((entry) => entry.character_index === item.characterIndex);
            return {
                object,
                controlObject,
                itemLocked: item.locked,
                facingResult,
                poseResult,
                yawUnchanged: window.Poser3DFacing.yawDegrees(item) === beforeYaw,
                boneUnchanged: beforeQuaternion && hips[0] ? hips[0].quaternion.toArray().every((value, index) => Math.abs(value - beforeQuaternion[index]) < 1e-8) : null,
                listLocked: document.querySelector('.scene-item.locked') !== null,
                selected: document.querySelector('.scene-item.active') !== null
            };
        }""")
        assert result["edited"]["itemLocked"] is True, result["edited"]
        assert result["edited"]["object"]["semantic_tag"] == "hero", result["edited"]
        assert result["edited"]["object"]["role"] == "lead", result["edited"]
        assert result["edited"]["object"]["description"] == "primary foreground figure", result["edited"]
        assert result["edited"]["object"]["locked"] is True, result["edited"]
        assert result["edited"]["controlObject"]["object_id"] == result["edited"]["object"]["object_id"], result["edited"]
        assert result["edited"]["controlObject"]["semantic_tag"] == "hero", result["edited"]
        assert result["edited"]["controlObject"]["role"] == "lead", result["edited"]
        assert result["edited"]["controlObject"]["description"] == "primary foreground figure", result["edited"]
        assert result["edited"]["controlObject"]["locked"] is True, result["edited"]
        assert result["edited"]["controlObject"]["spatial"]["role"] == "lead", result["edited"]
        assert result["edited"]["controlObject"]["spatial"]["description"] == "primary foreground figure", result["edited"]
        assert result["edited"]["controlObject"]["spatial"]["locked"] is True, result["edited"]
        assert result["edited"]["facingResult"] is False, result["edited"]
        assert result["edited"]["yawUnchanged"] is True, result["edited"]
        assert result["edited"]["poseResult"] in (False, None), result["edited"]
        assert result["edited"]["boneUnchanged"] is True, result["edited"]
        assert result["edited"]["listLocked"] is True, result["edited"]
        assert result["edited"]["selected"] is True, result["edited"]

        result["restore"] = page.evaluate("""() => {
            const before = window.Poser3DSceneMetadata.build('semantics-test');
            const objectBefore = before.objects.find((entry) => entry.is_character);
            window.postMessage({ type: 'poser3d:restore_scene', scene: before }, '*');
            return { objectBefore };
        }""")
        page.wait_for_function("""() => {
            const object = window.Poser3DSceneMetadata.build('semantics-test').objects.find((entry) => entry.is_character);
            return object?.semantic_tag === 'hero' && object?.role === 'lead' && object?.description === 'primary foreground figure' && object?.locked === true;
        }""", timeout=10000)
        result["restored"] = page.evaluate("""() => {
            const object = window.Poser3DSceneMetadata.build('semantics-test').objects.find((entry) => entry.is_character);
            return object;
        }""")
        assert result["restored"]["object_id"] == result["restore"]["objectBefore"]["object_id"], result
        assert result["restored"]["semantic_tag"] == "hero", result["restored"]
        assert result["restored"]["locked"] is True, result["restored"]

        # Restoration performs one final reconcile about a second after the first
        # complete pass; wait for it before testing interactive lock behavior.
        page.wait_for_timeout(1500)
        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.Poser3DObjects.setLocked(item, false, { announce: false });
        }""")
        page.wait_for_timeout(200)
        page.evaluate("""() => {
            if (window.SkeletonRig?.isActive() && window.SkeletonRig.isVisible()) window.SkeletonRig.toggle();
        }""")
        result["pre_drag_state"] = page.evaluate("""() => ({
            rigActive: window.SkeletonRig?.isActive(),
            rigVisible: window.SkeletonRig?.isVisible(),
            locked: builtInCharacters()[0].locked
        })""")

        def drag_object():
            point = page.evaluate("""() => {
                const item = builtInCharacters()[0];
                const rect = renderer.domElement.getBoundingClientRect();
                const world = item.root.position.clone().project(camera);
                return {
                    x: rect.left + (world.x + 1) * rect.width / 2,
                    y: rect.top + (1 - world.y) * rect.height / 2,
                    position: item.root.position.toArray()
                };
            }""")
            page.mouse.move(point["x"], point["y"])
            page.mouse.down()
            page.mouse.move(point["x"] + 85, point["y"] + 20, steps=6)
            page.mouse.up()
            page.wait_for_timeout(150)
            return point, page.evaluate("builtInCharacters()[0].root.position.toArray()")

        unlocked_point, unlocked_after = drag_object()
        moved = abs(unlocked_after[0] - unlocked_point["position"][0]) + abs(unlocked_after[2] - unlocked_point["position"][2])
        result["unlocked_drag"] = {"before": unlocked_point["position"], "after": unlocked_after, "moved": moved, "point": {"x": unlocked_point["x"], "y": unlocked_point["y"]}, "state": result["pre_drag_state"]}
        assert moved > 0.05, result["unlocked_drag"]

        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.Poser3DObjects.setLocked(item, true, { announce: false });
        }""")
        page.wait_for_timeout(200)
        locked_point, locked_after = drag_object()
        result["locked_drag"] = {"before": locked_point["position"], "after": locked_after}
        assert all(abs(a - b) < 1e-7 for a, b in zip(locked_point["position"], locked_after)), result["locked_drag"]

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
