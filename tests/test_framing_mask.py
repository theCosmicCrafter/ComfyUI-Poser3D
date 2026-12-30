import importlib
import json
import os
import sys
import unittest
from pathlib import Path

try:
    import torch
except ImportError:
    torch = None


REPO_ROOT = Path(__file__).resolve().parents[1]


def _import_companions():
    import importlib.util
    comfy_root = os.environ.get("POSER3D_COMFY_ROOT")
    if comfy_root and comfy_root not in sys.path:
        sys.path.insert(0, comfy_root)
    spec = importlib.util.spec_from_file_location("poser3d_companions_test", REPO_ROOT / "companions.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Poser3DFramingMaskTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if torch is None:
            raise unittest.SkipTest("torch unavailable")
        try:
            cls.companions = _import_companions()
        except Exception as exc:
            raise unittest.SkipTest(f"ComfyUI runtime modules unavailable: {exc}")

    def test_empty_alpha_mask_returns_zero_subject_and_full_background(self):
        pack = {"alpha_mask": torch.zeros((1, 128, 96), dtype=torch.float32)}
        out = self.companions.Poser3DFramingMask.execute(pack)
        subj, bg, info_json, preview = tuple(out)
        self.assertEqual(tuple(subj.shape), (1, 128, 96))
        self.assertEqual(tuple(bg.shape), (1, 128, 96))
        self.assertEqual(tuple(preview.shape), (1, 128, 96, 3))
        self.assertEqual(float(subj.max().item()), 0.0)
        self.assertEqual(float(bg.min().item()), 1.0)
        info = json.loads(info_json)
        self.assertTrue(info["empty"])

    def test_hybrid_bbox_and_silhouette_modes_preserve_silhouette_and_headroom(self):
        alpha = torch.zeros((1, 256, 200), dtype=torch.float32)
        # Small distant silhouette centered around y=120..190, x=80..120
        alpha[0, 120:190, 85:115] = 1.0
        pack = {"alpha_mask": alpha}

        for mode in ("hybrid", "bbox", "silhouette_padded"):
            out = self.companions.Poser3DFramingMask.execute(
                pack,
                mode=mode,
                pad_fraction=0.18,
                top_headroom_fraction=0.28,
                side_expansion_fraction=0.18,
                feather_px=12,
            )
            subj, bg, info_json, preview = tuple(out)
            self.assertEqual(tuple(subj.shape), (1, 256, 200))
            self.assertEqual(tuple(bg.shape), (1, 256, 200))
            self.assertEqual(tuple(preview.shape), (1, 256, 200, 3))
            # Core mannequin silhouette stays >= 0.98
            self.assertGreaterEqual(float(subj[0, 120:190, 85:115].min().item()), 0.98)
            # Complementary background mask
            self.assertLess(float((subj + bg - 1.0).abs().max().item()), 1e-5)
            # Far corner stays near-zero in subject_mask and ~1.0 in background_mask
            self.assertLess(float(subj[0, 5, 5].item()), 0.05)
            self.assertGreater(float(bg[0, 5, 5].item()), 0.95)
            info = json.loads(info_json)
            self.assertFalse(info["empty"])
            self.assertLess(info["padded_bbox"]["y0"], info["subject_bbox"]["y0"])
            self.assertLess(info["padded_bbox"]["x0"], info["subject_bbox"]["x0"])
            self.assertGreater(info["padded_bbox"]["x1"], info["subject_bbox"]["x1"])
            self.assertIn("margins_pct", info)

    def test_tighter_defaults_keep_headroom_compact(self):
        alpha = torch.zeros((1, 256, 200), dtype=torch.float32)
        alpha[0, 120:190, 85:115] = 1.0
        out = self.companions.Poser3DFramingMask.execute({"alpha_mask": alpha})
        _, _, info_json, _ = tuple(out)
        info = json.loads(info_json)
        subj_h = info["subject_bbox"]["height"]
        top_pad = info["subject_bbox"]["y0"] - info["padded_bbox"]["y0"]
        self.assertLessEqual(top_pad, int(round(subj_h * 0.20)) + 1)

    def test_framing_conditioning_two_stage_schedule_and_fallback(self):
        s_cond = [[torch.ones((1, 4, 8)), {"pooled_output": torch.zeros((1, 8))}]]
        b_cond = [[torch.zeros((1, 4, 8)), {}]]
        g_cond = [[torch.full((1, 4, 8), 0.5), {"custom": 42}]]
        s_mask = torch.ones((128, 96))
        b_mask = torch.zeros((128, 96))

        # Explicit global_cond + bleed + stage 2 unification
        (res,) = tuple(
            self.companions.Poser3DFramingConditioning.execute(
                s_cond, b_cond, s_mask, b_mask,
                lock_end_percent=0.35, global_bleed=0.18,
                subject_strength=1.0, background_strength=0.9, global_cond=g_cond,
            )
        )
        self.assertEqual(len(res), 4)
        self.assertEqual(res[0][1]["start_percent"], 0.0)
        self.assertAlmostEqual(res[0][1]["end_percent"], 0.35)
        self.assertEqual(tuple(res[0][1]["mask"].shape), (1, 128, 96))
        self.assertEqual(res[0][1]["set_area_to_bounds"], False)
        self.assertAlmostEqual(res[0][1]["mask_strength"], 1.0)
        self.assertAlmostEqual(res[1][1]["mask_strength"], 0.9)
        self.assertAlmostEqual(res[2][1]["strength"], 0.18)
        self.assertAlmostEqual(res[2][1]["end_percent"], 0.35)
        self.assertEqual(res[2][1]["custom"], 42)
        self.assertAlmostEqual(res[3][1]["start_percent"], 0.35)
        self.assertAlmostEqual(res[3][1]["end_percent"], 1.0)
        self.assertAlmostEqual(res[3][1]["strength"], 1.0)

        # Fallback to subject_cond when global_cond=None, and lock_end_percent=1.0 omits Stage 2
        (res2,) = tuple(
            self.companions.Poser3DFramingConditioning.execute(
                s_cond, b_cond, s_mask, b_mask,
                lock_end_percent=1.0, global_bleed=0.0, global_cond=None,
            )
        )
        self.assertEqual(len(res2), 2)
        self.assertAlmostEqual(res2[0][1]["end_percent"], 1.0)

        # global_cond=None with lock_end_percent < 1.0 uses subject_cond for Stage 2
        (res3,) = tuple(
            self.companions.Poser3DFramingConditioning.execute(
                s_cond, b_cond, s_mask, b_mask,
                lock_end_percent=0.40, global_bleed=0.15, global_cond=None,
            )
        )
        self.assertEqual(len(res3), 4)
        self.assertTrue(torch.equal(res3[3][0], s_cond[0][0]))

    def test_subject_crop_and_composite_roundtrip_and_zero_border_seam(self):
        img = torch.zeros((1, 128, 96, 3), dtype=torch.float32)
        img[:, :, :, 2] = 0.25
        mask = torch.zeros((1, 128, 96), dtype=torch.float32)
        mask[0, 44:84, 34:62] = 1.0
        bbox_json = json.dumps({
            "empty": False,
            "padded_bbox": {"x0": 32, "y0": 40, "x1": 64, "y1": 86},
        })
        cropped, cropped_mask, cropped_ctrl, crop_info_json = tuple(
            self.companions.Poser3DSubjectCrop.execute(
                img, bbox_json, mask, target_size=512, context_pad_fraction=0.15, control_image=img
            )
        )
        self.assertEqual(cropped.shape[1] % 16, 0)
        self.assertEqual(cropped.shape[2] % 16, 0)
        self.assertGreaterEqual(min(cropped.shape[1], cropped.shape[2]), 512)
        self.assertEqual(tuple(cropped_ctrl.shape), tuple(cropped.shape))
        self.assertEqual(tuple(cropped_mask.shape), (1, cropped.shape[1], cropped.shape[2]))

        refined = torch.ones_like(cropped)
        out_img, comp_mask = tuple(
            self.companions.Poser3DSubjectComposite.execute(img, refined, crop_info_json, feather_px=12)
        )
        self.assertEqual(tuple(out_img.shape), tuple(img.shape))
        info = json.loads(crop_info_json)
        # Outer 1px border of crop box must be strictly 0.0 -> zero seam
        x0, y0, x1, y1 = info["x0"], info["y0"], info["x1"], info["y1"]
        self.assertEqual(float(comp_mask[0, y0, x0:x1].max().item()), 0.0)
        self.assertEqual(float(comp_mask[0, y1 - 1, x0:x1].max().item()), 0.0)
        self.assertEqual(float(comp_mask[0, y0:y1, x0].max().item()), 0.0)
        self.assertEqual(float(comp_mask[0, y0:y1, x1 - 1].max().item()), 0.0)
        # Center of crop is blended to refined value
        self.assertGreater(float(out_img[0, (y0 + y1) // 2, (x0 + x1) // 2, 0].item()), 0.9)

    def test_subject_crop_empty_bbox_fallback_and_prompt_hint_distant_scale(self):
        img = torch.zeros((1, 128, 96, 3), dtype=torch.float32)
        mask = torch.zeros((1, 128, 96), dtype=torch.float32)
        empty_json = json.dumps({"empty": True})
        cropped, _, _, info_json = tuple(
            self.companions.Poser3DSubjectCrop.execute(img, empty_json, mask)
        )
        self.assertEqual(tuple(cropped.shape), (1, 128, 96, 3))
        self.assertTrue(json.loads(info_json)["empty"])

        import types
        import server
        if not hasattr(server.PromptServer, "instance"):
            def _noop_route(*_a, **_kw):
                return lambda fn: fn

            server.PromptServer.instance = types.SimpleNamespace(
                app=types.SimpleNamespace(add_routes=lambda *a, **kw: None),
                routes=types.SimpleNamespace(post=_noop_route, get=_noop_route, delete=_noop_route),
            )
        parent_dir = str(REPO_ROOT.parent)
        if parent_dir not in sys.path:
            sys.path.insert(0, parent_dir)
        poser3d_node = importlib.import_module(f"{REPO_ROOT.name}.node")
        hint = poser3d_node.Poser3D.build_prompt_hint({
            "objects": [{
                "is_character": True, "character_index": 1, "visible": True, "facing_label": "front view",
                "spatial": {"bbox_norm": {"x0": 0.35, "y0": 0.38, "x1": 0.65, "y1": 0.70}},
            }],
        })
        self.assertIn("Wide-angle establishing full-scene shot", hint)
        self.assertIn("32%", hint)


if __name__ == "__main__":
    unittest.main()
