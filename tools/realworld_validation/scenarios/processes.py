"""End-to-end editor process scenarios driven by real assets and real host contracts."""

import json
import urllib.request
from pathlib import Path

from ..scenario_api import scenario


def write_test_bvh(path: Path) -> Path:
    """Write a tiny valid canonical BVH fixture with five frames."""

    joints = [
        ("Hips", 6, "Xposition Yposition Zposition Zrotation Xrotation Yrotation"),
        ("Spine", 3, "Zrotation Xrotation Yrotation"),
        ("LeftArm", 3, "Zrotation Xrotation Yrotation"),
        ("RightArm", 3, "Zrotation Xrotation Yrotation"),
        ("LeftUpLeg", 3, "Zrotation Xrotation Yrotation"),
        ("RightUpLeg", 3, "Zrotation Xrotation Yrotation"),
    ]
    hierarchy = """HIERARCHY
ROOT Hips
{
    OFFSET 0 0 0
    CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
    JOINT Spine
    {
        OFFSET 0 12 0
        CHANNELS 3 Zrotation Xrotation Yrotation
        JOINT LeftArm
        {
            OFFSET -8 8 0
            CHANNELS 3 Zrotation Xrotation Yrotation
        }
        JOINT RightArm
        {
            OFFSET 8 8 0
            CHANNELS 3 Zrotation Xrotation Yrotation
        }
    }
    JOINT LeftUpLeg
    {
        OFFSET -4 -5 0
        CHANNELS 3 Zrotation Xrotation Yrotation
    }
    JOINT RightUpLeg
    {
        OFFSET 4 -5 0
        CHANNELS 3 Zrotation Xrotation Yrotation
    }
}
MOTION
Frames: 5
Frame Time: 0.041666667
"""
    channel_count = sum(item[1] for item in joints)
    rows = []
    for frame in range(5):
        values = [0.0] * channel_count
        # Hips rotations begin after the three position channels.
        values[3] = frame * 1.5
        # Spine, arms, and legs receive deterministic non-zero deltas after frame zero.
        for offset in (6, 9, 12, 15, 18):
            values[offset] = frame * (2.0 if offset in (9, 12) else 1.0)
        rows.append(" ".join(f"{value:.6f}" for value in values))
    path.write_text(hierarchy + "\n".join(rows) + "\n")
    return path


@scenario(
    "rw.process.timeline_sequence_export",
    title="Author a short timeline, serialize/restore it, and export multi-pass frames through the sequence contract",
    profiles=["core", "full"],
    assets=[],
    features=["sequence.keyframes", "sequence.motion_presets", "sequence.serialization", "sequence.export", "control_passes.optical_flow"],
    timeout_seconds=180,
)
def timeline_sequence_export(ctx):
    ctx.open_editor(keep_builtin=True)
    ctx.page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
    with ctx.step("configure_and_author_timeline"):
        authored = ctx.page.evaluate(
            """() => {
                const api = window.Poser3DSequenceTimeline;
                api.setConfig({ frameCount: 4, fps: 12, sourceMode: 'keyframes', easing: 'linear', animateCamera: true, groundFeet: true });
                api.applyMotionPreset('wave_loop', { loops: 1 });
                api.applyCameraPreset('orbit_right');
                api.seekFrame(0);
                return { state: api.getState(), keys: api.getKeyframes().length };
            }"""
        )
        ctx.check(authored["state"]["frameCount"] == 4, "Timeline frame count did not apply", authored=authored)
        ctx.check(authored["keys"] >= 2, "Motion preset did not author keyframes", authored=authored)
    with ctx.step("timeline_serialization_roundtrip"):
        roundtrip = ctx.page.evaluate(
            """() => {
                const api = window.Poser3DSequenceTimeline;
                const saved = api.serializeState();
                api.clearKeyframes();
                const cleared = api.getKeyframes().length;
                const restored = api.restoreState(saved);
                return { cleared, restored, keyframes: api.getKeyframes().length, state: api.getState() };
            }"""
        )
        ctx.check(roundtrip["cleared"] == 0, "Timeline clear failed", roundtrip=roundtrip)
        ctx.check(roundtrip["restored"] is True and roundtrip["keyframes"] >= 2, "Timeline serialization restore failed", roundtrip=roundtrip)
    with ctx.step("export_sequence_frames"):
        exported = ctx.page.evaluate(
            """async () => window.Poser3DSequenceTimeline.exportSequence({
                passes: ['openpose', 'depth', 'line_art', 'optical_flow'],
                width: 96,
                height: 96
            })"""
        )
        ctx.check(exported.get("ok") is True, "Sequence export failed", exported=exported)
        sequence_id = exported.get("sequence_id")
        sessions = getattr(ctx.server_state, "sequence_sessions", {})
        session = sessions.get(sequence_id)
        ctx.check(bool(session), "Mock host did not store finished sequence", sequence_id=sequence_id, sessions=list(sessions))
        ctx.check(len(session["frames"]) == 4, "Exported frame count mismatch", received=len(session["frames"]))
        for frame_index, passes in session["frames"].items():
            for pass_name in ["openpose", "depth", "line_art", "optical_flow"]:
                ctx.check(pass_name in passes and passes[pass_name].startswith("data:image/"), "Exported frame missing pass data", frame=frame_index, pass_name=pass_name)
        ctx.record_metric("sequence_export", {"sequence_id": sequence_id, "frames": len(session["frames"]), "passes": session["passes"]})
    ctx.screenshot("timeline_sequence")
    ctx.assert_console_clean()


