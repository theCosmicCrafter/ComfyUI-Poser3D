import argparse
import base64
import io

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright


def decode_pass(pack, name):
    data = pack["passes"][name]
    return np.array(Image.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1]))).convert("RGB"))


def dilate(mask, radius):
    out = np.zeros_like(mask, dtype=bool)
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            shifted = np.zeros_like(mask, dtype=bool)
            y0 = max(0, dy)
            y1 = min(mask.shape[0], mask.shape[0] + dy)
            x0 = max(0, dx)
            x1 = min(mask.shape[1], mask.shape[1] + dx)
            sy0 = max(0, -dy)
            sy1 = sy0 + (y1 - y0)
            sx0 = max(0, -dx)
            sx1 = sx0 + (x1 - x0)
            if y1 > y0 and x1 > x0:
                shifted[y0:y1, x0:x1] = mask[sy0:sy1, sx0:sx1]
            out |= shifted
    return out


def bbox(mask):
    ys, xs = np.where(mask)
    if not len(xs):
        return None
    return [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]


def capture(page):
    page.evaluate("""() => {
        window.Poser3DFraming?.frameAll?.();
    }""")
    return page.evaluate("""() => captureRenderControlBundle({ width: 256, height: 256 })""")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(args.base_url.rstrip("/") + "/poser3d_ui/index.html?line-art=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)
        page.evaluate("""() => window.SkeletonRig.applyBuiltinPose('A-Pose / Relaxed')""")

        pack = capture(page)
        assert pack["schema"] == "poser3d-control-pack/v1", pack["schema"]
        for name in ("shaded_mesh", "openpose", "depth", "normal", "line_art", "label_id"):
            assert isinstance(pack["passes"].get(name), str) and len(pack["passes"][name]) > 1000, name

        line = decode_pass(pack, "line_art")
        depth = decode_pass(pack, "depth")
        normal = decode_pass(pack, "normal")
        assert line.shape == (256, 256, 3), line.shape
        assert depth.shape == line.shape and normal.shape == line.shape

        gray = line.mean(axis=2)
        dark = gray < 128
        dark_fraction = float(dark.mean())
        assert 0.005 < dark_fraction < 0.12, dark_fraction
        corners = [gray[0, 0], gray[0, -1], gray[-1, 0], gray[-1, -1]]
        assert min(corners) > 245, corners

        foreground = depth.mean(axis=2) > 3
        near_foreground = dilate(foreground, 2)
        inside_fraction = float((dark & near_foreground).sum() / max(1, dark.sum()))
        assert inside_fraction > 0.95, inside_fraction

        line_bbox = bbox(dark)
        depth_bbox = bbox(foreground)
        assert line_bbox and depth_bbox, {"line": line_bbox, "depth": depth_bbox}
        edge_delta = max(abs(a - b) for a, b in zip(line_bbox, depth_bbox))
        assert edge_delta <= 3, {"line": line_bbox, "depth": depth_bbox, "delta": edge_delta}

        page.evaluate("""() => window.SkeletonRig.applyBuiltinPose('T-Pose / Neutral')""")
        posed_pack = capture(page)
        posed_line = decode_pass(posed_pack, "line_art")
        mean_delta = float(np.abs(posed_line.astype(np.float32) - line.astype(np.float32)).mean())
        assert mean_delta > 1.0, mean_delta

        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    main()
