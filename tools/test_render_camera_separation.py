#!/usr/bin/env python3
"""Browser integration regression for render/editor camera separation."""
import argparse
import json
import sys
from playwright.sync_api import sync_playwright


def close_vec(a, b, tolerance=0.001):
    return all(abs(x-y) <= tolerance for x, y in zip(a, b))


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
        page.goto(args.base_url + "/poser3d_ui/index.html?render-camera=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close")
        page.wait_for_function("window.SkeletonRig && window.SkeletonRig.getPoseMetadata().bones.length > 40", timeout=30000)

        result["surface"] = page.evaluate("""() => ({
            api: typeof window.Poser3DCamera,
            lockButton: document.getElementById('btn-render-camera-lock') !== null,
            lock: window.Poser3DCamera?.isLocked?.() ?? null,
            helperVisible: window.Poser3DCamera?.helperVisible?.() ?? null
        })""")
        assert result["surface"]["api"] == "object", result["surface"]
        assert result["surface"]["lockButton"] is True, result["surface"]
        assert result["surface"]["lock"] is False, result["surface"]

        result["free_follow"] = page.evaluate("""() => {
            camera.position.set(-4, 3.2, 7.5);
            controls.target.set(0, 1, 0);
            camera.lookAt(controls.target);
            controls.update();
            return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
                editor: camera.position.toArray(),
                render: window.Poser3DCamera.renderCameraState().position
            }))));
        }""")
        assert close_vec(result["free_follow"]["editor"], result["free_follow"]["render"]), result["free_follow"]

        page.click('[data-dock-tab="camera"]')
        page.click("#btn-render-camera-lock")
        result["locked_move"] = page.evaluate("""() => {
            const before = window.Poser3DCamera.renderCameraState();
            const firstCapture = window.Poser3DCamera.captureControlBundle({ width: 320, height: 320 });
            camera.position.set(5, 1.2, -4);
            controls.target.set(0.5, 0.8, 0.5);
            camera.lookAt(controls.target);
            controls.update();
            return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
                const secondCapture = window.Poser3DCamera.captureControlBundle({ width: 320, height: 320 });
                resolve({
                    before,
                    after: window.Poser3DCamera.renderCameraState(),
                    editor: camera.position.toArray(),
                    helperVisible: window.Poser3DCamera.helperVisible(),
                    firstPeople: firstCapture.keypoints.people,
                    secondPeople: secondCapture.keypoints.people,
                    depthSame: firstCapture.passes.depth === secondCapture.passes.depth,
                    normalSame: firstCapture.passes.normal === secondCapture.passes.normal,
                    metadata: window.Poser3DSceneMetadata.build('render-camera-test').render_camera || null
                });
            })));
        }""")
        assert close_vec(result["locked_move"]["before"]["position"], result["locked_move"]["after"]["position"]), result["locked_move"]
        assert close_vec(result["locked_move"]["before"]["quaternion"], result["locked_move"]["after"]["quaternion"]), result["locked_move"]
        assert not close_vec(result["locked_move"]["editor"], result["locked_move"]["after"]["position"]), result["locked_move"]
        assert result["locked_move"]["helperVisible"] is True, result["locked_move"]
        assert result["locked_move"]["firstPeople"] == result["locked_move"]["secondPeople"], result["locked_move"]
        assert result["locked_move"]["depthSame"] is True, result["locked_move"]
        assert result["locked_move"]["normalSame"] is True, result["locked_move"]
        assert result["locked_move"]["metadata"]["locked"] is True, result["locked_move"]

        page.click("#btn-render-camera-lock")
        result["unlock_follow"] = page.evaluate("""() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
            locked: window.Poser3DCamera.isLocked(),
            helperVisible: window.Poser3DCamera.helperVisible(),
            editor: camera.position.toArray(),
            render: window.Poser3DCamera.renderCameraState().position
        }))))""")
        assert result["unlock_follow"]["locked"] is False, result["unlock_follow"]
        assert result["unlock_follow"]["helperVisible"] is False, result["unlock_follow"]
        assert close_vec(result["unlock_follow"]["editor"], result["unlock_follow"]["render"]), result["unlock_follow"]

        browser.close()
    print(json.dumps(result, indent=2))
    assert not result["console_errors"], result["console_errors"]
    return 0


if __name__ == "__main__":
    sys.exit(main())
