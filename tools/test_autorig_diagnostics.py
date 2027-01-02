import argparse
import json

from playwright.sync_api import sync_playwright


MHR_PARENTS = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 3, 3, 3, 3, 2, 2, 2, 2, 2, 1, 18, 19, 20, 21, 22, 23, 19, 19, 19, 19, 18, 18, 18, 18, 18, 1, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 42, 48, 49, 50, 42, 52, 53, 54, 42, 56, 57, 58, 42, 60, 61, 62, 63, 40, 40, 40, 40, 39, 39, 39, 39, 39, 37, 74, 75, 76, 77, 78, 79, 80, 81, 82, 78, 84, 85, 86, 78, 88, 89, 90, 78, 92, 93, 94, 78, 96, 97, 98, 99, 76, 76, 76, 76, 75, 75, 75, 75, 75, 37, 110, 110, 110, 113, 114, 114, 114, 117, 118, 119, 120, 113, 122, 113, 124, 113]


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
        page.goto(base_url + "/poser3d_ui/index.html?autorig-diagnostics=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = page.evaluate(
            """(mhrParents) => {
            const out = {};
            function makeMhrFixture(parents, breakHierarchy = false, prefix = 'bone') {
                const root = new THREE.Group();
                root.name = breakHierarchy ? 'generic-bone-fixture' : 'mhr-fixture';
                const bones = [];
                for (let index = 0; index < 127; index += 1) {
                    const bone = new THREE.Bone();
                    bone.name = `${prefix}_${String(index).padStart(3, '0')}`;
                    bone.position.set((index % 5) * 0.01, index * 0.002, 0);
                    bones.push(bone);
                }
                bones.forEach((bone, index) => {
                    let parentIndex = parents[index];
                    if (breakHierarchy && index === 75) parentIndex = 1;
                    if (parentIndex >= 0) bones[parentIndex].add(bone);
                    else root.add(bone);
                });
                root.updateMatrixWorld(true);
                return { root, bones };
            }

            const mhr = makeMhrFixture(mhrParents, false);
            out.mhr_validation = window.Poser3DHumanoidRig.validateRigBones(mhr.bones);
            out.mhr_control_report = window.Poser3DControlPasses.inspectRig(mhr.root);
            const jointMhr = makeMhrFixture(mhrParents, false, 'Joint');
            out.joint_mhr_validation = window.Poser3DHumanoidRig.validateRigBones(jointMhr.bones);
            const broken = makeMhrFixture(mhrParents, true);
            out.broken_family = window.Poser3DHumanoidRig.detectMhrRig(broken.bones);

            function makeRigifyFixture() {
                const root = new THREE.Group();
                const names = {
                    Hips: 'DEF-spine_rig', Spine: 'DEF-spine001_rig', Spine1: 'DEF-spine002_rig',
                    Spine2: 'DEF-spine003_rig', Neck: 'DEF-spine004_rig', Head: 'DEF-spine006_rig',
                    LeftToeBase: 'DEF-toeL_rig', RightToeBase: 'DEF-toeR_rig'
                };
                ['Left', 'Right'].forEach((side) => {
                    const suffix = side[0];
                    Object.assign(names, {
                        [`${side}Shoulder`]: `DEF-shoulder${suffix}_rig`,
                        [`${side}Arm`]: `DEF-upper_arm${suffix}_rig`,
                        [`${side}ForeArm`]: `DEF-forearm${suffix}_rig`,
                        [`${side}Hand`]: `DEF-hand${suffix}_rig`,
                        [`${side}UpLeg`]: `DEF-thigh${suffix}_rig`,
                        [`${side}Leg`]: `DEF-shin${suffix}_rig`,
                        [`${side}Foot`]: `DEF-foot${suffix}_rig`
                    });
                    ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach((finger) => {
                        const stem = finger === 'Thumb' ? 'thumb' : `f_${finger.toLowerCase()}`;
                        for (let joint = 1; joint <= 3; joint += 1) {
                            names[`${side}Hand${finger}${joint}`] = `DEF-${stem}0${joint}${suffix}_rig`;
                        }
                    });
                });
                const bones = Object.entries(names).map(([slot, name], index) => {
                    const bone = new THREE.Bone();
                    bone.name = name;
                    bone.position.set((index % 7) * 0.01, index * 0.002, 0);
                    root.add(bone);
                    return bone;
                });
                root.updateMatrixWorld(true);
                return { root, bones };
            }
            const rigify = makeRigifyFixture();
            out.rigify_validation = window.Poser3DHumanoidRig.validateRigBones(rigify.bones);
            out.rigify_control_report = window.Poser3DControlPasses.inspectRig(rigify.root);

            function addCylinder(root, name, radius, height, position) {
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, height, 12, 1),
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
            function addLimb(root, name, radius, start, end) {
                const a = new THREE.Vector3().fromArray(start);
                const b = new THREE.Vector3().fromArray(end);
                const direction = b.clone().sub(a);
                const length = direction.length();
                const mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(radius, radius, length, 12, 1),
                    new THREE.MeshStandardMaterial()
                );
                mesh.name = name;
                mesh.position.copy(a).add(b).multiplyScalar(0.5);
                mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
                root.add(mesh);
                return mesh;
            }
            function makeHumanoid(options = {}) {
                const root = new THREE.Group();
                root.name = 'synthetic-unrigged-humanoid';
                addCylinder(root, 'torso', 0.17, 0.72, [0, 1.12, 0]);
                addSphere(root, 'pelvis', 0.16, [0, 0.80, 0], [1.15, 0.75, 0.85]);
                addCylinder(root, 'neck', 0.045, 0.14, [0, 1.48, 0]);
                addSphere(root, 'head', 0.12, [0, 1.64, 0.01], [0.9, 1.08, 0.92]);
                [-1, 1].forEach((sign) => {
                    if (options.wideA) {
                        addLimb(root, `arm_${sign}`, 0.042, [sign * 0.20, 1.34, 0], [sign * 0.55, 0.73, 0]);
                        addSphere(root, `hand_${sign}`, 0.052, [sign * 0.56, 0.70, 0], [0.8, 1.1, 0.8]);
                    } else {
                        addCylinder(root, `arm_${sign}`, 0.042, 0.66, [sign * (options.armX ?? 0.29), 1.05, 0]);
                        addSphere(root, `hand_${sign}`, 0.052, [sign * (options.armX ?? 0.29), 0.69, 0], [0.8, 1.1, 0.8]);
                    }
                    addCylinder(root, `leg_${sign}`, 0.064, 0.72, [sign * 0.105, 0.39, 0]);
                    addSphere(root, `foot_${sign}`, 0.07, [sign * 0.105, 0.04, 0.055], [0.9, 0.35, 1.65]);
                });
                if (options.yaw) root.rotation.y = options.yaw;
                root.updateMatrixWorld(true);
                return root;
            }

            const humanoid = makeHumanoid();
            out.humanoid_analysis = window.Poser3DAutoRigAnalysis.inspect(humanoid);
            const yawedWrapper = new THREE.Group();
            yawedWrapper.add(makeHumanoid({ yaw: Math.PI / 3 }));
            yawedWrapper.updateMatrixWorld(true);
            out.diagonal_humanoid_analysis = window.Poser3DAutoRigAnalysis.inspect(yawedWrapper);
            out.wide_arm_humanoid_analysis = window.Poser3DAutoRigAnalysis.inspect(makeHumanoid({ wideA: true }));
            const cubeRoot = new THREE.Group();
            cubeRoot.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
            cubeRoot.updateMatrixWorld(true);
            out.cube_analysis = window.Poser3DAutoRigAnalysis.inspect(cubeRoot);
            out.cube_button_shown = window.Poser3DAutoRigUI.shouldShowButton({ root: cubeRoot, assetReport: out.cube_analysis });
            out.unknown_button_shown = window.Poser3DAutoRigUI.shouldShowButton({
                root: humanoid,
                assetReport: { ...out.humanoid_analysis, rig_state: 'unrigged_unknown' }
            });

            const item = insertGLTFIntoScene({ scene: humanoid, animations: [] }, 'Synthetic unrigged humanoid', false, 'synthetic_unrigged_humanoid', null, 'synthetic_humanoid.glb', { markDirty: false });
            out.imported_report = item.assetReport;
            window.Poser3DAutoRigUI.refreshButton();
            out.button_visible_after_refresh = document.getElementById('btn-open-autorig')?.hidden === false;
            if (out.button_visible_after_refresh) {
                window.Poser3DAutoRigUI.open();
                out.modal_open = window.Poser3DAutoRigUI.isOpen();
                out.modal_text = document.getElementById('autorig-modal')?.innerText || '';
                window.Poser3DAutoRigUI.close();
            }
            const second = insertGLTFIntoScene({ scene: makeHumanoid(), animations: [] }, 'Second synthetic humanoid', false, 'second_synthetic_unrigged_humanoid', null, 'second_synthetic_humanoid.glb', { markDirty: false });
            setActiveItem(item);
            window.Poser3DAutoRigUI.open();
            setActiveItem(second);
            out.selection_modal_text = document.getElementById('autorig-modal')?.innerText || '';
            window.Poser3DAutoRigUI.close();
            return JSON.parse(JSON.stringify(out));
        }""",
            MHR_PARENTS,
        )

        catalog_results = page.evaluate("""async () => {
            const ids = ['08_drinks/drink_cola', '11_industrial/barrel_yellow', '01_seating/chair_jonas', '04_storage/locker_small', '04_storage/locker_tall'];
            const output = [];
            for (const id of ids) {
                const item = await window.Poser3DSceneObjects.spawn(id, { markDirty: false });
                const rawAnalysis = window.Poser3DAutoRigAnalysis.inspect(item.root);
                output.push({
                    id,
                    rigState: item?.assetReport?.rig_state || null,
                    rawRigState: rawAnalysis?.rig_state || null,
                    radialCrossSection: rawAnalysis?.radial_cross_section_score || 0,
                    buttonShown: window.Poser3DAutoRigUI.shouldShowButton(item),
                    reasons: item?.assetReport?.autorig_analysis?.classification_reasons || []
                });
            }
            return output;
        }""")

        validation = result["mhr_validation"]
        assert validation["rigFamily"] == "mhr", validation
        assert validation["missingRequiredBones"] == [], validation["missingRequiredBones"]
        assert validation["hasFingers"] is True, validation
        for slot in ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftHand", "RightFoot", "LeftToeBase", "RightHandPinky3"]:
            assert slot in validation["slotToBoneName"], (slot, validation["slotToBoneName"])
        assert result["broken_family"] is None
        joint_validation = result["joint_mhr_validation"]
        assert joint_validation["rigFamily"] == "mhr", joint_validation
        assert joint_validation["matchedCount"] == 52, joint_validation
        rigify_validation = result["rigify_validation"]
        assert rigify_validation["rigFamily"] == "rigify", rigify_validation
        assert rigify_validation["matchedCount"] == 52, rigify_validation
        assert rigify_validation["missingRequiredBones"] == [], rigify_validation
        assert rigify_validation["slotToBoneName"]["LeftHandIndex1"] == "DEF-f_index01L_rig", rigify_validation
        rigify_control = result["rigify_control_report"]
        assert rigify_control["keypoint_status"] == "complete", rigify_control
        assert rigify_control["missing_joints"] == [], rigify_control
        assert rigify_control["missing_hand_keypoints"] == [], rigify_control
        control = result["mhr_control_report"]
        assert control["keypoint_status"] == "complete", control
        assert control["missing_joints"] == [], control
        assert control["missing_hand_keypoints"] == [], control

        humanoid = result["humanoid_analysis"]
        assert humanoid["schema"] == "poser3d-autorig-analysis/v1", humanoid
        assert humanoid["rig_state"] == "unrigged_humanoid_candidate", humanoid
        assert humanoid["vertex_count"] > 500, humanoid
        assert humanoid["triangle_count"] > 250, humanoid
        assert humanoid["symmetry_score"] > 0.7, humanoid
        assert humanoid["orientation_confidence"] > 0.5, humanoid
        assert humanoid["connected_component_count"] >= 10, humanoid
        diagonal = result["diagonal_humanoid_analysis"]
        assert diagonal["rig_state"] == "unrigged_humanoid_candidate", diagonal
        assert diagonal["humanoid_confidence"] >= humanoid["humanoid_confidence"] - 0.08, {
            "base": humanoid,
            "diagonal": diagonal,
        }
        assert result["wide_arm_humanoid_analysis"]["rig_state"] == "unrigged_humanoid_candidate", result["wide_arm_humanoid_analysis"]

        cube = result["cube_analysis"]
        assert cube["rig_state"] == "static_prop", cube
        assert cube["connected_component_count"] == 1, cube
        assert result["cube_button_shown"] is False, result
        assert result["unknown_button_shown"] is True, result
        for catalog_result in catalog_results:
            assert catalog_result["rigState"] == "static_prop", catalog_result
            assert catalog_result["rawRigState"] != "unrigged_humanoid_candidate", catalog_result
            assert catalog_result["buttonShown"] is False, catalog_result
            assert any("scene-object catalog" in reason for reason in catalog_result["reasons"]), catalog_result
        assert [row["rawRigState"] for row in catalog_results[:2]] == ["static_prop", "static_prop"], catalog_results

        report = result["imported_report"]
        assert report["rig_state"] == "unrigged_humanoid_candidate", report
        assert report["vertex_count"] == humanoid["vertex_count"], report
        assert report["triangle_count"] == humanoid["triangle_count"], report
        assert report["autorig_analysis"]["rig_state"] == "unrigged_humanoid_candidate", report
        assert result["button_visible_after_refresh"] is True, result
        assert result["modal_open"] is True, result
        assert "Auto-rig readiness" in result["modal_text"], result["modal_text"]
        assert "humanoid shape evidence" in result["modal_text"], result["modal_text"]
        assert "Second synthetic humanoid" in result["selection_modal_text"], result["selection_modal_text"]
        assert "Synthetic unrigged humanoid" not in result["selection_modal_text"], result["selection_modal_text"]

        if errors:
            raise AssertionError("Browser console errors: " + json.dumps(errors))
        print(json.dumps({"ok": True, "humanoid_confidence": humanoid["humanoid_confidence"], "mhr_matched": validation["matchedCount"]}, indent=2))
        browser.close()


if __name__ == "__main__":
    main()
