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
- `color_id_image`: useful silhouette/segment cue for compatible region workflows.
- `object_masks` and `alpha_mask`: structurally correct for regional prompting and inpainting.
- `pose_keypoints_json`: useful for structured tooling, but round-tripping is less faithful than direct OpenPose raster control.
- `control_pack_json`: metadata only; never feed it to diffusion control inputs.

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

These harnesses assume a running local ComfyUI, appropriate models, and sufficient GPU capacity, except `build_body_assets.py`, which is offline. They are development tools rather than end-user runtime requirements.
