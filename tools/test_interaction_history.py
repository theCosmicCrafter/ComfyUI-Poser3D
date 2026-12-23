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
        page.goto(base_url + "/poser3d_ui/index.html?interaction-history=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = {"controls": page.evaluate("""() => ({
            api: Boolean(window.Poser3DHistory),
            undoButton: Boolean(document.getElementById('btn-undo')),
            redoButton: Boolean(document.getElementById('btn-redo'))
        })""")}
        assert result["controls"] == {"api": True, "undoButton": True, "redoButton": True}, result["controls"]

        result["initial"] = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('history-test');
            const object = metadata.objects.find((entry) => entry.is_character);
            return {
                object,
                camera: metadata.camera,
                canUndo: window.Poser3DHistory.canUndo(),
                canRedo: window.Poser3DHistory.canRedo()
            };
        }""")
        assert result["initial"]["canUndo"] is False, result["initial"]
        assert result["initial"]["canRedo"] is False, result["initial"]

        pose_applied = page.evaluate("""() => window.SkeletonRig.applyBuiltinPose('Walking')""")
        assert pose_applied is True or (isinstance(pose_applied, dict) and pose_applied.get("ok") is True), pose_applied
        page.wait_for_function("window.Poser3DHistory.canUndo()", timeout=3000)
        result["posed"] = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('history-test');
            return {
                object: metadata.objects.find((entry) => entry.is_character),
                canUndo: window.Poser3DHistory.canUndo()
            };
        }""")
        assert result["posed"]["canUndo"] is True, result["posed"]
        assert result["posed"]["object"]["pose_label"] == "Walking", result["posed"]
        assert result["posed"]["object"]["bone_pose"] != result["initial"]["object"]["bone_pose"], result

        page.keyboard.press("Control+z")
        page.wait_for_timeout(250)
        result["undone_pose"] = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('history-test');
            return {
                object: metadata.objects.find((entry) => entry.is_character),
                canUndo: window.Poser3DHistory.canUndo(),
                canRedo: window.Poser3DHistory.canRedo()
            };
        }""")
        assert result["undone_pose"]["object"]["bone_pose"] == result["initial"]["object"]["bone_pose"], {
            "initial": result["initial"]["object"]["bone_pose"],
            "undone": result["undone_pose"]["object"]["bone_pose"]
        }
        assert result["undone_pose"]["object"]["pose_label"] == result["initial"]["object"]["pose_label"], result["undone_pose"]
        assert result["undone_pose"]["canRedo"] is True, result["undone_pose"]

        page.keyboard.press("Control+y")
        page.wait_for_timeout(250)
        result["redone_pose"] = page.evaluate("""() => {
            const metadata = window.Poser3DSceneMetadata.build('history-test');
            return {
                object: metadata.objects.find((entry) => entry.is_character),
                canRedo: window.Poser3DHistory.canRedo()
            };
        }""")
        assert result["redone_pose"]["object"]["bone_pose"] == result["posed"]["object"]["bone_pose"], result["redone_pose"]
        assert result["redone_pose"]["object"]["pose_label"] == "Walking", result["redone_pose"]

        # Undo the redo back to the neutral baseline, then test object-drag coalescing.
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)
        page.evaluate("""() => {
            if (window.SkeletonRig?.isActive() && window.SkeletonRig.isVisible()) window.SkeletonRig.toggle();
        }""")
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
        page.mouse.move(point["x"] + 95, point["y"] + 15, steps=8)
        page.mouse.up()
        page.wait_for_timeout(200)
        dragged = page.evaluate("builtInCharacters()[0].root.position.toArray()")
        assert abs(dragged[0] - point["position"][0]) + abs(dragged[2] - point["position"][2]) > 0.05, {"before": point["position"], "after": dragged}
        result["drag"] = {"before": point["position"], "after": dragged}

        page.keyboard.press("Control+z")
        page.wait_for_timeout(250)
        undone_position = page.evaluate("builtInCharacters()[0].root.position.toArray()")
        result["undone_drag"] = {"position": undone_position}
        assert all(abs(a - b) < 0.02 for a, b in zip(undone_position, point["position"])), {
            "expected": point["position"], "actual": undone_position, "drag": result["drag"]
        }

        # Primitive addition/removal are scene operations and should participate in history.
        primitive_count = page.evaluate("sceneRegistry.filter((item) => item.primitiveType).length")
        page.click("#btn-add-primitive")
        page.wait_for_timeout(200)
        after_add = page.evaluate("""() => ({
            count: sceneRegistry.filter((item) => item.primitiveType).length,
            ids: sceneRegistry.filter((item) => item.primitiveType).map((item) => item.id)
        })""")
        assert after_add["count"] == primitive_count + 1, after_add
        page.keyboard.press("Control+z")
        page.wait_for_timeout(250)
        after_undo_add = page.evaluate("""() => ({
            count: sceneRegistry.filter((item) => item.primitiveType).length,
            ids: sceneRegistry.filter((item) => item.primitiveType).map((item) => item.id)
        })""")
        assert after_undo_add["count"] == primitive_count, {"before": after_add, "after": after_undo_add}
        page.keyboard.press("Control+y")
        page.wait_for_timeout(250)
        after_redo_add = page.evaluate("""() => ({
            count: sceneRegistry.filter((item) => item.primitiveType).length,
            ids: sceneRegistry.filter((item) => item.primitiveType).map((item) => item.id)
        })""")
        assert after_redo_add["count"] == primitive_count + 1, after_redo_add
        assert after_redo_add["ids"] == after_add["ids"], {"add": after_add, "redo": after_redo_add}
        result["primitive_history"] = {"add": after_add, "undo": after_undo_add, "redo": after_redo_add}

        result["history_memory"] = page.evaluate("""() => window.Poser3DHistory.debugInfo()""")
        assert result["history_memory"]["entries"] <= 100, result["history_memory"]
        assert result["history_memory"]["containsPortableAssetData"] is False, result["history_memory"]

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
