import argparse
import base64
import sys
from io import BytesIO

from PIL import Image
from playwright.sync_api import sync_playwright


def make_bg_data_url():
    buf = BytesIO()
    Image.new("RGB", (128, 96), (220, 120, 40)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    bg_url = make_bg_data_url()

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?turntable-bg-opacity=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        # 1. 1248x832 resolution preset
        page.click('[data-dock-tab="camera"]')
        page.select_option("#res-selector", "1248x832")
        dims = page.evaluate("() => ({ w: targetWidth, h: targetHeight })")
        assert dims == {"w": 1248, "h": 832}, dims

        # 2. Turntable capture ('core_4') restores camera & renderCamera identically
        tt_res = page.evaluate("""async () => {
            const camBefore = camera.position.toArray();
            const tgtBefore = controls.target.toArray();
            const rCamBefore = renderCamera.position.toArray();
            const out = await window.Poser3DTurntable.capture('core_4', { download: false, width: 160, height: 160 });
            return {
                ok: out.ok,
                frameCount: out.frame_count,
                passes: Object.keys(out.frames[0]?.passes || {}),
                sheetPrefix: (out.contact_sheet_data_url || '').slice(0, 22),
                camBefore,
                camAfter: camera.position.toArray(),
                tgtBefore,
                tgtAfter: controls.target.toArray(),
                rCamBefore,
                rCamAfter: renderCamera.position.toArray()
            };
        }""")
        assert tt_res["ok"] is True and tt_res["frameCount"] == 4, tt_res
        assert set(["openpose", "depth", "normal", "shaded_mesh"]).issubset(set(tt_res["passes"])), tt_res
        assert tt_res["sheetPrefix"] == "data:image/png;base64,", tt_res
        assert all(abs(a - b) < 1e-4 for a, b in zip(tt_res["camBefore"], tt_res["camAfter"])), tt_res
        assert all(abs(a - b) < 1e-4 for a, b in zip(tt_res["tgtBefore"], tt_res["tgtAfter"])), tt_res
        assert all(abs(a - b) < 1e-4 for a, b in zip(tt_res["rCamBefore"], tt_res["rCamAfter"])), tt_res

        # 3. Background opacity slider + serialization round-trip
        bg_res = page.evaluate("""(dataUrl) => {
            const sceneFixture = window.Poser3DSceneMetadata.build('bg-opacity-test');
            sceneFixture.background = {
                present: true,
                include_in_export: false,
                opacity: 0.45,
                asset_id: 'bg-op-1',
                file_name: 'bg.png'
            };
            sceneFixture.assets = {
                'bg-op-1': {
                    id: 'bg-op-1',
                    kind: 'background',
                    name: 'bg',
                    file_name: 'bg.png',
                    mime_type: 'image/png',
                    size: dataUrl.length,
                    portable: true,
                    data_url: dataUrl
                }
            };
            window.postMessage({ type: 'poser3d:restore_scene', scene: sceneFixture }, '*');
            return true;
        }""", bg_url)
        assert bg_res is True
        page.wait_for_function("Math.abs((window.Poser3DBackground?.getOpacity?.() ?? 1) - 0.45) < 0.02", timeout=10000)
        slider_val = page.evaluate("() => document.getElementById('bg-opacity-slider')?.value")
        assert slider_val == "45", slider_val

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_turntable_and_bg_opacity OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
