import argparse
import json

from playwright.sync_api import sync_playwright


SAMPLE_JS = """() => {
    const item = builtInCharacters()[0];
    const bones = {};
    item.root.traverse((child) => { if (child.isBone) bones[child.name] = child; });
    function world(name) {
        const bone = bones[name];
        return bone ? bone.getWorldPosition(new THREE.Vector3()).toArray() : null;
    }
    function projected(name) {
        const bone = bones[name];
        return bone ? bone.getWorldPosition(new THREE.Vector3()).project(camera).toArray() : null;
    }
    return {
        hips: world('hips'),
        spine: world('spine'),
        chest: world('chest'),
        neck: world('neck'),
        head: world('head'),
        upperarm_l: world('upperarm_l'),
        forearm_l: world('forearm_l'),
        hand_l: world('hand_l'),
        upperarm_r: world('upperarm_r'),
        forearm_r: world('forearm_r'),
        hand_r: world('hand_r'),
        thigh_l: world('thigh_l'),
        shin_l: world('shin_l'),
        foot_l: world('foot_l'),
        thigh_r: world('thigh_r'),
        shin_r: world('shin_r'),
        foot_r: world('foot_r'),
        rootQuaternion: item.root.quaternion.toArray(),
        rootPosition: item.root.position.toArray(),
        screenHead: projected('head'),
        screenFootL: projected('foot_l'),
        screenFootR: projected('foot_r')
    };
}"""


def sub(a, b):
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def length(v):
    return sum(x * x for x in v) ** 0.5


def normalize(v):
    size = length(v)
    return [x / size for x in v]



def point_line_distance(point, start, end):
    sx, sy, sz = start
    ex, ey, ez = end
    px, py, pz = point
    vx, vy, vz = ex - sx, ey - sy, ez - sz
    wx, wy, wz = px - sx, py - sy, pz - sz
    vv = vx * vx + vy * vy + vz * vz
    if vv == 0:
        return length([wx, wy, wz])
    t = max(0, min(1, (wx * vx + wy * vy + wz * vz) / vv))
    cx, cy, cz = sx + vx * t, sy + vy * t, sz + vz * t
    return length([px - cx, py - cy, pz - cz])

CONTROL_PACK_JS = """(pose) => {
    const item = builtInCharacters()[0];
    window.SkeletonRig.applyBuiltinPose(pose);
    if (window.Poser3DFacing?.setFacing) window.Poser3DFacing.setFacing(item, 0, { announce: false });
    window.Poser3DFraming.frameAll();
    const pack = captureRenderControlBundle({ width: 320, height: 240 });
    const person = pack.keypoints.people[0];
    const flat = person?.pose_keypoints_2d || [];
    const points = [];
    for (let index = 0; index < flat.length; index += 3) {
        points.push({ index: index / 3, x: flat[index], y: flat[index + 1], confidence: flat[index + 2] });
    }
    return {
        schema: pack.schema,
        width: pack.width,
        height: pack.height,
        pass_lengths: Object.fromEntries(Object.entries(pack.passes).map(([name, value]) => [name, value.length])),
        people: pack.keypoints.people.length,
        valid_keypoints: points.filter((point) => point.confidence > 0).length,
        in_frame_keypoints: points.filter((point) => point.confidence > 0 && point.x >= 0 && point.x <= pack.width && point.y >= 0 && point.y <= pack.height).length,
        keypoints: points,
        spatial: pack.spatial.objects[0]
    };
}"""


def vertical_component(a, b):
    return normalize(sub(a, b))[1]


