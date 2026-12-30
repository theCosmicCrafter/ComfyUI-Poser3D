import base64
import colorsys
import json
import re
from io import BytesIO

import numpy as np
import torch
import torch.nn.functional as F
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
        for key in ("pose_keypoints_2d", "face_keypoints_2d", "hand_left_keypoints_2d", "hand_right_keypoints_2d", "foot_keypoints_2d"):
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
                io.Image.Output("edge_control_image", display_name="edge_control_image (canny/union white-on-black)", tooltip="Horizon-free white-on-black edge control image (inverted line art) for Canny/HED/ControlNet-Union models such as Z-Image Turbo Fun ControlNet Union. Appended output; existing expander output order is unchanged."),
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
        line_art = control_pack.get("line_art", torch.zeros_like(control_pack["normal"]))
        edge_control = (1.0 - line_art).clamp(0.0, 1.0) if float(line_art.max().item()) > 0.0 else torch.zeros_like(line_art)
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
            line_art,
            edge_control,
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
                io.Combo.Input("output_format", options=["pose_keypoint", "openpose_json", "body_25_json", "compact_json", "csv"], default="pose_keypoint", tooltip="Text representation to emit on formatted_json. The POSE_KEYPOINT output is always populated."),
            ],
            outputs=[
                io.String.Output("formatted_json", display_name="formatted_json"),
                POSE_KEYPOINT_IO.Output("pose_keypoint", display_name="pose_keypoint"),
                io.Int.Output("people_count", display_name="people_count"),
                io.Int.Output("width", display_name="width"),
                io.Int.Output("height", display_name="height"),
            ],
        )

    @staticmethod
    def _to_body_25_keypoints(person):
        coco = person.get("pose_keypoints_2d") or []
        feet = person.get("foot_keypoints_2d") or []
        def pt(arr, idx):
            off = idx * 3
            if off + 2 < len(arr) and float(arr[off + 2]) > 0:
                return [float(arr[off]), float(arr[off + 1]), float(arr[off + 2])]
            return [0.0, 0.0, 0.0]

        r_hip = pt(coco, 8)
        l_hip = pt(coco, 11)
        if r_hip[2] > 0 and l_hip[2] > 0:
            mid_hip = [0.5 * (r_hip[0] + l_hip[0]), 0.5 * (r_hip[1] + l_hip[1]), min(r_hip[2], l_hip[2])]
        else:
            mid_hip = [0.0, 0.0, 0.0]

        # BODY_25 order: 0..7 same as COCO, 8=MidHip, 9..14=RHip..LAnkle, 15..18=REye..LEar, 19..24=LBigToe..RHeel
        body25 = []
        for idx in range(8):
            body25.extend(pt(coco, idx))
        body25.extend(mid_hip)
        for idx in range(8, 18):
            body25.extend(pt(coco, idx))
        for f_idx in range(6):
            body25.extend(pt(feet, f_idx))
        return body25

    @classmethod
    def execute(cls, pose_keypoints_json, output_format="pose_keypoint") -> io.NodeOutput:
        frame = normalize_pose_frame(pose_keypoints_json)
        people_count = len(frame["people"])
        width = frame["canvas_width"]
        height = frame["canvas_height"]
        if output_format == "openpose_json":
            formatted = json.dumps(frame, ensure_ascii=False, indent=2)
        elif output_format == "body_25_json":
            b25_people = []
            for person in frame["people"]:
                entry = dict(person)
                entry["pose_keypoints_2d"] = cls._to_body_25_keypoints(person)
                b25_people.append(entry)
            b25_frame = {
                "version": "poser3d-openpose-body25/v1",
                "canvas_width": width,
                "canvas_height": height,
                "people": b25_people,
            }
            formatted = json.dumps(b25_frame, ensure_ascii=False, indent=2)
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
        total_source_pixels = 0
        total_output_pixels = 0
        for idx, frame in enumerate(pack["frames"]):
            passes = frame.get("passes") or {}
            b64 = passes.get(pass_name)
            if not isinstance(b64, str) or not b64.strip():
                frame_label = frame.get("id") or frame.get("label") or f"frame_{idx}"
                raise ValueError(f"Turntable frame '{frame_label}' is missing requested '{pass_name}' pass.")
            raw_b64 = re.sub(r"^data:image/.+;base64,", "", b64)
            with Image.open(BytesIO(base64.b64decode(raw_b64))) as img:
                src_w, src_h = img.size
                total_source_pixels += src_w * src_h
                if total_source_pixels > cls.MAX_TURNTABLE_PIXELS:
                    raise ValueError("Turntable batch exceeds decoded pixel budget.")
                out_w, out_h = target_size or (src_w, src_h)
                total_output_pixels += out_w * out_h
                if total_output_pixels > cls.MAX_TURNTABLE_PIXELS:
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


