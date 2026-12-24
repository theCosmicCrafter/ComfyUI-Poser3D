# 3D Poser LLM Operating Guide

This guide is for AI agents and automation that operate 3D Poser inside ComfyUI. It describes the reliable control flow, what each output means, and how to diagnose common failures without guessing.

## Core operating model

3D Poser is stateful. The browser editor owns the scene; the ComfyUI node only executes the last scene committed to backend memory.

Never assume that what is visible in the editor is what ComfyUI will use. Always use one of these commit paths before queueing:

1. Let auto-sync finish after the final edit.
2. Click **Send to node** for an explicit commit.
3. Click **Send + Run** to commit and queue in the correct order.
4. Automation may POST the editor state to `/Poser3D`, but browser UI automation is normally easier and safer.

After a send, verify with:

```http
GET /Poser3D/Status?node_id=<comfy-node-id>
```

The status response intentionally excludes image payloads. It reports:

- `has_pose` and `has_background`
- `width` / `height`
- `object_count` / `people_count`
- captured pass names
- `sent_at`
- validation errors and warnings
- a concise human-readable `summary`

If `has_pose` is false, do not queue the workflow. Open the editor, build or restore the scene, send it, then re-check status.

## Reliable operating procedure

### 1. Inspect the node state first

Before changing anything, call `/Poser3D/Status?node_id=<id>`. If the node ID is unknown, the endpoint can be queried without `node_id`, but that uses the global fallback memory slot and is less precise in workflows containing multiple 3D Poser nodes.

Treat these as blockers:

- `has_pose: false`
- validation `errors` containing any entries
- dimensions that do not match the workflow expectation
- `object_count` or `people_count` inconsistent with the requested scene

Treat warnings as triage signals, not automatic failures.

### 2. Build or restore the scene in the editor

Use the editor UI in this order:

1. Choose output width and height.
2. Set **Characters** to the intended number of built-in characters.
3. Select one character at a time in **Scene hierarchy**.
4. Choose its body variant with **Body**.
5. Apply a pose preset, then refine bones or IK targets.
6. Use **Move object** for ground placement; hold Shift before dragging for height.
7. Use **Facing / yaw** for whole-object orientation.
8. Use **Plan view** for top-down layout when precise X/Z placement matters; **Snap grid** quantizes plan-view dragging to half-unit coordinates without changing the underlying scene-coordinate system.
9. Use **Lock object** for objects that must remain selectable but immune to accidental dragging, facing, scaling, body replacement, whole-object gizmo movement, or rig edits.
10. Add box/sphere/cylinder/plane primitives only as simple layout blockers or occluders; they are not a modeling system.
11. Use undo/redo for editor transactions when correcting pose or layout mistakes; do not rely on ComfyUI graph undo for editor-internal pose edits.
12. Use hand presets and mirror pose as deterministic starting points, then refine with bones or IK targets.
13. Use frame selected/frame all for navigation, and lock the render camera before inspection moves that must not alter output framing.
14. Attach props only after placing them in the desired relative position; the attachment preserves that bone-local offset.
15. Pin hand/foot contacts when a contact point must survive subsequent pose edits, then inspect residual diagnostics instead of assuming exact contact.
16. Use **Look at** / **Clear gaze** (`window.Poser3DConstraints.setLookAt` / `clearLookAt`) to aim neck and head toward `camera` or `object:<id>` without manual bone twisting.
17. For imported rigs with embedded animation clips, use the **Animation clip** scrubber (`window.Poser3DAnimation`) to freeze a frame before refining bones/IK.
18. For custom rigs with `partial` or `none` keypoint completeness, open **Map bones…** (`window.Poser3DBoneMappingUI`) to map canonical joints visually, and use **Export JSON** / **Import JSON** (`window.SkeletonRig.exportCurrentPoseJSON` / `importPoseJSON`) to share poses.
19. Repeat for each character.
20. Add a background plate only when the workflow intentionally uses it.

For seated poses, prefer **Seated (three-quarter)** or rotate the character to roughly 45°/side-facing. OpenPose does not encode whether a person faces toward or away from the camera; metadata and prompt wording can help, but the raster control itself is direction-ambiguous.

