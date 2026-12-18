import json
import time
import urllib.request
import uuid

BASE = 'http://127.0.0.1:8188'
CLIENT = str(uuid.uuid4())
POSITIVE = (
    'full-body cinematic photograph of a real adult woman standing upright in an autumn forest path, '
    'natural human anatomy, simple dark clothing, exact body pose, arms relaxed downward, coherent hands and feet, high quality'
)
NEGATIVE = (
    'mannequin, doll, robot, skeleton, control diagram, annotation, extra limbs, missing limbs, broken anatomy, '
    'bad hands, distorted perspective, low quality, blurry, cropped body, text, watermark'
)

def post(payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE + '/prompt', data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)['prompt_id']

nodes = {
    '1': {'class_type': 'UNETLoader', 'inputs': {'unet_name': 'Krea 2\\krea2_turbo_fp8_scaled.safetensors', 'weight_dtype': 'default'}},
    '2': {'class_type': 'Poser3DPoseControlLoader', 'inputs': {'model': ['1', 0], 'lora_name': 'krea2-pose-control\\krea2-pose-control-mix025.safetensors', 'strength': 1.0}},
    '3': {'class_type': 'VAELoader', 'inputs': {'vae_name': 'qwen_image_vae.safetensors'}},
    '4': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': 'Huihui-Qwen3-VL-4B-Instruct-abliterated.safetensors', 'type': 'krea2', 'device': 'default'}},
    '5': {'class_type': 'EmptySD3LatentImage', 'inputs': {'width': 1024, 'height': 1024, 'batch_size': 1}},
    '6': {'class_type': 'LoadImage', 'inputs': {'image': 'poser3d_krea_posebridge_synthetic.png'}},
    '7': {'class_type': 'Poser3DPoseControlEncode', 'inputs': {'control_image': ['6', 0], 'vae': ['3', 0], 'resize': 'match_latent_size', 'upscale_method': 'lanczos', 'crop': 'center', 'channel_mode': 'rgb', 'normalize': 'none', 'invert': False, 'batch_mode': 'independent_images', 'latent': ['5', 0]}},
    '8': {'class_type': 'Poser3DPoseControlApply', 'inputs': {'model': ['2', 0], 'control_latent': ['7', 0], 'control_strength': 1.0}},
    '9': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['4', 0], 'text': POSITIVE}},
    '10': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['4', 0], 'text': NEGATIVE}},
    '11': {'class_type': 'KSampler', 'inputs': {'model': ['8', 0], 'seed': 123456789, 'steps': 8, 'cfg': 1.0, 'sampler_name': 'euler', 'scheduler': 'simple', 'positive': ['9', 0], 'negative': ['10', 0], 'latent_image': ['5', 0], 'denoise': 1.0}},
    '12': {'class_type': 'VAEDecode', 'inputs': {'samples': ['11', 0], 'vae': ['3', 0]}},
    '13': {'class_type': 'SaveImage', 'inputs': {'images': ['12', 0], 'filename_prefix': 'Poser3D/controlmatrix_krea_posebridge'}},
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
