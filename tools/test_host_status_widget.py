import argparse
import base64
import json
from io import BytesIO

import requests
from PIL import Image
from playwright.sync_api import sync_playwright


def png_data_url(width=8, height=6):
    buffer = BytesIO()
    Image.new("RGB", (width, height), (20, 80, 120)).save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def ignorable_console_noise(text):
    return (
        "cloud.comfy.org" in text
        or "api.comfy.org" in text
        or "sentry.io" in text
        or "ingest.us.sentry.io" in text
        or "huggingface.co/Comfy-Org" in text
        or "comfy.templates.json" in text
        or "favicon.ico" in text
        or text == "Failed to load resource: the server responded with a status of 404 (Not Found)"
    )


def ignorable_404(url):
    return "comfy.templates.json" in url or "favicon.ico" in url


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []
    unexpected_404s = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1400, "height": 900})
        page.on("console", lambda message: errors.append(message.text) if message.type == "error" and not ignorable_console_noise(message.text) else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: unexpected_404s.append(response.url) if response.status == 404 and not ignorable_404(response.url) else None)
        page.goto(base_url + "/", timeout=30000)
        page.wait_for_function("typeof window.app === 'object' && window.app.graph && window.LiteGraph", timeout=60000)

        node_info = page.evaluate("""() => {
            const node = window.LiteGraph.createNode('Poser3D');
            node.pos = [80, 80];
            window.app.graph.add(node);
            return {
                id: String(node.id),
                widgets: (node.widgets || []).map((widget) => ({ name: widget.name, type: widget.type, text: widget.element?.textContent || '' }))
            };
        }""")
        assert any(widget["name"] == "Poser3DStatus" and "Check last send" in widget["text"] for widget in node_info["widgets"]), node_info

        metadata = {
            "schema": "poser3d-scene/v1",
            "render": {"width": 1024, "height": 720},
            "objects": [{"name": "Female mannequin", "is_character": True, "visible": True}],
            "control_pack": {"object_count": 1, "people_count": 1, "passes": ["openpose", "depth"]},
            "send_report": {"sent_at": "2026-12-19T14:40:00.000Z", "validation": {"errors": [], "warnings": []}},
        }
        response = requests.post(
            base_url + "/Poser3D",
            json={"image_base64": png_data_url(), "background_base64": "", "scene": metadata, "node_id": node_info["id"]},
            timeout=10,
        )
        response.raise_for_status()

        button = page.locator("button", has_text="Check last send").first
        button.click()
        page.wait_for_function("Array.from(document.querySelectorAll('button')).some((button) => button.textContent.includes('3D Poser last received'))", timeout=10000)
        text = page.evaluate("() => Array.from(document.querySelectorAll('button')).map((button) => button.textContent).find((text) => text.includes('3D Poser last received'))")
        assert "1024x720" in text, text
        assert "1 posed body" in text, text

        result = {"node": node_info, "status_text": text, "console_errors": errors}
        print(json.dumps(result, indent=2))
        browser.close()
        assert not unexpected_404s, unexpected_404s
        assert not errors, errors


if __name__ == "__main__":
    main()