For floor and recumbent layouts, use the floor/lying presets as measured starting points: **Lying Prone**, **Lying on Back**, **Lying on Side**, and **Floor Sit / Cross-Legged**. Prefer **Lying Prone (side view)**, **Lying on Back (side view)**, or **Floor Sit / Cross-Legged (three-quarter)** for diffusion-oriented controls because the rotated variants preserve clearer silhouettes and limb separation than end-on projections. After applying any preset, frame the character before capture; floor poses occupy a wider horizontal footprint than standing poses.

### 3. Validate before sending

Click **Last send** in the editor. The panel combines local validation with the backend's last received state.

Errors that must be fixed before queueing:

- no visible scene objects
- invalid render dimensions
- renderer or control-capture failure

Warnings to review:

- no rigged or skinned object visible
- rigged objects produce no OpenPose people
- partial OpenPose keypoint mapping
- auto-sync disabled
- a send currently in flight
- custom `.gltf` assets that may not be portable
- portable asset data omitted because of workflow-size limits
- missing node identity in standalone/test contexts

### 4. Commit once, then verify once

Use **Send + Run** for normal interactive work. Automation that does not click **Send + Run** should:

1. trigger **Send to node** or POST `/Poser3D`
2. wait for completion
3. call `/Poser3D/Status`
4. confirm dimensions/counts/passes and zero validation errors
5. only then queue the ComfyUI prompt

This prevents the classic stale-frame race where ComfyUI executes the previous scene.

## Output wiring guide

The main **3D Poser** node emits a pose reference image, optional background, scene metadata JSON, prompt hint, dimensions, and a control pack. Use **3D Poser | Control Pack Expander** to expand the control pack.

### Baseline pose control

For most SD1.5/SDXL/Flux-style workflows:

1. connect `openpose_image` to an OpenPose-compatible ControlNet branch
2. connect `depth_image` to a depth-compatible ControlNet branch
3. keep strengths independent and moderate
4. reduce depth strength if results become stiff or overly constrained

### Optional geometric control

Use `normal_image` as a third cue only for difficult occlusion, overlap, twisting, or foreshortening. More controls are not automatically better.

Use `line_art_image` only for line-art/edge-aware adapters or deliberate silhouette guidance; it is not a replacement for `openpose_image`.

### Direct mesh/body adapters

Use `shaded_mesh_image` only for adapters trained on shaded 3D body or mesh input, such as compatible Anima 3D-pose adapters. Do not feed it into an OpenPose or depth ControlNet.

### Masks and regions

`object_masks` is a MASK batch. Its order is defined by `control_pack_json.objects[].mask_index`.

Use:

- **3D Poser | Mask Selector** for one object by index or name
- **3D Poser | Region Composer** for color-region workflows
- `alpha_mask` when the entire foreground should be inpainted or composited

### Structured keypoints

Use **3D Poser | Keypoint Formatter** when downstream nodes expect OpenPose JSON or a `POSE_KEYPOINT` object instead of raster images.

Use **3D Poser | Krea Pose Renderer** for the native Krea pose-control route. It renders the exact projected keypoints in the thin-line format expected by that pose-control pipeline.

### Scene/object metadata

Scene objects have stable additive metadata: `object_id`, `semantic_tag`, `role`, `description`, `locked`, and optional `primitive_type`. Use these fields for automation, ordering, regional logic, and reproducibility. Do not assume they directly influence a diffusion model.

Objects with morph targets also carry `morph_target_weights`: normalized shape-key weights in the inclusive 0–1 range. Additive `morph_target_mesh_weights` entries preserve exact finite per-mesh weights for scene/history restore when animation or imported state leaves same-named keys non-uniform or outside the normalized UI range; automation should normally read and write the grouped `morph_target_weights` instead. The editor exposes them as **Shape keys** sliders and provides `window.Poser3DMorphTargets.discover(item)`, `apply(item, weights)`, `reset(item)`, and `serialize(item)` for deterministic automation. Treat missing names as unsupported for that object rather than inventing fallback keys.

Canonical humanoid objects can carry `proportions`: normalized rest-relative body-shaping values for `height`, `headSize`, `shoulderWidth`, `armLength`, `legLength`, `torsoLength`, `adultChild`, per-limb thickness fields, and `handScale`; `limbThickness` is a compatibility fallback when per-limb thickness values are absent. The editor exposes compact **Proportions** sliders and `window.Poser3DProportions.apply(item, values)`, `reset(item)`, `normalize(values)`, `effective(values)`, and `serialize(item)`. Use `force: true` only for workflow/history restore of locked objects. Leg-length edits preserve grounded foot contact by adjusting root height; exact workflow/history restore passes `groundFeet: false` so serialized object placement remains authoritative. Missing `proportions` means a legacy scene: restore exact bone transforms and do not invent or rewrite proportion state.

