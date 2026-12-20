import argparse
import base64
import json
import os
from io import BytesIO

import requests
from PIL import Image
from playwright.sync_api import sync_playwright


def ignorable_console_noise(text):
    return (
        "cloud.comfy.org" in text
        or "api.comfy.org" in text
        or "sentry.io" in text
        or "ingest.us.sentry.io" in text
        or "huggingface.co/Comfy-Org" in text
        or "comfy.templates.json" in text
        or "favicon.ico" in text
        or "Failed to fetch queue:" in text
        or "Failed to fetch history:" in text
        or text == "Failed to load resource: the server responded with a status of 404 (Not Found)"
    )


def ignorable_404(url):
    return "comfy.templates.json" in url or "favicon.ico" in url


def png_data_url(width=8, height=6):
    buffer = BytesIO()
    Image.new("RGB", (width, height), (20, 80, 120)).save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def rect_of(element_handle):
    return element_handle.evaluate("""(el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, visible: rect.width > 1 && rect.height > 1 };
    }""")


def wait_for_host(page):
    page.wait_for_function(
        "typeof window.app === 'object' && window.app.graph && window.LiteGraph && window.app.extensionManager?.setting",
        timeout=60000,
    )
    page.wait_for_timeout(1000)


def poser_frame(page):
    matches = [frame for frame in page.frames if "/poser3d_ui/" in frame.url]
    return matches[-1] if matches else None


def wait_for_editor(page, timeout=20000):
    page.wait_for_selector("iframe[src*='/poser3d_ui/']", state="visible", timeout=15000)
    page.wait_for_function(
        """() => {
            const iframe = document.querySelector("iframe[src*='/poser3d_ui/']");
            return iframe?.contentWindow?.document?.readyState === 'complete';
        }""",
        timeout=15000,
    )
    frame = poser_frame(page)
    assert frame is not None, "3D Poser iframe frame was not registered with Playwright"
    frame.wait_for_function("typeof builtInCharacters === 'function' && builtInCharacters().length >= 1", timeout=timeout)
    page.wait_for_timeout(500)
    return frame


def create_poser_node(page):
    node_id = page.evaluate("""() => {
        window.app.graph.clear();
        const node = window.LiteGraph.createNode('Poser3D');
        node.pos = [-260, 120];
        window.app.graph.add(node);
        return String(node.id);
    }""")
    page.wait_for_timeout(700)
    return node_id


def host_metrics(page):
    return page.evaluate("""() => {
        const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
        const widgets = Object.fromEntries((node.widgets || []).map((widget) => [widget.name, {
            type: widget.type,
            y: widget.y,
            computedHeight: widget.computedHeight,
            elementType: widget.element?.tagName || null,
            hasComputeLayoutSize: 'computeLayoutSize' in widget,
            hasComputeSize: !!widget.computeSize,
        }]));
        return {
            node_id: String(node.id),
            node_size: [...node.size],
            node_bounding: Array.from(node.getBounding()),
            widgets,
            scene_state_saved: !!node.properties?.poser3d_scene_state,
            vue_setting: window.app.extensionManager.setting.get('Comfy.VueNodes.Enabled'),
        };
    }""")


