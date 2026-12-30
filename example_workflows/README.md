# 3D Poser example workflows

Open any of these directly inside ComfyUI via **Workflow → Browse Templates → Extensions → Poser3D**, or drag and drop any `.json` file from `example_workflows/` onto the canvas.

> **Full-Screen Separate Browser Window Tip:** Click **Pop Out ↗** in the top-left of the **3D Poser** editor to pose full-screen with one-click **Send** / **Send + Run** back to ComfyUI (or open `/poser3d_ui/index.html` directly to send to ComfyUI's backend, then click **Queue Prompt** in ComfyUI).

> **Halo-free edge control tip:** When chaining edge guidance alongside `OpenPose` and `Shaped Depth`, prefer `soft_edge_image` from **3D Poser | Control Preprocessor** (`strength 0.35–0.45`, `end_percent <= 0.65`) rather than feeding raw binary `edge_control_image` past 50% of sampling, which can bake a bright outline around character silhouettes.

## Validation

The main **3D Poser** node intentionally stays compact so the embedded preview remains large. It emits the composed pose/background, metadata, dimensions, prompt hint, and one in-memory `control_pack`. Add **3D Poser | Control Pack Expander** only when a graph needs OpenPose/depth/normal/shaded-mesh images, object masks, keypoints, or control-pack JSON.

- `3d-poser-control-pack-validation.json` — validation/inspection graph. It previews the aligned Expander pass images (including `edge_control_image`), inspects all 7 outputs of **3D Poser | Control Preprocessor** (`soft_edge_image`, `shaped_depth_image`, `shaped_normal_image`, `semantic_seg_image`, `shading_ao_image`, `shaped_openpose_image` with `BODY_25` feet, and `lighting_shadow_image`), routes masks through the companion nodes, formats structured keypoints, and summarizes the control pack. Use this first to confirm 3D Poser is producing correct control data.

## Backend-specific 2026 templates

These workflows are generated against the local 2026 ComfyUI node schemas. They all use the same pattern: pose the scene in **3D Poser**, press **Send + Run**, and connect its `control_pack` output through **3D Poser | Control Pack Expander** when the backend needs camera-aligned control planes. The `PrimitiveStringMultiline` node is the user-editable subject/style prompt; 3D Poser's `prompt_hint` is concatenated after it.

| Workflow | Backend path | What 3D Poser supplies | Strength of control |
|---|---|---|---|
| `3d-poser-flux3-klein-reference-template.json` | Flux 3 Klein + `StimmaFlux3References` | `pose_image` as the first native reference image; output dimensions follow the pose render | Composition/reference guidance, not hard ControlNet |
| `3d-poser-krea2-native-pose-template.json` | Krea 2 Turbo + native pose-control LoRA | exact projected `openpose_image` encoded as a control latent | Strong direct skeletal control |
| `3d-poser-moss-region-depth-template.json` | MOSS Image SFT + `MOSSImageControl` | Region Composer color layout + exact camera depth | Native region/depth conditioning |
| `3d-poser-ming-reference-template.json` | Ming Image Design + `TextEncodeMingImageEdit` | `pose_image` as clean reference frame `image_1` | Reference/edit guidance, not hard pose control |
| `3d-poser-anima-lllite-region-template.json` | Anima + `anima_3dpose_6200` | exact `shaded_mesh_image` in the toyxyz/Anima 3D-pose format | Direct full-body pose control; regional color-layout control is optional for multi-object scenes |
| `3d-poser-zimage-turbo-fun-controlnet-template.json` | Z-Image Turbo + `ZImageFunControlnet` ([Fun ControlNet Union 2.1](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1)) + `Poser3DControlPreprocessor` | `openpose_image` (`0.60`), `shaped_depth_image` (`0.45`), and `soft_edge_image` (`0.40`, crisp character / soft prop) | Direct full-body pose + spatial depth + soft-edge control; set depth `strength=0.0` and SoftEdge `strength=0.0` for OpenPose-only portraits, or `0.40–0.45` for full scenes |
| `3d-poser-zimage-lighting-shadow-relight-template.json` | Z-Image Turbo + Fun ControlNet Union 2.1 + Fun ControlNet Tile 2.1 | `openpose_image` (`0.75`), `shaped_depth_image` (`0.45`), and `lighting_shadow_image` (`0.55`, end `0.65`) | Transfers directional studio key-light & grounded floor cast shadows alongside exact 3D pose and depth |
| `3d-poser-full-scene-obj-preprocessor-template.json` | Z-Image Turbo + `ZImageFunControlnet` + `Poser3DControlPreprocessor` (Full-Scene Showcase) | `shaped_openpose_image` (`BODY_25` feet, `0.65`), `shaped_depth_image` (`0.45`), and `soft_edge_image` (`0.42`) + `PreviewImage` pass monitors | Complete multi-character + custom `.obj` props + built-in furniture preset showcase pre-loaded with the verified *Obsidian War Council* prompt |
| `3d-poser-zimage-framing-locked-template.json` | Z-Image Turbo + `ZImageFunControlnet` + `Poser3DControlPreprocessor` + `Poser3DFramingMask` | `openpose_image` (`0.60`), `shaped_depth_image` (`0.45`), `soft_edge_image` (`0.40`), and regional `subject_mask` / `background_mask` | 1:1 canvas-position lock for distant/zoomed-out characters (prevents character expansion into empty margins) |
| `3d-poser-flux-preprocessor-suite-template.json` | Flux Union ControlNet + `Poser3DControlPreprocessor` | `shaped_openpose_image` (`0.70`), `shaped_depth_image` (`0.50`), and `soft_edge_image` (`0.38`) via `SetUnionControlNetType` (`hed/pidi/scribble/ted`) | Zero-ML 3D-shaped OpenPose + depth + SoftEdge Flux Union triple-control baseline |
| `3d-poser-krea2-framing-locked-template.json` | Krea 2 Turbo + native pose-control LoRA + `Poser3DFramingMask` | `krea_pose_image` latent + regional `subject_mask` / `background_mask` | 1:1 canvas-position lock combining native Krea 2 pose control with masked subject/background conditioning |
| `3d-poser-qwen21-pose-reference-template.json` | Qwen Image 2.1 Turbo + `TextEncodeQwenImage21` (`ManualSigmas` + `SamplerCustomAdvanced`) | `shaded_mesh_image` (`images.image_1`, referenced as `<image1>`; `openpose_image` also supported) | Direct full-body pose and flip transfer when wired with `TextEncodeQwenImage21`'s aligned `latent` output and the 8-step Turbo sigma schedule |
| `3d-poser-minimax-h3-fun-controlnet-video-template.json` | MiniMax H3 Ref2V 4-Step Turbo + `Poser3DSequenceBatch` + `MiniMaxH3FunControlNetApply` | `openpose` sequence batch + `<Picture 1>` character reference (`depth` / `shaded_mesh` / `optical_flow` also exportable) | Full-body pose-tracked video with locked character identity in 4 steps (`~45s` for 39 frames @ `576×768`) |
| `3d-poser-video-optical-flow-sequence-template.json` | Video Sequence Inspection (`Poser3DSequenceBatch`) | Multi-pass `openpose`, `depth`, `normal`, and 3D WebGL `optical_flow` (Middlebury HSV) sequence batches | Inspects frame-to-frame camera + mesh motion vectors alongside pose, depth, and normals for video ControlNet workflows |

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
- Z-Image Turbo: `ZImageTurbo\IntoRealismZIT5.safetensors` (or compatible Z-Image Turbo checkpoint), `uncensoredQwen34BLLMForZ_fp8.safetensors` / `qwen_3_4b.safetensors` (`lumina2`), `ae.safetensors`, and `Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2601-8steps.safetensors` ([`alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1`](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1))
- Qwen Image 2.1 Turbo: `qwen_image_2.1_turbo_int8_convrot.safetensors`, `qwen3vl_8b_int8_convrot.safetensors` (`qwen_image`), `qwen_image_2.1_vae_bf16.safetensors`
- MiniMax H3 Video: `minimax_h3_ref2va_pruned_int8_convrot.safetensors`, `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` (`minimax`), `minimax_h3_video_vae_int8_convrot.safetensors`, `minimax_h3_audio_vae_fp32.safetensors`, `minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors`

Treat these as replaceable starting selections, not mandatory 3D Poser dependencies. If you substitute another checkpoint, check its model card for the correct text encoder, VAE, CFG, scheduler, sampling-shift, and control adapter.

Correctness details verified against the official templates/model cards:

- MOSS color/depth control requires the control adapter loaded with `LoraLoaderModelOnly` before `MOSSImageControl`; the template also uses the official temporal-rescaling, AuraFlow shift, skip-layer, ER-SDE/simple settings.
- The Anima pose adapter expects a bright shaded smooth-body render on black. 3D Poser's `shaded_mesh_image` pass is dedicated to that format; do not feed it OpenPose, depth, or a dark editor screenshot. The default pose template intentionally does not use the regional adapter for a single body, because regional color-layout control is for multi-object/semantic layout scenes.
- Anima's official reference sampling is 30 steps, CFG 4, `euler`/`simple`; no custom `beta57` scheduler is required.
