import importlib.util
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

POSE_ARTIFACT = Path(os.environ.get(
    "POSER3D_POSE_ARTIFACT",
    str(COMFY_ROOT / "models" / "loras" / "krea2-pose-control" / "krea2-pose-control-mix025.safetensors"),
))

MODULE_PATH = REPO_ROOT / "pose_control.py"
spec = importlib.util.spec_from_file_location("poser3d_pose_control_under_test", MODULE_PATH)
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)

package = types.ModuleType("poser3d_package_under_test")
package.__path__ = [str(REPO_ROOT)]
sys.modules.setdefault(package.__name__, package)
node_spec = importlib.util.spec_from_file_location(
    "poser3d_package_under_test.node",
    REPO_ROOT / "node.py",
)
node_module = importlib.util.module_from_spec(node_spec)
sys.modules[node_spec.name] = node_module
node_spec.loader.exec_module(node_module)


class PromptHintTests(unittest.TestCase):
    def test_backend_prompt_hint_includes_count_facing_and_visible_object_semantics(self):
        hint = node_module.Poser3D.build_prompt_hint({
            "objects": [
                {"is_character": True, "character_index": 2, "visible": True, "facing_label": "side view"},
                {"is_character": True, "character_index": 1, "visible": True, "facing_label": "front view"},
                {"is_character": True, "character_index": 3, "visible": False, "facing_label": "back view"},
                {"is_character": False, "name": "chair", "visible": True},
            ],
        })
        self.assertIn("Use exactly 2 human figures", hint)
        self.assertIn("character 1: front view; character 2: side view", hint)
        self.assertNotIn("back view", hint)
        self.assertIn("same spatial relationship to the other scene objects", hint)

    def test_backend_prompt_hint_handles_object_only_scenes(self):
        hint = node_module.Poser3D.build_prompt_hint({
            "objects": [{"is_character": False, "name": "chair", "visible": True}],
        })
        self.assertIn("Preserve the arrangement, scale, orientation, and occlusions", hint)
        self.assertNotIn("human figure", hint)

    def test_backend_prompt_hint_includes_camera_viewpoint_room_placement_and_occlusion(self):
        hint = node_module.Poser3D.build_prompt_hint({
            "camera": {"elevation": 24.0},
            "objects": [
                {
                    "is_character": True,
                    "character_index": 1,
                    "visible": True,
                    "facing_label": "rear three-quarter view",
                    "spatial": {
                        "in_frame": True,
                        "normalized_bbox": {"x0": 0.08, "y0": 0.05, "x1": 0.62, "y1": 0.80},
                        "depth_range": {"near": 6.82},
                    },
                },
                {
                    "is_character": False,
                    "name": "Armchair Jesse",
                    "semantic_tag": "seating",
                    "visible": True,
                    "spatial": {
                        "in_frame": True,
                        "normalized_bbox": {"x0": 0.02, "y0": 0.32, "x1": 0.60, "y1": 0.82},
                        "depth_range": {"near": 6.61},
                    },
                },
            ],
        })
        self.assertIn("Camera viewpoint: high-angle camera looking downward, rear three-quarter angle viewed from behind and to the side", hint)
        self.assertIn("Room placement: subject and scene elements positioned on the left side of the frame", hint)
        self.assertIn("Occlusion guidance: foreground seating stands closer to the camera", hint)


class PoseControlSchemaTests(unittest.TestCase):
    def test_node_schemas_are_valid_and_renamed(self):
        expected = {
            "Poser3DPoseControlLoader",
            "Poser3DPoseControlEncode",
            "Poser3DPoseControlApply",
        }
        actual = {
            pc.Poser3DPoseControlLoader.define_schema().node_id,
            pc.Poser3DPoseControlEncode.define_schema().node_id,
            pc.Poser3DPoseControlApply.define_schema().node_id,
        }
        self.assertEqual(actual, expected)
        self.assertNotIn("Krea2ControlLoRALoader", actual)


class _FakeWeight:
    def __init__(self, shape):
        self.tensor_shape = tuple(shape)


class _FakeLinear:
    def __init__(self, out_features, in_features):
        self.weight = _FakeWeight((out_features, in_features))


class _FakeAttention:
    def __init__(self):
        self.wq = _FakeLinear(6144, 6144)
        self.wk = _FakeLinear(1536, 6144)
        self.wv = _FakeLinear(1536, 6144)
        self.wo = _FakeLinear(6144, 6144)
        self.gate = _FakeLinear(6144, 6144)