Autopose-lite is an editor interaction layer rather than serialized scene state. `window.Poser3DAutoposeLite.measure(item)` returns an approximate joint-weighted center of mass, grounded-foot support hull, closest supported X/Z point, and balance classification; `settings.enabled`, `plantFeet`, `showOverlay`, and `bodyFollow` are runtime editor controls only. Do not write autopose toggles into workflows or assume they alter existing poses: enabling them affects subsequent direct mesh drags through deterministic planted-foot, torso-follow, and balance correction passes.

Projected spatial metadata lives in scene metadata and control manifests. It uses output-pixel coordinates with a top-left origin and continuous bounding-box edges. Use it for spatially aware workflow logic, crop/mask decisions, object ordering, or external orchestration. It is metadata, not a diffusion control image.

Use **3D Poser | Scene Data** when automation needs typed dimensions, aspect ratio, object/person/rig/character counts, validation summary, or spatial JSON without manually parsing full `scene_json`.

### Metadata is not diffusion input

`scene_json`, `control_pack_json`, and `pose_keypoints_json` are structured metadata/interoperability outputs. Do not connect them to ControlNet image inputs. Use image, mask, or tensor outputs for diffusion control.


## Interaction automation APIs

Prefer UI actions for normal operation. When browser automation needs deterministic control, these editor APIs are available:

```js
window.SkeletonRig.applyHandPreset("Fist", "left");
window.SkeletonRig.mirrorPose();
window.SkeletonRig.solveIKTarget("lefthand", [x, y, z], { itemId });
window.Poser3DFraming.frameSelected();
window.Poser3DFraming.frameAll();
window.Poser3DFraming.fitToBackground();
window.Poser3DCamera.setLocked(true);
window.Poser3DConstraints.createAttachment(propObjectId, "left_hand", { hostObjectId });
window.Poser3DConstraints.pinContact("left_foot", [x, y, z], { objectId: hostObjectId });
window.Poser3DConstraints.diagnostics();
```

Operational rules:

- `solveIKTarget` returns `{ ok, method, error, clamped, bone }`; `method: "analytic"` is the deterministic two-bone path and `iterative-fallback` indicates the irregular-chain fallback.
- Locked objects reject rig, attachment, and contact mutation. Inspect the returned `reason` rather than retrying blindly.
- Render-camera lock affects output captures, not editor navigation. Verify `window.Poser3DCamera.isLocked()` and metadata `render_camera.locked` when camera invariance matters.
- Constraint residuals are diagnostics. A small residual can still be visually acceptable; a zero residual means the deterministic solver reached the target in scene units, not that physics/contact deformation occurred.
- Constraints and layout aids are safe layout metadata. Do not use them to infer or generate sexual interaction content.

## Material and asset semantics

Bundled stylized mannequins use deliberately neutral source materials. Realistic optional variants retain their authored realistic material colors when **Keep skins/materials** is on; switching to clay display neutralizes all scene materials for layout inspection without altering the imported assets.

Custom GLB/GLTF/FBX/OBJ imports are preserved as loaded by three.js. Poser3D does not intentionally re-skin, re-bind, rename bones, strip animations, mutate original material properties, or replace custom model materials. **Keep skins/materials** defaults on; clay mode is reversible scene-level display state. Control passes still use deterministic controlled override materials because OpenPose/depth/normal/label passes are semantic control planes, not beauty renders.

Prefer self-contained `.glb` files. External `.gltf` files can depend on sibling `.bin` and texture files that are not automatically portable inside a ComfyUI workflow. FBX is primarily for Mixamo-style pre-skinned humanoids. Poser3D applies FBX unit metadata through an outer conversion wrapper, so centimeter-native rigs should arrive at meter-scale scene size without internal re-skinning or bone rewriting; external FBX texture references may still be unavailable from browser blobs/workflow embeds. OBJ is a static-object format and companion `.mtl` material libraries are not currently loaded. Imported objects carry an asset report with bone/skinned-mesh/material/animation counts, keypoint completeness, missing joints, coordinate scale, and portability warnings.

