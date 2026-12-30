import base64
import importlib.util
import json
import os
import sys
import types
import unittest
from io import BytesIO
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
COMFY_ROOT = Path(os.environ.get("POSER3D_COMFY_ROOT", ""))
if not COMFY_ROOT or not (COMFY_ROOT / "comfy_api").is_dir():
    raise unittest.SkipTest("set POSER3D_COMFY_ROOT to a ComfyUI checkout")
if str(COMFY_ROOT) not in sys.path:
    sys.path.insert(0, str(COMFY_ROOT))

package = types.ModuleType("poser3d_spatial_manifest_package")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
spec = importlib.util.spec_from_file_location(
    "poser3d_spatial_manifest_package.node",
    REPO_ROOT / "node.py",
)
node_module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = node_module
spec.loader.exec_module(node_module)


def image_data_url(width, height, red):
    image = Image.new("RGB", (width, height), (red, 0, 0))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def spatial_fixture():
    return {
        "object_id": 42,
        "object_name": "fixture",
        "root_name": "fixture_root",
        "semantic_tag": "object",
        "visible": True,
        "world_bbox": {"min": [0, 0, 0], "max": [1, 2, 1]},
        "screen_bbox": {"x0": 1.0, "y0": 2.0, "x1": 5.0, "y1": 4.0, "width": 4.0, "height": 2.0, "center": [3.0, 3.0]},
        "normalized_bbox": {"x0": 0.125, "y0": 1 / 3, "x1": 0.625, "y1": 2 / 3, "width": 0.5, "height": 1 / 3, "center": [0.375, 0.5]},
        "corners_screen": [[1.0, 2.0], [5.0, 4.0], [1.0, 4.0], [5.0, 2.0], [1.0, 2.0], [5.0, 4.0], [1.0, 4.0], [5.0, 2.0]],
        "depth_range": {"near": 4.0, "far": 6.0, "space": "view", "approximate": True},
        "in_frame": True,
    }


def bundle_fixture():
    return {
        "schema": "poser3d-control-pack/v1",
        "width": 8,
        "height": 6,
        "passes": {"label_id": image_data_url(8, 6, 1)},
        "objects": [{
            "index": 0,
            "label": 1,
            "id": 42,
            "name": "fixture",
            "root_name": "fixture_root",
            "color": "#ff0000",
            "semantic_tag": "object",
            "primitive_type": "box",
            "object_id": "fixture-object",
            "role": "layout blocker",
            "description": "test object metadata",
            "locked": True,
            "visible": True,
            "spatial": spatial_fixture(),
        }],
        "keypoints": {"people": []},
    }