@scenario(
    "rw.process.bvh_mocap_import",
    title="Import BVH mocap through the file input, retarget canonical bones, scrub, and serialize the resulting clip state",
    profiles=["core", "full"],
    assets=[],
    features=["mocap.bvh_import", "animation.clip_scrubber", "workflow.serialization_restore"],
    timeout_seconds=120,
)
def bvh_mocap_import(ctx):
    ctx.open_editor(keep_builtin=True)
    ctx.page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
    bvh_path = write_test_bvh(ctx.artifact_dir / "canonical_minimal.bvh")
    with ctx.step("upload_bvh_file"):
        before = ctx.page.evaluate("() => builtInCharacters()[0]?.animationClips?.length || 0")
        ctx.page.set_input_files("#bvh-upload", str(bvh_path))
        ctx.page.wait_for_function(
            "(before) => (builtInCharacters()[0]?.animationClips?.length || 0) > before",
            arg=before,
            timeout=15000,
        )
        loaded = ctx.page.evaluate(
            """() => {
                const item = builtInCharacters()[0];
                const clip = item.animationClips[item.animationClips.length - 1];
                return {
                    clips: item.animationClips.length,
                    name: clip?.name,
                    duration: clip?.duration,
                    state: window.Poser3DAnimation.getState(),
                    timeline: window.Poser3DSequenceTimeline.getState()
                };
            }"""
        )
        ctx.check(loaded["name"] == "canonical_minimal", "BVH clip name missing", loaded=loaded)
        ctx.check((loaded["duration"] or 0) > 0.1, "BVH clip duration invalid", loaded=loaded)
        ctx.check(loaded["timeline"]["sourceMode"] == "clip", "BVH import did not switch timeline to clip mode", loaded=loaded)
    with ctx.step("scrub_and_serialize_bvh_pose"):
        zero_seek = ctx.page.evaluate("() => window.Poser3DAnimation.seek(0, { markDirty: false })")
        ctx.check(zero_seek.get("ok") is True, "BVH clip frame-zero seek failed", seek=zero_seek)
        zero_metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: false })")
        zero_character = next((obj for obj in zero_metadata.get("objects", []) if obj.get("is_character")), None)
        seek = ctx.page.evaluate("() => window.Poser3DAnimation.seek(0.08, { markDirty: true })")
        ctx.check(seek.get("ok") is True, "BVH clip seek failed", seek=seek)
        metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: false })")
        character = next((obj for obj in metadata.get("objects", []) if obj.get("is_character")), None)
        ctx.check(bool(character and character.get("bone_pose")), "BVH-posed character bone state missing from workflow metadata")
        ctx.check(
            bool(zero_character and zero_character.get("bone_pose")) and zero_character.get("bone_pose") != character.get("bone_pose"),
            "BVH scrub did not change the serialized bone pose",
            zero_pose=zero_character.get("bone_pose") if zero_character else None,
            later_pose=character.get("bone_pose") if character else None,
        )
    ctx.screenshot("bvh_mocap")
    ctx.assert_console_clean()


