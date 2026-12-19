import json
import time
import urllib.request
import uuid
from pathlib import Path

BASE = 'http://127.0.0.1:8188'
CLIENT = str(uuid.uuid4())
PROMPT = (
    'full-body cinematic photograph of a real adult woman standing on one leg with the other knee raised and bent, '
    'balanced dance pose, natural human anatomy, confident expression, simple dark clothing, autumn forest path, '
    'detailed environment, natural light, exact body pose, full body visible, coherent hands and feet'
)
NEGATIVE = (
    'mannequin, doll, robot, skeleton, control diagram, annotation, extra limbs, missing limbs, broken anatomy, '
    'bad hands, distorted perspective, low quality, blurry, cropped body, text, watermark'
)
CASES = [
    ('openpose', 'controltest_openpose_00001_.png', 'openpose', 0.75, 0.8),
    ('depth', 'controltest_depth_00001_.png', 'depth', 0.65, 0.65),
    ('normal', 'controltest_normal_00001_.png', 'normal', 0.65, 0.65),
    ('colorid_segment', 'controltest_color_id_00001_.png', 'segment', 0.65, 0.65),
]

def post(payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE + '/prompt', data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)['prompt_id']

def graph(case):
    name, filename, union_type, strength, end = case
    return {
        '1': {'class_type': 'CheckpointLoaderSimple', 'inputs': {'ckpt_name': 'Fluxteus.safetensors'}},
        '2': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['1', 1], 'text': PROMPT}},
        '3': {'class_type': 'CLIPTextEncode', 'inputs': {'clip': ['1', 1], 'text': NEGATIVE}},
        '4': {'class_type': 'ControlNetLoader', 'inputs': {'control_net_name': 'FLUX.1-dev-ControlNet-Union-Pro-2.0-fp8.safetensors'}},
        '5': {'class_type': 'SetUnionControlNetType', 'inputs': {'control_net': ['4', 0], 'type': union_type}},
        '6': {'class_type': 'LoadImage', 'inputs': {'image': filename}},
        '7': {'class_type': 'ControlNetApplyAdvanced', 'inputs': {'positive': ['2', 0], 'negative': ['3', 0], 'control_net': ['5', 0], 'image': ['6', 0], 'strength': strength, 'start_percent': 0.0, 'end_percent': end, 'vae': ['1', 2]}},
        '8': {'class_type': 'EmptyLatentImage', 'inputs': {'width': 1024, 'height': 1024, 'batch_size': 1}},
        '9': {'class_type': 'KSampler', 'inputs': {'model': ['1', 0], 'seed': 123456789, 'steps': 16, 'cfg': 3.5, 'sampler_name': 'euler', 'scheduler': 'simple', 'positive': ['7', 0], 'negative': ['7', 1], 'latent_image': ['8', 0], 'denoise': 1.0}},
        '10': {'class_type': 'VAEDecode', 'inputs': {'samples': ['9', 0], 'vae': ['1', 2]}},
        '11': {'class_type': 'SaveImage', 'inputs': {'images': ['10', 0], 'filename_prefix': 'Poser3D/controlmatrix_flux_' + name}},
    }

submitted = []
for case in CASES:
    pid = post({'prompt': graph(case), 'client_id': CLIENT})
    submitted.append((case[0], pid))
    print('submitted', case[0], pid, flush=True)

results = {}
start = time.time()
pending = dict(submitted)
while pending and time.time() - start < 1800:
    for name, pid in list(pending.items()):
        try:
            history = json.load(urllib.request.urlopen(BASE + '/history/' + pid, timeout=10))
        except Exception:
            continue
        if pid not in history:
            continue
        item = history[pid]
        status = item.get('status', {})
        if status.get('status_str') in {'success', 'error'} or status.get('completed'):
            results[name] = {
                'status': status.get('status_str'),
                'seconds': round(time.time() - start, 2),
                'outputs': list(item.get('outputs', {}).keys()),
                'error': None,
            }
            if status.get('status_str') == 'error':
                for kind, detail in status.get('messages', []):
                    if kind == 'execution_error':
                        results[name]['error'] = detail.get('exception_message')
            print('finished', name, results[name], flush=True)
            del pending[name]
    time.sleep(2)
report = {'submitted': submitted, 'results': results, 'pending': pending, 'elapsed': round(time.time() - start, 2)}
out = Path(__file__).resolve().parents[1] / 'test-results' / 'control-matrix-flux-results.json'
out.parent.mkdir(parents=True, exist_ok=True)
with out.open('w', encoding='utf-8') as handle:
    json.dump(report, handle, indent=2)
print('report', out)