class SpatialManifestTests(unittest.TestCase):
    def test_horizontal_flip_flips_spatial_edges_without_mutating_source_bundle(self):
        bundle = bundle_fixture()
        original_json = json.dumps(bundle, sort_keys=True)
        control = node_module.Poser3D.decode_control_bundle(bundle, True, 8, 6)

        spatial = control["manifest"]["objects"][0].get("spatial")
        self.assertIsNotNone(spatial)
        self.assertEqual(spatial["screen_bbox"]["x0"], 3.0)
        self.assertEqual(spatial["screen_bbox"]["x1"], 7.0)
        self.assertEqual(spatial["screen_bbox"]["center"][0], 5.0)
        self.assertAlmostEqual(spatial["normalized_bbox"]["x0"], 0.375)
        self.assertAlmostEqual(spatial["normalized_bbox"]["x1"], 0.875)
        self.assertEqual(spatial["corners_screen"][0][0], 7.0)
        self.assertEqual(spatial["screen_bbox"]["y0"], 2.0)
        self.assertEqual(spatial["world_bbox"]["min"], [0, 0, 0])
        self.assertEqual(control["manifest"]["spatial"]["objects"][0]["screen_bbox"]["x1"], 7.0)
        self.assertEqual(json.dumps(bundle, sort_keys=True), original_json)

    def test_unflipped_manifest_preserves_spatial_edges(self):
        control = node_module.Poser3D.decode_control_bundle(bundle_fixture(), False, 8, 6)
        spatial = control["manifest"]["objects"][0].get("spatial")
        self.assertIsNotNone(spatial)
        self.assertEqual(spatial["screen_bbox"]["x0"], 1.0)
        self.assertEqual(spatial["screen_bbox"]["x1"], 5.0)
        self.assertEqual(control["manifest"]["spatial"]["objects"][0]["screen_bbox"]["x1"], 5.0)

    def test_manifest_preserves_additive_object_semantics(self):
        control = node_module.Poser3D.decode_control_bundle(bundle_fixture(), False, 8, 6)
        entry = control["manifest"]["objects"][0]
        self.assertEqual(entry["object_id"], "fixture-object")
        self.assertEqual(entry["semantic_tag"], "object")
        self.assertEqual(entry["primitive_type"], "box")
        self.assertEqual(entry["role"], "layout blocker")
        self.assertEqual(entry["description"], "test object metadata")
        self.assertIs(entry["locked"], True)

    def test_flip_keypoint_frame_mirrors_foot_keypoints_2d(self):
        frame = {
            "people": [{
                "pose_keypoints_2d": [2.0, 3.0, 1.0],
                "foot_keypoints_2d": [1.0, 5.0, 1.0, 0.0, 0.0, 0.0],
            }]
        }
        flipped = node_module.Poser3D.flip_keypoint_frame(frame, 10)
        self.assertEqual(flipped["people"][0]["pose_keypoints_2d"], [7.0, 3.0, 1.0])
        self.assertEqual(flipped["people"][0]["foot_keypoints_2d"], [8.0, 5.0, 1.0, 0.0, 0.0, 0.0])

    def test_prompt_hint_uses_locked_render_camera_elevation(self):
        meta = {
            "camera": {"elevation": 55.0},
            "render_camera": {"locked": True, "elevation": 2.0},
            "objects": [{"is_character": True, "visible": True, "character_index": 1, "facing_label": "front view"}],
        }
        hint = node_module.Poser3D.build_prompt_hint(meta)
        self.assertIn("eye-level camera angle", hint)
        self.assertNotIn("overhead", hint)

    def test_lighting_shadow_decodes_and_prompt_hint_includes_lighting_guidance(self):
        meta = {
            "camera": {"elevation": 10.0},
            "lighting": {
                "camera_relative": {
                    "key_side": "front-left",
                    "light_label": "upper front-left",
                    "shadow_label": "rear-right",
                }
            },
            "objects": [{"is_character": True, "visible": True, "character_index": 1, "facing_label": "front view"}],
        }
        hint = node_module.Poser3D.build_prompt_hint(meta)
        self.assertIn("directional key light from the upper front-left, casting grounded shadows toward the rear-right", hint)

    def test_flipped_prompt_hint_preserves_lens_focal_length_guidance(self):
        meta = {
            "camera": {"elevation": 5.0},
            "lens": {"focal_length_mm": 100},
            "objects": [
                {
                    "is_character": True,
                    "visible": True,
                    "character_index": 1,
                    "facing_label": "front view",
                    "spatial": {"in_frame": True, "normalized_bbox": {"x0": 0.35, "y0": 0.3, "x1": 0.65, "y1": 0.7, "height": 0.4}},
                }
            ],
        }
        hint = node_module.Poser3D.build_prompt_hint(meta)
        self.assertIn("100mm telephoto lens perspective", hint)
        self.assertNotIn("Wide-angle establishing full-scene shot", hint)

    def test_locked_render_camera_fov_and_orthographic_prompt_hint(self):
        # Locked render camera overrides changed editor lens focal length
        meta_locked = {
            "camera": {"elevation": 5.0},
            "lens": {"focal_length_mm": 24},
            "render_camera": {"locked": True, "fov": 27.0},
            "objects": [
                {
                    "is_character": True,
                    "visible": True,
                    "character_index": 1,
                    "facing_label": "front view",
                    "spatial": {"in_frame": True, "normalized_bbox": {"x0": 0.35, "y0": 0.25, "x1": 0.65, "y1": 0.75, "height": 0.5}},
                }
            ],
        }
        hint_locked = node_module.Poser3D.build_prompt_hint(meta_locked)
        self.assertIn("50mm lens perspective", hint_locked)
        self.assertNotIn("24mm", hint_locked)

        # Orthographic mode omits perspective lens wording
        meta_ortho = {
            "camera": {"elevation": 5.0},
            "camera_views": {"orthographic": True},
            "lens": {"focal_length_mm": 35},
            "objects": meta_locked["objects"],
        }
        hint_ortho = node_module.Poser3D.build_prompt_hint(meta_ortho)
        self.assertIn("in orthographic projection", hint_ortho)
        self.assertNotIn("lens perspective", hint_ortho)


if __name__ == "__main__":
    unittest.main()
