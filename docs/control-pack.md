# 3D Poser Control Pack

3D Poser's control pack turns the exact 3D scene into aligned 2D conditioning planes for modern ComfyUI diffusion workflows. The diffusion model still consumes images, masks, and structured keypoints; it does not receive the GLB or a native 3D tensor.

## What is generated

Every auto-sync, **Send to node**, or **Send + Run** captures these passes from the same camera and scene state:

| Pass | Output | Use |
|---|---|---|
| Composed beauty render | `pose_image` | Reference, img2img, visual preview |
| Shaded object/body render | `shaded_mesh_image` | Direct 3D-body pose adapters that expect shaded mesh input |
| OpenPose-style skeleton | `openpose_image` | OpenPose/DWPose-family ControlNets |
| Linear camera depth | `depth_image` | Depth ControlNets; near is white, far is black |
| Camera-space normals | `normal_image` | Normal ControlNets and geometric refinement |
| Edge/crease line art | `line_art_image` | Line-art or edge-aware control adapters; white background with dark aligned geometry contours |
| White-on-black edge control | `edge_control_image` | Horizon-free white-on-black edge control (inverted `line_art_image`) for Canny/HED/ControlNet-Union models |
| Exact label raster | internal only | Backend mask generation; labels are stable integers |
| Instance color visualization | `color_id_image` | Human-readable object separation and color-ID/region workflows |
| Object masks | `object_masks` | MASK batch in documented object order |
| Combined silhouette | `alpha_mask` | Foreground masking and compositing |
| Projected keypoints | `pose_keypoints_json` | OpenPose-compatible structured data, including hands when the rig provides finger bones |
| Control manifest | `control_pack_json` | Dimensions, object order, labels, depth range, pass list, recommended use |

The helpers, grid, floor, and background plate are excluded from control passes so the planes describe the posed objects rather than editor chrome.

## Correct wiring patterns

### Universal baseline: OpenPose + depth

Use `openpose_image` and `depth_image` in two separate ControlNet branches. This is the recommended starting point for SD1.5, SDXL, and Flux-family workflows because pose supplies articulation while depth supplies camera-space volume, occlusion, and scale.

Suggested starting behavior:

1. Keep the two control strengths independent and workflow-exposed.
2. Start with equal moderate strength, then reduce depth if the result becomes stiff or over-dark.
3. Use Advanced ControlNet scheduling when pose should matter early but not freeze final texture/detail.
4. Do not reuse one control image for every model family without checking that model's expected control type.

### Difficult occlusion or perspective

Add `normal_image` as a third control only when OpenPose + depth loses twisting, overlap, or foreshortening. Use `line_art_image` only for line-art/edge-aware adapters or when an extra silhouette cue is deliberately needed. More simultaneous controls are not automatically better; overconstraining can reduce identity, clothing, and style freedom.

### Direct mesh and layout adapters

Use `shaded_mesh_image` only for adapters explicitly trained on shaded 3D body or mesh input. For the toyxyz/Anima 3D-pose adapters (`anima_3dpose_6200`, `anima_3dpose_outline_7000`), this is the correct input: a bright shaded body mesh on black. It is not interchangeable with OpenPose, depth, normals, or the separate Anima regional color-layout adapters.

### Multi-object scenes and regional prompting

The editor's **Characters** selector creates up to four independent built-in mannequins on one canvas. Every rigged character is captured as a separate OpenPose person in the same combined control image and as a separate object mask. Built-in people and label objects carry stable `character_index` and `body_variant` metadata; built-in characters also carry `pose_label`, numeric `facing_degrees`, and semantic `facing_label` metadata when available. Custom uploaded models remain ordinary objects and are not counted by the selector.

Use `object_masks` directly when a workflow accepts masks. Use **3D Poser | Region Composer** when a color-region workflow is easier to wire. `control_pack_json` defines the object order:

```text
object_masks batch index N == control_pack_json.objects[N].mask_index
```

Overlaps are resolved by the downstream mask/regional node. In **3D Poser | Region Composer**, `later_objects_on_top=true` gives later scene objects precedence.

### Structured-keypoint nodes

Use **3D Poser | Keypoint Formatter** when a node expects OpenPose JSON or `POSE_KEYPOINT` rather than a raster control image. The formatter emits:

- `formatted_json`: selected text representation (`pose_keypoint`, `openpose_json`, `compact_json`, or `csv`)
- `pose_keypoint`: a list containing one OpenPose-style frame for compatible controlnet-aux-style consumers
- `people_count`, `width`, and `height`

