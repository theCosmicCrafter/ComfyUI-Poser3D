# Changelog

## v0.6.4-beta — 2026-12-30

### Added (Studio UI Redesign, Pop-Out Sync & Studio Tools)

- **Zero-Overlap 2-Row Tabbed Dock & Scene/Pose Accordions** (`frontend/index.html`, `frontend/style.css`, `frontend/modules/studioTools.js`, `frontend/skeletonRig.js`): reorganized the editor chrome into a compact 2-row tabbed dock (`Scene / Camera / Light / Backdrop`), collapsible Scene-hierarchy and Pose-Library accordions, and a centered `#camera-hud` pill.
- **Pop-Out Separate Browser Window Sync** (`frontend/app.js`, `web/Poser3DUI.js`): added **Pop Out ↗** full-screen posing with `BroadcastChannel("poser3d-window-sync")` + `sessionStorage` link persistence across ComfyUI reloads and one-click **Send** / **Send + Run** back to the originating ComfyUI node.
- **In-Editor Studio Tools** (`frontend/modules/studioTools.js`, `frontend/modules/lightingPresets.js`): added live **Control Pass Peek** with draggable **Split-Wipe**, interactive **3D Light & Shadow Gizmo**, one-click **Drop Floor** (`y=0`), **Multi-Character Staging Presets**, **Orthographic Camera** toggle, and color-gel presets (`golden_hour`, `cyberpunk_neon`, `moonlight_noir`).
- **Normalized `lighting_shadow` Exposure** (`frontend/controlPasses.js`): tuned ambient + key-light balance and expanded the floor shadow catcher (`120m`) so `lighting_shadow_image` renders with `0%` clipped highlights and crisp grounded floor shadows.

### Added (Directional Lighting & Cast-Shadow Control)

- **Interactive Key-Light Direction Controls** (`frontend/index.html`, `frontend/modules/lightingPresets.js`, `frontend/app.js`): added **Az (`-180°..180°`)** and **El (`5°..85°`)** sliders in the Lighting dock, widened the `dirLight` shadow frustum (`±7 m`) for full multi-character scenes, and serialized `key_direction` + `camera_relative` lighting metadata.
- **`lighting_shadow` Pass & `Poser3DControlPreprocessor` Output** (`frontend/controlPasses.js`, `node.py`, `companions.py`): renders matte-clay objects + shadow-catching floor using the scene's active studio lights and WebGL `PCFSoftShadowMap` shadows, exposed as slot 6 (`lighting_shadow_image`) on `Poser3DControlPreprocessor` (falling back to `shading_ao` when absent) and supporting `flip_horizontal`.
- **Camera-Relative Lighting Guidance in `prompt_hint`** (`frontend/modules/serialization.js`, `node.py`): emits `"Lighting guidance: directional key light from the ..., casting grounded shadows toward the ..."` (mirroring `left` ↔ `right` on `flip_horizontal=True`).
- **ComfyUI `example_workflows/` Standardization** (`example_workflows/`): migrated `workflows/` to `example_workflows/` for native ComfyUI **Browse Templates** discovery, added onboarding `Note` cards, zero-overlap topological layouts, `640×426` `.jpg` gallery thumbnails, and the new `3d-poser-zimage-lighting-shadow-relight-template.json`.

## v0.6.3-beta — 2026-12-30

### Added (Complete Scene Control & Zero-ML Preprocessor Suite)

- **Zero-ML `3D Poser | Control Preprocessor`** (`companions.py`): computes 3D-geometry-exact `soft_edge_image` (independent `character_edge_softness`, `prop_edge_softness`, `prop_edge_weight`, and `edge_gain`), `shaped_depth_image` (`full_scene`, `foreground_only`, `full_scene_inverted`, `foreground_only_inverted`, plus `depth_gamma`), `shaped_normal_image` (`opengl_y_up` / `directx_y_down`), `semantic_seg_image` (ADE20K palette with `wall_and_floor` or `black` background), `shading_ao_image` (relight/tile AO pass), and `shaped_openpose_image` with optional **`BODY_25` 6-point foot landmarks** (`openpose_feet`).
- **Horizon-free `edge_control_image`** (`companions.py`, `frontend/controlPasses.js`): appended white-on-black Canny/Union edge pass on `Poser3DControlPackExpander` derived from `line_art_image` without artificial floor/horizon seams.
- **Camera-angle & spatial accuracy upgrades** (`frontend/controlPasses.js`, `frontend/modules/serialization.js`, `node.py`):
  - Camera-relative facing labels (`front`, `rear three-quarter`, `back`, `left/right profile`) emitted in `prompt_hint` and scene metadata.
  - Back-facing and pixel-clipped OpenPose visibility gating so occluded or back-turned limbs do not project phantom front-facing skeletons.
  - Head-bone-aware OpenPose eye/ear/nose projection tracking neck/head bone glance orientation.
  - Continuous perspective frustum floor depth (`depthFloorEnabled`) giving Z-Image and Flux depth ControlNets clean ground-plane grounding.
