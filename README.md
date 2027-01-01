# 3D Poser for ComfyUI

**3D Poser** is a multi-character 3D posing editor embedded directly in ComfyUI. It turns exact 3D scene layout into camera-aligned OpenPose, depth, normal, shaded-mesh, color-ID, mask, keypoint, and metadata outputs for modern image-generation workflows.

**Pose the people you mean — where you mean them — without asking a detector to guess the scene back.**

> **Status: beta.** The editor, multi-character control capture, workflow persistence, native Krea pose-control path, material preservation, expanded model import path, scene-building metadata, object locking, plan view, simple layout primitives, interaction constraints, floor/lying pose expansion, and dual classic/Nodes 2.0 host compatibility have been locally validated. Backend workflow templates still depend on external models and third-party ComfyUI nodes; treat them as starting points and validate them against your own model stack.

![Three real-world Poser3D v0.6.4 scenes (Oni Warrior Queen, Sci-Fi Orbital Bridge, Dark Fantasy Paladin vs. Dwarf) showing Lighting+Shadow, Shaped OpenPose, and Z-Image Turbo renders](docs/images/showcase-3scene-lighting-validation.jpg)

![Redesigned Poser3D v0.6.4 Studio UI with zero-overlap 2-row tabbed dock, Scene accordions, 3D Light Gizmo, and Pop Out window mode](docs/images/editor-studio-v064.jpg)

![Full-scene Obsidian War Council: 3 imported .obj props, built-in furniture presets, and 2 posed characters rendered through Z-Image Turbo](docs/images/showcase-full-scene-obj-war-council.jpg)

![Hero Z-Image Turbo render (Seed 970101) preserving seated warrior queen, pointing strategist, war table, skull relic, fortress relief map, and back-wall conduits](docs/images/showcase-war-council-hero.jpg)

![Zero-ML 3D Poser Control Preprocessor outputs: 3D-shaped SoftEdge, frustum depth, OpenGL/DirectX normals, ADE20K semantic segmentation, AO shading, and BODY_25 feet](docs/images/control-preprocessor-suite.jpg)

![Head-bone-aware OpenPose eye/ear orientation and 3D WebGL Middlebury HSV optical flow](docs/images/head-glance-and-optical-flow.jpg)

![Camera-angle and spatial furniture transfer across viewpoint changes](docs/images/camera-angle-spatial-proof.jpg)

![Directional studio key-light and grounded cast-shadow A/B control proof (Left vs. Right key light)](docs/images/lighting-shadow-control-proof.jpg)

![Three independently posed characters in the embedded 3D Poser editor](docs/images/editor-multi-character.png)

![Aligned shaded-mesh, OpenPose, depth, normal, color-ID, alpha, and per-object mask outputs](docs/images/control-pass-matrix.png)

![OpenPose and depth controls beside generated scenes for one through four characters](docs/images/showcase-control-to-image.jpg)

## What's new in v0.6.4 — Studio Ergonomics, Directional Lighting & Zero-ML Preprocessor Suite

- **Redesigned Zero-Overlap Studio UI & Pop-Out Window Mode:** compact 2-row tabbed bottom dock (`Scene / Camera / Light / Backdrop`), Scene-first & Pose Library accordions, top-center camera distance HUD, and **Pop Out ↗** full-screen browser window with persistent `BroadcastChannel` + `sessionStorage` sync and one-click **Send + Run** back to ComfyUI.
- **In-Editor Studio Tools (`studioTools.js`):** live **Control Pass Peek** with draggable **Split-Wipe**, interactive **3D Light & Shadow Gizmo**, one-click **Drop Floor** (`y=0`), **Multi-Character Staging Presets** (`Action Duel`, `Back-to-Back Duo`, `Council / Seated`, `Squad Wedge`), **Orthographic Camera** toggle, and cinematic **Color-Gel Lighting Presets** (`golden_hour`, `cyberpunk_neon`, `moonlight_noir`).
- **Studio Posing, Hand Grips, Photo→Pose & Smart Import:** built-in and custom **Hand-Shape Presets & Finger Curls** (`Open`, `Relaxed`, `Spread`, `Fist`, `Loose Fist`, `Cupped`), local **Photo → Pose** estimation, **Viewport Framing Guides**, **Smart Import** for Poser3D JSON bundles, and **17 ComfyUI Templates Gallery workflows** (`Workflow → Browse Templates → Extensions → Poser3D`).
- **Zero-ML `3D Poser | Control Preprocessor` (`Poser3DControlPreprocessor`):** generates 3D-geometry-exact `soft_edge_image` (crisp characters + softened prop edges), `shaped_depth_image` (`full_scene` / `foreground_only` + invert + gamma), `shaped_normal_image` (`opengl_y_up` / `directx_y_down`), `semantic_seg_image` (ADE20K palette + wall/floor), `shading_ao_image`, and `shaped_openpose_image` with optional **`BODY_25` 6-point foot landmarks**.
- **Camera-angle & spatial accuracy:** camera-relative facing labels (`front`, `rear three-quarter`, `back`, `left/right profile`) in `prompt_hint`, back-facing/pixel-clipped OpenPose visibility gating, head-bone-aware OpenPose eye/ear projection, continuous perspective frustum floor depth, and horizon-free `line_art_image` + `edge_control_image`.
- **4-Region `Poser3DFramingConditioning`:** extends subject + background framing lock with optional `region_2_mask` / `region_2_cond` and `region_3_mask` / `region_3_cond` regions plus `global_cond` bleed control.
- **3D WebGL Optical Flow (`optical_flow`):** dense Middlebury HSV camera + mesh motion vectors in the Video Sequence Timeline and `Poser3DSequenceBatch`.
- **Studio Lighting & Cast-Shadow Control (`lighting_shadow_image`):** interactive Key-Light **Azimuth (`Az`)** and **Elevation (`El`)** sliders aim real WebGL floor cast shadows, exported as `lighting_shadow_image` (slot 6 on `3D Poser | Control Preprocessor`) alongside automatic camera-relative lighting/shadow direction in `prompt_hint`.

