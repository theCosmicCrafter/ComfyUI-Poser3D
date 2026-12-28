import base64
import colorsys
import json
import re
from io import BytesIO

import numpy as np
import torch
from PIL import Image, ImageDraw
from comfy_api.latest import io


POSE_KEYPOINT_IO = io.Custom("POSE_KEYPOINT")
CONTROL_PACK_IO = io.Custom("POSER3D_CONTROL_PACK")


def parse_json_object(value, label):
    if isinstance(value, dict):
        return value
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} is empty")
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{label} is not valid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError(f"{label} must contain a JSON object")
    return parsed


CONTROL_PACK_SCHEMAS = {"poser3d-control-pack/v1"}


def extract_control_pack(value):
    data = parse_json_object(value, "control_pack_json")
    if data.get("schema") in CONTROL_PACK_SCHEMAS:
        return data
    nested = data.get("control_pack")
    if isinstance(nested, dict) and nested.get("schema") in CONTROL_PACK_SCHEMAS:
        return nested
    return data


def control_objects(control_pack):
    objects = control_pack.get("objects", [])
    return objects if isinstance(objects, list) else []


ANIMA_LLLITE_PALETTE = (
    (230, 25, 75),
    (60, 180, 75),
    (0, 130, 200),
    (245, 130, 48),
    (145, 30, 180),
    (70, 240, 240),
    (240, 50, 230),
    (210, 245, 60),
    (0, 128, 128),
    (170, 110, 40),
    (128, 0, 0),
    (0, 0, 128),
)


def color_for_index(index, mode="vivid"):
    if mode == "anima_lllite":
        return ANIMA_LLLITE_PALETTE[index % len(ANIMA_LLLITE_PALETTE)]
    if mode == "grayscale":
        value = 0.25 + 0.65 * ((index + 1) / 16.0)
        return tuple(int(round(value * 255)) for _ in range(3))
    lightness = 0.58 if mode == "vivid" else 0.72
    saturation = 0.82 if mode == "vivid" else 0.48
    hue = ((index * 137.508) % 360) / 360.0
    r, g, b = colorsys.hls_to_rgb(hue, lightness, saturation)
    return tuple(int(round(channel * 255)) for channel in (r, g, b))


def normalize_keypoints(values):
    if values is None:
        return None
    if not isinstance(values, list):
        return None
    if all(isinstance(number, (int, float)) for number in values):
        return values
    flattened = []
    for point in values:
        if not isinstance(point, list) or len(point) < 3:
            return None
        flattened.extend([point[0], point[1], point[2]])
    return flattened


def normalize_pose_frame(value):
    frame = parse_json_object(value, "pose_keypoints_json")
    people = frame.get("people", [])
    if not isinstance(people, list):
        people = []
    normalized_people = []
    for person in people:
        if not isinstance(person, dict):
            continue
        clean = dict(person)
        for key in ("pose_keypoints_2d", "face_keypoints_2d", "hand_left_keypoints_2d", "hand_right_keypoints_2d"):
            clean[key] = normalize_keypoints(clean.get(key))
        normalized_people.append(clean)
    return {
        "version": frame.get("version", "poser3d-openpose/v1"),
        "canvas_width": int(frame.get("canvas_width", frame.get("width", 0)) or 0),
        "canvas_height": int(frame.get("canvas_height", frame.get("height", 0)) or 0),
        "people": normalized_people,
    }


