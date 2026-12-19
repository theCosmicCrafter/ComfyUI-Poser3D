#!/usr/bin/env python3
"""Capture Poser3D multi-character control states and run a bounded Flux matrix."""

import argparse
import base64
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8188"
ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "test-results" / "multi-character-matrix"
CONTROL_DIR = RESULTS / "controls"


def output_root():
    configured = os.environ.get("POSER3D_COMFY_OUTPUT")
    if configured:
        return Path(configured)
    for parent in ROOT.parents:
        candidate = parent / "output"
        if candidate.is_dir() and (parent / "comfy").is_dir():
            return candidate
    raise RuntimeError("set POSER3D_COMFY_OUTPUT to the ComfyUI output directory")

RESOLUTIONS = [
    (1024, 1024),
    (720, 960),
    (1024, 720),
]

SCENARIOS = [
    "a sunlit autumn forest path",
    "a rainy city alley with bright neon storefront lighting",
    "a sunlit museum gallery",
    "a sunny beach boardwalk",
    "a mountain overlook in clear daylight",
    "a cozy library reading room",
    "a rooftop garden under bright city lights",
    "a theater stage during rehearsal",
    "a modern dance studio",
    "a botanical greenhouse",
    "a snowy cabin porch in bright winter daylight",
    "a brightly lit subway platform",
    "an art studio filled with canvases",
    "a desert canyon trail in midday sun",
    "a medieval courtyard market in morning light",
]

COUNT_CONFIG = {
    1: {
        "poses": ["Dance / Contrapposto"],
        "positions": [(0.0, 0.0, 0.0)],
        "camera_distance": 5.0,
    },
    2: {
        "poses": ["Walking", "Seated"],
        "positions": [(-0.45, 0.0, 0.12), (0.45, 0.0, -0.12)],
        "camera_distance": 5.35,
    },
    3: {
        "poses": ["Walking", "Seated", "Waving"],
        "positions": [(-0.8, 0.0, 0.15), (0.0, 0.0, -0.1), (0.8, 0.0, 0.05)],
        "camera_distance": 5.9,
    },
    4: {
        "poses": ["Walking", "Seated", "Waving", "Hands on Hips"],
        "positions": [(-1.2, 0.0, 0.15), (-0.4, 0.0, -0.05), (0.4, 0.0, 0.05), (1.2, 0.0, -0.15)],
        "camera_distance": 6.65,
    },
}

POSE_SUBJECTS = {
    1: "one adult person dancing in a balanced contrapposto pose",
    2: "two adult people, one walking and one seated",
    3: "three adult people, one walking, one seated, and one waving",
    4: "four adult people, one walking, one seated, one waving, and one standing with hands on hips",
}

NEGATIVE = (
    "extra people, missing people, merged bodies, overlapping duplicate bodies, mannequin, doll, robot, "
    "skeleton, control diagram, annotation, extra limbs, missing limbs, broken anatomy, bad hands, "
    "distorted perspective, cropped body, underexposed, silhouette, faceless, dark shadows, low quality, blurry, text, watermark, logo"
)


def resolution_index(width, height):
    return RESOLUTIONS.index((width, height))


def state_node_id(count, width, height):
    return str(900000 + count * 100 + resolution_index(width, height))


def positive_prompt(count, scenario):
    return (
        f"cinematic full-body photograph of exactly {POSE_SUBJECTS[count]} in {scenario}, "
        "spatially separate people, no additional people in the background, full bodies visible, "
        "natural human anatomy, exact body poses, coherent hands and feet, detailed environment, "
        "foreground subjects brightly lit and clearly visible, visible faces and clothing, "
        "balanced exposure, natural depth, realistic lighting, high quality"
    )


def case_seed(prompt_index):
    return 140000000 + prompt_index * 9973


def make_cases(mode):
    if mode == "smoke":
        return [
            {"count": 1, "prompt_index": 0, "width": 1024, "height": 1024},
            {"count": 2, "prompt_index": 0, "width": 720, "height": 960},
            {"count": 3, "prompt_index": 0, "width": 1024, "height": 720},
            {"count": 4, "prompt_index": 0, "width": 1024, "height": 1024},
        ]
    cases = []
    for count in (1, 2, 3, 4):
        for prompt_index in range(len(SCENARIOS)):
            width, height = RESOLUTIONS[prompt_index % len(RESOLUTIONS)]
            cases.append({"count": count, "prompt_index": prompt_index, "width": width, "height": height})
    return cases


