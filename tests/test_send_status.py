import base64
import importlib.util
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

package = types.ModuleType("poser3d_send_status_package")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
node_spec = importlib.util.spec_from_file_location(
    "poser3d_send_status_package.node",
    REPO_ROOT / "node.py",
)
node_module = importlib.util.module_from_spec(node_spec)
sys.modules[node_spec.name] = node_module
node_spec.loader.exec_module(node_module)


def png_data_url(width=8, height=6):
    buffer = BytesIO()
    Image.new("RGB", (width, height), (32, 64, 96)).save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class SendStatusTests(unittest.TestCase):
    def setUp(self):
        node_module.Poser3D.poses.clear()
        node_module.Poser3D.scene_metadata.clear()
        node_module.Poser3D.control_bundles.clear()

    def test_missing_node_reports_no_pose(self):
        report = node_module.Poser3D.describe_node_state("missing-node")
        self.assertEqual(report["node_id"], "missing-node")
        self.assertFalse(report["has_pose"])
        self.assertEqual(report["summary"], "3D Poser has not received a scene yet.")

    def test_stored_scene_report_includes_dimensions_objects_people_and_validation(self):
        metadata = {
            "schema": "poser3d-scene/v1",
            "render": {"width": 1024, "height": 720},
            "objects": [
                {"name": "Female mannequin", "is_character": True, "visible": True, "bone_count": 49},
                {"name": "chair", "is_character": False, "visible": True},
            ],
            "control_pack": {
                "object_count": 2,
                "people_count": 1,
                "passes": ["shaded_mesh", "openpose", "depth"],
            },
            "send_report": {
                "sent_at": "2026-12-19T13:00:00.000Z",
                "validation": {
                    "errors": [],
                    "warnings": ["No background plate is set."],
                },
            },
        }
        control_bundle = {
            "schema": "poser3d-control-pack/v1",
            "width": 1024,
            "height": 720,
            "passes": {"openpose": png_data_url()},
            "objects": [{"name": "Female mannequin"}],
            "keypoints": {"people": [{"object_name": "Female mannequin"}]},
        }
        node_module.Poser3D.store_node_state("node-7", png_data_url(8, 6), "", metadata, control_bundle)

        report = node_module.Poser3D.describe_node_state("node-7")

        self.assertTrue(report["has_pose"])
        self.assertFalse(report["has_background"])
        self.assertEqual(report["width"], 1024)
        self.assertEqual(report["height"], 720)
        self.assertEqual(report["object_count"], 2)
        self.assertEqual(report["people_count"], 1)
        self.assertEqual(report["passes"], ["shaded_mesh", "openpose", "depth"])
        self.assertEqual(report["sent_at"], "2026-12-19T13:00:00.000Z")
        self.assertEqual(report["warnings"], ["No background plate is set."])
        self.assertIn("1024x720", report["summary"])
        self.assertIn("1 posed body", report["summary"])

    def test_explicit_zero_counts_are_not_replaced_by_fallbacks(self):
        metadata = {
            "schema": "poser3d-scene/v1",
            "render": {"width": 1024, "height": 720},
            "objects": [{"name": "hidden chair", "visible": False}],
            "control_pack": {"object_count": 0, "people_count": 0, "passes": []},
        }
        control_bundle = {
            "schema": "poser3d-control-pack/v1",
            "width": 1024,
            "height": 720,
            "passes": {"openpose": png_data_url()},
            "objects": [{"name": "stale object"}],
            "keypoints": {"people": [{"object_name": "stale person"}]},
        }
        node_module.Poser3D.store_node_state("node-zero", png_data_url(8, 6), "", metadata, control_bundle)

        report = node_module.Poser3D.describe_node_state("node-zero")

        self.assertEqual(report["object_count"], 0)
        self.assertEqual(report["people_count"], 0)
        self.assertIn("0 object(s)", report["summary"])
        self.assertIn("0 posed bodies", report["summary"])

    def test_send_report_counts_are_fallback_when_control_summary_is_absent(self):
        metadata = {
            "schema": "poser3d-scene/v1",
            "render": {"width": 1024, "height": 720},
            "objects": [
                {"name": "visible person", "visible": True},
                {"name": "hidden chair", "visible": False},
            ],
            "send_report": {
                "sent_at": "2026-12-19T14:50:00.000Z",
                "object_count": 1,
                "people_count": 0,
                "width": 1024,
                "height": 720,
                "passes": [],
                "validation": {"errors": ["Control capture failed: forced"], "warnings": []},
            },
        }
        node_module.Poser3D.store_node_state("node-capture-failure", png_data_url(8, 6), "", metadata, None)

        report = node_module.Poser3D.describe_node_state("node-capture-failure")

        self.assertEqual(report["object_count"], 1)
        self.assertEqual(report["people_count"], 0)
        self.assertEqual(report["width"], 1024)
        self.assertEqual(report["height"], 720)
        self.assertEqual(report["errors"], ["Control capture failed: forced"])


if __name__ == "__main__":
    unittest.main()
