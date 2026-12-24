# Validation notes

These notes summarize the bounded validation performed during the v0.x beta hardening passes. They are development evidence, not benchmark guarantees.

## Environment

Validation ran on a single local ComfyUI installation with an RTX 5090-class GPU, a Flux-family checkpoint, and a Flux union OpenPose/depth ControlNet. The graph used 16 sampling steps with chained OpenPose and depth controls. Backend-specific template timing depends on the selected checkpoint, adapter, sampler, scheduler, resolution, and control stack.

## Multi-character matrix

The final corrected matrix contained 60 successful image generations:

| Character count | Success | Mean execution | Dimension errors |
|---|---:|---:|---:|
| 1 | 15/15 | 18.52 s | 0 |
| 2 | 15/15 | 17.00 s | 0 |
| 3 | 15/15 | 18.20 s | 0 |
| 4 | 15/15 | 18.32 s | 0 |

| Resolution | Success | Mean execution | Dimension errors |
|---|---:|---:|---:|
| 1024×1024 | 20/20 | 22.87 s | 0 |
| 1024×720 | 20/20 | 16.05 s | 0 |
| 720×960 | 20/20 | 15.11 s | 0 |

Overall mean execution was about 18.01 seconds/image, with a median of 16.53 seconds. Excluding the first cold-start generation, the mean was about 17.66 seconds.

## Observed strengths

- Controlled foreground characters were not missing or merged in inspectable outputs.
- Walking, waving, hands-on-hips, and single-person dance poses generally tracked their control skeletons.
- The corrected 3/4-character portrait lane fixed edge cropping by using tighter placement and wider camera framing.
- Rotating seated characters about 45° produced a clearer adult seated silhouette than a straight front-projected seated skeleton.

## Observed limitations

- OpenPose does not encode facing direction. Several otherwise correct poses rendered as rear-facing figures.
- Strict exact scene counts can fail in crowd-inviting prompts because models may add uncontrolled background people.
- A straight front-projected seated pose can read as a small or crouching figure in crowded scenes. Use `Seated (three-quarter)` or explicit 45°/side facing.
- Dark scene prompts remained model-sensitive. Forest, alley, library, theater, and cabin prompts accounted for most underexposed outputs.
- Stronger lighting text did not reliably rescue night alley/cabin scenes; use lighting-specific controls or post-exposure correction when needed.

## Output-route audit

Bounded safe-for-work tests established these routing recommendations:

- `shaded_mesh_image`: strong direct input for compatible 3D-body adapters.
- `openpose_image`: best general-purpose pose control.
- `depth_image`: valid but weak alone; use as a secondary control.
- `normal_image`: optional body-volume cue.
- `line_art_image`: optional edge/line-art cue derived from aligned normals, depth silhouettes, object occlusion boundaries, and depth discontinuities.
- `color_id_image`: useful silhouette/segment cue for compatible region workflows.
- `object_masks` and `alpha_mask`: structurally correct for regional prompting and inpainting.
- `pose_keypoints_json`: useful for structured tooling, but round-tripping is less faithful than direct OpenPose raster control.
- `control_pack_json`: metadata only; never feed it to diffusion control inputs.

Morph-target/shape-key weights affect the shaded, depth, normal, label, and line-art passes, serialize as normalized object metadata plus exact per-mesh weights, and restore through scene/history state. Control-pass spatial bounds and depth normalization replicate the renderer-selected morph slots for the current weights, including the lower four-slot limit only on meshes actively using authored morph normals.

Proportion controls are browser-regressed for controlled arm/leg/torso length ratios, isolated shoulder widening, head/per-limb thickness changes, adult-child effective scaling, manual pose/hips-position/bone-scale preservation, exact limb lengths under bent poses and thickness edits, grounded-foot behavior during leg-length edits, selective single-bone reset preservation, reset persistence after pose resets, workflow serialization/restoration, undo/redo, object-lock disabling, hidden non-humanoid panels, compact layout, spatial skinning response, legacy scenes without proportion metadata, and clean browser consoles.

Autopose-lite is browser-regressed for support-hull/center-of-mass measurement, overlay visibility and capture exclusion, planted feet during pelvis drags, repeated-solve position/rotation determinism at hips and spine, torso body-follow, one-foot balance correction, contact-pin coexistence, planted-knee pole anchoring, mirrored-limb symmetry/determinism, capped-joint single-pass rotation, proportioned-leg coexistence, real pointer-drag undo/redo transaction shape, hidden/locked object opt-out, and clean browser consoles.

## Krea pose-control regression