@scenario(
    "rw.process.scene_objects_constraints_workflow",
    title="Combine a real prop, catalog furniture, hand attachment, metadata, lock state, and workflow restore",
    profiles=["core", "full"],
    assets=["avocado"],
    features=["scene_objects.catalog", "constraints.attachments", "objects.metadata_locking", "workflow.serialization_restore"],
    timeout_seconds=180,
)
def scene_objects_constraints_workflow(ctx):
    ctx.open_editor(keep_builtin=True)
    ctx.page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
    with ctx.step("import_real_prop_and_spawn_catalog_chair"):
        ctx.import_asset("avocado")
        spawned = ctx.page.evaluate(
            """async () => {
                const asset = window.Poser3DSceneObjects.assets().find((entry) => entry.category === 'Seating') || window.Poser3DSceneObjects.assets()[0];
                const item = await window.Poser3DSceneObjects.spawn(asset.id, { markDirty: true });
                window.__rwCatalogItem = item;
                return { asset: asset.id, spawned: Boolean(item), objectCount: sceneRegistry.length };
            }"""
        )
        ctx.check(spawned["spawned"] is True, "Catalog furniture spawn failed", spawned=spawned)
    with ctx.step("attach_real_prop_to_hand"):
        attached = ctx.page.evaluate(
            """() => {
                const host = builtInCharacters()[0];
                const prop = window.__rwItems.avocado;
                const res = window.Poser3DConstraints.createAttachment(String(prop.id), 'right_hand', { hostObjectId: String(host.id) });
                window.Poser3DConstraints.apply();
                return { res, diagnostics: window.Poser3DConstraints.diagnostics() };
            }"""
        )
        ctx.check(attached["res"].get("ok") is True, "Real prop attachment failed", attached=attached)
        attachments = attached["diagnostics"].get("attachments") or []
        ctx.check(bool(attachments), "Attachment diagnostics missing", diagnostics=attached["diagnostics"])
        ctx.check(max((entry.get("residual") or 0) for entry in attachments) < 0.02, "Attachment residual too high", attachments=attachments)
    with ctx.step("metadata_lock_and_workflow_roundtrip"):
        workflow = ctx.page.evaluate(
            """() => {
                const prop = window.__rwItems.avocado;
                window.Poser3DObjects.setMetadataField(prop, 'semanticTag', 'food prop');
                window.Poser3DObjects.setMetadataField(prop, 'role', 'held object');
                window.Poser3DObjects.setLocked(prop, true, { markDirty: true });
                const metadata = window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true });
                window.Poser3DObjects.setMetadataField(prop, 'semanticTag', 'invalidated');
                window.Poser3DObjects.setMetadataField(prop, 'role', 'invalidated');
                window.Poser3DObjects.setLocked(prop, false, { markDirty: false });
                window.Poser3DConstraints.clear({ markDirty: false, silent: true });
                const accepted = restoreSceneState(metadata);
                const restoredProp = sceneRegistry.find((entry) => String(entry.id) === String(prop.id));
                return {
                    accepted,
                    locked: restoredProp?.locked === true,
                    tag: restoredProp?.semanticTag,
                    role: restoredProp?.role,
                    objectCount: sceneRegistry.length,
                    constraints: window.Poser3DConstraints.list().length
                };
            }"""
        )
        ctx.check(workflow["accepted"] is True, "Workflow restore rejected scene", workflow=workflow)
        ctx.check(workflow["locked"] is True, "Workflow restore did not restore lock state", workflow=workflow)
        ctx.check(workflow["tag"] == "food prop" and workflow["role"] == "held object", "Workflow restore did not restore object metadata", workflow=workflow)
        ctx.check(workflow["constraints"] >= 1, "Workflow restore lost constraints", workflow=workflow)
    ctx.screenshot("scene_objects_constraints")
    ctx.assert_console_clean()