class Poser3DSequenceBatch(io.ComfyNode):
    MAX_SEQUENCE_PIXELS = 256_000_000

    @classmethod
    def _store(cls):
        from .sequence_store import default_sequence_store

        return default_sequence_store

    @classmethod
    def fingerprint_inputs(cls, pass_name="openpose", node_id="", sequence_id="", start_frame=0, max_frames=0):
        _, manifest = cls._store().resolve_session(node_id=node_id, sequence_id=sequence_id)
        rev = int(manifest.get("revision", 0)) if isinstance(manifest, dict) else 0
        seq_key = str(manifest.get("sequence_id", "")) if isinstance(manifest, dict) else str(sequence_id or "").strip()
        return (
            str(pass_name or "openpose"),
            str(node_id or "").strip(),
            seq_key,
            int(start_frame or 0),
            int(max_frames or 0),
            rev,
        )

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DSequenceBatch",
            display_name="3D Poser | Sequence Batch",
            category="3D/Pose/Control",
            description="Load an animated control-pass frame sequence exported from the 3D Poser Timeline as an [N, H, W, 3] IMAGE batch for video diffusion models.",
            search_aliases=["3D Poser", "video", "sequence", "animation", "openpose video", "depth video"],
            inputs=[
                io.Combo.Input(
                    "pass_name",
                    options=["openpose", "depth", "normal", "shaded_mesh", "line_art", "optical_flow"],
                    default="openpose",
                    tooltip="Control pass to load across the exported animation sequence.",
                ),
                io.String.Input(
                    "node_id",
                    default="",
                    tooltip="Optional 3D Poser node_id. Leave empty to use the most recent exported sequence.",
                ),
                io.String.Input(
                    "sequence_id",
                    default="",
                    tooltip="Optional explicit sequence_id from Export Sequence. Survives ComfyUI restarts.",
                ),
                io.Int.Input(
                    "start_frame",
                    default=0,
                    min=0,
                    max=2047,
                    tooltip="First frame index (0-based) to load from the sequence.",
                ),
                io.Int.Input(
                    "max_frames",
                    default=0,
                    min=0,
                    max=2048,
                    tooltip="Maximum number of frames to load (0 = load all remaining frames).",
                ),
            ],
            outputs=[
                io.Image.Output("images", display_name="images", tooltip="Batch of aligned [N, H, W, 3] sequence frames."),
                io.Int.Output("frame_count", display_name="frame_count", tooltip="Number of frames returned in the batch."),
                io.Float.Output("fps", display_name="fps", tooltip="Sequence frame rate from the timeline export."),
                io.Int.Output("width", display_name="width", tooltip="Frame width in pixels."),
                io.Int.Output("height", display_name="height", tooltip="Frame height in pixels."),
                io.String.Output("manifest_json", display_name="manifest_json", tooltip="JSON metadata describing the exported sequence."),
            ],
        )

    @classmethod
    def execute(cls, pass_name="openpose", node_id="", sequence_id="", start_frame=0, max_frames=0) -> io.NodeOutput:
        session_dir, manifest = cls._store().resolve_session(node_id=node_id, sequence_id=sequence_id)
        if not session_dir or not manifest:
            raise ValueError("No exported sequence is available. Export a sequence in the 3D Poser Video Timeline first.")

        pass_key = str(pass_name or "openpose").strip()
        pass_dir = session_dir / pass_key
        if not pass_dir.is_dir():
            avail = ", ".join(manifest.get("available_passes") or []) or "none"
            raise ValueError(f"Sequence '{manifest.get('sequence_id', '')}' has no '{pass_key}' frames (available: {avail}).")

        frame_files = sorted(pass_dir.glob("frame_*.png"))
        if not frame_files:
            raise ValueError(f"Sequence '{manifest.get('sequence_id', '')}' has empty '{pass_key}' pass.")

        start_idx = max(0, int(start_frame or 0))
        limit = max(0, int(max_frames or 0))
        selected = frame_files[start_idx:start_idx + limit] if limit > 0 else frame_files[start_idx:]
        if not selected:
            raise ValueError(f"start_frame={start_idx} produced 0 frames (sequence has {len(frame_files)} frames).")

        tensors = []
        target_size = None
        total_pixels = 0
        for fpath in selected:
            with Image.open(fpath) as img:
                rgb = img.convert("RGB")
                if target_size is None:
                    target_size = rgb.size
                elif rgb.size != target_size:
                    rgb = rgb.resize(target_size, Image.BILINEAR)
                w, h = rgb.size
                total_pixels += w * h
                if total_pixels > cls.MAX_SEQUENCE_PIXELS:
                    raise ValueError("Sequence batch exceeds decoded pixel budget.")
                arr = np.asarray(rgb, dtype=np.float32) / 255.0
                tensors.append(torch.from_numpy(arr))

        batch = torch.stack(tensors, dim=0)
        out_w, out_h = target_size
        fps = float(manifest.get("fps") or 24.0)
        out_manifest = json.dumps({
            "schema": manifest.get("schema", "poser3d-sequence-pack/v1"),
            "sequence_id": manifest.get("sequence_id", ""),
            "pass_name": pass_key,
            "frame_count": len(tensors),
            "start_frame": start_idx,
            "fps": fps,
            "width": out_w,
            "height": out_h,
            "mode": manifest.get("mode", "keyframes"),
            "available_passes": manifest.get("available_passes", []),
        }, ensure_ascii=False)
        return io.NodeOutput(batch, len(tensors), fps, out_w, out_h, out_manifest)