The native Krea path was regression-tested end to end using the thin-line PoseBridge raster. A bounded validation generation completed in about 17 seconds after the native loader/encoder/apply path was wired. This validated correctness of the integration, not steady-state throughput.

## Asset replacement validation

The approved MakeHuman CC0 bodies were integrated after browser inspection of front, side/back, detail-closeup, and walking-deformation sheets. The final detailed variants contain 13,380 vertices and 49 joints including finger bones. `tools/build_body_assets.py` rebuilt all five detailed variants byte-for-byte to the SHA-256 values documented in `assets/characters/README.md`.

The editor pose-preset targets were recalibrated for the CC0 limb proportions. All built-in pose validations passed before the release screenshots were recaptured; release capture produced three aligned people with no browser console errors.

## Child mannequin validation

For v0.2.0-beta, browser automation validated all 17 built-in pose presets on each of the five detailed body variants: female/male stylized, female/male realistic, and child adjustable. Every variant reported 49 bones and zero failed presets. The child body loaded at the default 82% scale, remained grounded when adjusted to 96%, serialized the adjusted scale into scene metadata, exposed the child-size slider only for child characters, and produced one aligned keypoint/object entry in a captured control pack. Mixed adult/child scene validation showed the expected heights of about 1.75 and 1.43 scene units with both characters grounded.

## Phase 2 materials and pre-skinned passthrough validation

The experimental Phase 2 branch was validated on an isolated whitelisted ComfyUI instance using CPU rendering and software WebGL. Browser automation verified that imported static GLB materials retained their original color and front/back material-side setting, clay mode replaced them only as a reversible display state, and restoring original mode recovered the same material identity/properties. Shaded-mesh, OpenPose, depth, normal, and color-ID captures were byte-identical between original-material and clay display modes after deterministic object traversal was enforced.

Import validation covered a locally generated Mixamo-style pre-skinned FBX and GLB fixture. Both formats reported 19 bones, one skinned mesh, one preserved animation clip, at least 10 matched core joints, and pre-skinned status. The FBX fixture also produced recognizable hand/foot IK effectors and restored its original material after clay mode. Live validation initially exposed a centimeter-scale FBX import defect (about 90 scene units tall); after unit-metadata conversion, automated and live measurements matched the equivalent GLB at approximately `0.42 × 0.90 × 0.22` scene units, and both imported objects were visible together at normal camera distance. OBJ imported as a static non-rigged object with `keypoint_status: none`. A `.gltf` fixture with an intentionally external image reference produced an explicit external-dependency portability warning and non-portable asset status. Manual canonical bone mapping turned an otherwise unrecognized synthetic skeleton into a 13-core-joint partial rig, serialized through workflow metadata, restored after scene restore, and exported a partial OpenPose person with zero-confidence missing joints.

Final Phase 2 checks passed: tracked-source compileall, 17/17 Python unit tests, Ruff, frontend JavaScript syntax, Markdown/TOML/workflow validation, status endpoint integration, materials/assets browser integration, imports/bone-map browser integration, editor diagnostics integration, host-node widget integration, and live UI validation of material restoration, custom GLB/FBX import, scene sending, and diagnostics labeling. The live-editor Krea end-to-end run also passed: a Walking pose sent from the browser at `1024×720` executed through `Poser3DKreaPoseRenderer`, native pose-control encode/apply, Krea turbo sampling, and VAE decode in 55.41 seconds, producing a coherent full-body walking figure in the controlled centered composition.

## Floor and lying pose validation

The floor/lying expansion was validated with `tools/test_floor_lying_poses.py` on the isolated whitelisted ComfyUI instance. The regression covers `Lying Prone`, `Lying on Back`, `Lying on Side`, `Floor Sit / Cross-Legged`, `Lying Prone (side view)`, `Lying on Back (side view)`, and `Floor Sit / Cross-Legged (three-quarter)` across all five bundled body variants: stylized female/male, realistic female/male, and adjustable child.

The browser regression verifies low horizontal torso geometry, feet/hands near the floor, non-penetrating knees/elbows, straight extended legs in prone/supine poses, side-lying body direction, upright cross-legged torso direction, readable screen-space silhouettes for rotated variants, and the body-switch pose-restore race. Dynamic reach-aware IK targets are checked across the different adult/child proportions rather than relying on hard-coded maximum limb lengths. Control-pack regression captures all five passes at `320×240` for each base floor pose and requires one in-frame OpenPose person with 18 valid keypoints plus non-trivial shaded mesh, OpenPose, depth, normal, and label-ID images.

