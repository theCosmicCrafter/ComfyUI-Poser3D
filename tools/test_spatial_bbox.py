import argparse
import base64
import json
from io import BytesIO

from PIL import Image
from playwright.sync_api import sync_playwright


CAPTURE_AND_EXPECT = """() => {
    const item = sceneRegistry.find((entry) => entry.name === 'bbox_fixture');
    const capture = (target = item) => window.Poser3DControlPasses.capture({
        scene,
        camera,
        renderer,
        registry: [target],
        width: targetWidth,
        height: targetHeight
    });
    const expectedFor = () => {
        item.root.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(item.root);
        const corners = [];
        for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
                for (const z of [box.min.z, box.max.z]) {
                    const ndc = new THREE.Vector3(x, y, z).project(camera);
                    corners.push([(ndc.x + 1) * targetWidth / 2, (1 - ndc.y) * targetHeight / 2]);
                }
            }
        }
        const xs = corners.map((point) => point[0]);
        const ys = corners.map((point) => point[1]);
        return {
            world_min: [box.min.x, box.min.y, box.min.z],
            world_max: [box.max.x, box.max.y, box.max.z],
            x0: Math.min(...xs),
            y0: Math.min(...ys),
            x1: Math.max(...xs),
            y1: Math.max(...ys)
        };
    };
    const first = capture();
    const firstExpected = expectedFor();
    camera.position.set(3.2, 4.1, 7.4);
    controls.target.set(0.4, 0.8, -0.2);
    camera.fov = 48;
    camera.updateProjectionMatrix();
    camera.lookAt(controls.target);
    const second = capture();
    const secondExpected = expectedFor();
    const metadataObject = window.Poser3DSceneMetadata.build('bbox-test').objects.find((object) => object.name === 'bbox_fixture') || null;
    const character = builtInCharacters()[0];
    item.root.visible = false;
    character.root.visible = true;
    character.root.position.set(1.0, 0, -0.5);
    character.root.updateMatrixWorld(true);
    const person = capture(character);
    return {
        first,
        firstExpected,
        second,
        secondExpected,
        person,
        metadataObject,
        width: targetWidth,
        height: targetHeight
    };
}"""


def close_enough(actual, expected, tolerance=0.75):
    return abs(actual - expected) <= tolerance


def label_mask_bbox(data_url, label):
    encoded = data_url.split(",", 1)[1]
    image = Image.open(BytesIO(base64.b64decode(encoded))).convert("RGB")
    pixels = image.load()
    xs = []
    ys = []
    for y in range(image.height):
        for x in range(image.width):
            if pixels[x, y][0] == label:
                xs.append(x)
                ys.append(y)
    if not xs:
        return None
    return {"x0": min(xs), "y0": min(ys), "x1": max(xs) + 1, "y1": max(ys) + 1}


def assert_visual_mask_inside_spatial(bundle, label=1, tolerance=2.5):
    spatial = (bundle.get("spatial", {}).get("objects") or [{}])[0]
    screen = spatial.get("screen_bbox") or {}
    mask = label_mask_bbox(bundle["passes"]["label_id"], label)
    assert mask, "label pass has no visible object pixels"
    for key in ("x0", "y0", "x1", "y1"):
        assert key in screen, (screen, mask)
    assert mask["x0"] >= screen["x0"] - tolerance, (screen, mask)
    assert mask["y0"] >= screen["y0"] - tolerance, (screen, mask)
    assert mask["x1"] <= screen["x1"] + tolerance, (screen, mask)
    assert mask["y1"] <= screen["y1"] + tolerance, (screen, mask)
    return mask


