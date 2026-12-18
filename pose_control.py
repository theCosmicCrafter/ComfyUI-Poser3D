import comfy.ldm.common_dit
import comfy.patcher_extension
import comfy.utils
import folder_paths
import torch
import torch.nn.functional as F
from comfy.weight_adapter.lora import LoRAAdapter
from comfy_api.latest import io

POSE_CONTROL_ATTACHMENT = "poser3d_pose_control"
EPS = 1e-6


def _weight_shape(weight):
    tensor_shape = getattr(weight, "tensor_shape", None)
    if tensor_shape is not None:
        return tuple(tensor_shape)
    data = getattr(weight, "data", None)
    tensor_shape = getattr(data, "tensor_shape", None)
    if tensor_shape is not None:
        return tuple(tensor_shape)
    shape = getattr(weight, "shape", None)
    return tuple(shape) if shape is not None else None


def _nested_attr(obj, key):
    for part in key.split("."):
        if part.isdigit() and hasattr(obj, "__getitem__"):
            obj = obj[int(part)]
        else:
            obj = getattr(obj, part)
    return obj


def _target_shape(model_patcher, key):
    try:
        return _weight_shape(_nested_attr(model_patcher.model, key))
    except (AttributeError, KeyError, TypeError, IndexError):
        value = model_patcher.model.state_dict().get(key)
        return _weight_shape(value) if value is not None else None


def _strip_model_prefixes(key):
    changed = True
    while changed:
        changed = False
        for prefix in ("model.diffusion_model.", "diffusion_model.", "transformer.", "model."):
            if key.startswith(prefix):
                key = key[len(prefix):]
                changed = True
    return key


def _pose_lora_pairs(state_dict):
    for key in state_dict:
        if not key.endswith(".A"):
            continue
        base = key[:-2]
        up_key = base + ".B"
        if up_key in state_dict:
            yield base, key, up_key


def _target_key(base):
    base = _strip_model_prefixes(base)
    if base.startswith("blocks."):
        return f"diffusion_model.{base}.weight"
    return None


def _build_pose_lora_patches(state_dict, model_patcher):
    patches = {}
    loaded_keys = set()
    skipped = []

    for base, down_key, up_key in _pose_lora_pairs(state_dict):
        target_key = _target_key(base)
        if target_key is None:
            continue
        down = state_dict[down_key]
        up = state_dict[up_key]
        shape = _target_shape(model_patcher, target_key)
        if shape is None or len(shape) != 2:
            skipped.append((base, "target weight missing"))
            continue
        if not (torch.is_tensor(down) and torch.is_tensor(up) and down.ndim == 2 and up.ndim == 2):
            skipped.append((base, "LoRA tensors are not matrices"))
            continue

        out_features, in_features = int(shape[0]), int(shape[1])
        if up.shape[0] == out_features and down.shape[1] == in_features and up.shape[1] == down.shape[0]:
            rank = int(down.shape[0])
        elif down.shape[0] == in_features and up.shape[1] == out_features and down.shape[1] == up.shape[0]:
            down = down.t().contiguous()
            up = up.t().contiguous()
            rank = int(down.shape[0])
        else:
            skipped.append((base, f"shape mismatch for {target_key}"))
            continue

        keys = {down_key, up_key}
        patches[target_key] = LoRAAdapter(keys, (up, down, float(rank), None, None, None))
        loaded_keys.update(keys)

    return patches, loaded_keys, skipped


def _find_expanded_first(state_dict, out_features, expected_in):
    preferred = (
        "first.weight",
        "diffusion_model.first.weight",
        "model.diffusion_model.first.weight",
        "transformer.first.weight",
    )
    for key in preferred:
        value = state_dict.get(key)
        if torch.is_tensor(value) and tuple(value.shape) == (out_features, expected_in):
            return key, value
    for key, value in state_dict.items():
        if (
            torch.is_tensor(value)
            and value.ndim == 2
            and tuple(value.shape) == (out_features, expected_in)
            and key.endswith(("first.weight", "img_in.weight"))
        ):
            return key, value
    return None, None


