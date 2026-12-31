import argparse
import json
import math

from playwright.sync_api import sync_playwright

from test_skin_selection import PROBE_HELPER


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
        page.evaluate(PROBE_HELPER + "\n0;")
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

        # Undo the redo back to the neutral baseline. A slow bone-slider drag then
        # remains one coherent pose transaction even though input events are sparse.
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)
        page.evaluate("() => window.Poser3DHistory.reset()")
        chest_probe = page.evaluate("() => window.__skinProbe(builtInCharacters()[0], 'Spine2')")
        assert chest_probe.get("ok"), chest_probe
        page.mouse.click(chest_probe["x"], chest_probe["y"])
        page.wait_for_timeout(120)
        assert page.evaluate("() => window.SkeletonRig.getSelectedBoneName()") == chest_probe["boneName"], chest_probe
        slider = page.locator("#bcp-slider-x")
        slider_box = slider.bounding_box()
        assert slider_box, "bone rotation slider is not visible"
        start_x = slider_box["x"] + slider_box["width"] / 2
        start_y = slider_box["y"] + slider_box["height"] / 2
        rotation_before = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return [bone.rotation.x, bone.rotation.y, bone.rotation.z];
        }""")
        page.mouse.move(start_x, start_y)
        page.mouse.down()
        for step in range(1, 6):
            page.mouse.move(start_x + slider_box["width"] * 0.18 * step / 5, start_y)
            page.wait_for_timeout(70)
        page.mouse.up()
        page.wait_for_timeout(130)
        rotation_after = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return [bone.rotation.x, bone.rotation.y, bone.rotation.z];
        }""")
        assert abs(rotation_after[0] - rotation_before[0]) > 0.15, {"before": rotation_before, "after": rotation_after}
        page.click("#btn-undo")
        page.wait_for_timeout(250)
        rotation_undone = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return [bone.rotation.x, bone.rotation.y, bone.rotation.z];
        }""")
        slider_undo_error = max(abs(a - b) for a, b in zip(rotation_before, rotation_undone))
        assert slider_undo_error < 0.015, {
            "error": slider_undo_error,
            "before": rotation_before,
            "after": rotation_after,
            "undone": rotation_undone,
        }

        # Switching sliders closes the old gesture but cannot close the new slider's batch.
        def set_range_value(input_id, value, include_change=False):
            page.evaluate("""([inputId, value, includeChange]) => {
                const input = document.getElementById(inputId);
                input.value = String(value);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                if (includeChange) input.dispatchEvent(new Event('change', { bubbles: true }));
            }""", [input_id, value, include_change])

        def fire_input_event(input_id, event_type):
            page.evaluate("""([inputId, eventType]) => {
                document.getElementById(inputId).dispatchEvent(new Event(eventType, { bubbles: true }));
            }""", [input_id, event_type])

        page.evaluate("() => window.Poser3DHistory.reset()")
        fire_input_event("bcp-slider-x", "pointerdown")
        set_range_value("bcp-slider-x", 20)
        page.wait_for_timeout(50)
        fire_input_event("bcp-slider-y", "pointerdown")
        fire_input_event("bcp-slider-x", "blur")
        set_range_value("bcp-slider-y", 20)
        page.wait_for_timeout(55)
        set_range_value("bcp-slider-y", 40)
        page.wait_for_timeout(55)
        page.evaluate("() => window.dispatchEvent(new Event('pointerup'))")
        page.wait_for_timeout(60)
        overlap_debug = page.evaluate("() => window.Poser3DHistory.debugInfo()")
        assert overlap_debug["entries"] == 2, overlap_debug
        overlap_rotation = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return [bone.rotation.x, bone.rotation.y, bone.rotation.z];
        }""")
        assert abs(overlap_rotation[0] - math.radians(20)) < 0.02, overlap_rotation
        assert abs(overlap_rotation[1] - math.radians(40)) < 0.02, overlap_rotation
        page.click("#btn-undo")
        page.wait_for_timeout(250)
        overlap_undone = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return [bone.rotation.x, bone.rotation.y, bone.rotation.z];
        }""")
        assert abs(overlap_undone[0] - math.radians(20)) < 0.02, overlap_undone
        assert abs(overlap_undone[1]) < 0.015, {"undone": overlap_undone, "before": overlap_rotation}

        # Held keyboard repeats stay in one batch even when change events fire per repeat.
        page.evaluate("""() => {
            window.SkeletonRig.resetAll();
            window.Poser3DHistory.reset();
        }""")
        page.wait_for_timeout(80)
        fire_input_event("bcp-slider-x", "keydown")
        for value in [10, 20, 30]:
            set_range_value("bcp-slider-x", value, include_change=True)
            page.wait_for_timeout(55)
        fire_input_event("bcp-slider-x", "keyup")
        page.wait_for_timeout(60)
        key_debug = page.evaluate("() => window.Poser3DHistory.debugInfo()")
        assert key_debug["entries"] == 1, key_debug
        page.click("#btn-undo")
        page.wait_for_timeout(250)
        key_undone = page.evaluate("""() => {
            const bone = builtInCharacters()[0].humanoidRig.getBone('Spine2');
            return Math.abs(bone.rotation.x);
        }""")
        assert key_undone < 0.015, key_undone

        page.evaluate("""() => {
            window.SkeletonRig.resetAll();
            window.Poser3DHistory.reset();
        }""")
        page.wait_for_timeout(80)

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

        # Additional touch pointers neither restart nor close the active object-drag batch.
        page.evaluate("() => window.Poser3DHistory.reset()")
        multitouch = page.evaluate("""(point) => {
            const canvas = renderer.domElement;
            const firePointer = (target, type, pointerId, x, y) => {
                target.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    pointerId,
                    clientX: x,
                    clientY: y,
                    button: 0,
                    buttons: type === 'pointerup' ? 0 : 1,
                    isPrimary: pointerId === 1
                }));
            };
            const depth = () => window.Poser3DHistory.debugInfo().batchDepth;
            firePointer(canvas, 'pointerdown', 1, point.x, point.y);
            const firstDown = depth();
            firePointer(canvas, 'pointerdown', 2, point.x + 3, point.y + 2);
            const secondDown = depth();
            firePointer(window, 'pointerup', 2, point.x + 3, point.y + 2);
            const secondUp = depth();
            firePointer(window, 'pointerup', 1, point.x, point.y);
            const firstUp = depth();
            return { firstDown, secondDown, secondUp, firstUp };
        }""", point)
        assert multitouch == {"firstDown": 1, "secondDown": 1, "secondUp": 1, "firstUp": 0}, multitouch

        # Primitive addition/removal are scene operations and should participate in history.
        primitive_count = page.evaluate("sceneRegistry.filter((item) => item.primitiveType).length")
        page.evaluate("""() => {
            document.getElementById('btn-add-primitive')?.closest('details')?.setAttribute('open', '');
        }""")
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