def enrich_case(case):
    scenario = SCENARIOS[case["prompt_index"]]
    out = dict(case)
    out["scenario"] = scenario
    out["seed"] = case_seed(case["prompt_index"])
    out["positive"] = positive_prompt(case["count"], scenario)
    out["negative"] = NEGATIVE
    out["node_id"] = state_node_id(case["count"], case["width"], case["height"])
    out["prefix"] = (
        f"Poser3D/multichar_c{case['count']}_p{case['prompt_index'] + 1:02d}_"
        f"{case['width']}x{case['height']}"
    )
    return out


def decode_data_url(data_url):
    return base64.b64decode(data_url.split(",", 1)[1])


def wait_for_characters(page, count):
    page.wait_for_function(
        """target => builtInCharacters().length === target && bodyLoadsPending === 0""",
        arg=count,
        timeout=20000,
    )


def configure_characters(page, count, width=None, height=None):
    cfg = COUNT_CONFIG[count]
    result = page.evaluate(
        """cfg => {
            const chars = builtInCharacters().sort((a, b) => a.characterIndex - b.characterIndex);
            const validations = [];
            const narrow = cfg.width && cfg.height && cfg.width < cfg.height;
            const xScale = narrow ? ({3: 0.82, 4: 0.70}[chars.length] || 1) : 1;
            chars.forEach((item, index) => {
                const sourcePosition = cfg.positions[index];
                const position = [sourcePosition[0] * xScale, sourcePosition[1], sourcePosition[2]];
                item.root.position.set(position[0], item.root.position.y, position[2]);
                item.root.rotation.set(0, 0, 0);
                item.root.updateMatrixWorld(true);
                setActiveItem(item);
                const poseName = cfg.poses[index] === "Seated" ? "Seated (three-quarter)" : cfg.poses[index];
                window.SkeletonRig.applyBuiltinPose(poseName);
                validations.push({
                    index: item.characterIndex,
                    pose: poseName,
                    validation: window.SkeletonRig.getLastBuiltinPoseValidation()
                });
            });
            if (chars[0]) setActiveItem(chars[0]);
            controls.target.set(0, 0.9, 0);
            camera.position.set(0, 1.15, cfg.camera_distance * (narrow ? 1.18 : 1));
            camera.lookAt(controls.target);
            controls.update();
            scene.updateMatrixWorld(true);
            renderer.render(scene, camera);
            return {
                count: chars.length,
                validations,
                positions: chars.map(item => ({
                    index: item.characterIndex,
                    x: +item.root.position.x.toFixed(3),
                    y: +item.root.position.y.toFixed(3),
                    z: +item.root.position.z.toFixed(3)
                }))
            };
        }""",
        {**cfg, "width": width, "height": height},
    )
    if result["count"] != count:
        raise RuntimeError(f"expected {count} characters, got {result['count']}")
    return result


