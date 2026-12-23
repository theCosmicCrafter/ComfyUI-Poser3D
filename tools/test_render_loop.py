#!/usr/bin/env python3
"""Browser regression for dirty/on-demand editor rendering."""
import argparse
import json
import sys
import time

from playwright.sync_api import sync_playwright


def render_stats(page):
    return page.evaluate("() => window.Poser3DRenderLoop?.stats?.() || null")


def wait_for_render_quiet(page, timeout_ms=6000, quiet_ms=350):
    deadline = time.monotonic() + timeout_ms / 1000
    while time.monotonic() < deadline:
        before = render_stats(page)
        if not before:
            raise AssertionError("Poser3DRenderLoop stats are unavailable")
        page.wait_for_timeout(quiet_ms)
        after = render_stats(page)
        if after["rendered"] == before["rendered"]:
            return after
    raise AssertionError(f"Render loop did not become idle: before={before}, after={after}")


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
        page.add_init_script("""(() => {
            window.__rafDebug = { requested: 0, callbacks: 0 };
            const original = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = (callback) => {
                window.__rafDebug.requested += 1;
                return original((timestamp) => {
                    window.__rafDebug.callbacks += 1;
                    callback(timestamp);
                });
            };
        })();""")
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?render-loop=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1 && window.Poser3DRenderLoop", timeout=15000)
        page.wait_for_timeout(1300)

        result["initial_idle"] = wait_for_render_quiet(page)
        assert result["initial_idle"]["scheduled"] is False, result["initial_idle"]
        raf_before = page.evaluate("() => window.__rafDebug.callbacks")
        page.wait_for_timeout(400)
        raf_after = page.evaluate("() => window.__rafDebug.callbacks")
        result["idle_raf_callbacks"] = {"before": raf_before, "after": raf_after}
        assert raf_after == raf_before, result["idle_raf_callbacks"]

        page.evaluate("() => window.Poser3DRequestRender('browser-test-manual')")
        page.wait_for_timeout(150)
        result["after_manual_request"] = render_stats(page)
        assert result["after_manual_request"]["rendered"] > result["initial_idle"]["rendered"], result

        result["manual_idle"] = wait_for_render_quiet(page)
        page.evaluate("() => window.Poser3DSceneChanged()")
        page.wait_for_timeout(150)
        result["after_scene_change"] = render_stats(page)
        assert result["after_scene_change"]["rendered"] > result["manual_idle"]["rendered"], result

        result["scene_idle"] = wait_for_render_quiet(page)
        box = page.locator("canvas").first.bounding_box()
        assert box, "renderer canvas bounding box unavailable"
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        page.mouse.move(cx - 80, cy)
        page.mouse.move(cx, cy - 40)
        page.mouse.move(cx + 80, cy)
        page.wait_for_timeout(180)
        result["after_pointer"] = render_stats(page)
        assert result["after_pointer"]["rendered"] > result["scene_idle"]["rendered"], result

        result["final_idle"] = wait_for_render_quiet(page)
        assert result["final_idle"]["scheduled"] is False, result["final_idle"]

        page.evaluate("() => window.LensCamera?.reset?.()")
        result["capture_idle"] = wait_for_render_quiet(page)
        editor_before = page.evaluate("() => renderer.domElement.toDataURL('image/png')")
        capture_result = page.evaluate("""() => {
            const beforeStats = window.Poser3DRenderLoop.stats();
            const bundle = window.Poser3DCamera.captureControlBundle({ width: 160, height: 160 });
            return {
                beforeStats,
                hasBundle: Boolean(bundle),
                canvasAfterCapture: renderer.domElement.toDataURL('image/png')
            };
        }""")
        assert capture_result["hasBundle"] is True, capture_result
        assert capture_result["canvasAfterCapture"] != editor_before, "control capture did not change the canvas fixture state"
        page.wait_for_timeout(200)
        editor_after = page.evaluate("() => renderer.domElement.toDataURL('image/png')")
        result["capture_preview_restore"] = {
            "restored": editor_after == editor_before,
            "renderedBefore": capture_result["beforeStats"]["rendered"],
            "renderedAfter": render_stats(page)["rendered"]
        }
        assert editor_after == editor_before, "control capture left a control pass in the editor preview"
        assert result["capture_preview_restore"]["renderedAfter"] > result["capture_preview_restore"]["renderedBefore"], result["capture_preview_restore"]

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print(json.dumps(result, indent=2))
    print("test_render_loop OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