class Poser3DFramingMask(io.ComfyNode):
    """Derives padded subject and complementary background masks from control_pack.

    Keeps character/subject conditioning strictly inside the posed mannequin's
    footprint (with configurable headroom and side padding) while routing the
    surrounding margins to environment-only conditioning so diffusion models
    cannot expand a distant figure to fill the canvas.
    """

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DFramingMask",
            display_name="3D Poser | Framing Mask",
            category="3D/Pose/Control",
            description="Generate padded subject_mask and complementary background_mask from Poser3D control_pack for 1:1 canvas-position regional prompting.",
            search_aliases=["3D Poser", "framing mask", "regional mask", "subject mask", "background mask", "scale lock", "position lock"],
            inputs=[
                CONTROL_PACK_IO.Input("control_pack", tooltip="control_pack output from the 3D Poser node."),
                io.Combo.Input(
                    "mode",
                    options=["hybrid", "silhouette_padded", "bbox"],
                    default="hybrid",
                    tooltip="hybrid: rounded padded envelope unioned with dilated silhouette; bbox: soft rectangle; silhouette_padded: dilated silhouette only.",
                ),
                io.Float.Input(
                    "pad_fraction",
                    default=0.06,
                    min=0.0,
                    max=1.0,
                    step=0.01,
                    tooltip="Base proportional expansion around the subject bounding box.",
                ),
                io.Float.Input(
                    "top_headroom_fraction",
                    default=0.10,
                    min=0.0,
                    max=1.0,
                    step=0.01,
                    tooltip="Extra upward headroom above the head for horns, hair, crowns, or high hairpins.",
                ),
                io.Float.Input(
                    "side_expansion_fraction",
                    default=0.06,
                    min=0.0,
                    max=1.0,
                    step=0.01,
                    tooltip="Extra horizontal expansion for wide kimono sleeves, cloaks, or throne armrests.",
                ),
                io.Int.Input(
                    "feather_px",
                    default=32,
                    min=0,
                    max=256,
                    step=2,
                    tooltip="Soft edge feathering in pixels (core mannequin silhouette stays >= 0.98).",
                ),
            ],
            outputs=[
                io.Mask.Output("subject_mask", display_name="subject_mask (character prompt)"),
                io.Mask.Output("background_mask", display_name="background_mask (environment prompt)"),
                io.String.Output("bbox_json", display_name="bbox_json (margins & coords)"),
                io.Image.Output("preview_image", display_name="preview_image"),
            ],
        )

    @classmethod
    def execute(
        cls,
        control_pack,
        mode="hybrid",
        pad_fraction=0.06,
        top_headroom_fraction=0.10,
        side_expansion_fraction=0.06,
        feather_px=32,
    ) -> io.NodeOutput:
        if not isinstance(control_pack, dict) or "alpha_mask" not in control_pack:
            raise ValueError("Connect the control_pack output from the 3D Poser node.")

        alpha = control_pack["alpha_mask"]
        if not isinstance(alpha, torch.Tensor):
            raise ValueError("control_pack['alpha_mask'] must be a torch.Tensor.")
        alpha_2d = alpha[0] if alpha.ndim >= 3 else alpha
        if alpha_2d.ndim != 2:
            raise ValueError(f"Expected 2D/3D alpha_mask, got shape {tuple(alpha.shape)}")

        h, w = int(alpha_2d.shape[0]), int(alpha_2d.shape[1])
        device = alpha_2d.device
        fg = alpha_2d > 0.05
        nonzero = torch.nonzero(fg, as_tuple=False)

        if nonzero.numel() == 0:
            subj = torch.zeros((1, h, w), dtype=torch.float32, device=device)
            bg = torch.ones((1, h, w), dtype=torch.float32, device=device)
            preview = torch.full((1, h, w, 3), 0.07, dtype=torch.float32, device=device)
            info = json.dumps({"empty": True, "width": w, "height": h})
            return io.NodeOutput(subj, bg, info, preview)

        y0 = int(nonzero[:, 0].min().item())
        y1 = int(nonzero[:, 0].max().item())
        x0 = int(nonzero[:, 1].min().item())
        x1 = int(nonzero[:, 1].max().item())
        subj_w = x1 - x0 + 1
        subj_h = y1 - y0 + 1

        pad_f = max(0.0, float(pad_fraction))
        top_f = max(0.0, float(top_headroom_fraction))
        side_f = max(0.0, float(side_expansion_fraction))

        pad_x = int(round(subj_w * (pad_f + side_f)))
        pad_top = int(round(subj_h * (pad_f + top_f)))
        pad_bot = int(round(subj_h * (pad_f * 0.6)))
        if pad_f + side_f > 0.0:
            pad_x = max(8, pad_x)
        if pad_f + top_f > 0.0:
            pad_top = max(8, pad_top)
        if pad_f > 0.0:
            pad_bot = max(6, pad_bot)

        px0 = max(0, x0 - pad_x)
        px1 = min(w - 1, x1 + pad_x)
        py0 = max(0, y0 - pad_top)
        py1 = min(h - 1, y1 + pad_bot)

        hard = torch.zeros((h, w), dtype=torch.float32, device=device)
        if mode == "bbox":
            hard[py0:py1 + 1, px0:px1 + 1] = 1.0
        else:
            radius = max(1, int(round(max(subj_w, subj_h) * max(pad_f, 0.05) * 0.45)))
            k_dil = radius * 2 + 1
            fg_f = fg.float().unsqueeze(0).unsqueeze(0)
            dilated = F.max_pool2d(fg_f, kernel_size=k_dil, stride=1, padding=radius)[0, 0]
            if mode == "silhouette_padded":
                # Also shift-dilate upward for headroom
                up_px = max(0, int(round(subj_h * top_f * 0.65)))
                if up_px > 0 and up_px < h:
                    shifted = torch.zeros_like(dilated)
                    shifted[:h - up_px, :] = dilated[up_px:, :]
                    dilated = torch.maximum(dilated, shifted)
                hard = dilated
                hard[:py0, :] = 0.0
                hard[py1 + 1:, :] = 0.0
                hard[:, :px0] = 0.0
                hard[:, px1 + 1:] = 0.0
            else:
                # hybrid: smooth contour-hugging ellipse (p=2.2) inside padded bbox unioned with dilated silhouette
                yy = torch.arange(h, dtype=torch.float32, device=device).unsqueeze(1)
                xx = torch.arange(w, dtype=torch.float32, device=device).unsqueeze(0)
                cy = 0.5 * (py0 + py1)
                cx = 0.5 * (px0 + px1)
                ry = max(1.0, 0.5 * (py1 - py0 + 1))
                rx = max(1.0, 0.5 * (px1 - px0 + 1))
                norm_dist = ((xx - cx) / rx).abs().pow(2.2) + ((yy - cy) / ry).abs().pow(2.2)
                envelope = (norm_dist <= 1.0).float()
                hard = torch.maximum(envelope, dilated)

        subj_2d = hard
        fpx = max(0, int(feather_px))
        if fpx > 0:
            k = max(3, (fpx // 2) * 2 + 1)
            pad_k = k // 2
            blurred = subj_2d.unsqueeze(0).unsqueeze(0)
            for _ in range(3):
                blurred = F.avg_pool2d(blurred, kernel_size=k, stride=1, padding=pad_k)
            subj_2d = torch.maximum(blurred[0, 0], fg.float() * 0.99).clamp(0.0, 1.0)
        else:
            subj_2d = torch.maximum(subj_2d, fg.float()).clamp(0.0, 1.0)

        bg_2d = (1.0 - subj_2d).clamp(0.0, 1.0)

        # Build visual preview [1, H, W, 3]
        preview = torch.zeros((h, w, 3), dtype=torch.float32, device=device)
        preview[..., 0] = 0.07 + 0.72 * subj_2d
        preview[..., 1] = 0.07 + 0.42 * subj_2d
        preview[..., 2] = 0.09
        fg_f2 = fg.float()
        preview[..., 0] = preview[..., 0] * (1.0 - 0.65 * fg_f2) + 0.15 * fg_f2
        preview[..., 1] = preview[..., 1] * (1.0 - 0.65 * fg_f2) + 0.90 * fg_f2
        preview[..., 2] = preview[..., 2] * (1.0 - 0.65 * fg_f2) + 0.95 * fg_f2
        # 2px border on padded bbox
        border = 2
        preview[max(0, py0):min(h, py0 + border), px0:px1 + 1] = torch.tensor([1.0, 0.85, 0.25], device=device)
        preview[max(0, py1 - border + 1):min(h, py1 + 1), px0:px1 + 1] = torch.tensor([1.0, 0.85, 0.25], device=device)
        preview[py0:py1 + 1, max(0, px0):min(w, px0 + border)] = torch.tensor([1.0, 0.85, 0.25], device=device)
        preview[py0:py1 + 1, max(0, px1 - border + 1):min(w, px1 + 1)] = torch.tensor([1.0, 0.85, 0.25], device=device)

        bbox_info = json.dumps({
            "empty": False,
            "mode": mode,
            "width": w,
            "height": h,
            "subject_bbox": {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "width": subj_w, "height": subj_h},
            "padded_bbox": {"x0": px0, "y0": py0, "x1": px1, "y1": py1, "width": px1 - px0 + 1, "height": py1 - py0 + 1},
            "margins_pct": {
                "left": round(100.0 * x0 / w, 2),
                "right": round(100.0 * (w - 1 - x1) / w, 2),
                "top": round(100.0 * y0 / h, 2),
                "bottom": round(100.0 * (h - 1 - y1) / h, 2),
            },
        }, ensure_ascii=False)

        return io.NodeOutput(
            subj_2d.unsqueeze(0),
            bg_2d.unsqueeze(0),
            bbox_info,
            preview.unsqueeze(0).clamp(0.0, 1.0),
        )


class Poser3DFramingConditioning(io.ComfyNode):
    """Two-stage timestep-scheduled regional conditioning for 1:1 framing lock.

    Stage 1 (0.0 -> lock_end_percent): applies subject_mask/background_mask
    regional prompting plus optional unmasked global_bleed to lock figure scale
    and position while keeping lighting/color cohesive across the mask edge.
    Stage 2 (lock_end_percent -> 1.0): switches to unmasked global_cond so the
    final steps unify lighting, shadows, and crisp detail with zero mask seams.
    IMPORTANT: global_cond should be a unified full-scene wide-shot prompt
    describing both the subject at the target distance and the surrounding
    environment (not an empty-background-only prompt or tight close-up).
    """

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DFramingConditioning",
            display_name="3D Poser | Framing Lock Conditioning",
            category="3D/Pose/Control",
            description="Combine subject and background conditioning with early-step mask locking and late-step global unification to eliminate mask seams and distortion.",
            search_aliases=["3D Poser", "framing lock", "regional conditioning", "mask schedule", "seams"],
            inputs=[
                io.Conditioning.Input("subject_cond", tooltip="Character/subject prompt conditioning."),
                io.Conditioning.Input("background_cond", tooltip="Environment-only prompt conditioning for margins."),
                io.Mask.Input("subject_mask", tooltip="subject_mask from Poser3DFramingMask."),
                io.Mask.Input("background_mask", tooltip="background_mask from Poser3DFramingMask."),
                io.Float.Input(
                    "lock_end_percent",
                    default=0.45,
                    min=0.05,
                    max=1.0,
                    step=0.01,
                    tooltip="Fraction of early denoising steps during which regional masking locks layout/scale before switching to unmasked global_cond.",
                ),
                io.Float.Input(
                    "global_bleed",
                    default=0.20,
                    min=0.0,
                    max=1.0,
                    step=0.01,
                    tooltip="Unmasked global conditioning strength blended during the lock phase (0..lock_end_percent) so lighting/color matches across the mask edge.",
                ),
                io.Float.Input(
                    "subject_strength",
                    default=1.0,
                    min=0.0,
                    max=2.0,
                    step=0.05,
                    tooltip="Mask strength for subject_cond during the lock phase.",
                ),
                io.Float.Input(
                    "background_strength",
                    default=1.0,
                    min=0.0,
                    max=2.0,
                    step=0.05,
                    tooltip="Mask strength for background_cond during the lock phase.",
                ),
                io.Conditioning.Input(
                    "global_cond",
                    optional=True,
                    tooltip="Unified full-scene wide-shot prompt conditioning used for global_bleed and post-lock unification. Falls back to subject_cond when unconnected.",
                ),
                io.Conditioning.Input("region_2_cond", optional=True, tooltip="Optional extra region 2 conditioning (e.g. throne/furniture or 2nd character)."),
                io.Mask.Input("region_2_mask", optional=True, tooltip="Optional mask for region_2_cond."),
                io.Float.Input("region_2_strength", default=1.0, min=0.0, max=2.0, step=0.05, optional=True, tooltip="Mask strength for region_2_cond during lock phase."),
                io.Conditioning.Input("region_3_cond", optional=True, tooltip="Optional extra region 3 conditioning."),
                io.Mask.Input("region_3_mask", optional=True, tooltip="Optional mask for region_3_cond."),
                io.Float.Input("region_3_strength", default=1.0, min=0.0, max=2.0, step=0.05, optional=True, tooltip="Mask strength for region_3_cond during lock phase."),
            ],
            outputs=[
                io.Conditioning.Output("conditioning", display_name="conditioning"),
            ],
        )

    @staticmethod
    def _clone_with(cond, updates):
        out = []
        for tensor, meta in cond:
            new_meta = dict(meta) if isinstance(meta, dict) else {}
            new_meta.update(updates)
            out.append([tensor, new_meta])
        return out

    @classmethod
    def execute(
        cls,
        subject_cond,
        background_cond,
        subject_mask,
        background_mask,
        lock_end_percent=0.45,
        global_bleed=0.20,
        subject_strength=1.0,
        background_strength=1.0,
        global_cond=None,
        region_2_cond=None,
        region_2_mask=None,
        region_2_strength=1.0,
        region_3_cond=None,
        region_3_mask=None,
        region_3_strength=1.0,
    ) -> io.NodeOutput:
        s_mask = subject_mask.unsqueeze(0) if subject_mask.ndim < 3 else subject_mask
        b_mask = background_mask.unsqueeze(0) if background_mask.ndim < 3 else background_mask
        lock_end = float(max(0.05, min(1.0, lock_end_percent)))
        bleed = float(max(0.0, min(1.0, global_bleed)))
        s_str = float(max(0.0, subject_strength))
        b_str = float(max(0.0, background_strength))
        unified = global_cond if global_cond is not None else subject_cond

        extra_regions = []
        extra_masks = []
        for r_cond, r_mask, r_str in (
            (region_2_cond, region_2_mask, region_2_strength),
            (region_3_cond, region_3_mask, region_3_strength),
        ):
            r_str_val = float(max(0.0, r_str))
            if r_cond is not None and r_mask is not None and r_str_val > 0.0:
                rm = r_mask.unsqueeze(0) if r_mask.ndim < 3 else r_mask
                extra_regions.append((r_cond, rm, r_str_val))
                extra_masks.append(rm)

        def _carve_masks(target_mask, masks_to_carve):
            if not masks_to_carve:
                return target_mask
            union = None
            for rm in masks_to_carve:
                rm_resized = rm
                if rm_resized.shape[-2:] != target_mask.shape[-2:]:
                    rm_resized = F.interpolate(
                        rm_resized.unsqueeze(1).float(),
                        size=target_mask.shape[-2:],
                        mode="bilinear",
                        align_corners=False,
                    ).squeeze(1)
                rm_resized = rm_resized.to(device=target_mask.device, dtype=target_mask.dtype)
                union = rm_resized if union is None else torch.maximum(union, rm_resized)
            return (target_mask - union.clamp(0.0, 1.0)).clamp(0.0, 1.0)

        s_mask = _carve_masks(s_mask, extra_masks)
        b_mask = _carve_masks(b_mask, extra_masks)

        out_cond = []
        out_cond.extend(
            cls._clone_with(
                subject_cond,
                {
                    "mask": s_mask,
                    "set_area_to_bounds": False,
                    "mask_strength": s_str,
                    "start_percent": 0.0,
                    "end_percent": lock_end,
                },
            )
        )
        out_cond.extend(
            cls._clone_with(
                background_cond,
                {
                    "mask": b_mask,
                    "set_area_to_bounds": False,
                    "mask_strength": b_str,
                    "start_percent": 0.0,
                    "end_percent": lock_end,
                },
            )
        )
        for r_cond, rm, r_str in extra_regions:
            out_cond.extend(
                cls._clone_with(
                    r_cond,
                    {
                        "mask": rm,
                        "set_area_to_bounds": False,
                        "mask_strength": float(max(0.0, r_str)),
                        "start_percent": 0.0,
                        "end_percent": lock_end,
                    },
                )
            )
        if bleed > 0.0:
            out_cond.extend(
                cls._clone_with(
                    unified,
                    {
                        "strength": bleed,
                        "start_percent": 0.0,
                        "end_percent": lock_end,
                    },
                )
            )
        if lock_end < 1.0:
            out_cond.extend(
                cls._clone_with(
                    unified,
                    {
                        "strength": 1.0,
                        "start_percent": lock_end,
                        "end_percent": 1.0,
                    },
                )
            )

        return io.NodeOutput(out_cond)


class Poser3DSubjectCrop(io.ComfyNode):
    """Crops and upscales the distant subject region from Pass 1 for high-res detail refine."""

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DSubjectCrop",
            display_name="3D Poser | Subject Detail Crop",
            category="3D/Pose/Control",
            description="Crop the subject_bbox region from a generated image and upscale it (multiple of 16) for a crisp Pass-2 detail refine.",
            search_aliases=["3D Poser", "subject crop", "detail pass", "highres fix", "refine"],
            inputs=[
                io.Image.Input("image", tooltip="Pass-1 generated IMAGE [B,H,W,C]."),
                io.String.Input("bbox_json", multiline=True, force_input=True, tooltip="bbox_json output from Poser3DFramingMask."),
                io.Mask.Input("subject_mask", tooltip="subject_mask output from Poser3DFramingMask."),
                io.Int.Input("target_size", default=768, min=512, max=2048, step=64, tooltip="Target short-side resolution (rounded to multiple of 16) for the Pass-2 refine."),
                io.Float.Input("context_pad_fraction", default=0.15, min=0.0, max=0.5, step=0.01, tooltip="Extra context margin around padded_bbox so throne/horns are never clipped."),
                io.Image.Input("control_image", optional=True, tooltip="Optional aligned control image (e.g. OpenPose or Depth) to crop identically."),
            ],
            outputs=[
                io.Image.Output("cropped_image", display_name="cropped_image"),
                io.Mask.Output("cropped_mask", display_name="cropped_mask"),
                io.Image.Output("cropped_control", display_name="cropped_control"),
                io.String.Output("crop_info_json", display_name="crop_info_json"),
            ],
        )

    @classmethod
    def execute(
        cls,
        image,
        bbox_json,
        subject_mask,
        target_size=768,
        context_pad_fraction=0.15,
        control_image=None,
    ) -> io.NodeOutput:
        if not isinstance(image, torch.Tensor) or image.ndim != 4:
            raise ValueError("image must be an IMAGE tensor with shape [B,H,W,C]")
        b, h, w, c = image.shape
        device = image.device

        info = {}
        if isinstance(bbox_json, str) and bbox_json.strip():
            try:
                info = json.loads(bbox_json)
            except json.JSONDecodeError:
                info = {}

        s_mask = subject_mask.unsqueeze(0) if subject_mask.ndim < 3 else subject_mask
        if s_mask.shape[1] != h or s_mask.shape[2] != w:
            s_mask = F.interpolate(s_mask.unsqueeze(1).float(), size=(h, w), mode="bilinear", align_corners=False)[:, 0]

        bbox = info.get("padded_bbox") or info.get("subject_bbox")
        if info.get("empty") or not isinstance(bbox, dict):
            crop_info = json.dumps({
                "empty": True, "orig_w": w, "orig_h": h,
                "x0": 0, "y0": 0, "x1": w, "y1": h,
                "crop_w": w, "crop_h": h, "refine_w": w, "refine_h": h,
            })
            ctrl_out = control_image if control_image is not None else torch.zeros_like(image)
            return io.NodeOutput(image, s_mask.clamp(0.0, 1.0), ctrl_out, crop_info)

        bx0 = int(bbox.get("x0", 0))
        by0 = int(bbox.get("y0", 0))
        bx1 = int(bbox.get("x1", w - 1))
        by1 = int(bbox.get("y1", h - 1))
        bw = max(1, bx1 - bx0 + 1)
        bh = max(1, by1 - by0 + 1)

        ctx = max(0.0, float(context_pad_fraction))
        px = int(round(bw * ctx))
        py = int(round(bh * ctx))
        cx0 = max(0, bx0 - px)
        cy0 = max(0, by0 - py)
        cx1 = min(w, bx1 + 1 + px)
        cy1 = min(h, by1 + 1 + py)
        cw = max(16, cx1 - cx0)
        ch = max(16, cy1 - cy0)

        scale = float(max(512, int(target_size))) / float(min(cw, ch))
        rw = max(512, int(round((cw * scale) / 16.0)) * 16)
        rh = max(512, int(round((ch * scale) / 16.0)) * 16)

        crop_img = image[:, cy0:cy1, cx0:cx1, :3].movedim(-1, 1)
        up_img = F.interpolate(crop_img, size=(rh, rw), mode="bicubic", align_corners=False).clamp(0.0, 1.0).movedim(1, -1)

        crop_m = s_mask[:, cy0:cy1, cx0:cx1].unsqueeze(1).float()
        up_m = F.interpolate(crop_m, size=(rh, rw), mode="bilinear", align_corners=False)[:, 0].clamp(0.0, 1.0)

        if control_image is not None and isinstance(control_image, torch.Tensor) and control_image.ndim == 4:
            ctrl_src = control_image
            if ctrl_src.shape[1] != h or ctrl_src.shape[2] != w:
                ctrl_src = F.interpolate(ctrl_src[..., :3].movedim(-1, 1), size=(h, w), mode="bilinear", align_corners=False).movedim(1, -1)
            crop_ctrl = ctrl_src[:, cy0:cy1, cx0:cx1, :3].movedim(-1, 1)
            up_ctrl = F.interpolate(crop_ctrl, size=(rh, rw), mode="bilinear", align_corners=False).clamp(0.0, 1.0).movedim(1, -1)
        else:
            up_ctrl = torch.zeros((b, rh, rw, 3), dtype=image.dtype, device=device)

        crop_info = json.dumps({
            "empty": False,
            "orig_w": w, "orig_h": h,
            "x0": cx0, "y0": cy0, "x1": cx1, "y1": cy1,
            "crop_w": cw, "crop_h": ch,
            "refine_w": rw, "refine_h": rh,
        })
        return io.NodeOutput(up_img, up_m, up_ctrl, crop_info)


