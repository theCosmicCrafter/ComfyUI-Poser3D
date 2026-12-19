# Validation notes

These notes summarize the bounded validation performed during the v0.1 beta hardening pass. They are development evidence, not benchmark guarantees.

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

## Reproduction utilities

The repository includes development harnesses under `tools/`:

- `run_multi_character_matrix.py`: bounded multi-character generation matrix harness.
- `analyze_multi_character_matrix.py`: report/contact-sheet analyzer for matrix outputs.
- `capture_release_assets.py`: reproducible editor and control-pass screenshot capture for documentation.

These harnesses assume a running local ComfyUI, appropriate models, and sufficient GPU capacity. They are development tools rather than end-user runtime requirements.