- **4-Region `Poser3DFramingConditioning`** (`companions.py`): extends subject/background framing lock with optional `region_2_mask` / `region_2_cond` and `region_3_mask` / `region_3_cond` plus `global_cond` bleed control.
- **3D WebGL Optical Flow (`optical_flow`)** (`frontend/controlPasses.js`, `frontend/modules/sequenceTimeline.js`, `sequence_store.py`, `companions.py`): dense Middlebury HSV frame-to-frame camera + mesh motion vectors exported alongside `openpose`, `depth`, `normal`, `shaded_mesh`, and `line_art` into `Poser3DSequenceBatch`.
- **Sample workflow templates & public showcase** (`workflows/`, `docs/images/`): added `3d-poser-full-scene-obj-preprocessor-template.json`, `3d-poser-flux-preprocessor-suite-template.json`, and `3d-poser-video-optical-flow-sequence-template.json`, upgraded `3d-poser-control-pack-validation.json`, `3d-poser-zimage-turbo-fun-controlnet-template.json`, and `3d-poser-zimage-framing-locked-template.json` to wire `Poser3DControlPreprocessor`, and added full-scene `.obj` + furniture preset showcase renders in `docs/images/`.

## v0.3.0-beta — 2026-12-19

### Added (Editor & Architecture)

- **Animation clip scrubber** (`frontend/modules/animationScrubber.js`): clip selector, play/pause, and timeline slider for imported GLB/FBX rigs with embedded `AnimationClip`s; seeks deterministically, pauses on export/lock, and participates in undo/redo.
- **Interactive bone-mapping UI** (`frontend/modules/boneMappingUI.js`): **Map bones…** button and modal in **Scene hierarchy** for assigning the 15 canonical OpenPose joints on custom rigs without DevTools scripting, with completeness status badges and lock enforcement.
- **Head / gaze look-at target** (`frontend/modules/constraints.js`): **Look at** / **Clear gaze** controls aiming neck and head bones toward the camera or another scene object with clamped yaw (`±65°`) and pitch (`±35°`), rest-pose base-quaternion stability, workflow serialization, and undo/redo support.
- **Portable pose JSON export/import** (`frontend/modules/poseTransfer.js`): **Export JSON** and **Import JSON** in the Pose Library supporting `poser3d-pose/v1` single poses and `poser3d-pose-library/v1` libraries, plus `window.SkeletonRig` transfer APIs.
- **Frontend modularization & CI**: extracted `frontend/modules/` (`materialsAndAssets.js`, `constraints.js`, `diagnostics.js`, `serialization.js`, `history.js`, `bootstrap.js`, `posePresets.js`, `animationScrubber.js`, `boneMappingUI.js`, `poseTransfer.js`), unified `?v=0.3.0` cache-busting, added `.github/workflows/ci.yml`, `tests/test_frontend_modules.py`, and the offline Playwright runner `tools/run_frontend_tests.py`.

### Nodes 2.0 host compatibility

#### Fixed / hardened

- The host-node **Check last send** button is capped at its intended compact height in the current ComfyUI DOM-widget layout system; the embedded editor iframe is the only uncapped growable row.
- Added dual-renderer smoke coverage for classic LiteGraph and Nodes 2.0/Vue node creation, editor iframe layout, node-id handshake, direct/interactive resize guards, undersized workflow restore, scene-state restoration including limb-bone quaternions, last-send reporting, backend object registration, iframe pointer interaction, screenshots, console errors, and unexpected 404s.
- Corrected stale Flux OpenPose/depth template wiring so the checkpoint VAE output connects to the optional `vae` inputs of both `ControlNetApplyAdvanced` nodes instead of dangling at widget slots; workflow template link integrity is now regression-tested.

### Floor and lying pose expansion

#### Added

