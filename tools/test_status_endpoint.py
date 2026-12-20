import argparse
import base64
import json
from io import BytesIO

import requests
from PIL import Image


def request_with_retries(method, url, attempts=4, timeout=20, **kwargs):
    last_error = None
    for attempt in range(attempts):
        try:
            return requests.request(method, url, timeout=timeout, **kwargs)
        except requests.exceptions.ReadTimeout as error:
            last_error = error
    raise last_error


def png_data_url(width=8, height=6):
    buffer = BytesIO()
    Image.new("RGB", (width, height), (20, 80, 120)).save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8188")
    args = parser.parse_args()
    node_id = "status-endpoint-test"
    metadata = {
        "schema": "poser3d-scene/v1",
        "render": {"width": 1024, "height": 720},
        "objects": [{"name": "Female mannequin", "is_character": True, "visible": True, "bone_count": 49}],
        "control_pack": {"object_count": 1, "people_count": 1, "passes": ["openpose", "depth"]},
        "send_report": {"sent_at": "2026-12-19T13:00:00.000Z", "validation": {"errors": [], "warnings": []}},
    }
    response = request_with_retries(
        "post",
        args.base_url.rstrip("/") + "/Poser3D",
        json={"image_base64": png_data_url(), "background_base64": "", "scene": metadata, "node_id": node_id},
    )
    response.raise_for_status()
    status = request_with_retries("get", args.base_url.rstrip("/") + "/Poser3D/Status", params={"node_id": node_id})
    assert status.status_code == 200, f"status endpoint returned {status.status_code}: {status.text[:200]}"
    report = status.json()
    assert report["has_pose"] is True, report
    assert report["width"] == 1024, report
    assert report["height"] == 720, report
    assert report["object_count"] == 1, report
    assert report["people_count"] == 1, report
    assert "1 posed body" in report["summary"], report
    print(json.dumps({"ok": True, "summary": report["summary"], "passes": report["passes"]}, indent=2))


if __name__ == "__main__":
    main()
