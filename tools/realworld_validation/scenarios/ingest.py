"""Real-world asset ingestion, animation, morph, and material compatibility scenarios."""

import json

from ..scenario_api import scenario


@scenario(
    "rw.ingest.cesium_ui_upload_animation",
    title="Upload CesiumMan through the real UI path, preserve skinning/animation, and capture controls",
    profiles=["core", "full"],
    assets=["cesium_man"],
    features=[
        "asset_import.ui_upload",
        "asset_import.bootstrap_persistence",
        "rigging.skinned_import",
        "animation.clip_scrubber",
        "control_passes.capture",
        "workflow.portable_asset_metadata",
    ],
    timeout_seconds=120,
)
def cesium_ui_upload_animation(ctx):
    ctx.open_editor()
    with ctx.step("upload_real_glb_through_input"):
        result = ctx.import_asset("cesium_man", ui_upload=True)
        ctx.check(result["active"] is True, "Uploaded asset did not become active", result=result)
    with ctx.step("validate_imported_real_rig"):
        summary = ctx.item_summary("cesium_man")
        ctx.check(summary["skinnedMeshes"] >= 1, "CesiumMan skinned mesh was not preserved", summary=summary)
        ctx.check(summary["bones"] >= 10, "CesiumMan skeleton is missing or unexpectedly small", summary=summary)
        ctx.check(summary["animations"] >= 1, "CesiumMan animation clip was not preserved", summary=summary)
    with ctx.step("scrub_animation_and_compare_pose"):
        seek = ctx.page.evaluate(
            """() => {
                const clips = window.Poser3DAnimation.getClips();
                if (!clips.length) return { ok: false, reason: 'no-clips' };
                const duration = clips[0].duration;
                window.Poser3DAnimation.setClip(0, { markDirty: false });
                return window.Poser3DAnimation.seek(Math.max(0.01, duration * 0.5), { markDirty: false });
            }"""
        )
        ctx.check(seek.get("ok") is True, "Animation seek failed", seek=seek)
        ctx.check(seek.get("time", 0) > 0, "Animation seek did not advance time", seek=seek)
    with ctx.step("capture_aligned_control_passes"):
        bundle = ctx.page.evaluate(
            """() => window.Poser3DCamera.captureControlBundle({ width: 160, height: 160, passes: ['openpose', 'depth', 'normal', 'line_art'] })"""
        )
        ctx.check(bool(bundle), "Control bundle capture returned no result")
        passes = bundle.get("passes") if isinstance(bundle, dict) else {}
        for name in ["openpose", "depth", "normal", "line_art"]:
            ctx.check(isinstance(passes.get(name), str) and passes[name].startswith("data:image/"), f"Missing {name} control pass", passKeys=list(passes))
    with ctx.step("inspect_and_restore_workflow_portable_asset_metadata"):
        ctx.evaluate_item(
            "cesium_man",
            """(() => {
                item.root.position.x += 0.37;
                item.root.updateMatrixWorld(true);
                return true;
            })()""",
        )
        metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true })")
        objects = metadata.get("objects") or []
        uploaded = [obj for obj in objects if obj.get("asset_id")]
        ctx.check(bool(uploaded), "Uploaded asset was absent from workflow metadata", objectNames=[obj.get("name") for obj in objects])
        asset_id = uploaded[0]["asset_id"]
        ctx.check(asset_id in (metadata.get("assets") or {}), "Portable asset payload missing from workflow metadata", asset_id=asset_id, assetKeys=list(metadata.get("assets") or {}))
        expected_x = float((uploaded[0].get("position") or [0])[0] or 0)
        ctx.clear_scene()
        ctx.page.evaluate("(scene) => beginSceneRestore(scene, { markDirty: false })", metadata)
        ctx.page.wait_for_function(
            "(assetId) => sceneRegistry.some((item) => item.assetId === assetId)",
            arg=asset_id,
            timeout=20000,
        )
        accepted = ctx.page.evaluate("(scene) => restoreSceneState(scene)", metadata)
        ctx.check(accepted is True, "Portable workflow restore did not complete after asset reload")
        restored = ctx.page.evaluate(
            """(assetId) => {
                const item = sceneRegistry.find((entry) => entry.assetId === assetId);
                window.__rwItems.cesium_man = item;
                let skinned = 0;
                let bones = 0;
                item?.root.traverse((object) => {
                    if (object.isSkinnedMesh) skinned += 1;
                    if (object.isBone) bones += 1;
                });
                return { exists: Boolean(item), skinned, bones, animations: item?.animationClips?.length || 0, x: item?.root.position.x || 0 };
            }""",
            asset_id,
        )
        ctx.check(restored["exists"] and restored["skinned"] >= 1 and restored["bones"] >= 10, "Portable restore did not reconstruct the skinned uploaded asset", restored=restored)
        ctx.check(restored["animations"] >= 1, "Portable restore did not preserve animation clips", restored=restored)
        ctx.check(abs(restored["x"] - expected_x) < 0.01, "Portable restore did not restore object transform", restored=restored, expected_x=expected_x)
        ctx.record_metric("cesium_upload_summary", {"summary": summary, "seek": seek, "portable_restore": restored})
    ctx.screenshot("cesium_uploaded_animation")
    ctx.assert_console_clean()


