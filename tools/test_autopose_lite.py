import argparse
import math

from playwright.sync_api import sync_playwright

from test_skin_selection import PROBE_HELPER as SKIN_PROBE_HELPER


PROBE_HELPER = SKIN_PROBE_HELPER + r"""
window.__autoposeState = function (item, slots) {
    const output = {};
    slots.forEach((slot) => {
        const bone = item.humanoidRig.getBone(slot);
        if (!bone) return;
        const pos = bone.getWorldPosition(new THREE.Vector3());
        output[slot] = [pos.x, pos.y, pos.z];
    });
    return output;
};


window.__autoposeRotationState = function (item, slots) {
    const output = {};
    slots.forEach((slot) => {
        const bone = item.humanoidRig.getBone(slot);
        if (!bone) return;
        const quat = window.Poser3DHumanoidRig.extractWorldRotationQuat(bone, new THREE.Quaternion());
        output[slot] = [quat.x, quat.y, quat.z, quat.w];
    });
    return output;
};

window.__autoposeSolveRepeated = function (slot, delta, mirrorMode) {
    const item = builtInCharacters()[0];
    const rig = item.humanoidRig;
    const descriptor = window.Poser3DDirectPose.resolveChain(rig, slot);
    const start = new THREE.Vector3();
    const anchor = new THREE.Vector3();
    window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, start, anchor);
    const session = {
        item,
        root: item.root,
        humanoidRig: rig,
        descriptor,
        startTargetWorld: start.clone(),
        poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
    };
    const target = start.clone().add(new THREE.Vector3(delta[0], delta[1], delta[2]));
    const slots = ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'];
    const frames = [];
    for (let frame = 0; frame < 4; frame += 1) {
        window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: mirrorMode === true });
        frames.push({
            positions: window.__autoposeState(item, slots),
            rotations: window.__autoposeRotationState(item, slots)
        });
    }
    return { frames };
};

window.__autoposePoleDirection = function (item, rootSlot, midSlot, endSlot) {
    const rig = item.humanoidRig;
    const rootPos = rig.getBone(rootSlot).getWorldPosition(new THREE.Vector3());
    const midPos = rig.getBone(midSlot).getWorldPosition(new THREE.Vector3());
    const endPos = rig.getBone(endSlot).getWorldPosition(new THREE.Vector3());
    const axis = endPos.clone().sub(rootPos).normalize();
    const pole = midPos.clone().sub(rootPos);
    pole.addScaledVector(axis, -pole.dot(axis));
    if (pole.lengthSq() < 1e-10) return [0, 0, 0];
    pole.normalize();
    return [pole.x, pole.y, pole.z];
};

window.__autoposeDesiredPoleDirection = function (item, rootSlot, endSlot, targetArray) {
    const rig = item.humanoidRig;
    const rootPos = rig.getBone(rootSlot).getWorldPosition(new THREE.Vector3());
    const endPos = rig.getBone(endSlot).getWorldPosition(new THREE.Vector3());
    const target = new THREE.Vector3().fromArray(targetArray);
    const axis = endPos.clone().sub(rootPos).normalize();
    const pole = target.clone().sub(rootPos);
    pole.addScaledVector(axis, -pole.dot(axis));
    if (pole.lengthSq() < 1e-10) return [0, 0, 0];
    pole.normalize();
    return [pole.x, pole.y, pole.z];
};

window.__autoposeSolve = function (slot, delta, mirrorMode) {
    const item = builtInCharacters()[0];
    const rig = item.humanoidRig;
    const descriptor = window.Poser3DDirectPose.resolveChain(rig, slot);
    const start = new THREE.Vector3();
    const anchor = new THREE.Vector3();
    window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, start, anchor);
    const session = {
        item,
        root: item.root,
        humanoidRig: rig,
        descriptor,
        startTargetWorld: start.clone(),
        poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
    };
    const target = start.clone().add(new THREE.Vector3(delta[0], delta[1], delta[2]));
    const solved = window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: mirrorMode === true });
    item.root.updateMatrixWorld(true);
    return { solved, target: [target.x, target.y, target.z] };
};
"""


