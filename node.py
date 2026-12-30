import base64
import copy
import json
import math
import re
import threading
from io import BytesIO

import numpy as np
import torch
from PIL import Image
from comfy_api.latest import ComfyExtension, io
from typing_extensions import override

from .companions import (
    CONTROL_PACK_IO,
    Poser3DControlPackExpander,
    Poser3DControlPackInfo,
    Poser3DControlPreprocessor,
    Poser3DFramingConditioning,
    Poser3DFramingMask,
    Poser3DKeypointFormatter,
    Poser3DKreaPoseRenderer,
    Poser3DMaskSelector,
    Poser3DRegionComposer,
    Poser3DSceneData,
    Poser3DSequenceBatch,
    Poser3DSubjectComposite,
    Poser3DSubjectCrop,
    Poser3DTurntableBatch,
)
from .pose_control import (
    Poser3DPoseControlApply,
    Poser3DPoseControlEncode,
    Poser3DPoseControlLoader,
)


CONTROL_SCHEMA = "poser3d-control-pack/v1"
CONTROL_SCHEMAS = {CONTROL_SCHEMA}
SCENE_SCHEMA = "poser3d-scene/v1"
MAX_BASE64_CHARS = 100_000_000


class Poser3D(io.ComfyNode):
    """Outputs the pose render and aligned control planes pushed by the editor.

    Each node instance owns a slot in ``poses`` keyed by its graph node id,
    pushed over ``POST /Poser3D``. Pushes without a node_id land in global
    fallback slots so headless/external clients still work. State lives in
    process memory and resets whenever ComfyUI restarts.
    """

    poses = {}
    scene_metadata = {}
    control_bundles = {}
    turntable_packs = {}
    anonymous_turntable_pack = None
    _turntable_revision = 0
    _state_lock = threading.RLock()

    latest_pose_b64 = ""
    latest_bg_b64 = ""
    latest_scene_metadata = {}
    latest_control_bundle = {}
    latest_turntable_pack = None

    MAX_POSE_CACHE_BYTES = 128 * 1024 * 1024
    MAX_BASE64_CHARS = MAX_BASE64_CHARS

    @classmethod
    def turntable_pack_bytes(cls, pack):
        if not isinstance(pack, dict):
            return 0
        total = 0
        for frame in pack.get("frames", []) or []:
            if not isinstance(frame, dict):
                continue
            passes = frame.get("passes")
            if isinstance(passes, dict):
                total += sum(len(v) for v in passes.values() if isinstance(v, str))
        return total

    @classmethod
    def normalize_turntable_pack(cls, pack):
        if not isinstance(pack, dict):
            return None
        raw_frames = pack.get("frames")
        if not isinstance(raw_frames, list) or not raw_frames:
            return None
        clean_frames = []
        for idx, frame in enumerate(raw_frames[:64]):
            if not isinstance(frame, dict):
                continue
            passes = frame.get("passes")
            if not isinstance(passes, dict) or not passes:
                continue
            clean_passes = {
                str(k): v
                for k, v in passes.items()
                if isinstance(v, str) and v.strip() and len(v) <= cls.MAX_BASE64_CHARS
            }
            if not clean_passes:
                continue
            clean_frames.append({
                "id": str(frame.get("id") or f"frame_{idx}"),
                "label": str(frame.get("label") or f"Angle {idx + 1}"),
                "angle_deg": float(frame.get("angle_deg") or 0.0),
                "passes": clean_passes,
            })
        if not clean_frames:
            return None
        return {
            "schema": str(pack.get("schema") or "poser3d-turntable-pack/v1"),
            "preset": str(pack.get("preset") or "custom"),
            "width": int(pack.get("width") or 0),
            "height": int(pack.get("height") or 0),
            "frames": clean_frames,
        }

    @classmethod
    def store_turntable_pack(cls, node_id, pack):
        normalized = cls.normalize_turntable_pack(pack)
        if not normalized:
            return None
        if cls.turntable_pack_bytes(normalized) > cls.MAX_POSE_CACHE_BYTES:
            raise ValueError("turntable_pack payload exceeds memory limit")
        key = str(node_id or "").strip()
        with cls._state_lock:
            cls._turntable_revision += 1
            normalized["revision"] = cls._turntable_revision
            if key:
                cls.turntable_packs.pop(key, None)
                cls.turntable_packs[key] = normalized
                while len(cls.turntable_packs) > 1 and sum(cls.turntable_pack_bytes(p) for p in cls.turntable_packs.values()) > cls.MAX_POSE_CACHE_BYTES:
                    oldest = next(iter(cls.turntable_packs))
                    if oldest == key:
                        break
                    cls.turntable_packs.pop(oldest, None)
            else:
                cls.anonymous_turntable_pack = normalized
            cls.latest_turntable_pack = normalized
            cls._refresh_latest_turntable_locked()
        return normalized

    @classmethod
    def _refresh_latest_turntable_locked(cls):
        candidates = list(cls.turntable_packs.values())
        if isinstance(cls.anonymous_turntable_pack, dict):
            candidates.append(cls.anonymous_turntable_pack)
        if not candidates:
            cls.latest_turntable_pack = None
            return
        cls.latest_turntable_pack = max(candidates, key=lambda p: int(p.get("revision") or 0))

    @classmethod
    def get_turntable_pack(cls, node_id=""):
        key = str(node_id or "").strip()
        with cls._state_lock:
            if key:
                return cls.turntable_packs.get(key)
            return cls.latest_turntable_pack

    @classmethod
    def clear_turntable_pack(cls, node_id=""):
        key = str(node_id or "").strip()
        with cls._state_lock:
            if key:
                cls.turntable_packs.pop(key, None)
            else:
                cls.anonymous_turntable_pack = None
            cls._refresh_latest_turntable_locked()

    @classmethod
    def control_bundle_bytes(cls, bundle):
        if not isinstance(bundle, dict):
            return 0
        passes = bundle.get("passes")
        if not isinstance(passes, dict):
            return 0
        return sum(len(value) for value in passes.values() if isinstance(value, str))

    @classmethod
    def cache_bytes(cls):
        with cls._state_lock:
            total = 0
            for node_id, (pose, bg) in cls.poses.items():
                total += len(pose) + len(bg) + cls.control_bundle_bytes(cls.control_bundles.get(node_id))
            return total

    @classmethod
    def store_node_state(cls, node_id, pose_b64, bg_b64, scene_metadata, control_bundle=None):
        with cls._state_lock:
            if node_id in cls.poses:
                cls.poses.pop(node_id, None)
                cls.scene_metadata.pop(node_id, None)
                cls.control_bundles.pop(node_id, None)
            cls.poses[node_id] = (pose_b64, bg_b64)
            cls.scene_metadata[node_id] = scene_metadata
            cls.control_bundles[node_id] = cls.normalize_control_bundle(control_bundle)

            while len(cls.poses) > 1 and cls.cache_bytes() > cls.MAX_POSE_CACHE_BYTES:
                oldest_id = next(iter(cls.poses))
                if oldest_id == node_id:
                    break
                cls.poses.pop(oldest_id, None)
                cls.scene_metadata.pop(oldest_id, None)
                cls.control_bundles.pop(oldest_id, None)

    @classmethod
    def describe_node_state(cls, node_id=""):
        node_id = str(node_id or "")
        with cls._state_lock:
            if node_id and node_id in cls.poses:
                pose_b64, bg_b64 = cls.poses.get(node_id, ("", ""))
                metadata = cls.scene_metadata.get(node_id, {})
                bundle = cls.control_bundles.get(node_id, {})
            elif not node_id:
                pose_b64, bg_b64 = cls.latest_pose_b64, cls.latest_bg_b64
                metadata = cls.latest_scene_metadata
                bundle = cls.latest_control_bundle
            else:
                pose_b64, bg_b64, metadata, bundle = "", "", {}, {}

        if not pose_b64:
            return {
                "node_id": node_id,
                "has_pose": False,
                "has_background": False,
                "control_pack_available": False,
                "summary": "3D Poser has not received a scene yet.",
            }

        if not isinstance(metadata, dict):
            metadata = {}
        render = metadata.get("render") if isinstance(metadata.get("render"), dict) else {}
        control_summary = metadata.get("control_pack") if isinstance(metadata.get("control_pack"), dict) else {}
        send_report = metadata.get("send_report") if isinstance(metadata.get("send_report"), dict) else {}
        validation = send_report.get("validation") if isinstance(send_report.get("validation"), dict) else {}

        normalized_bundle = cls.normalize_control_bundle(bundle)
        pass_names = control_summary.get("passes")
        if not isinstance(pass_names, list):
            pass_names = send_report.get("passes")
        if not isinstance(pass_names, list):
            pass_names = list(normalized_bundle.get("passes", {}).keys())
        pass_names = [str(name) for name in pass_names]

        objects = metadata.get("objects") if isinstance(metadata.get("objects"), list) else []
        object_value = control_summary.get("object_count")
        if object_value is None:
            object_value = send_report.get("object_count")
        people_value = control_summary.get("people_count")
        if people_value is None:
            people_value = send_report.get("people_count")
        object_count = cls.nonnegative_int(object_value, len(objects))
        people_count = cls.nonnegative_int(people_value, len(normalized_bundle.get("keypoints", {}).get("people", [])))
        width_fallback = cls.positive_int(control_summary.get("width"), cls.positive_int(send_report.get("width"), normalized_bundle.get("width", 0)))
        height_fallback = cls.positive_int(control_summary.get("height"), cls.positive_int(send_report.get("height"), normalized_bundle.get("height", 0)))
        width = cls.positive_int(render.get("width"), width_fallback)
        height = cls.positive_int(render.get("height"), height_fallback)
        errors = validation.get("errors") if isinstance(validation.get("errors"), list) else []
        warnings = validation.get("warnings") if isinstance(validation.get("warnings"), list) else []
        dimensions = f"{width}x{height}" if width and height else "unknown dimensions"
        summary = (
            f"3D Poser last received a {dimensions} scene with {object_count} object(s) and "
            f"{people_count} posed bod{'y' if people_count == 1 else 'ies'}."
        )
        if errors:
            summary += f" Validation has {len(errors)} error(s)."
        elif warnings:
            summary += f" Validation has {len(warnings)} warning(s)."

        return {
            "node_id": node_id,
            "has_pose": True,
            "has_background": bool(bg_b64),
            "control_pack_available": bool(normalized_bundle),
            "width": width,
            "height": height,
            "object_count": object_count,
            "people_count": people_count,
            "passes": pass_names,
            "sent_at": send_report.get("sent_at") or metadata.get("sent_at") or "",
            "errors": errors,
            "warnings": warnings,
            "summary": summary,
        }

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3D",
            display_name="3D Poser",
            category="3D/Pose",
            description="Pose a 3D scene and output aligned control planes for ControlNet, regional prompting, reference, and image-to-image workflows.",
            search_aliases=["3D Poser", "3D Pose", "Pose Editor", "Mannequin", "OpenPose", "Depth", "Normal", "ControlNet"],
            not_idempotent=True,
            inputs=[
                io.Boolean.Input(
                    "flip_horizontal",
                    default=False,
                    label_on="↔ Flipped",
                    label_off="Normal",
                    tooltip="Mirror all spatial image, mask, and keypoint outputs horizontally.",
                ),
            ],
            outputs=[
                io.Image.Output("pose_image", display_name="pose_image", tooltip="Full scene render as composed in the editor."),
                io.Image.Output("background_image", display_name="background_image", tooltip="Background plate only. A black frame matching the pose size when no background was pushed."),
                io.String.Output("scene_json", display_name="scene_json", tooltip="Versioned scene metadata: camera, objects, lighting, lens, rig transforms, and control-pass summary."),
                io.String.Output("prompt_hint", display_name="prompt_hint", tooltip="Prompt guidance generated from the current scene and camera."),
                io.Int.Output("width", display_name="width", tooltip="Rendered width in pixels."),
                io.Int.Output("height", display_name="height", tooltip="Rendered height in pixels."),
                CONTROL_PACK_IO.Output("control_pack", display_name="control_pack", tooltip="In-memory aligned control pack. Connect to 3D Poser | Control Pack Expander only when control images, masks, or keypoints are needed."),
            ],
            hidden=[io.Hidden.unique_id, io.Hidden.extra_pnginfo],
        )

    @classmethod
    def decode_turntable_pack(cls, pack, flip, width, height):
        if not isinstance(pack, dict):
            return None
        raw_frames = pack.get("frames")
        if not isinstance(raw_frames, list) or not raw_frames:
            return None
        pass_batches = {}
        frame_meta = []
        for idx, frame in enumerate(raw_frames):
            if not isinstance(frame, dict):
                continue
            passes = frame.get("passes")
            if not isinstance(passes, dict) or not passes:
                continue
            frame_meta.append({
                "id": str(frame.get("id") or f"frame_{idx + 1}"),
                "label": str(frame.get("label") or f"Angle {idx + 1}"),
                "angle_deg": float(frame.get("angle_deg") or 0.0),
            })
            for pass_name, encoded in passes.items():
                if not isinstance(encoded, str) or not encoded.strip():
                    continue
                img = cls.decode_pil(encoded, flip)
                if img.size != (width, height):
                    img = img.resize((width, height), Image.Resampling.BILINEAR)
                arr = np.array(img).astype(np.float32) / 255.0
                pass_batches.setdefault(pass_name, []).append(torch.from_numpy(arr)[None,])
        if not pass_batches:
            return None
        return {
            "schema": str(pack.get("schema") or "poser3d-turntable-pack/v1"),
            "preset": str(pack.get("preset") or "custom"),
            "frames": frame_meta,
            "passes": {k: torch.cat(v, dim=0) for k, v in pass_batches.items() if v},
        }

    @classmethod
    def execute_core(cls, flip_horizontal: bool = False):
        node_id = str(getattr(cls.hidden, "unique_id", "") or "")
        with cls._state_lock:
            pose_b64, bg_b64 = cls.poses.get(node_id, (cls.latest_pose_b64, cls.latest_bg_b64))
            metadata = cls.scene_metadata.get(node_id)
            if not isinstance(metadata, dict) or not metadata:
                metadata = cls.latest_scene_metadata
            bundle = cls.control_bundles.get(node_id)
            if not isinstance(bundle, dict) or not bundle:
                bundle = cls.latest_control_bundle
            turntable_raw = cls.turntable_packs.get(node_id) if node_id else cls.latest_turntable_pack
        if not pose_b64:
            raise RuntimeError(
                "3D Poser has no pose to output — open the editor inside "
                "the node and click 'Send to node' (or POST /Poser3D) before queueing."
            )
        pose_tensor = cls.decode_image(pose_b64, flip_horizontal)
        actual_height, actual_width = int(pose_tensor.shape[1]), int(pose_tensor.shape[2])
        if bg_b64:
            bg_img = cls.decode_pil(bg_b64, flip_horizontal)
            if bg_img.size != (actual_width, actual_height):
                bg_img = bg_img.resize((actual_width, actual_height), Image.Resampling.LANCZOS)
            bg_tensor = torch.from_numpy(np.array(bg_img, dtype=np.float32) / 255.0).unsqueeze(0)
        else:
            bg_tensor = torch.zeros((1, actual_height, actual_width, 3), dtype=torch.float32)

        if not isinstance(metadata, dict):
            metadata = {}
        metadata = dict(metadata)
        metadata.setdefault("schema", SCENE_SCHEMA)
        metadata.setdefault("node_id", node_id)

        render = metadata.get("render")
        if not isinstance(render, dict):
            render = {}
        else:
            render = dict(render)
        metadata["render"] = render

        width = cls.positive_int(render.get("width"), actual_width)
        height = cls.positive_int(render.get("height"), actual_height)
        render["width"] = width
        render["height"] = height

        control = cls.decode_control_bundle(bundle, flip_horizontal, actual_width, actual_height)
        if isinstance(turntable_raw, dict) and turntable_raw.get("frames"):
            pass_names = sorted({
                pass_name
                for frame in turntable_raw.get("frames", [])
                if isinstance(frame, dict) and isinstance(frame.get("passes"), dict)
                for pass_name in frame["passes"].keys()
            })
            control["manifest"]["turntable_pack"] = {
                "preset": str(turntable_raw.get("preset") or "custom"),
                "revision": int(turntable_raw.get("revision") or 0),
                "frame_count": len(turntable_raw.get("frames") or []),
                "passes": pass_names,
            }
        metadata["control_pack"] = control["manifest"]

        if flip_horizontal:
            flipped_objects = []
            for obj in metadata.get("objects") if isinstance(metadata.get("objects"), list) else []:
                if isinstance(obj, dict):
                    obj_copy = dict(obj)
                    if isinstance(obj_copy.get("spatial"), dict):
                        obj_copy["spatial"] = cls.flip_spatial_metadata(obj_copy["spatial"], actual_width)
                    flipped_objects.append(obj_copy)
                else:
                    flipped_objects.append(obj)
            metadata["objects"] = flipped_objects
            lighting = metadata.get("lighting")
            if isinstance(lighting, dict) and isinstance(lighting.get("camera_relative"), dict):
                l_copy = dict(lighting)
                cr = dict(lighting["camera_relative"])
                for k in ("light_label", "shadow_label", "key_side"):
                    val = cr.get(k)
                    if isinstance(val, str):
                        cr[k] = val.replace("left", "__TMP_R__").replace("right", "left").replace("__TMP_R__", "right")
                l_copy["camera_relative"] = cr
                metadata["lighting"] = l_copy
            prompt_hint = cls.build_prompt_hint(metadata)
        else:
            prompt_hint = metadata.get("prompt_hint")
            if not isinstance(prompt_hint, str) or not prompt_hint.strip():
                prompt_hint = cls.build_prompt_hint(metadata)
        metadata["prompt_hint"] = prompt_hint
        scene_json = json.dumps(metadata, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        extra_pnginfo = getattr(cls.hidden, "extra_pnginfo", None)
        if isinstance(extra_pnginfo, dict):
            workflow = extra_pnginfo.get("workflow")
            if isinstance(workflow, dict) and isinstance(workflow.get("nodes"), list):
                for wf_node in workflow["nodes"]:
                    if (
                        isinstance(wf_node, dict)
                        and wf_node.get("type") == "Poser3D"
                        and (not node_id or str(wf_node.get("id")) == node_id)
                    ):
                        props = wf_node.setdefault("properties", {})
                        if not props.get("poser3d_scene_state"):
                            props["poser3d_scene_state"] = scene_json
                        break
        control_pack_json = json.dumps(control["manifest"], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        pose_keypoints_json = json.dumps(control["keypoints"], ensure_ascii=False, sort_keys=True, separators=(",", ":"))

        control["pose_keypoints_json"] = pose_keypoints_json
        control["control_pack_json"] = control_pack_json
        return {
            "pose_tensor": pose_tensor,
            "background_tensor": bg_tensor,
            "scene_json": scene_json,
            "prompt_hint": prompt_hint,
            "width": width,
            "height": height,
            "control_pack": control,
        }

    @classmethod
    def execute(cls, flip_horizontal: bool = False) -> io.NodeOutput:
        result = cls.execute_core(flip_horizontal)
        return io.NodeOutput(
            result["pose_tensor"],
            result["background_tensor"],
            result["scene_json"],
            result["prompt_hint"],
            result["width"],
            result["height"],
            result["control_pack"],
        )

    @classmethod
    def fingerprint_inputs(cls, flip_horizontal: bool = False):
        return float("NaN")

    @staticmethod
    def positive_int(value, fallback):
        try:
            number = int(value)
        except (TypeError, ValueError):
            return int(fallback)
        return number if number > 0 else int(fallback)

    @staticmethod
    def nonnegative_int(value, fallback):
        try:
            number = int(value)
        except (TypeError, ValueError):
            return int(fallback)
        return number if number >= 0 else int(fallback)

    @staticmethod
    def normalize_scene_metadata(scene):
        if isinstance(scene, dict):
            return scene
        if isinstance(scene, str) and scene.strip():
            try:
                parsed = json.loads(scene)
            except json.JSONDecodeError:
                return {"schema": SCENE_SCHEMA, "raw_scene": scene}
            return parsed if isinstance(parsed, dict) else {"schema": SCENE_SCHEMA, "scene_value": parsed}
        return {}

    @staticmethod
    def normalize_control_bundle(bundle):
        if not isinstance(bundle, dict):
            return {}
        if bundle.get("schema") not in CONTROL_SCHEMAS:
            return {}
        passes = bundle.get("passes")
        if not isinstance(passes, dict):
            return {}
        clean_passes = {key: value for key, value in passes.items() if isinstance(value, str) and value.startswith("data:image/")}
        if not clean_passes:
            return {}
        clean = dict(bundle)
        clean["passes"] = clean_passes
        clean["objects"] = bundle.get("objects") if isinstance(bundle.get("objects"), list) else []
        clean["keypoints"] = bundle.get("keypoints") if isinstance(bundle.get("keypoints"), dict) else {"people": []}
        return clean

    @staticmethod
    def build_prompt_hint(metadata):
        objects = metadata.get("objects") if isinstance(metadata.get("objects"), list) else []
        camera = metadata.get("camera") if isinstance(metadata.get("camera"), dict) else {}
        render_camera = metadata.get("render_camera") if isinstance(metadata.get("render_camera"), dict) else {}
        parts = [
            "Preserve the exact body pose, body orientation, viewpoint, perspective, framing, scale, grounding, object placement, and occlusions from the visual control references.",
        ]
        visible_objects = [obj for obj in objects if isinstance(obj, dict) and obj.get("visible", True) is not False]
        characters = sorted(
            [obj for obj in visible_objects if obj.get("is_character")],
            key=lambda obj: obj.get("character_index") or 0,
        )
        if characters:
            count = len(characters)
            parts.append(f"Use exactly {count} human figure{'s' if count != 1 else ''}; do not add extra people, crowd members, reflections, or background passersby.")
            if count > 1:
                parts.append("Preserve the distinct pose, order, spacing, orientation, and occlusion relationship of every controlled character.")
            facing = "; ".join(
                f"character {obj.get('character_index') or index + 1}: {obj.get('facing_label') or 'front view'}"
                for index, obj in enumerate(characters)
            )
            parts.append(f"Facing guidance: {facing}.")

            view_parts = []
            elev = render_camera.get("elevation") if (render_camera.get("locked") is True and isinstance(render_camera.get("elevation"), (int, float))) else camera.get("elevation")
            if isinstance(elev, (int, float)):
                if elev >= 45:
                    view_parts.append("steep overhead / bird's-eye camera angle")
                elif elev >= 18:
                    view_parts.append("high-angle camera looking downward")
                elif elev <= -14:
                    view_parts.append("low-angle camera looking upward")
                else:
                    view_parts.append("eye-level camera angle")
            labels = [str(obj.get("facing_label") or "") for obj in characters if obj.get("facing_label")]
            unique_labels = set(labels)
            if len(unique_labels) == 1:
                shared = next(iter(unique_labels))
                if shared == "back view":
                    view_parts.append("viewed directly from behind (back of head, hair, shoulders, and back facing the camera; face turned away from camera)")
                elif shared == "rear three-quarter view":
                    view_parts.append("rear three-quarter angle viewed from behind and to the side (back of head and shoulders prominent; subject turned away from the camera, do not turn the subject to face forward)")
                elif shared == "side view":
                    view_parts.append("side profile angle viewed from the side")
                elif shared == "three-quarter view":
                    view_parts.append("front three-quarter angle")
            if view_parts:
                parts.append(f"Camera viewpoint: {', '.join(view_parts)}.")

        # Collect spatial bboxes (supports both frontend 'normalized_bbox' and legacy 'bbox_norm')
        spatial_objs = []
        for obj in visible_objects:
            sp = obj.get("spatial") if isinstance(obj, dict) else None
            if isinstance(sp, dict) and sp.get("in_frame", True) is not False:
                box = sp.get("normalized_bbox") or sp.get("bbox_norm")
                if isinstance(box, dict):
                    spatial_objs.append(box)
        if not spatial_objs:
            cp = metadata.get("control_pack") if isinstance(metadata.get("control_pack"), dict) else {}
            sp_block = cp.get("spatial") if isinstance(cp.get("spatial"), dict) else {}
            for entry in sp_block.get("objects", []) if isinstance(sp_block.get("objects"), list) else []:
                if isinstance(entry, dict) and entry.get("in_frame", True) is not False:
                    box = entry.get("normalized_bbox") or entry.get("bbox_norm")
                    if isinstance(box, dict):
                        spatial_objs.append(box)

        if spatial_objs:
            min_x = max(0.0, min(float(b.get("x0", 0.0)) for b in spatial_objs))
            max_x = min(1.0, max(float(b.get("x1", 1.0)) for b in spatial_objs))
            min_y = max(0.0, min(float(b.get("y0", 0.0)) for b in spatial_objs))
            max_y = min(1.0, max(float(b.get("y1", 1.0)) for b in spatial_objs))
            cx = (min_x + max_x) / 2.0
            cy = (min_y + max_y) / 2.0
            placement_parts = []
            if cx < 0.40:
                placement_parts.append("positioned on the left side of the frame, leaving open room space on the right; keep this exact off-center room layout without recentering")
            elif cx > 0.60:
                placement_parts.append("positioned on the right side of the frame, leaving open room space on the left; keep this exact off-center room layout without recentering")
            if cy > 0.62:
                placement_parts.append("placed in the lower portion of the frame with tall upper room space above")
            elif cy < 0.38:
                placement_parts.append("placed in the upper portion of the frame with open floor space below")
            if placement_parts:
                parts.append(f"Room placement: subject and scene elements {' and '.join(placement_parts)}.")

        if len(visible_objects) > len(characters):
            parts.append(
                "Keep the controlled character arrangement in the same spatial relationship to the other scene objects."
                if characters
                else "Preserve the arrangement, scale, orientation, and occlusions of the controlled scene objects."
            )
            props = [obj for obj in visible_objects if not obj.get("is_character")]
            occluding_props = []
            for prop in props:
                psp = prop.get("spatial") if isinstance(prop.get("spatial"), dict) else {}
                pnear = (psp.get("depth_range") or {}).get("near")
                pb = psp.get("normalized_bbox") or psp.get("bbox_norm")
                if not isinstance(pnear, (int, float)) or not isinstance(pb, dict):
                    continue
                occludes_char = False
                for ch in characters:
                    csp = ch.get("spatial") if isinstance(ch.get("spatial"), dict) else {}
                    cnear = (csp.get("depth_range") or {}).get("near")
                    cb = csp.get("normalized_bbox") or csp.get("bbox_norm")
                    if not isinstance(cnear, (int, float)) or not isinstance(cb, dict):
                        continue
                    overlaps = (
                        float(pb.get("x0", 0)) < float(cb.get("x1", 0))
                        and float(pb.get("x1", 0)) > float(cb.get("x0", 0))
                        and float(pb.get("y0", 0)) < float(cb.get("y1", 0))
                        and float(pb.get("y1", 0)) > float(cb.get("y0", 0))
                    )
                    if overlaps and float(pnear) < float(cnear) - 0.05:
                        occludes_char = True
                        break
                if occludes_char:
                    tag = prop.get("semantic_tag")
                    label = tag if isinstance(tag, str) and tag and tag != "object" else (prop.get("name") or "foreground prop")
                    if label not in occluding_props:
                        occluding_props.append(label)
            if occluding_props:
                joined = ", ".join(occluding_props)
                parts.append(f"Occlusion guidance: foreground {joined} stands closer to the camera and partially occludes the character behind/seated in it; keep the {joined} in front rather than bringing hidden limbs forward.")

        # Framing & lens guidance aligned with frontend/modules/serialization.js
        char_heights = [
            float(b.get("height", 0.0))
            for o in characters
            if o.get("spatial", {}).get("in_frame") is not False
            for b in [o.get("spatial", {}).get("normalized_bbox") or {}]
            if float(b.get("height", 0.0)) > 0.0
        ]
        if char_heights:
            max_height = max(char_heights)
            if max_height < 0.35:
                shot_label = "distant wide shot (figures appear small within a wide environment — do not zoom in or crop tightly)"
            elif max_height < 0.62:
                shot_label = "wide / full-length establishing shot (keep full figures with generous surrounding space around head and feet)"
            elif max_height > 0.90:
                shot_label = "close-up / tight framing"
            else:
                shot_label = "full-body / medium-wide shot"
            cam_views = metadata.get("camera_views") if isinstance(metadata.get("camera_views"), dict) else {}
            render_cam = metadata.get("render_camera") if isinstance(metadata.get("render_camera"), dict) else {}
            if cam_views.get("orthographic") is True:
                lens_part = " in orthographic projection"
            else:
                lens = metadata.get("lens") if isinstance(metadata.get("lens"), dict) else {}
                focal_mm = lens.get("focal_length_mm")
                if render_cam.get("locked") is True and isinstance(render_cam.get("fov"), (int, float)) and 1.0 <= float(render_cam["fov"]) <= 170.0:
                    focal_mm = 12.0 / math.tan(math.radians(float(render_cam["fov"])) * 0.5)
                lens_part = ""
                if isinstance(focal_mm, (int, float)) and focal_mm > 0:
                    focal_i = int(round(float(focal_mm)))
                    lens_kind = "wide-angle " if focal_mm <= 35 else ("telephoto " if focal_mm >= 80 else "")
                    lens_part = f" at {focal_i}mm {lens_kind}lens perspective"
            parts.append(
                f"Framing guidance: {shot_label}{lens_part}; preserve this exact camera distance and margins without zooming in or recropping."
            )
        elif spatial_objs:
            min_y = min(float(b.get("y0", 0.0)) for b in spatial_objs)
            max_y = max(float(b.get("y1", 1.0)) for b in spatial_objs)
            span = max(0.0, min(1.0, max_y - min_y))
            if 0.0 < span < 0.55:
                pct = int(round(span * 100.0))
                parts.append(
                    f"Wide-angle establishing full-scene shot; the foreground subject occupies roughly {pct}% of the frame height in the middle distance with wide floor and upper space around them."
                )
        lighting = metadata.get("lighting") if isinstance(metadata.get("lighting"), dict) else {}
        cam_rel = lighting.get("camera_relative") if isinstance(lighting.get("camera_relative"), dict) else {}
        if cam_rel.get("light_label") and cam_rel.get("shadow_label"):
            parts.append(f"Lighting guidance: directional key light from the {cam_rel['light_label']}, casting grounded shadows toward the {cam_rel['shadow_label']}.")
        return chr(10).join(parts)

    @staticmethod
    def strip_image_prefix(b64_str):
        return re.sub('^data:image/.+;base64,', '', b64_str or "")

    @classmethod
    def decode_pil(cls, b64_str, flip=False):
        if not isinstance(b64_str, str) or not b64_str:
            raise ValueError("missing image data")
        if len(b64_str) > MAX_BASE64_CHARS:
            raise ValueError("image payload exceeds the 100 million character safety limit")
        image_data = base64.b64decode(cls.strip_image_prefix(b64_str), validate=True)
        with Image.open(BytesIO(image_data)) as source:
            img = source.convert("RGB").copy()
        if flip:
            img = img.transpose(Image.FLIP_LEFT_RIGHT)
        return img

    @classmethod
    def decode_image(cls, b64_str, flip=False):
        img = cls.decode_pil(b64_str, flip)
        image_np = np.array(img).astype(np.float32) / 255.0
        return torch.from_numpy(image_np)[None,]

    @staticmethod
    def black_image(width, height):
        return torch.zeros((1, height, width, 3), dtype=torch.float32)

    @staticmethod
    def parse_hex_color(value, fallback):
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            return fallback
        return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))

    @staticmethod
    def fallback_palette(index):
        hue = (index * 137.508) % 360
        import colorsys
        r, g, b = colorsys.hls_to_rgb(hue / 360.0, 0.56, 0.82)
        return tuple(int(round(channel * 255)) for channel in (r, g, b))

    @classmethod
    def flip_keypoint_frame(cls, frame, width):
        if not isinstance(frame, dict):
            return frame
        flipped = json.loads(json.dumps(frame))
        width_minus_one = max(0, int(width) - 1)

        def flip_flat(values):
            if not isinstance(values, list):
                return values
            result = list(values)
            for index in range(0, len(result) - 2, 3):
                if isinstance(result[index], (int, float)) and result[index + 2] != 0:
                    result[index] = width_minus_one - result[index]
            return result

        for person in flipped.get("people", []) if isinstance(flipped.get("people"), list) else []:
            for key in ("pose_keypoints_2d", "face_keypoints_2d", "hand_left_keypoints_2d", "hand_right_keypoints_2d", "foot_keypoints_2d"):
                person[key] = flip_flat(person.get(key))
        return flipped

    @staticmethod
    def flip_spatial_metadata(spatial, width):
        if not isinstance(spatial, dict):
            return spatial
        flipped = copy.deepcopy(spatial)

        def finite_number(value):
            return value if isinstance(value, (int, float)) else None

        screen = flipped.get("screen_bbox")
        if isinstance(screen, dict):
            x0 = finite_number(screen.get("x0"))
            x1 = finite_number(screen.get("x1"))
            if x0 is not None and x1 is not None:
                screen["x0"], screen["x1"] = width - x1, width - x0
            center = screen.get("center")
            if isinstance(center, list) and center and isinstance(center[0], (int, float)):
                center[0] = width - center[0]

        normalized = flipped.get("normalized_bbox")
        if isinstance(normalized, dict):
            x0 = finite_number(normalized.get("x0"))
            x1 = finite_number(normalized.get("x1"))
            if x0 is not None and x1 is not None:
                normalized["x0"], normalized["x1"] = 1.0 - x1, 1.0 - x0
            center = normalized.get("center")
            if isinstance(center, list) and center and isinstance(center[0], (int, float)):
                center[0] = 1.0 - center[0]

        corners = flipped.get("corners_screen")
        if isinstance(corners, list):
            for point in corners:
                if isinstance(point, list) and point and isinstance(point[0], (int, float)):
                    point[0] = width - point[0]
        return flipped

    @classmethod
    def decode_control_bundle(cls, bundle, flip, width, height):
        bundle = cls.normalize_control_bundle(bundle)
        available = bool(bundle)
        keypoints = bundle.get("keypoints") if available else {"version": "poser3d-openpose/v1", "canvas_width": width, "canvas_height": height, "people": []}
        if flip:
            keypoints = cls.flip_keypoint_frame(keypoints, width)

        def pass_tensor(name):
            encoded = bundle.get("passes", {}).get(name) if available else ""
            if not encoded:
                return cls.black_image(width, height), None
            img = cls.decode_pil(encoded, flip)
            if img.size != (width, height):
                raise RuntimeError(f"3D Poser control pass '{name}' is {img.size[0]}x{img.size[1]}, but the pose output is {width}x{height}. Re-send the current editor state before queueing.")
            arr = np.array(img).astype(np.float32) / 255.0
            return torch.from_numpy(arr)[None,], img

        shaded, _ = pass_tensor("shaded_mesh")
        openpose, _ = pass_tensor("openpose")
        depth, _ = pass_tensor("depth")
        normal, _ = pass_tensor("normal")
        line_art, _ = pass_tensor("line_art")
        lighting_shadow, ls_img = pass_tensor("lighting_shadow")
        _, label_img = pass_tensor("label_id")

        object_entries = bundle.get("objects", []) if available else []
        object_entries = [entry for entry in object_entries if isinstance(entry, dict)]
        if flip:
            flipped_entries = []
            for entry in object_entries:
                copied = dict(entry)
                if isinstance(copied.get("spatial"), dict):
                    copied["spatial"] = cls.flip_spatial_metadata(copied["spatial"], width)
                flipped_entries.append(copied)
            object_entries = flipped_entries
        if label_img is not None:
            label_arr = np.array(label_img)
            labels = np.rint(label_arr[:, :, 0]).astype(np.int32)
            if not object_entries:
                unique = sorted(int(value) for value in np.unique(labels) if value > 0)
                object_entries = [{"index": index, "label": value, "name": f"object_{value}", "color": None} for index, value in enumerate(unique)]
            masks = []
            used_entries = []
            union = np.zeros((height, width), dtype=bool)
            for fallback_index, entry in enumerate(object_entries):
                try:
                    label = int(entry.get("label", fallback_index + 1))
                except (TypeError, ValueError):
                    continue
                mask = labels == label
                masks.append(mask.astype(np.float32))
                used_entries.append(entry)
                union |= mask
            if masks:
                object_masks = torch.from_numpy(np.stack(masks, axis=0)).float()
                alpha = torch.from_numpy(union.astype(np.float32))[None,]
            else:
                object_masks = torch.zeros((1, height, width), dtype=torch.float32)
                alpha = torch.zeros((1, height, width), dtype=torch.float32)
            color_arr = np.zeros((height, width, 3), dtype=np.uint8)
            manifest_objects = []
            spatial_objects = []
            for mask_index, entry in enumerate(used_entries):
                label = int(entry.get("label", mask_index + 1))
                color = cls.parse_hex_color(entry.get("color"), cls.fallback_palette(mask_index))
                color_arr[labels == label] = color
                clean_entry = {key: entry.get(key) for key in ("index", "label", "id", "object_id", "name", "root_name", "asset_id", "character_index", "body_variant", "pose_label", "facing_degrees", "semantic_tag", "primitive_type", "role", "description", "locked", "visible", "color", "spatial") if key in entry}
                clean_entry["mask_index"] = mask_index
                manifest_objects.append(clean_entry)
                spatial_objects.append(entry.get("spatial") if isinstance(entry.get("spatial"), dict) else None)
            color_id = torch.from_numpy(color_arr.astype(np.float32) / 255.0)[None,]
        else:
            object_masks = torch.zeros((1, height, width), dtype=torch.float32)
            alpha = torch.zeros((1, height, width), dtype=torch.float32)
            color_id = cls.black_image(width, height)
            manifest_objects = []
            spatial_objects = []

        passes_available = sorted(bundle.get("passes", {}).keys()) if available else []
        people = keypoints.get("people", []) if isinstance(keypoints, dict) else []
        manifest = {
            "schema": CONTROL_SCHEMA,
            "available": available,
            "width": width,
            "height": height,
            "object_count": len(manifest_objects),
            "objects": manifest_objects,
            "spatial": {
                "schema": "poser3d-spatial/v1",
                "coordinate_space": (bundle.get("spatial", {}).get("coordinate_space") if available and isinstance(bundle.get("spatial"), dict) else {}) or {
                    "screen_origin": "top_left",
                    "x_axis": "right",
                    "y_axis": "down",
                    "units": "pixels",
                    "bbox_edges": "continuous canvas coordinates in the range [0,width] x [0,height]"
                },
                "width": width,
                "height": height,
                "objects": spatial_objects,
            },
            "people_count": len(people) if isinstance(people, list) else 0,
            "passes": passes_available,
            "depth_range": bundle.get("depth_range", {}) if available else {},
            "revision": bundle.get("revision", "") if available else "",
            "mask_order": "object_masks batch indices correspond to objects[].mask_index",
            "pass_semantics": {
                "shaded_mesh": "clay-shaded foreground objects on black; geometry reference, not a pose detector output",
                "lighting_shadow": "matte clay objects + shadow-catching floor rendered with the scene's active studio lights and directional cast shadows",
                "openpose": "exact projected skeleton raster in screen pixels, top-left origin",
                "depth": "8-bit linear camera-view depth, near white and far black, normalized over depth_range",
                "normal": "camera/view-space surface normals encoded as RGB",
                "line_art": "white-background edge/crease ink raster derived from aligned normals, depth silhouettes, object occlusion boundaries, and depth discontinuities",
                "label_id": "integer red-channel instance labels used to derive object masks and color IDs",
                "color_id": "deterministic per-object color raster in manifest object order",
                "object_masks": "binary mask batch ordered by objects[].mask_index",
                "alpha_mask": "union of all visible foreground object masks"
            },
            "recommended_use": {
                "primary": "openpose_image + depth_image through separate ControlNets",
                "optional": "normal_image for difficult occlusion or foreshortening; line_art_image for edge/pose-control adapters",
                "regional": "object_masks or color_id_image for per-object identity and regional prompting",
                "direct_mesh": "shaded_mesh_image for adapters trained on shaded 3D body meshes"
            }
        }
        return {
            "shaded_mesh": shaded,
            "lighting_shadow": lighting_shadow,
            "has_lighting_shadow": ls_img is not None,
            "openpose": openpose,
            "depth": depth,
            "normal": normal,
            "line_art": line_art,
            "color_id": color_id,
            "object_masks": object_masks,
            "alpha_mask": alpha,
            "keypoints": keypoints if isinstance(keypoints, dict) else {"people": []},
            "manifest": manifest,
        }


class Poser3DExtension(ComfyExtension):
    @override
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [
            Poser3D,
            Poser3DControlPackExpander,
            Poser3DControlPreprocessor,
            Poser3DFramingMask,
            Poser3DFramingConditioning,
            Poser3DSubjectCrop,
            Poser3DSubjectComposite,
            Poser3DMaskSelector,
            Poser3DKeypointFormatter,
            Poser3DKreaPoseRenderer,
            Poser3DRegionComposer,
            Poser3DControlPackInfo,
            Poser3DSceneData,
            Poser3DTurntableBatch,
            Poser3DSequenceBatch,
            Poser3DPoseControlLoader,
            Poser3DPoseControlEncode,
            Poser3DPoseControlApply,
        ]
