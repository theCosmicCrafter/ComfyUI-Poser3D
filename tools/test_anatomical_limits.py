#!/usr/bin/env python3
"""Browser integration regression for opt-in anatomical joint limits."""
import argparse
import json
import math
import sys

from playwright.sync_api import sync_playwright


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    result = {"console_errors": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on(
            "console",
            lambda msg: result["console_errors"].append(msg.text)
            if msg.type == "error"
            and "cloud.comfy.org" not in msg.text
            and "api.comfy.org" not in msg.text
            and "Sentry" not in msg.text
            else None,
        )
        page.on("pageerror", lambda e: result["console_errors"].append(str(e)))
        page.goto(args.base_url + "/poser3d_ui/index.html?anatomical-limits=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close")
        page.wait_for_function("window.SkeletonRig && window.SkeletonRig.getPoseMetadata().bones.length > 40", timeout=30000)

        result["surface"] = page.evaluate("""() => ({
            toggle: document.getElementById('anatomical-limits-toggle') !== null,
            api: typeof window.SkeletonRig.setAnatomicalLimitsEnabled,
            initiallyEnabled: window.SkeletonRig.isAnatomicalLimitsEnabled()
        })""")
        assert result["surface"]["toggle"] is True, result["surface"]
        assert result["surface"]["api"] == "function", result["surface"]
        assert result["surface"]["initiallyEnabled"] is False, result["surface"]

        result["ui_listener"] = page.evaluate("""() => {
            const input = document.getElementById('anatomical-limits-toggle');
            input.click();
            const enabled = window.SkeletonRig.isAnatomicalLimitsEnabled();
            input.click();
            return { enabled, disabled: !window.SkeletonRig.isAnatomicalLimitsEnabled() };
        }""")
        assert result["ui_listener"]["enabled"] is True, result["ui_listener"]
        assert result["ui_listener"]["disabled"] is True, result["ui_listener"]

        result["rest_stable"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.SkeletonRig.resetAll();
            const before = {};
            item.root.traverse((bone) => { if (bone.isBone) before[bone.name] = bone.quaternion.toArray(); });
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            item.root.updateMatrixWorld(true);
            let maxDelta = 0;
            item.root.traverse((bone) => {
                if (!bone.isBone) return;
                maxDelta = Math.max(maxDelta, ...bone.quaternion.toArray().map((value, index) => Math.abs(value - before[bone.name][index])));
            });
            const hits = window.SkeletonRig.getAnatomicalLimitHitBoneNames();
            const checkedWhenEnabled = document.getElementById('anatomical-limits-toggle').checked;
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            return { maxDelta, hits, checkedWhenEnabled, checkedWhenDisabled: document.getElementById('anatomical-limits-toggle').checked };
        }""")
        assert result["rest_stable"]["maxDelta"] < 1e-8, result["rest_stable"]
        assert result["rest_stable"]["hits"] == [], result["rest_stable"]
        assert result["rest_stable"]["checkedWhenEnabled"] is True, result["rest_stable"]
        assert result["rest_stable"]["checkedWhenDisabled"] is False, result["rest_stable"]

        result["hinge_clamp"] = page.evaluate("""() => {
            const rig = builtInCharacters()[0].humanoidRig;
            const adapter = rig.adapter;
            const bone = rig.getBone('LeftForeArm');
            window.SkeletonRig.resetAll();
            const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
            const hyperextended = base.clone().multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(1, 0, 0),
                THREE.MathUtils.degToRad(-30)
            ));
            adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', bone, hyperextended);
            bone.updateMatrixWorld(true);
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            window.SkeletonRig.updateFrame();
            const clampedCanonical = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
            const delta = base.clone().invert().multiply(clampedCanonical).normalize();
            const angleFromRest = 2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180 / Math.PI;
            let jointColor = null;
            scene.traverse((object) => {
                if (object.name === '__joint_forearm_l') jointColor = object.material.color.getHex();
            });
            const output = {
                angleFromRest,
                hitNames: window.SkeletonRig.getAnatomicalLimitHitBoneNames(),
                atLimit: adapter.isSlotAtCanonicalLimit('LeftForeArm', bone),
                jointColor,
                enabled: window.SkeletonRig.isAnatomicalLimitsEnabled()
            };
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            return output;
        }""")
        assert 5.0 < result["hinge_clamp"]["angleFromRest"] < 7.0, result["hinge_clamp"]
        assert "forearm_l" in result["hinge_clamp"]["hitNames"], result["hinge_clamp"]
        assert result["hinge_clamp"]["atLimit"] is True, result["hinge_clamp"]
        assert result["hinge_clamp"]["jointColor"] == 0xFF3355, result["hinge_clamp"]

        result["abduction_sign"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            function probe(slot, endSlot, angleDeg) {
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const bone = rig.getBone(slot);
                const end = rig.getBone(endSlot);
                const start = end.getWorldPosition(new THREE.Vector3());
                const base = adapter.getCanonicalWorldQuaternion(slot, bone, new THREE.Quaternion());
                adapter.setBoneFromCanonicalWorldQuaternion(slot, bone, base.multiply(new THREE.Quaternion().setFromAxisAngle(
                    new THREE.Vector3(0, 0, 1),
                    THREE.MathUtils.degToRad(angleDeg)
                )));
                item.root.updateMatrixWorld(true);
                const requested = end.getWorldPosition(new THREE.Vector3()).sub(start);
                window.SkeletonRig.setAnatomicalLimitsEnabled(true);
                item.root.updateMatrixWorld(true);
                const clamped = end.getWorldPosition(new THREE.Vector3()).sub(start);
                const output = {
                    requestedX: requested.x,
                    clampedX: clamped.x,
                    hits: window.SkeletonRig.getAnatomicalLimitHitBoneNames(),
                    atLimit: adapter.isSlotAtCanonicalLimit(slot, bone)
                };
                window.SkeletonRig.setAnatomicalLimitsEnabled(false);
                window.SkeletonRig.resetAll();
                return output;
            }
            return {
                leftOutward: probe('LeftUpLeg', 'LeftFoot', 70),
                rightOutward: probe('RightUpLeg', 'RightFoot', -70),
                leftInward: probe('LeftUpLeg', 'LeftFoot', -70)
            };
        }""")
        assert result["abduction_sign"]["leftOutward"]["hits"] == [], result["abduction_sign"]
        assert result["abduction_sign"]["rightOutward"]["hits"] == [], result["abduction_sign"]
        assert abs(result["abduction_sign"]["leftOutward"]["clampedX"] - result["abduction_sign"]["leftOutward"]["requestedX"]) < 1e-6, result["abduction_sign"]
        assert abs(result["abduction_sign"]["rightOutward"]["clampedX"] - result["abduction_sign"]["rightOutward"]["requestedX"]) < 1e-6, result["abduction_sign"]
        assert "thigh_l" in result["abduction_sign"]["leftInward"]["hits"], result["abduction_sign"]
        assert abs(result["abduction_sign"]["leftInward"]["clampedX"]) < abs(result["abduction_sign"]["leftInward"]["requestedX"]) * 0.9, result["abduction_sign"]

        result["locked_character"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            const bone = rig.getBone('LeftForeArm');
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
            adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', bone, base.multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(1, 0, 0),
                THREE.MathUtils.degToRad(-30)
            )));
            item.root.updateMatrixWorld(true);
            const requested = bone.quaternion.toArray();
            setObjectLocked(item, true, { announce: false });
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            item.root.updateMatrixWorld(true);
            const locked = bone.quaternion.toArray();
            const lockedHits = window.SkeletonRig.getAnatomicalLimitHitBoneNames();
            const lockedDelta = locked.reduce((sum, value, index) => sum + Math.abs(value - requested[index]), 0);
            setObjectLocked(item, false, { announce: false });
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            item.root.updateMatrixWorld(true);
            const unlockedHits = window.SkeletonRig.getAnatomicalLimitHitBoneNames();
            const output = { lockedDelta, lockedHits, unlockedHits };
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert result["locked_character"]["lockedDelta"] < 1e-8, result["locked_character"]
        assert result["locked_character"]["lockedHits"] == [], result["locked_character"]
        assert "forearm_l" in result["locked_character"]["unlockedHits"], result["locked_character"]

        result["limited_dynamic_fallback"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            const hand = rig.getBone('LeftHand');
            const forearm = rig.getBone('LeftForeArm');
            window.SkeletonRig.resetAll();
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            item.root.updateMatrixWorld(true);
            const target = hand.getWorldPosition(new THREE.Vector3());
            const originalSolve = window.Poser3DIKHardening.solveTwoBoneIK;
            window.Poser3DIKHardening.solveTwoBoneIK = function (...args) {
                const solved = originalSolve.apply(this, args);
                const canonical = adapter.getCanonicalWorldQuaternion('LeftForeArm', forearm, new THREE.Quaternion());
                adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', forearm, canonical.multiply(new THREE.Quaternion().setFromAxisAngle(
                    new THREE.Vector3(1, 0, 0),
                    THREE.MathUtils.degToRad(-30)
                )));
                adapter.clampSlotInCanonicalFrame('LeftForeArm', forearm);
                return solved;
            };
            let solved;
            try {
                solved = window.SkeletonRig.solveDynamicIK(hand, target, 2, 8);
            } finally {
                window.Poser3DIKHardening.solveTwoBoneIK = originalSolve;
            }
            item.root.updateMatrixWorld(true);
            const output = {
                method: solved.method,
                error: solved.error,
                atLimit: adapter.isSlotAtCanonicalLimit('LeftForeArm', forearm),
                hits: window.SkeletonRig.getAnatomicalLimitHitBoneNames()
            };
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert result["limited_dynamic_fallback"]["method"] == "analytic", result["limited_dynamic_fallback"]
        assert result["limited_dynamic_fallback"]["atLimit"] is True, result["limited_dynamic_fallback"]

        result["zero_length_fallback"] = page.evaluate("""() => {
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            const root = new THREE.Group();
            const upper = new THREE.Bone();
            upper.name = 'zeroUpper';
            upper.position.set(0, 1, 0);
            const lower = new THREE.Bone();
            lower.name = 'zeroLower';
            lower.position.set(0.4, 0, 0);
            const hand = new THREE.Bone();
            hand.name = 'zeroHand';
            hand.position.set(0, 0, 0);
            upper.add(lower);
            lower.add(hand);
            root.add(upper);
            scene.add(root);
            root.updateMatrixWorld(true);
            const before = hand.getWorldPosition(new THREE.Vector3());
            const target = new THREE.Vector3(0, 1.4, 0);
            const solved = window.SkeletonRig.solveDynamicIK(hand, target, 2, 16);
            root.updateMatrixWorld(true);
            const after = hand.getWorldPosition(new THREE.Vector3());
            const settledUpper = upper.quaternion.toArray();
            const settledLower = lower.quaternion.toArray();
            for (let repeat = 0; repeat < 20; repeat += 1) {
                window.SkeletonRig.solveDynamicIK(hand, target, 2, 16);
            }
            root.updateMatrixWorld(true);
            const quaternionDelta = (beforeArray, quaternion) => beforeArray.reduce((sum, value, index) => (
                sum + Math.abs(value - quaternion.toArray()[index])
            ), 0);
            const output = {
                method: solved.method,
                analyticError: solved.analytic_error,
                moved: before.distanceTo(after),
                error: after.distanceTo(target),
                repeatError: hand.getWorldPosition(new THREE.Vector3()).distanceTo(target),
                upperRepeatDelta: quaternionDelta(settledUpper, upper.quaternion),
                lowerRepeatDelta: quaternionDelta(settledLower, lower.quaternion),
                upperQuaternionLength: upper.quaternion.length(),
                lowerQuaternionLength: lower.quaternion.length()
            };
            scene.remove(root);
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            return output;
        }""")
        assert result["zero_length_fallback"]["method"] == "iterative-fallback", result["zero_length_fallback"]
        assert math.isinf(result["zero_length_fallback"]["analyticError"]), result["zero_length_fallback"]
        assert result["zero_length_fallback"]["moved"] > 0.5, result["zero_length_fallback"]
        assert result["zero_length_fallback"]["error"] < 0.001, result["zero_length_fallback"]
        assert result["zero_length_fallback"]["repeatError"] < 0.001, result["zero_length_fallback"]
        assert result["zero_length_fallback"]["upperRepeatDelta"] < 1e-12, result["zero_length_fallback"]
        assert result["zero_length_fallback"]["lowerRepeatDelta"] < 1e-12, result["zero_length_fallback"]
        assert abs(result["zero_length_fallback"]["upperQuaternionLength"] - 1) < 1e-12, result["zero_length_fallback"]
        assert abs(result["zero_length_fallback"]["lowerQuaternionLength"] - 1) < 1e-12, result["zero_length_fallback"]

        result["zero_length_limited_chain"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            const forearm = rig.getBone('LeftForeArm');
            const hand = rig.getBone('LeftHand');
            window.SkeletonRig.resetAll();
            window.SkeletonRig.setAnatomicalLimitsEnabled(true);
            item.root.updateMatrixWorld(true);
            const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', forearm, new THREE.Quaternion());
            adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', forearm, base.multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(1, 0, 0),
                THREE.MathUtils.degToRad(-30)
            )));
            const originalHandPosition = hand.position.clone();
            hand.position.set(0, 0, 0);
            item.root.updateMatrixWorld(true);
            const beforeQuaternion = forearm.quaternion.clone();
            const target = hand.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.06, 0.02));
            const solved = window.SkeletonRig.solveDynamicIK(hand, target, 2, 16);
            item.root.updateMatrixWorld(true);
            const quaternionDelta = Math.abs(forearm.quaternion.x - beforeQuaternion.x)
                + Math.abs(forearm.quaternion.y - beforeQuaternion.y)
                + Math.abs(forearm.quaternion.z - beforeQuaternion.z)
                + Math.abs(forearm.quaternion.w - beforeQuaternion.w);
            const output = {
                method: solved.method,
                quaternionDelta,
                quaternionLength: forearm.quaternion.length(),
                atLimit: adapter.isSlotAtCanonicalLimit('LeftForeArm', forearm),
                hits: window.SkeletonRig.getAnatomicalLimitHitBoneNames()
            };
            hand.position.copy(originalHandPosition);
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert result["zero_length_limited_chain"]["method"] == "iterative-fallback", result["zero_length_limited_chain"]
        assert result["zero_length_limited_chain"]["quaternionDelta"] > 0.05, result["zero_length_limited_chain"]
        assert abs(result["zero_length_limited_chain"]["quaternionLength"] - 1) < 1e-12, result["zero_length_limited_chain"]
        assert result["zero_length_limited_chain"]["atLimit"] is True, result["zero_length_limited_chain"]
        assert "forearm_l" in result["zero_length_limited_chain"]["hits"], result["zero_length_limited_chain"]

        result["ik_effector_clamp"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            const upper = rig.getBone('LeftArm');
            const mid = rig.getBone('LeftForeArm');
            const end = rig.getBone('LeftHand');
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            const baseCanonical = adapter.getCanonicalWorldQuaternion('LeftHand', end, new THREE.Quaternion());
            const requestedCanonical = baseCanonical.clone().multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(1, 0, 0),
                THREE.MathUtils.degToRad(120)
            ));
            adapter.setBoneFromCanonicalWorldQuaternion('LeftHand', end, requestedCanonical);
            item.root.updateMatrixWorld(true);
            const requestedWorld = window.Poser3DHumanoidRig.extractWorldRotationQuat(end, new THREE.Quaternion());
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            const target = end.getWorldPosition(new THREE.Vector3());
            const hitIds = new Set();
            const solved = window.Poser3DIKHardening.solveTwoBoneIK(upper, mid, end, target, null, {
                humanoidRig: rig,
                updateRoot: item.root,
                effectorWorldQuat: requestedWorld,
                anatomicalLimits: true,
                limitHitBones: hitIds
            });
            item.root.updateMatrixWorld(true);
            const actualWorld = window.Poser3DHumanoidRig.extractWorldRotationQuat(end, new THREE.Quaternion());
            const dot = requestedWorld.x * actualWorld.x + requestedWorld.y * actualWorld.y
                + requestedWorld.z * actualWorld.z + requestedWorld.w * actualWorld.w;
            const hitNames = [...hitIds].map((uuid) => {
                let name = uuid;
                item.root.traverse((object) => { if (object.uuid === uuid) name = object.name; });
                return name;
            });
            const output = {
                ok: solved.ok,
                canonical: solved.canonical,
                positionError: end.getWorldPosition(new THREE.Vector3()).distanceTo(target),
                requestedVsActualDeg: 2 * Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI,
                hitNames,
                atLimit: adapter.isSlotAtCanonicalLimit('LeftHand', end)
            };
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert result["ik_effector_clamp"]["ok"] is True, result["ik_effector_clamp"]
        assert result["ik_effector_clamp"]["canonical"] is True, result["ik_effector_clamp"]
        assert result["ik_effector_clamp"]["positionError"] < 0.001, result["ik_effector_clamp"]
        assert 35.0 < result["ik_effector_clamp"]["requestedVsActualDeg"] < 45.0, result["ik_effector_clamp"]
        assert "hand_l" in result["ik_effector_clamp"]["hitNames"], result["ik_effector_clamp"]
        assert result["ik_effector_clamp"]["atLimit"] is True, result["ik_effector_clamp"]

        result["toggle_off_allows_pose"] = page.evaluate("""() => {
            const rig = builtInCharacters()[0].humanoidRig;
            const adapter = rig.adapter;
            const bone = rig.getBone('LeftForeArm');
            window.SkeletonRig.resetAll();
            window.SkeletonRig.setAnatomicalLimitsEnabled(false);
            const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
            adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', bone, base.clone().multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(1, 0, 0),
                THREE.MathUtils.degToRad(-30)
            )));
            bone.updateMatrixWorld(true);
            window.SkeletonRig.applyAnatomicalLimits();
            const current = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
            const delta = base.clone().invert().multiply(current).normalize();
            const angleFromRest = 2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180 / Math.PI;
            const hits = window.SkeletonRig.getAnatomicalLimitHitBoneNames();
            window.SkeletonRig.resetAll();
            return { angleFromRest, hits };
        }""")
        assert result["toggle_off_allows_pose"]["angleFromRest"] > 25.0, result["toggle_off_allows_pose"]
        assert result["toggle_off_allows_pose"]["hits"] == [], result["toggle_off_allows_pose"]

        browser.close()
    print(json.dumps(result, indent=2))
    assert not result["console_errors"], result["console_errors"]
    return 0


if __name__ == "__main__":
    sys.exit(main())
