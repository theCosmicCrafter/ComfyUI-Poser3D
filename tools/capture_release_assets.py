import argparse
import base64
import json
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright


def decode_data_url(data_url):
    return Image.open(BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).convert("RGB")


def parse_color(value, fallback):
    if isinstance(value, str) and len(value) == 7 and value.startswith("#"):
        return tuple(int(value[index:index + 2], 16) for index in (1, 3, 5))
    return fallback


def labeled_tile(image, label, size=256):
    tile = Image.new("RGB", (size, size + 28), (18, 18, 22))
    resized = image.copy()
    resized.thumbnail((size, size), Image.Resampling.LANCZOS)
    x = (size - resized.width) // 2
    y = (size - resized.height) // 2
    tile.paste(resized, (x, y))
    draw = ImageDraw.Draw(tile)
    draw.text((8, size + 7), label, fill=(235, 238, 245))
    return tile


def contact_sheet(tiles, output):
    columns = 3
    rows = (len(tiles) + columns - 1) // columns
    width, height = tiles[0].size
    sheet = Image.new("RGB", (columns * width, rows * height), (10, 10, 12))
    for index, tile in enumerate(tiles):
        sheet.paste(tile, ((index % columns) * width, (index // columns) * height))
    sheet.save(output, optimize=True)


def main():
    parser = argparse.ArgumentParser(description="Capture Poser3D release screenshots and control-pass examples from a running ComfyUI instance.")
    parser.add_argument("--url", default="http://127.0.0.1:8188/poser3d_ui/index.html")
    parser.add_argument("--out", default=str(Path(__file__).resolve().parents[1] / "docs" / "images"))
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    console_errors = []

    with sync_playwright() as playwright:
        # Headless Chromium's default GPU path can report false WebGL
        # validation failures under SwiftShader; use the deterministic software path.
        browser = playwright.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda exc: console_errors.append(str(exc)))
        page.goto(args.url)
        page.wait_for_load_state("networkidle")
        page.wait_for_selector("#quickstart-overlay.active", timeout=7000)
        page.screenshot(path=str(out / "quick-start.png"))
        page.click("#btn-quickstart-close")

        page.select_option("#character-count", "3")
        page.wait_for_function("document.querySelectorAll('#scene-list .scene-item').length === 3", timeout=15000)
        validation = page.evaluate(
            """() => {
                const chars = builtInCharacters().sort((a, b) => a.characterIndex - b.characterIndex);
                const setup = [
                    { pose: 'Walking', yaw: 0, position: [-0.78, 0.10] },
                    { pose: 'Seated (three-quarter)', yaw: 45, position: [0.0, -0.08] },
                    { pose: 'Waving', yaw: 180, position: [0.78, 0.02] },
                ];
                const validations = [];
                chars.forEach((item, index) => {
                    const cfg = setup[index];
                    item.root.position.set(cfg.position[0], item.root.position.y, cfg.position[1]);
                    item.root.rotation.set(0, 0, 0);
                    item.root.updateMatrixWorld(true);
                    setActiveItem(item);
                    window.SkeletonRig.applyBuiltinPose(cfg.pose);
                    window.Poser3DFacing.setFacing(item, cfg.yaw, { announce: false });
                    validations.push({
                        index: item.characterIndex,
                        pose: cfg.pose,
                        ok: window.SkeletonRig.getLastBuiltinPoseValidation()?.ok === true,
                    });
                });
                setActiveItem(chars[0]);
                controls.target.set(0, 0.9, 0);
                camera.position.set(0, 1.2, 6.35);
                camera.lookAt(controls.target);
                controls.update();
                scene.updateMatrixWorld(true);
                renderer.render(scene, camera);
                return validations;
            }"""
        )
        page.wait_for_timeout(500)
        page.screenshot(path=str(out / "editor-multi-character.png"))

        bundle = page.evaluate(
            """() => window.Poser3DControlPasses.capture({
                scene,
                camera,
                renderer,
                registry: sceneRegistry,
                width: 1024,
                height: 1024
            })"""
        )
        browser.close()

    passes = {name: decode_data_url(data_url) for name, data_url in bundle["passes"].items()}
    for name, image in passes.items():
        image.save(out / f"control-{name.replace('_', '-')}.png", optimize=True)

    label_arr = np.array(passes["label_id"])
    labels = np.rint(label_arr[:, :, 0]).astype(np.int32)
    height, width = labels.shape
    color_arr = np.zeros((height, width, 3), dtype=np.uint8)
    union = np.zeros((height, width), dtype=bool)
    mask_images = []
    fallbacks = [(72, 220, 255), (255, 92, 168), (132, 255, 120), (255, 196, 64)]
    for index, entry in enumerate(bundle["objects"]):
        label = int(entry.get("label", index + 1))
        mask = labels == label
        union |= mask
        color_arr[mask] = parse_color(entry.get("color"), fallbacks[index % len(fallbacks)])
        mask_images.append((entry.get("name", f"object {label}"), Image.fromarray((mask * 255).astype(np.uint8)).convert("RGB")))
    color_id = Image.fromarray(color_arr)
    alpha = Image.fromarray((union * 255).astype(np.uint8)).convert("RGB")
    color_id.save(out / "control-color-id.png", optimize=True)
    alpha.save(out / "control-alpha-mask.png", optimize=True)

    tiles = [
        labeled_tile(passes["shaded_mesh"], "shaded mesh"),
        labeled_tile(passes["openpose"], "OpenPose"),
        labeled_tile(passes["depth"], "depth"),
        labeled_tile(passes["normal"], "normal"),
        labeled_tile(color_id, "color ID"),
        labeled_tile(alpha, "alpha mask"),
    ]
    tiles.extend(labeled_tile(image, f"object mask: {name}", size=256) for name, image in mask_images[:3])
    contact_sheet(tiles[:9], out / "control-pass-matrix.png")

    report = {
        "outputs": sorted(path.name for path in out.iterdir() if path.is_file()),
        "pose_validations": validation,
        "people_count": len(bundle.get("keypoints", {}).get("people", [])),
        "console_errors": console_errors,
    }
    print(json.dumps(report, indent=2))
    if console_errors or len(bundle.get("keypoints", {}).get("people", [])) != 3:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
