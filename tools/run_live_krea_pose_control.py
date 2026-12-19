import argparse
import json
import time
import http.client
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "test-results" / "live-diffusion"

POSITIVE = (
    "full-body cinematic photograph of a real adult woman walking naturally on an autumn forest path, "
    "natural human anatomy, skin, hair, simple dark clothing, exact body pose, coherent hands and feet, "
    "preserve the posed figure scale, framing, camera viewpoint, and composition, high quality"
)
NEGATIVE = (
    "mannequin, doll, articulated doll joints, robot, cyborg, exoskeleton, skeleton, exposed bones, anatomy diagram, "
    "medical illustration, control diagram, annotation, labels, border, frame, crop marks, watermark, text artifacts, "
    "broken anatomy, incorrect pose, extra limbs, missing limbs, bad hands, distorted perspective, low quality, blurry"
)


def get_json(url, timeout=20):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        return json.load(response)


def post_prompt(base_url, prompt):
    payload = json.dumps({"prompt": prompt, "client_id": str(uuid.uuid4())}).encode()
    request = urllib.request.Request(
        base_url + "/prompt",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["prompt_id"]


def send_live_editor_scene(base_url):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.goto(base_url + "/poser3d_ui/index.html?live-krea-e2e=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.select_option("#res-selector", "1024x720")
        page.evaluate("""() => {
            const item = builtInCharacters()[0];
            if (item) setActiveItem(item);
            window.SkeletonRig.applyBuiltinPose('Walking');
        }""")
        page.wait_for_timeout(500)
        page.click("#btn-send-memory", force=True)
        page.wait_for_function("!document.getElementById('btn-send-memory').textContent.includes('Sending')", timeout=30000)
        browser.close()

    status = None
    for _ in range(30):
        status = get_json(base_url + "/Poser3D/Status", timeout=10)
        if status.get("has_pose") and status.get("width") == 1024 and status.get("height") == 720:
            break
        time.sleep(0.5)
    if not status or not status.get("has_pose"):
        raise RuntimeError(f"Poser3D did not receive the live editor scene: {status}")
    if status.get("width") != 1024 or status.get("height") != 720:
        raise RuntimeError(f"Unexpected live scene dimensions: {status}")
    if status.get("people_count", 0) < 1:
        raise RuntimeError(f"Live scene has no posed people: {status}")
    return status


def build_prompt():
    return {
        "1": {"class_type": "Poser3D", "inputs": {"flip_horizontal": False}},
        "2": {"class_type": "UNETLoader", "inputs": {"unet_name": "Krea 2\\krea2_turbo_fp8_scaled.safetensors", "weight_dtype": "default"}},
        "3": {"class_type": "Poser3DPoseControlLoader", "inputs": {"model": ["2", 0], "lora_name": "krea2-pose-control\\krea2-pose-control-mix025.safetensors", "strength": 1.0}},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
        "5": {"class_type": "CLIPLoader", "inputs": {"clip_name": "Huihui-Qwen3-VL-4B-Instruct-abliterated.safetensors", "type": "krea2", "device": "default"}},
        "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": ["1", 4], "height": ["1", 5], "batch_size": 1}},
        "7": {"class_type": "Poser3DKreaPoseRenderer", "inputs": {"control_pack": ["1", 6]}},
        "8": {"class_type": "Poser3DPoseControlEncode", "inputs": {"control_image": ["7", 0], "vae": ["4", 0], "resize": "match_latent_size", "upscale_method": "lanczos", "crop": "center", "channel_mode": "rgb", "normalize": "none", "invert": False, "batch_mode": "independent_images", "latent": ["6", 0]}},
        "9": {"class_type": "Poser3DPoseControlApply", "inputs": {"model": ["3", 0], "control_latent": ["8", 0], "control_strength": 1.0}},
        "10": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": POSITIVE}},
        "11": {"class_type": "StringConcatenate", "inputs": {"string_a": ["10", 0], "string_b": ["1", 3], "delimiter": "\n"}},
        "12": {"class_type": "CLIPTextEncode", "inputs": {"text": ["11", 0], "clip": ["5", 0]}},
        "13": {"class_type": "CLIPTextEncode", "inputs": {"text": NEGATIVE, "clip": ["5", 0]}},
        "14": {"class_type": "KSampler", "inputs": {"model": ["9", 0], "seed": 123456789, "steps": 8, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "positive": ["12", 0], "negative": ["13", 0], "latent_image": ["6", 0], "denoise": 1.0}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 0], "vae": ["4", 0]}},
        "16": {"class_type": "SaveImage", "inputs": {"images": ["15", 0], "filename_prefix": "Poser3D/live_krea_pose_control"}},
    }


def download_outputs(base_url, history_item):
    saved = []
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for node_output in history_item.get("outputs", {}).values():
        for image in node_output.get("images", []) or []:
            query = urllib.parse.urlencode({
                "filename": image.get("filename", ""),
                "subfolder": image.get("subfolder", ""),
                "type": image.get("type", "output"),
            })
            data = urllib.request.urlopen(base_url + "/view?" + query, timeout=30).read()
            path = OUT_DIR / image.get("filename", "output.png")
            path.write_bytes(data)
            saved.append(str(path))
    return saved


def wait_for_prompt(base_url, prompt_id, timeout_seconds):
    started = time.time()
    last_error = None
    while time.time() - started < timeout_seconds:
        try:
            history = get_json(base_url + "/history/" + prompt_id, timeout=10)
        except (OSError, urllib.error.URLError, http.client.HTTPException) as error:
            # Large model loads can make ComfyUI temporarily too busy to answer
            # even though execution is healthy and continues server-side.
            last_error = error
            time.sleep(2)
            continue
        if prompt_id in history:
            item = history[prompt_id]
            status = item.get("status", {})
            return {
                "status": status.get("status_str"),
                "seconds": round(time.time() - started, 2),
                "completed": status.get("completed"),
                "messages": status.get("messages", [])[-4:],
                "outputs": download_outputs(base_url, item),
            }
        time.sleep(2)
    detail = f"; last polling error: {last_error}" if last_error else ""
    raise TimeoutError(f"Prompt {prompt_id} did not finish within {timeout_seconds} seconds{detail}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8188")
    parser.add_argument("--submit", action="store_true", help="Queue the GPU diffusion job after sending the live editor scene")
    parser.add_argument("--timeout", type=int, default=1200)
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    status = send_live_editor_scene(base_url)
    prompt = build_prompt()
    prompt_path = OUT_DIR / "live-krea-pose-control-api-prompt.json"
    prompt_path.write_text(json.dumps(prompt, indent=2), encoding="utf-8")
    result = {"live_scene_status": status, "prompt_path": str(prompt_path), "submitted": False}
    if args.submit:
        prompt_id = post_prompt(base_url, prompt)
        print(f"submitted {prompt_id}", flush=True)
        result["submitted"] = True
        result["prompt_id"] = prompt_id
        result["generation"] = wait_for_prompt(base_url, prompt_id, args.timeout)
    result_path = OUT_DIR / "live-krea-pose-control-result.json"
    result_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    if args.submit and result["generation"].get("status") != "success":
        raise RuntimeError(f"Live generation failed: {result['generation']}")


if __name__ == "__main__":
    main()
