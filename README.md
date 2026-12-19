# 3D Poser for ComfyUI


**3D Poser** is a full 3D pose and skeleton editor integrated directly into **ComfyUI** as a custom node. It runs inside an `iframe` within the ComfyUI interface and communicates with the AI pipeline, sending pose renders as images to downstream nodes.

**Provenance:** this is a standalone third-party-derived ComfyUI custom-node package based on an Apache-2.0 3D pose editor codebase. It is not part of Cosmic Nodes. The upstream license text is retained in `LICENSE`; bundled character-asset provenance and its CC0 license are documented in `assets/characters/README.md`.

---

## ✨ Features

### 🌐 3D Scene
- WebGL viewport powered by **Three.js** with shadows and anti-aliasing
- **OrbitControls**: Rotate (Left), Dolly (Scroll), Pan (Right)
- Load **GLB / GLTF** models via dock upload; the latest model is persisted between sessions. Self-contained `.glb` files are the portable workflow format; `.gltf` files with external buffer/texture files cannot embed those external dependencies in a workflow
- **Characters selector**: choose 0–4 built-in mannequin characters on one canvas; each is independently selectable, poseable, placed, persisted, and captured as a separate OpenPose person/object mask
- **Scene Hierarchy Panel**: list, select, and remove scene objects; compact embedded nodes expose it through the **Scene** toggle instead of hiding object control
- **Background Plate**: load PNG/JPG as backdrop; optional inclusion in exports
- **Light Intensity Slider**: persisted in `localStorage`
- **Resolution Selector**: 1024×1024, 720×960, 1024×720
- **Camera HUD**: distance bar with color-coded proximity indicator

### 🦴 Skeleton & Bone Control

### Built-in pose presets

The pose library now includes a deterministic, model-measured preset system rather than hard-coded Euler guesses. Presets reset to the bind pose, measure the active skeleton, move the root for correct balance, and solve limbs with anatomically constrained two-bone IK. They are grouped and filterable in the Pose Library panel:

- **Reference:** T-Pose / Neutral, A-Pose / Relaxed, Attention
- **Locomotion:** Walking, Running, Lunge
- **Floor and seated:** Crouching, Seated, Kneeling, Swimming
- **Gestures and action:** Waving, Pointing Forward, Arms Raised, Hands on Hips, Guard / Boxing, Dance / Contrapposto

These presets are starting points for posing, not locked poses: select any joint afterward and continue editing normally. Floor, kneeling, and swimming presets also correct foot orientation instead of leaving feet rigidly attached to the shin direction. The bundled Female and Male bodies share the same skeleton; switching bodies preserves the complete pose, including root height/offset. Presets require the standard bone names used by the bundled bodies; arbitrary custom rigs without those names can still be posed manually and saved as user poses.

**Usage:** The default figure loads with its joints visible. Click a joint, then drag a rotation ring or use the X/Y/Z sliders to pose it. For multiple people, set **Characters** to the number of built-in mannequins, select each character in the scene hierarchy, pose it, and use **Move object** for whole-character placement. The Body selector changes the selected character; with multiple characters and no character selected, it sets the variant used by newly added characters.
**Auto-sync** is enabled by default, so posing/camera/scene changes are pushed into the node automatically after interaction settles. Use **Send to node** as a manual fallback, or **Send + Run** to push the current pose and queue the workflow.
The editor chrome follows the ComfyUI light/dark palette live when embedded and falls back to the operating-system preference when opened standalone.

- **Auto-Detection**: automatically finds all `Bone` and `SkinnedMesh` objects on model load
- **Joint Visualization**: orange spheres (joints) + cyan lines (bones) overlaid on the model
- **Click to Select Bone A** (green highlight)
- **Shift + Click to Select Bone B** (purple highlight)
- **TransformControls Gizmo** attached to selected bone
- **Control Panel** with scrollable layout and three modes:
  - 🔄 **Rotate** — X/Y/Z sliders in degrees (−180° to +180°)
  - ↔️ **Translate** — X/Y/Z position sliders
  - ⬛ **Scale** — X/Y/Z or uniform scale
- **Link A→B**: mirror slider values from Bone A to Bone B in real time
- **Mirror Axis**: negate selected axes (YZ, X, Y, Z, XY, XZ) when syncing
- **Reset A / Reset B / Reset All**: restore original bind pose
- **Random Pose**: apply random rotations/scales to selected bone
- **IK Mode**: toggle Inverse Kinematics solver (Three.js CCD)
- **Bind Mesh**: Bind one unskinned mesh to existing bones with rigid weights; this does not generate a skeleton.
- **Saved Pairs**: save A+B combos persistently in `localStorage` (per model)
  - Click a saved pair to instantly restore both selections + enable Mirror
  - Delete pairs with the ✕ button