@scenario(
    "rw.ingest.riggedfigure_animation_restore",
    title="Import RiggedFigure, scrub its clip, serialize and restore exact animated pose state",
    profiles=["core", "full"],
    assets=["rigged_figure"],
    features=["asset_import.loader", "animation.clip_scrubber", "workflow.serialization_restore", "history.undo_redo"],
    timeout_seconds=120,
)
def riggedfigure_animation_restore(ctx):
    ctx.open_editor()
    ctx.import_asset("rigged_figure", ui_upload=True)
    summary = ctx.item_summary("rigged_figure")
    ctx.check(summary["skinnedMeshes"] >= 1, "RiggedFigure skinning missing", summary=summary)
    ctx.check(summary["animations"] >= 1, "RiggedFigure animation missing", summary=summary)
    with ctx.step("pose_at_mid_clip"):
        seek = ctx.page.evaluate("() => window.Poser3DAnimation.seek(0.35, { markDirty: true })")
        ctx.check(seek.get("ok") is True, "RiggedFigure seek failed", seek=seek)
    with ctx.step("serialize_scene"):
        metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true })")
        ctx.write_result_details({"metadata": metadata})
        ctx.check(bool(metadata.get("objects")), "Scene metadata has no objects")
        ctx.check(any(obj.get("animation_clip_count", 0) >= 1 for obj in metadata["objects"]), "Animation clip count missing from metadata")
    ctx.page.evaluate("""() => {
        window.Poser3DCamera?.flushDamping?.();
        window.Poser3DHistory.reset();
    }""")
    with ctx.step("undo_redo_animation_state"):
        ctx.page.evaluate("() => window.Poser3DHistory.commit()")
        ctx.page.wait_for_function("() => window.Poser3DHistory.canUndo()", timeout=10000)
        object_id = ctx.evaluate_item("rigged_figure", "item.id")
        state_args = {"objectId": object_id}
        before = ctx.page.evaluate("(args) => JSON.stringify(window.Poser3DAnimation.getState(args))", state_args)
        before_time = json.loads(before).get("time") or 0
        ctx.page.click("#btn-undo")
        ctx.page.wait_for_function(
            "(args) => window.Poser3DHistory.debugInfo().applying === false && Math.abs(window.Poser3DAnimation.getState({ objectId: args.objectId }).time - args.beforeTime) > 0.005",
            arg={"objectId": object_id, "beforeTime": before_time},
            timeout=15000,
        )
        undone = ctx.page.evaluate("(args) => JSON.stringify(window.Poser3DAnimation.getState(args))", state_args)
        ctx.check(undone != before, "Undo did not change the animation-scrubbed object state", before=before, undone=undone)
        ctx.page.click("#btn-redo")
        ctx.page.wait_for_function(
            "(args) => window.Poser3DHistory.debugInfo().applying === false && sceneRegistry.some((item) => String(item.id) === String(args.objectId) && (item.animationClips || []).length > 0) && Math.abs(window.Poser3DAnimation.getState({ objectId: args.objectId }).time - args.beforeTime) <= 0.005",
            arg={"objectId": object_id, "beforeTime": before_time},
            timeout=20000,
        )
        after = ctx.page.evaluate("(args) => JSON.stringify(window.Poser3DAnimation.getState(args))", state_args)
        ctx.check(after == before, "Undo/redo did not restore animation state", before=before, after=after)
    ctx.screenshot("riggedfigure_animation")
    ctx.assert_console_clean()