def _base_first_shape(model_patcher):
    try:
        first = model_patcher.get_model_object("diffusion_model.first")
    except Exception as exc:
        raise RuntimeError("The supplied MODEL does not expose diffusion_model.first; use a native Krea 2 checkpoint.") from exc
    shape = _weight_shape(getattr(first, "weight", None))
    if shape is None or len(shape) != 2:
        raise RuntimeError("The model first projection does not expose a 2D weight; use a native Krea 2 checkpoint.")
    return int(shape[0]), int(shape[1])


def _read_pose_control_spec(state_dict, model_patcher):
    out_features, image_features = _base_first_shape(model_patcher)
    expected_in = image_features * 2
    weight_key, expanded = _find_expanded_first(state_dict, out_features, expected_in)
    if expanded is None:
        raise RuntimeError(
            "The selected file is not a compatible pose-control artifact: "
            f"no expanded first projection with shape ({out_features}, {expected_in}) was found."
        )
    image_weight = expanded[:, :image_features].detach().cpu().contiguous().clone()
    control_weight = expanded[:, image_features:].detach().cpu().contiguous().clone()
    bias_key = weight_key[:-len("weight")] + "bias" if weight_key.endswith("weight") else None
    first_bias = state_dict.get(bias_key) if bias_key else None
    if not (torch.is_tensor(first_bias) and tuple(first_bias.shape) == (out_features,)):
        first_bias = None
        bias_key = None
        for candidate, value in state_dict.items():
            if (
                torch.is_tensor(value)
                and value.ndim == 1
                and tuple(value.shape) == (out_features,)
                and candidate.endswith(("first.bias", "img_in.bias"))
            ):
                bias_key, first_bias = candidate, value
                break
    if first_bias is None:
        raise RuntimeError(
            "The selected file is not a compatible pose-control artifact: "
            f"no expanded first projection bias with shape ({out_features},) was found."
        )
    return {
        "first_weight_key": weight_key,
        "first_bias_key": bias_key,
        "out_features": out_features,
        "image_features": image_features,
        "control_features": expected_in - image_features,
        "image_weight": image_weight,
        "control_weight": control_weight,
        "first_bias": first_bias.detach().cpu().contiguous().clone(),
    }


def _resize_image(image, width, height, upscale_method, crop):
    samples = image[..., :3].clamp(0.0, 1.0).movedim(-1, 1)
    resized = comfy.utils.common_upscale(samples, int(width), int(height), upscale_method, crop)
    return resized.movedim(1, -1).clamp(0.0, 1.0)


def _prepare_control_image(image, channel_mode, normalize, invert):
    if not torch.is_tensor(image) or image.ndim != 4:
        raise RuntimeError("pose control IMAGE must have shape [B,H,W,C].")
    if image.shape[-1] < 1:
        raise RuntimeError("pose control IMAGE must have at least one channel.")

    image = image.clamp(0.0, 1.0)
    if image.shape[-1] == 1:
        image = image.repeat(1, 1, 1, 3)
    else:
        image = image[..., :3]

    if channel_mode == "grayscale":
        weights = torch.tensor((0.299, 0.587, 0.114), device=image.device, dtype=image.dtype)
        image = (image * weights).sum(dim=-1, keepdim=True).repeat(1, 1, 1, 3)

    if normalize == "per_image_minmax":
        dims = tuple(range(1, image.ndim))
        minimum = image.amin(dim=dims, keepdim=True)
        maximum = image.amax(dim=dims, keepdim=True)
        image = (image - minimum) / (maximum - minimum).clamp_min(EPS)

    if invert:
        raise RuntimeError(
            "invert is not valid for native Poser3D pose control: it inverts the black control background "
            "and the OpenPose color encoding. Keep invert disabled; use a depth-specific pipeline for inverted depth experiments."
        )
    return image.clamp(0.0, 1.0)


def _encode_independent_images(vae, image, batch_mode):
    latent_dim = getattr(vae, "latent_dim", None)
    treats_batch_as_video = latent_dim == 3 and not getattr(vae, "not_video", False)
    if batch_mode == "independent_images" and treats_batch_as_video and image.shape[0] > 1:
        return torch.cat([vae.encode(image[index:index + 1]) for index in range(image.shape[0])], dim=0)
    return vae.encode(image)


def _latent_result(samples, vae):
    result = {"samples": samples}
    if hasattr(vae, "spacial_compression_encode"):
        result["downscale_ratio_spacial"] = vae.spacial_compression_encode()
    return result