class Poser3DSubjectComposite(io.ComfyNode):
    """Seamlessly composites a Pass-2 refined subject crop back onto the Pass-1 image."""

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DSubjectComposite",
            display_name="3D Poser | Subject Detail Composite",
            category="3D/Pose/Control",
            description="Downscale and seamlessly feather-blend a refined subject crop back onto the Pass-1 base image with zero border seams.",
            search_aliases=["3D Poser", "subject composite", "detail pass", "feather blend"],
            inputs=[
                io.Image.Input("base_image", tooltip="Pass-1 full-scene IMAGE."),
                io.Image.Input("refined_crop", tooltip="Pass-2 refined cropped IMAGE."),
                io.String.Input("crop_info_json", multiline=True, force_input=True, tooltip="crop_info_json output from Poser3DSubjectCrop."),
                io.Int.Input("feather_px", default=24, min=0, max=128, step=2, tooltip="Smooth inward border feathering in pixels (border is strictly 0.0)."),
                io.Mask.Input("blend_mask", optional=True, tooltip="Optional mask (in crop or full-image space) to further restrict blending."),
            ],
            outputs=[
                io.Image.Output("image", display_name="image"),
                io.Mask.Output("composite_mask", display_name="composite_mask"),
            ],
        )

    @classmethod
    def execute(cls, base_image, refined_crop, crop_info_json, feather_px=24, blend_mask=None) -> io.NodeOutput:
        if not isinstance(base_image, torch.Tensor) or base_image.ndim != 4:
            raise ValueError("base_image must be an IMAGE tensor with shape [B,H,W,C]")
        if not isinstance(refined_crop, torch.Tensor) or refined_crop.ndim != 4:
            raise ValueError("refined_crop must be an IMAGE tensor with shape [B,H,W,C]")

        b, h, w, _ = base_image.shape
        device = base_image.device
        info = parse_json_object(crop_info_json, "crop_info_json")

        if info.get("empty"):
            return io.NodeOutput(base_image, torch.zeros((b, h, w), dtype=torch.float32, device=device))

        cx0 = max(0, int(info["x0"]))
        cy0 = max(0, int(info["y0"]))
        cx1 = min(w, int(info["x1"]))
        cy1 = min(h, int(info["y1"]))
        cw = max(1, cx1 - cx0)
        ch = max(1, cy1 - cy0)

        down = F.interpolate(
            refined_crop[..., :3].movedim(-1, 1),
            size=(ch, cw),
            mode="bicubic",
            align_corners=False,
        ).clamp(0.0, 1.0).movedim(1, -1)

        # Build smooth zero-at-border feather mask in [ch, cw]
        fpx = max(2, int(feather_px))
        yy = torch.arange(ch, dtype=torch.float32, device=device).unsqueeze(1)
        xx = torch.arange(cw, dtype=torch.float32, device=device).unsqueeze(0)
        dist_edge = torch.minimum(
            torch.minimum(xx, (cw - 1) - xx),
            torch.minimum(yy, (ch - 1) - yy),
        )
        t = (dist_edge / float(fpx)).clamp(0.0, 1.0)
        # Smoothstep; strictly 0.0 on the 1px outer border
        alpha_2d = t * t * (3.0 - 2.0 * t)
        alpha_2d[0, :] = 0.0
        alpha_2d[-1, :] = 0.0
        alpha_2d[:, 0] = 0.0
        alpha_2d[:, -1] = 0.0

        if blend_mask is not None and isinstance(blend_mask, torch.Tensor):
            bm = blend_mask.unsqueeze(0) if blend_mask.ndim < 3 else blend_mask
            bm_crop = F.interpolate(bm[:1].unsqueeze(1).float(), size=(ch, cw), mode="bilinear", align_corners=False)[0, 0].clamp(0.0, 1.0)
            alpha_2d = alpha_2d * bm_crop

        alpha_4d = alpha_2d.unsqueeze(0).unsqueeze(-1)
        out_img = base_image[..., :3].clone()
        out_img[:, cy0:cy1, cx0:cx1, :] = down * alpha_4d + out_img[:, cy0:cy1, cx0:cx1, :] * (1.0 - alpha_4d)

        full_mask = torch.zeros((b, h, w), dtype=torch.float32, device=device)
        full_mask[:, cy0:cy1, cx0:cx1] = alpha_2d.unsqueeze(0)
        return io.NodeOutput(out_img.clamp(0.0, 1.0), full_mask)