- Measured floor/recumbent presets: **Lying Prone**, **Lying on Back**, **Lying on Side**, and **Floor Sit / Cross-Legged**, plus diffusion-readable side/three-quarter variants for prone, supine, and cross-legged compositions.
- Dynamic reach-aware IK target resolution for extended prone/supine legs so adult, realistic, and child body proportions use their own measured reach rather than hard-coded limb lengths.
- Browser coverage for floor-contact anatomy, readable screen-space silhouettes, body-switch pose restoration, cross-body variants, and in-frame 18-keypoint floor-pose control capture.

#### Fixed / hardened

- Prone/supine foot orientation, supine spine flattening, side-lying height, and cross-legged hip height were tuned with CPU-skinned surface probes rather than object bounds that ignore skinned deformation.
- Body switching no longer loses a newly applied pose when an asynchronous replacement body finishes loading.

### Interaction expansion

#### Added

- Editor-scoped undo/redo for pose, object, camera, resolution, imported-asset, background, and scene-constraint transactions, including bounded restoration of deleted/replaced assets without embedding large assets in every history entry.
- Hand-shape presets for Open, Relaxed, Fist, Point, and Thumbs Up, plus deterministic one-click pose mirroring.
- Frame-selected, frame-all, and fit-to-background navigation/output controls.
- Analytic two-bone IK with segment-length preservation, overreach clamping, manual-bone-map support, lock handling, and iterative fallback for irregular chains.
- Render-camera lock/separation with a frustum helper and output-preview inset so editor inspection does not accidentally change output framing.
- Bone attachments for props, hand/foot contact pins, character layout aids, constraint residuals, diagnostics, serialization, and undo/redo integration.

#### Fixed / hardened

- Finger articulation now uses measured per-finger hinge/spread axes transformed into each parent bone frame, correcting distal twisting and improving fist, point, and thumbs-up anatomy.
- Pose restoration verifies actual limb-bone transforms rather than relying only on pose labels.

### Scene building and spatial metadata

#### Added

- Projected per-object spatial metadata in scene/control metadata: world bounds, screen-space pixel bounds, normalized bounds, projected corners, approximate depth range, visibility, stable object id, character index, and semantic tag.
- **3D Poser | Scene Data** companion node with typed width, height, aspect, object/person/rig/character counts, validation summary, and spatial JSON outputs.
- Stable additive object metadata: `object_id`, `semantic_tag`, `role`, `description`, `locked`, and `primitive_type` in scene metadata and control manifests.
- Scene hierarchy Tag/Role/Description fields and object locking. Locked objects remain selectable but cannot be dragged, faced, scaled, body-replaced, moved by whole-object gizmos, or posed through the rig.
- Simplified top-down **Plan view** with object labels, half-unit grid snapping, and serialized `scene_building` metadata.
- Box, sphere, cylinder, and plane layout primitives for placement/occlusion blocking, including workflow serialization and control/spatial metadata.
- **Asset restore issues** panel naming objects/backgrounds that cannot be restored and why, including non-portable external `.gltf` dependency warnings.

#### Fixed / hardened

- Horizontal flip remaps projected spatial bounding boxes, normalized boxes, centers, and corners without mutating the source control bundle.
- Scene hierarchy is offset from the camera lens panel so expanded object metadata controls remain clickable instead of being occluded.

### Materials and pre-skinned passthrough

#### Added

- Reversible **Keep skins/materials** scene mode: imported materials/textures are preserved by default, while neutral clay remains available as a non-destructive display mode.
- Per-asset compatibility reports covering meshes, skinned meshes, bones, materials, textures, animation clips, pre-skinned status, keypoint completeness, missing joints/hands, and portability warnings.
- Expanded bone-name normalization and aliases for common Mixamo, MakeHuman, VRoid/ReadyPlayerMe-style, Blender/UE-style skeletons.
- Partial-rig OpenPose export: usable core joints are emitted while missing joints are zero-confidence and explicitly reported instead of silently dropping the person.
- Serialized per-object manual canonical-bone maps, exposed initially through `window.Poser3DBoneMapping` and restored with workflows.
- FBX and OBJ import through vendored Three.js loaders; FBX targets Mixamo-style pre-skinned characters and applies FBX unit metadata so centimeter-native rigs arrive at meter-scale scene size, while OBJ imports static objects.
- Persistent model upload handling now preserves the original `.glb`, `.gltf`, `.fbx`, or `.obj` extension instead of treating every upload as GLB.
- Imported original materials are no longer mutated for editor display; clay mode uses a separate shared override material instead.
- Imported model node transforms are no longer overwritten during initial centering; Poser3D uses its own alignment wrapper around the imported scene instead.