### 📷 Camera & Lens Effects
- **Focal Length**: scene-relevant camera framing from 14mm to 200mm
- **Barrel Distortion / fisheye**: visual lens reference only
- **Bokeh / DOF**: visual aperture reference only; it does not change masks or pose structure
- **Vignette**: visual edge-darkening reference only
- **Chromatic Aberration**: visual RGB-channel-shift reference only
- Reference-only optical effects are excluded from control-pass capture
- **Reset**: restore all lens parameters to defaults

### 🎨 UI & Layout
- **Glassmorphism** design with blur, gradients, and subtle borders
- **Bring to Front**: clicking any panel automatically raises its z-index
- **Vertical Spacing Toggle (↕)**: bottom-right icon switches between Normal and Spacious modes
- **Status Toast**: smooth contextual feedback messages

### 🔌 ComfyUI Integration

The **3D Poser** editor node stays compact so its embedded preview remains large. It emits the composed scene, background, metadata, prompt hint, dimensions, and one in-memory `control_pack`. Connect `control_pack` to **3D Poser | Control Pack Expander** only when the workflow needs control planes or masks.

| Main output | Description |
|---|---|
| `pose_image` | Full scene render as composed in the editor |
| `background_image` | Clean background plate, or black when no background is loaded |
| `scene_json` | Versioned scene metadata: camera, objects, lighting, lens, rig transforms, and control-pack summary |
| `prompt_hint` | Prompt guidance generated from camera, objects, rig state, and available controls |
| `width` / `height` | Render dimensions in pixels |
| `control_pack` | In-memory aligned control data for the Control Pack Expander |

| Expander output | Description |
|---|---|
| `shaded_mesh_image` | Clean shaded object/body render on black, without helpers, grid, floor, or background; intended for direct 3D-pose adapters |
| `openpose_image` | Exact model-projected OpenPose-style body and hand controls; no pose detector is used |
| `depth_image` | Linear camera-depth control image fitted to the visible scene objects; near is white and far is black |
| `normal_image` | Camera-space surface-normal control image |
| `color_id_image` | Stable instance-color visualization generated from exact object labels |
| `object_masks` | MASK batch in the object order documented by `control_pack_json` |
| `alpha_mask` | Combined foreground silhouette mask |
| `pose_keypoints_json` | OpenPose-compatible JSON with exact projected body and hand keypoints |
| `control_pack_json` | Binary-free manifest: object order, labels, dimensions, depth range, pass availability, and recommended use |

All expanded spatial outputs share the same dimensions and camera, so they can be routed independently into modern multi-ControlNet, adapter, regional-prompting, reference, or img2img workflows. `scene_json` uses schema `poser3d-scene/v1`; control metadata uses `poser3d-control-pack/v1`. Bone rotations are exported as quaternions (`[x, y, z, w]`) even though the editor UI presents X/Y/Z degree sliders; every rigged scene object carries its own `bone_pose`, so multiple characters restore independently. Scene metadata and control planes are sent automatically by auto-sync and with **Send to node** / **Send + Run**; there is no separate JSON export/import step.

#### Companion nodes

| Node | Purpose |
|---|---|
| **3D Poser | Control Pack Expander** | Expand `control_pack` into control images, masks, keypoints, and manifest JSON only when needed |
| **3D Poser | Mask Selector** | Select one object/body mask from `object_masks` by index or object name for masking, inpainting, or regional prompting |
| **3D Poser | Keypoint Formatter** | Convert exact projected keypoints into compact/OpenPose JSON, CSV, or `POSE_KEYPOINT` format for compatible controlnet-aux/OpenPose tooling |
| **3D Poser | Region Composer** | Composite `object_masks` into a stable instance-color region map plus region metadata |
| **3D Poser | Control Pack Info** | Inspect dimensions, object count, people count, available passes, and recommended wiring |

These nodes only format and route exact control data. They intentionally do **not** reimplement ControlNet application, sampling, Flux/SDXL/Anima adapters, IP-Adapter, or regional sampling; use the diffusion nodes you already prefer.

#### Recommended 2026 wiring patterns

- **Universal baseline:** `openpose_image` + `depth_image` into separate ControlNets. This is the safest cross-family spatial-control recipe.
- **Hard poses/occlusion:** add `normal_image` as an optional third control when OpenPose + depth is insufficient; do not assume more controls always improve results.
- **Direct 3D-body adapters:** use `shaded_mesh_image` only with an adapter specifically documented for shaded 3D-body input.
- **Backend-native control:** use the generated workflow templates in `workflows/` for Flux 3 Klein references, Krea 2 native pose control, MOSS region/depth control, Ming reference editing, and Anima shaded-mesh 3D-pose control.
- **Multi-object/multi-character identity:** use `object_masks`, `color_id_image`, or **3D Poser | Region Composer** with your preferred regional-prompting nodes.
- **Keypoint workflows:** use **3D Poser | Keypoint Formatter** when a node expects `POSE_KEYPOINT` or OpenPose JSON instead of a rendered control image.

