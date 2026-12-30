import asyncio
import base64
import hashlib
import os
import re
from io import BytesIO

import server
from aiohttp import web
from PIL import Image

base_dir = os.path.dirname(os.path.realpath(__file__))

from .node import Poser3D, Poser3DExtension
from .pose_estimator import estimate_pose_from_base64
from .sequence_store import default_sequence_store

# Configure and create the v3 file-system asset structure
os.makedirs(os.path.join(base_dir, "input_3d"), exist_ok=True)
os.makedirs(os.path.join(base_dir, "assets", "models"), exist_ok=True)
os.makedirs(os.path.join(base_dir, "assets", "objects"), exist_ok=True)
os.makedirs(os.path.join(base_dir, "assets", "characters"), exist_ok=True)

# Setup purely native ComfyUI static route for the frontend files
frontend_path = os.path.join(base_dir, "frontend")
assets_path = os.path.join(base_dir, "assets")

server.PromptServer.instance.app.add_routes([
    web.static('/poser3d_ui', frontend_path),
    web.static('/poser3d_assets', assets_path)
])

import folder_paths

@server.PromptServer.instance.routes.post("/Poser3D")
async def poser3d_post(request):
    try:
        data = await request.json()
        if "image_base64" in data:
            pose = data["image_base64"]
            # A pose push carries the full frame state: an absent background
            # clears the plate so a stale one can't leak into the new pose.
            bg = data.get("background_base64") or ""
            if not isinstance(pose, str) or not isinstance(bg, str):
                return web.json_response({"status": "error", "message": "Invalid image_base64 or background_base64"}, status=400)
            if len(pose) > Poser3D.MAX_BASE64_CHARS or len(bg) > Poser3D.MAX_BASE64_CHARS:
                return web.json_response({"status": "error", "message": "Image payload exceeds safety limit"}, status=413)
            node_id = str(data.get("node_id") or "")
            scene_metadata = Poser3D.normalize_scene_metadata(
                data.get("scene") if "scene" in data else data.get("scene_json", {})
            )
            control_bundle = data.get("control_bundle") if isinstance(data.get("control_bundle"), dict) else None
            if node_id:
                Poser3D.store_node_state(node_id, pose, bg, scene_metadata, control_bundle)
            else:
                # No node identity — global fallback slot (headless pushes).
                with Poser3D._state_lock:
                    Poser3D.latest_pose_b64 = pose
                    Poser3D.latest_bg_b64 = bg
                    Poser3D.latest_scene_metadata = scene_metadata
                    Poser3D.latest_control_bundle = Poser3D.normalize_control_bundle(control_bundle)
            return web.json_response({"status": "success", "message": "Images and scene metadata synchronized with node memory"})
        else:
            return web.json_response({"status": "error", "message": "Missing image_base64"}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.get("/Poser3D/Status")
async def poser3d_status(request):
    node_id = str(request.rel_url.query.get("node_id", "") or "")
    return web.json_response(Poser3D.describe_node_state(node_id))


MODEL_UPLOAD_EXTENSIONS = (".glb", ".gltf", ".fbx", ".obj")


def persisted_model_candidates():
    return [
        os.path.join(base_dir, "assets", "models", f"last_loaded{extension}")
        for extension in MODEL_UPLOAD_EXTENSIONS
    ]


def existing_persisted_model():
    for filepath in persisted_model_candidates():
        if os.path.exists(filepath):
            return filepath
    return None


def _file_fingerprint(filepath):
    digest = hashlib.sha256()
    with open(filepath, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()[:16]


@server.PromptServer.instance.routes.get("/Poser3D/GLBStatus")
async def poser3d_glb_status(request):
    filepath = existing_persisted_model()
    if not filepath:
        return web.json_response({"exists": False})
    extension = os.path.splitext(filepath)[1].lstrip(".")
    return web.json_response({
        "exists": True,
        "format": extension,
        "file_name": os.path.basename(filepath),
        "url": f"/poser3d_assets/models/{os.path.basename(filepath)}",
        "fingerprint": _file_fingerprint(filepath),
    })

@server.PromptServer.instance.routes.post("/Poser3D/SaveInput")
async def poser3d_save_input(request):
    try:
        data = await request.json()
        image_base64 = data.get("image_base64")
        if not image_base64 or not isinstance(image_base64, str):
            return web.json_response({"status": "error", "message": "Missing image_base64"}, status=400)
        if len(image_base64) > Poser3D.MAX_BASE64_CHARS:
            return web.json_response({"status": "error", "message": "Image payload exceeds safety limit"}, status=413)

        # Use the official ComfyUI /input/ directory path
        input_dir = folder_paths.get_input_directory()
        filepath = os.path.join(input_dir, "poser3d_pose.png")

        base64_data = re.sub('^data:image/.+;base64,', '', image_base64)
        image_bytes = base64.b64decode(base64_data, validate=True)
        with Image.open(BytesIO(image_bytes)) as img:
            img.save(filepath)

        return web.json_response({"status": "success", "message": "Saved to /input/ successfully!"})
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)

@server.PromptServer.instance.routes.post("/Poser3D/UploadGLB")
async def poser3d_upload_glb(request):
    try:
        reader = await request.multipart()
        field = await reader.next()
        if field is not None and field.name == 'file':
            filename = (field.filename or "").lower()
            extension = os.path.splitext(filename)[1]
            if extension not in MODEL_UPLOAD_EXTENSIONS:
                return web.json_response({"status": "error", "message": "Only .glb, .gltf, .fbx, or .obj files are supported"}, status=400)
            if request.content_length and request.content_length > 256 * 1024 * 1024:
                return web.json_response({"status": "error", "message": "Model upload exceeds the 256 MiB limit"}, status=413)
            # Save one persistent model at a time, preserving its original format.
            models_dir = os.path.join(base_dir, "assets", "models")
            os.makedirs(models_dir, exist_ok=True)
            filepath = os.path.join(models_dir, f"last_loaded{extension}")
            partial_path = filepath + ".partial"
            max_bytes = 256 * 1024 * 1024
            written = 0
            too_large = False
            try:
                with open(partial_path, 'wb') as f:
                    while True:
                        chunk = await field.read_chunk()
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > max_bytes:
                            too_large = True
                            break
                        f.write(chunk)
                if too_large:
                    os.remove(partial_path)
                    return web.json_response({"status": "error", "message": "Model upload exceeds the 256 MiB limit"}, status=413)
                os.replace(partial_path, filepath)
            except Exception:
                if os.path.exists(partial_path):
                    os.remove(partial_path)
                raise
            for stale_path in persisted_model_candidates():
                if stale_path != filepath and os.path.exists(stale_path):
                    os.remove(stale_path)
            return web.json_response({"status": "success", "message": "Model upload processed", "url": f"/poser3d_assets/models/last_loaded{extension}"})
        return web.json_response({"status": "error", "message": "No file field sent in the form"}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)

@server.PromptServer.instance.routes.post("/Poser3D/ClearGLB")
async def poser3d_clear_glb(request):
    try:
        for filepath in persisted_model_candidates():
            if os.path.exists(filepath):
                os.remove(filepath)
        return web.json_response({"status": "success", "message": "Temporary file deleted successfully!"})
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/EstimatePose")
async def poser3d_estimate_pose(request):
    try:
        data = await request.json()
        image_base64 = data.get("image_base64")
        if not image_base64 or not isinstance(image_base64, str):
            return web.json_response({"status": "error", "message": "Missing image_base64"}, status=400)
        if len(image_base64) > Poser3D.MAX_BASE64_CHARS:
            return web.json_response({"status": "error", "message": "Image payload exceeds safety limit"}, status=413)
        result = await asyncio.to_thread(
            estimate_pose_from_base64,
            image_base64,
            Poser3D.MAX_BASE64_CHARS,
        )
        return web.json_response({"status": "success", **result})
    except ValueError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=400)
    except (FileNotFoundError, RuntimeError) as e:
        return web.json_response({"status": "error", "message": str(e)}, status=503)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Turntable")
