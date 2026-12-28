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


if __name__ == "__main__":
    unittest.main()