ADE20K_PALETTE = {
    "wall": (120 / 255.0, 120 / 255.0, 120 / 255.0),
    "floor": (80 / 255.0, 50 / 255.0, 50 / 255.0),
    "person": (150 / 255.0, 5 / 255.0, 61 / 255.0),
    "chair": (204 / 255.0, 70 / 255.0, 3 / 255.0),
    "table": (255 / 255.0, 6 / 255.0, 82 / 255.0),
    "sofa": (11 / 255.0, 102 / 255.0, 255 / 255.0),
    "bed": (204 / 255.0, 5 / 255.0, 255 / 255.0),
    "lamp": (224 / 255.0, 255 / 255.0, 8 / 255.0),
    "prop": (224 / 255.0, 5 / 255.0, 255 / 255.0),
}


def _gaussian_blur_bchw(tensor: torch.Tensor, sigma: float) -> torch.Tensor:
    """Separable 2D Gaussian blur for [B, C, H, W] float tensors without external deps."""
    s = float(sigma)
    if s <= 0.05:
        return tensor
    radius = max(1, min(24, int(round(s * 2.5))))
    coords = torch.arange(-radius, radius + 1, dtype=tensor.dtype, device=tensor.device)
    kernel_1d = torch.exp(-0.5 * (coords / s) ** 2)
    kernel_1d = kernel_1d / kernel_1d.sum().clamp_min(1e-8)
    c = tensor.shape[1]
    k_h = kernel_1d.view(1, 1, 1, -1).expand(c, 1, 1, -1).contiguous()
    k_v = kernel_1d.view(1, 1, -1, 1).expand(c, 1, -1, 1).contiguous()
    x = F.pad(tensor, (radius, radius, 0, 0), mode="replicate")
    x = F.conv2d(x, k_h, groups=c)
    x = F.pad(x, (0, 0, radius, radius), mode="replicate")
    return F.conv2d(x, k_v, groups=c)