def post_state(page, count, width, height):
    node_id = state_node_id(count, width, height)
    return page.evaluate(
        """async ({nodeId, width, height}) => {
            renderForExport();
            const dataURL = renderer.domElement.toDataURL("image/png");
            const controlBundle = window.Poser3DControlPasses.capture({
                scene,
                camera,
                renderer,
                registry: sceneRegistry,
                width,
                height
            });
            const metadata = buildSceneMetadata(nodeId);
            metadata.control_pack = {
                schema: controlBundle.schema,
                width: controlBundle.width,
                height: controlBundle.height,
                object_count: controlBundle.objects.length,
                people_count: controlBundle.keypoints.people.length,
                passes: Object.keys(controlBundle.passes),
                depth_range: controlBundle.depth_range
            };
            const body = JSON.stringify({
                image_base64: dataURL,
                background_base64: currentBgBase64,
                scene: metadata,
                control_bundle: controlBundle,
                node_id: nodeId
            });
            const response = await fetch("/Poser3D", {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body
            });
            if (!response.ok) throw new Error(`Poser3D POST failed: ${response.status} ${await response.text()}`);
            const peopleBounds = controlBundle.keypoints.people.map(person => {
                const flat = person.pose_keypoints_2d;
                const visible = [];
                for (let index = 0; index + 2 < flat.length; index += 3) {
                    if (flat[index + 2] > 0) visible.push([flat[index], flat[index + 1]]);
                }
                const xs = visible.map(point => point[0]);
                const ys = visible.map(point => point[1]);
                return {
                    character_index: person.character_index,
                    visible_keypoints: visible.length,
                    min_x: Math.min(...xs), max_x: Math.max(...xs),
                    min_y: Math.min(...ys), max_y: Math.max(...ys)
                };
            });
            return {
                node_id: nodeId,
                people_count: controlBundle.keypoints.people.length,
                object_count: controlBundle.objects.length,
                body_bytes: body.length,
                people_bounds: peopleBounds,
                openpose: controlBundle.passes.openpose,
                depth: controlBundle.passes.depth
            };
        }""",
        {"nodeId": node_id, "width": width, "height": height},
    )


def capture_states(cases):
    CONTROL_DIR.mkdir(parents=True, exist_ok=True)
    needed = sorted({(case["count"], case["width"], case["height"]) for case in cases})
    states = {}
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True,
            args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
        )
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"{BASE}/poser3d_ui/index.html?t=matrix{int(time.time())}", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1800)
        try:
            toggle = page.locator("#autosync-toggle")
            if toggle.is_checked():
                toggle.uncheck()
        except Exception:
            pass

        current_count = 0
        for count, width, height in needed:
            if count != current_count:
                page.select_option("#character-count", str(count))
                wait_for_characters(page, count)
                page.wait_for_timeout(500)
                current_count = count
            page.select_option("#res-selector", f"{width}x{height}")
            page.wait_for_timeout(500)
            configure = configure_characters(page, count, width, height)
            state = post_state(page, count, width, height)
            key = f"c{count}_{width}x{height}"
            states[key] = {
                "count": count,
                "width": width,
                "height": height,
                "node_id": state["node_id"],
                "people_count": state["people_count"],
                "object_count": state["object_count"],
                "body_bytes": state["body_bytes"],
                "people_bounds": state["people_bounds"],
                "configure": configure,
            }
            for pass_name in ("openpose", "depth"):
                (CONTROL_DIR / f"{key}_{pass_name}.png").write_bytes(decode_data_url(state[pass_name]))
            if state["people_count"] != count:
                raise RuntimeError(f"{key}: expected {count} people, captured {state['people_count']}")
            for person in state["people_bounds"]:
                if person["min_x"] < 0 or person["max_x"] > width or person["min_y"] < 0 or person["max_y"] > height:
                    raise RuntimeError(f"{key}: character {person['character_index']} keypoints leave the canvas: {person}")
            print(
                f"captured {key}: people={state['people_count']} objects={state['object_count']} "
                f"bytes={state['body_bytes'] / 1024 / 1024:.1f} MiB",
                flush=True,
            )
        browser.close()
    if errors:
        raise RuntimeError("browser page errors: " + "; ".join(errors))
    (RESULTS / "capture-states.json").write_text(json.dumps(states, indent=2), encoding="utf-8")
    return states


def api_json(path, timeout=20):
    with urllib.request.urlopen(BASE + path, timeout=timeout) as response:
        return json.load(response)