def assert_floor_sample(result, pose, sample, validation):
    assert validation and validation.get("ok") is True, {"pose": pose, "validation": validation}
    assert validation.get("target_count", 0) >= 4, {"pose": pose, "validation": validation}
    assert sample["rootPosition"] == result["rest"]["rootPosition"], {"pose": pose, "sample": sample}
    assert sample["rootQuaternion"] == result["rest"]["rootQuaternion"], {"pose": pose, "sample": sample}
    assert sample["hips"][1] < 0.32, {"pose": pose, "hips": sample["hips"]}
    assert abs(vertical_component(sample["head"], sample["hips"])) < 0.38, {
        "pose": pose,
        "hips": sample["hips"],
        "head": sample["head"]
    }
    for foot in ["foot_l", "foot_r"]:
        assert sample[foot][1] < 0.24, {"pose": pose, "foot": foot, "position": sample[foot]}
    for hand in ["hand_l", "hand_r"]:
        assert sample[hand][1] < 0.34, {"pose": pose, "hand": hand, "position": sample[hand]}
    for joint in ["shin_l", "shin_r", "forearm_l", "forearm_r"]:
        assert sample[joint][1] > 0.025, {"pose": pose, "joint": joint, "position": sample[joint]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?floor-lying=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        pose_names = page.evaluate("() => window.SkeletonRig.getBuiltinPoseNames()")
        expected = [
            "Lying Prone", "Lying on Back", "Lying on Side", "Floor Sit / Cross-Legged",
            "Lying Prone (side view)", "Lying on Back (side view)", "Floor Sit / Cross-Legged (three-quarter)"
        ]
        missing = [name for name in expected if name not in pose_names]
        assert not missing, {"missing": missing, "pose_names": pose_names}

        result = {"rest": page.evaluate(SAMPLE_JS), "poses": {}}
        for pose in expected:
            validation = page.evaluate("(pose) => window.SkeletonRig.applyBuiltinPose(pose)", pose)
            page.wait_for_timeout(120)
            sample = page.evaluate(SAMPLE_JS)
            result["poses"][pose] = {"sample": sample, "validation": validation}

        prone = result["poses"]["Lying Prone"]
        assert_floor_sample(result, "Lying Prone", prone["sample"], prone["validation"])
        assert prone["sample"]["head"][2] > prone["sample"]["hips"][2] + 0.32, prone["sample"]
        assert prone["sample"]["foot_l"][2] < prone["sample"]["hips"][2] - 0.38, prone["sample"]
        assert prone["sample"]["foot_r"][2] < prone["sample"]["hips"][2] - 0.38, prone["sample"]
        assert prone["sample"]["foot_l"][2] < prone["sample"]["hips"][2] - 0.65, prone["sample"]
        assert prone["sample"]["foot_r"][2] < prone["sample"]["hips"][2] - 0.65, prone["sample"]
        assert prone["sample"]["hand_l"][2] > prone["sample"]["head"][2], prone["sample"]
        assert prone["sample"]["hand_r"][2] > prone["sample"]["head"][2], prone["sample"]
        for side in ["l", "r"]:
            assert point_line_distance(prone["sample"]["shin_" + side], prone["sample"]["thigh_" + side], prone["sample"]["foot_" + side]) < 0.03, prone["sample"]

        back = result["poses"]["Lying on Back"]
        assert_floor_sample(result, "Lying on Back", back["sample"], back["validation"])
        assert back["sample"]["head"][2] < back["sample"]["hips"][2] - 0.32, back["sample"]
        assert back["sample"]["foot_l"][2] > back["sample"]["hips"][2] + 0.38, back["sample"]
        assert back["sample"]["foot_r"][2] > back["sample"]["hips"][2] + 0.38, back["sample"]
        assert back["sample"]["chest"][1] < 0.24, back["sample"]
        assert back["sample"]["head"][1] < 0.20, back["sample"]
        assert back["sample"]["hips"][1] < 0.15, back["sample"]
        assert abs(back["sample"]["hand_l"][0] - back["sample"]["upperarm_l"][0]) > 0.11, back["sample"]
        assert abs(back["sample"]["hand_r"][0] - back["sample"]["upperarm_r"][0]) > 0.11, back["sample"]
        for side in ["l", "r"]:
            assert point_line_distance(back["sample"]["shin_" + side], back["sample"]["thigh_" + side], back["sample"]["foot_" + side]) < 0.03, back["sample"]

        side = result["poses"]["Lying on Side"]
        assert_floor_sample(result, "Lying on Side", side["sample"], side["validation"])
        assert side["sample"]["head"][0] < side["sample"]["hips"][0] - 0.32, side["sample"]
        assert side["sample"]["foot_l"][0] > side["sample"]["hips"][0] + 0.32, side["sample"]
        assert side["sample"]["foot_r"][0] > side["sample"]["hips"][0] + 0.32, side["sample"]
        assert side["sample"]["foot_l"][0] > side["sample"]["hips"][0] + 0.65, side["sample"]
        assert side["sample"]["foot_r"][0] > side["sample"]["hips"][0] + 0.60, side["sample"]

        readable_variants = {
            "Lying Prone (side view)": "Lying Prone",
            "Lying on Back (side view)": "Lying on Back",
            "Floor Sit / Cross-Legged (three-quarter)": "Floor Sit / Cross-Legged"
        }
        for variant, base_pose in readable_variants.items():
            entry = result["poses"][variant]
            sample = entry["sample"]
            validation = entry["validation"]
            assert validation and validation.get("ok") is True, {"pose": variant, "validation": validation}
            assert sample["rootQuaternion"] != result["rest"]["rootQuaternion"], {"pose": variant, "sample": sample}
            head = sample["screenHead"]
            foot_mid = [(sample["screenFootL"][axis] + sample["screenFootR"][axis]) / 2 for axis in range(3)]
            screen_dx = abs(head[0] - foot_mid[0])
            screen_dy = abs(head[1] - foot_mid[1])
            if variant.startswith("Lying"):
                assert screen_dx > 0.45 and screen_dx > screen_dy * 1.5, {
                    "pose": variant,
                    "screen_dx": screen_dx,
                    "screen_dy": screen_dy,
                    "head": head,
                    "foot_mid": foot_mid,
                    "base_pose": base_pose
                }

        cross = result["poses"]["Floor Sit / Cross-Legged"]
        validation = cross["validation"]
        sample = cross["sample"]
        assert validation and validation.get("ok") is True, {"pose": "Floor Sit / Cross-Legged", "validation": validation}
        assert sample["hips"][1] < 0.46, sample
        assert vertical_component(sample["head"], sample["hips"]) > 0.68, sample
        assert sample["foot_l"][2] > sample["hips"][2] + 0.08, sample
        assert sample["foot_r"][2] > sample["hips"][2] + 0.08, sample
        assert sample["foot_l"][0] < sample["hips"][0], sample
        assert sample["foot_r"][0] > sample["hips"][0], sample
        assert sample["hand_l"][1] < sample["head"][1], sample
        assert sample["hand_r"][1] < sample["head"][1], sample

        control_packs = {}
        for pose in ["Lying Prone", "Lying on Back", "Lying on Side", "Floor Sit / Cross-Legged"]:
            pack = page.evaluate(CONTROL_PACK_JS, pose)
            control_packs[pose] = pack
            assert pack["schema"] == "poser3d-control-pack/v1", {"pose": pose, "pack": pack}
            assert pack["people"] == 1, {"pose": pose, "pack": pack}
            assert len(pack["keypoints"]) == 18, {"pose": pose, "pack": pack}
            assert pack["valid_keypoints"] >= 17, {"pose": pose, "pack": pack}
            assert pack["in_frame_keypoints"] == pack["valid_keypoints"], {"pose": pose, "pack": pack}
            required_central = [1, 2, 5, 8, 11]
            missing_central = [point["index"] for point in pack["keypoints"] if point["index"] in required_central and point["confidence"] <= 0]
            assert missing_central == [], {"pose": pose, "missing_central": missing_central, "pack": pack}
            assert pack["spatial"]["in_frame"] is True, {"pose": pose, "pack": pack}
            assert pack["spatial"]["screen_bbox"]["width"] > 20, {"pose": pose, "pack": pack}
            assert pack["spatial"]["screen_bbox"]["height"] > 20, {"pose": pose, "pack": pack}
            for pass_name in ["shaded_mesh", "openpose", "depth", "normal", "line_art", "label_id"]:
                assert pack["pass_lengths"][pass_name] > 1000, {"pose": pose, "pass": pass_name, "pack": pack}
        result["control_packs"] = control_packs

        body_matrix = {}
        race_regressions = {}
        for body in ["female", "male", "female_realistic", "male_realistic", "child"]:
            page.select_option("#body-selector", body)
            page.wait_for_function("""(body) => {
                const metadata = window.Poser3DSceneMetadata?.build?.('body-matrix-wait');
                const characters = metadata?.objects?.filter((object) => object.is_character) || [];
                return characters.length > 0 && characters.every((object) => object.body_variant === body);
            }""", arg=body, timeout=15000)
            validation = page.evaluate("() => window.SkeletonRig.applyBuiltinPose('Lying Prone')")
            page.wait_for_timeout(1100)
            race_sample = page.evaluate(SAMPLE_JS)
            race_regressions[body] = {"validation": validation, "sample": race_sample}
            assert race_sample["hips"][1] < 0.24 and abs(vertical_component(race_sample["head"], race_sample["hips"])) < 0.38, {
                "body": body,
                "regression": "body-switch pose restore overrode a newer pose",
                "sample": race_sample
            }
            body_matrix[body] = {}
            for pose in ["Lying Prone", "Lying on Back", "Lying on Side", "Floor Sit / Cross-Legged"]:
                validation = page.evaluate("(pose) => window.SkeletonRig.applyBuiltinPose(pose)", pose)
                page.wait_for_timeout(60)
                sample = page.evaluate(SAMPLE_JS)
                body_matrix[body][pose] = {"validation": validation, "sample": sample}
                assert validation and validation.get("ok") is True, {"body": body, "pose": pose, "validation": validation}
                if pose in ["Lying Prone", "Lying on Back"]:
                    for side in ["l", "r"]:
                        deviation = point_line_distance(sample["shin_" + side], sample["thigh_" + side], sample["foot_" + side])
                        assert deviation < 0.03, {"body": body, "pose": pose, "side": side, "deviation": deviation, "sample": sample}
        result["body_matrix"] = body_matrix
        result["race_regressions"] = race_regressions

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