#### Fixed / hardened

- Control-pass rendering uses deterministic traversal order so display-material mode cannot alter shaded/depth/normal alignment through renderer material sorting.
- Workflow asset restore uses the correct loader for embedded GLB/GLTF/FBX/OBJ data.
- Model upload creates the runtime `assets/models` directory when absent instead of failing a first clean install upload.
- Last-send diagnostics now distinguish stored-send validation counts from current-editor preflight counts.
- Vendored `fflate` is patched from 0.6.9 to 0.6.11 so the FBX import dependency is outside the documented ZIP64 denial-of-service affected ranges (GHSA-px8p-9vwx-vf98).

### Diagnostics

#### Added

- Pre-send validation with structured errors/warnings for empty scenes, invalid dimensions, missing rigs/skinning, partial keypoint mapping, stale-sync risk, control-capture failure, and portable-asset concerns.
- Last-send diagnostics in the embedded editor plus a compact **Check last send** host-node widget.
- `GET /Poser3D/Status` backend memory inspection without exposing image payloads.
- Send reports embedded in scene metadata and surfaced through `3D Poser | Control Pack Info` when present.
- `docs/LLM-GUIDE.md` for agent/automation operating procedures, wiring semantics, custom-rig expectations, and failure triage.

#### Fixed / hardened

- **Send + Run** now blocks queueing when validation or control capture reports errors instead of silently using a bad/stale control state.

## v0.2.0-beta — 2026-12-19

### Added

- Smooth, sex-neutral **Child adjustable** mannequin built from the same CC0 MakeHuman base mesh, skeleton, and skin weights.
- Child-size slider scaling the selected child mannequin from 70% to 110% while preserving ground contact and serializing scale into workflow metadata.
- Mixed adult/child multi-character body-variant replacement with independent pose preservation.
- Child asset provenance, deterministic rebuild inputs, byte hash, and editor documentation.

### Fixed / hardened

- Character-scale changes now keep the feet grounded and synchronize the visible child-size control after scene restore or selection changes.
- Cross-boundary adult/child body replacement resets to the appropriate default scale instead of inheriting an adult-sized transform.

## v0.1.0-beta — 2026-12-18

### Added

- Multi-character editor controls for 0–4 independent built-in mannequins.
- Whole-object facing/yaw controls with front, three-quarter, side, and back presets.
- `Seated (three-quarter)` pose preset for readable adult seated OpenPose controls.
- First-run quick-start overlay and clearer editor onboarding.
- Exact visible-character count and facing semantics in `prompt_hint` metadata.
- Camera-aligned control-pack outputs: shaded mesh, OpenPose, depth, normal, color ID, alpha mask, object masks, keypoints, and metadata.
- Companion nodes for control expansion, masks, keypoint formatting, region composition, and Krea PoseBridge rendering.
- Native Krea pose-control Loader/Encode/Apply node path using normal ComfyUI memory management and `KSampler`.
- Drag-and-drop example workflows for control-pack validation, Flux union, Krea, Anima, MOSS, Flux 3 Klein, and Ming.
- Community-facing README, control-pack documentation, validation notes, showcase imagery, and reproducible release-image capture utility.
- Smooth stylized MakeHuman CC0 female/male default bodies, plus realistic female/male optional variants, all with full finger joints and documented hashes/provenance.

### Fixed / hardened

- Native pose-control inversion now fails fast instead of silently corrupting color-encoded control input.
- Scene hierarchy active-item highlighting now stays synchronized for programmatic selection changes.
- Pose-preset validation is measured before whole-character rigid rotation so rotated aliases report accurate fit.
- Pose targets are calibrated against the bundled CC0 skeleton proportions; all built-in pose presets now validate within tolerance.
- Test discovery can run outside the original development machine through `POSER3D_COMFY_ROOT` and `POSER3D_POSE_ARTIFACT`.

### Known beta limitations

- OpenPose does not encode facing direction; use the facing control plus generated prompt semantics.
- Strict scene-count control can still fail in crowd-inviting prompts because diffusion models may add uncontrolled background people.
- Dark scene prompts remain model/prompt-sensitive and are not solved by pose control alone.
- The editor emits scene-state control planes, not animation sequences.
- Backend workflow templates require external models and third-party ComfyUI nodes that are not bundled.