def assert_spatial_matches(spatial, expected, label):
    assert spatial, f"{label}: missing spatial metadata"
    screen = spatial.get("screen_bbox") or {}
    world = spatial.get("world_bbox") or {}
    for axis, actual in enumerate(world.get("min") or []):
        assert close_enough(actual, expected["world_min"][axis], 0.02), (label, world, expected)
    for axis, actual in enumerate(world.get("max") or []):
        assert close_enough(actual, expected["world_max"][axis], 0.02), (label, world, expected)
    for key in ("x0", "y0", "x1", "y1"):
        assert close_enough(screen.get(key, 999999), expected[key]), (label, key, screen, expected)
    assert close_enough(screen["width"], screen["x1"] - screen["x0"], 0.002), (label, screen)
    assert close_enough(screen["height"], screen["y1"] - screen["y0"], 0.002), (label, screen)
    assert close_enough(screen["center"][0], (screen["x0"] + screen["x1"]) / 2, 0.002), (label, screen)
    assert close_enough(screen["center"][1], (screen["y0"] + screen["y1"]) / 2, 0.002), (label, screen)
    normalized = spatial.get("normalized_bbox") or {}
    depth = spatial.get("depth_range") or {}
    assert 0 <= normalized.get("x0", -1) <= 1 or screen["x0"] < 0, (label, normalized)
    assert depth.get("near", 0) > 0 and depth.get("far", 0) >= depth.get("near", 0), (label, depth)
    assert len(spatial.get("corners_screen") or []) == 8, (label, spatial)
    assert spatial.get("visible") is True, (label, spatial)
    assert spatial.get("semantic_tag") == "object", (label, spatial)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    result = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?spatial-bbox=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.click('[data-dock-tab="camera"]')
        page.select_option("#res-selector", "1024x720")
        page.wait_for_timeout(250)

        page.evaluate("""() => {
            builtInCharacters().forEach((entry) => { entry.root.visible = false; });
            const geometry = new THREE.BoxGeometry(1.0, 2.0, 0.5);
            const material = new THREE.MeshBasicMaterial({ color: 0x3366ff });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.y = 1.0;
            const root = new THREE.Group();
            root.name = 'bbox_fixture_root';
            root.add(mesh);
            root.position.set(0.75, 0, -0.5);
            scene.add(root);
            registerObject(root, 'bbox_fixture');
        }""")
        result = page.evaluate(CAPTURE_AND_EXPECT)
        browser.close()

    assert result["first"].get("spatial"), "control bundle lacks spatial metadata"
    assert result["first"]["spatial"]["schema"] == "poser3d-spatial/v1", result["first"]["spatial"]
    assert result["first"]["spatial"]["width"] == result["width"], result["first"]["spatial"]
    assert result["first"]["spatial"]["height"] == result["height"], result["first"]["spatial"]
    assert len(result["first"]["spatial"].get("objects") or []) == 1, result["first"]["spatial"]
    spatial = result["first"]["spatial"]["objects"][0]
    assert spatial.get("object_name") == "bbox_fixture", spatial
    assert result["first"]["objects"][0].get("spatial"), "object manifest entry lacks spatial metadata"
    assert_spatial_matches(spatial, result["firstExpected"], "initial camera")
    assert_spatial_matches(result["first"]["objects"][0]["spatial"], result["firstExpected"], "initial manifest object")

    assert len(result["second"]["spatial"].get("objects") or []) == 1, result["second"]["spatial"]
    assert_spatial_matches(result["second"]["spatial"]["objects"][0], result["secondExpected"], "moved camera/lens")
    assert result["metadataObject"], "scene metadata missing fixture object"
    assert_spatial_matches(result["metadataObject"].get("spatial"), result["secondExpected"], "scene metadata")

    first_mask = assert_visual_mask_inside_spatial(result["first"])
    assert abs(first_mask["x0"] - spatial["screen_bbox"]["x0"]) <= 3.5, (first_mask, spatial["screen_bbox"])
    assert abs(first_mask["x1"] - spatial["screen_bbox"]["x1"]) <= 3.5, (first_mask, spatial["screen_bbox"])

    person_spatial = result["person"]["spatial"]["objects"][0]
    person_mask = assert_visual_mask_inside_spatial(result["person"])
    assert person_spatial["semantic_tag"] == "character", person_spatial
    person_height = person_spatial["world_bbox"]["max"][1] - person_spatial["world_bbox"]["min"][1]
    assert 1.3 <= person_height <= 2.2, person_spatial["world_bbox"]
    assert person_spatial["screen_bbox"]["width"] > 10 and person_spatial["screen_bbox"]["height"] > 30, person_spatial

    result["console_errors"] = errors
    print(json.dumps({
        "first_screen_bbox": spatial["screen_bbox"],
        "first_visual_mask_bbox": first_mask,
        "second_screen_bbox": result["second"]["spatial"]["objects"][0]["screen_bbox"],
        "metadata_screen_bbox": result["metadataObject"]["spatial"]["screen_bbox"],
        "person_screen_bbox": person_spatial["screen_bbox"],
        "person_visual_mask_bbox": person_mask,
        "console_errors": errors,
    }, indent=2))
    assert not errors, errors


if __name__ == "__main__":
    main()
