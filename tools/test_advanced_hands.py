import argparse
import sys

from playwright.sync_api import sync_playwright


SAMPLE_JS = """() => {
    const item = builtInCharacters()[0];
    const rig = item.humanoidRig;
    const bones = {};
    item.root.traverse((child) => { if (child.isBone) bones[child.name] = child; });
    function world(name) {
        const bone = bones[name];
        return bone ? bone.getWorldPosition(new THREE.Vector3()).toArray() : null;
    }
    function angleFromRest(name) {
        const bone = bones[name];
        if (!bone || !rig) return null;
        const rest = rig.restPoseByUuid[bone.uuid];
        if (!rest) return null;
        const delta = rest.localQuaternion.clone().invert().multiply(bone.quaternion).normalize();
        return 2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180 / Math.PI;
    }
    return {
        positions: {
            leftIndex3: world('lefthandindex3'),
            leftMiddle3: world('lefthandmiddle3'),
            leftRing3: world('lefthandring3'),
            leftPinky3: world('lefthandpinky3'),
            leftThumb3: world('lefthandthumb3'),
            rightIndex3: world('righthandindex3'),
            rightMiddle3: world('righthandmiddle3')
        },
        angles: {
            leftIndex1: angleFromRest('lefthandindex1'),
            leftMiddle1: angleFromRest('lefthandmiddle1'),
            leftRing1: angleFromRest('lefthandring1'),
            leftPinky1: angleFromRest('lefthandpinky1'),
            rightIndex1: angleFromRest('righthandindex1'),
            rightMiddle1: angleFromRest('righthandmiddle1')
        }
    };
}"""




ZERO_HAND_STATE = {
    "curl": {"thumb": 0, "index": 0, "middle": 0, "ring": 0, "pinky": 0},
    "spread": {"thumb": 0, "index": 0, "middle": 0, "ring": 0, "pinky": 0},
}