@scenario(
    "rw.process.editor_surface_controls",
    title="Exercise the editor control surface as one continuous real workflow",
    profiles=["core", "full"],
    assets=["avocado"],
    features=[
        "editor.framing",
        "editor.plan_grid_guides",
        "editor.lighting",
        "editor.render_camera",
        "editor.material_modes",
        "objects.primitives",
        "objects.metadata_locking",
    ],
    timeout_seconds=150,
)
def editor_surface_controls(ctx):
    ctx.open_editor(keep_builtin=True)
    ctx.page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
    ctx.import_asset("avocado")
    with ctx.step("object_and_layout_controls"):
        result = ctx.page.evaluate(
            """async () => {
                const prop = window.__rwItems.avocado;
                window.Poser3DObjects.setMetadataField(prop, 'semanticTag', 'surface-test');
                window.Poser3DObjects.setLocked(prop, true, { markDirty: false });
                const lockedDisabled = document.getElementById('btn-open-autorig')?.hidden === false ? false : true;
                window.Poser3DObjects.setLocked(prop, false, { markDirty: false });
                const primitive = window.Poser3DPrimitives.add('box', { markDirty: false });
                const planBefore = document.getElementById('plan-view-toggle')?.checked === true;
                document.getElementById('plan-view-toggle')?.click();
                const planOn = document.getElementById('plan-view-toggle')?.checked !== planBefore;
                document.getElementById('plan-view-toggle')?.click();
                const planRestored = document.getElementById('plan-view-toggle')?.checked === planBefore;
                const snapBefore = document.getElementById('grid-snap-toggle')?.checked === true;
                document.getElementById('grid-snap-toggle')?.click();
                const snapOn = document.getElementById('grid-snap-toggle')?.checked !== snapBefore;
                document.getElementById('grid-snap-toggle')?.click();
                const snapRestored = document.getElementById('grid-snap-toggle')?.checked === snapBefore;
                window.Poser3DConstraints.setLayoutAidsVisible(true, { markDirty: false });
                const layoutOn = window.Poser3DConstraints.layoutAidsVisible() === true;
                window.Poser3DFraming.frameSelected();
                window.Poser3DFraming.frameAll();
                return { lockedDisabled, primitive: Boolean(primitive), planOn, planRestored, snapOn, snapRestored, layoutOn, objectCount: sceneRegistry.length };
            }"""
        )
        for key in ["primitive", "planOn", "planRestored", "snapOn", "snapRestored", "layoutOn"]:
            ctx.check(result[key] is True, f"Editor control {key} did not activate", result=result)
    with ctx.step("lighting_camera_material_controls"):
        visual = ctx.page.evaluate(
            """() => {
                window.Poser3DLightingPresets.applyPreset('studio_3point', { markDirty: false });
                const lighting = window.Poser3DLightingPresets.serialize?.() || null;
                window.Poser3DCamera.setLocked(true, { markDirty: false });
                const locked = window.Poser3DCamera.isLocked() === true;
                const beforeMode = document.getElementById('keep-materials-toggle')?.checked !== false;
                document.getElementById('keep-materials-toggle')?.click();
                const clayMode = document.getElementById('keep-materials-toggle')?.checked === false;
                document.getElementById('keep-materials-toggle')?.click();
                const restoredMode = document.getElementById('keep-materials-toggle')?.checked !== false;
                const orthoBefore = window.Poser3DCameraViews?.getState?.()?.orthographic === true;
                window.Poser3DCameraViews?.setOrthographic?.(!orthoBefore);
                const orthoChanged = window.Poser3DCameraViews?.getState?.()?.orthographic !== orthoBefore;
                window.Poser3DCameraViews?.setOrthographic?.(orthoBefore);
                return { lighting, locked, beforeMode, clayMode, restoredMode, orthoChanged };
            }"""
        )
        ctx.check(bool(visual["lighting"]), "Lighting preset did not serialize", visual=visual)
        ctx.check(visual["locked"] is True, "Render camera lock failed", visual=visual)
        ctx.check(visual["clayMode"] is True and visual["restoredMode"] == visual["beforeMode"], "Material mode toggle did not roundtrip", visual=visual)
        ctx.check(visual["orthoChanged"] is True, "Orthographic camera toggle failed", visual=visual)
    with ctx.step("capture_after_control_sweep"):
        bundle = ctx.page.evaluate("() => window.Poser3DCamera.captureControlBundle({ width: 128, height: 128, passes: ['depth', 'normal'] })")
        passes = bundle.get("passes") if isinstance(bundle, dict) else {}
        ctx.check(all(isinstance(passes.get(name), str) for name in ["depth", "normal"]), "Control sweep capture failed", passKeys=list(passes))
    ctx.screenshot("editor_surface")
    ctx.assert_console_clean()


def http_json(url, *, method="GET", payload=None, data=None, headers=None, timeout=10):
    body = data
    request_headers = dict(headers or {})
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=request_headers, method=method)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8") or "{}")


def multipart_file_body(field_name: str, file_name: str, payload: bytes):
    boundary = "----poser3d-realworld-boundary"
    head = (
        f"--{boundary}\r\n"
        f"Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{file_name}\"\r\n"
        "Content-Type: application/octet-stream\r\n\r\n"
    ).encode("utf-8")
    tail = f"\r\n--{boundary}--\r\n".encode("utf-8")
    return head + payload + tail, f"multipart/form-data; boundary={boundary}"