Body keypoints use the standard 18-keypoint OpenPose ordering. Hand arrays use 21 flattened `x,y,confidence` triplets per hand when rig finger bones are available. Partial rigs are still exported when they have usable core joints: missing joints are emitted with zero confidence and reported in `missing_joints` / `missing_hand_keypoints` rather than silently dropping the person.

## Model-family guidance

3D Poser deliberately does not hard-code model-specific adapters. The correct 2026 pattern is composable control generation plus user-selected application nodes.

| Backend | Starting control recipe | Notes |
|---|---|---|
| SD1.5 / SDXL | OpenPose + depth | Mature ControlNet ecosystem; Advanced ControlNet scheduling is useful |
| Flux 1.x / Union ControlNet | OpenPose + depth through the current Flux/Union control mapping | Verify the active model card; community mappings have changed over time |
| Flux 3 Klein | `pose_image` through the native multi-reference/edit pipeline | Flux 3 references condition composition and appearance; they are not a pixel-hard ControlNet |
| Krea 2 | exact thin-line PoseBridge raster through the native Krea 2 pose-control LoRA/latent path | Strongest direct skeletal control among the installed backends; use **Krea Pose Renderer** rather than generic thick OpenPose output |
| MOSS Image | Region Composer `region_image` + exact `depth_image` through `MOSSImageControl` | Use moderate scheduling; very long mannequin control can make the mannequin show through |
| Ming Image | `pose_image` as a clean reference frame in `TextEncodeMingImageEdit` | Reference/edit guidance, not a hard skeletal constraint |
| Anima | exact `shaded_mesh_image` through `AnimaLLLiteApply` + `anima_3dpose_6200` | Direct full-body pose control; use the separate regional adapter only for multi-object/semantic layout scenes |
| Video backends | Reuse the same aligned control planes frame-by-frame or shot-by-shot | Temporal consistency requires the video backend/control stack; 3D Poser currently emits per-scene state, not an animation sequence |

Model files are intentionally not bundled or auto-downloaded. Large control models should remain in the user's normal ComfyUI model directories and be selected explicitly.

## Zero-ML Control Preprocessor (`3D Poser | Control Preprocessor`)

Connect `control_pack` directly into **3D Poser | Control Preprocessor** (`Poser3DControlPreprocessor`) when you want shaped, diffusion-tuned control planes without running external ML preprocessors:

- **`soft_edge_image`**: Separates character masks from furniture/prop masks so characters keep crisp silhouettes (`character_edge_softness=0.5`) while blocky placeholder furniture softens into natural HED/SoftEdge guides (`prop_edge_softness=2.2–2.5`, `prop_edge_weight=0.70–0.72`).
- **`shaped_depth_image`**: Supports `full_scene` (with continuous frustum floor depth), `foreground_only`, and inverted variants with `depth_gamma` shaping.
- **`shaped_normal_image`**: Switches between `opengl_y_up` and `directx_y_down` normal conventions inside the foreground mask.
- **`semantic_seg_image`**: Emits an ADE20K-palette semantic segmentation map with optional `wall_and_floor` or `black` background.
- **`shading_ao_image`**: Clean ambient-occlusion/shading guide for relight or tile ControlNets.
- **`shaped_openpose_image`**: Optionally overlays 3D-projected `BODY_25` 6-point heel/toe foot vectors (`openpose_feet=true`).
- **`lighting_shadow_image`**: Matte-clay objects + shadow-catching floor rendered with the scene's active studio lights and directional `PCFSoftShadowMap` cast shadows (falling back to `shading_ao_image` if not captured).

## Video Sequence Optical Flow (`optical_flow`)

In the Video Sequence Timeline, enabling the `optical_flow` pass computes dense 3D WebGL Middlebury HSV frame-to-frame motion vectors from camera and mesh motion, streamed into **3D Poser | Sequence Batch** (`pass_name="optical_flow"`).

## Rig and material behavior

Control passes are semantic overrides, not beauty renders. The editor's scene-level **Keep skins/materials** mode can show imported textures/materials in the scene and `pose_image`, while reversible clay mode provides a neutral layout display. In either mode the shaded/depth/normal/label passes use deterministic override materials and deterministic object traversal order, so display-material choice does not alter control alignment.

Humanoid bone lookup normalizes prefixes and punctuation and recognizes common Mixamo, MakeHuman, VRoid/ReadyPlayerMe-style, Blender/UE-style names. Custom rigs can additionally carry a serialized manual canonical-bone map in workflow metadata. Keypoint completeness is reported as `complete`, `partial`, or `none` per rig.