## Why use it

| 3D Poser | Detector-only pose control |
| --- | --- |
| You choose character count, pose, placement, scale, and facing. | A detector guesses those facts from an existing image. |
| Multiple people share one exact camera-aligned control canvas. | Crowded or occluded people can merge, vanish, or swap identity. |
| OpenPose, depth, normals, masks, mesh, color IDs, and metadata stay aligned. | Skeleton-only control leaves spacing and occlusion ambiguous. |
| Scenes are editable, savable, and reusable as workflows. | Every detector inference is a one-off interpretation. |
| Pose-control metadata can carry count and facing into prompt tooling. | Prompt wording is disconnected from the control image. |

## What makes it useful

- Pose **0–4 built-in mannequin characters** on one aligned canvas, or load your own GLB/GLTF/FBX/OBJ models.
- Mix adult female/male bodies, realistic optional adult variants, and one adjustable non-anatomical child-size mannequin in the same scene.
- Every rigged character is captured as a separate OpenPose person and object mask.
- Whole-object placement and facing are explicit editor controls, not prompt guesses.
- Optional **Plan view** provides a simplified top-down layout camera, object labels, and half-unit grid snapping.
- Editor-scoped undo/redo covers pose, object, camera, resolution, and scene-constraint edits without conflating them with ComfyUI graph undo.
- Deterministic analytic two-bone IK solves normal arm/leg chains exactly while preserving limb lengths; iterative IK remains the fallback for irregular rigs.
- Objects can carry stable IDs, semantic tags, roles, descriptions, primitive type, and lock state in additive workflow/control metadata.
- The editor emits exact projected keypoints; no pose detector is guessing joints back from a screenshot.
- OpenPose, depth, normal, shaded mesh, color ID, masks, and keypoints share the same camera and dimensions.
- Workflow state is serialized into the ComfyUI workflow and restored on reload.
- The native Krea pose-control path uses normal ComfyUI model/memory management and the normal `KSampler` rather than a separate sampler runtime.
- Three.js is vendored locally; the editor does not depend on a CDN.

## Quick start

1. Install the node pack and restart ComfyUI.
2. Add **3D Poser** from the `3D/Pose` category.
3. In the embedded editor, choose the output resolution and the number of characters.
4. Select a character in **Scene hierarchy**, apply a pose preset, then refine joints or IK targets.
5. Use **Move object** for placement and the **Facing / yaw** control for whole-character orientation. Use **Seated (three-quarter)** or a 45°/side facing for readable seated poses.
6. Open a template from **ComfyUI → Browse Templates → Extensions → Poser3D** (or drag any JSON from `example_workflows/` into ComfyUI), or wire the outputs manually as described below.
7. Press **Send + Run**. Auto-sync normally keeps the node current; **Send to node** is the manual commit fallback.