Surface-guided CPU skinning probes were used during tuning because ordinary Three.js bounding boxes do not reflect skinned deformation. Final tuned female-rig measurements kept the prone surface minimum at approximately `y=0.0005`, the supine minimum at approximately `y=0.0106`, the side-lying minimum within approximately `0.009` scene units of the floor, and the cross-legged minimum within approximately `0.008` scene units, while preserving intended soft-tissue contact. Independent visual review of the final shaded/OpenPose contact sheet found prone, supine, and side-lying acceptable; cross-legged was usable with expected self-occlusion from the folded limbs.

## Phase 3 scene-building and spatial metadata validation

The experimental Phase 3 branch was validated on a freshly restarted isolated whitelisted ComfyUI instance. Browser automation verified projected object bounds against known positions, correct spatial realignment after camera/lens changes, horizontal-flip remapping without source mutation, additive backwards-compatible scene/control metadata, typed Scene Data outputs including explicit zero counts, stable object IDs, semantic tag/role/description editing, object locking, plan-view camera restore, half-unit grid snapping, plan labels, primitive creation/restore, and visible missing/non-portable asset diagnostics.

Locked objects remained selectable while pointer dragging, facing controls, built-in pose application, and rig editing were blocked; unlocked dragging moved the same object normally. Plan-view placement preserved ordinary scene coordinates across camera mode changes and restored the prior perspective camera state. Box/sphere/cylinder/plane primitives serialized stable object IDs and primitive types through workflow restore, appeared in control and spatial metadata, and a deliberately non-portable `.gltf` object produced an explicit visible restore warning naming the object and reason.

Final Phase 3 checks passed: tracked-source compileall, 23/23 Python unit tests, Ruff, frontend JavaScript syntax, Markdown/TOML/workflow validation, status endpoint integration, editor diagnostics integration, host-node widget integration, materials/assets browser integration, imports/bone-map browser integration, spatial-bbox browser integration, object-semantics browser integration, plan-view browser integration, and primitives/asset-diagnostics browser integration. The host-widget harness was adjusted to ignore ComfyUI core `api.comfy.org` CSP release-check noise in the same way as the already documented core cloud/Sentry noise; the widget itself passed with zero remaining console errors.

## Interaction expansion validation

The experimental interaction batch was browser-validated on the isolated whitelisted ComfyUI instance. Undo/redo restored exact pose transforms, object placement, primitive additions, imported-model deletion, background replacement, constraints, resolution, and editor/render camera state. History snapshots exclude embedded asset data URLs; a bounded in-memory orphan-asset cache allows undo of deleted imported models or replaced backgrounds without duplicating large assets in every history entry. Asynchronous model restoration reapplies the stored transform after the asset finishes loading.

Hand-shape presets were geometrically and visually checked for Open, Relaxed, Fist, Point, and Thumbs Up on the bundled fingered rig. The final anatomy pass combines per-finger across-knuckles flexion axes with a small CC0 MakeHuman-derived naturalization pose for stagger, twist, and transverse arching. World-space hinge axes are converted into each parent bone's coordinate frame before quaternion composition, preventing distal finger segments from twisting out of their flexion plane. Open/Relaxed add measured finger spread; Fist/Point use anatomically stronger middle/distal curl and wrap the thumb across the front of the curled fingers; Thumbs Up extends the thumb along the hand's metacarpal direction while retaining radial-side separation. Browser regressions verify cross-palm middle-finger motion, hinge-plane preservation, thumb placement relative to the curled middle finger, anatomical Thumbs Up direction, Open finger spread, and mirrored left/right fingertip placement. Final visual review used centered palm/oblique/side crops rather than the earlier occluded palm-facing full-body view. Pose mirroring preserved center-line bones while swapping recognized left/right chains. Frame-selected/frame-all converged to visible projected bounds, and fit-to-background added and selected an exact custom output resolution. Analytic two-bone IK reached normal-chain targets within numerical precision, preserved limb segment lengths, clamped overreach, supported manual bone maps, rejected locked objects, and retained iterative fallback for irregular chains.

Render-camera locking kept pose/control captures invariant while the editor camera moved, produced byte-identical people/depth/normal captures in regression comparison, exposed the frustum helper and output-preview inset, and resynchronized when unlocked. Attachment constraints preserved bone-local prop offsets through hand rotation; contact pins drove effectors back toward stored targets and reported residual diagnostics; layout-aid state and constraint metadata round-tripped through workflow restore and undo/redo.

Final interaction checks passed: 23/23 Python unit tests, Ruff, frontend JavaScript syntax, Markdown/TOML/workflow validation, status endpoint integration, and browser regressions for interaction history, imported-asset history restore, background history restore, hand presets/mirror, framing/fit, analytic IK, render-camera separation, constraints, object semantics, plan view, primitives/assets, spatial metadata, materials/assets, imports/bone maps, editor diagnostics, and the host status widget.

