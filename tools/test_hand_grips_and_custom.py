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
        page.goto(base_url + "/poser3d_ui/index.html", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        hand_check = page.evaluate("""() => {
            const presets = window.Poser3DPosePresets;
            const names = Object.keys(presets.HAND_PRESETS);
            const categories = presets.HAND_PRESET_CATEGORIES;
            const catNames = Object.values(categories).flat();
            const missingFromPresets = catNames.filter((n) => !presets.HAND_PRESETS[n]);
            const appliedGrip = window.SkeletonRig.applyHandPreset("Pencil Grip", "right");
            const appliedHandle = window.SkeletonRig.applyHandPreset("Handle Grip", "left");
            return {
                count: names.length,
                categoryKeys: Object.keys(categories),
                missingFromPresets,
                appliedGrip,
                appliedHandle,
                hasOriginalFive: ["Open", "Relaxed", "Fist", "Point", "Thumbs Up"].every((n) => !!presets.HAND_PRESETS[n]),
                hasGrips: ["Grip", "Handle Grip", "Ball Grip", "Pencil Grip", "Phone Grip", "Pinch"].every((n) => !!presets.HAND_PRESETS[n])
            };
        }""")
        assert hand_check["count"] >= 20, hand_check
        assert hand_check["categoryKeys"] == ["Basics", "Gestures", "Object Grips"], hand_check
        assert hand_check["missingFromPresets"] == [], hand_check
        assert hand_check["hasOriginalFive"] is True, hand_check
        assert hand_check["hasGrips"] is True, hand_check
        assert hand_check["appliedGrip"] is True, hand_check
        assert hand_check["appliedHandle"] is True, hand_check

        custom_check = page.evaluate("""() => {
            localStorage.removeItem("poser3d_custom_hands_v1");
            const presets = window.Poser3DPosePresets;
            const sample = {
                defaultCurl: [40, 50, 30],
                naturalize: 0.15,
                spread: { index: 4, middle: 0, ring: -4, pinky: -8 },
                thumbCurl: [[15, 10, 12], [8, 4, 10], [4, 2, 8]]
            };
            const saved = presets.saveCustomHand("Sword Grip", sample);
            const listed = presets.listCustomHands();
            const exported = presets.exportHandJSON("Sword Grip", "right", listed["Sword Grip"]);
            const parsed = presets.parseHandJSON(JSON.stringify(exported));
            const badSchema = presets.parseHandJSON({ schema: "wrong/v1", preset: sample });
            const deleted = presets.deleteCustomHand("Sword Grip");
            const afterDelete = presets.listCustomHands();
            return { saved, listed, exported, parsed, badSchema, deleted, afterDelete };
        }""")
        assert custom_check["saved"]["ok"] is True, custom_check
        assert "Sword Grip" in custom_check["listed"], custom_check
        assert custom_check["exported"]["schema"] == "poser3d-hand/v1", custom_check
        assert custom_check["exported"]["side"] == "right", custom_check
        assert custom_check["parsed"]["ok"] is True, custom_check
        assert custom_check["parsed"]["name"] == "Sword Grip", custom_check
        assert custom_check["parsed"]["preset"]["defaultCurl"] == [40, 50, 30], custom_check
        assert custom_check["badSchema"]["ok"] is False, custom_check
        assert custom_check["deleted"] is True, custom_check
        assert "Sword Grip" not in custom_check["afterDelete"], custom_check

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_hand_grips_and_custom OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