Exact model choice remains workflow-dependent. Use current model cards for SDXL/Flux/Krea/MOSS/Ming/Anima control-type mappings rather than hard-coded community assumptions. In particular, Anima 3D-pose adapters expect `shaded_mesh_image`; Anima regional adapters are a separate color-layout mechanism and are not OpenPose or pose adapters.

#### Bounded output-method audit (2026-12-18)

These results come from the safe single-character audit scripts in `tools/` using the same exact pose at 1024x1024. They are wiring/compatibility results, not a quality benchmark.

| Output / route | Audit result | Recommended use |
|---|---|---|
| `shaded_mesh_image` | **Pass** with Anima LLLite; strongest shaded-body pose fidelity in the audit | Use only with a direct 3D-body/pose adapter such as `AnimaLLLiteApply` |
| `openpose_image` | **Pass** with Flux union OpenPose; best general-purpose single-control result | Use as the default general-purpose pose control; native Krea pose control should use the frozen-format `krea_pose_image` renderer |
| `depth_image` | **Pass with caveats** with Flux union Depth; valid image but weaker exact-pose adherence when used alone | Prefer as a secondary control with OpenPose, not the only pose control |
| `normal_image` | **Pass with caveats** with Flux union Normal; valid image and useful body-volume cue, but not exact enough alone | Optional secondary/tertiary control for difficult poses and occlusion |
| `color_id_image` | **Pass as a silhouette/segment cue** in the Flux union segment test, but it is not a semantic ControlNet segmentation palette | Prefer **Region Composer** or masks for identity/regional work; do not treat raw color IDs as universal segmentation semantics |
| `object_masks` | **Pass structurally**; in the single-body audit the one object mask is effectively the same silhouette as alpha | Use with **Mask Selector**, inpainting, or regional prompting; not a standalone pose control |
| `alpha_mask` | **Pass** in Flux inpainting; the audit replaced the person while preserving the forest background | Use for localized inpainting and subject replacement |
| `pose_keypoints_json` | **Partial**; `RenderPeopleKps` can redraw and generate from it, but the round trip is less faithful than direct `openpose_image` | Use for interpolation, diagnostics, or JSON-native tooling; prefer the direct OpenPose image for final image generation |
| `control_pack_json` | **Not a diffusion control**; it is a binary-free manifest with object order and pass metadata | Use for inspection, mask ordering, and workflow logic |

Two audit-specific compatibility notes:

- `SDPoseDrawKeypoints` is not currently compatible with Poser3D keypoints because Poser3D does not synthesize the 70-point face landmark array that node expects. Use controlnet-aux `RenderPeopleKps` with `render_face=False`, or preferably use the direct `openpose_image`.
- The `invert` option on native pose-control encoding is intentionally guarded and must remain disabled. Inversion turns the black control background white and corrupts the OpenPose color encoding, so it destroys the learned control signal rather than merely reversing depth polarity. Use a depth-specific pipeline for any inversion experiment.

#### Native Krea 2 pose control

The `3D/Pose/Control` pose-control nodes implement the pose-control idea inside ComfyUI's native model and sampler path. They intentionally do not use the standalone `Krea2PoseSampler` runtime or its node names.

- **3D Poser | Pose Control Loader** loads `krea2-pose-control\krea2-pose-control-mix025.safetensors` as native fused transformer LoRA patches on a Krea 2 `MODEL`.
- **3D Poser | Pose Control Encode** encodes the exact `krea_pose_image` from **3D Poser | Krea Pose Renderer** through the Krea/Qwen image VAE, normally sized from the target latent. The renderer intentionally uses the frozen Krea PoseBridge raster format rather than the thicker general-purpose OpenPose visualization.
- **3D Poser | Pose Control Apply** adds the encoded control latent through Krea's input projection while preserving ComfyUI memory management, quantized weights, optimized attention, and the normal `KSampler`.

Recommended graph:

```text
UNETLoader (Krea 2 fp8) -> Pose Control Loader -> Pose Control Apply -> KSampler
3D Poser control_pack -> Krea Pose Renderer krea_pose_image -> Pose Control Encode -> Pose Control Apply
target latent -> Pose Control Encode latent input
```

Use `workflows/3d-poser-krea2-native-pose-template.json` as the current template. This path avoids the standalone runtime's bf16 checkpoint expansion and duplicate Qwen text-encoder load. The control projection contribution is computed once per execution/device/dtype and reused across sampling steps rather than projected repeatedly. A bounded frozen-format PoseBridge regression passed on 2026-12-18 using `tools/run_krea_posebridge_regression.py`.

