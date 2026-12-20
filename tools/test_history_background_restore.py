import argparse
import json
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with tempfile.TemporaryDirectory() as tmp:
        red = Path(tmp) / "red.png"
        blue = Path(tmp) / "blue.png"
        Image.new("RGB", (8, 8), (220, 20, 20)).save(red)
        Image.new("RGB", (8, 8), (20, 20, 220)).save(blue)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
            page = browser.new_page(viewport={"width": 1000, "height": 760})
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(base_url + "/poser3d_ui/index.html?history-background=1", timeout=90000)
            page.wait_for_load_state("networkidle", timeout=90000)
            page.evaluate("""() => {
                const toggle = document.getElementById('autosync-toggle');
                if (toggle?.checked) toggle.click();
            }""")
            if page.locator("#btn-quickstart-close").count():
                page.click("#btn-quickstart-close", force=True)
            page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
            page.wait_for_timeout(1200)

            page.set_input_files("#bg-upload", str(red))
            page.wait_for_function("typeof currentBgAsset !== 'undefined' && currentBgAsset?.file_name === 'red.png'", timeout=10000)
            page.wait_for_timeout(250)
            first_id = page.evaluate("currentBgAsset.id")
            page.evaluate("window.Poser3DHistory.reset()")

            page.set_input_files("#bg-upload", str(blue))
            page.wait_for_function("typeof currentBgAsset !== 'undefined' && currentBgAsset?.file_name === 'blue.png'", timeout=10000)
            page.wait_for_timeout(250)
            second_id = page.evaluate("currentBgAsset.id")
            assert first_id != second_id, {"first_id": first_id, "second_id": second_id}
            page.wait_for_function("window.Poser3DHistory.canUndo()", timeout=3000)

            assert page.evaluate("window.Poser3DHistory.undo()") is True
            page.wait_for_function("typeof currentBgAsset !== 'undefined' && currentBgAsset?.file_name === 'red.png'", timeout=10000)
            undo_id = page.evaluate("currentBgAsset.id")
            assert undo_id == first_id, {"undo_id": undo_id, "first_id": first_id}

            assert page.evaluate("window.Poser3DHistory.redo()") is True
            page.wait_for_function("typeof currentBgAsset !== 'undefined' && currentBgAsset?.file_name === 'blue.png'", timeout=10000)
            redo_id = page.evaluate("currentBgAsset.id")
            assert redo_id == second_id, {"redo_id": redo_id, "second_id": second_id}
            browser.close()

    assert not errors, errors
    print(json.dumps({"first_id": first_id, "second_id": second_id, "console_errors": errors}))


if __name__ == "__main__":
    main()
