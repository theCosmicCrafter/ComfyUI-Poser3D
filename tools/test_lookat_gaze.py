import argparse
import sys

from playwright.sync_api import sync_playwright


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
        page.goto(base_url + "/poser3d_ui/index.html?lookat-gaze=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        # Add a prop box to the character's left (+X) and slightly behind (-Z)
        setup = page.evaluate("""() => {
            window.Poser3DHistory?.reset?.();
            const item = builtInCharacters()[0];
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            const box = window.Poser3DPrimitives.add('box', {
                position: [2.0, 1.6, -2.0],
                objectId: 'gaze-target-box',
                markDirty: false,
                announce: false
            });
            return {
                hostId: String(item.id),
                targetId: String(box.id),
                initialHeadQuat: headBone.quaternion.toArray()
            };
        }""")

        # Attach a prop before creating camera gaze so the constraint order is attachment -> look_at.
        setup["head_prop"] = page.evaluate("""(hostId) => {
            const item = sceneRegistry.find((entry) => String(entry.id) === String(hostId));
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            const headPos = headBone.getWorldPosition(new THREE.Vector3());
            const prop = window.Poser3DPrimitives.add('box', {
                position: headPos.add(new THREE.Vector3(0.12, 0.02, 0.03)).toArray(),
                objectId: 'head-attached-prop',
                markDirty: false,
                announce: false
            });
            const attached = window.Poser3DConstraints.createAttachment(String(prop.id), 'head', { hostObjectId: hostId });
            return { propId: String(prop.id), attached };
        }""", setup["hostId"])
        assert setup["head_prop"]["attached"]["ok"] is True, setup["head_prop"]

        # 1. Aim at camera (in front of character) -> should not clamp
        cam_res = page.evaluate("""() => {
            const res = window.Poser3DConstraints.setLookAt('camera');
            const diag = window.Poser3DConstraints.diagnostics();
            return { res, diag };
        }""")
        assert cam_res["res"]["ok"] is True, cam_res
        assert cam_res["diag"]["look_at_count"] == 1, cam_res

        # Attachment-first ordering must not leave the prop behind after gaze moves the head.
        order_res = page.evaluate("""(propId) => {
            const originalCameraPos = camera.position.clone();
            camera.position.set(4.5, 1.7, 2.2);
            window.Poser3DConstraints.apply();
            const item = builtInCharacters()[0];
            const prop = sceneRegistry.find((entry) => String(entry.id) === String(propId));
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            headBone.updateMatrixWorld(true);
            const attachment = window.Poser3DConstraints.list().find((entry) => entry.type === 'attachment' && entry.object_id === String(propId));
            const desired = new THREE.Vector3().fromArray(attachment.offset_position).applyMatrix4(headBone.matrixWorld);
            const actual = prop.root.getWorldPosition(new THREE.Vector3());
            const constraintTypes = window.Poser3DConstraints.list().map((entry) => entry.type);
            const measuredResidual = actual.distanceTo(desired);
            camera.position.copy(originalCameraPos);
            controls.update();
            window.Poser3DConstraints.apply();
            return {
                constraintTypes,
                measuredResidual,
                diagnostics: window.Poser3DConstraints.diagnostics()
            };
        }""", setup["head_prop"]["propId"])
        assert order_res["constraintTypes"].index("attachment") < order_res["constraintTypes"].index("look_at"), order_res
        assert order_res["measuredResidual"] < 0.002, order_res
        assert order_res["diagnostics"]["max_attachment_residual"] < 0.002, order_res

        # 2. Aim at box behind character -> must clamp yaw within ±65° and stay stable across frames
        box_res1 = page.evaluate("""(targetId) => {
            const res = window.Poser3DConstraints.setLookAt('object:' + targetId);
            const item = builtInCharacters()[0];
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            return {
                res,
                diag: window.Poser3DConstraints.diagnostics(),
                quat1: headBone.quaternion.toArray()
            };
        }""", setup["targetId"])
        assert box_res1["res"]["ok"] is True, box_res1
        assert box_res1["diag"]["look_ats"][0]["clamped"] is True, box_res1

        # Wait several animation frames and verify head does NOT spin/drift
        page.wait_for_timeout(150)
        box_res2 = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            return { quat2: headBone.quaternion.toArray() };
        }""")
        assert all(abs(a - b) < 1e-4 for a, b in zip(box_res1["quat1"], box_res2["quat2"])), (box_res1, box_res2)

        # 3. Lock rejection
        locked_res = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            setObjectLocked(item, true);
            const setBlocked = window.Poser3DConstraints.setLookAt('camera');
            const clearBlocked = window.Poser3DConstraints.clearLookAt();
            setObjectLocked(item, false);
            return { setBlocked, clearBlocked };
        }""")
        assert locked_res["setBlocked"] == {"ok": False, "reason": "host-locked"}, locked_res
        assert locked_res["clearBlocked"] == {"ok": False, "reason": "host-locked"}, locked_res

        # 4. Serialize & restore round-trip
        roundtrip = page.evaluate("""() => {
            const saved = window.Poser3DSceneMetadata.build('lookat-roundtrip');
            window.Poser3DConstraints.clear({ silent: true });
            window.postMessage({ type: 'poser3d:restore_scene', scene: saved }, '*');
            return saved.constraints.diagnostics.look_at_count;
        }""")
        assert roundtrip == 1, roundtrip
        page.wait_for_function("window.Poser3DConstraints.diagnostics().look_at_count === 1", timeout=10000)

        # 5. Clear gaze restores initial head quaternion
        cleared = page.evaluate("""() => {
            const res = window.Poser3DConstraints.clearLookAt();
            const item = builtInCharacters()[0];
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            return {
                res,
                count: window.Poser3DConstraints.diagnostics().look_at_count,
                quat: headBone.quaternion.toArray()
            };
        }""")
        assert cleared["res"]["ok"] is True and cleared["count"] == 0, cleared
        assert all(abs(a - b) < 1e-4 for a, b in zip(cleared["quat"], setup["initialHeadQuat"])), cleared

        # A head contact created after camera gaze pins position, but dynamic gaze
        # still owns the final head orientation as the camera moves.
        pinned_gaze = page.evaluate("""async () => {
            const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const originalCameraPos = camera.position.clone();
            window.Poser3DConstraints.setLookAt('camera');
            const pin = window.Poser3DConstraints.pinContact('head');
            const contact = window.Poser3DConstraints.list().find((entry) => entry.type === 'contact');
            const stored = new THREE.Quaternion().fromArray(contact.target_quaternion);
            camera.position.set(4.5, 1.7, 2.2);
            window.Poser3DConstraints.apply();
            await sleep(180);
            const item = builtInCharacters()[0];
            let headBone = null;
            item.root.traverse((obj) => { if (!headBone && obj.isBone && /^head$/i.test(obj.name)) headBone = obj; });
            item.root.updateMatrixWorld(true);
            const world = window.Poser3DHumanoidRig.extractWorldRotationQuat(headBone, new THREE.Quaternion());
            const dot = world.x * stored.x + world.y * stored.y + world.z * stored.z + world.w * stored.w;
            const output = {
                pin,
                storedAngleDeg: 2 * Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI
            };
            camera.position.copy(originalCameraPos);
            window.Poser3DConstraints.clear({ silent: true });
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert pinned_gaze["pin"]["ok"] is True, pinned_gaze
        assert pinned_gaze["storedAngleDeg"] > 5.0, pinned_gaze

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_lookat_gaze OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
