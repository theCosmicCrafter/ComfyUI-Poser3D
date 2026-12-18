import json
import time
import urllib.request
import uuid

BASE = 'http://127.0.0.1:8188'
CLIENT = str(uuid.uuid4())
POSITIVE = (
    'same autumn forest path scene, replace only the masked person with a red-haired adult woman wearing a long dark green coat, '
    'standing on one leg with the other knee raised and bent, natural anatomy, exact pose, full body visible, cinematic light'
)
NEGATIVE = 'changed background, different forest, extra limbs, missing limbs, broken anatomy, mannequin, doll, blurry, text, watermark'

def post(payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE + '/prompt', data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)['prompt_id']

nodes = {
    '1': {'class_type': 'CheckpointLoaderSimple', 'inputs': {'ckpt_name': 'Fluxteus.safetensors'}},
    '2': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['1', 1], 'text': POSITIVE}},
    '3': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['1', 1], 'text': NEGATIVE}},
    '4': {'class_type': 'LoadImage', 'inputs': {'image': 'controlmatrix_flux_openpose_00001_.png'}},
    '5': {'class_type': 'LoadImage', 'inputs': {'image': 'controltest_alpha_mask_00001_.png'}},
    '6': {'class_type': 'ImageToMask', 'inputs': {'image': ['5', 0], 'channel': 'red'}},
    '7': {'class_type': 'VAEEncodeForInpaint', 'inputs': {'pixels': ['4', 0], 'vae': ['1', 2], 'mask': ['6', 0], 'grow_mask_by': 8}},
    '8': {'class_type': 'KSampler', 'inputs': {'model': ['1', 0], 'seed': 123456789, 'steps': 16, 'cfg': 3.5, 'sampler_name': 'euler', 'scheduler': 'simple', 'positive': ['2', 0], 'negative': ['3', 0], 'latent_image': ['7', 0], 'denoise': 0.75}},
    '9': {'class_type': 'VAEDecode', 'inputs': {'samples': ['8', 0], 'vae': ['1', 2]}},
    '10': {'class_type': 'SaveImage', 'inputs': {'images': ['9', 0], 'filename_prefix': 'Poser3D/controlmatrix_alpha_mask_inpaint'}},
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
