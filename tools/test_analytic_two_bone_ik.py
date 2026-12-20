#!/usr/bin/env python3
"""Browser integration regression for deterministic two-bone IK."""
import argparse
import json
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
        page.on("console", lambda msg: result["console_errors"].append(msg.text) if msg.type == "error" and "cloud.comfy.org" not in msg.text and "api.comfy.org" not in msg.text and "Sentry" not in msg.text else None)
        page.goto(args.base_url + "/poser3d_ui/index.html?analytic-ik=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close")
        page.wait_for_function("window.SkeletonRig && window.SkeletonRig.getPoseMetadata().bones.length > 40", timeout=30000)
        page.evaluate("window.SkeletonRig.setIKEnabled(true)")
        page.wait_for_timeout(200)

        result["surface"] = page.evaluate("""() => ({
            solveIKTarget: typeof window.SkeletonRig.solveIKTarget,
            ikEnabled: window.SkeletonRig.isIKEnabled?.() ?? null
        })""")
        assert result["surface"]["solveIKTarget"] == "function", result["surface"]

        result["arm"] = page.evaluate("""() => {
            const bones = [];
            builtInCharacters()[0].root.traverse(c => { if (c.isBone) bones.push(c); });
            const hand = bones.find(b => /^hand_l$/i.test(b.name));
            const lower = hand.parent;
            const upper = lower.parent;
            const before = {
                upper: upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3())),
                lower: lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3()))
            };
            const upperPos = upper.getWorldPosition(new THREE.Vector3());
            const target = upperPos.clone().add(new THREE.Vector3(0.22, -0.05, 0.16));
            const solved = window.SkeletonRig.solveIKTarget('lefthand', target.toArray());
            const end = hand.getWorldPosition(new THREE.Vector3());
            const after = {
                upper: upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3())),
                lower: lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3()))
            };
            return {
                before, after, solved,
                error: end.distanceTo(target),
                upperDelta: Math.abs(after.upper - before.upper),
                lowerDelta: Math.abs(after.lower - before.lower)
            };
        }""")
        assert result["arm"]["solved"]["ok"] is True, result["arm"]
        assert result["arm"]["error"] < 0.006, result["arm"]
        assert result["arm"]["upperDelta"] < 0.001, result["arm"]
        assert result["arm"]["lowerDelta"] < 0.001, result["arm"]
        assert result["arm"]["solved"]["method"] == "analytic", result["arm"]

        result["overreach"] = page.evaluate("""() => {
            const bones = [];
            builtInCharacters()[0].root.traverse(c => { if (c.isBone) bones.push(c); });
            const hand = bones.find(b => /^hand_r$/i.test(b.name));
            const lower = hand.parent;
            const upper = lower.parent;
            const upperPos = upper.getWorldPosition(new THREE.Vector3());
            const target = upperPos.clone().add(new THREE.Vector3(4, 0, 0));
            const solved = window.SkeletonRig.solveIKTarget('righthand', target.toArray());
            const end = hand.getWorldPosition(new THREE.Vector3());
            const reachVector = end.clone().sub(upperPos);
            return { solved, reach: reachVector.length(), xRatio: reachVector.x / reachVector.length() };
        }""")
        assert result["overreach"]["solved"]["ok"] is True, result["overreach"]
        assert result["overreach"]["solved"]["method"] == "analytic", result["overreach"]
        assert result["overreach"]["xRatio"] > 0.995, result["overreach"]
        assert result["overreach"]["reach"] < 1.2, result["overreach"]


        result["manual_map"] = page.evaluate("""() => {
            const mk = (name, x, y, z, parent) => {
                const bone = new THREE.Bone();
                bone.name = name;
                bone.position.set(x, y, z);
                if (parent) parent.add(bone);
                return bone;
            };
            const root = new THREE.Group();
            root.name = 'ik-manual-map-fixture';
            root.position.set(1.8, 0, 0);
            const hips = mk('RootPelvisX', 0, 1, 0, null);
            const chest = mk('TorsoUpperX', 0, 0.45, 0, hips);
            const upper = mk('ArmUpperLeftX', -0.18, 0.03, 0, chest);
            const lower = mk('ArmLowerLeftX', -0.25, 0, 0, upper);
            const hand = mk('HandTipLeftX', -0.23, 0, 0, lower);
            root.add(hips);
            root.updateMatrixWorld(true);
            scene.add(root);
            const item = { id: 'ik-manual-map-fixture', name: 'ik manual map fixture', root, boneMap: {
                hips: 'RootPelvisX', left_shoulder: 'ArmUpperLeftX', left_elbow: 'ArmLowerLeftX', left_wrist: 'HandTipLeftX'
            }};
            sceneRegistry.push(item);
            const upperPos = upper.getWorldPosition(new THREE.Vector3());
            const target = upperPos.clone().add(new THREE.Vector3(-0.18, 0.2, 0.1));
            const before = {
                upper: upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3())),
                lower: lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3()))
            };
            const solved = window.SkeletonRig.solveIKTarget('lefthand', target.toArray(), { itemId: item.id });
            const end = hand.getWorldPosition(new THREE.Vector3());
            return {
                solved,
                error: end.distanceTo(target),
                upperDelta: Math.abs(upper.getWorldPosition(new THREE.Vector3()).distanceTo(lower.getWorldPosition(new THREE.Vector3())) - before.upper),
                lowerDelta: Math.abs(lower.getWorldPosition(new THREE.Vector3()).distanceTo(hand.getWorldPosition(new THREE.Vector3())) - before.lower)
            };
        }""")
        assert result["manual_map"]["solved"]["ok"] is True, result["manual_map"]
        assert result["manual_map"]["solved"]["method"] == "analytic", result["manual_map"]
        assert result["manual_map"]["error"] < 0.006, result["manual_map"]
        assert result["manual_map"]["upperDelta"] < 0.001, result["manual_map"]
        assert result["manual_map"]["lowerDelta"] < 0.001, result["manual_map"]

        result["locked"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            item.locked = true;
            const bones = [];
            item.root.traverse(c => { if (c.isBone) bones.push(c); });
            const hand = bones.find(b => /^hand_l$/i.test(b.name));
            const before = hand.getWorldPosition(new THREE.Vector3());
            const upperPos = hand.parent.parent.getWorldPosition(new THREE.Vector3());
            const target = upperPos.clone().add(new THREE.Vector3(0.3, 0.2, 0.2));
            const solved = window.SkeletonRig.solveIKTarget('lefthand', target.toArray());
            const after = hand.getWorldPosition(new THREE.Vector3());
            item.locked = false;
            return { solved, moved: before.distanceTo(after) };
        }""")
        assert result["locked"]["solved"]["ok"] is False, result["locked"]
        assert result["locked"]["solved"]["reason"] == "object-locked", result["locked"]
        assert result["locked"]["moved"] < 1e-8, result["locked"]

        browser.close()
    print(json.dumps(result, indent=2))
    assert not result["console_errors"], result["console_errors"]
    return 0


if __name__ == "__main__":
    sys.exit(main())
