import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import requests
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "test-results" / "fixtures"
FBX_FIXTURE = FIXTURES / "mixamo_fixture.fbx"
GLB_FIXTURE = FIXTURES / "mixamo_fixture.glb"
FIXTURE_GENERATOR = ROOT / "tools" / "generate_mixamo_fbx_fixture.py"


def blender_executable():
    env = os.environ.get("BLENDER_EXE")
    if env and Path(env).exists():
        return env
    program_files = os.environ.get("ProgramFiles") or os.environ.get("PROGRAMFILES")
    if program_files:
        for candidate in sorted((Path(program_files) / "Blender Foundation").glob("Blender */blender.exe")):
            return str(candidate)
    return shutil.which("blender")


def ensure_fixture(path):
    if path.exists() and path.stat().st_size > 1000:
        return True
    blender = blender_executable()
    if not blender:
        return False
    FIXTURES.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [blender, "-b", "--python", str(FIXTURE_GENERATOR), "--", str(path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=90,
    )
    return result.returncode == 0 and path.exists() and path.stat().st_size > 1000


def write_obj_fixture(path):
    path.write_text(
        "\n".join([
            "o static_cube",
            "v -0.2 -0.2 -0.2", "v 0.2 -0.2 -0.2", "v 0.2 0.2 -0.2", "v -0.2 0.2 -0.2",
            "v -0.2 -0.2 0.2", "v 0.2 -0.2 0.2", "v 0.2 0.2 0.2", "v -0.2 0.2 0.2",
            "f 1 2 3 4", "f 5 8 7 6", "f 1 5 6 2", "f 2 6 7 3", "f 3 7 8 4", "f 5 1 4 8",
            "",
        ]),
        encoding="utf-8",
    )


def write_gltf_fixture(path):
    import base64
    import struct
    positions = struct.pack("<9f", -0.2, -0.2, 0.0, 0.2, -0.2, 0.0, 0.0, 0.2, 0.0)
    indices = struct.pack("<3H", 0, 1, 2)
    payload = positions + indices + b"\x00\x00"
    gltf = {
        "asset": {"version": "2.0", "generator": "Poser3D test fixture"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 0}]}],
        "materials": [{"name": "fixture_gltf_red", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.05, 0.05, 1.0]}}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [-0.2, -0.2, 0.0], "max": [0.2, 0.2, 0.0]},
            {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"}
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(positions), "target": 34962},
            {"buffer": 0, "byteOffset": len(positions), "byteLength": len(indices), "target": 34963}
        ],
        "buffers": [{"byteLength": len(payload), "uri": "data:application/octet-stream;base64," + base64.b64encode(payload).decode("ascii")}],
        "images": [{"uri": "external_texture.png", "name": "unused_external_reference"}]
    }
    path.write_text(json.dumps(gltf), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8188")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []
    result = {}

    if not ensure_fixture(FBX_FIXTURE) or not ensure_fixture(GLB_FIXTURE):
        raise RuntimeError("Blender-generated Mixamo-style FBX/GLB fixtures are unavailable")

    with tempfile.TemporaryDirectory() as tmp:
        obj_path = Path(tmp) / "static_cube.obj"
        gltf_path = Path(tmp) / "portability_triangle.gltf"
        write_obj_fixture(obj_path)
        write_gltf_fixture(gltf_path)

        try:
            with open(obj_path, "rb") as handle:
                upload = requests.post(base_url + "/Poser3D/UploadGLB", files={"file": ("static_cube.obj", handle, "text/plain")}, timeout=20)
            result["backend_obj_upload"] = upload.json()
            assert upload.status_code == 200, result["backend_obj_upload"]
            result["backend_obj_status"] = requests.get(base_url + "/Poser3D/GLBStatus", timeout=20).json()
            assert result["backend_obj_status"]["format"] == "obj", result["backend_obj_status"]
        finally:
            requests.post(base_url + "/Poser3D/ClearGLB", timeout=20)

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
            page.goto(base_url + "/poser3d_ui/index.html?imports-bonemap=1", timeout=90000)
            page.wait_for_load_state("networkidle", timeout=90000)
            if page.locator("#btn-quickstart-close").count():
                page.click("#btn-quickstart-close", force=True)
            page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

            page.set_input_files("#model-upload", str(gltf_path))
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'gltf')", timeout=15000)
            page.wait_for_function("sceneRegistry.find((item) => item.assetReport?.format === 'gltf')?.assetReport?.external_dependency_count === 1", timeout=15000)
            result["gltf_report"] = page.evaluate("sceneRegistry.find((item) => item.assetReport?.format === 'gltf').assetReport")
            assert result["gltf_report"]["mesh_count"] >= 1, result["gltf_report"]
            assert ".gltf" in result["gltf_report"]["portability_warning"], result["gltf_report"]
            assert result["gltf_report"]["portable"] is False, result["gltf_report"]
            assert result["gltf_report"]["external_dependency_count"] == 1, result["gltf_report"]
            assert result["gltf_report"]["external_dependencies"] == ["external_texture.png"], result["gltf_report"]

            page.set_input_files("#model-upload", str(obj_path))
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'obj')", timeout=15000)
            result["obj_report"] = page.evaluate("sceneRegistry.find((item) => item.assetReport?.format === 'obj').assetReport")
            assert result["obj_report"]["mesh_count"] >= 1, result["obj_report"]
            assert result["obj_report"]["skinned_mesh_count"] == 0, result["obj_report"]
            assert result["obj_report"]["keypoint_status"] == "none", result["obj_report"]

            page.set_input_files("#model-upload", str(FBX_FIXTURE))
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'fbx')", timeout=15000)
            result["fbx_report"] = page.evaluate("sceneRegistry.find((item) => item.assetReport?.format === 'fbx').assetReport")
            assert result["fbx_report"]["mesh_count"] >= 1, result["fbx_report"]
            assert result["fbx_report"]["skinned_mesh_count"] >= 1, result["fbx_report"]
            assert result["fbx_report"]["bone_count"] >= 13, result["fbx_report"]
            assert result["fbx_report"]["pre_skinned"] is True, result["fbx_report"]
            assert result["fbx_report"]["animation_clip_count"] >= 1, result["fbx_report"]
            assert result["fbx_report"]["matched_core_joint_count"] >= 10, result["fbx_report"]

            result["fbx_ik"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'fbx');
                const bones = [];
                item.root.traverse((object) => { if (object.isBone) bones.push(object); });
                return window.SkeletonRig.inspectIKChains(bones);
            }""")
            labels = {entry["label"] for entry in result["fbx_ik"]}
            assert "Left foot" in labels and "Right hand" in labels, result["fbx_ik"]

            page.set_input_files("#model-upload", str(GLB_FIXTURE))
            page.wait_for_function("sceneRegistry.some((item) => item.assetReport?.format === 'glb' && item.assetReport?.source_file_name === 'mixamo_fixture.glb')", timeout=15000)
            result["skinned_glb_report"] = page.evaluate("sceneRegistry.find((item) => item.assetReport?.source_file_name === 'mixamo_fixture.glb').assetReport")
            assert result["skinned_glb_report"]["skinned_mesh_count"] >= 1, result["skinned_glb_report"]
            assert result["skinned_glb_report"]["pre_skinned"] is True, result["skinned_glb_report"]
            assert result["skinned_glb_report"]["animation_clip_count"] >= 1, result["skinned_glb_report"]
            assert result["skinned_glb_report"]["matched_core_joint_count"] >= 10, result["skinned_glb_report"]

            result["import_dimensions"] = page.evaluate("""() => {
                const measure = (predicate) => {
                    const item = sceneRegistry.find(predicate);
                    const box = new THREE.Box3().setFromObject(item.root);
                    const size = box.getSize(new THREE.Vector3());
                    return { x: size.x, y: size.y, z: size.z };
                };
                return {
                    fbx: measure((entry) => entry.assetReport?.format === 'fbx'),
                    glb: measure((entry) => entry.assetReport?.source_file_name === 'mixamo_fixture.glb')
                };
            }""")
            assert result["import_dimensions"]["fbx"]["y"] < 3.0, result["import_dimensions"]
            assert abs(result["import_dimensions"]["fbx"]["y"] - result["import_dimensions"]["glb"]["y"]) < 0.2, result["import_dimensions"]

            result["fbx_material_preservation"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.assetReport?.format === 'fbx');
                let mesh = null;
                item.root.traverse((object) => { if (!mesh && object.isSkinnedMesh) mesh = object; });
                const original = {
                    color: mesh?.material?.color?.getHexString?.() || null,
                    materialName: mesh?.material?.name || ''
                };
                window.Poser3DMaterials.setMode('clay', { silent: true });
                const clay = {
                    color: mesh?.material?.color?.getHexString?.() || null,
                    materialName: mesh?.material?.name || ''
                };
                window.Poser3DMaterials.setMode('original', { silent: true });
                return {
                    original,
                    clay,
                    restored: {
                        color: mesh?.material?.color?.getHexString?.() || null,
                        materialName: mesh?.material?.name || ''
                    },
                    skinned: mesh?.isSkinnedMesh === true
                };
            }""")
            assert result["fbx_material_preservation"]["skinned"] is True, result["fbx_material_preservation"]
            assert result["fbx_material_preservation"]["clay"]["materialName"] == "Poser3D neutral clay", result["fbx_material_preservation"]
            assert result["fbx_material_preservation"]["restored"] == result["fbx_material_preservation"]["original"], result["fbx_material_preservation"]

            result["manual_bonemap"] = page.evaluate("""() => {
                const mk = (name, x, y, z, parent) => {
                    const bone = new THREE.Bone();
                    bone.name = name;
                    bone.position.set(x, y, z);
                    if (parent) parent.add(bone);
                    return bone;
                };
                const root = new THREE.Group();
                root.name = 'manual-map-fixture';
                const hips = mk('RootPelvisX', 0, 1, 0, null);
                const spine = mk('TorsoLowerX', 0, 0.2, 0, hips);
                const chest = mk('TorsoUpperX', 0, 0.25, 0, spine);
                const neck = mk('NeckJointX', 0, 0.2, 0, chest);
                mk('HeadJointX', 0, 0.15, 0, neck);
                const lsh = mk('ArmUpperLeftX', -0.18, 0.03, 0, chest);
                const lel = mk('ArmLowerLeftX', -0.25, 0, 0, lsh);
                mk('HandTipLeftX', -0.23, 0, 0, lel);
                const rsh = mk('ArmUpperRightX', 0.18, 0.03, 0, chest);
                const rel = mk('ArmLowerRightX', 0.25, 0, 0, rsh);
                mk('HandTipRightX', 0.23, 0, 0, rel);
                const lhip = mk('LegUpperLeftX', -0.1, -0.05, 0, hips);
                const lkn = mk('LegLowerLeftX', 0, -0.4, 0, lhip);
                mk('FootEndLeftX', 0, -0.4, 0, lkn);
                const rhip = mk('LegUpperRightX', 0.1, -0.05, 0, hips);
                const rkn = mk('LegLowerRightX', 0, -0.4, 0, rhip);
                mk('FootEndRightX', 0, -0.4, 0, rkn);
                root.add(hips);
                root.updateMatrixWorld(true);
                scene.add(root);
                const item = { id: 'manual-map-fixture', name: 'manual map fixture', root };
                sceneRegistry.push(item);
                const before = window.Poser3DControlPasses.inspectRig(root);
                window.Poser3DBoneMapping.set(item.id, {
                    hips: 'RootPelvisX', neck: 'NeckJointX', head: 'HeadJointX',
                    left_shoulder: 'ArmUpperLeftX', left_elbow: 'ArmLowerLeftX', left_wrist: 'HandTipLeftX',
                    right_shoulder: 'ArmUpperRightX', right_elbow: 'ArmLowerRightX', right_wrist: 'HandTipRightX',
                    left_hip: 'LegUpperLeftX', left_knee: 'LegLowerLeftX', left_ankle: 'FootEndLeftX',
                    right_hip: 'LegUpperRightX', right_knee: 'LegLowerRightX', right_ankle: 'FootEndRightX'
                });
                const after = window.Poser3DControlPasses.inspectRig(root, item.boneMap);
                const metadataObject = window.Poser3DSceneMetadata.build('bonemap-test').objects.find((object) => object.name === item.name);
                return {
                    before,
                    after,
                    apiValue: window.Poser3DBoneMapping.get(item.id),
                    metadataBoneMap: metadataObject?.bone_map || null,
                    controlPerson: window.Poser3DControlPasses.capture({scene, camera, renderer, registry: [item], width: 256, height: 256}).keypoints.people[0] || null
                };
            }""")
            assert result["manual_bonemap"]["before"]["matched_core_joint_count"] == 0, result["manual_bonemap"]
            assert result["manual_bonemap"]["after"]["matched_core_joint_count"] == 13, result["manual_bonemap"]
            assert result["manual_bonemap"]["metadataBoneMap"]["hips"] == "RootPelvisX", result["manual_bonemap"]
            assert result["manual_bonemap"]["controlPerson"]["keypoint_status"] == "partial", result["manual_bonemap"]
            assert result["manual_bonemap"]["controlPerson"]["missing_hand_keypoints"] == ["left_hand", "right_hand"], result["manual_bonemap"]

            result["bonemap_restore"] = page.evaluate("""() => {
                const item = sceneRegistry.find((entry) => entry.id === 'manual-map-fixture');
                const saved = window.Poser3DSceneMetadata.build('bonemap-restore-test');
                item.boneMap = {};
                window.postMessage({ type: 'poser3d:restore_scene', scene: saved }, '*');
                return saved.objects.find((object) => object.name === item.name)?.bone_map || null;
            }""")
            assert result["bonemap_restore"]["hips"] == "RootPelvisX", result["bonemap_restore"]
            page.wait_for_function("sceneRegistry.find((entry) => entry.id === 'manual-map-fixture')?.boneMap?.hips === 'RootPelvisX'", timeout=10000)
            result["console_errors"] = errors
            print(json.dumps(result, indent=2))
            browser.close()
            assert not errors, errors


if __name__ == "__main__":
    main()
