import argparse
import json
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright


def make_red_cube_glb(path):
    import numpy as np
    import trimesh
    from PIL import Image

    image = Image.new("RGB", (8, 8), (255, 32, 32))
    material = trimesh.visual.material.PBRMaterial(
        name="fixture_red",
        baseColorFactor=[220, 20, 20, 255],
        metallicFactor=0.0,
        roughnessFactor=0.5,
        baseColorTexture=image,
    )
    vertices = np.array([
        [-0.2, -0.2, 0.0], [0.2, -0.2, 0.0], [0.2, 0.2, 0.0], [-0.2, 0.2, 0.0],
    ], dtype=float)
    faces = np.array([[0, 1, 2], [0, 2, 3]])
    uv = np.array([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=float)
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv, image=image, material=material)
    scene = trimesh.Scene()
    scene.add_geometry(mesh, geom_name="red_cube")
    scene.export(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    with tempfile.TemporaryDirectory() as tmp:
        cube_path = Path(tmp) / "red_cube.glb"
        make_red_cube_glb(cube_path)

        errors = []
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
            page = browser.new_page(viewport={"width": 1100, "height": 800})
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.route("**/Poser3D/UploadGLB", lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body='{"status":"success","test_double":true}'
            ))
            page.goto(base_url + "/poser3d_ui/index.html?materials=1", timeout=90000)
            page.wait_for_load_state("networkidle", timeout=90000)
            page.wait_for_timeout(700)
            if page.locator("#btn-quickstart-close").count():
                page.click("#btn-quickstart-close", force=True)
            page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

            result = {}
            result["has_toggle"] = page.locator("#keep-materials-toggle").count() == 1
            assert result["has_toggle"], "missing Keep skins/materials toggle"
            result["toggle_default"] = page.locator("#keep-materials-toggle").is_checked()
            assert result["toggle_default"] is True, "Keep skins/materials should default on"

            result["builtin_report"] = page.evaluate("""() => {
                const item = builtInCharacters()[0];
                return item?.assetReport || null;
            }""")
            assert result["builtin_report"], "built-in body lacks assetReport"
            assert result["builtin_report"]["bone_count"] >= 40, result["builtin_report"]
            assert result["builtin_report"]["skinned_mesh_count"] >= 1, result["builtin_report"]
            assert result["builtin_report"]["keypoint_status"] == "complete", result["builtin_report"]
            assert result["builtin_report"]["preserved_animation_clips"] is True, result["builtin_report"]

            page.set_input_files("#model-upload", str(cube_path))
            page.wait_for_function("sceneRegistry.some((item) => item.assetId)", timeout=15000)
            page.wait_for_timeout(500)  # let matrix/skinning state settle before the alignment baseline
            result["custom_before"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetId);
                let mesh = null;
                item.root.traverse((object) => { if (!mesh && object.isMesh) mesh = object; });
                return {
                    mode: window.Poser3DMaterials?.mode?.() || null,
                    color: mesh?.material?.color?.getHexString?.() || null,
                    materialName: mesh?.material?.name || '',
                    materialSide: mesh?.material?.side,
                    hasTexture: Boolean(mesh?.material?.map),
                    report: item.assetReport || null,
                    metadata: window.Poser3DSceneMetadata.build('material-test').materials || null,
                    objectMetadata: window.Poser3DSceneMetadata.build('material-test').objects.find((object) => object.asset_id === item.assetId) || null
                };
            }""")
            assert result["custom_before"]["mode"] == "original", result["custom_before"]
            assert result["custom_before"]["color"] in ("dc1414", "e81414", "dc1414ff"), result["custom_before"]
            assert result["custom_before"]["materialSide"] == 0, result["custom_before"]
            assert result["custom_before"]["hasTexture"] is True, result["custom_before"]
            assert result["custom_before"]["report"]["mesh_count"] >= 1, result["custom_before"]
            assert result["custom_before"]["report"]["texture_count"] >= 1, result["custom_before"]
            assert result["custom_before"]["report"]["keypoint_status"] == "none", result["custom_before"]
            assert result["custom_before"]["metadata"]["mode"] == "original", result["custom_before"]
            assert result["custom_before"]["objectMetadata"]["material_mode"] == "original", result["custom_before"]
            assert result["custom_before"]["objectMetadata"]["asset_report"]["mesh_count"] >= 1, result["custom_before"]

            page.wait_for_function("""() => {
                const item = sceneRegistry.find((entry) => entry.assetId);
                return item?.assetReport?.portable === true;
            }""", timeout=10000)
            result["alias_reports"] = page.evaluate("""() => {
                function bone(name) { const object = new THREE.Bone(); object.name = name; return object; }
                function chain(names) {
                    const root = new THREE.Group();
                    let parent = root;
                    names.forEach((name) => { const item = bone(name); parent.add(item); parent = item; });
                    return root;
                }
                const vroid = chain(['J_Bip_C_Hips','J_Bip_C_Neck','J_Bip_C_Head','J_Bip_L_Shoulder','J_Bip_L_UpperArm','J_Bip_L_LowerArm','J_Bip_L_Hand','J_Bip_R_Shoulder','J_Bip_R_UpperArm','J_Bip_R_LowerArm','J_Bip_R_Hand','J_Bip_L_UpperLeg','J_Bip_L_LowerLeg','J_Bip_L_Foot','J_Bip_R_UpperLeg','J_Bip_R_LowerLeg','J_Bip_R_Foot']);
                const mixamo = chain(['mixamorig:Hips','mixamorig:Neck','mixamorig:Head','mixamorig:LeftShoulder','mixamorig:LeftArm','mixamorig:LeftForeArm','mixamorig:LeftHand','mixamorig:RightShoulder','mixamorig:RightArm','mixamorig:RightForeArm','mixamorig:RightHand','mixamorig:LeftUpLeg','mixamorig:LeftLeg','mixamorig:LeftFoot','mixamorig:RightUpLeg','mixamorig:RightLeg','mixamorig:RightFoot']);
                return {
                    vroid: window.Poser3DControlPasses.inspectRig(vroid),
                    mixamo: window.Poser3DControlPasses.inspectRig(mixamo)
                };
            }""")
            assert result["alias_reports"]["vroid"]["matched_core_joint_count"] == 13, result["alias_reports"]
            assert result["alias_reports"]["mixamo"]["matched_core_joint_count"] == 13, result["alias_reports"]

            result["ik_aliases"] = page.evaluate("""() => {
                function bone(name) { const object = new THREE.Bone(); object.name = name; return object; }
                function chain(names) {
                    let parent = null;
                    const bones = names.map((name) => {
                        const item = bone(name);
                        if (parent) parent.add(item);
                        parent = item;
                        return item;
                    });
                    return bones;
                }
                const mixamo = chain(['mixamorig:Hips','mixamorig:LeftUpLeg','mixamorig:LeftLeg','mixamorig:LeftFoot','mixamorig:RightArm','mixamorig:RightForeArm','mixamorig:RightHand']);
                const vroid = chain(['J_Bip_C_Hips','J_Bip_L_UpperLeg','J_Bip_L_LowerLeg','J_Bip_L_Foot','J_Bip_R_UpperArm','J_Bip_R_LowerArm','J_Bip_R_Hand']);
                const inspect = window.SkeletonRig?.inspectIKChains;
                return typeof inspect === 'function' ? { mixamo: inspect(mixamo), vroid: inspect(vroid) } : null;
            }""")
            assert result["ik_aliases"], "SkeletonRig.inspectIKChains is missing"
            assert any(chain["label"] == "Left foot" for chain in result["ik_aliases"]["mixamo"]), result["ik_aliases"]
            assert any(chain["label"] == "Right hand" for chain in result["ik_aliases"]["mixamo"]), result["ik_aliases"]
            assert any(chain["label"] == "Left foot" for chain in result["ik_aliases"]["vroid"]), result["ik_aliases"]
            assert any(chain["label"] == "Right hand" for chain in result["ik_aliases"]["vroid"]), result["ik_aliases"]

            result["partial_person_export"] = page.evaluate("""() => {
                function bone(name) { const object = new THREE.Bone(); object.name = name; return object; }
                const root = new THREE.Group();
                let parent = root;
                ['J_Bip_C_Hips','J_Bip_C_Neck','J_Bip_C_Head','J_Bip_L_UpperArm','J_Bip_L_LowerArm','J_Bip_L_Hand','J_Bip_R_UpperArm','J_Bip_R_LowerArm','J_Bip_R_Hand','J_Bip_L_UpperLeg','J_Bip_L_LowerLeg','J_Bip_L_Foot','J_Bip_R_UpperLeg','J_Bip_R_LowerLeg','J_Bip_R_Foot'].forEach((name) => {
                    const item = bone(name);
                    parent.add(item);
                    parent = item;
                });
                const item = { id: 'partial-fixture', name: 'partial fixture', root };
                scene.add(root);
                sceneRegistry.push(item);
                try {
                    const pack = window.Poser3DControlPasses.capture({ scene, camera, renderer, registry: sceneRegistry, width: 256, height: 256 });
                    return pack.keypoints.people.find((person) => person.object_id === 'partial-fixture') || null;
                } finally {
                    sceneRegistry.splice(sceneRegistry.indexOf(item), 1);
                    scene.remove(root);
                }
            }""")
            assert result["partial_person_export"], "partial rig was silently omitted from OpenPose people"
            assert result["partial_person_export"]["keypoint_status"] == "partial", result["partial_person_export"]
            assert result["partial_person_export"]["missing_hand_keypoints"] == ["left_hand", "right_hand"], result["partial_person_export"]
            confident = sum(1 for index in range(2, len(result["partial_person_export"]["pose_keypoints_2d"]), 3) if result["partial_person_export"]["pose_keypoints_2d"][index] > 0)
            assert confident >= 10, result["partial_person_export"]

            result["control_independence"] = page.evaluate("""() => {
                const capture = () => window.Poser3DControlPasses.capture({scene, camera, renderer, registry: sceneRegistry, width: 256, height: 256});
                window.Poser3DMaterials.setMode('original', { silent: true });
                const original = capture();
                window.Poser3DMaterials.setMode('clay', { silent: true });
                const clay = capture();
                window.Poser3DMaterials.setMode('original', { silent: true });
                return Object.fromEntries(Object.entries(original.passes).map(([name, value]) => [name, clay.passes[name] === value]));
            }""")
            assert all(result["control_independence"].values()), result["control_independence"]

            page.locator("#keep-materials-toggle").uncheck()
            page.wait_for_function("window.Poser3DMaterials && window.Poser3DMaterials.mode() === 'clay'", timeout=5000)
            result["custom_clay"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetId);
                let mesh = null;
                item.root.traverse((object) => { if (!mesh && object.isMesh) mesh = object; });
                const control = window.Poser3DControlPasses.capture({scene, camera, renderer, registry: sceneRegistry, width: 256, height: 256});
                return {
                    color: mesh?.material?.color?.getHexString?.() || null,
                    materialName: mesh?.material?.name || '',
                    report: item.assetReport || null,
                    control_pass_keys: Object.keys(control.passes)
                };
            }""")
            assert result["custom_clay"]["color"] == "bdbdbd", result["custom_clay"]
            assert result["custom_clay"]["materialName"] == "Poser3D neutral clay", result["custom_clay"]
            assert set(["shaded_mesh", "openpose", "depth", "normal", "label_id"]).issubset(result["custom_clay"]["control_pass_keys"]), result["custom_clay"]["control_pass_keys"]

            page.locator("#keep-materials-toggle").check()
            page.wait_for_function("window.Poser3DMaterials && window.Poser3DMaterials.mode() === 'original'", timeout=5000)
            result["custom_restored"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetId);
                let mesh = null;
                item.root.traverse((object) => { if (!mesh && object.isMesh) mesh = object; });
                return {
                    color: mesh?.material?.color?.getHexString?.() || null,
                    materialName: mesh?.material?.name || '',
                    hasTexture: Boolean(mesh?.material?.map),
                    metadata: window.Poser3DSceneMetadata.build('material-test').materials || null
                };
            }""")
            assert result["custom_restored"]["color"] in ("dc1414", "e81414", "dc1414ff"), result["custom_restored"]
            assert result["custom_restored"]["hasTexture"] is True, result["custom_restored"]
            assert result["custom_restored"]["metadata"]["mode"] == "original", result["custom_restored"]

            result["workflow_material_restore"] = page.evaluate("""() => {
                window.Poser3DMaterials.setMode('clay', { silent: true });
                const saved = window.Poser3DSceneMetadata.build('material-test');
                window.Poser3DMaterials.setMode('original', { silent: true });
                window.postMessage({ type: 'poser3d:restore_scene', scene: saved }, '*');
                return { saved_mode: saved.materials.mode, immediate_mode: window.Poser3DMaterials.mode() };
            }""")
            assert result["workflow_material_restore"]["saved_mode"] == "clay", result["workflow_material_restore"]
            page.wait_for_function("window.Poser3DMaterials.mode() === 'clay'", timeout=10000)
            result["workflow_mode_after_restore"] = page.evaluate("window.Poser3DMaterials.mode()")
            assert result["workflow_mode_after_restore"] == "clay", result["workflow_mode_after_restore"]
            page.evaluate("window.Poser3DMaterials.setMode('original', { silent: true })")

            result["console_errors"] = errors
            print(json.dumps(result, indent=2))
            browser.close()
            assert not errors, errors


if __name__ == "__main__":
    main()
