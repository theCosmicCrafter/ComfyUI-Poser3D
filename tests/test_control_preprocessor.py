import importlib.util
import json
import os
import sys
import types
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def find_comfy_root():
    configured = os.environ.get("POSER3D_COMFY_ROOT")
    if configured:
        return Path(configured)
    for parent in REPO_ROOT.parents:
        if (parent / "comfy").is_dir() and (parent / "comfy_api").is_dir():
            return parent
    return None


COMFY_ROOT = find_comfy_root()
if COMFY_ROOT is None:
    raise unittest.SkipTest("set POSER3D_COMFY_ROOT or run tests from a ComfyUI custom_nodes install")
if str(COMFY_ROOT) not in sys.path:
    sys.path.insert(0, str(COMFY_ROOT))

try:
    import torch
except ImportError as exc:
    raise unittest.SkipTest("torch is not installed") from exc

package = types.ModuleType("poser3d_preproc_pkg")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
comp_spec = importlib.util.spec_from_file_location(
    f"{package.__name__}.companions",
    REPO_ROOT / "companions.py",
)
companions = importlib.util.module_from_spec(comp_spec)
sys.modules[comp_spec.name] = companions
comp_spec.loader.exec_module(companions)


def _make_sample_control_pack(batch=1, h=64, w=64):
    char_mask = torch.zeros((h, w), dtype=torch.float32)
    char_mask[8:40, 8:28] = 1.0
    prop_mask = torch.zeros((h, w), dtype=torch.float32)
    prop_mask[24:56, 36:58] = 1.0
    alpha = torch.maximum(char_mask, prop_mask).unsqueeze(0).expand(batch, -1, -1)

    line_art = torch.ones((batch, h, w, 3), dtype=torch.float32)
    line_art[:, 16:32, 16:20, :] = 0.0  # character edge
    line_art[:, 30:48, 42:46, :] = 0.0  # prop edge

    depth = torch.zeros((batch, h, w, 3), dtype=torch.float32)
    depth[:, 40:, :, :] = 0.25  # floor outside alpha
    depth[:, 8:40, 8:28, :] = 0.55  # character
    depth[:, 24:56, 36:58, :] = 0.80  # prop

    normal = torch.zeros((batch, h, w, 3), dtype=torch.float32)
    normal[:, 8:40, 8:28, 0] = 0.5
    normal[:, 8:40, 8:28, 1] = 0.75
    normal[:, 8:40, 8:28, 2] = 0.9

    shaded = torch.zeros((batch, h, w, 3), dtype=torch.float32)
    shaded[:, 8:40, 8:28, :] = torch.tensor([0.8, 0.6, 0.4])

    openpose = torch.zeros((batch, h, w, 3), dtype=torch.float32)

    coco = [0.0] * 54
    coco[10 * 3:10 * 3 + 3] = [20.0, 38.0, 1.0]  # right_ankle
    coco[13 * 3:13 * 3 + 3] = [14.0, 38.0, 1.0]  # left_ankle
    feet = [
        12.0, 42.0, 1.0, 11.0, 41.0, 1.0, 14.0, 39.0, 1.0,
        22.0, 42.0, 1.0, 23.0, 41.0, 1.0, 20.0, 39.0, 1.0,
    ]

    return {
        "shaded_mesh": shaded,
        "openpose": openpose,
        "depth": depth,
        "normal": normal,
        "line_art": line_art,
        "color_id": torch.zeros((batch, h, w, 3), dtype=torch.float32),
        "object_masks": torch.stack([char_mask, prop_mask], dim=0),
        "alpha_mask": alpha,
        "keypoints": {
            "canvas_width": w,
            "canvas_height": h,
            "people": [{"pose_keypoints_2d": coco, "foot_keypoints_2d": feet}],
        },
        "manifest": {
            "objects": [
                {"name": "Female mannequin", "is_character": True, "character_index": 1, "semantic_tag": "character", "spatial": {"depth_range": {"near": 6.8}}},
                {"name": "Armchair Jesse", "is_character": False, "character_index": None, "semantic_tag": "seating", "spatial": {"depth_range": {"near": 6.5}}},
            ]
        },
    }


