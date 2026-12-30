import sys
import unittest
from pathlib import Path

try:
    import numpy as np
except ImportError:
    np = None

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import pose_estimator  # noqa: E402


class PoseEstimatorGeometryTests(unittest.TestCase):
    def test_front_facing_pose_geometry(self):
        keypoints = {
            "nose": [0.50, 0.16, 0.95],
            "left_eye": [0.52, 0.14, 0.95],
            "right_eye": [0.48, 0.14, 0.95],
            "left_shoulder": [0.60, 0.28, 0.95],
            "right_shoulder": [0.40, 0.28, 0.95],
            "left_hip": [0.56, 0.56, 0.95],
            "right_hip": [0.44, 0.56, 0.95],
        }
        geom = pose_estimator.analyze_pose_geometry(keypoints)
        self.assertEqual(geom["facing"], "front")
        self.assertLess(abs(geom["yaw_deg"]), 22.0)
        self.assertAlmostEqual(geom["torso_lean_deg"], 0.0, places=2)

    def test_three_quarter_left_and_right_geometry(self):
        left_turn = {
            "nose": [0.46, 0.16, 0.95],
            "left_shoulder": [0.56, 0.28, 0.95],
            "right_shoulder": [0.44, 0.28, 0.95],
            "left_hip": [0.55, 0.56, 0.95],
            "right_hip": [0.45, 0.56, 0.95],
        }
        geom_left = pose_estimator.analyze_pose_geometry(left_turn)
        self.assertEqual(geom_left["facing"], "three_quarter_left")
        self.assertLess(geom_left["yaw_deg"], -22.0)

        right_turn = dict(left_turn, nose=[0.54, 0.16, 0.95])
        geom_right = pose_estimator.analyze_pose_geometry(right_turn)
        self.assertEqual(geom_right["facing"], "three_quarter_right")
        self.assertGreater(geom_right["yaw_deg"], 22.0)

    def test_side_and_back_geometry(self):
        side_left = {
            "nose": [0.44, 0.16, 0.95],
            "left_shoulder": [0.51, 0.28, 0.95],
            "right_shoulder": [0.49, 0.28, 0.95],
            "left_hip": [0.51, 0.56, 0.95],
            "right_hip": [0.49, 0.56, 0.95],
        }
        geom_side_l = pose_estimator.analyze_pose_geometry(side_left)
        self.assertEqual(geom_side_l["facing"], "side_left")
        self.assertEqual(geom_side_l["yaw_deg"], -82.0)

        side_right = dict(side_left, nose=[0.56, 0.16, 0.95])
        geom_side_r = pose_estimator.analyze_pose_geometry(side_right)
        self.assertEqual(geom_side_r["facing"], "side_right")
        self.assertEqual(geom_side_r["yaw_deg"], 82.0)

        back = {
            "left_shoulder": [0.40, 0.28, 0.95],
            "right_shoulder": [0.60, 0.28, 0.95],
            "left_hip": [0.44, 0.56, 0.95],
            "right_hip": [0.56, 0.56, 0.95],
        }
        geom_back = pose_estimator.analyze_pose_geometry(back)
        self.assertEqual(geom_back["facing"], "back")
        self.assertEqual(geom_back["yaw_deg"], 175.0)

    def test_torso_lean_is_clamped(self):
        extreme_lean = {
            "left_shoulder": [0.95, 0.50, 0.95],
            "right_shoulder": [0.85, 0.50, 0.95],
            "left_hip": [0.25, 0.56, 0.95],
            "right_hip": [0.15, 0.56, 0.95],
        }
        geom = pose_estimator.analyze_pose_geometry(extreme_lean)
        self.assertEqual(geom["torso_lean_deg"], 45.0)

    def test_aspect_ratio_padding_invariance(self):
        square_kps = {
            "nose": [0.51, 0.16, 0.95],
            "left_shoulder": [0.60, 0.28, 0.95],
            "right_shoulder": [0.40, 0.28, 0.95],
            "left_hip": [0.56, 0.56, 0.95],
            "right_hip": [0.44, 0.56, 0.95],
        }
        padded_wide_kps = {
            k: [0.5 + (v[0] - 0.5) * 0.5, v[1], v[2]]
            for k, v in square_kps.items()
        }
        geom_square = pose_estimator.analyze_pose_geometry(square_kps, aspect=1.0)
        geom_wide = pose_estimator.analyze_pose_geometry(padded_wide_kps, aspect=2.0)
        self.assertEqual(geom_wide["facing"], geom_square["facing"])
        self.assertAlmostEqual(geom_wide["yaw_deg"], geom_square["yaw_deg"], places=2)
        self.assertAlmostEqual(geom_wide["torso_lean_deg"], geom_square["torso_lean_deg"], places=2)

    def test_base64_and_rgb_validation(self):
        with self.assertRaises(ValueError):
            pose_estimator.estimate_pose_from_base64("")
        with self.assertRaises(ValueError):
            pose_estimator.estimate_pose_from_base64("not-valid-b64!!!")
        with self.assertRaises(ValueError):
            pose_estimator.estimate_pose_from_base64("AAAA", max_chars=2)
        with self.assertRaises(ValueError):
            pose_estimator.estimate_pose_from_rgb(None)
        if np is not None:
            with self.assertRaises(ValueError):
                pose_estimator.estimate_pose_from_rgb(np.zeros((4, 4, 3), dtype=np.uint8))

    def test_rgb_to_bgr_for_yolo_and_rgb_preserved_for_depth(self):
        if np is None:
            self.skipTest("numpy not installed")
        from unittest.mock import patch

        seen = {}

        class _FakeXY:
            def __init__(self, arr):
                self._arr = arr

            def __len__(self):
                return len(self._arr)

            def detach(self):
                return self

            def cpu(self):
                return self

            def numpy(self):
                return self._arr

        class _FakeKeypoints:
            def __init__(self):
                pts = np.zeros((1, 17, 2), dtype=np.float32)
                pts[0, 5] = [10.0, 12.0]  # left_shoulder
                pts[0, 6] = [22.0, 12.0]  # right_shoulder
                self.xy = _FakeXY(pts)
                self.conf = _FakeXY(np.ones((1, 17), dtype=np.float32))

        class _FakeResult:
            keypoints = _FakeKeypoints()
            boxes = None

        class _FakeModel:
            def predict(self, img, conf=0.25, verbose=False):
                seen["yolo"] = img.copy()
                return [_FakeResult()]

        rgb = np.zeros((16, 32, 3), dtype=np.uint8)
        rgb[..., 0] = 200  # R
        rgb[..., 1] = 100  # G
        rgb[..., 2] = 50   # B

        def _fake_depth(img):
            seen["depth"] = img.copy()
            return np.zeros((16, 32), dtype=np.float32), "fake-depth"

        with patch.object(pose_estimator, "_get_pose_model", return_value=(_FakeModel(), "fake-yolo")):
            with patch.object(pose_estimator, "estimate_depth_map", side_effect=_fake_depth):
                res = pose_estimator.estimate_pose_from_rgb(rgb, use_depth=True)

        self.assertTrue(res["found"])
        self.assertEqual(tuple(seen["yolo"][0, 0]), (50, 100, 200))
        self.assertEqual(tuple(seen["depth"][0, 0]), (200, 100, 50))

    def test_exif_orientation_transposed_before_inference(self):
        if np is None:
            self.skipTest("numpy not installed")
        import base64
        from io import BytesIO
        from unittest.mock import patch
        from PIL import Image

        # 32x16 stored image with EXIF Orientation=6 (Rotate 90 CW) -> 16x32 display
        im = Image.new("RGB", (32, 16), (10, 20, 30))
        exif = im.getexif()
        exif[0x0112] = 6
        buf = BytesIO()
        im.save(buf, format="JPEG", exif=exif.tobytes())
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        captured = {}

        def _fake_rgb(rgb_arr, conf=0.25, use_depth=True):
            captured["shape"] = rgb_arr.shape
            return {"found": False, "width": rgb_arr.shape[1], "height": rgb_arr.shape[0]}

        with patch.object(pose_estimator, "estimate_pose_from_rgb", side_effect=_fake_rgb):
            res = pose_estimator.estimate_pose_from_base64(b64)

        self.assertEqual(captured["shape"], (32, 16, 3))
        self.assertEqual(res["width"], 16)
        self.assertEqual(res["height"], 32)


if __name__ == "__main__":
    unittest.main()
