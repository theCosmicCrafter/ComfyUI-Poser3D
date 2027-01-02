import argparse
import sys

from playwright.sync_api import sync_playwright


def ensure_modules_loaded(page, base_url):
    missing = page.evaluate("""() => ({
        guides: typeof window.Poser3DViewportGuides === 'undefined',
        lighting: typeof window.Poser3DLightingPresets === 'undefined' || typeof window.Poser3DCameraViews === 'undefined',
        smartImport: typeof window.Poser3DSmartImport === 'undefined'
    })""")
    if missing["guides"]:
        page.add_script_tag(url=f"{base_url}/poser3d_ui/modules/viewportGuides.js")
    if missing["lighting"]:
        page.add_script_tag(url=f"{base_url}/poser3d_ui/modules/lightingPresets.js")
    if missing["smartImport"]:
        page.add_script_tag(url=f"{base_url}/poser3d_ui/modules/smartImport.js")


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
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        ensure_modules_loaded(page, base_url)

        # 1. Viewport Guides
        guides_res = page.evaluate("""() => {
            const api = window.Poser3DViewportGuides;
            const initial = api.getState();
            api.setGuide('ruleOfThirds', true);
            api.toggleGuide('crosshair');
            const mid = api.setAll({ framingGate: true, mannequinCenterlines: true });
            const overlay = document.getElementById('poser3d-viewport-guides');
            const overlayDisplay = overlay?.style?.display;
            const svgCount = overlay ? overlay.querySelectorAll('svg > *').length : 0;
            const group = api.getOverlayGroup();
            const groupInfo = {
                name: group?.name,
                visible: group?.visible,
                children: group?.children?.length || 0
            };
            const cleared = api.setAll({
                ruleOfThirds: false,
                crosshair: false,
                framingGate: false,
                mannequinCenterlines: false
            });
            return {
                initial,
                mid,
                overlayDisplay,
                svgCount,
                groupInfo,
                cleared,
                hiddenDisplay: overlay?.style?.display,
                hiddenGroupVisible: group?.visible
            };
        }""")
        assert guides_res["initial"] == {
            "ruleOfThirds": False,
            "crosshair": False,
            "framingGate": False,
            "mannequinCenterlines": False,
        }, guides_res
        assert all(guides_res["mid"].values()), guides_res
        assert guides_res["overlayDisplay"] == "block", guides_res
        assert guides_res["svgCount"] >= 8, guides_res
        assert guides_res["groupInfo"] == {
            "name": "__Poser3DViewportGuides__",
            "visible": True,
            "children": 3,
        }, guides_res
        assert guides_res["hiddenDisplay"] == "none", guides_res
        assert guides_res["hiddenGroupVisible"] is False, guides_res

        # 2. Lighting Presets
        lighting_res = page.evaluate("""() => {
            const api = window.Poser3DLightingPresets;
            const presetIds = Object.keys(api.PRESETS);
            const r1 = api.applyPreset('noir_spotlight');
            const r2 = api.applyPreset('rembrandt');
            const r3 = api.applyPreset('noir_spotlight');
            const serialized = api.serialize();
            const exported = JSON.parse(api.exportLightingJSON());

            let fillCount = 0;
            let rimCount = 0;
            let hemiCount = 0;
            scene.traverse((obj) => {
                if (obj.name === '__Poser3DStudioFillLight__') fillCount += 1;
                if (obj.name === '__Poser3DStudioRimLight__') rimCount += 1;
                if (obj.name === '__Poser3DStudioHemiLight__') hemiCount += 1;
            });

            const restored = api.restore({
                schema: 'poser3d-lighting/v1',
                preset: 'soft_daylight'
            });
            return {
                presetIds,
                r1Ok: r1.ok,
                r2Ok: r2.ok,
                r3Preset: r3.preset,
                serializedSchema: serialized.schema,
                exportedPreset: exported.preset,
                counts: { fillCount, rimCount, hemiCount },
                restoredPreset: restored.preset,
                finalState: api.getState()
            };
        }""")
        assert {
            "studio_3point",
            "rembrandt",
            "dramatic_rim",
            "soft_daylight",
            "noir_spotlight",
        }.issubset(set(lighting_res["presetIds"])), lighting_res
        assert lighting_res["r1Ok"] and lighting_res["r2Ok"], lighting_res
        assert lighting_res["r3Preset"] == "noir_spotlight", lighting_res
        assert lighting_res["serializedSchema"] == "poser3d-lighting/v1", lighting_res
        assert lighting_res["exportedPreset"] == "noir_spotlight", lighting_res
        assert lighting_res["counts"] == {"fillCount": 1, "rimCount": 1, "hemiCount": 1}, lighting_res
        assert lighting_res["restoredPreset"] == "soft_daylight", lighting_res
        assert lighting_res["finalState"]["preset"] == "soft_daylight", lighting_res

        # 3. Camera Views
        cam_res = page.evaluate("""() => {
            const api = window.Poser3DCameraViews;
            const front = api.snapView('front');
            const orthoOn = api.setOrthographic(true);
            const isOrthoFlag = camera.isOrthographicCamera === true && camera.isPerspectiveCamera === false;
            const orthoOff = api.setOrthographic(false);
            const isPerspFlag = camera.isPerspectiveCamera === true && camera.isOrthographicCamera === false;
            const rolled = api.setRollDegrees(15);
            api.setLocked(true);
            const lockedSnap = api.snapView('back');
            const forcedSnap = api.snapView('back', { force: true });
            const unlocked = api.setLocked(false);
            return {
                frontOk: front.ok,
                orthoOn,
                isOrthoFlag,
                orthoOff,
                isPerspFlag,
                rolled,
                lockedSnap,
                forcedSnapOk: forcedSnap.ok,
                unlocked
            };
        }""")
        assert cam_res["frontOk"] is True, cam_res
        assert cam_res["orthoOn"]["orthographic"] is True and cam_res["isOrthoFlag"] is True, cam_res
        assert cam_res["orthoOff"]["orthographic"] is False and cam_res["isPerspFlag"] is True, cam_res
        assert cam_res["rolled"]["rollDeg"] == 15, cam_res
        assert cam_res["lockedSnap"] == {"ok": False, "reason": "camera-locked"}, cam_res
        assert cam_res["forcedSnapOk"] is True, cam_res
        assert cam_res["unlocked"]["locked"] is False, cam_res

        # 4. Smart Import & Numeric Scrub
        import_res = page.evaluate("""() => {
            const api = window.Poser3DSmartImport;
            const badJson = api.importJSON('{not valid');
            const badSchema = api.importJSON({ schema: 'unknown/v9' });
            const lighting = api.importJSON(JSON.stringify({
                schema: 'poser3d-lighting/v1',
                preset: 'dramatic_rim'
            }));
            const proportions = api.importJSON({
                schema: 'poser3d-proportions/v1',
                proportions: { height: 1.05 }
            });

            const input = document.createElement('input');
            input.type = 'number';
            input.step = '0.5';
            input.min = '0';
            input.max = '10';
            input.value = '2';
            document.body.appendChild(input);

            const bound1 = api.attachNumericScrub(input);
            const bound2 = api.attachNumericScrub(input);

            input.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, altKey: true, bubbles: true, cancelable: true }));
            const afterWheel = input.value;

            input.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, button: 0, bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: 120, bubbles: true }));
            const duringDrag = input.value;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            const afterEsc = input.value;
            input.remove();

            return {
                badJson,
                badSchema,
                lighting,
                proportions,
                bound1,
                bound2,
                afterWheel,
                duringDrag,
                afterEsc
            };
        }""")
        assert import_res["badJson"]["ok"] is False and import_res["badJson"]["reason"] == "invalid-json", import_res
        assert import_res["badSchema"]["ok"] is False and import_res["badSchema"]["reason"] == "unsupported-schema", import_res
        assert import_res["lighting"]["ok"] is True and import_res["lighting"]["kind"] == "lighting", import_res
        assert import_res["proportions"]["ok"] is True and import_res["proportions"]["kind"] == "proportions", import_res
        assert import_res["bound1"] is True and import_res["bound2"] is False, import_res
        assert float(import_res["afterWheel"]) == 2.5, import_res
        assert float(import_res["duringDrag"]) > 2.5, import_res
        assert float(import_res["afterEsc"]) == 2.5, import_res

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_guides_lighting_smart_import OK")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as exc:
        print(f"ASSERTION FAILED: {exc}", file=sys.stderr)
        sys.exit(1)
