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
        page.goto(base_url + "/poser3d_ui/index.html", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        region_check = page.evaluate("""() => {
            const presets = window.Poser3DPosePresets;
            const regionKeys = Object.keys(presets.POSE_REGIONS);
            const allNull = presets.slotsForRegions(null) === null && presets.slotsForRegions([]) === null;
            const bonesNull = presets.bonesForRegions(null) === null && presets.bonesForRegions([]) === null;
            const leftArmSlots = Array.from(presets.slotsForRegions(["left_arm"]));
            const leftArmBones = Array.from(presets.bonesForRegions(["left_arm"]));
            const leftHandSlots = Array.from(presets.slotsForRegions(["left_hand"]));
            const rightHandBones = Array.from(presets.bonesForRegions(["right_hand"]));
            return {
                regionKeys,
                allNull,
                bonesNull,
                leftArmSlots,
                leftArmBones,
                leftHandCount: leftHandSlots.length,
                rightHandCount: rightHandBones.length
            };
        }""")
        expected_regions = [
            "head_neck", "torso", "hips", "left_arm", "right_arm",
            "left_hand", "right_hand", "left_leg", "right_leg"
        ]
        assert region_check["regionKeys"] == expected_regions, region_check
        assert region_check["allNull"] is True, region_check
        assert region_check["bonesNull"] is True, region_check
        assert region_check["leftArmSlots"] == ["LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand"], region_check
        assert region_check["leftArmBones"] == ["shoulder_l", "upperarm_l", "forearm_l", "hand_l"], region_check
        assert region_check["leftHandCount"] == 15, region_check
        assert region_check["rightHandCount"] == 15, region_check

        mask_check = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const before = {
                upperarm_l: rig.getBone("LeftArm").quaternion.toArray(),
                upperarm_r: rig.getBone("RightArm").quaternion.toArray(),
                thigh_l: rig.getBone("LeftUpLeg").quaternion.toArray(),
                hips_pos: rig.getBone("Hips").position.toArray()
            };
            const qDelta = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.6, 0.2, -0.3)).toArray();
            const canonical = {
                format: "poser3d-canonical/v1",
                hips_offset: [0.25, -0.15, 0.3],
                hips_offset_space: "canonical-normalized",
                slots: {
                    LeftArm: qDelta,
                    RightArm: qDelta,
                    LeftUpLeg: qDelta
                }
            };
            const res = window.Poser3DPoseTransfer.applyCanonicalPose(rig, canonical, { regions: ["left_arm"] });
            const after = {
                upperarm_l: rig.getBone("LeftArm").quaternion.toArray(),
                upperarm_r: rig.getBone("RightArm").quaternion.toArray(),
                thigh_l: rig.getBone("LeftUpLeg").quaternion.toArray(),
                hips_pos: rig.getBone("Hips").position.toArray()
            };
            return { res, before, after };
        }""")
        assert mask_check["res"]["ok"] is True, mask_check
        assert mask_check["res"]["applied"] == 1, mask_check
        assert mask_check["after"]["upperarm_l"] != mask_check["before"]["upperarm_l"], "LeftArm should change"
        assert mask_check["after"]["upperarm_r"] == mask_check["before"]["upperarm_r"], "RightArm must stay unchanged"
        assert mask_check["after"]["thigh_l"] == mask_check["before"]["thigh_l"], "LeftUpLeg must stay unchanged"
        assert mask_check["after"]["hips_pos"] == mask_check["before"]["hips_pos"], "Hips offset must be skipped"

        builtin_blend = page.evaluate("""() => {
            const rig = builtInCharacters()[0].humanoidRig;
            const bone = rig.getBone("LeftArm");
            const distance = (a, b) => Math.sqrt(a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0));
            window.SkeletonRig.resetAll();
            const neutral = bone.quaternion.toArray();
            window.SkeletonRig.applyBuiltinPose("Walking");
            const full = bone.quaternion.toArray();
            window.SkeletonRig.resetAll();
            let error = null;
            let validation = null;
            try {
                validation = window.SkeletonRig.applyBuiltinPose("Walking", { strength: 0.5 });
            } catch (err) {
                error = String(err && err.message ? err.message : err);
            }
            const blended = bone.quaternion.toArray();
            return {
                error,
                hasValidation: Boolean(validation && typeof validation === "object"),
                finite: blended.every(Number.isFinite),
                neutralDistance: distance(blended, neutral),
                fullDistance: distance(blended, full)
            };
        }""")
        assert builtin_blend["error"] is None, builtin_blend
        assert builtin_blend["hasValidation"] is True, builtin_blend
        assert builtin_blend["finite"] is True, builtin_blend
        assert builtin_blend["neutralDistance"] > 1e-4, builtin_blend
        assert builtin_blend["fullDistance"] > 1e-4, builtin_blend

        fav_check = page.evaluate("""() => {
            localStorage.removeItem("poser3d_favorite_poses_v1");
            const presets = window.Poser3DPosePresets;
            const added = presets.toggleFavoritePose("Walking");
            const isFavAfterAdd = presets.isFavoritePose("Walking");
            const favList = presets.getFavoritePoses();
            const searchWalking = presets.filterPoses("walk", false, ["My Custom Action"]);
            const favOnly = presets.filterPoses("", true, ["My Custom Action"]);
            const customSearch = presets.filterPoses("custom", false, ["My Custom Action"]);
            const removed = presets.toggleFavoritePose("Walking");
            const isFavAfterRemove = presets.isFavoritePose("Walking");
            return {
                added,
                isFavAfterAdd,
                favList,
                searchWalking,
                favOnly,
                customSearch,
                removed,
                isFavAfterRemove
            };
        }""")
        assert fav_check["added"] is True, fav_check
        assert fav_check["isFavAfterAdd"] is True, fav_check
        assert fav_check["favList"] == ["Walking"], fav_check
        assert [p["name"] for p in fav_check["searchWalking"]] == ["Walking"], fav_check
        assert [p["name"] for p in fav_check["favOnly"]] == ["Walking"], fav_check
        assert any(p["name"] == "My Custom Action" and not p["builtin"] for p in fav_check["customSearch"]), fav_check
        assert fav_check["removed"] is False, fav_check
        assert fav_check["isFavAfterRemove"] is False, fav_check

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_pose_mask_and_blend OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
