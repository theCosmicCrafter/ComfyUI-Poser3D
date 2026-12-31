import argparse

from playwright.sync_api import sync_playwright


REQUIRED_SLOTS = [
    "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
    "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
    "RightShoulder", "RightArm", "RightForeArm", "RightHand",
    "LeftUpLeg", "LeftLeg", "LeftFoot",
    "RightUpLeg", "RightLeg", "RightFoot",
]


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
        page.goto(base_url + "/poser3d_ui/index.html?autorig-skeleton=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = page.evaluate("""() => {
            const out = {};
            function addCylinder(root, name, radius, height, position, heightSegments = 8) {
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, height, 12, heightSegments),
                    new THREE.MeshStandardMaterial()
                );
                mesh.name = name;
                mesh.position.fromArray(position);
                root.add(mesh);
                return mesh;
            }
            function addSphere(root, name, radius, position, scale = [1, 1, 1]) {
                const mesh = new THREE.Mesh(
                    new THREE.SphereGeometry(radius, 14, 10),
                    new THREE.MeshStandardMaterial()
                );
                mesh.name = name;
                mesh.position.fromArray(position);
                mesh.scale.fromArray(scale);
                root.add(mesh);
                return mesh;
            }
            function addLimb(root, name, radius, start, end, heightSegments = 8) {
                const a = new THREE.Vector3().fromArray(start);
                const b = new THREE.Vector3().fromArray(end);
                const direction = b.clone().sub(a);
                const length = direction.length();
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, length, 12, heightSegments),
                    new THREE.MeshStandardMaterial()
                );
                mesh.name = name;
                mesh.position.copy(a).add(b).multiplyScalar(0.5);
                mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
                root.add(mesh);
                return mesh;
            }
            function makeHumanoid(pose = 'T', omit = [], legSpread = 1, meshSegments = 8) {
                const root = new THREE.Group();
                root.name = `synthetic-${pose}-humanoid`;
                if (!omit.includes('torso')) {
                    addCylinder(root, 'torso', 0.17, 0.72, [0, 1.12, 0], meshSegments);
                    addSphere(root, 'pelvis', 0.16, [0, 0.80, 0], [1.15, 0.75, 0.85]);
                    addCylinder(root, 'neck', 0.045, 0.14, [0, 1.48, 0], meshSegments);
                    addSphere(root, 'head', 0.12, [0, 1.64, 0.01], [0.9, 1.08, 0.92]);
                }
                [-1, 1].forEach((sign) => {
                    const side = sign < 0 ? 'left' : 'right';
                    if (!omit.includes(`${side}_arm`)) {
                        if (pose === 'T') {
                            addLimb(root, `arm_${side}`, 0.042, [sign * 0.18, 1.35, 0], [sign * 0.76, 1.35, 0], meshSegments);
                            addSphere(root, `hand_${side}`, 0.052, [sign * 0.80, 1.35, 0], [0.8, 1.1, 0.8]);
                        } else {
                            addLimb(root, `arm_${side}`, 0.042, [sign * 0.20, 1.34, 0], [sign * 0.55, 0.73, 0], meshSegments);
                            addSphere(root, `hand_${side}`, 0.052, [sign * 0.56, 0.70, 0], [0.8, 1.1, 0.8]);
                        }
                    }
                    if (!omit.includes(`${side}_leg`)) {
                        addCylinder(root, `leg_${side}`, 0.064, 0.72, [sign * 0.105 * legSpread, 0.39, 0], meshSegments);
                        addSphere(root, `foot_${side}`, 0.07, [sign * 0.105 * legSpread, 0.04, 0.055], [0.9, 0.35, 1.65]);
                    }
                });
                root.updateMatrixWorld(true);
                return root;
            }

            out.requiredSlots = window.Poser3DHumanoidRig.REQUIRED_SLOTS.slice();
            out.tpose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('T'));
            out.apose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('A'));
            out.wide_tpose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('T', [], 2.4));
            out.lowpoly_tpose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('T', [], 1, 1));
            out.lowpoly_wide_tpose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('T', [], 2.4, 1));
            const slanted = makeHumanoid('T', ['left_leg', 'right_leg']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(slanted, `slanted_leg_${side}`, 0.064, [sign * 0.09, 0.76, 0], [sign * 0.25, 0.08, 0], 1);
                addSphere(slanted, `slanted_foot_${side}`, 0.07, [sign * 0.25, 0.04, 0.055], [0.9, 0.35, 1.65]);
            });
            slanted.updateMatrixWorld(true);
            out.slanted_wide_tpose = window.Poser3DAutoRigSkeleton.estimate(slanted);
            const slantedMissingArm = makeHumanoid('T', ['left_arm', 'left_leg', 'right_leg']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(slantedMissingArm, `strong_slanted_leg_${side}`, 0.064, [sign * 0.09, 0.76, 0], [sign * 0.45, 0.08, 0], 8);
                addSphere(slantedMissingArm, `strong_slanted_foot_${side}`, 0.07, [sign * 0.45, 0.04, 0.055], [0.9, 0.35, 1.65]);
            });
            slantedMissingArm.updateMatrixWorld(true);
            out.slanted_missing_arm = window.Poser3DAutoRigSkeleton.estimate(slantedMissingArm);
            const bentLegs = makeHumanoid('T', ['left_leg', 'right_leg']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(bentLegs, `bent_thigh_${side}`, 0.064, [sign * 0.09, 0.76, 0], [sign * 0.35, 0.45, 0.12], 1);
                addLimb(bentLegs, `bent_shin_${side}`, 0.058, [sign * 0.35, 0.45, 0.12], [sign * 0.25, 0.08, 0], 1);
                addSphere(bentLegs, `bent_leg_foot_${side}`, 0.07, [sign * 0.25, 0.04, 0.055], [0.9, 0.35, 1.65]);
            });
            bentLegs.updateMatrixWorld(true);
            out.bent_legs_tpose = window.Poser3DAutoRigSkeleton.estimate(bentLegs);
            const staggered = makeHumanoid('T');
            staggered.getObjectByName('foot_left').position.z = 0.16;
            staggered.getObjectByName('foot_right').position.z = -0.02;
            staggered.updateMatrixWorld(true);
            out.staggered_feet = window.Poser3DAutoRigSkeleton.estimate(staggered);
            const turnedOut = makeHumanoid('T');
            turnedOut.getObjectByName('foot_left').rotation.y = -0.75;
            turnedOut.getObjectByName('foot_right').rotation.y = 0.75;
            turnedOut.updateMatrixWorld(true);
            out.turned_out_feet = window.Poser3DAutoRigSkeleton.estimate(turnedOut);
            out.wide_apose = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('A', [], 5.0));
            out.missing_arm_wide = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('A', ['right_arm'], 5.0));
            const bent = makeHumanoid('A', ['left_arm', 'right_arm']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(bent, `upper_bent_arm_${side}`, 0.042, [sign * 0.20, 1.34, 0], [sign * 0.58, 1.00, 0], 8);
                addLimb(bent, `lower_bent_arm_${side}`, 0.038, [sign * 0.58, 1.00, 0], [sign * 0.32, 0.70, 0], 8);
                addSphere(bent, `bent_hand_${side}`, 0.052, [sign * 0.32, 0.70, 0], [0.8, 1.1, 0.8]);
            });
            bent.updateMatrixWorld(true);
            out.bent_inward_apose = window.Poser3DAutoRigSkeleton.estimate(bent);
            const bentDown = makeHumanoid('T', ['left_arm', 'right_arm']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(bentDown, `upper_bent_down_arm_${side}`, 0.042, [sign * 0.20, 1.34, 0], [sign * 0.70, 1.34, 0], 8);
                addLimb(bentDown, `lower_bent_down_arm_${side}`, 0.038, [sign * 0.70, 1.34, 0], [sign * 0.68, 0.76, 0], 8);
                addSphere(bentDown, `bent_down_hand_${side}`, 0.052, [sign * 0.68, 0.72, 0], [0.8, 1.1, 0.8]);
            });
            bentDown.updateMatrixWorld(true);
            out.bent_down_arms = window.Poser3DAutoRigSkeleton.estimate(bentDown);
            const denseArms = makeHumanoid('T', ['left_arm', 'right_arm']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                for (let copy = 0; copy < 35; copy += 1) {
                    addLimb(denseArms, `dense_arm_${side}_${copy}`, 0.042, [sign * 0.18, 1.35, 0], [sign * 0.76, 1.35, 0], 80);
                }
            });
            denseArms.updateMatrixWorld(true);
            try {
                out.dense_arms = window.Poser3DAutoRigSkeleton.estimate(denseArms);
                out.dense_arms_error = null;
            } catch (error) {
                out.dense_arms = null;
                out.dense_arms_error = String(error && error.message ? error.message : error);
            }
            const rotated = makeHumanoid('T');
            rotated.rotation.y = Math.PI / 4;
            rotated.scale.setScalar(1.35);
            rotated.updateMatrixWorld(true);
            out.rotated_scaled = window.Poser3DAutoRigSkeleton.estimate(rotated);
            const fingered = makeHumanoid('T', ['left_arm', 'right_arm']);
            [-1, 1].forEach((sign) => {
                const side = sign < 0 ? 'left' : 'right';
                addLimb(fingered, `fingered_upper_arm_${side}`, 0.042, [sign * 0.18, 1.35, 0], [sign * 0.46, 1.35, 0], 8);
                addLimb(fingered, `fingered_forearm_${side}`, 0.038, [sign * 0.46, 1.35, 0], [sign * 0.68, 1.35, 0], 8);
                addSphere(fingered, `fingered_palm_${side}`, 0.052, [sign * 0.72, 1.35, 0], [1.3, 0.65, 1.15]);
                [-0.048, -0.016, 0.016, 0.048].forEach((z, index) => {
                    const length = [0.13, 0.155, 0.145, 0.12][index];
                    addLimb(fingered, `finger_${side}_${index}`, 0.0075, [sign * 0.745, 1.35, z], [sign * (0.745 + length), 1.35, z], 4);
                });
                addLimb(fingered, `thumb_${side}`, 0.008, [sign * 0.72, 1.342, sign * 0.046], [sign * 0.81, 1.33, sign * 0.095], 4);
            });
            fingered.updateMatrixWorld(true);
            out.fingered = window.Poser3DAutoRigSkeleton.estimate(fingered);
            out.missing = window.Poser3DAutoRigSkeleton.estimate(makeHumanoid('T', ['right_arm', 'right_leg']));

            const humanoid = makeHumanoid('A');
            const meshPositions = [];
            humanoid.traverse((object) => {
                if (object.isMesh) meshPositions.push(Array.from(object.geometry.getAttribute('position').array.slice(0, 18)));
            });
            out.original_mesh_positions = meshPositions;
            out.history_before = window.Poser3DHistory.debugInfo();
            const item = insertGLTFIntoScene({ scene: humanoid, animations: [] }, 'Skeleton estimate humanoid', false, 'skeleton_estimate_humanoid', null, 'skeleton_estimate_humanoid.glb', { markDirty: false });
            out.item_id = item.id;
            out.spatial_before_preview = window.Poser3DControlPasses.projectObjectSpatial(item, camera, 256, 256).world_bbox;
            window.Poser3DAutoRigUI.open();
            out.estimate_button_visible = document.getElementById('btn-autorig-estimate')?.hidden === false;
            document.getElementById('btn-autorig-estimate')?.click();
            out.preview_started = Boolean(window.Poser3DAutoRigPreview.active());
            const preview = window.Poser3DAutoRigPreview.active();
            const headHandle = preview.handles.get('Head');
            const headOriginal = headHandle.position.clone();
            headHandle.position.x += 3;
            item.root.updateMatrixWorld(true);
            out.spatial_with_displaced_helper = window.Poser3DControlPasses.projectObjectSpatial(item, camera, 256, 256).world_bbox;
            headHandle.position.copy(headOriginal);
            item.root.updateMatrixWorld(true);
            out.preview_state_before = window.Poser3DAutoRigPreview.state();
            out.panel_visible = document.getElementById('autorig-preview-panel')?.hidden === false;
            const point = new THREE.Vector3().fromArray(out.preview_state_before.joints.RightHand.position);
            item.root.localToWorld(point);
            point.project(camera);
            const rect = renderer.domElement.getBoundingClientRect();
            out.right_hand_screen = {
                x: rect.left + (point.x + 1) * 0.5 * rect.width,
                y: rect.top + (1 - point.y) * 0.5 * rect.height
            };
            const previewGroup = item.root.getObjectByName(`${item.name}_autorig_preview`);
            const lines = previewGroup.getObjectByName('autorig_skeleton_preview_lines');
            const hips = new THREE.Vector3().fromArray(out.preview_state_before.joints.Hips.position);
            const neck = new THREE.Vector3().fromArray(out.preview_state_before.joints.Neck.position);
            const spineMidpoint = hips.lerp(neck, 0.5);
            item.root.localToWorld(spineMidpoint);
            spineMidpoint.project(camera);
            const lineRaycaster = new THREE.Raycaster();
            lineRaycaster.params.Line.threshold = 0.2;
            lineRaycaster.setFromCamera(new THREE.Vector2(spineMidpoint.x, spineMidpoint.y), camera);
            out.preview_line_hits = lineRaycaster.intersectObject(lines, false).length;
            return JSON.parse(JSON.stringify(out));
        }""")

        required = result["requiredSlots"]
        assert len(required) == 20, required
        for pose_key in ["tpose", "apose"]:
            estimate = result[pose_key]
            assert estimate["schema"] == "poser3d-autorig-estimate/v1", estimate
            assert estimate["complete"] is True, estimate
            assert estimate["confidence"] >= 0.55, estimate
            for slot in required:
                assert slot in estimate["joints"], {"pose": pose_key, "slot": slot, "estimate": estimate}
                assert estimate["joints"][slot]["confidence"] >= 0.35, {"pose": pose_key, "slot": slot, "joint": estimate["joints"][slot]}
            assert abs(estimate["joints"]["Hips"]["normalized"][1] - 0.515) < 0.04, estimate["joints"]["Hips"]
            assert abs(estimate["joints"]["Head"]["normalized"][1] - 0.93) < 0.04, estimate["joints"]["Head"]
            assert estimate["joints"]["LeftHand"]["normalized"][0] > 0.12, estimate["joints"]["LeftHand"]
            assert estimate["joints"]["RightHand"]["normalized"][0] < -0.12, estimate["joints"]["RightHand"]
        assert abs(result["apose"]["joints"]["RightHand"]["normalized"][1] - 0.455) < 0.06, result["apose"]["joints"]["RightHand"]
        for pose_key in ["tpose", "apose"]:
            joints = result[pose_key]["joints"]
            lateral_x = joints["RightShoulder"]["normalized"][0] - joints["LeftShoulder"]["normalized"][0]
            toe_forward = joints["RightToeBase"]["normalized"][2] - joints["RightFoot"]["normalized"][2]
            assert lateral_x * toe_forward < 0, {
                "pose": pose_key,
                "lateral_x": lateral_x,
                "toe_forward": toe_forward,
                "joints": joints,
            }
        for pose_key in ["tpose", "apose"]:
            assert abs(result[pose_key]["joints"]["RightUpLeg"]["position"][0] + 0.105) < 0.04, result[pose_key]["joints"]["RightUpLeg"]
            assert abs(result[pose_key]["joints"]["LeftUpLeg"]["position"][0] - 0.105) < 0.04, result[pose_key]["joints"]["LeftUpLeg"]

        fingered = result["fingered"]
        for side in ["Left", "Right"]:
            assert fingered["finger_status"][side]["state"] == "detected", fingered["finger_status"]
            assert fingered["finger_status"][side]["separated_count"] == 5, fingered["finger_status"]
            for finger in ["Thumb", "Index", "Middle", "Ring", "Pinky"]:
                for joint in [1, 2, 3]:
                    slot = f"{side}Hand{finger}{joint}"
                    assert slot in fingered["joints"], slot
                    assert fingered["joints"][slot]["confidence"] >= 0.55, fingered["joints"][slot]
                    expected_parent = f"{side}Hand" if joint == 1 else f"{side}Hand{finger}{joint - 1}"
                    assert fingered["parent"][slot] == expected_parent, fingered["parent"][slot]
        assert result["tpose"]["finger_status"]["Right"]["state"] == "mitten", result["tpose"]["finger_status"]
        assert any("mitten rig" in warning for warning in result["tpose"]["warnings"]), result["tpose"]["warnings"]
        assert any("fewer than four separated fingers" in warning or "fingers appear fused" in warning for warning in result["tpose"]["warnings"]), result["tpose"]["warnings"]
        assert not any("too_few_separated_finger_clusters" in warning for warning in result["tpose"]["warnings"]), result["tpose"]["warnings"]

        wide_tpose = result["wide_tpose"]
        assert wide_tpose["complete"] is True, wide_tpose
        assert abs(wide_tpose["joints"]["RightHand"]["normalized"][1] - 0.76) < 0.05, wide_tpose["joints"]["RightHand"]
        assert wide_tpose["joints"]["RightHand"]["normalized"][0] < -0.3, wide_tpose["joints"]["RightHand"]

        lowpoly_tpose = result["lowpoly_tpose"]
        assert lowpoly_tpose["complete"] is True, lowpoly_tpose
        assert abs(lowpoly_tpose["joints"]["RightUpLeg"]["position"][0] + 0.105) < 0.04, lowpoly_tpose["joints"]["RightUpLeg"]
        assert abs(lowpoly_tpose["joints"]["LeftUpLeg"]["position"][0] - 0.105) < 0.04, lowpoly_tpose["joints"]["LeftUpLeg"]

        lowpoly_wide = result["lowpoly_wide_tpose"]
        assert abs(lowpoly_wide["joints"]["RightHand"]["normalized"][1] - 0.76) < 0.05, lowpoly_wide["joints"]["RightHand"]
        assert abs(lowpoly_wide["joints"]["RightHand"]["position"][0] + 0.68) < 0.06, lowpoly_wide["joints"]["RightHand"]

        slanted_wide = result["slanted_wide_tpose"]
        assert abs(slanted_wide["joints"]["RightHand"]["normalized"][1] - 0.76) < 0.05, slanted_wide["joints"]["RightHand"]
        assert abs(slanted_wide["joints"]["RightHand"]["position"][0] + 0.68) < 0.06, slanted_wide["joints"]["RightHand"]
        assert slanted_wide["joints"]["RightHand"]["confidence"] > 0.35, slanted_wide["joints"]["RightHand"]
        assert abs(slanted_wide["joints"]["RightUpLeg"]["position"][0] + 0.096) < 0.025, slanted_wide["joints"]["RightUpLeg"]
        assert abs(slanted_wide["joints"]["RightLeg"]["position"][0] + 0.173) < 0.04, slanted_wide["joints"]["RightLeg"]
        assert abs(slanted_wide["joints"]["RightFoot"]["position"][0] + 0.25) < 0.04, slanted_wide["joints"]["RightFoot"]

        slanted_missing = result["slanted_missing_arm"]
        assert slanted_missing["complete"] is False, slanted_missing
        assert slanted_missing["joints"]["RightHand"]["confidence"] < 0.35, slanted_missing["joints"]["RightHand"]

        bent_legs = result["bent_legs_tpose"]
        assert abs(bent_legs["joints"]["RightHand"]["normalized"][1] - 0.76) < 0.05, bent_legs["joints"]["RightHand"]
        assert abs(bent_legs["joints"]["RightHand"]["position"][0] + 0.68) < 0.06, bent_legs["joints"]["RightHand"]
        assert bent_legs["joints"]["RightHand"]["confidence"] > 0.35, bent_legs["joints"]["RightHand"]

        staggered = result["staggered_feet"]
        assert -0.03 < staggered["joints"]["LeftToeBase"]["position"][2] < 0.075, staggered["joints"]["LeftToeBase"]
        assert staggered["joints"]["RightToeBase"]["position"][2] > 0.16, staggered["joints"]["RightToeBase"]

        wide_apose = result["wide_apose"]
        bent = result["bent_inward_apose"]
        assert abs(bent["joints"]["RightHand"]["normalized"][1] - 0.455) < 0.06, bent["joints"]["RightHand"]
        assert abs(bent["joints"]["RightHand"]["position"][0] + 0.30) < 0.06, bent["joints"]["RightHand"]

        assert result["dense_arms_error"] is None, result["dense_arms_error"]
        assert result["dense_arms"]["complete"] is True, result["dense_arms"]

        bent_down = result["bent_down_arms"]
        assert abs(bent_down["joints"]["RightHand"]["normalized"][1] - 0.455) < 0.06, bent_down["joints"]["RightHand"]
        assert abs(bent_down["joints"]["RightHand"]["position"][0] + 0.61) < 0.06, bent_down["joints"]["RightHand"]
        assert bent_down["joints"]["RightHand"]["confidence"] > 0.35, bent_down["joints"]["RightHand"]

        assert wide_apose["joints"]["RightHand"]["confidence"] <= 0.301, wide_apose["joints"]["RightHand"]
        assert wide_apose["complete"] is False, wide_apose

        missing_arm_wide = result["missing_arm_wide"]
        assert missing_arm_wide["complete"] is False, missing_arm_wide
        assert missing_arm_wide["joints"]["RightHand"]["confidence"] <= 0.301, missing_arm_wide["joints"]["RightHand"]

        turned_out = result["turned_out_feet"]
        assert turned_out["joints"]["RightToeBase"]["position"][2] > 0.06, turned_out["joints"]["RightToeBase"]
        assert turned_out["joints"]["LeftToeBase"]["position"][2] > 0.06, turned_out["joints"]["LeftToeBase"]

        base = result["tpose"]["joints"]
        rotated = result["rotated_scaled"]["joints"]
        for slot in required:
            for component in range(3):
                assert abs(base[slot]["normalized"][component] - rotated[slot]["normalized"][component]) < 1e-5, {
                    "slot": slot,
                    "base": base[slot],
                    "rotated": rotated[slot]
                }

        missing = result["missing"]
        assert missing["complete"] is False, missing
        assert missing["confidence"] < 0.65, missing
        assert any("weak geometric evidence" in warning for warning in missing["warnings"]), missing
        assert min(
            missing["joints"][slot]["confidence"]
            for slot in ["RightUpLeg", "RightLeg", "RightFoot", "RightArm", "RightHand"]
        ) < 0.35, missing

        assert result["estimate_button_visible"] is True, result
        assert result["preview_started"] is True, result
        assert result["panel_visible"] is True, result
        before = result["preview_state_before"]
        assert len(before["joints"]) >= 22, before
        assert before["normalization"]["forwardSign"] == 1, before
        assert result["preview_line_hits"] == 0, result["preview_line_hits"]
        assert result["spatial_with_displaced_helper"] == result["spatial_before_preview"], {
            "before": result["spatial_before_preview"],
            "with_helper": result["spatial_with_displaced_helper"],
        }

        page.select_option("#autorig-forward-select", "-1")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.forwardSign === -1", timeout=5000)
        flipped = page.evaluate("() => window.Poser3DAutoRigPreview.state()")
        assert before["joints"]["RightToeBase"]["position"][2] > 0.03, before["joints"]["RightToeBase"]
        assert flipped["joints"]["RightToeBase"]["position"][2] < -0.02, {
            "before": before["joints"]["RightToeBase"],
            "flipped": flipped["joints"]["RightToeBase"]
        }
        page.select_option("#autorig-yaw-select", "2")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 2", timeout=5000)
        page.select_option("#autorig-yaw-select", "0")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 0", timeout=5000)
        assert page.locator("#autorig-mirror-edit-toggle").is_checked()
        page.uncheck("#autorig-mirror-edit-toggle")
        page.select_option("#autorig-yaw-select", "1")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 1", timeout=5000)
        assert not page.locator("#autorig-mirror-edit-toggle").is_checked()
        page.check("#autorig-mirror-edit-toggle")
        page.select_option("#autorig-yaw-select", "0")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 0", timeout=5000)

        export_check = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
            const previewGroup = item.root.getObjectByName(`${item.name}_autorig_preview`);
            const originalRender = renderer.render.bind(renderer);
            let visibleDuringExport = null;
            renderer.render = (renderScene, renderCamera) => {
                visibleDuringExport = previewGroup.visible;
                originalRender(renderScene, renderCamera);
            };
            renderForExport();
            renderer.render = originalRender;
            return { visibleDuringExport, visibleAfterExport: previewGroup.visible };
        }""")
        assert export_check["visibleDuringExport"] is False, export_check
        assert export_check["visibleAfterExport"] is True, export_check

        clay_before = page.evaluate("""() => {
            window.Poser3DMaterials.setMode('clay', { silent: true });
            const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
            const preview = window.Poser3DAutoRigPreview.active();
            const handle = preview.handles.get('RightHand');
            const sourceMeshes = [];
            item.root.traverse((object) => {
                if (object.isMesh && !object.userData.poser3dAutoRigPreview) sourceMeshes.push(object);
            });
            return {
                handleType: handle.material.type,
                handleColor: handle.material.color.getHex(),
                sourceType: sourceMeshes[0].material.type,
                sourceColor: sourceMeshes[0].material.color.getHex()
            };
        }""")
        assert clay_before["handleType"] == "MeshBasicMaterial", clay_before
        assert clay_before["sourceType"] == "MeshStandardMaterial", clay_before

        start = result["right_hand_screen"]
        page.evaluate("() => window.Poser3DHistory.reset()")
        before_drag = page.evaluate("""() => ({
            state: window.Poser3DAutoRigPreview.state(),
            history: window.Poser3DHistory.debugInfo()
        })""")
        page.mouse.move(start["x"], start["y"])
        page.mouse.down()
        page.mouse.move(start["x"] + 72, start["y"] - 36, steps=8)
        page.mouse.up()
        page.wait_for_timeout(100)
        after_drag = page.evaluate("""() => ({
            state: window.Poser3DAutoRigPreview.state(),
            history: window.Poser3DHistory.debugInfo(),
            meshPositions: (() => {
                const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
                const output = [];
                item.root.traverse((object) => {
                    if (object.isMesh && !object.userData.poser3dAutoRigPreview) output.push(Array.from(object.geometry.getAttribute('position').array.slice(0, 18)));
                });
                return output;
            })(),
            previewEnvironmentFlagged: (() => {
                const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
                let allFlagged = true;
                item.root.traverse((object) => {
                    if (object.userData.poser3dAutoRigPreview && !object.userData.poser3dEnvironment) allFlagged = false;
                });
                return allFlagged;
            })(),
            materialColors: (() => {
                const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
                const preview = window.Poser3DAutoRigPreview.active();
                let sourceMesh = null;
                item.root.traverse((object) => {
                    if (!sourceMesh && object.isMesh && !object.userData.poser3dAutoRigPreview) sourceMesh = object;
                });
                return {
                    handleType: preview.handles.get('RightHand').material.type,
                    handleColor: preview.handles.get('RightHand').material.color.getHex(),
                    sourceColor: sourceMesh.material.color.getHex()
                };
            })()
        })""")

        before_pos = before_drag["state"]["joints"]["RightHand"]["position"]
        after_pos = after_drag["state"]["joints"]["RightHand"]["position"]
        moved = sum((after_pos[index] - before_pos[index]) ** 2 for index in range(3)) ** 0.5
        assert moved > 0.01, {"before": before_pos, "after": after_pos}
        left_before = before_drag["state"]["joints"]["LeftHand"]["position"]
        left_after = after_drag["state"]["joints"]["LeftHand"]["position"]
        left_moved = sum((left_after[index] - left_before[index]) ** 2 for index in range(3)) ** 0.5
        assert left_moved > 0.005, {"before": left_before, "after": left_after}
        assert after_drag["history"]["entries"] == before_drag["history"]["entries"], {"before": before_drag["history"], "after": after_drag["history"]}
        assert after_drag["history"]["batchDepth"] == 0, after_drag["history"]
        assert after_drag["meshPositions"] == result["original_mesh_positions"], "preview drag mutated source mesh geometry"
        assert after_drag["previewEnvironmentFlagged"] is True, "preview helpers must be excluded from control passes"
        assert after_drag["materialColors"]["handleType"] == "MeshBasicMaterial", after_drag["materialColors"]
        assert after_drag["materialColors"]["handleColor"] == clay_before["handleColor"], after_drag["materialColors"]
        assert after_drag["materialColors"]["sourceColor"] == clay_before["sourceColor"], after_drag["materialColors"]

        page.select_option("#autorig-yaw-select", "1")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 1", timeout=5000)
        preserved = page.evaluate("() => window.Poser3DAutoRigPreview.state()")
        preserved_delta = sum((preserved["joints"]["RightHand"]["position"][index] - after_pos[index]) ** 2 for index in range(3)) ** 0.5
        assert preserved_delta < 1e-8, {"corrected": after_pos, "preserved": preserved["joints"]["RightHand"]["position"]}
        page.select_option("#autorig-yaw-select", "0")
        page.wait_for_function("window.Poser3DAutoRigPreview.state()?.normalization?.yawSteps === 0", timeout=5000)
        page.click("#btn-autorig-reestimate")
        page.wait_for_timeout(150)
        reset_state = page.evaluate("() => window.Poser3DAutoRigPreview.state()")
        reset_delta = sum((reset_state["joints"]["RightHand"]["position"][index] - before_pos[index]) ** 2 for index in range(3)) ** 0.5
        corrected_delta = sum((reset_state["joints"]["RightHand"]["position"][index] - after_pos[index]) ** 2 for index in range(3)) ** 0.5
        assert reset_delta < 1e-6, {"reset": reset_state["joints"]["RightHand"]["position"], "original": before_pos}
        assert corrected_delta > 0.005, {"reset": reset_state["joints"]["RightHand"]["position"], "corrected": after_pos}

        cancel_drag_check = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
            const preview = window.Poser3DAutoRigPreview.active();
            const point = preview.handles.get('RightHand').getWorldPosition(new THREE.Vector3()).project(camera);
            const rect = renderer.domElement.getBoundingClientRect();
            return {
                x: rect.left + (point.x + 1) * 0.5 * rect.width,
                y: rect.top + (1 - point.y) * 0.5 * rect.height,
                itemId: item.id
            };
        }""")
        page.mouse.move(cancel_drag_check["x"], cancel_drag_check["y"])
        page.mouse.down()
        page.mouse.move(cancel_drag_check["x"] + 8, cancel_drag_check["y"] + 8, steps=2)
        stopped_mid_drag = page.evaluate("""() => {
            window.Poser3DAutoRigPreview.stop();
            return { controlsEnabled: controls.enabled };
        }""")
        page.mouse.up()
        assert stopped_mid_drag["controlsEnabled"] is True, stopped_mid_drag
        page.evaluate("""(itemId) => {
            const item = sceneRegistry.find((entry) => String(entry.id) === String(itemId));
            window.Poser3DAutoRigPreview.start(item, {});
        }""", cancel_drag_check["itemId"])

        ground_check = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
            const preview = window.Poser3DAutoRigPreview.active();
            const handle = preview.handles.get('RightHand');
            handle.position.y = -0.45;
            item.root.updateMatrixWorld(true);
            const result = window.Poser3DStudioTools.groundObject(item, { markDirty: false, recordHistory: false, announce: false });
            return { ok: result.ok, deltaY: result.deltaY, rootY: item.root.position.y };
        }""")
        assert ground_check["ok"] is True, ground_check
        assert ground_check["deltaY"] < 0.001, ground_check

        removal_check = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.name === 'Skeleton estimate humanoid');
            removeRegistryItem(item);
            return {
                previewActive: Boolean(window.Poser3DAutoRigPreview.active()),
                panelHidden: document.getElementById('autorig-preview-panel')?.hidden === true
            };
        }""")
        assert removal_check["previewActive"] is False, removal_check
        assert removal_check["panelHidden"] is True, removal_check

        browser.close()

    assert not errors, errors


if __name__ == "__main__":
    main()
