import argparse

from playwright.sync_api import sync_playwright

from test_skin_selection import PROBE_HELPER as SKIN_PROBE_HELPER


PROBE_HELPER = SKIN_PROBE_HELPER + r"""
window.__directPoseState = function (item, slots) {
    const output = {};
    slots.forEach((slot) => {
        const bone = item.humanoidRig.getBone(slot);
        if (!bone) return;
        const pos = bone.getWorldPosition(new THREE.Vector3());
        const projected = pos.clone().project(camera);
        const rect = renderer.domElement.getBoundingClientRect();
        output[slot] = {
            world: [pos.x, pos.y, pos.z],
            screen: [
                rect.left + (projected.x + 1) * 0.5 * rect.width,
                rect.top + (1 - projected.y) * 0.5 * rect.height
            ],
            quaternion: [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w]
        };
    });
    return output;
};
"""


def distance(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5


def drag(page, x, y, dx, dy, steps=8):
    page.mouse.move(x, y)
    page.mouse.down()
    for step in range(1, steps + 1):
        page.mouse.move(x + dx * step / steps, y + dy * step / steps)
        page.wait_for_timeout(12)
    page.mouse.up()
    page.wait_for_timeout(80)


def drag_roundtrip(page, x, y, dx, dy, steps=6):
    page.mouse.move(x, y)
    page.mouse.down()
    for step in range(1, steps + 1):
        page.mouse.move(x + dx * step / steps, y + dy * step / steps)
        page.wait_for_timeout(10)
    for step in range(1, steps + 1):
        page.mouse.move(x + dx * (1 - step / steps), y + dy * (1 - step / steps))
        page.wait_for_timeout(10)
    page.mouse.up()
    page.wait_for_timeout(80)


def clear_bone_selection(page):
    page.evaluate("""() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))""")
    page.wait_for_timeout(30)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1400, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?direct-pose=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && builtInCharacters()[0].humanoidRig", timeout=15000)
        page.evaluate(PROBE_HELPER + "\n0;")

        descriptors = page.evaluate("""() => {
            const rig = builtInCharacters()[0].humanoidRig;
            const output = {};
            ['LeftArm','LeftForeArm','LeftHand','LeftUpLeg','LeftLeg','LeftFoot','Spine2','Head','Hips','LeftHandIndex1'].forEach((slot) => {
                output[slot] = window.Poser3DDirectPose.resolveChain(rig, slot)?.kind || null;
            });
            return output;
        }""")
        assert descriptors == {
            "LeftArm": "upperLimb",
            "LeftForeArm": "pole",
            "LeftHand": "limb",
            "LeftUpLeg": "upperLimb",
            "LeftLeg": "pole",
            "LeftFoot": "limb",
            "Spine2": "spine",
            "Head": "head",
            "Hips": "hips",
            "LeftHandIndex1": "finger",
        }, descriptors

        # Spine drags restore the same start snapshot on every frame and distribute both
        # bend-like and twist-like direction deltas across all available spine segments.
        spine_drag = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            const descriptor = window.Poser3DDirectPose.resolveChain(rig, 'Spine2');
            const start = new THREE.Vector3();
            const anchor = new THREE.Vector3();
            window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, start, anchor);
            const slots = descriptor.spineSlots;
            const capture = () => slots.map((slot) => {
                const bone = rig.getBone(slot);
                return {
                    position: bone.position.toArray(),
                    quaternion: bone.quaternion.toArray()
                };
            });
            const initialLocal = slots.map((slot) => rig.getBone(slot).quaternion.clone());
            const session = {
                root: item.root,
                humanoidRig: rig,
                descriptor,
                startTargetWorld: start.clone(),
                poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
            };
            const bendTarget = start.clone().add(new THREE.Vector3(0.12, 0.02, 0.18));
            const twistTarget = start.clone().add(new THREE.Vector3(0.18, 0, 0));
            const solve = (target) => {
                window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: false });
                item.root.updateMatrixWorld(true);
                return capture();
            };
            const angleDeg = (before, after) => {
                const q = new THREE.Quaternion().fromArray(after.quaternion);
                const dot = Math.min(1, Math.abs(before.x * q.x + before.y * q.y + before.z * q.z + before.w * q.w));
                return 2 * Math.acos(dot) * 180 / Math.PI;
            };
            const bendA = solve(bendTarget);
            const bendB = solve(bendTarget);
            solve(twistTarget);
            const twist = capture();
            const bendRoundtrip = solve(bendTarget);
            const poseDelta = (a, b) => Math.max(...a.flatMap((entry, index) => [
                ...entry.position.map((value, component) => Math.abs(value - b[index].position[component])),
                ...entry.quaternion.map((value, component) => Math.abs(value - b[index].quaternion[component]))
            ]));
            return {
                slots,
                repeatDelta: poseDelta(bendA, bendB),
                roundtripDelta: poseDelta(bendA, bendRoundtrip),
                bendAngles: bendA.map((entry, index) => angleDeg(initialLocal[index], entry)),
                twistAngles: twist.map((entry, index) => angleDeg(initialLocal[index], entry))
            };
        }""")
        assert spine_drag["repeatDelta"] < 1e-12, spine_drag
        assert spine_drag["roundtripDelta"] < 1e-12, spine_drag
        assert len(spine_drag["slots"]) >= 2, spine_drag
        expected_weights = [0.45, 0.55] if len(spine_drag["slots"]) == 2 else [0.26, 0.4, 0.34]
        for angles_key in ["bendAngles", "twistAngles"]:
            angles = spine_drag[angles_key]
            assert all(angle > 2 for angle in angles), spine_drag
            total = sum(angles)
            for index, expected in enumerate(expected_weights):
                assert abs(angles[index] / total - expected) < 0.08, spine_drag
        clear_bone_selection(page)
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.wait_for_timeout(60)

        # Returning the pointer to its start point solves deterministically back to the drag-start pose.
        probe = page.evaluate("() => window.__skinProbe(builtInCharacters()[0], 'LeftHand')")
        assert probe.get("ok"), probe
        initial = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftArm','LeftForeArm','LeftHand'])")
        drag_roundtrip(page, probe["x"], probe["y"], 70, 0)
        roundtrip = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftArm','LeftForeArm','LeftHand'])")
        roundtrip_error = max(
            distance(initial[slot]["world"], roundtrip[slot]["world"])
            for slot in ["LeftArm", "LeftForeArm", "LeftHand"]
        )
        assert roundtrip_error < 0.002, {"roundtrip_error": roundtrip_error, "initial": initial, "roundtrip": roundtrip}
        clear_bone_selection(page)

        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("() => window.Poser3DHistory.reset()")
        page.wait_for_timeout(60)

        # A drag away moves the surface hand with the pointer and creates undo history.
        before = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftHand'])")
        drag(page, probe["x"], probe["y"], 70, 0)
        after = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftHand'])")
        assert distance(before["LeftHand"]["world"], after["LeftHand"]["world"]) > 0.01, {"before": before, "after": after}
        assert after["LeftHand"]["screen"][0] - before["LeftHand"]["screen"][0] > 20, {"before": before, "after": after}
        selected = page.evaluate("() => window.SkeletonRig.getSelectedBoneName()")
        assert selected == probe["boneName"], {"selected": selected, "probe": probe}
        assert page.evaluate("() => window.Poser3DHistory.canUndo()")

        page.evaluate("() => window.Poser3DHistory.undo()")
        page.wait_for_timeout(180)
        undone = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftHand'])")
        assert distance(before["LeftHand"]["world"], undone["LeftHand"]["world"]) < 0.004, {"before": before, "undone": undone}
        assert page.evaluate("() => window.Poser3DHistory.canRedo()")
        clear_bone_selection(page)
        drag_roundtrip(page, probe["x"], probe["y"], 70, 0)
        assert page.evaluate("() => window.Poser3DHistory.canRedo()")
        clear_bone_selection(page)

        # Dragging the forearm swivels the elbow pole while holding the hand effector in place.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.wait_for_timeout(50)
        pole_probe = page.evaluate("() => window.__skinProbe(builtInCharacters()[0], 'LeftForeArm')")
        assert pole_probe.get("ok"), pole_probe
        pole_before = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftArm','LeftForeArm','LeftHand','Spine','Spine1','Spine2'])")
        drag(page, pole_probe["x"], pole_probe["y"], 0, 55)
        pole_after = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftArm','LeftForeArm','LeftHand','Spine','Spine1','Spine2'])")
        elbow_motion = distance(pole_before["LeftForeArm"]["world"], pole_after["LeftForeArm"]["world"])
        hand_motion = distance(pole_before["LeftHand"]["world"], pole_after["LeftHand"]["world"])
        assert elbow_motion > 0.008, {"elbow_motion": elbow_motion, "before": pole_before, "after": pole_after}
        assert hand_motion < 0.008, {"hand_motion": hand_motion, "before": pole_before, "after": pole_after}
        clear_bone_selection(page)

        # Fixed-end pole solving keeps the wrist in place even when inherited bone scale is nonuniform.
        scaled_pole = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const upper = rig.getBone('LeftArm');
            const mid = rig.getBone('LeftForeArm');
            const end = rig.getBone('LeftHand');
            const solveCase = (scale, endScale = [1, 1, 1]) => {
                window.SkeletonRig.resetAll();
                upper.scale.set(scale[0], scale[1], scale[2]);
                end.scale.set(endScale[0], endScale[1], endScale[2]);
                item.root.updateMatrixWorld(true);
                const descriptor = window.Poser3DDirectPose.resolveChain(rig, 'LeftForeArm');
                const startMid = mid.getWorldPosition(new THREE.Vector3());
                const startEnd = end.getWorldPosition(new THREE.Vector3());
                const startEndQuat = window.Poser3DHumanoidRig.extractWorldRotationQuat(end, new THREE.Quaternion());
                const session = {
                    root: item.root,
                    humanoidRig: rig,
                    descriptor,
                    startTargetWorld: startMid.clone(),
                    poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
                };
                const target = startMid.clone();
                target.y += 0.17;
                window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: false });
                const rootPos = upper.getWorldPosition(new THREE.Vector3());
                const axis = startEnd.clone().sub(rootPos).normalize();
                const poleDirection = (point) => {
                    const direction = point.clone().sub(rootPos);
                    direction.addScaledVector(axis, -direction.dot(axis));
                    return direction.normalize();
                };
                const finalMid = mid.getWorldPosition(new THREE.Vector3());
                const finalEndQuat = window.Poser3DHumanoidRig.extractWorldRotationQuat(end, new THREE.Quaternion());
                const quatDot = startEndQuat.x * finalEndQuat.x + startEndQuat.y * finalEndQuat.y
                    + startEndQuat.z * finalEndQuat.z + startEndQuat.w * finalEndQuat.w;
                return {
                    handError: end.getWorldPosition(new THREE.Vector3()).distanceTo(startEnd),
                    elbowMotion: finalMid.distanceTo(startMid),
                    poleDot: poleDirection(finalMid).dot(poleDirection(target)),
                    orientationDeg: 2 * Math.acos(Math.min(1, Math.abs(quatDot))) * 180 / Math.PI
                };
            };
            const results = [
                solveCase([1.5, 1, 1]),
                solveCase([1.5, 0.65, 1.15]),
                solveCase([1.5, 0.65, 1.15], [1.7, 0.5, 0.8])
            ];
            upper.scale.set(1, 1, 1);
            end.scale.set(1, 1, 1);
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            return results;
        }""")
        for case in scaled_pole:
            assert case["handError"] < 0.001, scaled_pole
            assert case["elbowMotion"] > 0.008, scaled_pole
            assert case["poleDot"] > 0.99984, scaled_pole  # within about one degree
            assert case["orientationDeg"] < 0.5, scaled_pole

        # A contact-pinned foot stays planted while the hips are dragged.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("() => window.Poser3DConstraints.clear({ silent: true })")
        pin = page.evaluate("() => window.Poser3DConstraints.pinContact('left_foot')")
        assert pin.get("ok"), pin
        foot_before = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['LeftFoot'])")
        hips_probe = page.evaluate("() => window.__skinProbe(builtInCharacters()[0], 'Hips')")
        assert hips_probe.get("ok"), hips_probe
        hips_before = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['Hips'])")
        drag(page, hips_probe["x"], hips_probe["y"], 35, 40)
        pinned_after = page.evaluate("() => window.__directPoseState(builtInCharacters()[0], ['Hips','LeftFoot'])")
        hips_motion = distance(hips_before["Hips"]["world"], pinned_after["Hips"]["world"])
        foot_motion = distance(foot_before["LeftFoot"]["world"], pinned_after["LeftFoot"]["world"])
        residuals = page.evaluate("() => window.Poser3DConstraints.list().map((entry) => entry.residual)")
        assert hips_motion > 0.01, {"hips_before": hips_before, "after": pinned_after}
        assert foot_motion < 0.025, {"foot_motion": foot_motion, "before": foot_before, "after": pinned_after, "residuals": residuals}
        clear_bone_selection(page)
        page.evaluate("() => window.Poser3DConstraints.clear({ silent: true })")
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.wait_for_timeout(60)

        # Direct dragging one character leaves the other character unchanged.
        page.evaluate("() => { setDesiredCharacterCount(2); enforceCharacterCount(2); }")
        page.wait_for_function("builtInCharacters().length >= 2 && builtInCharacters().every((item) => item.humanoidRig)", timeout=15000)
        page.evaluate("""() => {
            document.getElementById('scene-panel').style.display = 'none';
            const chars = builtInCharacters();
            chars[1].root.position.x = chars[0].root.position.x + 1.4;
            chars[1].root.updateMatrixWorld(true);
            if (typeof markSceneDirty === 'function') markSceneDirty();
        }""")
        page.wait_for_timeout(80)
        multi = page.evaluate("""() => {
            const chars = builtInCharacters();
            return {
                probe: window.__skinProbe(chars[0], 'LeftHand'),
                before: {
                    first: window.__directPoseState(chars[0], ['LeftHand']),
                    second: window.__directPoseState(chars[1], ['LeftHand'])
                },
                ids: chars.map((item) => item.id)
            };
        }""")
        assert multi["probe"].get("ok"), multi
        drag(page, multi["probe"]["x"], multi["probe"]["y"], 45, 0)
        multi_after = page.evaluate("""() => ({
            first: window.__directPoseState(builtInCharacters()[0], ['LeftHand']),
            second: window.__directPoseState(builtInCharacters()[1], ['LeftHand']),
            activeId: activeItem?.id || null
        })""")
        first_motion = distance(multi["before"]["first"]["LeftHand"]["world"], multi_after["first"]["LeftHand"]["world"])
        second_motion = distance(multi["before"]["second"]["LeftHand"]["world"], multi_after["second"]["LeftHand"]["world"])
        assert first_motion > 0.01, {"first_motion": first_motion, "before": multi["before"], "after": multi_after, "probe": multi["probe"]}
        assert second_motion < 0.002, {"second_motion": second_motion, "before": multi["before"], "after": multi_after}
        assert multi_after["activeId"] == multi["ids"][0], {"ids": multi["ids"], "after": multi_after}

        browser.close()

    assert not errors, errors


if __name__ == "__main__":
    main()
