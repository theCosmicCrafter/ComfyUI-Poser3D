import base64
import os
import re
from io import BytesIO

import server
from aiohttp import web
from PIL import Image

base_dir = os.path.dirname(os.path.realpath(__file__))

from .node import Poser3D, Poser3DExtension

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
    web.static('/poser3d_assets', assets_path),
    # Legacy routes remain registered so pre-rebrand embedded editors and external scripts keep working.
    web.static('/noderig_ui', frontend_path),
    web.static('/noderig_assets', assets_path)
])

import folder_paths

@server.PromptServer.instance.routes.post("/NodeRing")
async def node_ring_post(request):
    try:
        data = await request.json()
        if "image_base64" in data:
            pose = data["image_base64"]
            # A pose push carries the full frame state: an absent background
            # clears the plate so a stale one can't leak into the new pose.
            bg = data.get("background_base64") or ""
            node_id = str(data.get("node_id") or "")
            scene_metadata = Poser3D.normalize_scene_metadata(
                data.get("scene") if "scene" in data else data.get("scene_json", {})
            )
            control_bundle = data.get("control_bundle") if isinstance(data.get("control_bundle"), dict) else None
            if node_id:
                Poser3D.store_node_state(node_id, pose, bg, scene_metadata, control_bundle)
            else:
                # No node identity — global fallback slot (headless pushes).
                Poser3D.latest_pose_b64 = pose
                Poser3D.latest_bg_b64 = bg
                Poser3D.latest_scene_metadata = scene_metadata
                Poser3D.latest_control_bundle = Poser3D.normalize_control_bundle(control_bundle)
            return web.json_response({"status": "success", "message": "Images and scene metadata synchronized with node memory"})
        else:
            return web.json_response({"status": "error", "message": "Missing image_base64"}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


@server.PromptServer.instance.routes.get("/NodeRing/GLBStatus")
async def poser3d_glb_status(request):
    filepath = os.path.join(base_dir, "assets", "models", "last_loaded.glb")
    return web.json_response({"exists": os.path.exists(filepath)})

@server.PromptServer.instance.routes.post("/NodeRing/SaveInput")
async def poser3d_save_input(request):
    try:
        data = await request.json()
        image_base64 = data.get("image_base64")
        if not image_base64:
            return web.json_response({"status": "error", "message": "Missing image_base64"}, status=400)

        # Use the official ComfyUI /input/ directory path
        input_dir = folder_paths.get_input_directory()
        filepath = os.path.join(input_dir, "poser3d_pose.png")

        base64_data = re.sub('^data:image/.+;base64,', '', image_base64)
        image_bytes = base64.b64decode(base64_data)
        img = Image.open(BytesIO(image_bytes))
        img.save(filepath)

        return web.json_response({"status": "success", "message": "Saved to /input/ successfully!"})
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)

@server.PromptServer.instance.routes.post("/NodeRing/UploadGLB")
async def poser3d_upload_glb(request):
    try:
        reader = await request.multipart()
        field = await reader.next()
        if field.name == 'file':
            filename = (field.filename or "").lower()
            if not filename.endswith((".glb", ".gltf")):
                return web.json_response({"status": "error", "message": "Only .glb or .gltf files are supported"}, status=400)
            if request.content_length and request.content_length > 256 * 1024 * 1024:
                return web.json_response({"status": "error", "message": "Model upload exceeds the 256 MiB limit"}, status=413)
            # Save it permanently to the assets/models folder
            filepath = os.path.join(base_dir, "assets", "models", "last_loaded.glb")
            with open(filepath, 'wb') as f:
                while True:
                    chunk = await field.read_chunk()
                    if not chunk:
                        break
                    f.write(chunk)
            return web.json_response({"status": "success", "message": "GLB upload processed", "url": "/poser3d_assets/models/last_loaded.glb"})
        return web.json_response({"status": "error", "message": "No file field sent in the form"}, status=400)
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)

@server.PromptServer.instance.routes.post("/NodeRing/ClearGLB")
async def poser3d_clear_glb(request):
    try:
        filepath = os.path.join(base_dir, "assets", "models", "last_loaded.glb")
        if os.path.exists(filepath):
            os.remove(filepath)
        return web.json_response({"status": "success", "message": "Temporary file deleted successfully!"})
    except Exception as e:
        return web.json_response({"status": "error", "message": str(e)}, status=500)


# Branded route aliases. The legacy /NodeRing routes above remain live for
# compatibility with saved embedded editors and external scripts.
server.PromptServer.instance.routes.post("/Poser3D")(node_ring_post)
server.PromptServer.instance.routes.get("/Poser3D/GLBStatus")(poser3d_glb_status)
server.PromptServer.instance.routes.post("/Poser3D/SaveInput")(poser3d_save_input)
server.PromptServer.instance.routes.post("/Poser3D/UploadGLB")(poser3d_upload_glb)
server.PromptServer.instance.routes.post("/Poser3D/ClearGLB")(poser3d_clear_glb)

WEB_DIRECTORY = "./web"

async def comfy_entrypoint():
    return Poser3DExtension()

__all__ = ["comfy_entrypoint", "WEB_DIRECTORY"]
