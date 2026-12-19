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
    function dist(a, b) {
        return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }
    function sub(a, b) {
        return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    }
    function normalize(v) {
        const length = Math.hypot(v[0], v[1], v[2]);
        return length > 1e-8 ? [v[0] / length, v[1] / length, v[2] / length] : null;
    }
    function segment(a, b) {
        return normalize(sub(b, a));
    }
    function cross(a, b) {
        return [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]
        ];
    }
    const leftWrist = world('hand_l');
    const rightWrist = world('hand_r');
    const leftIndexBase = world('lefthandindex1');
    const leftPinkyBase = world('lefthandpinky1');
    const sample = {
        leftIndexReach: dist(leftWrist, world('lefthandindex3')),
        leftMiddleReach: dist(leftWrist, world('lefthandmiddle3')),
        rightIndexReach: dist(rightWrist, world('righthandindex3')),
        rightMiddleReach: dist(rightWrist, world('righthandmiddle3')),
        hands: { left: leftWrist, right: rightWrist },
        fingertips: {
            leftMiddle: world('lefthandmiddle3'),
            rightMiddle: world('righthandmiddle3'),
            leftIndex: world('lefthandindex3'),
            rightIndex: world('righthandindex3'),
            leftPinky: world('lefthandpinky3'),
            rightPinky: world('righthandpinky3'),
            leftThumb: world('lefthandthumb3'),
            rightThumb: world('righthandthumb3')
        },
        rotations: {
            leftMiddle1: bones['lefthandmiddle1']?.rotation.x || 0,
            rightMiddle1: bones['righthandmiddle1']?.rotation.x || 0,
            leftThumb1: bones['lefthandthumb1']?.rotation.x || 0,
            rightThumb1: bones['righthandthumb1']?.rotation.x || 0
        },
        handFrame: {
            width: normalize(sub(leftPinkyBase, leftIndexBase)),
            palmNormal: (() => {
                const palmCross = cross(sub(leftIndexBase, leftWrist), sub(leftPinkyBase, leftWrist));
                return normalize([-palmCross[0], -palmCross[1], -palmCross[2]]);
            })(),
            metacarpal: segment(leftWrist, world('lefthandmiddle1')),
            leftThumbFirst: segment(world('lefthandthumb1'), world('lefthandthumb2')),
            leftThumbSecond: segment(world('lefthandthumb2'), world('lefthandthumb3')),
            leftMiddleFirst: segment(world('lefthandmiddle1'), world('lefthandmiddle2')),
            leftMiddleSecond: segment(world('lefthandmiddle2'), world('lefthandmiddle3')),
            leftIndexSecond: segment(world('lefthandindex2'), world('lefthandindex3')),
            leftRingSecond: segment(world('lefthandring2'), world('lefthandring3')),
            leftPinkySecond: segment(world('lefthandpinky2'), world('lefthandpinky3'))
        },
        feet: { left: world('foot_l'), right: world('foot_r') },
        rootQuaternion: item.root.quaternion.toArray(),
        rootPosition: item.root.position.toArray()
    };
    return sample;
}"""


def mirror_x(point):
    return [-point[0], point[1], point[2]]


def close_point(a, b, tolerance=0.025):
    return all(abs(x - y) <= tolerance for x, y in zip(a, b))


def point_distance(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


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
        page.goto(base_url + "/poser3d_ui/index.html?hand-mirror=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        result = {"api": page.evaluate("""() => ({
            handPreset: typeof window.SkeletonRig.applyHandPreset === 'function',
            mirrorPose: typeof window.SkeletonRig.mirrorPose === 'function'
        })""")}
        assert result["api"] == {"handPreset": True, "mirrorPose": True}, result["api"]

        result["rest"] = page.evaluate(SAMPLE_JS)
        applied_left = page.evaluate("""() => window.SkeletonRig.applyHandPreset('Fist', 'left')""")
        assert applied_left is True, applied_left
        page.wait_for_timeout(100)
        result["left_fist"] = page.evaluate(SAMPLE_JS)
        assert result["left_fist"]["leftIndexReach"] < result["rest"]["leftIndexReach"] * 0.88, {
            "rest": result["rest"], "left_fist": result["left_fist"]
        }
        assert abs(result["left_fist"]["rightIndexReach"] - result["rest"]["rightIndexReach"]) < 0.002, result["left_fist"]
        # Correct flexion wraps the fingertips inward across the palm rather
        # than bending every segment backward in a single world plane. For the
        # bundled left hand this pulls the middle fingertip toward the wrist
        # in X as well as upward/back toward the palm.
        assert result["left_fist"]["fingertips"]["leftMiddle"][0] < result["rest"]["fingertips"]["leftMiddle"][0] - 0.012, {
            "rest": result["rest"]["fingertips"], "fist": result["left_fist"]["fingertips"]
        }
        assert result["left_fist"]["fingertips"]["leftMiddle"][1] > result["rest"]["fingertips"]["leftMiddle"][1] + 0.02, {
            "rest": result["rest"]["fingertips"], "fist": result["left_fist"]["fingertips"]
        }
        assert result["left_fist"]["fingertips"]["leftMiddle"][2] < result["rest"]["fingertips"]["leftMiddle"][2] - 0.01, {
            "rest": result["rest"]["fingertips"], "fist": result["left_fist"]["fingertips"]
        }
        # The thumb should fold across the front of the curled fingers, not
        # swing backward/down alongside them. On the bundled left hand that
        # moves the thumb across the palm in +X and keeps it in front of the
        # curled middle finger rather than merely near its rest position.
        assert result["left_fist"]["fingertips"]["leftThumb"][0] > result["rest"]["fingertips"]["leftThumb"][0] + 0.006, {
            "rest": result["rest"]["fingertips"], "fist": result["left_fist"]["fingertips"]
        }
        fist_thumb_x_gap = abs(result["left_fist"]["fingertips"]["leftThumb"][0] - result["left_fist"]["fingertips"]["leftMiddle"][0])
        palm_normal = result["rest"]["handFrame"]["palmNormal"]
        thumb_minus_middle = [
            result["left_fist"]["fingertips"]["leftThumb"][axis] - result["left_fist"]["fingertips"]["leftMiddle"][axis]
            for axis in range(3)
        ]
        fist_thumb_palmar_depth = dot(thumb_minus_middle, palm_normal)
        assert fist_thumb_x_gap < 0.02 and fist_thumb_palmar_depth > 0.008, {
            "thumb_x_gap": fist_thumb_x_gap,
            "thumb_palmar_depth": fist_thumb_palmar_depth,
            "fingertips": result["left_fist"]["fingertips"]
        }
        # A fist thumb must oppose across the curled fingers toward the ulnar
        # side rather than remain parallel to them. Width is measured from
        # index toward pinky, so the distal thumb direction should acquire a
        # positive component along it.
        fist_thumb_width_component = dot(result["left_fist"]["handFrame"]["leftThumbSecond"], result["rest"]["handFrame"]["width"])
        assert fist_thumb_width_component > 0.15, {
            "thumb_width_component": fist_thumb_width_component,
            "thumb_second": result["left_fist"]["handFrame"]["leftThumbSecond"],
            "width": result["rest"]["handFrame"]["width"]
        }
        # Distal flexion must remain a hinge rotation about the across-knuckles
        # axis. If the axis is applied in the wrong coordinate frame, the second
        # segment twists out of the finger's flexion plane and the mesh reads as
        # mangled even when endpoint-distance assertions still pass.
        width = result["rest"]["handFrame"]["width"]
        plane_deviations = {
            finger: abs(dot(result["left_fist"]["handFrame"]["left" + finger + "Second"], width))
            for finger in ["Index", "Middle", "Ring", "Pinky"]
        }
        assert max(plane_deviations.values()) < 0.12, plane_deviations

        applied_both = page.evaluate("""() => window.SkeletonRig.applyHandPreset('Point', 'both')""")
        assert applied_both is True, applied_both
        page.wait_for_timeout(100)
        result["point"] = page.evaluate(SAMPLE_JS)
        assert result["point"]["leftIndexReach"] > result["rest"]["leftIndexReach"] * 0.92, result["point"]
        assert result["point"]["rightIndexReach"] > result["rest"]["rightIndexReach"] * 0.92, result["point"]
        assert result["point"]["leftMiddleReach"] < result["rest"]["leftMiddleReach"] * 0.90, result["point"]
        assert result["point"]["rightMiddleReach"] < result["rest"]["rightMiddleReach"] * 0.90, result["point"]
        assert close_point(result["point"]["fingertips"]["rightMiddle"], mirror_x(result["point"]["fingertips"]["leftMiddle"]), tolerance=0.01), result["point"]["fingertips"]

        applied_thumbs_up = page.evaluate("""() => window.SkeletonRig.applyHandPreset('Thumbs Up', 'left')""")
        assert applied_thumbs_up is True, applied_thumbs_up
        page.wait_for_timeout(100)
        result["thumbs_up"] = page.evaluate(SAMPLE_JS)
        # Thumbs Up is anatomical, not merely "higher in world Y": the thumb
        # should extend along the hand's metacarpal direction while retaining
        # enough radial-side separation to remain visible beside the fist.
        thumb_frame = result["thumbs_up"]["handFrame"]
        thumb_width = thumb_frame["width"]
        thumb_radial = [-thumb_width[0], -thumb_width[1], -thumb_width[2]]
        thumb_metacarpal_dot = dot(thumb_frame["leftThumbFirst"], thumb_frame["metacarpal"])
        thumb_radial_dot = dot(thumb_frame["leftThumbFirst"], thumb_radial)
        assert thumb_metacarpal_dot > 0.55 and thumb_radial_dot > 0.25, {
            "metacarpal_dot": thumb_metacarpal_dot,
            "radial_dot": thumb_radial_dot,
            "hand_frame": thumb_frame
        }
        assert result["thumbs_up"]["leftMiddleReach"] < result["rest"]["leftMiddleReach"] * 0.90, result["thumbs_up"]

        applied_open = page.evaluate("""() => window.SkeletonRig.applyHandPreset('Open', 'both')""")
        assert applied_open is True, applied_open
        page.wait_for_timeout(100)
        result["open"] = page.evaluate(SAMPLE_JS)
        assert result["open"]["leftIndexReach"] > result["rest"]["leftIndexReach"] * 0.96, {
            "rest": result["rest"], "open": result["open"]
        }
        assert result["open"]["leftMiddleReach"] > result["rest"]["leftMiddleReach"] * 0.96, result["open"]
        rest_open_spread = point_distance(result["rest"]["fingertips"]["leftIndex"], result["rest"]["fingertips"]["leftPinky"])
        open_spread = point_distance(result["open"]["fingertips"]["leftIndex"], result["open"]["fingertips"]["leftPinky"])
        assert open_spread > rest_open_spread + 0.008, {
            "rest_spread": rest_open_spread, "open_spread": open_spread
        }

        pose_applied = page.evaluate("""() => window.SkeletonRig.applyBuiltinPose('Walking')""")
        assert pose_applied is True or (isinstance(pose_applied, dict) and pose_applied.get("ok") is True), pose_applied
        page.wait_for_timeout(150)
        before_mirror = page.evaluate(SAMPLE_JS)
        mirrored = page.evaluate("""() => window.SkeletonRig.mirrorPose()""")
        assert mirrored is True, mirrored
        page.wait_for_timeout(150)
        after_mirror = page.evaluate(SAMPLE_JS)
        result["mirror"] = {"before": before_mirror, "after": after_mirror}
        assert close_point(after_mirror["hands"]["left"], mirror_x(before_mirror["hands"]["right"])), result["mirror"]
        assert close_point(after_mirror["hands"]["right"], mirror_x(before_mirror["hands"]["left"])), result["mirror"]
        assert close_point(after_mirror["feet"]["left"], mirror_x(before_mirror["feet"]["right"])), result["mirror"]
        assert close_point(after_mirror["feet"]["right"], mirror_x(before_mirror["feet"]["left"])), result["mirror"]
        assert all(abs(a - b) < 1e-7 for a, b in zip(after_mirror["rootQuaternion"], before_mirror["rootQuaternion"])), result["mirror"]
        assert all(abs(a - b) < 1e-7 for a, b in zip(after_mirror["rootPosition"], before_mirror["rootPosition"])), result["mirror"]

        # Locking protects pose edits but still leaves the object selectable.
        page.evaluate("""() => window.Poser3DObjects.setLocked(builtInCharacters()[0], true, { announce: false })""")
        locked_before = page.evaluate(SAMPLE_JS)
        locked_result = page.evaluate("""() => ({
            hand: window.SkeletonRig.applyHandPreset('Fist', 'both'),
            mirror: window.SkeletonRig.mirrorPose()
        })""")
        locked_after = page.evaluate(SAMPLE_JS)
        result["locked"] = {"before": locked_before, "result": locked_result, "after": locked_after}
        assert locked_result == {"hand": False, "mirror": False}, locked_result
        assert locked_after == locked_before, result["locked"]

        result["console_errors"] = errors
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