class ControlPreprocessorTests(unittest.TestCase):
    def test_schema_and_batch_shapes(self):
        schema = companions.Poser3DControlPreprocessor.define_schema()
        self.assertEqual(schema.node_id, "Poser3DControlPreprocessor")
        pack = _make_sample_control_pack(batch=4, h=64, w=64)
        outs = tuple(companions.Poser3DControlPreprocessor.execute(pack))
        self.assertEqual(len(outs), 7)
        for tensor in outs:
            self.assertEqual(tuple(tensor.shape), (4, 64, 64, 3))

    def test_soft_edge_separates_character_and_prop_weights(self):
        pack = _make_sample_control_pack()
        soft_edge, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(
                pack,
                character_edge_softness=0.0,
                prop_edge_softness=3.0,
                prop_edge_weight=0.0,
                edge_gain=1.0,
            )
        )
        # Character edge remains bright; prop edge is zeroed
        self.assertGreater(float(soft_edge[0, 20, 18].mean()), 0.9)
        self.assertLess(float(soft_edge[0, 38, 44].mean()), 0.01)

    def test_depth_modes_foreground_only_and_inverted(self):
        pack = _make_sample_control_pack()
        _, fg_depth, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(pack, depth_mode="foreground_only")
        )
        # Floor pixel outside alpha is zeroed; foreground spans ~[0.30, 0.96]
        self.assertEqual(float(fg_depth[0, 50, 5].mean()), 0.0)
        self.assertAlmostEqual(float(fg_depth[0, 20, 18].mean()), 0.30, places=2)
        self.assertAlmostEqual(float(fg_depth[0, 35, 45].mean()), 0.96, places=2)

        _, fg_inv, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(pack, depth_mode="foreground_only_inverted")
        )
        self.assertEqual(float(fg_inv[0, 50, 5].mean()), 0.0)
        self.assertGreater(float(fg_inv[0, 20, 18].mean()), float(fg_inv[0, 35, 45].mean()))

    def test_normal_directx_flips_green_only_inside_foreground(self):
        pack = _make_sample_control_pack()
        _, _, norm_dx, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(pack, normal_convention="directx_y_down")
        )
        self.assertAlmostEqual(float(norm_dx[0, 20, 18, 1]), 0.25, places=4)
        self.assertEqual(float(norm_dx[0, 5, 5].sum()), 0.0)

    def test_semantic_seg_and_openpose_feet_overlay(self):
        pack = _make_sample_control_pack()
        _, _, _, seg, ao, op_feet, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(pack, openpose_feet=True)
        )
        # Person = (150, 5, 61)/255, Chair = (204, 70, 3)/255, Floor = (80, 50, 50)/255
        self.assertAlmostEqual(float(seg[0, 20, 18, 0]), 150 / 255.0, places=2)
        self.assertAlmostEqual(float(seg[0, 35, 45, 0]), 204 / 255.0, places=2)
        self.assertAlmostEqual(float(seg[0, 50, 5, 0]), 80 / 255.0, places=2)
        self.assertGreater(float(ao[0, 20, 18].mean()), 0.5)
        self.assertGreater(float(op_feet[0, 42, 12].sum()), 0.1)

    def test_multi_region_conditioning_preserves_2region_and_supports_4region(self):
        t_subj = torch.ones((1, 4, 8))
        t_bg = torch.ones((1, 4, 8)) * 2
        t_r2 = torch.ones((1, 4, 8)) * 3
        t_r3 = torch.ones((1, 4, 8)) * 4
        t_glob = torch.ones((1, 4, 8)) * 5
        m = torch.ones((1, 16, 16))

        (cond_2,) = tuple(
            companions.Poser3DFramingConditioning.execute(
                [[t_subj, {}]], [[t_bg, {}]], m, m, global_cond=[[t_glob, {}]]
            )
        )
        self.assertEqual(len(cond_2), 4)

        (cond_4,) = tuple(
            companions.Poser3DFramingConditioning.execute(
                [[t_subj, {}]], [[t_bg, {}]], m, m,
                global_cond=[[t_glob, {}]],
                region_2_cond=[[t_r2, {}]], region_2_mask=m, region_2_strength=0.8,
                region_3_cond=[[t_r3, {}]], region_3_mask=m, region_3_strength=0.6,
            )
        )
        self.assertEqual(len(cond_4), 6)

    def test_keypoint_formatter_body_25_json(self):
        pack = _make_sample_control_pack()
        kp_json = json.dumps(pack["keypoints"])
        formatted, *_ = tuple(
            companions.Poser3DKeypointFormatter.execute(kp_json, output_format="body_25_json")
        )
        parsed = json.loads(formatted)
        self.assertEqual(len(parsed["people"][0]["pose_keypoints_2d"]), 75)
        self.assertEqual(parsed["people"][0]["pose_keypoints_2d"][19 * 3], 12.0)

    def test_recognizes_decoded_characters_and_imported_humanoids_without_is_character(self):
        pack = _make_sample_control_pack()
        # Simulate Poser3D.decode_control_bundle() output: no 'is_character' key,
        # imported humanoid has character_index=None & semantic_tag='object'
        pack["manifest"]["objects"] = [
            {"object_id": "avatar-imported", "name": "Avatar", "character_index": None, "semantic_tag": "object"},
            {"object_id": "crate-prop", "name": "Crate", "character_index": None, "semantic_tag": "object"},
        ]
        pack["keypoints"]["people"][0]["object_id"] = "avatar-imported"
        soft_edge, _, _, seg, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(
                pack,
                character_edge_softness=0.0,
                prop_edge_softness=3.0,
                prop_edge_weight=0.0,
                seg_background="black",
            )
        )
        self.assertGreater(float(soft_edge[0, 16:32, 16:20].mean().item()), 0.5)
        self.assertAlmostEqual(float(soft_edge[0, 30:48, 42:46].mean().item()), 0.0, places=5)
        person_col = torch.tensor(companions.ADE20K_PALETTE["person"], dtype=torch.float32)
        self.assertTrue(torch.allclose(seg[0, 20, 18], person_col, atol=1e-4))

    def test_ade20k_maps_wall_and_floor_and_clips_feet_only_on_visible_prop(self):
        self.assertEqual(companions._ade20k_category_for_object({"semantic_tag": "wall"}), "wall")
        self.assertEqual(companions._ade20k_category_for_object({"semantic_tag": "floor"}), "floor")

        pack = _make_sample_control_pack()
        # Put prop right next to character foot pixels at y=42, x=12
        prop_mask = torch.zeros((64, 64), dtype=torch.float32)
        prop_mask[41:44, 11:14] = 1.0
        pack["object_masks"] = torch.stack([pack["object_masks"][0], prop_mask], dim=0)
        _, _, _, _, _, openpose_feet, *_ = tuple(
            companions.Poser3DControlPreprocessor.execute(pack, openpose_feet=True)
        )
        # Pixel covered by Z-buffered visible prop mask is clipped back to original openpose (0.0)
        self.assertAlmostEqual(float(openpose_feet[0, 42, 12].max().item()), 0.0, places=5)

    def test_4region_conditioning_carves_extra_regions_from_subject_and_background(self):
        t_subj = torch.ones((1, 4, 8))
        t_bg = torch.ones((1, 4, 8)) * 2
        t_r2 = torch.ones((1, 4, 8)) * 3
        subj_m = torch.ones((1, 16, 16))
        bg_m = torch.ones((1, 16, 16))
        r2_m = torch.zeros((1, 16, 16))
        r2_m[:, 4:8, 4:8] = 1.0
        (cond_4,) = tuple(
            companions.Poser3DFramingConditioning.execute(
                [[t_subj, {}]], [[t_bg, {}]], subj_m, bg_m,
                region_2_cond=[[t_r2, {}]], region_2_mask=r2_m, region_2_strength=0.9,
            )
        )
        # Carved subject & background masks should be 0 inside r2_m
        self.assertAlmostEqual(float(cond_4[0][1]["mask"][0, 5, 5].item()), 0.0, places=5)
        self.assertAlmostEqual(float(cond_4[1][1]["mask"][0, 5, 5].item()), 0.0, places=5)
        self.assertAlmostEqual(float(cond_4[2][1]["mask"][0, 5, 5].item()), 1.0, places=5)

    def test_lighting_shadow_passthrough_and_ao_fallback(self):
        pack = _make_sample_control_pack()
        outs_fallback = tuple(companions.Poser3DControlPreprocessor.execute(pack))
        # Without lighting_shadow in control_pack, slot 6 falls back to shading_ao (slot 4)
        self.assertTrue(torch.allclose(outs_fallback[6], outs_fallback[4], atol=1e-5))

        ls = torch.full((1, 64, 64, 3), 0.77, dtype=torch.float32)
        pack["lighting_shadow"] = ls
        outs_pass = tuple(companions.Poser3DControlPreprocessor.execute(pack))
        self.assertTrue(torch.allclose(outs_pass[6], ls, atol=1e-5))

    def test_4region_conditioning_skips_zero_strength_and_handles_mixed_resolutions(self):
        t_subj = torch.ones((1, 4, 8))
        t_bg = torch.ones((1, 4, 8)) * 2
        t_r2 = torch.ones((1, 4, 8)) * 3
        subj_m = torch.ones((1, 16, 16))
        bg_m = torch.ones((1, 8, 8))
        r2_m = torch.zeros((1, 16, 16))
        r2_m[:, 4:12, 4:12] = 1.0

        # Zero strength should NOT carve subject/background masks
        (cond_zero,) = tuple(
            companions.Poser3DFramingConditioning.execute(
                [[t_subj, {}]], [[t_bg, {}]], subj_m, bg_m,
                region_2_cond=[[t_r2, {}]], region_2_mask=r2_m, region_2_strength=0.0,
            )
        )
        self.assertAlmostEqual(float(cond_zero[0][1]["mask"][0, 6, 6].item()), 1.0, places=5)
        self.assertAlmostEqual(float(cond_zero[1][1]["mask"][0, 3, 3].item()), 1.0, places=5)

        # Positive strength with mixed subject (16x16) and background (8x8) masks must not crash
        (cond_mixed,) = tuple(
            companions.Poser3DFramingConditioning.execute(
                [[t_subj, {}]], [[t_bg, {}]], subj_m, bg_m,
                region_2_cond=[[t_r2, {}]], region_2_mask=r2_m, region_2_strength=0.85,
            )
        )
        self.assertAlmostEqual(float(cond_mixed[0][1]["mask"][0, 6, 6].item()), 0.0, places=5)
        self.assertAlmostEqual(float(cond_mixed[1][1]["mask"][0, 3, 3].item()), 0.0, places=5)

    def test_black_lighting_shadow_preserved_when_has_lighting_shadow_true(self):
        pack = _make_sample_control_pack()
        black_ls = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        pack["lighting_shadow"] = black_ls
        pack["has_lighting_shadow"] = True
        outs_black = tuple(companions.Poser3DControlPreprocessor.execute(pack))
        self.assertTrue(torch.allclose(outs_black[6], black_ls, atol=1e-5))
        self.assertFalse(torch.allclose(outs_black[6], outs_black[4], atol=1e-3))


if __name__ == "__main__":
    unittest.main()