@scenario(
    "rw.process.host_control_pack_contract",
    title="Exercise upload/status/clear host endpoints, a real browser control-pack send, and packaged workflow contracts",
    profiles=["core", "full"],
    assets=["yedp_fingered_rig"],
    features=["host.status_endpoints", "control_pack.backend_contract", "workflow.templates", "control_passes.capture"],
    timeout_seconds=240,
)
def host_control_pack_contract(ctx):
    ctx.open_editor(query="realworld=1&node_id=rw-host-contract")
    ctx.import_asset("yedp_fingered_rig")

    with ctx.step("upload_status_and_clear_real_glb"):
        asset_path = ctx.asset_file("yedp_fingered_rig")
        body, content_type = multipart_file_body("file", asset_path.name, asset_path.read_bytes())
        upload = http_json(
            ctx.base_url + "/Poser3D/UploadGLB",
            method="POST",
            data=body,
            headers={"Content-Type": content_type},
            timeout=20,
        )
        ctx.check(upload.get("status") == "success" and str(upload.get("url", "")).endswith(".glb"), "Real GLB upload endpoint failed", upload=upload)
        uploaded_status = http_json(ctx.base_url + "/Poser3D/GLBStatus", timeout=10)
        ctx.check(uploaded_status.get("exists") is True and uploaded_status.get("format") == "glb", "Uploaded GLB status missing", status=uploaded_status)
        cleared = http_json(ctx.base_url + "/Poser3D/ClearGLB", method="POST", payload={}, timeout=10)
        after_clear = http_json(ctx.base_url + "/Poser3D/GLBStatus", timeout=10)
        ctx.check(cleared.get("status") == "success" and after_clear.get("exists") is False, "ClearGLB endpoint did not clear uploaded state", cleared=cleared, after_clear=after_clear)
        ctx.record_metric("host_upload_status_clear", {"upload": upload, "uploaded_status": uploaded_status, "after_clear": after_clear})

    with ctx.step("browser_control_pack_send_and_node_status"):
        before = http_json(ctx.base_url + "/Poser3D/Status?node_id=rw-host-contract", timeout=10)
        send_report = ctx.page.evaluate("() => sendMemoryToNode()")
        ctx.check(send_report.get("validation", {}).get("valid") is True, "Browser send report rejected the real rig scene", send_report=send_report)
        status = http_json(ctx.base_url + "/Poser3D/Status?node_id=rw-host-contract", timeout=10)
        required_passes = {"shaded_mesh", "openpose", "depth", "normal", "label_id", "line_art"}
        ctx.check(status.get("has_pose") is True and status.get("control_pack_available") is True, "Node status did not record the browser control-pack send", status=status)
        ctx.check(status.get("sent_at") == send_report.get("sent_at"), "Node status was stale and did not come from the explicit browser send", sent_at=status.get("sent_at"), send_report_sent_at=send_report.get("sent_at"))
        ctx.check(required_passes.issubset(set(status.get("passes") or [])), "Node status control-pack pass list incomplete", status=status)
        ctx.check(status.get("people_count") >= 1 and status.get("object_count") >= 1, "Node status did not summarize the real rig correctly", status=status)
        ctx.record_metric("host_control_pack_status", {"before": before, "send_report": send_report, "status": status})

    with ctx.step("packaged_workflows_match_real_control_pack_contract"):
        repo_root = Path(__file__).resolve().parents[3]
        template_dir = repo_root / "example_workflows"
        templates = sorted(template_dir.glob("*.json"))
        ctx.check(len(templates) >= 10, "Workflow template package is unexpectedly small", count=len(templates))
        expected_prefix = [
            "shaded_mesh_image",
            "openpose_image",
            "depth_image",
            "normal_image",
            "color_id_image",
            "object_masks",
            "alpha_mask",
            "pose_keypoints_json",
            "control_pack_json",
        ]
        expander_count = 0
        poser_node_count = 0
        errors = []
        for path in templates:
            data = json.loads(path.read_text(encoding="utf-8"))
            nodes = data.get("nodes") or []
            poser_node_count += sum(1 for node in nodes if node.get("type") == "Poser3D")
            for node in nodes:
                if node.get("type") != "Poser3DControlPackExpander":
                    continue
                expander_count += 1
                names = [str(output.get("name") or "").split(" (", 1)[0] for output in node.get("outputs") or []]
                valid_prefix = names[:9] == expected_prefix and len(names) in {9, 10, 11}
                valid_appends = len(names) < 10 or names[9] == "line_art_image"
                valid_appends = valid_appends and (len(names) < 11 or names[10] == "edge_control_image")
                if not valid_prefix or not valid_appends:
                    errors.append({"template": path.name, "outputs": names})
        ctx.check(not errors, "Packaged ControlPackExpander output order/schema drifted from the backend contract", errors=errors)
        ctx.check(expander_count >= 10 and poser_node_count >= 10, "Packaged workflows do not exercise the Poser3D control-pack ecosystem", expanders=expander_count, poser_nodes=poser_node_count)
        ctx.record_metric("workflow_template_contract", {"templates": len(templates), "expanders": expander_count, "poser_nodes": poser_node_count})
    ctx.screenshot("host_control_pack_contract")
    ctx.assert_console_clean()