def post_prompt(prompt):
    data = json.dumps({"prompt": prompt, "client_id": str(uuid.uuid4())}).encode()
    request = urllib.request.Request(BASE + "/prompt", data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def graph_for(case):
    node = case["node_id"]
    return {
        "100": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "Fluxteus.safetensors"}},
        node: {"class_type": "Poser3D", "inputs": {"flip_horizontal": False}},
        "102": {"class_type": "Poser3DControlPackExpander", "inputs": {"control_pack": [node, 6]}},
        "103": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["100", 1], "text": case["positive"]}},
        "104": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["100", 1], "text": case["negative"]}},
        "105": {"class_type": "ControlNetLoader", "inputs": {"control_net_name": "FLUX.1-dev-ControlNet-Union-Pro-2.0-fp8.safetensors"}},
        "106": {"class_type": "SetUnionControlNetType", "inputs": {"control_net": ["105", 0], "type": "openpose"}},
        "107": {
            "class_type": "ControlNetApplyAdvanced",
            "inputs": {
                "positive": ["103", 0],
                "negative": ["104", 0],
                "control_net": ["106", 0],
                "image": ["102", 1],
                "strength": 0.8,
                "start_percent": 0.0,
                "end_percent": 0.85,
                "vae": ["100", 2],
            },
        },
        "108": {"class_type": "SetUnionControlNetType", "inputs": {"control_net": ["105", 0], "type": "depth"}},
        "109": {
            "class_type": "ControlNetApplyAdvanced",
            "inputs": {
                "positive": ["107", 0],
                "negative": ["107", 1],
                "control_net": ["108", 0],
                "image": ["102", 2],
                "strength": 0.25,
                "start_percent": 0.0,
                "end_percent": 0.5,
                "vae": ["100", 2],
            },
        },
        "110": {"class_type": "EmptyLatentImage", "inputs": {"width": [node, 4], "height": [node, 5], "batch_size": 1}},
        "111": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["100", 0],
                "seed": case["seed"],
                "steps": 16,
                "cfg": 3.5,
                "sampler_name": "euler",
                "scheduler": "simple",
                "positive": ["109", 0],
                "negative": ["109", 1],
                "latent_image": ["110", 0],
                "denoise": 1.0,
            },
        },
        "112": {"class_type": "VAEDecode", "inputs": {"samples": ["111", 0], "vae": ["100", 2]}},
        "113": {"class_type": "SaveImage", "inputs": {"images": ["112", 0], "filename_prefix": case["prefix"]}},
    }


def gpu_summary():
    try:
        output = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=5,
        ).strip()
        util, used, total = [int(part.strip()) for part in output.splitlines()[0].split(",")]
        return {"utilization": util, "memory_used_mib": used, "memory_total_mib": total}
    except Exception as exc:
        return {"error": str(exc)}


def wait_for_queue_idle(timeout=120):
    deadline = time.time() + timeout
    while time.time() < deadline:
        queue = api_json("/queue")
        if not queue.get("queue_running") and not queue.get("queue_pending"):
            return queue
        time.sleep(2)
    raise RuntimeError("ComfyUI queue did not become idle")


def submit_cases(cases):
    wait_for_queue_idle()
    gpu = gpu_summary()
    print(f"queue idle; gpu={gpu}", flush=True)
    submitted = []
    for case in cases:
        response = post_prompt(graph_for(case))
        if "error" in response:
            raise RuntimeError(f"prompt validation failed for {case['prefix']}: {response['error']}")
        case["prompt_id"] = response["prompt_id"]
        submitted.append(case["prompt_id"])
        print(f"submitted {case['prefix']} {case['prompt_id']}", flush=True)
    return submitted


def image_record(item):
    images = []
    for output in item.get("outputs", {}).values():
        for image in output.get("images", []) or []:
            images.append(dict(image))
    return images


def monitor_cases(cases, report_path, timeout_seconds=3600):
    start = time.time()
    pending = {case["prompt_id"]: case for case in cases}
    while pending and time.time() - start < timeout_seconds:
        changed = False
        for prompt_id, case in list(pending.items()):
            try:
                history = api_json("/history/" + prompt_id, timeout=10)
            except (urllib.error.URLError, TimeoutError):
                continue
            item = history.get(prompt_id)
            if not item:
                continue
            status = item.get("status", {})
            complete = status.get("completed") or status.get("status_str") in {"success", "error"}
            if not complete:
                continue
            case["status"] = status.get("status_str") or ("success" if status.get("completed") else "unknown")
            case["finished_at"] = time.time()
            case["elapsed_since_batch_start"] = round(time.time() - start, 2)
            case["images"] = image_record(item)
            if case["status"] == "error":
                errors = []
                for kind, detail in status.get("messages", []):
                    if kind == "execution_error":
                        errors.append(detail.get("exception_message"))
                case["error"] = "; ".join(error for error in errors if error)
            print(
                f"finished {case['prefix']}: {case['status']} after {case['elapsed_since_batch_start']}s",
                flush=True,
            )
            del pending[prompt_id]
            changed = True
        if changed:
            write_report(cases, report_path, complete=False)
        time.sleep(2)
    for prompt_id, case in pending.items():
        case["status"] = "timeout"
    write_report(cases, report_path, complete=not pending)
    if pending:
        raise RuntimeError(f"{len(pending)} prompts timed out")
    failures = [case for case in cases if case.get("status") != "success"]
    if failures:
        raise RuntimeError(f"{len(failures)} prompts failed; see {report_path}")


