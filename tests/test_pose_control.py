import importlib.util
import sys
import unittest
from pathlib import Path

import torch

COMFY_ROOT = Path(r"F:/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI")
if str(COMFY_ROOT) not in sys.path:
    sys.path.insert(0, str(COMFY_ROOT))

MODULE_PATH = Path(__file__).resolve().parents[1] / "pose_control.py"
spec = importlib.util.spec_from_file_location("poser3d_pose_control_under_test", MODULE_PATH)
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)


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
        control_weight = torch.randn(96, 64)
        projection = pc.Poser3DPoseInputProjection(tokens, control_weight, 1.0)
        base = torch.nn.Linear(64, 96)
        projection.set_original_first(base)
        image_tokens = torch.randn(1, 24, 64)
        output = projection(image_tokens)
        baseline = base(image_tokens)
        self.assertGreater((output[:, :20] - baseline[:, :20]).abs().sum().item(), 0.0)
        self.assertEqual((output[:, 20:] - baseline[:, 20:]).abs().max().item(), 0.0)

    def test_target_token_count_uses_patch_grid(self):
        self.assertEqual(pc._target_token_count(torch.zeros(1, 16, 8, 10), 2), 20)
        self.assertEqual(pc._target_token_count(torch.zeros(1, 16, 1, 9, 11), 2), 30)


class PoseControlArtifactTests(unittest.TestCase):
    def test_local_pose_artifact_contract_when_available(self):
        artifact = Path(r"D:/models/loras/krea2-pose-control/krea2-pose-control-mix025.safetensors")
        if not artifact.exists():
            self.skipTest("local pose-control artifact is not installed")
        import comfy.utils

        state_dict = comfy.utils.load_torch_file(str(artifact), safe_load=True)
        self.assertIn("first.weight", state_dict)
        self.assertEqual(tuple(state_dict["first.weight"].shape), (6144, 128))
        pairs = list(pc._pose_lora_pairs(state_dict))
        self.assertEqual(len(pairs), 224)

    def test_artifact_lora_pairs_match_native_krea_shapes(self):
        artifact = Path(r"D:/models/loras/krea2-pose-control/krea2-pose-control-mix025.safetensors")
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
