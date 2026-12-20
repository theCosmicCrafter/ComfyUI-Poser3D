import importlib.util
import json
import os
import sys
import types
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
COMFY_ROOT = Path(os.environ.get("POSER3D_COMFY_ROOT", ""))
if not COMFY_ROOT or not (COMFY_ROOT / "comfy_api").is_dir():
    raise unittest.SkipTest("set POSER3D_COMFY_ROOT to a ComfyUI checkout")
if str(COMFY_ROOT) not in sys.path:
    sys.path.insert(0, str(COMFY_ROOT))

package = types.ModuleType("poser3d_scene_data_package")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
spec = importlib.util.spec_from_file_location(
    "poser3d_scene_data_package.companions",
    REPO_ROOT / "companions.py",
)
companions = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = companions
spec.loader.exec_module(companions)


def scene_fixture(include_control_pack=True):
    scene = {
        "schema": "poser3d-scene/v1",
        "render": {"width": 1024, "height": 720},
        "validation": {
            "errors": ["example error"],
            "warnings": ["example warning"],
        },
        "objects": [
            {
                "name": "hero",
                "is_character": True,
                "visible": True,
                "bone_pose": [{"name": "hips"}],
                "asset_report": {"bone_count": 49},
                "spatial": {"object_name": "hero", "semantic_tag": "character", "screen_bbox": {"x0": 10, "y0": 20, "x1": 110, "y1": 220}},
            },
            {"name": "chair", "is_character": False, "visible": True, "spatial": {"object_name": "chair", "semantic_tag": "object"}},
            {"name": "hidden extra", "is_character": True, "visible": False, "bone_pose": [{"name": "hips"}]},
        ],
    }
    if include_control_pack:
        scene["control_pack"] = {
            "schema": "poser3d-control-pack/v1",
            "width": 1024,
            "height": 720,
            "object_count": 2,
            "people_count": 1,
            "spatial": {
                "schema": "poser3d-spatial/v1",
                "width": 1024,
                "height": 720,
                "objects": [{"object_name": "hero", "screen_bbox": {"x0": 11, "y0": 21, "x1": 111, "y1": 221}}],
            },
        }
    return scene


class SceneDataTests(unittest.TestCase):
    def test_schema_and_typed_outputs_from_scene_json(self):
        schema = companions.Poser3DSceneData.define_schema()
        self.assertEqual(schema.node_id, "Poser3DSceneData")

        output = companions.Poser3DSceneData.execute(json.dumps(scene_fixture()))
        width, height, aspect, object_count, people_count, rigged_count, character_count, validation_summary, spatial_json = output.result

        self.assertEqual((width, height), (1024, 720))
        self.assertAlmostEqual(aspect, 1024 / 720, places=5)
        self.assertEqual(object_count, 2)
        self.assertEqual(people_count, 1)
        self.assertEqual(rigged_count, 1)
        self.assertEqual(character_count, 1)
        self.assertIn("1 error(s)", validation_summary)
        self.assertIn("1 warning(s)", validation_summary)
        self.assertIn("example error", validation_summary)
        spatial = json.loads(spatial_json)
        self.assertEqual(spatial["schema"], "poser3d-spatial/v1")
        self.assertEqual(spatial["width"], 1024)
        self.assertEqual(spatial["objects"][0]["object_name"], "hero")
        self.assertEqual(spatial["objects"][0]["screen_bbox"]["x0"], 11)

    def test_fallback_counts_visible_scene_objects_and_collects_spatial_metadata(self):
        output = companions.Poser3DSceneData.execute(json.dumps(scene_fixture(include_control_pack=False)))
        width, height, aspect, object_count, people_count, rigged_count, character_count, validation_summary, spatial_json = output.result

        self.assertEqual((width, height, object_count, people_count, rigged_count, character_count), (1024, 720, 2, 0, 1, 1))
        spatial = json.loads(spatial_json)
        self.assertEqual([obj["object_name"] for obj in spatial["objects"]], ["hero", "chair"])
        self.assertNotIn("hidden extra", spatial_json)

    def test_explicit_zero_control_pack_object_count_is_preserved(self):
        scene = scene_fixture(include_control_pack=False)
        scene["control_pack"] = {
            "schema": "poser3d-control-pack/v1",
            "width": 1024,
            "height": 720,
            "object_count": 0,
            "people_count": 0,
        }
        output = companions.Poser3DSceneData.execute(json.dumps(scene))
        self.assertEqual(output.result[3], 0)
        self.assertEqual(output.result[4], 0)


if __name__ == "__main__":
    unittest.main()
