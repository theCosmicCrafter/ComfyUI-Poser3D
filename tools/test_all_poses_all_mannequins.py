import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright


BODY_VARIANTS = ["female", "male", "female_realistic", "male_realistic", "child"]
REQUIRED_PASSES = ("shaded_mesh", "openpose", "depth", "normal", "line_art", "label_id")


EVAL_POSE_JS = """({ pose, neutralBonesJson }) => {
    const item = builtInCharacters()[0];
    if (!item || !item.root) return { ok: false, reason: "no-active-character" };
    if (window.Poser3DFacing?.setFacing) {
        window.Poser3DFacing.setFacing(item, 0, { announce: false });
    }
    const validation = window.SkeletonRig.applyBuiltinPose(pose);
    const meta = window.SkeletonRig.getPoseMetadata();

    let allFinite = true;
    const badBones = [];
    item.root.traverse((obj) => {
        if (!obj.isBone) return;
        const vals = [
            obj.position.x, obj.position.y, obj.position.z,
            obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w,
            obj.scale.x, obj.scale.y, obj.scale.z
        ];
        if (!vals.every(Number.isFinite)) {
            allFinite = false;
            badBones.push(obj.name || obj.uuid);
        }
    });

    const differedFromNeutral = pose === "T-Pose / Neutral"
        ? true
        : JSON.stringify(meta.bones) !== neutralBonesJson;

    window.Poser3DFraming.frameAll();
    const pack = captureRenderControlBundle({ width: 256, height: 256 });
    const people = pack?.keypoints?.people || [];
    const person = people[0] || {};
    const flat = Array.isArray(person.pose_keypoints_2d) ? person.pose_keypoints_2d : [];
    let validKeypoints = 0;
    let inFrameKeypoints = 0;
    const requiredJointIndexes = [1, 2, 5, 8, 11];
    const missingRequiredJoints = [];
    const outOfFrameRequiredJoints = [];
    for (let i = 0; i + 2 < flat.length; i += 3) {
        const jointIndex = i / 3;
        const x = flat[i];
        const y = flat[i + 1];
        const conf = flat[i + 2];
        const inFrame = x >= 0 && x <= pack.width && y >= 0 && y <= pack.height;
        if (conf > 0) {
            validKeypoints += 1;
            if (inFrame) inFrameKeypoints += 1;
        }
        if (requiredJointIndexes.includes(jointIndex)) {
            if (conf <= 0) missingRequiredJoints.push(jointIndex);
            else if (!inFrame) outOfFrameRequiredJoints.push(jointIndex);
        }
    }
    const missingPasses = [];
    const required = ["shaded_mesh", "openpose", "depth", "normal", "line_art", "label_id"];
    for (const pName of required) {
        const val = pack?.passes?.[pName];
        if (typeof val !== "string" || val.length < 100) missingPasses.push(pName);
    }

    return {
        ok: Boolean(
            validation?.ok === true &&
            item.poseLabel === pose &&
            allFinite &&
            differedFromNeutral &&
            pack?.schema === "poser3d-control-pack/v1" &&
            people.length === 1 &&
            flat.length === 54 &&
            validKeypoints >= 12 &&
            inFrameKeypoints === validKeypoints &&
            missingRequiredJoints.length === 0 &&
            outOfFrameRequiredJoints.length === 0 &&
            missingPasses.length === 0
        ),
        pose,
        validation_ok: Boolean(validation?.ok === true),
        max_error_units: validation?.max_error_units ?? null,
        target_count: validation?.target_count ?? 0,
        failing_targets: Object.fromEntries(
            Object.entries(validation?.targets || {}).filter(([, v]) => !v?.ok)
        ),
        pose_label: item.poseLabel,
        all_finite: allFinite,
        bad_bones: badBones,
        differed_from_neutral: differedFromNeutral,
        schema: pack?.schema || null,
        people_count: people.length,
        valid_keypoints: validKeypoints,
        in_frame_keypoints: inFrameKeypoints,
        keypoint_triplets: Math.floor(flat.length / 3),
        missing_required_joints: missingRequiredJoints,
        out_of_frame_required_joints: outOfFrameRequiredJoints,
        missing_passes: missingPasses
    };
}"""


