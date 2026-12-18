import json
import time
import urllib.request
import uuid

BASE = 'http://127.0.0.1:8188'
CLIENT = str(uuid.uuid4())
POSITIVE = (
    'full-body cinematic portrait of a real adult woman standing on one leg with the other knee raised and bent, '
    'balanced dance pose, natural human subject with skin, hair, facial features, hands, and simple dark clothing, '
    'preserve exact body pose, framing, scale and composition, autumn forest path, coherent anatomy, high quality'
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
    '1': {'class_type': 'UNETLoader', 'inputs': {'unet_name': 'moss_image_sft_int8_convrot.safetensors', 'weight_dtype': 'default'}},
    '2': {'class_type': 'LoraLoaderModelOnly', 'inputs': {'model': ['1', 0], 'lora_name': 'MOSS Image\\moss-color-depth-control.safetensors', 'strength_model': 1.0}},
    '3': {'class_type': 'TemporalScoreRescaling', 'inputs': {'model': ['2', 0], 'tsr_k': 0.95, 'tsr_sigma': 1.0}},
    '4': {'class_type': 'ModelSamplingAuraFlow', 'inputs': {'model': ['3', 0], 'shift': 5.0, 'sampling': 'flow'}},
    '5': {'class_type': 'SkipLayerGuidanceDiTSimple', 'inputs': {'model': ['4', 0], 'double_layers': '', 'single_layers': '24', 'start_percent': 0.0, 'end_percent': 1.0}},
    '6': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': 'qwen3.5_9b_int8_convrot.safetensors', 'type': 'moss_image', 'device': 'default'}},
    '7': {'class_type': 'VAELoader', 'inputs': {'vae_name': 'flux2-vae_small.safetensors'}},
    '8': {'class_type': 'LoadImage', 'inputs': {'image': 'controltest_region_map_00001_.png'}},
    '9': {'class_type': 'LoadImage', 'inputs': {'image': 'controltest_depth_00001_.png'}},
    '10': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['6', 0], 'text': POSITIVE}},
    '11': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['6', 0], 'text': NEGATIVE}},
    '12': {'class_type': 'MOSSImageControl', 'inputs': {'positive': ['10', 0], 'negative': ['11', 0], 'vae': ['7', 0], 'strength': 1.0, 'start_percent': 0.0, 'end_percent': 0.6, 'color_map': ['8', 0], 'depth_map': ['9', 0]}},
    '13': {'class_type': 'EmptyFlux2LatentImage', 'inputs': {'width': 1024, 'height': 1024, 'batch_size': 1}},
    '14': {'class_type': 'KSampler', 'inputs': {'model': ['5', 0], 'seed': 123456789, 'steps': 25, 'cfg': 2.5, 'sampler_name': 'er_sde', 'scheduler': 'simple', 'positive': ['12', 0], 'negative': ['12', 1], 'latent_image': ['13', 0], 'denoise': 1.0}},
    '15': {'class_type': 'VAEDecode', 'inputs': {'samples': ['14', 0], 'vae': ['7', 0]}},
    '16': {'class_type': 'SaveImage', 'inputs': {'images': ['15', 0], 'filename_prefix': 'Poser3D/controlmatrix_moss_region_depth'}},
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