The pose-control artifact remains a third-party research artifact. Validate visual quality before production use; do not use the legacy standalone pose sampler as the performance baseline.

- **Flip Horizontal**: mirrors all spatial images, masks, and keypoint x coordinates consistently
- **Re-execution**: `fingerprint_inputs` forces re-evaluation on every queue run
- **No silent fallbacks**: queueing before any auto-sync/manual send fails with a clear node error instead of emitting a black frame
- **Auto-sync**: pushes editor changes into the node automatically; can be disabled in the dock
- **Workflow persistence**: pose, body variant, camera, resolution, lighting, lens, object transforms, active object selection, embedded custom GLB/GLTF assets, and background images serialize into ComfyUI workflow node properties and restore when the workflow is reloaded. Binary assets are workflow-only and are not emitted in backend `scene_json` outputs; embedding is capped at 16 MiB per asset and 24 MiB total to keep workflows usable
- **Send to node**: manually sends the current render and aligned control pack to the node via POST
- **Send + Run**: sends the current state, then queues the ComfyUI workflow
- **Save to /input**: exports the pose as `poser3d_pose.png` to ComfyUI's input folder
- **Offline runtime**: required Three.js files are vendored under `frontend/vendor/`; the editor does not depend on a CDN

---

## 📦 Installation and workspace layout

The canonical editable source for this workspace is:

```text
F:\CascadeProjects\Poser3D
```

`C:\Users\richk\CascadeProjects` is a directory junction to the same `F:\CascadeProjects` root. Treat either spelling as the same workspace, but prefer the canonical `F:\CascadeProjects` path.

ComfyUI discovers this package through `custom_nodes/Poser3D`, which is a junction to the canonical editable source. Restart ComfyUI after Python changes and find 3D Poser under `3D/Pose`. Only Poser3D node IDs, schemas, and `/Poser3D` routes are registered.

---

## 🔗 Data Flow

```
[3D Editor (iframe N)] ──(aligned PNG passes + scene/control JSON + node_id)──► [POST /Poser3D]
                                                                                         │
                                                                           Poser3D per-node state
                                                                                         │
                                                                          [ComfyUI Queue Prompt]
                                                                                         │
        ┌──────────────────────┬──────────────────────┬──────────────────────┬───────────┴───────────┐
 [pose/shaded images]   [openpose/depth/normal]   [object/color/alpha]   [scene/keypoint/control JSON]
        │                      │                      │                      │
 reference/img2img/     ControlNet/adapters      masks/regional/color    formatter/inspector/
 direct mesh adapters                          prompting workflows     metadata workflows
```

Each node's iframe learns its graph `node_id` from the host extension (a
postMessage handshake) and tags its pushes with it, so several 3D Poser
nodes on one canvas hold independent poses. Pushes without `node_id` fall back
to a shared slot so headless/external clients still work.

---

## 🗂️ Project Structure

```
ComfyUI-3D-Pose-Editor/
├── node.py            # Core ComfyUI node — outputs, image/control decoding, metadata normalization
├── companions.py      # Control-pack/mask/keypoint/region companion nodes
├── pose_control.py    # Native Krea 2 pose-control loader, encoder, and injection nodes
├── tests/             # Offline regression tests
├── __init__.py        # HTTP server routes (REST API)
├── web/
│   └── Poser3DUI.js   # ComfyUI LiteGraph integration (iframe injection)
├── frontend/
│   ├── index.html     # UI layout
│   ├── app.js         # 3D scene, OrbitControls, model loading, exports, scene metadata
│   ├── controlPasses.js# Aligned OpenPose/depth/normal/label control-pass rendering
│   ├── skeletonRig.js # Bone detection, selection, pose controls, saved pairs, rig metadata
│   ├── lensCamera.js  # Camera simulation, lens effects, lens metadata
│   └── style.css      # Glassmorphism design system
└── assets/
    ├── models/        # Persisted GLB/GLTF files
    └── characters/    # Built-in character presets
```

---

## 🛠️ Dependencies

- [Three.js r128](https://threejs.org/) — 3D rendering engine (vendored locally; no CDN dependency)
- [Python 3.x](https://www.python.org/) + Pillow, NumPy, PyTorch (via ComfyUI)
- [ComfyUI](https://github.com/comfyanonymous/ComfyUI) with **V3 node API** support (`comfy_entrypoint` / `io.ComfyNode`)

---

## 📄 License

Apache License 2.0 — see `LICENSE`. Modifications retain the upstream copyright/license notices and the bundled MakeHuman CC0 asset documentation.
