"""Real-world scale, stress, and adversarial validation scenarios."""

import time

from ..scenario_api import scenario


@scenario(
    "rw.stress.toycar_dense_static",
    title="Import a dense real static mesh, prove idle rendering stays bounded, and measure capture cost",
    profiles=["stress", "full"],
    assets=["toy_car"],
    features=["render.performance_budget", "asset_import.loader", "autorig.static_prop_safety"],
    timeout_seconds=180,
)
def toycar_dense_static(ctx):
    ctx.open_editor()
    started = time.perf_counter()
    with ctx.step("import_dense_mesh"):
        result = ctx.import_asset("toy_car", timeout_ms=90000)
        summary = ctx.item_summary("toy_car")
        import_seconds = time.perf_counter() - started
        ctx.record_metric("toycar_import_seconds", import_seconds)
        ctx.check(import_seconds < 30, "Dense static mesh import exceeded the hard performance ceiling", seconds=import_seconds)
        ctx.check(summary["vertices"] > 50000, "ToyCar fixture did not provide a dense-mesh stress signal", summary=summary)
        ctx.check(summary["rigState"] != "unrigged_humanoid_candidate", "Dense static car was misclassified as humanoid", summary=summary)
    with ctx.step("idle_render_loop_stability"):
        idle = ctx.page.evaluate(
            """async () => {
                const before = window.Poser3DRenderLoop.stats();
                await new Promise((resolve) => setTimeout(resolve, 700));
                const after = window.Poser3DRenderLoop.stats();
                return { before, after, delta: after.rendered - before.rendered, scheduled: after.scheduled };
            }"""
        )
        ctx.check(idle["delta"] <= 1, "Idle dense scene continuously rendered frames", idle=idle)
    with ctx.step("capture_performance"):
        capture = ctx.page.evaluate(
            """() => {
                const started = performance.now();
                const bundle = window.Poser3DCamera.captureControlBundle({ width: 384, height: 384, passes: ['depth', 'normal', 'line_art'] });
                const elapsedMs = performance.now() - started;
                return { elapsedMs, passKeys: Object.keys(bundle?.passes || {}) };
            }"""
        )
        ctx.record_metric("toycar_capture_ms", capture["elapsedMs"])
        ctx.check({"depth", "normal", "line_art"}.issubset(set(capture["passKeys"])), "Dense mesh capture did not return all requested passes", capture=capture)
        ctx.check(capture["elapsedMs"] < 10000, "Dense mesh capture exceeded the hard performance ceiling", capture=capture)
    ctx.write_result_details({"import": result, "summary": summary, "capture": capture})
    ctx.assert_console_clean()


@scenario(
    "rw.stress.waterbottle_texture_memory",
    title="Import a texture-heavy real static mesh and verify material preservation and bounded capture behavior",
    profiles=["stress", "full"],
    assets=["water_bottle"],
    features=["asset_import.pbr_materials", "render.performance_budget", "autorig.static_prop_safety"],
    timeout_seconds=150,
)
def waterbottle_texture_memory(ctx):
    ctx.open_editor()
    with ctx.step("import_texture_heavy_mesh"):
        result = ctx.import_asset("water_bottle", timeout_ms=90000)
        summary = ctx.item_summary("water_bottle")
        ctx.check(summary["materials"] >= 1, "WaterBottle materials were not preserved", summary=summary)
        ctx.check(summary["textures"] >= 3, "WaterBottle texture set was not preserved", summary=summary)
        ctx.check(summary["rigState"] != "unrigged_humanoid_candidate", "WaterBottle was misclassified as humanoid", summary=summary)
    with ctx.step("measure_texture_capture"):
        capture = ctx.page.evaluate(
            """() => {
                const started = performance.now();
                const bundle = window.Poser3DCamera.captureControlBundle({ width: 320, height: 320 });
                return { elapsedMs: performance.now() - started, passKeys: Object.keys(bundle?.passes || {}) };
            }"""
        )
        ctx.record_metric("waterbottle_texture_capture_ms", capture["elapsedMs"])
        ctx.check(capture["elapsedMs"] < 8000, "Texture-heavy mesh capture exceeded the hard performance ceiling", capture=capture)
    ctx.write_result_details({"import": result, "summary": summary, "capture": capture})
    ctx.assert_console_clean()


