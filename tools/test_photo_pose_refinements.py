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
    estimate_hits = 0

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))

        def on_request(req):
            nonlocal estimate_hits
            if "/Poser3D/EstimatePose" in req.url:
                estimate_hits += 1

        page.on("request", on_request)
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

        res = page.evaluate("""async (b64) => {
            const bin = atob(b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const file = new File([arr], 'sample_pose.png', { type: 'image/png' });
            const applied = await window.Poser3DPhotoPose.matchFromFile(file);
            const cached = window.Poser3DPhotoPose.getLastEstimate();
            return { applied, cached };
        }""", png_b64)
        assert res["applied"]["ok"] is True, res
        assert estimate_hits == 1, f"Expected 1 EstimatePose call, got {estimate_hits}"
        assert res["cached"]["fileName"] == "sample_pose.png", res["cached"]
        assert res["cached"]["imageDataUrl"].startswith("data:image/png;base64,"), res["cached"]
        assert res["cached"]["refinements"] == {
            "flipDepth": {"leftArm": False, "rightArm": False, "leftLeg": False, "rightLeg": False},
            "depthScale": 1,
            "strength": 1,
            "mirrored": False,
            "regions": None
        }, res["cached"]

        refined = page.evaluate("""() => {
            const r = window.Poser3DPhotoPose.setRefinements({
                mirrored: true,
                strength: 0.5,
                flipDepth: { leftArm: true },
                depthScale: 1.5
            });
            const afterSet = window.Poser3DPhotoPose.getLastEstimate().refinements;
            const resetRes = window.Poser3DPhotoPose.resetRefinements();
            const afterReset = window.Poser3DPhotoPose.getLastEstimate().refinements;
            return { r, afterSet, resetRes, afterReset };
        }""")
        assert refined["r"]["ok"] is True, refined
        assert refined["afterSet"] == {
            "flipDepth": {"leftArm": True, "rightArm": False, "leftLeg": False, "rightLeg": False},
            "depthScale": 1.5,
            "strength": 0.5,
            "mirrored": True,
            "regions": None
        }, refined
        assert refined["resetRes"]["ok"] is True, refined
        assert refined["afterReset"]["mirrored"] is False, refined
        assert refined["afterReset"]["strength"] == 1, refined
        assert estimate_hits == 1, f"Refinements must not re-call EstimatePose, got {estimate_hits}"

        bg_check = page.evaluate("""() => {
            const prevBg = window.Poser3DBackground;
            delete window.Poser3DBackground;
            const missing = window.Poser3DPhotoPose.keepAsReferenceBackground();
            let calledWith = null;
            window.Poser3DBackground = {
                loadDataUrl: (url, name) => { calledWith = { url, name }; }
            };
            const loaded = window.Poser3DPhotoPose.keepAsReferenceBackground();
            if (prevBg) window.Poser3DBackground = prevBg;
            else delete window.Poser3DBackground;
            return { missing, loaded, calledWith };
        }""")
        assert bg_check["missing"]["ok"] is False, bg_check
        assert bg_check["missing"]["reason"] == "background-unavailable", bg_check
        assert bg_check["loaded"] == {"ok": True}, bg_check
        assert bg_check["calledWith"]["name"] == "sample_pose.png", bg_check

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_photo_pose_refinements OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