def _process_control_latent(model_patcher, samples):
    if not torch.is_tensor(samples) or samples.ndim not in (4, 5):
        raise RuntimeError("pose-control LATENT['samples'] must be a 4D or 5D latent tensor.")
    latent_format = None
    latent_channels = None
    try:
        latent_format = model_patcher.get_model_object("latent_format")
        latent_channels = getattr(latent_format, "latent_channels", None)
    except AttributeError:
        latent_format = None
    if latent_channels is not None and samples.shape[1] != latent_channels:
        raise RuntimeError(
            f"pose-control latent has {samples.shape[1]} channels but the model expects {latent_channels}; "
            "encode it with the Krea/Qwen image VAE."
        )

    added_time_dim = False
    if latent_format is not None and getattr(latent_format, "latent_dimensions", 2) == 3 and samples.ndim == 4:
        samples = samples.unsqueeze(2)
        added_time_dim = True
    if hasattr(model_patcher.model, "process_latent_in"):
        samples = model_patcher.model.process_latent_in(samples)
    if added_time_dim and samples.ndim == 5 and samples.shape[2] == 1:
        samples = samples[:, :, 0]
    return samples


def _patchify_control_latent(samples, patch, expected_features):
    if samples.ndim == 5:
        batch, channels, frames, height, width = samples.shape
        samples = samples.reshape(batch * frames, channels, height, width)
    samples = comfy.ldm.common_dit.pad_to_patch_size(samples, (patch, patch))
    batch, channels, height, width = samples.shape
    features = channels * patch * patch
    if features != expected_features:
        raise RuntimeError(
            f"pose-control latent produces {features} token features but the projection expects {expected_features}."
        )
    tokens = samples.reshape(batch, channels, height // patch, patch, width // patch, patch)
    tokens = tokens.permute(0, 2, 4, 1, 3, 5).reshape(batch, (height // patch) * (width // patch), features)
    return tokens.detach().cpu().contiguous()


class Poser3DPoseInputProjection(torch.nn.Module):
    def __init__(self, control_tokens, image_weight, control_weight, first_bias, control_strength):
        super().__init__()
        self.control_tokens = control_tokens.detach().cpu().contiguous()
        self.image_weight = image_weight.detach().cpu().contiguous()
        self.control_weight = control_weight.detach().cpu().contiguous()
        self.first_bias = first_bias.detach().cpu().contiguous()
        self.control_strength = float(control_strength)
        self.control_features = int(self.control_tokens.shape[-1])
        self.token_count = int(self.control_tokens.shape[1])
        self._runtime_cache = {}

    def _projected_control(self, device, dtype):
        key = ("projected_control", str(device), dtype)
        value = self._runtime_cache.get(key)
        if value is None:
            control = self.control_tokens.to(device=device, dtype=dtype)
            weight = self.control_weight.to(device=device, dtype=dtype)
            value = F.linear(control, weight) * self.control_strength
            self._runtime_cache[key] = value
        return value

    def _image_projection_parameters(self, device, dtype):
        key = ("image_projection", str(device), dtype)
        value = self._runtime_cache.get(key)
        if value is None:
            value = (
                self.image_weight.to(device=device, dtype=dtype),
                self.first_bias.to(device=device, dtype=dtype),
            )
            self._runtime_cache[key] = value
        return value

    def forward(self, image_tokens):
        if image_tokens.shape[-1] != self.control_features:
            raise RuntimeError(
                f"pose-control feature mismatch: model input has {image_tokens.shape[-1]}, "
                f"control projection expects {self.control_features}."
            )
        if image_tokens.shape[1] < self.token_count:
            raise RuntimeError(
                f"pose-control token count mismatch: control has {self.token_count} tokens, "
                f"model input has {image_tokens.shape[1]}."
            )

        image_weight, first_bias = self._image_projection_parameters(image_tokens.device, image_tokens.dtype)
        output = F.linear(image_tokens, image_weight, first_bias)
        control = comfy.utils.repeat_to_batch_size(
            self._projected_control(image_tokens.device, image_tokens.dtype), image_tokens.shape[0]
        )
        output[:, :self.token_count] += control
        return output

def _target_token_count(x, patch):
    if x.ndim not in (4, 5):
        raise RuntimeError(f"pose-control diffusion input must be a 4D or 5D latent, got shape {tuple(x.shape)}.")
    height, width = int(x.shape[-2]), int(x.shape[-1])
    return ((height + patch - 1) // patch) * ((width + patch - 1) // patch)


def _make_pose_control_wrapper(control_tokens, image_weight, control_weight, first_bias, control_strength):
    projection = Poser3DPoseInputProjection(control_tokens, image_weight, control_weight, first_bias, control_strength)

    def pose_control_wrapper(executor, *args, **kwargs):
        diffusion_model = executor.class_obj
        x = args[0] if args else kwargs.get("x")
        if not torch.is_tensor(x):
            raise RuntimeError("3D Poser pose control could not inspect the diffusion latent.")
        expected_tokens = _target_token_count(x, int(diffusion_model.patch))
        if expected_tokens != projection.token_count:
            raise RuntimeError(
                f"pose-control latent size mismatch: control has {projection.token_count} tokens, "
                f"the diffusion latent needs {expected_tokens}. Encode against the target latent size."
            )

        previous_first = getattr(diffusion_model, "first", None)
        if previous_first is None:
            raise RuntimeError("The supplied MODEL does not expose a Krea first projection.")
        diffusion_model.first = projection
        try:
            return executor(*args, **kwargs)
        finally:
            if getattr(diffusion_model, "first", None) is projection:
                diffusion_model.first = previous_first

    return pose_control_wrapper

class Poser3DPoseControlLoader(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DPoseControlLoader",
            display_name="3D Poser | Pose Control Loader",
            category="3D/Pose/Control",
            description="Load a Krea 2 pose-control artifact into ComfyUI's native MODEL path using fused LoRA weights.",
            search_aliases=["3D Poser", "pose control", "Krea", "OpenPose", "native sampler"],
            inputs=[
                io.Model.Input("model", tooltip="Native Krea 2 MODEL from UNETLoader."),
                io.Combo.Input("lora_name", options=folder_paths.get_filename_list("loras"), tooltip="Pose-control artifact containing expanded first projection and .A/.B LoRA weights."),
                io.Float.Input("strength", default=1.0, min=-10.0, max=10.0, step=0.01, tooltip="Strength of the transformer LoRA adaptation."),
            ],
            outputs=[io.Model.Output(display_name="model")],
        )

    @classmethod
    def execute(cls, model, lora_name, strength=1.0) -> io.NodeOutput:
        if float(strength) == 0.0:
            return io.NodeOutput(model)
        if model.get_attachment(POSE_CONTROL_ATTACHMENT) is not None:
            raise RuntimeError("Pose control is already loaded on this MODEL chain; use only one Poser3D Pose Control Loader.")

        lora_path = folder_paths.get_full_path_or_raise("loras", lora_name)
        state_dict = comfy.utils.load_torch_file(lora_path, safe_load=True)
        spec = _read_pose_control_spec(state_dict, model)
        patches, loaded_keys, skipped = _build_pose_lora_patches(state_dict, model)
        if not patches:
            raise RuntimeError("No compatible pose-control transformer LoRA weights were found in the selected artifact.")

        patched_model = model.clone()
        patched_keys = patched_model.add_patches(patches, strength_patch=float(strength), strength_model=1.0)
        if not patched_keys:
            raise RuntimeError("The selected MODEL did not accept the pose-control transformer LoRA weights.")

        spec.update({
            "schema": "poser3d-pose-control/v1",
            "lora_name": lora_name,
            "strength": float(strength),
            "patch_mode": "fused_native",
            "loaded_lora_keys": len(loaded_keys),
            "patched_model_keys": len(patched_keys),
            "skipped_pairs": len(skipped),
        })
        patched_model.set_attachments(POSE_CONTROL_ATTACHMENT, spec)
        return io.NodeOutput(patched_model)


class Poser3DPoseControlEncode(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DPoseControlEncode",
            display_name="3D Poser | Pose Control Encode",
            category="3D/Pose/Control",
            description="Encode a 3D Poser pose render as the control latent used by native Krea 2 pose control.",
            search_aliases=["3D Poser", "pose control", "VAE encode", "OpenPose", "Krea"],
            inputs=[
                io.Image.Input("control_image", tooltip="Connect krea_pose_image from 3D Poser Krea Pose Renderer. Do not connect shaded_mesh_image."),
                io.Vae.Input("vae", tooltip="Krea/Qwen image VAE."),
                io.Combo.Input("resize", options=["match_latent_size", "keep_control_image_size"], default="match_latent_size", tooltip="Resize the control image to the pixel dimensions represented by the target latent."),
                io.Combo.Input("upscale_method", options=["lanczos", "bicubic", "bilinear", "area", "nearest-exact"], default="lanczos"),
                io.Combo.Input("crop", options=["center", "disabled"], default="center"),
                io.Combo.Input("channel_mode", options=["rgb", "grayscale"], default="rgb"),
                io.Combo.Input("normalize", options=["none", "per_image_minmax"], default="none"),
                io.Boolean.Input("invert", default=False, tooltip="Deprecated guard: must remain disabled for native black-background OpenPose control."),
                io.Combo.Input("batch_mode", options=["independent_images", "video_frames"], default="independent_images"),
                io.Latent.Input("latent", optional=True, tooltip="Target latent used for size matching."),
            ],
            outputs=[
                io.Latent.Output("control_latent", display_name="control_latent"),
                io.Image.Output("encoded_control_image", display_name="encoded_control_image"),
            ],
        )

    @classmethod
    def execute(cls, control_image, vae, resize="match_latent_size", upscale_method="lanczos", crop="center",
                channel_mode="rgb", normalize="none", invert=False, batch_mode="independent_images", latent=None) -> io.NodeOutput:
        image = control_image
        if resize == "match_latent_size":
            if latent is None or "samples" not in latent:
                raise RuntimeError("Connect the target LATENT when resize is match_latent_size.")
            compression = vae.spacial_compression_encode() if hasattr(vae, "spacial_compression_encode") else 8
            target_height = int(latent["samples"].shape[-2] * compression)
            target_width = int(latent["samples"].shape[-1] * compression)
            image = _resize_image(image, target_width, target_height, upscale_method, crop)

        image = _prepare_control_image(image, channel_mode, normalize, invert)
        samples = _encode_independent_images(vae, image, batch_mode)
        return io.NodeOutput(_latent_result(samples, vae), image)


class Poser3DPoseControlApply(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DPoseControlApply",
            display_name="3D Poser | Pose Control Apply",
            category="3D/Pose/Control",
            description="Attach a pose-control latent to the native Krea 2 diffusion input without replacing ComfyUI's sampler or memory manager.",
            search_aliases=["3D Poser", "pose control", "native sampler", "Krea"],
            inputs=[
                io.Model.Input("model", tooltip="MODEL output from 3D Poser Pose Control Loader."),
                io.Latent.Input("control_latent", tooltip="control_latent output from 3D Poser Pose Control Encode."),
                io.Float.Input("control_strength", default=1.0, min=-10.0, max=10.0, step=0.01, tooltip="Scale of the pose-control input contribution."),
            ],
            outputs=[io.Model.Output(display_name="model")],
        )

    @classmethod
    def execute(cls, model, control_latent, control_strength=1.0) -> io.NodeOutput:
        spec = model.get_attachment(POSE_CONTROL_ATTACHMENT)
        if not isinstance(spec, dict):
            raise TypeError("Connect the MODEL output from 3D Poser Pose Control Loader before Pose Control Apply.")
        if "samples" not in control_latent:
            raise RuntimeError("control_latent is missing LATENT['samples'].")

        diffusion_model = getattr(model.model, "diffusion_model", None)
        patch = getattr(diffusion_model, "patch", None)
        if patch is None:
            raise RuntimeError("The supplied MODEL does not expose a Krea patch size; use a native Krea 2 checkpoint.")

        samples = _process_control_latent(model, control_latent["samples"])
        tokens = _patchify_control_latent(samples, int(patch), int(spec["control_features"]))
        patched_model = model.clone()
        wrapper_type = comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL
        if patched_model.get_wrappers(wrapper_type, POSE_CONTROL_ATTACHMENT):
            raise RuntimeError("Pose control is already applied on this MODEL chain.")
        wrapper = _make_pose_control_wrapper(
            tokens,
            spec["image_weight"],
            spec["control_weight"],
            spec["first_bias"],
            float(control_strength),
        )
        patched_model.add_wrapper_with_key(wrapper_type, POSE_CONTROL_ATTACHMENT, wrapper)
        return io.NodeOutput(patched_model)