async def poser3d_turntable_post(request):
    try:
        data = await request.json()
        node_id = str(data.get("node_id") or "")
        pack = data.get("turntable_pack") if isinstance(data.get("turntable_pack"), dict) else data.get("sheet_pack")
        if not isinstance(pack, dict):
            return web.json_response({"status": "error", "message": "Missing turntable_pack object"}, status=400)
        raw_frames = pack.get("frames")
        if not isinstance(raw_frames, list) or not raw_frames:
            return web.json_response({"status": "error", "message": "turntable_pack.frames must be a non-empty list"}, status=400)
        if len(raw_frames) > 64:
            return web.json_response({"status": "error", "message": "turntable_pack.frames exceeds 64-frame limit"}, status=400)
        normalized = Poser3D.normalize_turntable_pack(pack)
        if not normalized:
            return web.json_response({"status": "error", "message": "turntable_pack contained no valid image passes"}, status=400)
        if Poser3D.turntable_pack_bytes(normalized) > Poser3D.MAX_POSE_CACHE_BYTES:
            return web.json_response({"status": "error", "message": "turntable_pack payload exceeds memory limit"}, status=413)
        stored = Poser3D.store_turntable_pack(node_id, normalized)
        if not stored:
            return web.json_response({"status": "error", "message": "turntable_pack contained no valid image passes"}, status=400)
        return web.json_response({
            "status": "success",
            "frame_count": len(stored["frames"]),
            "preset": stored["preset"],
        })
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/ClearTurntable")
async def poser3d_clear_turntable(request):
    try:
        data = await request.json() if request.can_read_body else {}
        node_id = str((data or {}).get("node_id") or "")
        Poser3D.clear_turntable_pack(node_id)
        return web.json_response({"status": "success"})
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Sequence/Begin")
async def poser3d_sequence_begin(request):
    try:
        data = await request.json()
        manifest = default_sequence_store.begin_session(
            node_id=str(data.get("node_id") or ""),
            fps=data.get("fps", 24.0),
            frame_count=data.get("frame_count", 39),
            width=data.get("width", 768),
            height=data.get("height", 512),
            passes=data.get("passes"),
            mode=str(data.get("mode") or "keyframes"),
            label=str(data.get("label") or ""),
        )
        return web.json_response({"status": "success", **manifest})
    except ValueError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Sequence/Frame")