def measure_mode(base_url, vue_enabled, screenshot_path):
    errors = []
    unexpected_404s = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1400, "height": 1000})
        page.on("console", lambda message: errors.append(message.text) if message.type == "error" and not ignorable_console_noise(message.text) else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: unexpected_404s.append(response.url) if response.status == 404 and not ignorable_404(response.url) else None)
        page.goto(base_url + "/", timeout=30000)
        wait_for_host(page)
        page.evaluate("async (enabled) => { await window.app.extensionManager.setting.set('Comfy.VueNodes.Enabled', enabled); }", vue_enabled)
        page.reload(timeout=30000)
        wait_for_host(page)
        node_id = create_poser_node(page)
        frame = wait_for_editor(page)

        iframe = page.locator("iframe[src*='/poser3d_ui/']").first
        button = page.locator("button", has_text="Check last send").first
        iframe_rect = rect_of(iframe.element_handle())
        button_rect = rect_of(button.element_handle())
        metrics = host_metrics(page)
        handshake_node_id = frame.evaluate("() => typeof ensureNodeId === 'function' ? ensureNodeId() : ''")

        assert metrics["vue_setting"] is vue_enabled, metrics
        assert metrics["node_id"] == node_id, metrics
        assert handshake_node_id == node_id, {"handshake_node_id": handshake_node_id, "node_id": node_id}
        assert metrics["widgets"]["Poser3DStatus"]["elementType"] == "BUTTON", metrics
        assert metrics["widgets"]["Poser3DViewer"]["elementType"] == "IFRAME", metrics

        status_height = metrics["widgets"]["Poser3DStatus"]["computedHeight"]
        viewer_height = metrics["widgets"]["Poser3DViewer"]["computedHeight"]
        assert status_height <= 32, {
            "mode": "vue" if vue_enabled else "legacy",
            "failure": "status row must remain compact; the iframe, not the status button, should absorb spare vertical space",
            "status_height": status_height,
            "viewer_height": viewer_height,
            "metrics": metrics,
            "button_rect": button_rect,
        }
        assert viewer_height >= 500, {"mode": vue_enabled, "viewer_height": viewer_height, "metrics": metrics}
        assert button_rect["visible"] is True, {"button_rect": button_rect, "metrics": metrics}
        assert iframe_rect["visible"] is True, {"iframe_rect": iframe_rect, "metrics": metrics}
        assert button_rect["height"] <= 40, {"button_rect": button_rect, "metrics": metrics}
        assert iframe_rect["height"] >= 420, {"iframe_rect": iframe_rect, "metrics": metrics}

        if vue_enabled:
            page.evaluate("""() => {
                const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
                node.setSize([720, 500]);
            }""")
            page.wait_for_timeout(700)
            resize_handle = page.locator('[data-node-type="Poser3D"] [data-corner="SE"]').first
            handle_box = resize_handle.bounding_box()
            assert handle_box, "Vue Nodes 2.0 resize handle was not measurable"
            center_x = handle_box["x"] + handle_box["width"] / 2
            center_y = handle_box["y"] + handle_box["height"] / 2
            hit = page.evaluate(
                """({ x, y }) => {
                    const element = document.elementFromPoint(x, y);
                    return element?.closest?.('[data-corner]')?.getAttribute('data-corner') || element?.tagName || '';
                }""",
                {"x": center_x, "y": center_y},
            )
            assert hit == "SE", {"hit": hit, "handle_box": handle_box}
            page.mouse.move(center_x, center_y)
            page.mouse.down()
            page.mouse.move(center_x - 500, center_y, steps=8)
            page.mouse.up()
            page.wait_for_timeout(700)
            interactive_size = host_metrics(page)["node_size"]
            assert interactive_size[0] < 720, interactive_size
            assert interactive_size[0] >= 440, interactive_size
            assert interactive_size[1] >= 480, interactive_size

        page.evaluate("""() => {
            const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
            node.setSize([300, 200]);
        }""")
        page.wait_for_function(
            """() => {
                const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
                return node.size[0] >= 440 && node.size[1] >= 480;
            }""",
            timeout=5000,
        )

        frame.evaluate("() => window.SkeletonRig.applyBuiltinPose('Walking')")
        page.wait_for_timeout(300)
        pose_probe_before = frame.evaluate("""() => {
            const item = builtInCharacters()[0];
            const bones = [];
            item.root.traverse((object) => {
                if (object.isBone && /^(thigh|shin|upperarm|forearm)_(l|r)$/i.test(object.name)) {
                    bones.push({ name: object.name, quaternion: object.quaternion.toArray(), position: object.position.toArray() });
                }
            });
            return bones;
        }""")
        scene_pose_label = frame.evaluate(
            """(nodeId) => {
                const scene = window.Poser3DSceneMetadata.build(nodeId, { includePortableAssets: true });
                window.parent.postMessage({ type: 'poser3d:scene_state', scene }, '*');
                return scene.objects?.[0]?.pose_label || null;
            }""",
            node_id,
        )
        assert scene_pose_label == "Walking", scene_pose_label
        page.wait_for_function(
            """() => {
                const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
                return String(node.properties?.poser3d_scene_state || '').includes('Walking');
            }""",
            timeout=5000,
        )

        serialized = page.evaluate("() => window.app.graph.serialize()")
        serialized["nodes"][0]["size"] = [200, 150]
        page.evaluate(
            """(workflow) => {
                window.app.graph.clear();
                window.app.graph.configure(workflow);
            }""",
            serialized,
        )
        page.wait_for_timeout(1200)
        frame = wait_for_editor(page)
        page.wait_for_function(
            """() => {
                const node = window.app.graph._nodes.find((entry) => entry.type === 'Poser3D');
                return node && node.size[0] >= 440 && node.size[1] >= 480;
            }""",
            timeout=8000,
        )
        frame.wait_for_function(
            "typeof builtInCharacters === 'function' && builtInCharacters()[0]?.poseLabel === 'Walking'",
            timeout=20000,
        )
        pose_probe_after = frame.evaluate("""() => {
            const item = builtInCharacters()[0];
            const bones = [];
            item.root.traverse((object) => {
                if (object.isBone && /^(thigh|shin|upperarm|forearm)_(l|r)$/i.test(object.name)) {
                    bones.push({ name: object.name, quaternion: object.quaternion.toArray(), position: object.position.toArray() });
                }
            });
            return bones;
        }""")
        before_by_name = {bone["name"]: bone for bone in pose_probe_before}
        after_by_name = {bone["name"]: bone for bone in pose_probe_after}
        assert before_by_name and set(before_by_name) == set(after_by_name), {"before": pose_probe_before, "after": pose_probe_after}
        quaternion_deltas = {}
        for name, before in before_by_name.items():
            after = after_by_name[name]
            quaternion_deltas[name] = sum(abs(a - b) for a, b in zip(before["quaternion"], after["quaternion"]))
        assert max(quaternion_deltas.values()) < 0.02, quaternion_deltas
        restored_metrics = host_metrics(page)
        assert restored_metrics["scene_state_saved"] is True, restored_metrics

        status_metadata = {
            "schema": "poser3d-scene/v1",
            "render": {"width": 1024, "height": 720},
            "objects": [{"name": "Female mannequin", "is_character": True, "visible": True}],
            "control_pack": {"object_count": 1, "people_count": 1, "passes": ["openpose", "depth"]},
            "send_report": {"sent_at": "2026-12-19T14:40:00.000Z", "validation": {"errors": [], "warnings": []}},
        }
        response = requests.post(
            base_url + "/Poser3D",
            json={"image_base64": png_data_url(), "background_base64": "", "scene": status_metadata, "node_id": restored_metrics["node_id"]},
            timeout=10,
        )
        response.raise_for_status()
        page.locator("button", has_text="Check last send").first.click()
        page.wait_for_function(
            "Array.from(document.querySelectorAll('button')).some((button) => button.textContent.includes('3D Poser last received'))",
            timeout=10000,
        )
        status_text = page.evaluate("() => Array.from(document.querySelectorAll('button')).map((button) => button.textContent).find((text) => text.includes('3D Poser last received'))")
        assert "1024x720" in status_text, status_text
        assert "1 posed body" in status_text, status_text

        final_iframe = page.locator("iframe[src*='/poser3d_ui/']").first
        final_iframe_rect = rect_of(final_iframe.element_handle())
        assert final_iframe_rect["visible"] is True, final_iframe_rect

        quickstart_active = frame.evaluate("() => document.getElementById('quickstart-overlay')?.classList.contains('active') === true")
        if not quickstart_active:
            frame.locator("#btn-quickstart").click()
            frame.wait_for_function("document.getElementById('quickstart-overlay')?.classList.contains('active') === true", timeout=5000)
        frame.locator("#btn-quickstart-close").click()
        frame.wait_for_function("document.getElementById('quickstart-overlay')?.classList.contains('active') === false", timeout=5000)
        page.wait_for_timeout(350)

        os.makedirs(os.path.dirname(screenshot_path), exist_ok=True)
        page.screenshot(path=screenshot_path, full_page=False)
        browser.close()

    assert not unexpected_404s, unexpected_404s
    assert not errors, errors
    return {
        "node_id": node_id,
        "metrics": metrics,
        "restored_metrics": restored_metrics,
        "button_rect": button_rect,
        "iframe_rect": iframe_rect,
        "final_iframe_rect": final_iframe_rect,
        "status_text": status_text,
        "screenshot": screenshot_path,
    }