class Poser3DControlPackExpander(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DControlPackExpander",
            display_name="3D Poser | Control Pack Expander",
            category="3D/Pose/Control",
            description="Expand the 3D Poser control_pack output into aligned pose-control images, masks, keypoints, and manifest JSON only when a workflow needs them. Image and mask outputs are diffusion inputs; control_pack_json is metadata and must not be fed to ControlNet.",
            search_aliases=["3D Poser", "control pack", "OpenPose", "depth", "normal", "object masks", "ControlNet"],
            inputs=[
                CONTROL_PACK_IO.Input("control_pack", tooltip="control_pack output from the 3D Poser node."),
            ],
            outputs=[
                io.Image.Output("shaded_mesh_image", display_name="shaded_mesh_image (3D body adapter)", tooltip="Clean shaded objects on black, without helpers, grid, floor, or background. Best direct input for body/LLLite-style adapters."),
                io.Image.Output("openpose_image", display_name="openpose_image (primary pose control)", tooltip="Exact model-projected OpenPose-style skeleton image. Use this as the primary pose control."),
                io.Image.Output("depth_image", display_name="depth_image (secondary volume cue)", tooltip="Camera-depth control image, near white and far black. Best chained with OpenPose rather than used alone."),
                io.Image.Output("normal_image", display_name="normal_image (optional volume cue)", tooltip="Camera-space surface-normal control image. Use as an optional secondary or tertiary cue."),
                io.Image.Output("color_id_image", display_name="color_id_image (region/segment cue)", tooltip="Flat instance-color object visualization generated from exact object labels. Useful for compatible segmentation or region workflows."),
                io.Mask.Output("object_masks", display_name="object_masks (region/inpaint batch)", tooltip="Batch of binary object/body masks in control_pack_json object order. Use for regional prompting, masking, or per-character inpainting."),
                io.Mask.Output("alpha_mask", display_name="alpha_mask (foreground inpaint)", tooltip="Combined foreground silhouette mask. Useful for replacing or refining all posed foreground objects."),
                io.String.Output("pose_keypoints_json", display_name="pose_keypoints_json (interop/advanced)", tooltip="OpenPose-compatible keypoint JSON with exact projected model joints. Prefer openpose_image for normal diffusion control."),
                io.String.Output("control_pack_json", display_name="control_pack_json (metadata only)", tooltip="Binary-free control-pack manifest with object order, dimensions, labels, depth range, and pass availability. This is metadata, not a diffusion control input."),
                io.Image.Output("line_art_image", display_name="line_art_image (edge/pose control)", tooltip="Camera-aligned ink edge/crease control image derived from the exact normal, depth, and object-label passes. Appended output; existing expander output order is unchanged."),
            ],
        )

    @classmethod
    def execute(cls, control_pack) -> io.NodeOutput:
        if not isinstance(control_pack, dict) or not isinstance(control_pack.get("manifest"), dict):
            raise ValueError("Connect the control_pack output from the 3D Poser node")
        required = ("shaded_mesh", "openpose", "depth", "normal", "color_id", "object_masks", "alpha_mask")
        missing = [name for name in required if name not in control_pack]
        if missing:
            raise ValueError("3D Poser control_pack is incomplete: " + ", ".join(missing))
        keypoints_json = control_pack.get("pose_keypoints_json")
        if not isinstance(keypoints_json, str) or not keypoints_json:
            keypoints_json = json.dumps(control_pack.get("keypoints", {"people": []}), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        manifest_json = control_pack.get("control_pack_json")
        if not isinstance(manifest_json, str) or not manifest_json:
            manifest_json = json.dumps(control_pack.get("manifest", {}), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return io.NodeOutput(
            control_pack["shaded_mesh"],
            control_pack["openpose"],
            control_pack["depth"],
            control_pack["normal"],
            control_pack["color_id"],
            control_pack["object_masks"],
            control_pack["alpha_mask"],
            keypoints_json,
            manifest_json,
            control_pack.get("line_art", torch.zeros_like(control_pack["normal"])),
        )


class Poser3DMaskSelector(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DMaskSelector",
            display_name="3D Poser | Mask Selector",
            category="3D/Pose/Control",
            description="Select one object/body mask from a 3D Poser object_masks batch by index or object name.",
            search_aliases=["3D Poser", "mask", "object mask", "region", "ControlNet"],
            inputs=[
                io.Mask.Input("object_masks", tooltip="MASK batch from the Control Pack Expander."),
                io.String.Input("control_pack_json", multiline=True, force_input=True, tooltip="control_pack_json from the Control Pack Expander, or scene_json from the 3D Poser node."),
                io.Int.Input("object_index", default=0, min=0, max=255, tooltip="Mask batch index to select when object_name is empty or does not match."),
                io.String.Input("object_name", default="", optional=True, tooltip="Optional case-insensitive object, root, or asset name to select."),
            ],
            outputs=[
                io.Mask.Output("mask", display_name="mask"),
                io.Int.Output("selected_index", display_name="selected_index"),
                io.Int.Output("object_count", display_name="object_count"),
                io.String.Output("object_json", display_name="object_json"),
            ],
        )

    @classmethod
    def execute(cls, object_masks, control_pack_json, object_index=0, object_name="") -> io.NodeOutput:
        if not isinstance(object_masks, torch.Tensor) or object_masks.ndim != 3:
            raise ValueError("object_masks must be a MASK batch with shape [N,H,W]")
        count = int(object_masks.shape[0])
        if count == 0:
            raise ValueError("object_masks batch is empty")
        pack = extract_control_pack(control_pack_json)
        objects = control_objects(pack)
        index = int(object_index)
        query = (object_name or "").strip().lower()
        if query:
            for fallback_index, entry in enumerate(objects):
                names = [entry.get("name"), entry.get("root_name"), entry.get("asset_id"), entry.get("id")]
                if any(query in str(name).lower() for name in names if name is not None):
                    index = int(entry.get("mask_index", entry.get("index", fallback_index)))
                    break
        if index < 0 or index >= count:
            raise ValueError(f"Selected mask index {index} is outside the object_masks batch of {count} masks")
        entry = objects[index] if index < len(objects) and isinstance(objects[index], dict) else {"index": index}
        summary = dict(entry)
        summary["selected_index"] = index
        summary["object_count"] = count
        return io.NodeOutput(object_masks[index:index + 1], index, count, json.dumps(summary, sort_keys=True, separators=(",", ":")))


KREA_BODY_LIMBS = (
    (1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7),
    (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13),
    (0, 1), (0, 14), (0, 15), (14, 16), (15, 17),
)
KREA_BODY_COLORS = (
    (255, 0, 0), (255, 85, 0), (255, 170, 0), (255, 255, 0),
    (170, 255, 0), (85, 255, 0), (0, 255, 0), (0, 255, 85),
    (0, 255, 170), (0, 255, 255), (0, 170, 255), (0, 85, 255),
    (0, 0, 255), (85, 0, 255), (170, 0, 255), (255, 0, 255),
    (255, 0, 170),
)


def render_krea_posebridge_image(frame):
    width = int(frame.get("canvas_width", 0) or 0)
    height = int(frame.get("canvas_height", 0) or 0)
    if width < 1 or height < 1:
        raise ValueError("pose keypoints do not include a valid canvas size")
    canvas = Image.new("RGB", (width, height), (0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    for person in frame.get("people", []):
        values = person.get("pose_keypoints_2d") if isinstance(person, dict) else None
        values = normalize_keypoints(values) or []
        points = []
        for index in range(18):
            offset = index * 3
            if offset + 2 >= len(values) or not values[offset + 2]:
                points.append(None)
                continue
            x, y = float(values[offset]), float(values[offset + 1])
            if not np.isfinite(x) or not np.isfinite(y):
                points.append(None)
                continue
            points.append((int(round(x)), int(round(y))))
        for index, (first, second) in enumerate(KREA_BODY_LIMBS):
            start, end = points[first], points[second]
            if start is not None and end is not None:
                draw.line((start[0], start[1], end[0], end[1]), fill=KREA_BODY_COLORS[index], width=3)
        for point in points:
            if point is not None:
                x, y = point
                draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(255, 255, 255))
    pixels = np.asarray(canvas, dtype=np.float32) / 255.0
    return torch.from_numpy(pixels).unsqueeze(0).contiguous()


class Poser3DKreaPoseRenderer(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DKreaPoseRenderer",
            display_name="3D Poser | Krea Pose Renderer",
            category="3D/Pose/Control",
            description="Render exact projected 3D Poser keypoints in the frozen Krea PoseBridge conditioning format.",
            search_aliases=["3D Poser", "Krea", "PoseBridge", "pose control", "exact pose renderer"],
            inputs=[
                CONTROL_PACK_IO.Input("control_pack", tooltip="control_pack output directly from the 3D Poser node."),
            ],
            outputs=[
                io.Image.Output("krea_pose_image", display_name="krea_pose_image", tooltip="Exact frozen Krea PoseBridge body raster: thin colored body limbs, white endpoints, no hand/face extensions."),
                io.String.Output("pose_keypoints_json", display_name="pose_keypoints_json", tooltip="Source exact projected keypoints used for the render."),
            ],
        )

    @classmethod
    def execute(cls, control_pack) -> io.NodeOutput:
        if not isinstance(control_pack, dict):
            raise ValueError("Connect the control_pack output from the 3D Poser node")
        keypoints_json = control_pack.get("pose_keypoints_json")
        if not isinstance(keypoints_json, str) or not keypoints_json:
            keypoints_json = json.dumps(control_pack.get("keypoints", {"people": []}), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        frame = normalize_pose_frame(keypoints_json)
        return io.NodeOutput(render_krea_posebridge_image(frame), keypoints_json)


class Poser3DKeypointFormatter(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DKeypointFormatter",
            display_name="3D Poser | Keypoint Formatter",
            category="3D/Pose/Control",
            description="Normalize 3D Poser exact projected keypoints into OpenPose JSON, compact text, CSV, or POSE_KEYPOINT format.",
            search_aliases=["3D Poser", "OpenPose", "DWPose", "POSE_KEYPOINT", "keypoints"],
            inputs=[
                io.String.Input("pose_keypoints_json", multiline=True, force_input=True, tooltip="pose_keypoints_json from the Control Pack Expander."),
                io.Combo.Input("output_format", options=["pose_keypoint", "openpose_json", "compact_json", "csv"], default="pose_keypoint", tooltip="Text representation to emit on formatted_json. The POSE_KEYPOINT output is always populated."),
            ],
            outputs=[
                io.String.Output("formatted_json", display_name="formatted_json"),
                POSE_KEYPOINT_IO.Output("pose_keypoint", display_name="pose_keypoint"),
                io.Int.Output("people_count", display_name="people_count"),
                io.Int.Output("width", display_name="width"),
                io.Int.Output("height", display_name="height"),
            ],
        )

    @classmethod
    def execute(cls, pose_keypoints_json, output_format="pose_keypoint") -> io.NodeOutput:
        frame = normalize_pose_frame(pose_keypoints_json)
        people_count = len(frame["people"])
        width = frame["canvas_width"]
        height = frame["canvas_height"]
        if output_format == "openpose_json":
            formatted = json.dumps(frame, ensure_ascii=False, indent=2)
        elif output_format == "csv":
            rows = ["person,keypoint_index,x,y,confidence"]
            for person_index, person in enumerate(frame["people"]):
                values = person.get("pose_keypoints_2d") or []
                for index in range(0, len(values) - 2, 3):
                    rows.append(f"{person_index},{index // 3},{values[index]},{values[index + 1]},{values[index + 2]}")
            formatted = "\n".join(rows)
        else:
            formatted = json.dumps(frame, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return io.NodeOutput(formatted, [frame], people_count, width, height)


class Poser3DRegionComposer(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DRegionComposer",
            display_name="3D Poser | Region Composer",
            category="3D/Pose/Control",
            description="Composite a 3D Poser object mask batch into a stable instance-color region map for regional prompting and color-ID workflows.",
            search_aliases=["3D Poser", "regional prompting", "region color", "instance mask", "Anima regional"],
            inputs=[
                io.Mask.Input("object_masks", tooltip="MASK batch from the Control Pack Expander."),
                io.String.Input("control_pack_json", multiline=True, force_input=True, tooltip="control_pack_json from the Control Pack Expander, or scene_json from the 3D Poser node."),
                io.Combo.Input("palette", options=["vivid", "pastel", "grayscale", "anima_lllite"], default="vivid", tooltip="Color palette used for the instance-color composite. anima_lllite uses the BV/Anima LLLite palette and white background."),
                io.Boolean.Input("later_objects_on_top", default=True, label_on="later on top", label_off="earlier on top", tooltip="Resolve overlapping object masks by letting later batch entries cover earlier entries."),
            ],
            outputs=[
                io.Image.Output("region_image", display_name="region_image"),
                io.Mask.Output("combined_mask", display_name="combined_mask"),
                io.String.Output("region_json", display_name="region_json"),
                io.Int.Output("object_count", display_name="object_count"),
            ],
        )

    @classmethod
    def execute(cls, object_masks, control_pack_json, palette="vivid", later_objects_on_top=True) -> io.NodeOutput:
        if not isinstance(object_masks, torch.Tensor) or object_masks.ndim != 3:
            raise ValueError("object_masks must be a MASK batch with shape [N,H,W]")
        count = int(object_masks.shape[0])
        if count == 0:
            raise ValueError("object_masks batch is empty")
        masks = object_masks.detach().cpu().numpy()
        height, width = masks.shape[1], masks.shape[2]
        labels = np.zeros((height, width), dtype=np.int32)
        indices = range(count) if later_objects_on_top else range(count - 1, -1, -1)
        for index in indices:
            labels[masks[index] >= 0.5] = index + 1
        image = np.full((height, width, 3), 255 if palette == "anima_lllite" else 0, dtype=np.uint8)
        pack = extract_control_pack(control_pack_json)
        objects = control_objects(pack)
        entries = []
        for index in range(count):
            color = color_for_index(index, palette)
            image[labels == index + 1] = color
            source = objects[index] if index < len(objects) and isinstance(objects[index], dict) else {}
            entries.append({
                "mask_index": index,
                "label": index + 1,
                "color": "#%02x%02x%02x" % color,
                "name": source.get("name", f"object_{index + 1}"),
                "root_name": source.get("root_name"),
                "asset_id": source.get("asset_id"),
                "pixels": int(np.count_nonzero(labels == index + 1)),
            })
        combined = torch.from_numpy((labels > 0).astype(np.float32))[None,]
        region_image = torch.from_numpy(image.astype(np.float32) / 255.0)[None,]
        region_json = json.dumps({
            "schema": "poser3d-region-map/v1",
            "width": width,
            "height": height,
            "palette": palette,
            "later_objects_on_top": bool(later_objects_on_top),
            "object_count": count,
            "objects": entries,
        }, sort_keys=True, separators=(",", ":"))
        return io.NodeOutput(region_image, combined, region_json, count)


class Poser3DControlPackInfo(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DControlPackInfo",
            display_name="3D Poser | Control Pack Info",
            category="3D/Pose/Control",
            description="Inspect a 3D Poser control pack and expose its dimensions, object count, people count, and human-readable wiring summary.",
            search_aliases=["3D Poser", "control pack", "metadata", "OpenPose depth normal"],
            inputs=[
                io.String.Input("control_pack_json", multiline=True, force_input=True, tooltip="control_pack_json from the Control Pack Expander, or scene_json from the 3D Poser node."),
            ],
            outputs=[
                io.Int.Output("width", display_name="width"),
                io.Int.Output("height", display_name="height"),
                io.Int.Output("object_count", display_name="object_count"),
                io.Int.Output("people_count", display_name="people_count"),
                io.String.Output("summary", display_name="summary"),
            ],
        )

    @classmethod
    def execute(cls, control_pack_json) -> io.NodeOutput:
        source = parse_json_object(control_pack_json, "control_pack_json")
        pack = extract_control_pack(source)
        width = int(pack.get("width", 0) or 0)
        height = int(pack.get("height", 0) or 0)
        objects = control_objects(pack)
        object_count = int(pack.get("object_count", len(objects)) or 0)
        people_count = int(pack.get("people_count", 0) or 0)
        passes = pack.get("passes", [])
        passes_text = ", ".join(passes) if isinstance(passes, list) and passes else "no aligned passes"
        lines = [
            f"3D Poser control pack: {width}x{height}, {object_count} object(s), {people_count} posed bodie(s).",
            f"Available passes: {passes_text}.",
        ]

        report = source.get("send_report") if isinstance(source.get("send_report"), dict) else pack.get("send_report")
        if not isinstance(report, dict):
            report = {}
        validation = report.get("validation") if isinstance(report.get("validation"), dict) else source.get("validation")
        if not isinstance(validation, dict):
            validation = pack.get("validation") if isinstance(pack.get("validation"), dict) else {}
        errors = validation.get("errors") if isinstance(validation.get("errors"), list) else []
        warnings = validation.get("warnings") if isinstance(validation.get("warnings"), list) else []
        sent_at = str(report.get("sent_at") or source.get("sent_at") or "")
        if sent_at or errors or warnings:
            lines.append(f"Send report: {sent_at or 'timestamp unavailable'}; validation has {len(errors)} error(s) and {len(warnings)} warning(s).")
            lines.extend(f"Error: {error}" for error in errors)
            lines.extend(f"Warning: {warning}" for warning in warnings)

        lines.append("Recommended wiring: openpose_image and depth_image into separate ControlNets; use object_masks with 3D Poser Mask Selector or Region Composer for regional prompting.")
        return io.NodeOutput(width, height, object_count, people_count, "\n".join(lines))


class Poser3DSceneData(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DSceneData",
            display_name="3D Poser | Scene Data",
            category="3D/Pose/Control",
            description="Expose typed scene dimensions, counts, validation status, and aligned spatial bounding-box metadata without changing the main 3D Poser outputs.",
            search_aliases=["3D Poser", "scene data", "spatial metadata", "bounding boxes", "validation"],
            inputs=[
                io.String.Input("scene_json", multiline=True, force_input=True, tooltip="scene_json from the 3D Poser node. control_pack_json is also accepted with reduced rig/scene detail."),
            ],
            outputs=[
                io.Int.Output("width", display_name="width"),
                io.Int.Output("height", display_name="height"),
                io.Float.Output("aspect", display_name="aspect"),
                io.Int.Output("object_count", display_name="object_count"),
                io.Int.Output("people_count", display_name="people_count"),
                io.Int.Output("rigged_count", display_name="rigged_count"),
                io.Int.Output("character_count", display_name="character_count"),
                io.String.Output("validation_summary", display_name="validation_summary"),
                io.String.Output("spatial_json", display_name="spatial_json"),
            ],
        )

    @staticmethod
    def _positive_int(value, fallback=0):
        try:
            number = int(value)
        except (TypeError, ValueError):
            return fallback
        return number if number > 0 else fallback

    @staticmethod
    def _nonnegative_int(value, fallback=0):
        try:
            number = int(value)
        except (TypeError, ValueError):
            return fallback
        return number if number >= 0 else fallback

    @staticmethod
    def _scene_objects(source):
        objects = source.get("objects", [])
        if not isinstance(objects, list):
            return []
        return [entry for entry in objects if isinstance(entry, dict)]

    @staticmethod
    def _is_rigged(entry):
        report = entry.get("asset_report") if isinstance(entry.get("asset_report"), dict) else {}
        return bool(
            (isinstance(entry.get("bone_pose"), list) and entry["bone_pose"])
            or Poser3DSceneData._positive_int(report.get("bone_count"), 0)
            or Poser3DSceneData._positive_int(report.get("skinned_mesh_count"), 0)
        )

    @classmethod
    def execute(cls, scene_json) -> io.NodeOutput:
        source = parse_json_object(scene_json, "scene_json")
        pack = extract_control_pack(source)
        render = source.get("render") if isinstance(source.get("render"), dict) else {}
        width = cls._positive_int(pack.get("width"), cls._positive_int(render.get("width"), 0))
        height = cls._positive_int(pack.get("height"), cls._positive_int(render.get("height"), 0))
        aspect = round(width / height, 6) if width and height else 0.0

        scene_objects = cls._scene_objects(source)
        visible_scene_objects = [entry for entry in scene_objects if entry.get("visible") is not False]
        pack_objects = control_objects(pack)
        object_count = cls._nonnegative_int(pack.get("object_count"), len(visible_scene_objects) if scene_objects else len(pack_objects))
        people_count = cls._nonnegative_int(pack.get("people_count"), 0)
        rigged_count = sum(1 for entry in visible_scene_objects if cls._is_rigged(entry))
        character_count = sum(1 for entry in visible_scene_objects if entry.get("is_character") is True)

        spatial = pack.get("spatial") if isinstance(pack.get("spatial"), dict) else None
        if not isinstance(spatial, dict) or not isinstance(spatial.get("objects"), list):
            spatial_objects = []
            for entry in visible_scene_objects:
                if isinstance(entry.get("spatial"), dict):
                    spatial_objects.append(entry["spatial"])
            if not spatial_objects:
                spatial_objects = [entry["spatial"] for entry in pack_objects if isinstance(entry.get("spatial"), dict)]
            spatial = {
                "schema": "poser3d-spatial/v1",
                "width": width,
                "height": height,
                "objects": spatial_objects,
            }
        else:
            spatial = dict(spatial)
            spatial.setdefault("schema", "poser3d-spatial/v1")
            spatial["width"] = cls._positive_int(spatial.get("width"), width)
            spatial["height"] = cls._positive_int(spatial.get("height"), height)
        spatial_json = json.dumps(spatial, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

        validation = source.get("validation") if isinstance(source.get("validation"), dict) else {}
        report = source.get("send_report") if isinstance(source.get("send_report"), dict) else {}
        if not validation and isinstance(report.get("validation"), dict):
            validation = report["validation"]
        errors = validation.get("errors") if isinstance(validation.get("errors"), list) else []
        warnings = validation.get("warnings") if isinstance(validation.get("warnings"), list) else []
        lines = [
            f"Scene data: {width}x{height}, aspect {aspect}, {object_count} object(s), {people_count} posed bodie(s), {rigged_count} rigged, {character_count} character(s).",
            f"Validation: {len(errors)} error(s), {len(warnings)} warning(s)." if validation else "Validation: no scene validation report available.",
        ]
        lines.extend(f"Error: {error}" for error in errors)
        lines.extend(f"Warning: {warning}" for warning in warnings)

        return io.NodeOutput(width, height, aspect, object_count, people_count, rigged_count, character_count, "\n".join(lines), spatial_json)


class Poser3DTurntableBatch(io.ComfyNode):
    MAX_TURNTABLE_PIXELS = 64_000_000

    @classmethod
    def fingerprint_inputs(cls, pass_name="openpose", node_id=""):
        from .node import Poser3D

        pack = Poser3D.get_turntable_pack(node_id)
        rev = int(pack.get("revision", 0)) if isinstance(pack, dict) else 0
        return (str(pass_name or "openpose"), str(node_id or "").strip(), rev)

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DTurntableBatch",
            display_name="3D Poser | Turntable Batch",
            category="3D/Pose/Control",
            description="Return the multi-angle turntable control frames captured in the 3D Poser editor as an aligned IMAGE batch plus frame manifest JSON.",
            search_aliases=["3D Poser", "turntable", "turnaround", "multi-angle", "sheet"],
            inputs=[
                io.Combo.Input(
                    "pass_name",
                    options=["openpose", "shaded_mesh", "depth", "normal"],
                    default="openpose",
                    tooltip="Control pass to extract across every turntable angle.",
                ),
                io.String.Input(
                    "node_id",
                    default="",
                    tooltip="Optional 3D Poser node_id. Leave empty to use the most recent turntable capture.",
                ),
            ],
            outputs=[
                io.Image.Output(display_name="images", tooltip="Batch of aligned control images across turntable angles."),
                io.Int.Output(display_name="frame_count", tooltip="Number of frames in the turntable batch."),
                io.String.Output(display_name="manifest_json", tooltip="JSON manifest describing angle ids, labels, and degrees."),
            ],
        )

    @classmethod
    def execute(cls, pass_name="openpose", node_id="") -> io.NodeOutput:
        from .node import Poser3D

        pack = Poser3D.get_turntable_pack(node_id)
        if not pack or not pack.get("frames"):
            raise ValueError("No turntable pack is stored in 3D Poser memory. Capture a turntable in the editor first.")

        tensors = []
        manifest_frames = []
        target_size = None
        total_pixels = 0
        for frame in pack["frames"]:
            passes = frame.get("passes") or {}
            b64 = passes.get(pass_name) or passes.get("openpose") or next(iter(passes.values()), "")
            if not b64:
                continue
            raw_b64 = re.sub(r"^data:image/.+;base64,", "", b64)
            with Image.open(BytesIO(base64.b64decode(raw_b64))) as img:
                w, h = target_size or img.size
                total_pixels += w * h
                if total_pixels > cls.MAX_TURNTABLE_PIXELS:
                    raise ValueError("Turntable batch exceeds decoded pixel budget.")
                rgb = img.convert("RGB")
                if target_size is None:
                    target_size = rgb.size
                elif rgb.size != target_size:
                    rgb = rgb.resize(target_size, Image.BILINEAR)
                arr = np.asarray(rgb, dtype=np.float32) / 255.0
                tensors.append(torch.from_numpy(arr))
            manifest_frames.append({
                "id": frame.get("id", ""),
                "label": frame.get("label", ""),
                "angle_deg": frame.get("angle_deg", 0.0),
            })

        if not tensors:
            raise ValueError(f"Turntable pack contained no valid '{pass_name}' frames.")

        batch = torch.stack(tensors, dim=0)
        manifest = json.dumps({
            "schema": pack.get("schema", "poser3d-turntable-pack/v1"),
            "preset": pack.get("preset", "custom"),
            "pass_name": pass_name,
            "frame_count": len(manifest_frames),
            "frames": manifest_frames,
        }, ensure_ascii=False)
        return io.NodeOutput(batch, len(manifest_frames), manifest)

