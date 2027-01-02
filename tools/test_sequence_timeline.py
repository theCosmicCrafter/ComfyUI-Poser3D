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
        page = browser.new_page(viewport={"width": 1000, "height": 760})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?sequence-timeline=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && window.Poser3DSequenceTimeline", timeout=15000)

        result = page.evaluate("""() => {
            const api = window.Poser3DSequenceTimeline;
            api.setConfig({ frameCount: 6, fps: 12, sourceMode: 'keyframes', easing: 'linear', animateCamera: true, groundFeet: true });
            const presetKeys = api.applyMotionPreset('wave_loop', { loops: 1 });
            const cameraApplied = api.applyCameraPreset('orbit_right');
            api.seekFrame(2);
            const keyAtTwo = api.getKeyframes().find((key) => key.frame === 2);
            const extra = api.addKeyframe(1, 'manual checkpoint');
            const beforeSerialize = api.getState();
            const saved = api.serializeState();
            api.clearKeyframes();
            const cleared = api.getKeyframes().length;
            const restored = api.restoreState(saved);
            const restoredKeys = api.getKeyframes();
            const restoredState = api.getState();
            const manualRestored = restoredKeys.find((key) => key.frame === 1 && key.label === 'manual checkpoint');
            api.seekFrame(1);
            const seeked = api.getState().currentFrame;
            const removed = api.removeKeyframe(1);
            const afterRemove = api.getKeyframes().some((key) => key.frame === 1);
            return {
                presetCount: presetKeys.length,
                cameraApplied,
                keyAtTwo: Boolean(keyAtTwo),
                extraFrame: extra.frame,
                beforeSerialize,
                schema: saved.schema,
                savedCount: saved.keyframes.length,
                cleared,
                restored,
                restoredCount: restoredKeys.length,
                manualRestored: Boolean(manualRestored),
                restoredState,
                seeked,
                removed,
                afterRemove
            };
        }""")

        assert result["presetCount"] >= 4, result
        assert result["cameraApplied"] is True, result
        assert result["keyAtTwo"] is True, result
        assert result["extraFrame"] == 1, result
        assert result["schema"] == "poser3d-timeline/v1", result
        assert result["savedCount"] == result["beforeSerialize"]["keyframeCount"], result
        assert result["cleared"] == 0, result
        assert result["restored"] is True and result["restoredCount"] == result["savedCount"], result
        assert result["manualRestored"] is True, result
        assert result["restoredState"]["frameCount"] == 6 and result["restoredState"]["fps"] == 12, result
        assert result["restoredState"]["sourceMode"] == "keyframes" and result["restoredState"]["animateCamera"] is True, result
        assert result["seeked"] == 1, result
        assert result["removed"] is True and result["afterRemove"] is False, result
        browser.close()

    assert not errors, errors
    print("test_sequence_timeline OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