def distance(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5


def quaternion_angle_degrees(a, b):
    dot = abs(sum(x * y for x, y in zip(a, b)))
    dot = min(1.0, max(-1.0, dot))
    return math.degrees(2 * math.acos(dot))


def drag(page, x, y, dx, dy, steps=8):
    page.mouse.move(x, y)
    page.mouse.down()
    for step in range(1, steps + 1):
        page.mouse.move(x + dx * step / steps, y + dy * step / steps)
        page.wait_for_timeout(12)
    page.mouse.up()
    page.wait_for_timeout(90)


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
        page.goto(base_url + "/poser3d_ui/index.html?autopose-lite=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && builtInCharacters()[0].humanoidRig", timeout=15000)
        page.evaluate(PROBE_HELPER + "\n0;")
        page.evaluate("""() => {
            document.getElementById('autopose-section')?.closest('details')?.setAttribute('open', '');
        }""")

        section = page.locator("#autopose-section")
        assert section.is_visible(), "autopose section should be visible for the humanoid mannequin"
        initial_status = page.locator("#autopose-balance-status").inner_text()
        assert initial_status in {"Balanced", "Off balance", "Balance --"}, initial_status

        page.evaluate("() => setActiveItem(builtInCharacters()[0])")
        measurement = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const measured = window.Poser3DAutoposeLite.measure(item);
            return {
                supported: window.Poser3DAutoposeLite.supported(item),
                com: measured.com.toArray(),
                hullCount: measured.supportHull.length,
                hull: measured.supportHull.map((p) => [p.x, p.y, p.z]),
                balanced: measured.balanced,
                left: measured.leftGrounded,
                right: measured.rightGrounded
            };
        }""")
        assert measurement["supported"] is True, measurement
        assert measurement["hullCount"] >= 3, measurement
        assert measurement["balanced"] is True, measurement
        assert all(abs(v) < 3 for v in measurement["com"]), measurement

        page.check("#autopose-overlay-toggle")
        page.wait_for_function("window.Poser3DAutoposeLite.settings.showOverlay === true", timeout=5000)
        page.evaluate("() => window.Poser3DAutoposeLite.refresh()")
        overlay = page.evaluate("""() => {
            const group = window.Poser3DAutoposeLite.getOverlayGroup();
            return {
                exists: Boolean(group),
                visible: group?.visible === true,
                excluded: group?.userData?.poser3dEnvironment === true,
                lines: group?.children?.length || 0
            };
        }""")
        assert overlay == {"exists": True, "visible": True, "excluded": True, "lines": 3}, overlay
        page.uncheck("#autopose-overlay-toggle")
        page.wait_for_timeout(50)
        assert page.evaluate("() => window.Poser3DAutoposeLite.getOverlayGroup()?.visible") is False

        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_timeout(60)

        # Planted feet stay fixed when the pelvis is lowered, and repeated solves are deterministic.
        before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        solved = page.evaluate("() => window.__autoposeSolve('Hips', [0, -0.18, 0.04])")
        assert solved["solved"], solved
        after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        page.evaluate("() => window.SkeletonRig.resetAll()")
        deterministic = page.evaluate("() => window.__autoposeSolveRepeated('Hips', [0, -0.18, 0.04])")
        spine_deterministic = page.evaluate("() => window.__autoposeSolveRepeated('Spine2', [0.08, -0.02, 0.01])")

        def frame_errors(result):
            errors = []
            for first, second in zip(result["frames"], result["frames"][1:]):
                position_error = max(
                    distance(first["positions"][slot], second["positions"][slot])
                    for slot in first["positions"]
                )
                rotation_error = max(
                    quaternion_angle_degrees(first["rotations"][slot], second["rotations"][slot])
                    for slot in first["rotations"]
                )
                errors.append({"position": position_error, "rotation_deg": rotation_error})
            return errors

        deterministic_errors = frame_errors(deterministic)
        spine_deterministic_errors = frame_errors(spine_deterministic)
        assert max(error["position"] for error in deterministic_errors) < 1e-8, deterministic_errors
        assert max(error["rotation_deg"] for error in deterministic_errors) < 1e-6, deterministic_errors
        assert max(error["position"] for error in spine_deterministic_errors) < 1e-8, spine_deterministic_errors
        assert max(error["rotation_deg"] for error in spine_deterministic_errors) < 1e-6, spine_deterministic_errors
        first_frame = deterministic["frames"][0]["positions"]
        assert distance(before["Hips"], after["Hips"]) > 0.1, {"before": before, "after": after}
        for foot in ["LeftFoot", "RightFoot"]:
            assert distance(before[foot], after[foot]) < 0.012, {"foot": foot, "before": before, "after": after}
            assert distance(before[foot], first_frame[foot]) < 0.012, {"foot": foot, "before": before, "deterministic": deterministic}

        # Torso drags gently move the pelvis in the drag direction while grounded feet stay planted.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.wait_for_timeout(50)
        torso_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','Spine2'])")
        torso_result = page.evaluate("() => window.__autoposeSolve('Spine2', [0.16, -0.01, 0])")
        assert torso_result["solved"], torso_result
        torso_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','Spine2'])")
        torso_shift = torso_after["Hips"][0] - torso_before["Hips"][0]
        assert torso_shift > 0.015, {"shift": torso_shift, "before": torso_before, "after": torso_after}
        for foot in ["LeftFoot", "RightFoot"]:
            assert distance(torso_before[foot], torso_after[foot]) < 0.012, {"foot": foot, "before": torso_before, "after": torso_after}

        # Repeated off-balance torso solves remain deterministic through correction and target re-solving.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        offbalance_repeat = page.evaluate("() => window.__autoposeSolveRepeated('Spine2', [0, -0.03, 0])")
        offbalance_repeat_errors = frame_errors(offbalance_repeat)
        assert max(error["position"] for error in offbalance_repeat_errors) < 1e-8, offbalance_repeat_errors
        assert max(error["rotation_deg"] for error in offbalance_repeat_errors) < 1e-6, offbalance_repeat_errors

        # Balance correction cannot leave a reachable dragged hand off its target.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        hand_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftHand'])")
        hand_result = page.evaluate("() => window.__autoposeSolve('LeftHand', [0.08, -0.02, 0])")
        assert hand_result["solved"], hand_result
        hand_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftHand'])")
        assert distance(hand_before["Hips"], hand_after["Hips"]) > 0.008, {"before": hand_before, "after": hand_after}
        hand_target_error = distance(hand_after["LeftHand"], hand_result["target"])
        assert hand_target_error < 0.012, {"error": hand_target_error, "after": hand_after, "target": hand_result["target"]}

        # Knee-pole targets remain anchored to the planted foot during balance correction.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        knee_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftLeg','LeftFoot'])")
        knee_result = page.evaluate("() => window.__autoposeSolve('LeftLeg', [0.08, 0.04, 0.02])")
        assert knee_result["solved"], knee_result
        knee_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftLeg','LeftFoot'])")
        assert distance(knee_before["Hips"], knee_after["Hips"]) > 0.006, {"before": knee_before, "after": knee_after}
        knee_poles = page.evaluate("""() => ({
            actual: window.__autoposePoleDirection(builtInCharacters()[0], 'LeftUpLeg', 'LeftLeg', 'LeftFoot'),
            desired: window.__autoposeDesiredPoleDirection(builtInCharacters()[0], 'LeftUpLeg', 'LeftFoot', %s)
        })""" % knee_result["target"])
        knee_pole_dot = sum(a * b for a, b in zip(knee_poles["actual"], knee_poles["desired"]))
        assert knee_pole_dot > 0.996, {"dot": knee_pole_dot, "poles": knee_poles, "after": knee_after}
        assert distance(knee_before["LeftFoot"], knee_after["LeftFoot"]) < 0.014, {"before": knee_before, "after": knee_after}

        # Mirrored limb solves do not twist beyond their no-autopose baseline during balance correction.
        def arm_poles():
            return page.evaluate("""() => ({
                left: window.__autoposePoleDirection(builtInCharacters()[0], 'LeftArm', 'LeftForeArm', 'LeftHand'),
                right: window.__autoposePoleDirection(builtInCharacters()[0], 'RightArm', 'RightForeArm', 'RightHand')
            })""")

        def pole_mirror_dot(poles):
            mirrored_left = [-poles["left"][0], poles["left"][1], poles["left"][2]]
            return sum(a * b for a, b in zip(mirrored_left, poles["right"]))

        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        baseline_mirror_result = page.evaluate("() => window.__autoposeSolve('LeftHand', [0.09, -0.02, 0.01], true)")
        assert baseline_mirror_result["solved"], baseline_mirror_result
        baseline_pole_dot = pole_mirror_dot(arm_poles())

        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        mirror_result = page.evaluate("() => window.__autoposeSolve('LeftHand', [0.09, -0.02, 0.01], true)")
        assert mirror_result["solved"], mirror_result
        autopose_pole_dot = pole_mirror_dot(arm_poles())
        assert autopose_pole_dot > baseline_pole_dot - 0.02, {
            "baseline": baseline_pole_dot,
            "autopose": autopose_pole_dot,
        }

        mirrored_repeat = page.evaluate("() => window.__autoposeSolveRepeated('LeftHand', [0.09, -0.02, 0.01], true)")
        mirrored_repeat_errors = frame_errors(mirrored_repeat)
        assert max(error["position"] for error in mirrored_repeat_errors) < 1e-8, mirrored_repeat_errors
        assert max(error["rotation_deg"] for error in mirrored_repeat_errors) < 1e-6, mirrored_repeat_errors

        # A capped shoulder joint is rotated only once when balance correction engages.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        shoulder_before = page.evaluate("""() => ({
            rotations: window.__autoposeRotationState(builtInCharacters()[0], ['LeftShoulder']),
            positions: window.__autoposeState(builtInCharacters()[0], ['Hips'])
        })""")
        shoulder_result = page.evaluate("() => window.__autoposeSolve('LeftShoulder', [0.4, 0.2, 0])")
        assert shoulder_result["solved"], shoulder_result
        shoulder_after = page.evaluate("""() => ({
            rotations: window.__autoposeRotationState(builtInCharacters()[0], ['LeftShoulder']),
            positions: window.__autoposeState(builtInCharacters()[0], ['Hips'])
        })""")
        shoulder_angle = quaternion_angle_degrees(
            shoulder_before["rotations"]["LeftShoulder"],
            shoulder_after["rotations"]["LeftShoulder"],
        )
        assert distance(shoulder_before["positions"]["Hips"], shoulder_after["positions"]["Hips"]) > 0.006, {"before": shoulder_before, "after": shoulder_after}
        assert shoulder_angle < 41.0, {"angle": shoulder_angle, "before": shoulder_before, "after": shoulder_after}

        # Thigh drags own their leg chain; planting must not rotate the thigh back to its start.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        thigh_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftUpLeg','LeftLeg','LeftFoot','RightFoot'])")
        thigh_result = page.evaluate("() => window.__autoposeSolve('LeftUpLeg', [0.1, 0.02, 0.01])")
        assert thigh_result["solved"], thigh_result
        thigh_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftUpLeg','LeftLeg','LeftFoot','RightFoot'])")
        knee_shift = distance(thigh_before["LeftLeg"], thigh_after["LeftLeg"])
        assert knee_shift > 0.025, {"shift": knee_shift, "before": thigh_before, "after": thigh_after}
        assert distance(thigh_before["RightFoot"], thigh_after["RightFoot"]) < 0.012, {"before": thigh_before, "after": thigh_after}

        # On one grounded foot, balance assist pulls the pelvis back over the support polygon.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('RightFoot', [0, 0.18, 0.02])")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_timeout(50)
        follow_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','Spine2'])")
        follow_result = page.evaluate("() => window.__autoposeSolve('Spine2', [0, -0.03, 0])")
        assert follow_result["solved"], follow_result
        follow_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','Spine2'])")
        follow_measurement = page.evaluate("""() => {
            const measured = window.Poser3DAutoposeLite.measure(builtInCharacters()[0]);
            return {
                balanced: measured.balanced,
                com: measured.com.toArray(),
                closest: measured.closest,
                hull: measured.supportHull.map((p) => [p.x, p.z])
            };
        }""")
        hips_shift = follow_after["Hips"][0] - follow_before["Hips"][0]
        assert hips_shift > 0.01, {
            "shift": hips_shift,
            "before": follow_before,
            "after": follow_after,
            "measurement": follow_measurement,
        }
        assert distance(follow_before["LeftFoot"], follow_after["LeftFoot"]) < 0.012, {"before": follow_before, "after": follow_after}

        # Mirrored foot drags own both feet, so neither side is replanted over the mirror result.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        mirror_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftFoot','RightFoot'])")
        mirror_result = page.evaluate("() => window.__autoposeSolve('LeftFoot', [0, 0.08, 0], true)")
        assert mirror_result["solved"], mirror_result
        mirror_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftFoot','RightFoot'])")
        for foot in ["LeftFoot", "RightFoot"]:
            lift = mirror_after[foot][1] - mirror_before[foot][1]
            assert lift > 0.025, {"foot": foot, "lift": lift, "before": mirror_before, "after": mirror_after}

        # Contact-pinned hands are re-enforced after autopose's planted-foot pass.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        pin_result = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            return window.Poser3DConstraints.pinContact('left_hand', null, { objectId: String(item.id), tolerance: 0.008 });
        }""")
        assert pin_result["ok"] is True, pin_result
        pinned_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftHand'])")
        page.evaluate("() => window.__autoposeSolve('Hips', [0, -0.06, 0.02])")
        page.evaluate("() => window.Poser3DConstraints.apply()")
        pinned_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['LeftHand'])")
        pinned_error = distance(pinned_before["LeftHand"], pinned_after["LeftHand"])
        assert pinned_error < 0.012, {"error": pinned_error, "before": pinned_before, "after": pinned_after}
        page.evaluate("() => window.Poser3DConstraints.clear({ silent: true })")

        # Fully airborne feet are not treated as floor support.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = false;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.evaluate("() => window.__autoposeSolve('LeftFoot', [0, 0.22, 0], true)")
        airborne = page.evaluate("""() => {
            const measured = window.Poser3DAutoposeLite.measure(builtInCharacters()[0]);
            return {
                hullCount: measured.supportHull.length,
                balanced: measured.balanced,
                left: measured.leftGrounded,
                right: measured.rightGrounded
            };
        }""")
        assert airborne == {"hullCount": 0, "balanced": None, "left": False, "right": False}, airborne
        page.evaluate("""() => {
            document.getElementById('autopose-enable').checked = true;
            document.getElementById('autopose-enable').dispatchEvent(new Event('change', { bubbles: true }));
        }""")

        # Proportioned rigs use their live limb lengths while keeping feet planted.
        page.evaluate("() => window.SkeletonRig.resetAll()")
        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.Poser3DProportions.apply(item, { legLength: 0.82 }, { markDirty: false });
        }""")
        page.wait_for_timeout(50)
        prop_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot'])")
        page.evaluate("() => window.__autoposeSolve('Hips', [0, -0.12, 0.02])")
        prop_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot'])")
        assert distance(prop_before["Hips"], prop_after["Hips"]) > 0.06, {"before": prop_before, "after": prop_after}
        for foot in ["LeftFoot", "RightFoot"]:
            assert distance(prop_before[foot], prop_after[foot]) < 0.014, {"foot": foot, "before": prop_before, "after": prop_after}
        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.Poser3DProportions.reset(item, { markDirty: false });
            window.SkeletonRig.resetAll();
        }""")

        # A real pointer drag remains one undo transaction covering hips and leg corrections.
        page.evaluate("() => window.Poser3DHistory.reset()")
        page.wait_for_timeout(60)
        hips_probe = page.evaluate("() => window.__skinProbe(builtInCharacters()[0], 'Hips')")
        assert hips_probe.get("ok"), hips_probe
        drag_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        drag(page, hips_probe["x"], hips_probe["y"], 28, 38)
        drag_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        assert distance(drag_before["Hips"], drag_after["Hips"]) > 0.025, {"before": drag_before, "after": drag_after}
        for foot in ["LeftFoot", "RightFoot"]:
            assert distance(drag_before[foot], drag_after[foot]) < 0.018, {"foot": foot, "before": drag_before, "after": drag_after}
        assert page.evaluate("() => window.Poser3DHistory.canUndo()")
        page.click("#btn-undo")
        page.wait_for_timeout(160)
        undo_state = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        undo_error = max(distance(drag_before[slot], undo_state[slot]) for slot in drag_before)
        assert undo_error < 0.006, {"error": undo_error, "before": drag_before, "undo": undo_state}
        assert page.evaluate("() => window.Poser3DHistory.canRedo()")
        page.click("#btn-redo")
        page.wait_for_timeout(160)
        redo_state = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot','LeftLeg','RightLeg'])")
        redo_error = max(distance(drag_after[slot], redo_state[slot]) for slot in drag_after)
        assert redo_error < 0.006, {"error": redo_error, "after": drag_after, "redo": redo_state}

        # Hidden characters do not expose or run the balance interaction layer.
        hidden_state = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            item.root.visible = false;
            window.Poser3DAutoposeLite.refresh();
            const before = window.__autoposeState(item, ['Hips']);
            window.__autoposeSolve('Spine2', [0.12, 0, 0]);
            const after = window.__autoposeState(item, ['Hips']);
            const hipsDelta = before.Hips.map((value, index) => value - after.Hips[index]);
            const hidden = {
                supported: window.Poser3DAutoposeLite.supported(item),
                panelHidden: document.getElementById('autopose-section').hidden,
                overlayVisible: window.Poser3DAutoposeLite.getOverlayGroup()?.visible === true,
                hipsShift: Math.hypot(...hipsDelta)
            };
            item.root.visible = true;
            window.SkeletonRig.resetAll();
            window.Poser3DAutoposeLite.refresh();
            return hidden;
        }""")
        assert hidden_state["supported"] is False, hidden_state
        assert hidden_state["panelHidden"] is True, hidden_state
        assert hidden_state["overlayVisible"] is False, hidden_state
        assert hidden_state["hipsShift"] < 1e-9, hidden_state

        # Locked characters opt out of the interaction layer, while measurement/display stay read-only.
        page.evaluate("() => window.Poser3DObjects.setLocked(builtInCharacters()[0], true)")
        page.wait_for_timeout(50)
        disabled = page.evaluate("""() => ({
            enable: document.getElementById('autopose-enable').disabled,
            plant: document.getElementById('autopose-plant-feet').disabled,
            overlay: document.getElementById('autopose-overlay-toggle').disabled,
            slider: document.getElementById('autopose-follow-slider').disabled
        })""")
        assert all(disabled.values()), disabled
        page.evaluate("() => window.SkeletonRig.resetAll()")
        locked_before = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot'])")
        page.evaluate("() => window.__autoposeSolve('Hips', [0, -0.15, 0])")
        locked_after = page.evaluate("() => window.__autoposeState(builtInCharacters()[0], ['Hips','LeftFoot','RightFoot'])")
        # The direct hips move still happens, but autopose's planted-foot correction must not engage.
        assert distance(locked_before["Hips"], locked_after["Hips"]) > 0.08, {"before": locked_before, "after": locked_after}
        assert distance(locked_before["LeftFoot"], locked_after["LeftFoot"]) > 0.04, {"before": locked_before, "after": locked_after}
        page.evaluate("() => window.Poser3DObjects.setLocked(builtInCharacters()[0], false)")

        assert not errors, errors
        browser.close()

    print("PASS test_autopose_lite.py")


if __name__ == "__main__":
    main()
