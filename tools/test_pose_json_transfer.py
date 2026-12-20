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
        page.goto(base_url + "/poser3d_ui/index.html?pose-json-transfer=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        # Apply Walking pose and export JSON
        exported = page.evaluate("""() => {
            window.SkeletonRig.applyBuiltinPose('Walking');
            const payload = window.SkeletonRig.exportCurrentPoseJSON('WalkTest');
            const metaBeforeReset = window.SkeletonRig.getPoseMetadata();
            return { payload, metaBeforeReset };
        }""")
        assert exported["payload"]["schema"] == "poser3d-pose/v1", exported["payload"]
        assert exported["payload"]["name"] == "WalkTest", exported["payload"]

        # Reset to neutral, then import exported JSON back
        roundtrip = page.evaluate("""(payload) => {
            window.SkeletonRig.resetAll();
            const neutral = window.SkeletonRig.getPoseMetadata();
            const imported = window.SkeletonRig.importPoseJSON(payload, { saveAs: 'ImportedWalk' });
            const restored = window.SkeletonRig.getPoseMetadata();
            const library = window.SkeletonRig.exportPoseLibraryJSON();
            return { neutral, imported, restored, library };
        }""", exported["payload"])
        assert roundtrip["imported"]["ok"] is True, roundtrip["imported"]
        assert roundtrip["imported"]["kind"] == "pose", roundtrip["imported"]
        assert roundtrip["restored"]["bones"] == exported["metaBeforeReset"]["bones"], "Restored pose bones should match exported pose"
        assert roundtrip["neutral"]["bones"] != roundtrip["restored"]["bones"], "Neutral pose should differ from Walking"
        assert roundtrip["library"]["schema"] == "poser3d-pose-library/v1", roundtrip["library"]
        assert "ImportedWalk" in roundtrip["library"]["poses"], roundtrip["library"]

        # Invalid schema rejection + lock rejection
        checks = page.evaluate("""(payload) => {
            const badJson = window.SkeletonRig.importPoseJSON('{not valid');
            const badSchema = window.SkeletonRig.importPoseJSON({ schema: 'wrong/v0', bones: {} });
            setObjectLocked(builtInCharacters()[0], true);
            const lockedImport = window.SkeletonRig.importPoseJSON(payload);
            setObjectLocked(builtInCharacters()[0], false);
            return { badJson, badSchema, lockedImport };
        }""", exported["payload"])
        assert checks["badJson"]["ok"] is False and checks["badJson"]["reason"] == "invalid-json", checks
        assert checks["badSchema"]["ok"] is False and checks["badSchema"]["reason"] == "unsupported-schema", checks
        assert checks["lockedImport"]["ok"] is False and checks["lockedImport"]["reason"] == "object-locked", checks

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_pose_json_transfer OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
