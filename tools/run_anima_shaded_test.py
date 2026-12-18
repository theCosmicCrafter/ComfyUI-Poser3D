import json
import time
import urllib.request
import uuid

BASE = 'http://127.0.0.1:8188'
CLIENT = str(uuid.uuid4())
POSITIVE = (
    'full-body anime illustration of a young adult woman standing on one leg with the other knee raised and bent, '
    'balanced dance pose, natural anime character with skin, hair, facial features, hands, and stylish clothing, '
    'preserve the exact body pose, viewpoint framing, scale and composition, autumn forest path, clean line art, high quality'
)
NEGATIVE = (
    'mannequin, doll, articulated doll joints, robot, skeleton, anatomy diagram, control diagram, annotation, labels, '
    'extra limbs, missing limbs, bad hands, distorted perspective, low quality, blurry, text, watermark'
)

def post(payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE + '/prompt', data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)['prompt_id']

nodes = {
    '1': {'class_type': 'UNETLoader', 'inputs': {'unet_name': 'anima_baseV10.safetensors', 'weight_dtype': 'default'}},
    '2': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': 'qwen_3_06b_base.safetensors', 'type': 'stable_diffusion', 'device': 'default'}},
    '3': {'class_type': 'VAELoader', 'inputs': {'vae_name': 'qwen_image_vae.safetensors'}},
    '4': {'class_type': 'ModelPatchLoader', 'inputs': {'name': 'anima_3dpose_6200.safetensors'}},
    '5': {'class_type': 'LoadImage', 'inputs': {'image': 'controltest_shaded_mesh_00001_.png'}},
    '6': {'class_type': 'AnimaLLLiteApply', 'inputs': {'model': ['1', 0], 'model_patch': ['4', 0], 'image': ['5', 0], 'strength': 1.0, 'start_percent': 0.0, 'end_percent': 1.0}},
    '7': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['2', 0], 'text': POSITIVE}},
    '8': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['2', 0], 'text': NEGATIVE}},
    '9': {'class_type': 'EmptyLatentImage', 'inputs': {'width': 1024, 'height': 1024, 'batch_size': 1}},
    '10': {'class_type': 'KSampler', 'inputs': {'model': ['6', 0], 'seed': 123456789, 'steps': 30, 'cfg': 4.0, 'sampler_name': 'euler', 'scheduler': 'simple', 'positive': ['7', 0], 'negative': ['8', 0], 'latent_image': ['9', 0], 'denoise': 1.0}},
    '11': {'class_type': 'VAEDecode', 'inputs': {'samples': ['10', 0], 'vae': ['3', 0]}},
    '12': {'class_type': 'SaveImage', 'inputs': {'images': ['11', 0], 'filename_prefix': 'Poser3D/controlmatrix_anima_shaded'}},
}
pid = post({'prompt': nodes, 'client_id': CLIENT})
print('submitted', pid, flush=True)
start = time.time()
while time.time() - start < 1200:
    history = json.load(urllib.request.urlopen(BASE + '/history/' + pid, timeout=10))
    if pid in history:
        item = history[pid]
        status = item.get('status', {})
        print(json.dumps({'status': status.get('status_str'), 'seconds': round(time.time() - start, 2), 'outputs': list(item.get('outputs', {}).keys()), 'messages': status.get('messages', [])[-2:]}, indent=2), flush=True)
        break
    time.sleep(2)