async def poser3d_sequence_frame(request):
    try:
        data = await request.json()
        sequence_id = str(data.get("sequence_id") or "")
        frame_index = data.get("frame_index")
        passes = data.get("passes")
        result = await asyncio.to_thread(
            default_sequence_store.write_frame,
            sequence_id,
            frame_index,
            passes,
        )
        return web.json_response({"status": "success", **result})
    except FileNotFoundError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=404)
    except ValueError as e:
        msg = str(e)
        status = 413 if "size limit" in msg.lower() else 400
        return web.json_response({"status": "error", "message": msg}, status=status)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Sequence/FramesBatch")
async def poser3d_sequence_frames_batch(request):
    try:
        data = await request.json()
        sequence_id = str(data.get("sequence_id") or "")
        frames = data.get("frames")
        result = await asyncio.to_thread(
            default_sequence_store.write_frames_batch,
            sequence_id,
            frames,
        )
        return web.json_response({"status": "success", **result})
    except FileNotFoundError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=404)
    except ValueError as e:
        msg = str(e)
        status = 413 if "size limit" in msg.lower() else 400
        return web.json_response({"status": "error", "message": msg}, status=status)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Sequence/Finish")
async def poser3d_sequence_finish(request):
    try:
        data = await request.json()
        manifest = default_sequence_store.finish_session(
            sequence_id=str(data.get("sequence_id") or ""),
            node_id=str(data.get("node_id") or ""),
        )
        return web.json_response({"status": "success", **manifest})
    except FileNotFoundError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=404)
    except ValueError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.get("/Poser3D/Sequence/Status")
async def poser3d_sequence_status(request):
    try:
        node_id = str(request.rel_url.query.get("node_id", "") or "")
        sequence_id = str(request.rel_url.query.get("sequence_id", "") or "")
        return web.json_response(default_sequence_store.describe_status(node_id=node_id, sequence_id=sequence_id))
    except ValueError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.post("/Poser3D/Sequence/Clear")
async def poser3d_sequence_clear(request):
    try:
        data = await request.json() if request.can_read_body else {}
        node_id = str((data or {}).get("node_id") or "")
        sequence_id = str((data or {}).get("sequence_id") or "")
        removed = default_sequence_store.clear_session(node_id=node_id, sequence_id=sequence_id)
        return web.json_response({"status": "success", "cleared": removed})
    except ValueError as e:
        return web.json_response({"status": "error", "message": str(e)}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


WEB_DIRECTORY = "./web"

async def comfy_entrypoint():
    return Poser3DExtension()

__all__ = ["comfy_entrypoint", "WEB_DIRECTORY"]
