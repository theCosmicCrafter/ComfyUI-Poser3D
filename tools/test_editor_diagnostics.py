import argparse
import json

import requests
from playwright.sync_api import sync_playwright


def backend_status(base_url):
    last_error = None
    for _ in range(4):
        try:
            return requests.get(base_url.rstrip("/") + "/Poser3D/Status", timeout=20).json()
        except requests.exceptions.ReadTimeout as error:
            last_error = error
    raise last_error


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8188")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?diagnostics=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.wait_for_timeout(700)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = {"api_type": page.evaluate("() => typeof window.Poser3DDiagnostics?.validateSceneForSend")}
        assert result["api_type"] == "function", "window.Poser3DDiagnostics.validateSceneForSend is missing"

        result["initial"] = page.evaluate("() => window.Poser3DDiagnostics.validateSceneForSend()")
        assert result["initial"]["errors"] == [], result["initial"]
        assert result["initial"]["visible_object_count"] >= 1, result["initial"]
        assert result["initial"]["rigged_object_count"] >= 1, result["initial"]

        result["report"] = page.evaluate("""() => {
            const body = Array.from({length: 54}, (_, index) => index % 3 === 2 ? 1 : 100);
            const hand = Array.from({length: 63}, (_, index) => index % 3 === 2 ? 1 : 100);
            return window.Poser3DDiagnostics.buildSendReport({
                passes: {openpose: 'data:image/png;base64,x', depth: 'data:image/png;base64/x'},
                objects: [{name: 'Female mannequin'}],
                keypoints: {people: [{object_name: 'Female mannequin', pose_keypoints_2d: body, hand_left_keypoints_2d: hand, hand_right_keypoints_2d: hand}]}
            });
        }""")
        assert result["report"]["schema"] == "poser3d-send-report/v1", result["report"]
        assert result["report"]["width"] in (1024, 720), result["report"]
        assert result["report"]["object_count"] >= 1, result["report"]
        assert result["report"]["people_count"] == 1, result["report"]
        assert result["report"]["passes"] == ["openpose", "depth"], result["report"]
        assert result["report"]["validation"]["errors"] == [], result["report"]

        result["partial_keypoints"] = page.evaluate("""() => window.Poser3DDiagnostics.validateSceneForSend({
            keypoints: { people: [{ object_name: 'partial', pose_keypoints_2d: Array(54).fill(0), hand_left_keypoints_2d: null, hand_right_keypoints_2d: null }] },
            passes: {}
        })""")
        assert any("partial OpenPose keypoint mapping" in warning for warning in result["partial_keypoints"]["warnings"]), result["partial_keypoints"]

        result["has_check_button"] = page.locator("#btn-check-send").count() == 1
        assert result["has_check_button"], "missing #btn-check-send"

        page.click("#btn-send-memory", force=True)
        page.wait_for_function("!document.getElementById('btn-send-memory').textContent.includes('Sending')", timeout=30000)
        backend = None
        for _ in range(30):
            backend = backend_status(base_url)
            if backend.get("has_pose") and backend.get("object_count") == 1 and backend.get("people_count") == 1:
                break
            page.wait_for_timeout(500)
        result["backend"] = backend
        assert backend["has_pose"] is True, backend
        assert backend["width"] == 1024, backend
        assert backend["height"] == 1024, backend
        assert backend["object_count"] == 1, backend
        assert backend["people_count"] == 1, backend
        assert "openpose" in backend["passes"], backend
        assert not any("already in flight" in warning for warning in backend["warnings"]), backend

        routed_backend = dict(backend)
        routed_backend["warnings"] = list(backend.get("warnings", [])) + ["synthetic stored warning for panel labeling"]
        routed_backend["summary"] = "3D Poser last received a 1024x1024 scene with 1 object(s) and 1 posed body. Validation has 2 warning(s)."
        page.route("**/Poser3D/Status*", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(routed_backend),
        ))

        page.click("#btn-check-send", force=True)
        page.wait_for_selector("#send-report-panel:not([hidden])", timeout=5000)
        page.wait_for_function(
            "document.getElementById('send-report-summary').textContent.includes('3D Poser')",
            timeout=10000,
        )
        result["panel_summary"] = page.locator("#send-report-summary").inner_text()
        result["panel_details"] = page.locator("#send-report-details").inner_text()
        assert "3D Poser last received" in result["panel_summary"], result["panel_summary"]
        assert "Stored send validation: 0 error(s), 2 warning(s)." in result["panel_details"], result["panel_details"]
        assert "Current editor preflight (without a fresh control capture):" in result["panel_details"], result["panel_details"]

        page.evaluate("""() => {
            window.__poser3dOriginalCapture = window.Poser3DControlPasses.capture;
            window.Poser3DControlPasses.capture = () => { throw new Error('forced capture failure'); };
        }""")
        previous_sent_at = backend["sent_at"]
        page.click("#btn-send-memory", force=True)
        page.wait_for_function("!document.getElementById('btn-send-memory').textContent.includes('Sending')", timeout=30000)
        forced_backend = None
        for _ in range(20):
            forced_backend = backend_status(base_url)
            if forced_backend.get("sent_at") and forced_backend.get("sent_at") != previous_sent_at:
                break
            page.wait_for_timeout(500)
        page.evaluate("() => { window.Poser3DControlPasses.capture = window.__poser3dOriginalCapture; }")
        result["forced_capture_backend"] = forced_backend
        assert forced_backend.get("sent_at") != previous_sent_at, forced_backend
        assert any("forced capture failure" in error for error in forced_backend.get("errors", [])), forced_backend

        page.click("#btn-clear", force=True)
        page.click("#btn-confirm-clear", force=True)
        page.wait_for_function("sceneRegistry.length === 0", timeout=5000)
        result["empty"] = page.evaluate("() => window.Poser3DDiagnostics.validateSceneForSend()")
        assert any("No visible scene objects" in error for error in result["empty"]["errors"]), result["empty"]

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
