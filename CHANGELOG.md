# Changelog

## Unreleased — Phase 1 diagnostics

### Added

- Pre-send validation with structured errors/warnings for empty scenes, invalid dimensions, missing rigs/skinning, partial keypoint mapping, stale-sync risk, control-capture failure, and portable-asset concerns.
- Last-send diagnostics in the embedded editor plus a compact **Check last send** host-node widget.
- `GET /Poser3D/Status` backend memory inspection without exposing image payloads.
- Send reports embedded in scene metadata and surfaced through `3D Poser | Control Pack Info` when present.
- `docs/LLM-GUIDE.md` for agent/automation operating procedures, wiring semantics, custom-rig expectations, and failure triage.

### Fixed / hardened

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