def distance(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5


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
        page.goto(base_url + "/poser3d_ui/index.html?advanced-hands=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        api = page.evaluate("""() => ({
            controller: Boolean(window.Poser3DHandRigController),
            apply: typeof window.SkeletonRig.applyAdvancedHandState === 'function',
            get: typeof window.SkeletonRig.getAdvancedHandState === 'function',
            ui: Boolean(document.getElementById('hand-state-palm'))
        })""")
        assert api == {"controller": True, "apply": True, "get": True, "ui": True}, api

        rest = page.evaluate(SAMPLE_JS)
        open_result = page.evaluate("""() => window.SkeletonRig.applyAdvancedHandState('left', { palmSpread: 1 })""")
        assert open_result["ok"] is True, open_result
        opened = page.evaluate(SAMPLE_JS)
        # Positive palmSpread is weighted across the palm rays: pinky fans most,
        # then ring, then index, while middle stays nearly stationary.
        assert opened["angles"]["leftPinky1"] > opened["angles"]["leftRing1"] + 2.0, {"rest": rest, "opened": opened}
        assert opened["angles"]["leftRing1"] > opened["angles"]["leftMiddle1"] + 2.0, opened
        assert opened["angles"]["rightIndex1"] < 0.5, opened

        reset_open = page.evaluate("""() => window.SkeletonRig.applyAdvancedHandState('left', {
            palmSpread: 0,
            curl: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 },
            spread: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 }
        })""")
        assert reset_open["ok"] is True, reset_open
        neutral = page.evaluate(SAMPLE_JS)
        assert abs(neutral["angles"]["leftIndex1"]) < 0.5, neutral

        pure_direct_result = page.evaluate("""(zeroState) => {
            const state = JSON.parse(JSON.stringify(zeroState));
            state.palmSpread = 0;
            state.curl = { thumb: 0.48, index: 0.62, middle: 0.62, ring: 0.62, pinky: 0.62 };
            return window.Poser3DHandRigController.applyHandPoseWithPalmSpread(
                builtInCharacters()[0].humanoidRig,
                'left',
                state
            );
        }""", ZERO_HAND_STATE)
        assert pure_direct_result["ok"] is True, pure_direct_result
        pure_curl = page.evaluate(SAMPLE_JS)

        cup_direct_result = page.evaluate("""(zeroState) => {
            const state = JSON.parse(JSON.stringify(zeroState));
            state.palmSpread = -1;
            return window.Poser3DHandRigController.applyHandPoseWithPalmSpread(
                builtInCharacters()[0].humanoidRig,
                'left',
                state
            );
        }""", ZERO_HAND_STATE)
        assert cup_direct_result["ok"] is True, cup_direct_result
        cupped_absolute = page.evaluate(SAMPLE_JS)
        # The absolute hand-state controller reaches the same effective curl as
        # the pure-curl control above, then adds weighted cupping. The cupped
        # hand is narrower than a mechanically curled hand.
        pure_width = distance(pure_curl["positions"]["leftIndex3"], pure_curl["positions"]["leftPinky3"])
        cupped_width = distance(cupped_absolute["positions"]["leftIndex3"], cupped_absolute["positions"]["leftPinky3"])
        assert cupped_width < pure_width * 0.9, {
            "pure_width": pure_width, "cupped_width": cupped_width,
            "pure": pure_curl, "cupped": cupped_absolute
        }
        assert cupped_absolute["angles"]["leftPinky1"] > cupped_absolute["angles"]["leftRing1"] + 2.0, cupped_absolute
        assert cupped_absolute["angles"]["leftRing1"] > cupped_absolute["angles"]["leftMiddle1"] + 0.5, cupped_absolute

        restore_rest = page.evaluate("""(zeroState) => {
            const state = JSON.parse(JSON.stringify(zeroState));
            state.palmSpread = 0;
            return window.SkeletonRig.applyAdvancedHandState('left', state);
        }""", ZERO_HAND_STATE)
        assert restore_rest["ok"] is True, restore_rest

        # Palm-only control is incremental: it preserves an authored preset as
        # its baseline, adds weighted cupping, and exactly restores that preset
        # when the palm control returns to zero.
        assert page.evaluate("""() => window.SkeletonRig.applyHandPreset('Fist', 'left')""") is True
        fist = page.evaluate(SAMPLE_JS)
        incremental_cup = page.evaluate("""() => window.SkeletonRig.applyAdvancedHandState('left', { palmSpread: -1 })""")
        assert incremental_cup["ok"] is True, incremental_cup
        cupped_incremental = page.evaluate(SAMPLE_JS)
        assert cupped_incremental["angles"]["leftMiddle1"] > 25.0, {
            "fist": fist, "cupped": cupped_incremental
        }
        assert cupped_incremental["angles"]["leftPinky1"] > cupped_incremental["angles"]["leftIndex1"] + 2.0, cupped_incremental
        assert cupped_incremental["angles"]["rightMiddle1"] < 0.5, cupped_incremental
        incremental_reset = page.evaluate("""() => window.SkeletonRig.applyAdvancedHandState('left', { palmSpread: 0 })""")
        assert incremental_reset["ok"] is True, incremental_reset
        restored_fist = page.evaluate(SAMPLE_JS)
        assert distance(restored_fist["positions"]["leftMiddle3"], fist["positions"]["leftMiddle3"]) < 1e-7, {
            "fist": fist, "restored": restored_fist
        }

        state = page.evaluate("""() => window.SkeletonRig.getAdvancedHandState('left')""")
        assert state["palmSpread"] == 0, state

        page.evaluate("""() => window.SkeletonRig.resetAll()""")
        spread_result = page.evaluate("""() => window.SkeletonRig.applyAdvancedHandState('both', {
            palmSpread: 0,
            curl: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 },
            spread: { thumb: 0, index: 1, middle: 0, ring: 0, pinky: 0 }
        })""")
        assert spread_result["ok"] is True, spread_result
        spread = page.evaluate(SAMPLE_JS)
        assert spread["angles"]["leftIndex1"] > 15.0, spread
        assert spread["angles"]["leftMiddle1"] < 0.5, spread
        assert spread["angles"]["rightIndex1"] > 15.0, spread
        assert spread["angles"]["rightMiddle1"] < 0.5, spread

        ui_result = page.evaluate("""() => {
            const palm = document.getElementById('hand-state-palm');
            palm.value = '-100';
            palm.dispatchEvent(new Event('input', { bubbles: true }));
            return window.SkeletonRig.getAdvancedHandState('left').palmSpread;
        }""")
        assert ui_result == -1, ui_result

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_advanced_hands OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
