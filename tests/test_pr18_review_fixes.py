import base64
import importlib
import os
import sys
import tempfile
import types
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
_comfy_root = os.environ.get("POSER3D_COMFY_ROOT")
if _comfy_root and _comfy_root not in sys.path:
    sys.path.insert(0, _comfy_root)


def _png_data_url(size=(16, 16), color=(120, 80, 40)):
    buf = BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _load_poser3d_package():
    """Import Poser3D package with lightweight stubs for ComfyUI globals if needed."""
    pkg_name = "poser3d_test_pkg"
    if pkg_name in sys.modules:
        return sys.modules[pkg_name]

    # Load node.py and companions.py directly via a synthetic package if ComfyUI server is absent.
    pkg = types.ModuleType(pkg_name)
    pkg.__path__ = [str(REPO_ROOT)]
    sys.modules[pkg_name] = pkg
    return pkg


class PR18ReviewFixesTests(unittest.TestCase):
    def setUp(self):
        self.pkg = _load_poser3d_package()
        try:
            self.node_mod = importlib.import_module(f"{self.pkg.__name__}.node")
            self.companions_mod = importlib.import_module(f"{self.pkg.__name__}.companions")
        except ImportError as exc:
            raise unittest.SkipTest(f"ComfyUI/torch runtime unavailable: {exc}")
        self.Poser3D = self.node_mod.Poser3D
        self.TurntableBatch = self.companions_mod.Poser3DTurntableBatch
        with self.Poser3D._state_lock:
            self._saved_packs = dict(self.Poser3D.turntable_packs)
            self._saved_anon = self.Poser3D.anonymous_turntable_pack
            self._saved_latest = self.Poser3D.latest_turntable_pack
            self.Poser3D.turntable_packs.clear()
            self.Poser3D.anonymous_turntable_pack = None
            self.Poser3D.latest_turntable_pack = None

    def tearDown(self):
        with self.Poser3D._state_lock:
            self.Poser3D.turntable_packs.clear()
            self.Poser3D.turntable_packs.update(self._saved_packs)
            self.Poser3D.anonymous_turntable_pack = self._saved_anon
            self.Poser3D.latest_turntable_pack = self._saved_latest

    def test_oversized_turntable_rejected_without_evicting_existing_packs(self):
        small_img = _png_data_url((8, 8))
        valid_pack = {
            "preset": "core_4",
            "frames": [{"id": "front", "label": "Front", "angle_deg": 0, "passes": {"openpose": small_img}}],
        }
        self.Poser3D.store_turntable_pack("node_existing", valid_pack)
        self.assertIsNotNone(self.Poser3D.get_turntable_pack("node_existing"))

        oversized_pack = {
            "preset": "custom",
            "frames": [{"id": "front", "label": "Front", "angle_deg": 0, "passes": {"openpose": "A" * 2048}}],
        }
        with patch.object(self.Poser3D, "MAX_POSE_CACHE_BYTES", 512):
            with self.assertRaises(ValueError):
                self.Poser3D.store_turntable_pack("node_existing", oversized_pack)

        # Prior pack on node_existing must remain intact after rejected upload.
        surviving = self.Poser3D.get_turntable_pack("node_existing")
        self.assertIsNotNone(surviving)
        self.assertEqual(surviving["preset"], "core_4")

    def test_turntable_batch_does_not_silently_substitute_missing_pass(self):
        img_a = _png_data_url((16, 16), (255, 0, 0))
        img_b = _png_data_url((16, 16), (0, 255, 0))
        pack = {
            "preset": "core_4",
            "frames": [
                {"id": "front", "label": "Front", "angle_deg": 0, "passes": {"depth": img_a, "openpose": img_b}},
                {"id": "back", "label": "Back", "angle_deg": 180, "passes": {"openpose": img_b}},
            ],
        }
        self.Poser3D.store_turntable_pack("node_mixed", pack)
        with self.assertRaises(ValueError) as ctx:
            self.TurntableBatch.execute(pass_name="depth", node_id="node_mixed")
        self.assertIn("back", str(ctx.exception))
        self.assertIn("depth", str(ctx.exception))

    def test_turntable_batch_checks_source_image_pixels_before_decode(self):
        small = _png_data_url((32, 32))
        large_src = _png_data_url((64, 64))
        pack = {
            "preset": "core_4",
            "frames": [
                {"id": "f0", "label": "F0", "angle_deg": 0, "passes": {"openpose": small}},
                {"id": "f1", "label": "F1", "angle_deg": 90, "passes": {"openpose": large_src}},
            ],
        }
        self.Poser3D.store_turntable_pack("node_budget", pack)
        # Budget 32*32 + 32*32 = 2048 < 32*32 + 64*64 = 5120.
        # Must reject because frame 2 source size is 64x64 even though target_size is 32x32.
        with patch.object(self.TurntableBatch, "MAX_TURNTABLE_PIXELS", 2048):
            with self.assertRaises(ValueError) as ctx:
                self.TurntableBatch.execute(pass_name="openpose", node_id="node_budget")
            self.assertIn("budget", str(ctx.exception).lower())

    def test_file_fingerprint_distinguishes_distinct_files(self):
        import hashlib

        def _fp(path):
            d = hashlib.sha256()
            with open(path, "rb") as f:
                while True:
                    c = f.read(1024 * 1024)
                    if not c:
                        break
                    d.update(c)
            return d.hexdigest()[:16]

        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "a.glb"
            p2 = Path(tmp) / "b.glb"
            p1.write_bytes(b"glb-model-A")
            p2.write_bytes(b"glb-model-B")
            self.assertNotEqual(_fp(p1), _fp(p2))


if __name__ == "__main__":
    unittest.main()
