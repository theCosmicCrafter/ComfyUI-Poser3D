#!/usr/bin/env python3
"""Browser regression for lens postprocess ownership and control-pass exclusion."""
import argparse
import json
import sys

from playwright.sync_api import sync_playwright


def render_stats(page):
    return page.evaluate("() => window.Poser3DRenderLoop?.stats?.() || null")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    result = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?lens-postprocess=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && window.LensCamera", timeout=15000)
        page.wait_for_timeout(1500)

        before = render_stats(page)
        result["visual_normal"] = page.evaluate("() => renderer.domElement.toDataURL('image/png').length")
        normal_data = page.evaluate("() => renderer.domElement.toDataURL('image/png')")

        page.evaluate("""() => window.LensCamera.setState({
            mode: 'normal',
            focal_length_mm: 50,
            distortion: 0.65,
            blur_amount: 0,
            vignette_amount: 0.8,
            chromatic_aberration: 0.01
        })""")
        page.wait_for_timeout(180)
        after = render_stats(page)
        result["lens_render"] = {"before": before, "after": after}
        assert after["rendered"] > before["rendered"], result["lens_render"]
        lens_data = page.evaluate("() => renderer.domElement.toDataURL('image/png')")
        result["visual_lens_changed"] = lens_data != normal_data
        assert result["visual_lens_changed"] is True

        result["control_passes"] = page.evaluate("""() => {
            const capture = () => window.Poser3DCamera.captureControlBundle({ width: 160, height: 160 }).passes;
            window.LensCamera.reset();
            const off = capture();
            window.LensCamera.setState({
                mode: 'normal',
                focal_length_mm: 50,
                distortion: 0.65,
                blur_amount: 0,
                vignette_amount: 0.8,
                chromatic_aberration: 0.01
            });
            const on = capture();
            return {
                depth_same: off.depth === on.depth,
                normal_same: off.normal === on.normal,
                shaded_same: off.shaded_mesh === on.shaded_mesh,
                postprocess_enabled: window.LensCamera.isActive()
            };
        }""")
        assert result["control_passes"]["postprocess_enabled"] is True, result["control_passes"]
        assert result["control_passes"]["depth_same"] is True, result["control_passes"]
        assert result["control_passes"]["normal_same"] is True, result["control_passes"]
        assert result["control_passes"]["shaded_same"] is True, result["control_passes"]

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print(json.dumps(result, indent=2))
    print("test_lens_postprocess OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