When restore cannot reconstruct a model or background from workflow data, inspect the **Asset restore issues** panel in Scene hierarchy. It names the missing object and gives the embedding/portability reason; do not treat the resulting absent object as a diffusion-backend failure.

## Custom rig expectations

A custom humanoid rig can produce OpenPose-style output when its bones are recognizable through Poser3D's supported aliases. Best results come from rigs with conventional hips/spine/neck/head, shoulder/arm/hand, and leg/foot chains.

Important limitations:

- Non-humanoid props do not produce OpenPose people, but still appear in depth, normal, shaded, label, mask, and alpha passes.
- Rigs without skinned meshes can move bones/helpers without deforming visible geometry.
- Partial bone-name matches can produce partial keypoint mapping warnings.
- Hand keypoints require finger bones.
- Facial keypoints are coarse orientation approximations, not expression capture.
- Poser3D accepts GLB/GLTF/FBX/OBJ assets; OBJ files are static objects, and FBX support is aimed at conventional pre-skinned characters rather than every possible FBX construction.

When aliases are insufficient, automation can use the serialized manual bone-map data model:

```js
window.Poser3DBoneMapping.set(objectIdOrName, {
  hips: "ActualHipsBone",
  neck: "ActualNeckBone",
  head: "ActualHeadBone",
  left_shoulder: "ActualLeftUpperArm",
  left_elbow: "ActualLeftForearm",
  left_wrist: "ActualLeftHand",
  left_hip: "ActualLeftThigh",
  left_knee: "ActualLeftShin",
  left_ankle: "ActualLeftFoot"
  // matching right-side keys as needed
})
```

The normalized map is stored as `bone_map` in that object's workflow metadata and is restored with the scene. It augments automatic aliases; it does not rename bones or alter the imported rig.

When a custom rig fails, inspect the validation warning and asset report first. Do not assume the diffusion backend is at fault.

## Multi-character semantics

The **Characters** selector controls only built-in mannequins, up to four. Custom uploaded models remain ordinary objects and are not counted by that selector.

Every visible rigged object can become a separate OpenPose person on one aligned canvas. The exact-count prompt hint is derived from visible built-in characters. Hidden objects are excluded.

Character facing is explicit scene metadata, but OpenPose images do not encode front/back direction. For important orientation, use a combination of:

- unambiguous pose silhouette
- camera angle
- facing metadata in `scene_json` / keypoint entries
- prompt wording
- depth/normal secondary controls

## Failure triage

| Symptom | Most likely cause | Correct action |
|---|---|---|
| `has_pose` false | scene never sent or ComfyUI restarted | open editor, send scene, re-check status |
| Generated image uses old pose | queued before send completed | use Send + Run or verify status before queueing |
| OpenPose image empty | no compatible rigged object visible | inspect validation warnings and bone compatibility |
| Skeleton incomplete | partial bone mapping or missing finger bones | inspect partial-keypoint warning; use object/depth controls if appropriate |
| Dimension mismatch error | resolution changed after last send | re-send current editor state before queueing |
| Extra/missing people | wrong character count or hidden-object confusion | check `object_count`, `people_count`, exact-count prompt hint, and scene hierarchy visibility |
| Person faces wrong direction | OpenPose front/back ambiguity | use three-quarter/side view, facing metadata, prompt guidance, or depth/normal cues |
| Workflow works locally but not elsewhere | external `.gltf` resources or omitted portable asset | repack as self-contained `.glb` or include required assets |
| ControlNet output ignores pose | wrong control image for adapter | verify openpose vs depth vs shaded-mesh wiring |
| Result is stiff or overconstrained | too many/too strong controls | reduce depth/normal strength or shorten control scheduling |
| Status endpoint returns 404 after update | Python node code requires ComfyUI restart | restart ComfyUI and retry |

## Automation safety rules

- Do not cancel, reorder, or mutate ComfyUI jobs owned by another process.
- Do not run GPU-heavy validation merely to inspect metadata; `/Poser3D/Status` is non-rendering and cheap.
- Do not assume a POST response means downstream diffusion has run; it only means the node memory was updated.
- Do not use the global fallback memory slot as a reliable multi-node synchronization mechanism.
- Keep original user assets recoverable. Do not overwrite or delete imported models as part of diagnostics.