## Nodes 2.0/Vue host compatibility validation

The host-node compatibility lane in `tools/test_nodes2_compat.py` runs against the isolated whitelisted ComfyUI instance in both renderer modes by explicitly toggling `Comfy.VueNodes.Enabled` off and on, then restoring the user's original setting. It verifies backend V3 node registration through `/api/object_info` for all eleven Poser3D node types, including the custom `POSER3D_CONTROL_PACK` output type.

Browser smoke coverage creates the real host node in classic LiteGraph and Nodes 2.0/Vue modes, verifies unique stable DOM widgets, node-id handshake into the embedded editor iframe, compact status-button layout, growable editor iframe sizing, direct minimum-size enforcement, interactive Vue resize-handle enforcement, undersized workflow-restore correction, serialized scene-state restoration of a Walking pose including limb-bone quaternions, last-send backend status reporting, quick-start pointer interaction inside the iframe, visible final editor rendering, unexpected 404s, page errors, and custom-node console errors. Screenshots are written under `test-results/nodes2-compat/`.

This lane exposed a real layout defect in the shared DOM-widget sizing path: the uncapped status button was treated as a second growable row and expanded to roughly 297 pixels while stealing vertical space from the editor. The button is now capped at its intended 24-pixel row; the editor iframe remains the only uncapped growable row. The final compatibility lane passed in both renderer modes.

## Offline checks

The final pre-publication checks run locally were:

- `tests/test_pose_control.py`: 10/10 passed with `POSER3D_COMFY_ROOT` and `POSER3D_POSE_ARTIFACT` supplied.
- Python bytecode compilation passed for tracked project sources.
- `ruff check .` passed with the repository configuration.
- JavaScript syntax checks passed for the frontend modules.

## Reproduction utilities

The repository includes development harnesses under `tools/`:

- `run_multi_character_matrix.py`: bounded multi-character generation matrix harness.
- `analyze_multi_character_matrix.py`: report/contact-sheet analyzer for matrix outputs.
- `capture_release_assets.py`: reproducible editor and control-pass screenshot capture for documentation.
- `build_body_assets.py`: deterministic offline builder for the bundled CC0 body variants.
- `test_materials_assets.py`: browser regression for material preservation, clay restore, rig aliases, partial keypoints, and control-pass material independence.
- `test_imports_bonemap.py`: browser/backend regression for GLB/GLTF/FBX/OBJ import, external `.gltf` warnings, pre-skinned passthrough, IK aliases, and manual bone maps.
- `generate_mixamo_fbx_fixture.py`: Blender fixture generator for locally license-clean Mixamo-style skinned FBX/GLB test assets.
- `run_live_krea_pose_control.py`: live-editor-to-Krea-native-pose-control end-to-end harness; `--submit` performs the optional GPU generation.
- `test_spatial_bbox.py`: browser regression for projected object bounds, camera/lens movement, visibility, and horizontal-flip spatial remapping.
- `test_scene_object_semantics.py`: browser regression for stable IDs, semantic metadata, locking, selection, workflow restore, and locked/unlocked pointer dragging.
- `test_scene_plan_view.py`: browser regression for plan-view camera state, labels, grid snapping, coordinate preservation, and scene-building metadata restore.
- `test_scene_primitives_assets.py`: browser regression for primitive creation, primitive serialization/control metadata, and missing/non-portable asset diagnostics.
- `test_interaction_history.py`: browser regression for editor undo/redo transactions, exact pose restoration, coalescing, memory caps, and asset-data exclusion.
- `test_history_asset_restore.py` / `test_history_background_restore.py`: browser regressions for undoing imported-object deletion and background replacement without embedding assets in every history snapshot.
- `test_hand_pose_mirror.py`, `test_frame_fit_controls.py`, `test_analytic_two_bone_ik.py`, `test_render_camera_separation.py`, and `test_constraints_attachments.py`: browser regressions for the interaction-expansion feature families.
- `test_floor_lying_poses.py`: browser regression for floor/lying pose anatomy, readable variants, body-switch pose restoration, cross-body dynamic reach, and floor-pose control-pack capture.
- `test_nodes2_compat.py`: dual-renderer host smoke regression for Nodes 2.0/Vue and classic LiteGraph creation, widget layout, resizing, workflow restore, scene-state restoration, backend registration, last-send status, iframe interaction, screenshots, and console/route errors.

These harnesses assume a running local ComfyUI, appropriate models, and sufficient GPU capacity, except `build_body_assets.py`, which is offline. They are development tools rather than end-user runtime requirements.