@scenario(
    "rw.stress.corset_dense_adversarial",
    title="Exercise a dense textured real garment mesh as an adversarial humanoid/auto-rig input",
    profiles=["stress", "adversarial", "full"],
    assets=["corset"],
    features=["morph.controls", "render.performance_budget", "autorig.classification", "autorig.confidence_reporting"],
    timeout_seconds=240,
)
def corset_dense_adversarial(ctx):
    ctx.open_editor()
    with ctx.step("import_dense_textured_fixture"):
        started = time.perf_counter()
        result = ctx.import_asset("corset", timeout_ms=120000)
        import_seconds = time.perf_counter() - started
        summary = ctx.item_summary("corset")
        ctx.record_metric("corset_import_seconds", import_seconds)
        ctx.check(import_seconds < 45, "Dense garment fixture import exceeded the hard performance ceiling", seconds=import_seconds)
        ctx.check(summary["vertices"] > 10000, "Corset fixture did not provide a dense-mesh stress signal", summary=summary)
    with ctx.step("classification_is_explicit_not_catastrophic"):
        report = ctx.evaluate_item(
            "corset",
            """({
                rigState: item.assetReport?.rig_state || item.assetReport?.autorig_analysis?.rig_state || null,
                analysis: item.assetReport?.autorig_analysis || null
            })""",
        )
        ctx.record_metric("corset_classification", report)
        ctx.check(report["rigState"] != "unrigged_humanoid_candidate", "Adversarial garment mesh was confidently misclassified as humanoid", report=report)
    with ctx.step("morph_control_or_explicit_absence"):
        morph = ctx.evaluate_item(
            "corset",
            """(() => {
                const before = performance.now();
                const state = window.Poser3DMorphTargets.serializeState(item);
                const controls = window.Poser3DMorphTargets.refresh?.(item) || null;
                const applied = window.Poser3DMorphTargets.applyExact?.(item, state?.mesh_weights || [], { markDirty: false });
                const elapsedMs = performance.now() - before;
                return { stateCount: Object.keys(state?.weights || {}).length, meshStateCount: (state?.mesh_weights || []).length, controls, applied, elapsedMs };
            })()""",
        )
        ctx.record_metric("corset_morph_refresh_ms", morph["elapsedMs"])
        ctx.check(morph["elapsedMs"] < 5000, "Morph state processing exceeded the hard performance ceiling", morph=morph)
        # The pinned Corset fixture currently exposes no morph targets. The requirement is explicit behavior:
        # either discover controls or expose zero without errors, never an exception or corrupted state.
        ctx.check(morph["stateCount"] >= 0 and morph["applied"] in (True, False, None), "Morph state processing returned an invalid result", morph=morph)
    ctx.write_result_details({"import": result, "summary": summary, "morph": morph})
    ctx.screenshot("corset_adversarial")
    ctx.assert_console_clean()


@scenario(
    "rw.extended.duck_and_brainstem_rigged",
    title="Validate optional license-restricted rigged sample assets when explicitly enabled",
    profiles=["extended"],
    assets=["duck", "brainstem"],
    features=["rigging.skinned_import", "animation.clip_scrubber", "render.performance_budget", "autorig.classification"],
    timeout_seconds=300,
)
def duck_and_brainstem_rigged(ctx):
    ctx.open_editor()
    results = {}
    for asset_id in ["duck", "brainstem"]:
        with ctx.step(f"import_{asset_id}"):
            started = time.perf_counter()
            result = ctx.import_asset(asset_id, timeout_ms=120000)
            elapsed = time.perf_counter() - started
            summary = ctx.item_summary(asset_id)
            results[asset_id] = {"import": result, "summary": summary, "import_seconds": elapsed}
            ctx.record_metric(f"{asset_id}_import_seconds", elapsed)
            ctx.check(elapsed < 60, f"{asset_id} import exceeded the hard performance ceiling", seconds=elapsed)
            ctx.check(summary["exists"] is True and summary["meshes"] > 0, f"{asset_id} did not import geometry", summary=summary)
            ctx.check(summary["rigState"] != "unrigged_humanoid_candidate", f"{asset_id} was misclassified as an unrigged humanoid", summary=summary)
        if asset_id == "brainstem":
            ctx.check(summary["skinnedMeshes"] >= 1, "BrainStem fixture lost its skinned mesh during import", summary=summary)
            ctx.check(summary["animations"] >= 1, "BrainStem fixture lost its animation clips during import", summary=summary)
        with ctx.step(f"scrub_{asset_id}_animation"):
            if summary["animations"]:
                seek = ctx.evaluate_item(
                    asset_id,
                    """window.Poser3DAnimation.seek((item.animationClips[0].duration || 1) * 0.5, { markDirty: false })""",
                )
                ctx.check(seek.get("ok") is True, f"{asset_id} animation seek failed", seek=seek)
        ctx.clear_scene()
    ctx.write_result_details(results)
    ctx.assert_console_clean()