def read_setting(base_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page()
        page.goto(base_url + "/", timeout=30000)
        wait_for_host(page)
        value = page.evaluate("() => window.app.extensionManager.setting.get('Comfy.VueNodes.Enabled')")
        browser.close()
        return bool(value)


def restore_setting(base_url, value):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page()
        page.goto(base_url + "/", timeout=30000)
        wait_for_host(page)
        page.evaluate("async (enabled) => { await window.app.extensionManager.setting.set('Comfy.VueNodes.Enabled', enabled); }", value)
        browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    parser.add_argument("--output-dir", default="test-results/nodes2-compat")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    object_info_response = requests.get(base_url + "/api/object_info", timeout=10)
    object_info_response.raise_for_status()
    object_info = object_info_response.json()
    expected_nodes = [
        "Poser3D",
        "Poser3DControlPackExpander",
        "Poser3DMaskSelector",
        "Poser3DKeypointFormatter",
        "Poser3DKreaPoseRenderer",
        "Poser3DRegionComposer",
        "Poser3DControlPackInfo",
        "Poser3DSceneData",
        "Poser3DPoseControlLoader",
        "Poser3DPoseControlEncode",
        "Poser3DPoseControlApply",
    ]
    missing_nodes = [name for name in expected_nodes if name not in object_info]
    assert not missing_nodes, missing_nodes
    assert object_info["Poser3D"]["output"][-1] == "POSER3D_CONTROL_PACK", object_info["Poser3D"]

    original = read_setting(base_url)
    result = {"original_vue_setting": original, "registered_nodes": expected_nodes, "modes": {}}
    try:
        for enabled in [False, True]:
            mode = "vue" if enabled else "legacy"
            result["modes"][mode] = measure_mode(
                base_url,
                enabled,
                os.path.join(args.output_dir, f"host-{mode}.png"),
            )
    finally:
        restore_setting(base_url, original)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
