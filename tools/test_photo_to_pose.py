import argparse
import base64
import sys
from io import BytesIO

from PIL import Image
from playwright.sync_api import sync_playwright


def make_png_bytes():
    buf = BytesIO()
    Image.new("RGB", (32, 48), (40, 60, 80)).save(buf, format="PNG")
    return buf.getvalue()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    png_b64 = base64.b64encode(make_png_bytes()).decode("ascii")

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?photo-to-pose=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        before = page.evaluate("""() => {
            window.Poser3DHistory.reset();
            return window.SkeletonRig.getPoseMetadata().bones;
        }""")

        res = page.evaluate("""async (b64) => {
            const bin = atob(b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const file = new File([arr], 'sample_pose.png', { type: 'image/png' });
            const applied = await window.Poser3DPhotoPose.matchFromFile(file);
            const handL = new THREE.Vector3();
            const handR = new THREE.Vector3();
            const item = builtInCharacters()[0];
            item?.root?.traverse((o) => {
                if (o.isBone && o.name === 'hand_l') o.getWorldPosition(handL);
                if (o.isBone && o.name === 'hand_r') o.getWorldPosition(handR);
            });
            return {
                applied,
                bones: window.SkeletonRig.getPoseMetadata().bones,
                poseLabel: item?.poseLabel,
                handL: [handL.x, handL.y, handL.z],
                handR: [handR.x, handR.y, handR.z]
            };
        }""", png_b64)
        assert res["applied"]["ok"] is True, res
        assert res["applied"]["applied_limbs"] == 4, res
        assert res["poseLabel"] == "Photo pose (three_quarter_right)", res
        assert res["bones"] != before, "Expected estimated pose to deform mannequin bones"
        assert res["handL"][0] > res["handR"][0], f"Expected hand_l on anatomical left (+X): {res}"
        assert res["handR"][1] > res["handL"][1], f"Expected raised right_wrist (hand_r.y > hand_l.y): {res}"

        # Unusable keypoints should reject without resetting the posed skeleton
        rejected = page.evaluate("""() => {
            const beforeReject = window.SkeletonRig.getPoseMetadata().bones;
            const res = window.Poser3DPhotoPose.applyEstimate({
                found: true,
                facing: 'front',
                yaw_deg: 0,
                keypoints: {}
            });
            const afterReject = window.SkeletonRig.getPoseMetadata().bones;
            return { res, preserved: JSON.stringify(beforeReject) === JSON.stringify(afterReject) };
        }""")
        assert rejected["res"]["ok"] is False, rejected
        assert rejected["preserved"] is True, rejected

        # Lock rejection
        locked = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            setObjectLocked(item, true, { markDirty: false, announce: false });
            const blocked = window.Poser3DPhotoPose.applyEstimate({
                found: true,
                facing: 'front',
                yaw_deg: 0,
                keypoints: {
                    left_shoulder: [0.6, 0.3, 0.9],
                    right_shoulder: [0.4, 0.3, 0.9]
                }
            });
            setObjectLocked(item, false, { markDirty: false, announce: false });
            return blocked;
        }""")
        assert locked == {"ok": False, "reason": "object-locked"}, locked

        # Undo restores neutral pose
        page.wait_for_timeout(120)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(250)
        after_undo = page.evaluate("() => window.SkeletonRig.getPoseMetadata().bones")
        assert after_undo == before, "Undo should restore pose before photo match"

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_photo_to_pose OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