EVAL_HAND_JS = """(handPreset) => {
    const item = builtInCharacters()[0];
    if (!item || !item.root) return { ok: false, reason: "no-active-character" };
    window.SkeletonRig.applyBuiltinPose("A-Pose / Relaxed");
    const applied = window.SkeletonRig.applyHandPreset(handPreset, "both");
    let allFinite = true;
    const badBones = [];
    item.root.traverse((obj) => {
        if (!obj.isBone) return;
        const vals = [
            obj.position.x, obj.position.y, obj.position.z,
            obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w,
            obj.scale.x, obj.scale.y, obj.scale.z
        ];
        if (!vals.every(Number.isFinite)) {
            allFinite = false;
            badBones.push(obj.name || obj.uuid);
        }
    });
    return {
        ok: Boolean(applied) && allFinite,
        handPreset,
        applied: Boolean(applied),
        all_finite: allFinite,
        bad_bones: badBones
    };
}"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    summaries = []
    failures = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?all-poses-matrix=1", timeout=90000)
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
        hand_names = page.evaluate("() => window.SkeletonRig.getHandPresetNames()")

        for body in BODY_VARIANTS:
            page.select_option("#body-selector", body)
            page.wait_for_function(
                """(expectedBody) => {
                    const c = builtInCharacters()[0];
                    return c &&
                        c.bodyVariant === expectedBody &&
                        window.SkeletonRig?.isActive?.() === true &&
                        window.SkeletonRig.getPoseMetadata().bones.length > 40;
                }""",
                arg=body,
                timeout=20000,
            )
            page.wait_for_timeout(100)

            neutral_json = page.evaluate("""() => {
                window.SkeletonRig.applyBuiltinPose("T-Pose / Neutral");
                return JSON.stringify(window.SkeletonRig.getPoseMetadata().bones);
            }""")

            pose_passed = 0
            worst_err = 0.0
            min_valid_kp = 18
            min_in_frame_kp = 18

            for pose in pose_names:
                res = page.evaluate(EVAL_POSE_JS, {"pose": pose, "neutralBonesJson": neutral_json})
                if res.get("max_error_units") is not None:
                    worst_err = max(worst_err, float(res["max_error_units"]))
                min_valid_kp = min(min_valid_kp, int(res.get("valid_keypoints", 0)))
                min_in_frame_kp = min(min_in_frame_kp, int(res.get("in_frame_keypoints", 0)))
                if res.get("ok"):
                    pose_passed += 1
                else:
                    failures.append({"kind": "pose", "body": body, **res})

            hand_passed = 0
            for hand_preset in hand_names:
                h_res = page.evaluate(EVAL_HAND_JS, hand_preset)
                if h_res.get("ok"):
                    hand_passed += 1
                else:
                    failures.append({"kind": "hand", "body": body, **h_res})

            summaries.append({
                "body": body,
                "poses_passed": pose_passed,
                "poses_total": len(pose_names),
                "worst_error_units": round(worst_err, 5),
                "min_valid_keypoints": min_valid_kp,
                "min_in_frame_keypoints": min_in_frame_kp,
                "hands_passed": hand_passed,
                "hands_total": len(hand_names),
            })

        browser.close()

    report = {
        "summaries": summaries,
        "failures": failures,
        "console_errors": errors,
    }
    out_dir = Path(__file__).resolve().parents[1] / "test-results"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "pose_matrix_summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("\n=== All Poses x All Mannequins Matrix ===")
    for s in summaries:
        print(
            f"  {s['body']:16s} | poses {s['poses_passed']}/{s['poses_total']} "
            f"| worst_err={s['worst_error_units']:.5f} "
            f"| min_kp={s['min_valid_keypoints']}/18 (in_frame>={s['min_in_frame_keypoints']}) "
            f"| hands {s['hands_passed']}/{s['hands_total']}"
        )
    if failures:
        print("\nFAILURES:")
        for f in failures:
            print(" ", json.dumps(f))
    if errors:
        print("\nCONSOLE/PAGE ERRORS:")
        for err in errors:
            print(" ", err)

    assert not failures, f"{len(failures)} matrix failure(s); see test-results/pose_matrix_summary.json"
    assert not errors, f"Console/page errors: {errors}"
    print("test_all_poses_all_mannequins OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
