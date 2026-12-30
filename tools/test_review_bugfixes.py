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
        page.goto(base_url + "/poser3d_ui/index.html?review-bugfixes=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        # 1. Euler order validation in poseTransfer
        euler_res = page.evaluate("""() => ({
            invalid: window.Poser3DPoseTransfer.parseAndValidate({
                schema: 'poser3d-pose/v1',
                name: 'bad',
                bones: { hips: { pos: [0, 0, 0], rot: [0, 0, 0, 'XXX'], scl: [1, 1, 1] } }
            }),
            valid: window.Poser3DPoseTransfer.parseAndValidate({
                schema: 'poser3d-pose/v1',
                name: 'good',
                bones: { hips: { pos: [0, 0, 0], rot: [0.1, 0.2, 0.3, 'YXZ'], scl: [1, 1, 1] } }
            })
        })""")
        assert euler_res["invalid"]["ok"] is False, euler_res
        assert euler_res["valid"]["ok"] is True and euler_res["valid"]["bones"]["hips"]["rot"][3] == "YXZ", euler_res

        # 2. XSS-safe pose & group names in Pose Library
        xss_res = page.evaluate("""() => {
            window.__xss = 0;
            const res = window.SkeletonRig.importPoseJSON({
                schema: 'poser3d-pose-library/v1',
                poses: {
                    '<img src=x onerror="window.__xss=1">': {
                        hips: { pos: [0, 0.9, 0], rot: [0, 0, 0, 'XYZ'], scl: [1, 1, 1] }
                    }
                },
                groups: {
                    '<img src=y onerror="window.__xss=2">': ['hips']
                }
            });
            const poseImgs = document.querySelectorAll('#plp-pose-list img').length;
            const groupImgs = document.querySelectorAll('#plp-group-list img').length;
            return { res, xss: window.__xss, poseImgs, groupImgs };
        }""")
        assert xss_res["res"]["ok"] is True, xss_res
        assert xss_res["xss"] == 0 and xss_res["poseImgs"] == 0 and xss_res["groupImgs"] == 0, xss_res

        # 3. Lock -> unlock preserves original neutral rest transforms
        rest_res = page.evaluate("""() => {
            window.SkeletonRig.resetAll();
            const neutral = JSON.stringify(window.SkeletonRig.getPoseMetadata().bones);
            window.SkeletonRig.applyBuiltinPose('Walking');
            const walking = JSON.stringify(window.SkeletonRig.getPoseMetadata().bones);
            const item = builtInCharacters()[0];
            setObjectLocked(item, true, { markDirty: false, announce: false });
            setObjectLocked(item, false, { markDirty: false, announce: false });
            window.SkeletonRig.resetAll();
            const afterReset = JSON.stringify(window.SkeletonRig.getPoseMetadata().bones);
            return { neutralEqual: neutral === afterReset, differed: neutral !== walking };
        }""")
        assert rest_res["differed"] and rest_res["neutralEqual"], rest_res

        # 4. Animation slider input updates time without snapping back on pause()
        slider_res = page.evaluate(r"""() => {
            const item = builtInCharacters()[0];
            let armBone = null;
            item.root.traverse((obj) => {
                if (!armBone && obj.isBone && /upperarm[_.]l|leftarm|leftshoulder/i.test(obj.name)) armBone = obj;
            });
            const q0 = armBone.quaternion.clone();
            const q1 = q0.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.8));
            const track = new THREE.QuaternionKeyframeTrack(armBone.name + '.quaternion', [0, 1], [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w]);
            item.animationClips = [new THREE.AnimationClip('SliderTest', 1.0, [track])];
            window.Poser3DAnimation.refreshUI();
            window.Poser3DAnimation.play();
            const slider = document.getElementById('anim-time-slider');
            slider.value = '0.75';
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            const state = window.Poser3DAnimation.getState();
            item.animationClips = [];
            window.Poser3DAnimation.refreshUI();
            return state;
        }""")
        assert abs(slider_res["time"] - 0.75) < 0.02, slider_res

        # 5. Locked prop resists active attachment update, and locked host resists active look-at
        lock_constraint_res = page.evaluate("""() => {
            const host = builtInCharacters()[0];
            const box = window.Poser3DPrimitives.add('box', { position: [0.5, 1.0, 0.2], objectId: 'lock-prop', markDirty: false, announce: false });
            window.Poser3DConstraints.createAttachment(String(box.id), 'left_hand', { hostObjectId: String(host.id) });
            setObjectLocked(box, true, { markDirty: false, announce: false });
            setActiveItem(host);
            let handBone = null;
            host.root.traverse((o) => {
                if (!handBone && o.isBone && /hand[_.]l|lefthand/i.test(o.name)) handBone = o;
            });
            const handBefore = handBone ? handBone.getWorldPosition(new THREE.Vector3()).toArray() : null;
            const posWhileLocked = box.root.position.toArray();
            window.SkeletonRig.applyBuiltinPose('Arms Raised');
            window.Poser3DConstraints.apply();
            const handAfter = handBone ? handBone.getWorldPosition(new THREE.Vector3()).toArray() : null;
            const posAfterHostMove = box.root.position.toArray();
            setObjectLocked(box, false, { markDirty: false, announce: false });
            window.Poser3DConstraints.clear({ silent: true });
            const handMoved = handBefore && handAfter
                ? Math.hypot(handAfter[0] - handBefore[0], handAfter[1] - handBefore[1], handAfter[2] - handBefore[2])
                : 0;
            return { posWhileLocked, posAfterHostMove, handMoved };
        }""")
        assert lock_constraint_res["handMoved"] > 0.05, lock_constraint_res
        assert all(abs(a - b) < 1e-5 for a, b in zip(lock_constraint_res["posWhileLocked"], lock_constraint_res["posAfterHostMove"])), lock_constraint_res

        # 6. Body replacement preserves object ID
        id_before = page.evaluate("() => String(builtInCharacters()[0].id)")
        page.select_option("#body-selector", "male")
        page.wait_for_function(
            "(expectedId) => builtInCharacters()[0]?.bodyVariant === 'male' && String(builtInCharacters()[0]?.id) === expectedId",
            arg=id_before,
            timeout=15000,
        )

        # 7. Two Box primitives undo cleanly without name-collision bugs
        prim_res = page.evaluate("""() => {
            window.Poser3DHistory.reset();
            const b1 = window.Poser3DPrimitives.add('box', { position: [-1, 0, 0], announce: false });
            window.Poser3DHistory.commit();
            const b2 = window.Poser3DPrimitives.add('box', { position: [1, 0, 0], announce: false });
            window.Poser3DHistory.commit();
            const idsBefore = sceneRegistry.filter((e) => e.primitiveType === 'box').map((e) => String(e.id));
            return { b1Id: String(b1.id), b2Id: String(b2.id), idsBefore };
        }""")
        assert len(prim_res["idsBefore"]) >= 2, prim_res
        page.evaluate("() => window.Poser3DHistory.undo()")
        page.wait_for_timeout(200)
        ids_after_undo = page.evaluate("() => sceneRegistry.filter((e) => e.primitiveType === 'box').map((e) => String(e.id))")
        assert prim_res["b1Id"] in ids_after_undo and prim_res["b2Id"] not in ids_after_undo, (prim_res, ids_after_undo)

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_review_bugfixes OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