## Precision and limitations

- Depth is an 8-bit PNG control image, not a floating-point EXR. `control_pack_json.depth_range` records the camera-space near/far normalization range in scene units.
- The depth range is fitted by sampling skinned/static mesh vertices in camera space, with a small safety pad. It is much tighter than object bounding-box normalization, but remains an 8-bit sampled approximation rather than exact per-pixel floating-point depth.
- Face keypoints are approximated for coarse nose/eye/ear positions because the bundled mannequin has no facial rig. They are useful for orientation, not facial expression. `face_keypoints_2d` is currently `null` in structured output.
- Exact hand keypoints require finger bones in the loaded rig. The bundled mannequins provide them; arbitrary GLB/FBX/OBJ props do not.
- Non-humanoid props still receive depth, normal, line-art, shaded, color-ID, alpha, and object-mask control, but they do not produce OpenPose people.
- Each pass is camera-aligned. If the node reports a dimension mismatch, re-send the current editor state before queueing.
- `flip_horizontal` flips all spatial images and masks and remaps keypoint x coordinates consistently. Projected object bounds are continuous canvas-edge coordinates, so horizontal flip transforms them as `x' = width - x`; keypoint pixel centers instead use `width - 1 - x`.
- Projected bounds can extend outside the canvas when an object is partly off-frame. `in_frame` means the projected bounds intersect the canvas, not that every corner is inside it.

## Object and spatial metadata

Each control object can carry additive metadata beyond the mask label: stable `object_id`, `semantic_tag`, `primitive_type`, `role`, `description`, and `locked`. These fields organize scene logic; they are not diffusion inputs by themselves.

The `spatial` section uses `poser3d-spatial/v1` and records per-object world-space bounds, projected pixel bounds, normalized bounds, projected corners, approximate camera-space depth range, visibility, object identity, character index, and semantic metadata. Screen coordinates use a top-left origin, x right, y down, in output pixels. Bounding-box edges are continuous coordinates in the ranges `[0,width] × [0,height]` rather than integer pixel centers.

## Schema summary

`control_pack_json` uses `poser3d-control-pack/v1`:

```json
{
  "schema": "poser3d-control-pack/v1",
  "available": true,
  "width": 720,
  "height": 960,
  "object_count": 1,
  "objects": [{"mask_index": 0, "label": 1, "object_id": "female-mannequin", "name": "Female mannequin", "character_index": 1, "primitive_type": null, "body_variant": "female", "pose_label": "Walking", "facing_degrees": 45, "semantic_tag": "character", "role": null, "description": null, "locked": false, "color": "#ea3232"}],
  "spatial": {
    "schema": "poser3d-spatial/v1",
    "width": 720,
    "height": 960,
    "objects": [{"object_id": "female-mannequin", "semantic_tag": "character", "screen_bbox": {"x0": 240.0, "y0": 120.0, "x1": 480.0, "y1": 840.0}, "in_frame": true}]
  },
  "people_count": 1,
  "passes": ["depth", "label_id", "line_art", "normal", "openpose", "shaded_mesh"],
  "pass_semantics": {"line_art": "white-background edge/crease raster derived from aligned normals, depth silhouettes, object occlusion boundaries, and depth discontinuities"},
  "depth_range": {"near": 4.0, "far": 6.0, "space": "view", "normalized": "camera_near_far", "approximate": true}
}
```

Binary PNG data is transported internally through `/Poser3D` but is not repeated inside `control_pack_json`; ComfyUI outputs carry the decoded tensors.

## Diagnostics

**3D Poser | Control Pack Info** keeps its original outputs (`width`, `height`, `object_count`, `people_count`, `summary`). When the input is full `scene_json` containing a `send_report`, the summary additionally reports the send timestamp, validation error/warning counts, and the individual validation messages. Manifest-only `control_pack_json` input remains valid and simply omits send-report details when they are not present.

**3D Poser | Scene Data** is the typed companion for workflow logic. Given full `scene_json` it outputs width, height, aspect, object count, people count, rigged count, character count, validation summary, and spatial JSON. It is additive and does not change the main node's output order.

For backend memory inspection without decoding image payloads, query:

```text
GET /Poser3D/Status?node_id=<comfy-node-id>
```

Use that endpoint before queueing automated workflows; it is the lightweight way to confirm that ComfyUI received the intended scene.