class _FakeMlp:
    def __init__(self):
        self.gate = _FakeLinear(16384, 6144)
        self.up = _FakeLinear(16384, 6144)
        self.down = _FakeLinear(6144, 16384)


class _FakeBlock:
    def __init__(self):
        self.attn = _FakeAttention()
        self.mlp = _FakeMlp()


class _FakeDiffusionModel:
    def __init__(self):
        self.first = _FakeLinear(6144, 64)
        self.blocks = [_FakeBlock() for _ in range(28)]


class _FakeModel:
    def __init__(self):
        self.diffusion_model = _FakeDiffusionModel()

    def state_dict(self):
        return {}


class _FakeModelPatcher:
    def __init__(self):
        self.model = _FakeModel()

    def get_model_object(self, key):
        value = self.model
        for part in key.split("."):
            value = value[int(part)] if part.isdigit() else getattr(value, part)
        return value


class PoseControlMathTests(unittest.TestCase):
    def test_patchify_accepts_video_vae_latent_layout(self):
        samples = torch.randn(1, 16, 1, 8, 10)
        tokens = pc._patchify_control_latent(samples, 2, 64)
        self.assertEqual(tuple(tokens.shape), (1, 20, 64))

    def test_projection_adds_control_only_to_target_tokens(self):
        torch.manual_seed(7)
        tokens = torch.randn(1, 20, 64)
        image_weight = torch.randn(96, 64)
        first_bias = torch.randn(96)
        control_weight = torch.randn(96, 64)
        projection = pc.Poser3DPoseInputProjection(tokens, image_weight, control_weight, first_bias, 1.0)
        image_tokens = torch.randn(1, 24, 64)
        output = projection(image_tokens)
        baseline = torch.nn.functional.linear(image_tokens, image_weight, first_bias)
        self.assertGreater((output[:, :20] - baseline[:, :20]).abs().sum().item(), 0.0)
        self.assertEqual((output[:, 20:] - baseline[:, 20:]).abs().max().item(), 0.0)


    def test_invert_is_rejected_for_native_pose_controls(self):
        image = torch.zeros(1, 8, 8, 3)
        with self.assertRaisesRegex(RuntimeError, "invert is not valid"):
            pc._prepare_control_image(image, "rgb", "none", True)

    def test_target_token_count_uses_patch_grid(self):
        self.assertEqual(pc._target_token_count(torch.zeros(1, 16, 8, 10), 2), 20)
        self.assertEqual(pc._target_token_count(torch.zeros(1, 16, 1, 9, 11), 2), 30)



    def test_krea_posebridge_renderer_uses_thin_body_lines_and_white_endpoints(self):
        import companions

        keypoints = []
        coords = [
            (512, 180), (512, 245), (450, 250), (420, 330), (405, 410),
            (574, 250), (604, 330), (619, 410), (480, 500), (470, 620),
            (465, 760), (544, 500), (554, 620), (560, 760),
            (492, 165), (532, 165), (482, 170), (542, 170),
        ]
        for x, y in coords:
            keypoints.extend([x, y, 1.0])
        frame = {"canvas_width": 1024, "canvas_height": 1024, "people": [{"pose_keypoints_2d": keypoints}]}
        image = companions.render_krea_posebridge_image(frame)
        self.assertEqual(tuple(image.shape), (1, 1024, 1024, 3))
        self.assertGreater(float(image.max()), 0.9)
        self.assertGreater(int((image.sum(dim=-1) > 0).sum()), 100)

class PoseControlArtifactTests(unittest.TestCase):
    def test_local_pose_artifact_contract_when_available(self):
        artifact = POSE_ARTIFACT
        if not artifact.exists():
            self.skipTest("local pose-control artifact is not installed")
        import comfy.utils

        state_dict = comfy.utils.load_torch_file(str(artifact), safe_load=True)
        self.assertIn("first.weight", state_dict)
        self.assertEqual(tuple(state_dict["first.weight"].shape), (6144, 128))
        pairs = list(pc._pose_lora_pairs(state_dict))
        self.assertEqual(len(pairs), 224)

    def test_artifact_lora_pairs_match_native_krea_shapes(self):
        artifact = POSE_ARTIFACT
        if not artifact.exists():
            self.skipTest("local pose-control artifact is not installed")
        import comfy.utils

        state_dict = comfy.utils.load_torch_file(str(artifact), safe_load=True)
        patches, loaded_keys, skipped = pc._build_pose_lora_patches(state_dict, _FakeModelPatcher())
        self.assertEqual(len(patches), 224)
        self.assertEqual(len(loaded_keys), 448)
        self.assertEqual(skipped, [])


if __name__ == "__main__":
    unittest.main()
