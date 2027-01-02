#!/usr/bin/env python3
"""Browser integration regression for attachments, contacts, and layout aids."""
import argparse
import json
import sys
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    result = {"console_errors": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: result["console_errors"].append(m.text) if m.type == "error" and "cloud.comfy.org" not in m.text and "api.comfy.org" not in m.text and "Sentry" not in m.text else None)
        page.on("pageerror", lambda e: result["console_errors"].append(str(e)))
        page.goto(args.base_url + "/poser3d_ui/index.html?constraints=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close")
        page.wait_for_function("window.SkeletonRig && window.SkeletonRig.getPoseMetadata().bones.length > 40", timeout=30000)

        result["surface"] = page.evaluate("""() => ({
            api: typeof window.Poser3DConstraints,
            objectSelect: document.getElementById('constraint-object-select') !== null,
            boneSelect: document.getElementById('constraint-bone-select') !== null,
            attachButton: document.getElementById('btn-attach-constraint') !== null,
            pinButton: document.getElementById('btn-pin-contact') !== null,
            layoutToggle: document.getElementById('layout-aids-toggle') !== null
        })""")
        assert result["surface"]["api"] == "object", result["surface"]
        assert all(v is True for k, v in result["surface"].items() if k != "api"), result["surface"]

        page.evaluate("""() => {
            document.getElementById('btn-add-primitive')?.closest('details')?.setAttribute('open', '');
        }""")
        page.click("#btn-add-primitive")
        page.wait_for_timeout(250)
        result["setup"] = page.evaluate("""() => {
            const prop = sceneRegistry.find(item => item.primitiveType === 'box');
            const character = builtInCharacters()[0];
            const bones = [];
            character.root.traverse(c => { if (c.isBone) bones.push(c); });
            const hand = bones.find(b => /^hand_l$/i.test(b.name));
            const boneLocalOffset = (bone, position) => {
                bone.updateMatrixWorld(true);
                return bone.worldToLocal(position.clone()).toArray();
            };
            const handPos = hand.getWorldPosition(new THREE.Vector3());
            prop.root.position.copy(handPos).add(new THREE.Vector3(0.12, 0.02, 0.03));
            prop.root.updateMatrixWorld(true);
            return { propId: String(prop.id), hostId: String(character.id), handPos: handPos.toArray(), propPos: prop.root.position.toArray() };
        }""")
        page.evaluate("""() => {
            document.getElementById('constraint-object-select')?.closest('details')?.setAttribute('open', '');
        }""")
        page.select_option("#constraint-object-select", result["setup"]["propId"])
        page.select_option("#constraint-bone-select", "left_hand")
        page.click("#btn-attach-constraint")
        page.wait_for_timeout(100)

        result["attachment"] = page.evaluate("""(setup) => {
            const prop = sceneRegistry.find(item => String(item.id) === setup.propId);
            const character = builtInCharacters()[0];
            const bones = [];
            character.root.traverse(c => { if (c.isBone) bones.push(c); });
            const hand = bones.find(b => /^hand_l$/i.test(b.name));
            const boneLocalOffset = (bone, position) => {
                bone.updateMatrixWorld(true);
                return bone.worldToLocal(position.clone()).toArray();
            };
            const beforeOffset = boneLocalOffset(hand, prop.root.position);
            const upperPos = hand.parent.parent.getWorldPosition(new THREE.Vector3());
            const target = upperPos.clone().add(new THREE.Vector3(0.2, -0.12, 0.14));
            const solved = window.SkeletonRig.solveIKTarget('lefthand', target.toArray(), { itemId: setup.hostId });
            return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
                const newHandPos = hand.getWorldPosition(new THREE.Vector3());
                const afterOffset = boneLocalOffset(hand, prop.root.position);
                resolve({
                    constraints: window.Poser3DConstraints.list(),
                    solved,
                    beforeOffset,
                    afterOffset,
                    handMoved: newHandPos.distanceTo(new THREE.Vector3().fromArray(setup.handPos)),
                    diagnostics: window.Poser3DConstraints.diagnostics()
                });
            })));
        }""", result["setup"])
        assert len(result["attachment"]["constraints"]) == 1, result["attachment"]
        assert result["attachment"]["constraints"][0]["type"] == "attachment", result["attachment"]
        assert result["attachment"]["solved"]["ok"] is True, result["attachment"]
        assert result["attachment"]["handMoved"] > 0.03, result["attachment"]
        assert all(abs(a-b) < 0.035 for a,b in zip(result["attachment"]["beforeOffset"], result["attachment"]["afterOffset"])), result["attachment"]
        assert result["attachment"]["diagnostics"]["attachments"][0]["residual"] < 0.002, result["attachment"]

        result["contact"] = page.evaluate("""() => {
            const character = builtInCharacters()[0];
            const bones = [];
            character.root.traverse(c => { if (c.isBone) bones.push(c); });
            const foot = bones.find(b => /^foot_l$/i.test(b.name));
            const target = foot.getWorldPosition(new THREE.Vector3());
            const pinned = window.Poser3DConstraints.pinContact('left_foot', target.toArray(), { objectId: String(character.id) });
            window.SkeletonRig.applyBuiltinPose('Walking');
            return new Promise(resolve => setTimeout(() => requestAnimationFrame(() => {
                const end = foot.getWorldPosition(new THREE.Vector3());
                resolve({
                    pinned,
                    residual: end.distanceTo(target),
                    diagnostics: window.Poser3DConstraints.diagnostics()
                });
            }), 120));
        }""")
        assert result["contact"]["pinned"]["ok"] is True, result["contact"]
        assert result["contact"]["residual"] < 0.035, result["contact"]
        assert result["contact"]["diagnostics"]["contacts"][0]["residual"] < 0.035, result["contact"]
        assert result["contact"]["diagnostics"]["max_contact_residual"] < 0.035, result["contact"]

        page.check("#layout-aids-toggle")
        page.wait_for_timeout(150)
        result["layout"] = page.evaluate("""() => ({
            visible: window.Poser3DConstraints.layoutAidsVisible(),
            diagnostics: window.Poser3DConstraints.diagnostics(),
            metadata: window.Poser3DSceneMetadata.build('constraints-test').constraints || null
        })""")
        assert result["layout"]["visible"] is True, result["layout"]
        assert len(result["layout"]["diagnostics"]["character_regions"]) >= 1, result["layout"]
        assert result["layout"]["diagnostics"]["character_regions"][0]["size"][1] > 1.0, result["layout"]
        assert result["layout"]["metadata"]["diagnostics"]["max_contact_residual"] < 0.035, result["layout"]

        result["roundtrip"] = page.evaluate("""() => {
            const saved = window.Poser3DSceneMetadata.build('constraints-roundtrip');
            const count = window.Poser3DConstraints.list().length;
            window.Poser3DConstraints.clear({ silent: true });
            window.postMessage({ type: 'poser3d:restore_scene', scene: saved }, '*');
            return { count, savedConstraints: saved.constraints.constraints };
        }""")
        page.wait_for_function("window.Poser3DConstraints.list().length === 2", timeout=10000)
        assert len(result["roundtrip"]["savedConstraints"]) == 2, result["roundtrip"]


        result["undo_and_lock"] = page.evaluate("""() => {
            const prop = sceneRegistry.find(item => item.primitiveType === 'box');
            const lockedCreate = (() => {
                prop.locked = true;
                const attempt = window.Poser3DConstraints.createAttachment(String(prop.id), 'left_hand');
                prop.locked = false;
                return attempt;
            })();
            window.Poser3DHistory.reset();
            window.Poser3DConstraints.pinContact('right_foot', null, { objectId: String(builtInCharacters()[0].id) });
            return new Promise(resolve => setTimeout(() => {
                const beforeUndo = window.Poser3DConstraints.list().length;
                window.Poser3DHistory.undo();
                const afterUndo = window.Poser3DConstraints.list().length;
                window.Poser3DHistory.redo();
                const afterRedo = window.Poser3DConstraints.list().length;
                resolve({ lockedCreate, beforeUndo, afterUndo, afterRedo });
            }, 140));
        }""")
        assert result["undo_and_lock"]["lockedCreate"]["ok"] is False, result["undo_and_lock"]
        assert result["undo_and_lock"]["lockedCreate"]["reason"] == "object-locked", result["undo_and_lock"]
        assert result["undo_and_lock"]["beforeUndo"] == 3, result["undo_and_lock"]
        assert result["undo_and_lock"]["afterUndo"] == 2, result["undo_and_lock"]
        assert result["undo_and_lock"]["afterRedo"] == 3, result["undo_and_lock"]

        browser.close()
    print(json.dumps(result, indent=2))
    assert not result["console_errors"], result["console_errors"]
    return 0


if __name__ == "__main__":
    sys.exit(main())
