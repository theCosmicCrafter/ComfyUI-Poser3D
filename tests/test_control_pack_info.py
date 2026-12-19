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

package = types.ModuleType("poser3d_control_info_package")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
spec = importlib.util.spec_from_file_location(
    "poser3d_control_info_package.companions",
    REPO_ROOT / "companions.py",
)
companions = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = companions
spec.loader.exec_module(companions)


class ControlPackInfoTests(unittest.TestCase):
    def test_summary_includes_send_report_and_validation_details_from_scene_json(self):
        scene = {
            "schema": "poser3d-scene/v1",
            "send_report": {
                "sent_at": "2026-12-19T14:05:12.614Z",
                "validation": {
                    "errors": ["No visible scene objects."],
                    "warnings": ["Auto-sync is off."],
                },
            },
            "control_pack": {
                "schema": "poser3d-control-pack/v1",
                "width": 1024,
                "height": 720,
                "object_count": 2,
                "people_count": 1,
                "passes": ["openpose"],
                "objects": [{"name": "Female mannequin"}, {"name": "chair"}],
            },
        }

        output = companions.Poser3DControlPackInfo.execute(json.dumps(scene))
        width, height, object_count, people_count, summary = output.result

        self.assertEqual((width, height, object_count, people_count), (1024, 720, 2, 1))
        self.assertIn("Send report: 2026-12-19T14:05:12.614Z; validation has 1 error(s) and 1 warning(s).", summary)
        self.assertIn("Error: No visible scene objects.", summary)
        self.assertIn("Warning: Auto-sync is off.", summary)
        self.assertIn("Recommended wiring", summary)

    def test_summary_omits_send_report_when_absent(self):
        pack = {
            "schema": "poser3d-control-pack/v1",
            "width": 512,
            "height": 512,
            "object_count": 1,
            "people_count": 1,
            "passes": ["openpose", "depth"],
        }
        summary = companions.Poser3DControlPackInfo.execute(json.dumps(pack)).result[-1]
        self.assertNotIn("Send report:", summary)


if __name__ == "__main__":
    unittest.main()
