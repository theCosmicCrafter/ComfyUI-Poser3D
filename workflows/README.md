# 3D Poser example workflows

## Validation

The main **3D Poser** node intentionally stays compact so the embedded preview remains large. It emits the composed pose/background, metadata, dimensions, prompt hint, and one in-memory `control_pack`. Add **3D Poser | Control Pack Expander** only when a graph needs OpenPose/depth/normal/shaded-mesh images, object masks, keypoints, or control-pack JSON.

- `3d-poser-control-pack-validation.json` — validation/inspection graph. It previews the aligned pass images, routes masks through the companion nodes, formats structured keypoints, and summarizes the control pack. Use this first to confirm 3D Poser is producing correct control data.

## Backend-specific 2026 templates

These workflows are generated against the local 2026 ComfyUI node schemas. They all use the same pattern: pose the scene in **3D Poser**, press **Send + Run**, and connect its `control_pack` output through **3D Poser | Control Pack Expander** when the backend needs camera-aligned control planes. The `PrimitiveStringMultiline` node is the user-editable subject/style prompt; 3D Poser's `prompt_hint` is concatenated after it.

| Workflow | Backend path | What 3D Poser supplies | Strength of control |
|---|---|---|---|
| `3d-poser-flux3-klein-reference-template.json` | Flux 3 Klein + `StimmaFlux3References` | `pose_image` as the first native reference image; output dimensions follow the pose render | Composition/reference guidance, not hard ControlNet |
| `3d-poser-krea2-native-pose-template.json` | Krea 2 Turbo + native pose-control LoRA | exact projected `openpose_image` encoded as a control latent | Strong direct skeletal control |
| `3d-poser-moss-region-depth-template.json` | MOSS Image SFT + `MOSSImageControl` | Region Composer color layout + exact camera depth | Native region/depth conditioning |
| `3d-poser-ming-reference-template.json` | Ming Image Design + `TextEncodeMingImageEdit` | `pose_image` as clean reference frame `image_1` | Reference/edit guidance, not hard pose control |
| `3d-poser-anima-lllite-region-template.json` | Anima + `anima_3dpose_6200` | exact `shaded_mesh_image` in the toyxyz/Anima 3D-pose format | Direct full-body pose control; regional color-layout control is optional for multi-object scenes |

## Generic Flux 1.x/Union template

- `3d-poser-flux-openpose-depth-template.json` — Flux Union ControlNet template. It wires `openpose_image` and `depth_image` through separate typed union-ControlNet branches, chains the resulting conditioning, links render dimensions into the empty latent, and finishes with KSampler/VAE decode/save.

Recommended starting strengths in the generic Flux template:

- OpenPose: `0.75`, ending at 80% of sampling
- Depth: `0.65`, ending at 65% of sampling

Those are conservative starting points, not universal constants.

## Replaceable model selections

The templates use filenames present in the original validation environment. They are examples only; Poser3D does not bundle or download these weights. Before running a template, substitute compatible models from your own library or install the exact referenced weights yourself.

- Flux 3: `flux3-image-klein-int8-convrot.safetensors`, `qwen3vl_4b_int8_convrot.safetensors`, `flux2-vae.safetensors`
- Krea 2: `Krea 2\krea2_turbo_fp8_scaled.safetensors`, `krea2-pose-control\krea2-pose-control-mix025.safetensors`, `Huihui-Qwen3-VL-4B-Instruct-abliterated.safetensors`, `qwen_image_vae.safetensors`
- MOSS: `moss_image_sft_int8_convrot.safetensors`, `qwen3.5_9b_int8_convrot.safetensors`, `flux2-vae_small.safetensors`, `MOSS Image\moss-color-depth-control.safetensors`
- Ming: `MingImage\ming_image_0.2_design_int8_convrot.safetensors`, `MingImage\ming_image_0.2_ling_mini_2.0_w4a8.safetensors`, `MingImage\ming_image_vae_bf16.safetensors`
- Anima: `anima_baseV10.safetensors`, `qwen_3_06b_base.safetensors`, `qwen_image_vae.safetensors`, `anima_3dpose_6200.safetensors`

Treat these as replaceable starting selections, not mandatory 3D Poser dependencies. If you substitute another checkpoint, check its model card for the correct text encoder, VAE, CFG, scheduler, sampling-shift, and control adapter.

Correctness details verified against the official templates/model cards:

- MOSS color/depth control requires the control adapter loaded with `LoraLoaderModelOnly` before `MOSSImageControl`; the template also uses the official temporal-rescaling, AuraFlow shift, skip-layer, ER-SDE/simple settings.
- The Anima pose adapter expects a bright shaded smooth-body render on black. 3D Poser's `shaded_mesh_image` pass is dedicated to that format; do not feed it OpenPose, depth, or a dark editor screenshot. The default pose template intentionally does not use the regional adapter for a single body, because regional color-layout control is for multi-object/semantic layout scenes.
- Anima's official reference sampling is 30 steps, CFG 4, `euler`/`simple`; no custom `beta57` scheduler is required.