@scenario(
    "rw.ingest.morph_primitives_controls",
    title="Import real morph-target GLB and exercise normalized shape-key controls/reset/serialization",
    profiles=["core", "full"],
    assets=["morph_primitives"],
    features=["morph.controls", "workflow.serialization_restore"],
    timeout_seconds=90,
)
def morph_primitives_controls(ctx):
    ctx.open_editor()
    ctx.import_asset("morph_primitives")
    summary = ctx.item_summary("morph_primitives")
    ctx.check(summary["morphMeshes"] >= 1, "Morph target meshes were not discovered", summary=summary)
    with ctx.step("apply_and_reset_shape_key"):
        morph = ctx.page.evaluate(
            """() => {
                const item = window.__rwItems.morph_primitives;
                window.Poser3DMorphTargets.refresh(item);
                const state = window.Poser3DMorphTargets.serializeState(item);
                const names = Object.keys(state?.weights || {});
                if (!names.length) return { ok: false, reason: 'no-targets' };
                window.Poser3DMorphTargets.apply(item, { [names[0]]: 0.73 }, { markDirty: true });
                const applied = window.Poser3DMorphTargets.serializeState(item)?.weights?.[names[0]];
                const exactState = window.Poser3DMorphTargets.serializeState(item);
                const exactApplied = window.Poser3DMorphTargets.applyExact(item, exactState?.mesh_weights || [], { markDirty: false });
                const initial = state?.weights?.[names[0]] ?? 0;
                window.Poser3DMorphTargets.reset(item, { markDirty: true });
                const reset = window.Poser3DMorphTargets.serializeState(item)?.weights?.[names[0]];
                return { ok: true, name: names[0], initial, applied, exactApplied, reset, targetCount: names.length };
            }"""
        )
        ctx.check(morph.get("ok") is True, "Morph state unavailable", morph=morph)
        ctx.check(abs((morph.get("applied") or 0) - 0.73) < 0.002, "Morph weight did not apply exactly", morph=morph)
        ctx.check(morph.get("exactApplied") is True, "Exact mesh morph state did not apply", morph=morph)
        ctx.check(abs((morph.get("reset") or 0) - (morph.get("initial") or 0)) < 0.002, "Morph reset did not restore the imported rest weight", morph=morph)
    metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true })")
    ctx.check(any(obj.get("morph_target_weights") is not None or obj.get("morph_target_mesh_weights") is not None for obj in metadata.get("objects", [])), "Morph state absent from workflow metadata")
    ctx.screenshot("morph_primitives")
    ctx.assert_console_clean()


@scenario(
    "rw.ingest.unskinned_animation_box",
    title="Import unskinned animated prop and verify ordinary node animation scrubbing",
    profiles=["core", "full"],
    assets=["box_animated"],
    features=["asset_import.loader", "animation.unskinned_clips", "animation.clip_scrubber"],
    timeout_seconds=90,
)
def unskinned_animation_box(ctx):
    ctx.open_editor()
    ctx.import_asset("box_animated")
    summary = ctx.item_summary("box_animated")
    ctx.check(summary["skinnedMeshes"] == 0, "BoxAnimated unexpectedly became skinned", summary=summary)
    ctx.check(summary["animations"] >= 1, "BoxAnimated clip missing", summary=summary)
    seek = ctx.page.evaluate("() => window.Poser3DAnimation.seek(0.4, { markDirty: false })")
    ctx.check(seek.get("ok") is True, "Unskinned animation seek failed", seek=seek)
    ctx.assert_console_clean()


@scenario(
    "rw.ingest.static_props_classification",
    title="Import real static props and verify they do not receive misleading humanoid rig treatment",
    profiles=["core", "full"],
    assets=["avocado", "sheen_chair", "toy_car"],
    features=["autorig.classification", "autorig.static_prop_safety", "asset_import.pbr_materials"],
    timeout_seconds=150,
)
def static_props_classification(ctx):
    ctx.open_editor()
    reports = {}
    for asset_id in ["avocado", "sheen_chair", "toy_car"]:
        with ctx.step(f"import_{asset_id}"):
            ctx.import_asset(asset_id, key=asset_id)
            summary = ctx.item_summary(asset_id)
            reports[asset_id] = summary
            ctx.check(summary["skinnedMeshes"] == 0, f"{asset_id} unexpectedly imported as skinned", summary=summary)
            ctx.check(summary["bones"] == 0, f"{asset_id} unexpectedly imported with bones", summary=summary)
            ctx.check(summary["rigState"] != "unrigged_humanoid_candidate", f"{asset_id} was misclassified as a humanoid candidate", summary=summary)
            ctx.check(summary["materials"] >= 1, f"{asset_id} lost all materials during import", summary=summary)
    ctx.write_result_details({"reports": reports})
    ctx.screenshot("static_props")
    ctx.assert_console_clean()