> **Full-Screen Separate Browser Window:** Click **Pop Out ↗** in the top-left of the 3D Poser editor to pose on a full-size canvas with one-click **Send to node** / **Send + Run** back to ComfyUI (or open `http://127.0.0.1:8188/poser3d_ui/index.html` directly to send to ComfyUI's backend, then click **Queue Prompt** in ComfyUI).

The editor shows a five-step quick-start overlay on first use. Reopen it any time with the **Quick start** button.

![First-run quick-start overlay](docs/images/quick-start.png)

## Installation

### Manual install

Copy or clone this repository into ComfyUI's `custom_nodes` folder as `Poser3D`:

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/theCosmicCrafter/ComfyUI-Poser3D.git Poser3D
```

The resulting layout should look like:

```text
ComfyUI/
└── custom_nodes/
    └── Poser3D/
        ├── __init__.py
        ├── node.py
        ├── frontend/
        └── ...
```

Restart ComfyUI. No separate Python package install is normally required because ComfyUI already provides Python, PyTorch, NumPy, and Pillow.

### Requirements

- A current ComfyUI build with V3 node API support (`io.ComfyNode` / `comfy_entrypoint`)
- Python version supported by your ComfyUI installation
- A WebGL-capable browser
- Optional backend-specific models/adapters listed below

### Updating

Pull or replace the `Poser3D` folder, then restart ComfyUI. Frontend files are cache-versioned, but a restart is still required after Python node changes.

## The important mental model

The browser editor owns the scene. ComfyUI cannot execute a pose until the editor state is committed into the node.

- **Auto-sync** commits changes automatically after interaction settles.
- **Send to node** commits the exact current scene immediately.
- **Send + Run** commits the exact current scene and then queues the workflow.
- ComfyUI restarts clear in-memory node state, so send the scene again after a restart.
- Changing resolution requires a fresh send because every control pass must match the pose dimensions.

## Editor guide

### Characters and placement

- **Characters** selects 0–4 independent built-in mannequins.
- **Body** changes the selected character body variant. Smooth stylized female/male mannequins are the defaults; realistic female/male MakeHuman CC0 variants are included as optional adult bodies. **Child adjustable** is a smooth, non-anatomical child-size mannequin for non-sexual family/layout scenes. With multiple characters and no character selected, it chooses the variant for newly added characters.
- When **Child adjustable** is selected, the **Child size** slider scales the selected child mannequin from 70% to 110% while preserving its ground contact. The default is 82%, about 1.43 scene units tall beside the 1.75-unit adult bodies.
- Select each character in **Scene hierarchy** before posing it.
- **Move object** drag moves the selected object across the ground; hold Shift before dragging to adjust height.
- **Plan view** switches to a simplified top-down placement camera with object labels. **Snap grid** rounds dragged X/Z positions to half-unit grid coordinates; object positions remain the same scene coordinates when switching back to perspective view.
- **Lock object** keeps the object selectable but blocks accidental dragging, facing changes, body replacement, scaling, whole-object gizmo movement, and rig/pose edits.
- The Tag, Role, and Description fields are additive scene metadata for automation and downstream organization. They do not alter diffusion output by themselves.
- Box, sphere, cylinder, and plane primitives can be added as simple layout blockers/occluders. They are scene objects rather than editable modeling geometry.
- Bone attachments, hand/foot contact pins, and **Head / gaze look-at** constraints (`Camera` or any scene object, clamped yaw/pitch, serialized in workflow metadata).
- **Animation clip scrubber** for imported GLB/FBX rigs with embedded animation clips, plus **Interactive bone-mapping** modal for custom rigs and **Pose JSON export/import** (`poser3d-pose/v1` and `poser3d-pose-library/v1`).
- Safe character-region layout aids show object bounds for spacing and overlap inspection. They contain no anatomical or NSFW interaction logic.

![Adult and adjustable child mannequins posed together](docs/images/editor-child-adjustable.png)

- **Facing / yaw** rotates the whole selected object. Front, 45°, side, and back presets are provided.
- Orientation is stored as the object quaternion in workflow metadata and restored with the scene.


### Interaction, framing, and output cameras

- **Undo** / **Redo** (or Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z) restore editor scene and pose transactions. Drag gestures are coalesced so one drag is one undo step. Deleted imported models and replaced backgrounds can be restored through a bounded in-memory asset cache without embedding large assets in every history entry.
- The pose library includes **hand-shape presets** — Open, Relaxed, Fist, Point, and Thumbs Up — for rigs with compatible finger bones. Apply them to both hands or either side, then use **Mirror pose** for a one-click left/right pose swap on recognized paired humanoid bones.
- **Frame selected** and **Frame all** fit the editor camera to visible object bounds. **Fit output** matches output dimensions to a loaded background image, adding a custom resolution entry when necessary.
- **Render cam: free/locked** separates output framing from editor inspection. While free, the render camera follows the editor camera. Lock it before navigating around the scene: pose images and every control pass continue to use the frozen render camera, a frustum helper appears in the editor, and a small output-preview inset is shown. Unlocking re-syncs output framing to the current editor camera.
- IK dragging and the automation API use deterministic analytic two-bone IK for normal two-segment hand/foot chains. Overreach is clamped to maximum limb extension, bend direction is preserved where possible, and the iterative solver remains available as fallback.

### Attachments, contact pins, and layout aids

In **Scene hierarchy**, choose a prop and an attachment point, then click **Attach**. The prop preserves its current bone-local offset and follows subsequent hand/foot/head motion. **Pin contact** stores the current position of the selected hand/foot as a contact constraint and keeps solving that effector toward the target after later pose edits. Constraints serialize into workflow metadata, restore with the scene, participate in undo/redo, and respect object locks.

**Layout aids** draw safe bounding boxes around characters and add character-region diagnostics to metadata. Diagnostics include attachment/contact counts, maximum residuals, per-constraint target/error data, and region bounds. These aids are intended for layout, occlusion, contact consistency, and family-safe scene construction; they are not physics simulation or NSFW interaction logic.

### Custom models, skins, and rigs

Poser3D accepts `.glb`, `.gltf`, `.fbx`, and `.obj` uploads. FBX import is intended primarily for Mixamo-style pre-skinned humanoids; OBJ import is for static props and objects, not rigged characters. FBX unit metadata is honored, so centimeter-native rigs arrive at meter-scale scene size through an outer conversion wrapper without altering bones, skin weights, materials, or animation clips. Blender, Mixamo-style, MakeHuman, VRoid/ReadyPlayerMe-style, and common UE-style bone names are normalized for IK and OpenPose projection where possible.

The **Keep skins/materials** toggle is on by default. Imported skins, textures, materials, bone names, skin weights, hierarchy, and animation clips are preserved; clay mode is a reversible neutral display mode rather than a conversion. Material mode is currently scene-level rather than per-object. Control passes always use deterministic semantic override materials, so OpenPose/depth/normal/label outputs remain aligned and material-independent in either display mode.

Imported meshes with morph targets/shape keys expose normalized **Shape keys** sliders in the selected-object panel. Values are clamped to the 0–1 range, same-named targets are applied together across the object's meshes, and weights serialize as `morph_target_weights` in workflow metadata so scene restore and undo/redo recover the shaped geometry. Morph deformation is also included in the shaded, depth, normal, label, and line-art control passes; object locking disables the sliders. The vendored Three r128 renderer evaluates up to eight strongest simultaneous position morphs per mesh; meshes using authored morph-normal deformation are limited to four, while position-only meshes in the same capture still use eight so depth, label, normal, shaded, and line-art rasters stay aligned. Exact finite per-mesh weights, including unedited imported or animation values outside the normalized UI range, are serialized as `morph_target_mesh_weights` alongside the grouped controls.

Canonical humanoid rigs also expose compact **Proportions** controls for adult↔child blending, height, head size, shoulder width, torso/arm/leg length, limb thickness, and hand scale. These controls are non-destructive: they derive from the rig rest pose, preserve pose rotations plus manual bone translations/scales, compose height with the child-body uniform-size control, keep grounded feet planted during leg-length edits, and are reapplied after bone-reset operations instead of becoming permanent pose scale. Proportion state serializes as `proportions` in workflow metadata, restores through scene/history state, and follows the same object-lock behavior as other selected-object controls. Legacy scenes without `proportions` restore their exact bone pose without rewriting manual bone scale.

The selected-object **Balance** section provides experimental autopose-lite controls. **Auto pose** is editor-only and off by default: when enabled, torso drags gently move the pelvis with the drag, grounded feet are replanted with deterministic two-bone IK, and off-balance poses receive a partial horizontal pelvis correction toward the support polygon. The optional overlay draws center of mass, its floor projection, and the grounded support polygon without entering captured control passes. These controls affect newly committed pose edits only; they do not run a persistent solver loop, do not serialize separate autopose workflow state, and remain disabled for locked or hidden objects.

Every imported object receives an asset-compatibility report in workflow metadata with mesh/skinned-mesh/bone/material/texture/animation counts, keypoint completeness (`complete`, `partial`, or `none`), missing joints/hand keypoints, and portability warnings. Prefer packed `.glb` files for portable workflows; `.gltf` files can depend on external sibling resources. FBX files with external texture references can lose those textures when loaded from browser blobs or embedded workflow data; OBJ import currently does not load companion `.mtl` material libraries, so OBJ props may arrive with simple default materials. When a workflow cannot restore an embedded model or background, the Scene hierarchy shows an **Asset restore issues** panel naming the object and the exact portability/embedding reason.

A manual canonical-bone map can be stored per object in workflow metadata for rigs whose bone names are not recognized automatically. The initial data model is available programmatically as `window.Poser3DBoneMapping.set(objectId, map)`, `get(objectId)`, and `clear(objectId)`; canonical keys include `hips`, `neck`, `head`, `left_shoulder`, `left_elbow`, `left_wrist`, `left_hip`, `left_knee`, `left_ankle`, and the matching right-side joints.

### Pose presets

Built-in presets are deterministic, model-measured starting poses rather than hard-coded Euler guesses:

- **Reference:** T-Pose / Neutral, A-Pose / Relaxed, Attention
- **Locomotion:** Walking, Running, Lunge
- **Floor and seated:** Crouching, Seated, Seated (three-quarter), Kneeling, Floor Sit / Cross-Legged, Floor Sit / Cross-Legged (three-quarter)
- **Floor and lying:** Lying Prone, Lying on Back, Lying on Side, Swimming, plus side-view readable variants for prone/back poses
- **Gestures and action:** Waving, Pointing Forward, Arms Raised, Hands on Hips, Guard / Boxing, Dance / Contrapposto

Use **Seated (three-quarter)** for diffusion-oriented seated controls. A straight front-projected seated skeleton can read as a crouching or childlike figure in crowded multi-character scenes; the 45° variant produces a clearer adult seated silhouette. Similarly, use **Lying Prone (side view)**, **Lying on Back (side view)**, or **Floor Sit / Cross-Legged (three-quarter)** for recumbent/floor compositions; the rotated variants preserve clearer silhouettes and limb separation than end-on projections.

### Pose semantics in prompts

`prompt_hint` now summarizes the visible character count, exact-count constraint, and facing labels. Concatenating it after the user prompt is recommended, but it is not magic:

- OpenPose does not encode a facing arrow; visual control plus facing language work together.
- Exact-count language reduces unwanted extra people but cannot always suppress background crowds in prompts that explicitly invite beaches, markets, or crowds.
- For strict identity or count control, use object masks, regional prompting, or inpainting in addition to prompt text.

## Outputs and what to wire them to

The compact **3D Poser** node emits:

| Output | Purpose |
|---|---|
| `pose_image` | Full composed editor render for reference, img2img, or visual inspection |
| `background_image` | Background plate only, or black when none is loaded |
| `scene_json` | Versioned scene metadata: editor/render cameras, objects, stable IDs, semantics, lock state, scene-building settings, attachments/contact constraints, lighting, lens, rig transforms, facing, pose labels, projected object bounds, and control-pack summary |
| `prompt_hint` | Generated count/facing/spatial prompt guidance |
| `width` / `height` | Render dimensions |
| `control_pack` | In-memory aligned control data for **3D Poser \| Control Pack Expander** |

Connect `control_pack` to **3D Poser | Control Pack Expander** only when a workflow needs control images, masks, or keypoints. Use **3D Poser | Scene Data** when workflow logic needs typed dimensions, aspect ratio, object/person/rig/character counts, validation summary, or projected spatial JSON without parsing the whole scene manually.

| Expander output | Correct use | Audit result |
|---|---|---|
| `openpose_image` | **Primary general-purpose pose control** | Strong Flux union OpenPose result |
| `depth_image` | Secondary spatial/volume cue, preferably chained with OpenPose | Valid but weak alone |
| `normal_image` | Optional secondary/tertiary body-volume cue | Useful, not ideal alone |
| `line_art_image` | Edge/line-art pose adapters or additional silhouette guidance | Camera-aligned horizon-free geometry edges; optional, not a replacement for OpenPose |
| `edge_control_image` | Canny/HED/ControlNet-Union white-on-black edge control | Inverted horizon-free `line_art_image` ready for Z-Image/Flux Union adapters |
| `shaded_mesh_image` | Direct 3D-body adapters such as Anima LLLite | Strongest direct 3D-body adapter result |
| `color_id_image` | Compatible region/segmentation workflows | Good silhouette/segment cue, not universal semantic segmentation |
| `object_masks` | Regional prompting, per-object masking, or per-character inpainting | Structurally correct |
| `alpha_mask` | Foreground inpainting or subject replacement | Passed bounded inpainting audit |
| `pose_keypoints_json` | Advanced/interoperability tooling | Round trips are less faithful than direct `openpose_image` |
| `control_pack_json` | Object order, dimensions, labels, semantics, projected bounds, and workflow logic | **Metadata only; never a diffusion control input** |

All spatial outputs are camera-aligned and helper-free. Lens postprocess effects are visual references only and are excluded from control passes.

For shaped, diffusion-tuned controls without external ML preprocessors, wire `control_pack` into **3D Poser | Control Preprocessor** (`soft_edge_image`, `shaped_depth_image`, `shaped_normal_image`, `semantic_seg_image`, `shading_ao_image`, and `shaped_openpose_image` with optional `BODY_25` feet).

## Recommended wiring patterns

- **Universal baseline:** `openpose_image` + `depth_image` into separate ControlNets.
- **Hard poses or occlusion:** optionally add `normal_image`; use `line_art_image` only with line-art/edge-aware adapters. More controls are not automatically better.
- **Direct 3D-body adapter:** use `shaded_mesh_image` only with adapters trained for shaded 3D-body input.
- **Multi-character identity:** use `object_masks` or **3D Poser \| Region Composer** with regional prompting.
- **Inpainting:** use `alpha_mask` for the union silhouette or **Mask Selector** for one object/person.
- **Keypoint-native tools:** use **Keypoint Formatter** when a tool expects `POSE_KEYPOINT` or OpenPose JSON instead of an image.
- **Krea native pose control:** use **Krea Pose Renderer** plus the native pose-control nodes, not generic thick OpenPose output.

> **Important note for Flux workflows:** Flux models **require a spatial ControlNet** (chaining `openpose_image` + `depth_image` through a ControlNet Union adapter) for strict pose and 3D scene-layout transfer. Passing `shaded_mesh_image` as an unguided `reference_latent` on Flux/Flux3 Klein without a ControlNet provides only soft composition/identity guidance and will not reliably enforce limb geometry or prop positions on its own (unlike native **Krea 2 Pose Control**, which directly drives skeletal pose).
>
> **Flux ControlNet repositories:**
> - Recommended: [`Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0`](https://huggingface.co/Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0) (supports OpenPose, Depth, Canny, Soft Edge, and Gray)
> - Alternative: [`InstantX/FLUX.1-dev-Controlnet-Union`](https://huggingface.co/InstantX/FLUX.1-dev-Controlnet-Union) (original InstantX multi-control Union adapter for FLUX.1-dev)

## Workflow templates

See [`example_workflows/README.md`](example_workflows/README.md) for detailed notes (or open any template directly inside ComfyUI via **Browse Templates → Extensions → Poser3D**). The most useful starting points are:

| File | Purpose |
|---|---|
| `example_workflows/3d-poser-control-pack-validation.json` | Inspect and validate every Expander & `Poser3DControlPreprocessor` output first |
| `example_workflows/3d-poser-full-scene-obj-preprocessor-template.json` | Full-scene `.obj` + furniture showcase (Z-Image Turbo + `Poser3DControlPreprocessor` OpenPose/Depth/SoftEdge) |
| `example_workflows/3d-poser-flux-openpose-depth-template.json` | Generic Flux union OpenPose + depth baseline |
| `example_workflows/3d-poser-flux-preprocessor-suite-template.json` | Flux Union triple-control baseline driven by `Poser3DControlPreprocessor` (`OpenPose` + `Depth` + `SoftEdge` via `hed/pidi/scribble/ted`) |
| `example_workflows/poser3d-krea2-fullscene-template.json` | Interactive full-scene Krea native pose-control workflow |
| `example_workflows/3d-poser-krea2-native-pose-template.json` | Minimal native Krea pose-control graph |
| `example_workflows/3d-poser-anima-lllite-region-template.json` | Anima shaded-mesh/3D-body adapter path |
| `example_workflows/3d-poser-moss-region-depth-template.json` | MOSS native region/depth conditioning |
| `example_workflows/3d-poser-flux3-klein-reference-template.json` | Flux 3 Klein reference-style composition guidance |
| `example_workflows/3d-poser-ming-reference-template.json` | Ming reference/edit guidance |
| `example_workflows/3d-poser-zimage-turbo-fun-controlnet-template.json` | Z-Image Turbo OpenPose + shaped depth + SoftEdge via Fun ControlNet Union 2.1 + `Poser3DControlPreprocessor` |
| `example_workflows/3d-poser-zimage-lighting-shadow-relight-template.json` | Z-Image Turbo directional lighting & cast-shadow transfer using `lighting_shadow_image` + Fun ControlNet Tile 2.1 |
| `example_workflows/3d-poser-zimage-framing-locked-template.json` | Z-Image Turbo framing-locked distant/wide-shot template with `Poser3DFramingMask` + `Poser3DControlPreprocessor` |
| `example_workflows/3d-poser-qwen21-pose-reference-template.json` | Qwen Image 2.1 Turbo pose-reference transfer via `TextEncodeQwenImage21` |
| `example_workflows/3d-poser-minimax-h3-fun-controlnet-video-template.json` | MiniMax H3 video generation driven by `Poser3DSequenceBatch` + `MiniMaxH3FunControlNetApply` |
| `example_workflows/3d-poser-video-optical-flow-sequence-template.json` | Multi-pass video sequence inspection (`openpose`, `depth`, `normal`, and 3D WebGL `optical_flow`) |

The model filenames inside these templates are examples from the validation machine, not mandatory dependencies. Replace them with compatible files from your own library and check each model card for text encoder, VAE, CFG, scheduler, sampling-shift, and adapter requirements.

## Model and node dependency matrix

| Path | Required for core Poser3D use? | Additional requirements |
|---|---:|---|
| Editor, scene capture, control-pack generation | Yes | None beyond ComfyUI |
| Generic Flux union template | No | Flux checkpoint/text encoder/VAE plus a union ControlNet supporting OpenPose/depth (e.g. [`Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0`](https://huggingface.co/Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0) or [`InstantX/FLUX.1-dev-Controlnet-Union`](https://huggingface.co/InstantX/FLUX.1-dev-Controlnet-Union)) |
| Native Krea pose control | No | Krea-compatible model, Qwen image VAE/text encoder, and `krea2-pose-control-mix025.safetensors` |
| Anima shaded-mesh route | No | Anima model stack and a compatible 3D-pose/LLLite adapter |
| MOSS region/depth route | No | MOSS model stack and MOSS color/depth control adapter |
| Flux 3 Klein / Ming reference routes | No | Corresponding model stacks and their template-specific custom nodes |
| Z-Image Turbo Fun ControlNet route | No | Z-Image Turbo checkpoint, `lumina2` text encoder, `ae.safetensors` VAE, and [`alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1`](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1) via `ModelPatchLoader` + `ZImageFunControlnet` |
| Qwen Image 2.1 Turbo pose-reference route | No | `qwen_image_2.1_turbo_int8_convrot.safetensors`, `qwen3vl_8b_int8_convrot.safetensors` (`qwen_image`), `qwen_image_2.1_vae_bf16.safetensors`, and the 8-step `ManualSigmas` + `SamplerCustomAdvanced` graph |
| MiniMax H3 video sequence route | No | `minimax_h3_ref2va_pruned_int8_convrot.safetensors`, `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors`, `minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors` fed by `3D Poser \| Sequence Batch` |
| Regional prompting | No | Regional-prompter nodes of your choice; Poser3D supplies exact masks/regions |

Poser3D does not download models automatically and does not bundle large diffusion weights.

### Video Sequence Timeline & Mocap Tools

The **Video Sequence Timeline** in the `3D Poser` UI supports:
- **Procedural Motion Cycles**: one-click `Walk Cycle`, `Run Cycle`, `Idle Breathe`, `Dance Groove`, `Fight Combo`, `Wave Loop`, `Sit ↔ Stand`, and `Action Showcase` (`1×–3×` loops) with ground-plane foot clamping.
- **Camera Move Presets**: `Hero Orbit +30°/-30°`, `Slow Push-In`, `Slow Pull-Out`, and `Crane Up` layered across keyframes.
- **`.bvh` & GLB/FBX Mocap**: import `.bvh` motion-capture files (retargeted onto Poser3D's humanoid rig via `bvhMocap.js`) or `.glb`/`.fbx` clips and bake them directly to ComfyUI.
- **Fast Sequence Export & Optical Flow**: selective pass rendering (renders only checked passes, including dense 3D WebGL Middlebury HSV `optical_flow` vectors) and batched `/Poser3D/Sequence/FramesBatch` streaming into `3D Poser | Sequence Batch`, with `/32` video resolution presets (`576×768`, `768×576`, `864×480`, `480×864`, `960×544`, `1344×768`) and full workflow/JSON timeline persistence.

## Native Krea 2 pose control

The `3D/Pose/Control` pose-control nodes implement pose control inside ComfyUI's native model and sampler path:

```text
UNETLoader (Krea 2) -> Pose Control Loader -> Pose Control Apply -> KSampler
3D Poser control_pack -> Krea Pose Renderer -> Pose Control Encode -> Pose Control Apply
target latent -> Pose Control Encode latent input
```

- **Pose Control Loader** converts the pose-control artifact into native fused transformer LoRA patches.
- **Krea Pose Renderer** emits the frozen thin-line PoseBridge raster expected by the artifact.
- **Pose Control Encode** VAE-encodes that raster at the target latent size and computes the control projection once per execution/device/dtype.
- **Pose Control Apply** injects the contribution while preserving quantized weights, ComfyUI memory management, optimized attention, and the normal `KSampler`.

This is a replacement architecture for the inefficient standalone pose sampler, not a rename of that sampler node. The trained pose-control artifact itself remains a third-party research artifact.

**Do not enable inversion for native pose control.** Inversion turns the black control background white and corrupts the color-encoded pose signal. The encoder now fails fast instead of silently destroying the diffusion input.

## Validation snapshot

Local bounded validation on the current development machine produced:

- 60/60 corrected multi-character generations successful across 1–4 characters and three resolutions.
- Mean execution time about 18.0 seconds/image on the validation GPU stack; 720×960 averaged about 15.1 seconds and 1024×1024 about 22.9 seconds in the tested 16-step dual-control graph.
- Correct character counts in controlled foreground characters, with no missing/merged controlled figures in inspectable outputs.
- Strict scene-count failures remained possible in crowd-inviting prompts because models may add uncontrolled background people.
- Dark scene prompts remained model/prompt-sensitive; lighting wording alone did not reliably rescue night alley/cabin scenes.

These are validation results for this node pack's control path, not a universal speed or quality guarantee. Your model, sampler, resolution, and control stack will change both. Detailed notes are in [`docs/validation.md`](docs/validation.md); automation and agent operating procedures are in [`docs/LLM-GUIDE.md`](docs/LLM-GUIDE.md); release changes are summarized in [`CHANGELOG.md`](CHANGELOG.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `3D Poser has no pose to output` | Press **Send + Run** or **Send to node** before queueing; check Auto-sync |
| Unsure what ComfyUI received | Use the editor/node **Check last send** control or query `/Poser3D/Status?node_id=<id>` |
| Output uses an old pose after changing resolution | Send again; all control passes are resolution-locked |
| Controls are black after ComfyUI restart | Restart clears memory; send the scene again |
| Characters face away when you expected front-facing | Set explicit **Facing / yaw**, concatenate `prompt_hint`, and prefer 45°/side for seated poses |
| Extra background people appear | Strengthen scene wording, avoid crowd-inviting locations, or use masks/regional inpainting |
| `invert` errors in native pose control | Expected; inversion is invalid for color-encoded pose controls |
| Template red/missing nodes | Install the backend-specific custom nodes or replace those nodes with your equivalent local stack |
| Template model missing | Substitute a compatible local checkpoint/text encoder/VAE/adapter; template filenames are examples |
| Custom `.gltf` does not restore portably | Use a self-contained `.glb`; external buffers/textures cannot be embedded in workflow state |
| Custom rig produces no/partial OpenPose person | Inspect the asset report and validation warning, then provide a canonical manual bone map if names are nonstandard |
| Large custom assets disappear from workflows | Workflow embedding caps are 16 MiB per asset and 24 MiB total |

## Development verification

Run the full offline test suite and CI checks with the Python environment that runs ComfyUI:

```bash
ruff check .
POSER3D_COMFY_ROOT=/path/to/ComfyUI \
POSER3D_POSE_ARTIFACT=/path/to/krea2-pose-control-mix025.safetensors \
python -m unittest discover -s tests -v
```

Useful static checks:

```bash
python -m compileall -q .
node --check frontend/app.js
node --check frontend/skeletonRig.js
node --check frontend/controlPasses.js
```

Release screenshots/control-pass examples can be regenerated against a running local ComfyUI with:

```bash
python tools/capture_release_assets.py --url http://127.0.0.1:8188/poser3d_ui/index.html
```

The Playwright capture script is a development tool, not a runtime dependency.

The staged real-world GLB validation and bounded repair harness is documented in [`docs/realworld-validation.md`](docs/realworld-validation.md). It is hold-before-execute by default:

```bash
python3 -m tools.realworld_validation.runner --profiles core
python3 -m tools.realworld_validation.repair_loop --profiles core
```

## Project structure

```text
Poser3D/
├── node.py             # Core ComfyUI node and control-pack decoding
├── companions.py       # Expander, mask, keypoint, region, and Krea renderer nodes
├── pose_control.py     # Native Krea pose-control loader/encoder/apply nodes
├── __init__.py         # ComfyUI extension and HTTP routes
├── web/Poser3DUI.js    # LiteGraph iframe integration and workflow persistence hook
├── frontend/           # Three.js editor, control capture, rig UI, camera/lens UI
│   └── modules/        # Modularized history, serialization, constraints, assets, animation, bone-map UI, pose transfer
├── assets/characters/  # Bundled CC0 mannequin bodies
├── example_workflows/  # ComfyUI Templates gallery & drag-and-drop example graphs
├── docs/               # Control-pack documentation and release images
├── tests/              # Offline regression tests
└── tools/              # Validation and release-asset utilities
```

## License and provenance

Apache License 2.0 — see `LICENSE` and `NOTICE`. This is a standalone third-party-derived ComfyUI custom-node package based on an Apache-2.0 3D pose editor codebase. It is not part of Cosmic Nodes. Modifications retain the upstream copyright/license notices.

The bundled character bodies are newly generated MakeHuman Community CC0 assets. Their pinned sources, artifact hashes, variant inventory, and provenance are documented in `assets/characters/README.md`; no reuse-restricted reference body meshes are bundled. The vendored Three.js license is in `frontend/vendor/THREE-LICENSE.txt`; the fflate compression library used by FBX import is MIT-licensed in `frontend/vendor/FFLATE-LICENSE.txt`.

The native pose-control node implementation is original integration code, but it uses the separate third-party trained Krea pose-control artifact/weights. That artifact is **not bundled**; users supply it locally, and its upstream model metadata identifies the license as MIT.