def _ade20k_category_for_object(obj: dict, person_object_ids: set[str] | None = None) -> str:
    if not isinstance(obj, dict):
        return "prop"
    if obj.get("character_index") is not None or obj.get("is_character") is True:
        return "person"
    if person_object_ids:
        oid = obj.get("object_id") or obj.get("id")
        if oid is not None and str(oid) in person_object_ids:
            return "person"
    text = " ".join(
        str(obj.get(k) or "")
        for k in ("semantic_tag", "name", "role", "primitive_type")
    ).lower()
    if "character" in text or "mannequin" in text or "human" in text:
        return "person"
    if any(w in text for w in ("sofa", "couch", "loveseat", "bench")):
        return "sofa"
    if any(w in text for w in ("chair", "armchair", "stool", "throne", "seating")):
        return "chair"
    if any(w in text for w in ("table", "desk", "counter")):
        return "table"
    if any(w in text for w in ("bed", "mattress")):
        return "bed"
    if any(w in text for w in ("lamp", "light", "lantern", "sconce")):
        return "lamp"
    if any(w in text for w in ("wall", "partition")):
        return "wall"
    if any(w in text for w in ("floor", "ground", "rug", "carpet")):
        return "floor"
    return "prop"


class Poser3DControlPreprocessor(io.ComfyNode):
    """Zero-ML, 3D-geometry-exact control shaper for Poser3D control_pack batches."""

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="Poser3DControlPreprocessor",
            display_name="3D Poser | Control Preprocessor",
            category="3D/Pose/Control",
            description="Shape Poser3D control passes into 3D-aware SoftEdge/HED (crisp character + soft prop), foreground/inverted depth, OpenGL/DirectX normals, ADE20K semantic segmentation, AO shading, and optional BODY_25 feet without external ML preprocessors.",
            search_aliases=["3D Poser", "SoftEdge", "HED", "depth", "normal", "ADE20K", "BODY_25", "preprocessor"],
            inputs=[
                CONTROL_PACK_IO.Input("control_pack", tooltip="control_pack output from the 3D Poser node."),
                io.Float.Input("character_edge_softness", default=0.5, min=0.0, max=12.0, step=0.1, tooltip="Gaussian softness on character edges (0.0-0.5 = crisp Canny-like)."),
                io.Float.Input("prop_edge_softness", default=2.5, min=0.0, max=16.0, step=0.1, tooltip="Gaussian softness on non-character furniture/props (softens boxy placeholder props into natural HED guides)."),
                io.Float.Input("prop_edge_weight", default=0.70, min=0.0, max=1.5, step=0.05, tooltip="Strength multiplier on non-character prop edges (0.0 = character edges only)."),
                io.Float.Input("edge_gain", default=1.15, min=0.2, max=3.0, step=0.05, tooltip="Contrast multiplier on white-on-black SoftEdge output."),
                io.Combo.Input("depth_mode", options=["full_scene", "foreground_only", "full_scene_inverted", "foreground_only_inverted"], default="full_scene", tooltip="Switch between full-scene floor depth and foreground-only normalized depth, or invert polarity."),
                io.Float.Input("depth_gamma", default=1.0, min=0.3, max=3.0, step=0.05, tooltip="Mid-tone depth curve inside valid depth pixels."),
                io.Combo.Input("normal_convention", options=["opengl_y_up", "directx_y_down"], default="opengl_y_up", tooltip="Normal map green-channel convention (DirectX flips Y inside foreground mask)."),
                io.Combo.Input("seg_background", options=["wall_and_floor", "black"], default="wall_and_floor", tooltip="Background fill for semantic_seg_image (ADE20K wall/floor vs pure black)."),
                io.Boolean.Input("openpose_feet", default=False, label_on="BODY_25 feet on", label_off="COCO-18 default", tooltip="Overlay 3D heel/toe foot vectors onto shaped_openpose_image when foot_keypoints_2d is present."),
            ],
            outputs=[
                io.Image.Output("soft_edge_image", display_name="soft_edge_image (HED/SoftEdge 3D-shaped)"),
                io.Image.Output("shaped_depth_image", display_name="shaped_depth_image"),
                io.Image.Output("shaped_normal_image", display_name="shaped_normal_image"),
                io.Image.Output("semantic_seg_image", display_name="semantic_seg_image (ADE20K)"),
                io.Image.Output("shading_ao_image", display_name="shading_ao_image (relight/tile)"),
                io.Image.Output("shaped_openpose_image", display_name="shaped_openpose_image"),
                io.Image.Output("lighting_shadow_image", display_name="lighting_shadow_image (scene lights + cast shadows)"),
            ],
        )

    @classmethod
    def execute(
        cls,
        control_pack,
        character_edge_softness=0.5,
        prop_edge_softness=2.5,
        prop_edge_weight=0.70,
        edge_gain=1.15,
        depth_mode="full_scene",
        depth_gamma=1.0,
        normal_convention="opengl_y_up",
        seg_background="wall_and_floor",
        openpose_feet=False,
    ) -> io.NodeOutput:
        if not isinstance(control_pack, dict) or not isinstance(control_pack.get("manifest"), dict):
            raise ValueError("Connect the control_pack output from the 3D Poser node")

        manifest = control_pack["manifest"]
        objects = control_objects(manifest)
        depth = control_pack["depth"].float()
        normal = control_pack["normal"].float()
        shaded = control_pack["shaded_mesh"].float()
        openpose = control_pack["openpose"].float()
        line_art = control_pack.get("line_art")
        if not isinstance(line_art, torch.Tensor):
            line_art = torch.zeros_like(normal)
        else:
            line_art = line_art.float()

        b, h, w, _ = depth.shape
        device = depth.device

        alpha = control_pack.get("alpha_mask")
        if isinstance(alpha, torch.Tensor):
            alpha_b1hw = (alpha.unsqueeze(0) if alpha.ndim < 3 else alpha)[:, :1] if alpha.ndim == 4 else alpha.unsqueeze(1)
            if alpha_b1hw.shape[0] == 1 and b > 1:
                alpha_b1hw = alpha_b1hw.expand(b, -1, -1, -1)
            alpha_b1hw = alpha_b1hw.to(device=device, dtype=torch.float32).clamp(0.0, 1.0)
        else:
            alpha_b1hw = (normal.sum(dim=-1) > 0.01).float().unsqueeze(1)

        keypoints = control_pack.get("keypoints") if isinstance(control_pack.get("keypoints"), dict) else {}
        people_list = keypoints.get("people") if isinstance(keypoints.get("people"), list) else []
        person_object_ids = {
            str(p.get("object_id"))
            for p in people_list
            if isinstance(p, dict) and p.get("object_id") is not None
        }

        obj_masks = control_pack.get("object_masks")
        char_mask_1hw = torch.zeros((1, 1, h, w), dtype=torch.float32, device=device)
        visible_prop_hw = torch.zeros((h, w), dtype=torch.bool, device=device)
        if isinstance(obj_masks, torch.Tensor) and obj_masks.ndim == 3 and obj_masks.shape[0] > 0:
            for idx in range(obj_masks.shape[0]):
                obj_meta = objects[idx] if idx < len(objects) else {}
                if _ade20k_category_for_object(obj_meta, person_object_ids) == "person":
                    char_mask_1hw = torch.maximum(char_mask_1hw, obj_masks[idx:idx + 1].unsqueeze(1).to(device=device, dtype=torch.float32))
                else:
                    visible_prop_hw |= (obj_masks[idx].to(device=device) > 0.5)
        elif any(_ade20k_category_for_object(o, person_object_ids) == "person" for o in objects):
            char_mask_1hw = alpha_b1hw[:1]
        else:
            visible_prop_hw = alpha_b1hw[0, 0] > 0.5

        char_b1hw = char_mask_1hw.expand(b, -1, -1, -1)
        dilated_char = F.max_pool2d(char_b1hw, kernel_size=5, stride=1, padding=2)
        dilated_alpha = F.max_pool2d(alpha_b1hw, kernel_size=5, stride=1, padding=2)
        prop_only_b1hw = (dilated_alpha - dilated_char).clamp(0.0, 1.0)

        # 1. SoftEdge / HED (white-on-black, per-category character vs prop softness)
        has_line_art = bool((line_art.max() > 0.0).item())
        if has_line_art:
            edges_bchw = (1.0 - line_art[..., :3]).clamp(0.0, 1.0).movedim(-1, 1)
            char_edges = _gaussian_blur_bchw(edges_bchw * dilated_char, float(character_edge_softness))
            prop_edges = _gaussian_blur_bchw(edges_bchw * prop_only_b1hw, float(prop_edge_softness)) * float(max(0.0, prop_edge_weight))
            soft_edge = (torch.maximum(char_edges, prop_edges) * float(max(0.0, edge_gain))).clamp(0.0, 1.0).movedim(1, -1)
        else:
            soft_edge = torch.zeros((b, h, w, 3), dtype=torch.float32, device=device)

        # 2. Shaped Depth
        shaped_depth = depth[..., :3].clone()
        fg_only = str(depth_mode).startswith("foreground_only")
        inverted = str(depth_mode).endswith("_inverted")
        if fg_only:
            fg_bool = alpha_b1hw.squeeze(1) > 0.5
            for bi in range(b):
                mask_i = fg_bool[bi]
                if mask_i.any():
                    vals = shaped_depth[bi, mask_i]
                    d_min = vals.min()
                    d_max = vals.max()
                    span = (d_max - d_min).clamp_min(1e-5)
                    normed = 0.30 + 0.66 * ((shaped_depth[bi] - d_min) / span).clamp(0.0, 1.0)
                    shaped_depth[bi] = torch.where(mask_i.unsqueeze(-1), normed, torch.zeros_like(shaped_depth[bi]))
                else:
                    shaped_depth[bi].zero_()
        valid_depth = (shaped_depth.mean(dim=-1, keepdim=True) > 0.012)
        gamma = float(max(0.1, depth_gamma))
        if abs(gamma - 1.0) > 1e-4:
            shaped_depth = torch.where(valid_depth, shaped_depth.clamp_min(1e-6).pow(gamma), shaped_depth)
        if inverted:
            if fg_only:
                shaped_depth = torch.where(valid_depth, (1.0 - shaped_depth).clamp(0.0, 1.0), torch.zeros_like(shaped_depth))
            else:
                shaped_depth = (1.0 - shaped_depth).clamp(0.0, 1.0)

        # 3. Shaped Normal (OpenGL +Y vs DirectX -Y)
        shaped_normal = normal[..., :3].clone()
        if normal_convention == "directx_y_down":
            fg_norm = (alpha_b1hw.squeeze(1) > 0.5) | (shaped_normal.sum(dim=-1) > 0.01)
            flipped_g = (1.0 - shaped_normal[..., 1]).clamp(0.0, 1.0)
            shaped_normal[..., 1] = torch.where(fg_norm, flipped_g, shaped_normal[..., 1])

        # 4. Deterministic ADE20K Semantic Segmentation
        seg = torch.zeros((b, h, w, 3), dtype=torch.float32, device=device)
        if seg_background == "wall_and_floor":
            wall_col = torch.tensor(ADE20K_PALETTE["wall"], dtype=torch.float32, device=device).view(1, 1, 1, 3)
            floor_col = torch.tensor(ADE20K_PALETTE["floor"], dtype=torch.float32, device=device).view(1, 1, 1, 3)
            seg[:] = wall_col
            floor_mask = (alpha_b1hw.squeeze(1) < 0.5) & (depth[..., :3].mean(dim=-1) > 0.015)
            seg = torch.where(floor_mask.unsqueeze(-1), floor_col, seg)
        if isinstance(obj_masks, torch.Tensor) and obj_masks.ndim == 3 and obj_masks.shape[0] > 0:
            # Paint farthest objects first so closer objects always layer on top
            order = list(range(obj_masks.shape[0]))
            def _near_depth(idx):
                if idx < len(objects) and isinstance(objects[idx], dict):
                    near = ((objects[idx].get("spatial") or {}).get("depth_range") or {}).get("near")
                    if isinstance(near, (int, float)):
                        return float(near)
                return 0.0
            order.sort(key=_near_depth, reverse=True)
            for idx in order:
                obj_meta = objects[idx] if idx < len(objects) else {}
                cat = _ade20k_category_for_object(obj_meta, person_object_ids)
                col = torch.tensor(ADE20K_PALETTE[cat], dtype=torch.float32, device=device).view(1, 1, 1, 3)
                m = (obj_masks[idx].to(device=device) > 0.5).unsqueeze(0).unsqueeze(-1)
                seg = torch.where(m, col, seg)

        # 5. Shading / AO Pass
        lum = (0.2126 * shaded[..., 0] + 0.7152 * shaded[..., 1] + 0.0722 * shaded[..., 2]).clamp(0.0, 1.0)
        shading_ao = lum.unsqueeze(-1).expand(-1, -1, -1, 3).contiguous()

        # 6. Shaped OpenPose (with optional BODY_25 foot vectors)
        shaped_openpose = openpose[..., :3].clone()
        if openpose_feet:
            keypoints = control_pack.get("keypoints")
            people = keypoints.get("people", []) if isinstance(keypoints, dict) else []
            has_feet = any(isinstance(p, dict) and isinstance(p.get("foot_keypoints_2d"), list) and len(p["foot_keypoints_2d"]) >= 18 for p in people)
            if has_feet:
                arr = (shaped_openpose[0].detach().cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
                pil_img = Image.fromarray(arr)
                draw = ImageDraw.Draw(pil_img)
                limb_r = max(1, int(round(3 * min(w, h) / 512.0)))
                for p in people:
                    if not isinstance(p, dict):
                        continue
                    pose = p.get("pose_keypoints_2d") or []
                    feet = p.get("foot_keypoints_2d") or []
                    if len(pose) < 42 or len(feet) < 18:
                        continue
                    def _pt(src, idx):
                        o = idx * 3
                        if o + 2 < len(src) and float(src[o + 2]) >= 1.0:
                            return (float(src[o]), float(src[o + 1]))
                        return None
                    l_ank = _pt(pose, 13)
                    r_ank = _pt(pose, 10)
                    l_btoe, l_stoe, l_heel = _pt(feet, 0), _pt(feet, 1), _pt(feet, 2)
                    r_btoe, r_stoe, r_heel = _pt(feet, 3), _pt(feet, 4), _pt(feet, 5)
                    for ank, pts, col in (
                        (l_ank, (l_btoe, l_stoe, l_heel), (0, 120, 255)),
                        (r_ank, (r_btoe, r_stoe, r_heel), (0, 220, 170)),
                    ):
                        for fp in pts:
                            if fp is not None:
                                if ank is not None:
                                    draw.line((ank[0], ank[1], fp[0], fp[1]), fill=col, width=limb_r)
                                draw.ellipse((fp[0] - limb_r, fp[1] - limb_r, fp[0] + limb_r, fp[1] + limb_r), fill=col)
                foot_tensor = torch.from_numpy(np.array(pil_img).astype(np.float32) / 255.0).to(device=device)
                # Clip any foot pixels covered by Z-buffered foreground non-character props
                if visible_prop_hw.any():
                    foot_tensor = torch.where(visible_prop_hw.unsqueeze(-1), shaped_openpose[0], foot_tensor)
                shaped_openpose = foot_tensor.unsqueeze(0).expand(b, -1, -1, -1).contiguous()

        # 7. Studio Lighting & Cast Shadows (falls back to shading_ao if absent)
        ls = control_pack.get("lighting_shadow")
        has_ls = control_pack.get("has_lighting_shadow")
        if isinstance(ls, torch.Tensor) and (has_ls is True or (has_ls is None and float(ls.max().item()) > 0.0)):
            lighting_shadow = ls[..., :3].float().clamp(0.0, 1.0)
            if lighting_shadow.shape[0] == 1 and b > 1:
                lighting_shadow = lighting_shadow.expand(b, -1, -1, -1).contiguous()
        else:
            lighting_shadow = shading_ao

        return io.NodeOutput(
            soft_edge,
            shaped_depth.clamp(0.0, 1.0),
            shaped_normal.clamp(0.0, 1.0),
            seg.clamp(0.0, 1.0),
            shading_ao,
            shaped_openpose.clamp(0.0, 1.0),
            lighting_shadow.clamp(0.0, 1.0),
        )


