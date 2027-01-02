"""End-to-end editor process scenarios driven by real assets and real host contracts."""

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
        seek = ctx.page.evaluate("() => window.Poser3DAnimation.seek(0.08, { markDirty: true })")
        ctx.check(seek.get("ok") is True, "BVH clip seek failed", seek=seek)
        metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: false })")
        character = next((obj for obj in metadata.get("objects", []) if obj.get("is_character")), None)
        ctx.check(bool(character and character.get("bone_pose")), "BVH-posed character bone state missing from workflow metadata")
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
                window.Poser3DObjects.setLocked(prop, false, { markDirty: false });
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
