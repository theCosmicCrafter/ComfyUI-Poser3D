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
        page.goto(base_url + "/poser3d_ui/index.html?bone-mapping-ui=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        # Button is visible for rigged character
        btn_visible = page.evaluate("() => document.getElementById('btn-open-bone-map')?.hidden === false")
        assert btn_visible, "Expected Map bones button to be visible for rigged character"

        page.evaluate("""() => {
            document.getElementById('btn-open-bone-map')?.closest('details')?.setAttribute('open', '');
        }""")

        # Open modal
        page.click("#btn-open-bone-map")
        modal_state = page.evaluate("""() => ({
            isOpen: window.Poser3DBoneMappingUI.isOpen(),
            rowCount: document.querySelectorAll('#bone-map-rows .bone-map-row').length,
            headOptions: document.querySelectorAll('#bone-map-select-head option').length
        })""")
        assert modal_state["isOpen"] is True, modal_state
        assert modal_state["rowCount"] == 15, modal_state
        assert modal_state["headOptions"] > 10, modal_state

        # Choose a bone for 'head' and click Apply
        chosen_bone = page.evaluate("""() => {
            const sel = document.getElementById('bone-map-select-head');
            const headOpt = [...sel.options].find((o) => /head/i.test(o.value));
            sel.value = headOpt ? headOpt.value : sel.options[1].value;
            return sel.value;
        }""")
        page.click("#btn-bone-map-apply")
        after_apply = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            return {
                map: window.Poser3DBoneMapping.get(item.id),
                meta: window.Poser3DSceneMetadata.build('bone-map-ui-test').objects.find((o) => o.is_character)
            };
        }""")
        assert after_apply["map"].get("head") == chosen_bone, after_apply
        assert after_apply["meta"]["bone_map"].get("head") == chosen_bone, after_apply

        # Locked object disables modal controls
        page.evaluate("() => setObjectLocked(builtInCharacters()[0], true)")
        locked_state = page.evaluate("""() => ({
            selectDisabled: document.getElementById('bone-map-select-head')?.disabled,
            applyDisabled: document.getElementById('btn-bone-map-apply')?.disabled,
            resetDisabled: document.getElementById('btn-bone-map-reset')?.disabled,
            noticeHidden: document.getElementById('bone-map-lock-notice')?.hidden
        })""")
        assert locked_state == {
            "selectDisabled": True,
            "applyDisabled": True,
            "resetDisabled": True,
            "noticeHidden": False,
        }, locked_state

        # Unlock, reset, and close
        page.evaluate("() => setObjectLocked(builtInCharacters()[0], false)")
        page.click("#btn-bone-map-reset")
        after_reset = page.evaluate("() => window.Poser3DBoneMapping.get(builtInCharacters()[0].id)")
        assert after_reset == {}, after_reset

        page.click("#btn-bone-map-close")
        assert page.evaluate("() => window.Poser3DBoneMappingUI.isOpen()") is False

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_bone_mapping_ui OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