def output_path(image):
    path = output_root()
    if image.get("subfolder"):
        path /= image["subfolder"]
    return path / image["filename"]


def write_report(cases, path, complete):
    serializable = []
    for case in cases:
        item = {key: value for key, value in case.items() if key != "negative"}
        item["scenario"] = case["scenario"]
        serializable.append(item)
    payload = {
        "complete": complete,
        "case_count": len(cases),
        "success_count": sum(1 for case in cases if case.get("status") == "success"),
        "cases": serializable,
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def make_contact_sheets(cases, report_stem):
    font = ImageFont.load_default()
    sheets = []
    for count in (1, 2, 3, 4):
        group = [case for case in cases if case["count"] == count and case.get("images")]
        if not group:
            continue
        thumb_width = 320
        padding = 28
        columns = 5
        rows = (len(group) + columns - 1) // columns
        heights = []
        thumbs = []
        for case in group:
            path = output_path(case["images"][0])
            image = Image.open(path).convert("RGB")
            ratio = thumb_width / image.width
            size = (thumb_width, int(image.height * ratio))
            thumbs.append((case, image.resize(size, Image.Resampling.LANCZOS)))
            heights.append(size[1])
        cell_height = max(heights) + padding
        sheet = Image.new("RGB", (columns * thumb_width, rows * cell_height), (20, 20, 20))
        draw = ImageDraw.Draw(sheet)
        for index, (case, thumb) in enumerate(thumbs):
            x = (index % columns) * thumb_width
            y = (index // columns) * cell_height
            sheet.paste(thumb, (x, y + padding))
            label = f"p{case['prompt_index'] + 1} {case['width']}x{case['height']} c{count}"
            draw.text((x + 4, y + 8), label, fill=(255, 255, 255), font=font)
        out = RESULTS / f"{report_stem}-c{count}-contact.jpg"
        sheet.save(out, quality=88)
        sheets.append(str(out))
    return sheets


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("smoke", "full"), required=True)
    parser.add_argument("--skip-capture", action="store_true")
    parser.add_argument("--capture-only", action="store_true")
    parser.add_argument("--counts", help="comma-separated character counts to include")
    parser.add_argument("--prompt-indices", help="comma-separated zero-based prompt indices to include")
    parser.add_argument("--report-stem", help="override report/contact filename stem")
    args = parser.parse_args()

    RESULTS.mkdir(parents=True, exist_ok=True)
    cases = [enrich_case(case) for case in make_cases(args.mode)]
    if args.counts:
        counts = {int(part) for part in args.counts.split(",") if part.strip()}
        cases = [case for case in cases if case["count"] in counts]
    if args.prompt_indices:
        prompt_indices = {int(part) for part in args.prompt_indices.split(",") if part.strip()}
        cases = [case for case in cases if case["prompt_index"] in prompt_indices]
    if not cases:
        raise RuntimeError("case filters selected no work")
    report_stem = args.report_stem or args.mode
    if not args.skip_capture:
        capture_states(cases)
    if args.capture_only:
        print(f"capture states {RESULTS / 'capture-states.json'}", flush=True)
        return
    report_path = RESULTS / f"{report_stem}-report.json"
    submit_cases(cases)
    started = time.time()
    monitor_cases(cases, report_path)
    sheets = make_contact_sheets(cases, report_stem)
    print(f"report {report_path}", flush=True)
    for sheet in sheets:
        print(f"contact {sheet}", flush=True)
    print(f"elapsed {time.time() - started:.1f}s", flush=True)


if __name__ == "__main__":
    main()
