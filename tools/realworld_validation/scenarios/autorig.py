"""Real-world derived-mesh auto-rigging scenarios."""

import copy

from ..scenario_api import scenario


def open_humanoid_estimate(ctx, key: str):
    report = ctx.evaluate_item(
        key,
        """({
            rigState: item.assetReport?.rig_state || item.assetReport?.autorig_analysis?.rig_state || null,
            humanoidConfidence: item.assetReport?.autorig_analysis?.humanoid_confidence ?? item.assetReport?.humanoid_confidence ?? null,
            vertices: item.assetReport?.vertex_count || item.assetReport?.autorig_analysis?.vertex_count || 0,
            buttonHidden: document.getElementById('btn-open-autorig')?.hidden !== false
        })""",
    )
    ctx.check(report["rigState"] == "unrigged_humanoid_candidate", "Derived real humanoid mesh was not classified as an unrigged humanoid candidate", report=report)
    ctx.page.evaluate("""() => {
        document.querySelectorAll('details.scene-accordion').forEach((details) => {
            if (details.textContent.includes('Object Metadata')) details.open = true;
        });
    }""")
    ctx.page.wait_for_function("document.getElementById('btn-open-autorig')?.hidden === false", timeout=10000)
    ctx.page.locator("#btn-open-autorig").scroll_into_view_if_needed()
    ctx.page.click("#btn-open-autorig")
    ctx.page.wait_for_selector("#btn-autorig-estimate", state="visible", timeout=10000)
    ctx.page.click("#btn-autorig-estimate")
    ctx.page.wait_for_function("document.getElementById('autorig-preview-panel')?.hidden === false", timeout=20000)
    state = ctx.page.evaluate("() => window.Poser3DAutoRigPreview.state()")
    ctx.check(bool(state), "Skeleton estimate state was unavailable")
    for slot in ["Hips", "Spine", "Head", "LeftArm", "RightArm", "LeftUpLeg", "RightUpLeg"]:
        ctx.check(slot in (state.get("joints") or {}), f"Skeleton estimate is missing {slot}", slots=list((state.get("joints") or {}).keys()))
    return state


def generate_from_preview(ctx, key: str):
    ctx.page.click("#btn-autorig-generate")
    ctx.page.wait_for_function(
        "(key) => Boolean(window.__rwItems?.[key]?.autoRig)",
        arg=key,
        timeout=90000,
    )
    ctx.page.wait_for_timeout(250)
    return ctx.evaluate_item(
        key,
        """({
            schema: item.autoRig?.schema,
            rigType: item.autoRig?.rig_type,
            boneCount: item.autoRig?.skeleton?.bone_slots?.length || 0,
            validation: item.autoRig?.validation || null,
            fingerStatus: item.autoRig?.finger_status || null
        })""",
    )


def assert_generated_rig_quality(ctx, key: str, *, humanoid: bool):
    result = generate_from_preview(ctx, key) if not ctx.evaluate_item(key, "Boolean(item.autoRig)") else ctx.evaluate_item(
        key,
        """({
            schema: item.autoRig?.schema,
            rigType: item.autoRig?.rig_type,
            boneCount: item.autoRig?.skeleton?.bone_slots?.length || 0,
            validation: item.autoRig?.validation || null,
            fingerStatus: item.autoRig?.finger_status || null
        })""",
    )
    validation = result.get("validation") or {}
    totals = validation.get("totals") or {}
    ctx.check(result["schema"] == "poser3d-autorig/v1", "Generated rig schema mismatch", result=result)
    ctx.check(result["boneCount"] >= (20 if humanoid else 2), "Generated rig has too few bones", result=result)
    ctx.check(bool(validation), "Generated rig validation missing", result=result)
    ctx.check(validation.get("passed") is True, "Generated rig validation reported failures", issues=validation.get("issues"), totals=totals)
    ctx.check(totals.get("unweighted_count", 1) == 0, "Generated rig has unweighted vertices", totals=totals)
    ctx.check(totals.get("nan_count", 1) == 0, "Generated rig has NaN weights", totals=totals)
    ctx.check(totals.get("max_weight_error", 1) <= 0.002, "Generated rig weight rows are not normalized", totals=totals)
    ctx.check(totals.get("max_influences", 99) <= 4, "Generated rig exceeds four influences", totals=totals)
    probes = validation.get("probes") or []
    ctx.check(bool(probes), "Generated rig validation has no deformation probes")
    unmoved = [probe.get("slot") for probe in probes if not probe.get("moved")]
    ctx.check(not unmoved, "Generated rig deformation probes did not move", unmoved=unmoved)
    excessive = [
        {"slot": probe.get("slot"), "maximum_stretch": probe.get("maximum_stretch"), "minimum_stretch": probe.get("minimum_stretch")}
        for probe in probes
        if probe.get("maximum_stretch", 1) > 1.65 or probe.get("minimum_stretch", 1) < 0.55
    ]
    ctx.check(not excessive, "Generated rig deformation exceeds stretch/collapse quality gates", excessive=excessive)
    return result


def assert_workflow_rig_roundtrip(ctx, key: str):
    metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true })")
    objects = metadata.get("objects") or []
    rigged = [obj for obj in objects if obj.get("auto_rig")]
    ctx.check(bool(rigged), "Generated rig missing from workflow metadata", objectCount=len(objects))
    payload = rigged[0]["auto_rig"]
    ctx.check(payload.get("schema") == "poser3d-autorig/v1", "Serialized auto-rig schema mismatch", schema=payload.get("schema"))
    weight_data = payload.get("weight_data") or {}
    ctx.check(weight_data.get("encoding") == "fflate-deflate-base64" and bool(weight_data.get("data")), "Serialized auto-rig compressed skin data missing", keys=list(payload))
    roundtrip = ctx.evaluate_item(
        key,
        """(() => {
            const metadata = window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true });
            window.Poser3DAutoRigBinding.unbind(item);
            const unbound = !item.autoRig;
            const accepted = restoreSceneState(metadata);
            return {
                unbound,
                accepted,
                restored: Boolean(item.autoRig),
                validationPassed: item.autoRig?.validation?.passed === true,
                boneCount: item.autoRig?.skeleton?.bone_slots?.length || 0
            };
        })()""",
    )
    ctx.check(roundtrip["unbound"] is True, "Auto-rig unbind did not remove generated rig", roundtrip=roundtrip)
    ctx.check(roundtrip["accepted"] is True, "Workflow restore was not accepted", roundtrip=roundtrip)
    ctx.check(roundtrip["restored"] is True, "Workflow restore did not rebind generated auto-rig", roundtrip=roundtrip)
    ctx.check(roundtrip["validationPassed"] is True, "Restored generated rig failed validation", roundtrip=roundtrip)
    return {"metadata_object": {k: v for k, v in rigged[0].items() if k != "auto_rig"}, "roundtrip": roundtrip}


@scenario(
    "rw.autorig.cesium_stripped_end_to_end",
    title="Strip skinning from real CesiumMan geometry and run the complete humanoid auto-rig pipeline",
    profiles=["core", "full"],
    assets=["cesium_man"],
    features=[
        "autorig.classification",
        "autorig.skeleton_estimation",
        "autorig.weight_generation",
        "autorig.validation_quality",
        "autorig.correctives",
        "autorig.workflow_restore",
        "control_passes.generated_rig",
    ],
    timeout_seconds=240,
)
def cesium_stripped_end_to_end(ctx):
    ctx.open_editor()
    with ctx.step("import_real_mesh_without_skinning"):
        result = ctx.import_asset("cesium_man", strip_skinning=True)
        summary = ctx.item_summary("cesium_man")
        ctx.check(summary["skinnedMeshes"] == 0, "Derived CesiumMan fixture still has skinned meshes", summary=summary)
        ctx.check(summary["bones"] == 0, "Derived CesiumMan fixture still has bones", summary=summary)
        ctx.record_metric("derived_cesium_import", {"import": result, "summary": summary})
    with ctx.step("estimate_skeleton"):
        estimate = open_humanoid_estimate(ctx, "cesium_man")
        ctx.record_metric("cesium_skeleton_estimate", {"jointCount": len(estimate.get("joints") or {}), "warnings": estimate.get("warnings")})
        ctx.screenshot("cesium_skeleton_estimate")
    with ctx.step("generate_and_validate_rig"):
        generated = assert_generated_rig_quality(ctx, "cesium_man", humanoid=True)
        ctx.record_metric("cesium_generated_validation", generated.get("validation"))
        ctx.screenshot("cesium_generated_rig")
    with ctx.step("inspect_and_target_recompute_generated_weights"):
        target_slot = "RightForeArm" if "RightForeArm" in (estimate.get("joints") or {}) else next(iter(estimate.get("joints") or {"Hips": {}}))
        inspection = ctx.evaluate_item(
            "cesium_man",
            """(slot) => {
                const inspection = window.Poser3DAutoRigInspect;
                inspection.enable(item, 'heatmap', slot);
                const heatmap = inspection.active()?.mode === 'heatmap' && inspection.active()?.boneName === slot;
                inspection.setMode('influences');
                const influences = inspection.active()?.mode === 'influences';
                const bent = inspection.toggleBend();
                const restored = inspection.toggleBend();
                inspection.disable();
                return { heatmap, influences, bent, restored, disabled: !inspection.active() };
            }""",
            target_slot,
        )
        ctx.check(inspection["heatmap"] and inspection["influences"] and inspection["disabled"], "Generated-rig weight inspection modes failed", inspection=inspection)
        ctx.check(inspection["bent"] == "bent" and inspection["restored"] == "rest", "Generated-rig bend inspection did not toggle and restore", inspection=inspection)
        corrected_state = copy.deepcopy(estimate)
        joint_position = corrected_state.get("joints", {}).get(target_slot, {}).get("position")
        if isinstance(joint_position, list) and len(joint_position) >= 3:
            joint_position[1] = float(joint_position[1]) + 0.015
        targeted = ctx.page.evaluate(
            """async (args) => {
                const item = window.__rwItems.cesium_man;
                const result = await window.Poser3DAutoRigBinding.recomputeTargeted(item, args.state, [args.slot]);
                return {
                    targeted: result.targeted === true,
                    validationPassed: result.validation?.passed === true,
                    changedSlots: item.autoRig?.weight_generation?.changed_slots || [],
                    updatedVertices: item.autoRig?.weight_generation?.updated_vertices || 0
                };
            }""",
            {"state": corrected_state, "slot": target_slot},
        )
        ctx.check(targeted["targeted"] is True, "Targeted weight recomputation did not run", targeted=targeted)
        ctx.check(target_slot in targeted["changedSlots"], "Targeted recomputation did not record the edited slot", targeted=targeted, slot=target_slot)
        ctx.check(targeted["validationPassed"] is True, "Targeted recomputation produced invalid rig validation", targeted=targeted)
        ctx.record_metric("cesium_targeted_recompute", targeted)
    with ctx.step("capture_control_passes_from_generated_rig"):
        bundle = ctx.page.evaluate(
            """() => window.Poser3DCamera.captureControlBundle({ width: 160, height: 160, passes: ['openpose', 'depth', 'line_art'] })"""
        )
        passes = bundle.get("passes") if isinstance(bundle, dict) else {}
        for name in ["openpose", "depth", "line_art"]:
            ctx.check(isinstance(passes.get(name), str) and len(passes[name]) > 1000, f"Generated-rig {name} pass is missing or empty")
    with ctx.step("workflow_unbind_restore_roundtrip"):
        roundtrip = assert_workflow_rig_roundtrip(ctx, "cesium_man")
        ctx.write_result_details({"roundtrip": roundtrip})
    ctx.assert_console_clean()


@scenario(
    "rw.autorig.riggedfigure_lowpoly_adversarial",
    title="Strip skinning from low-poly RiggedFigure and measure humanoid estimation without accepting silent catastrophic failure",
    profiles=["full"],
    assets=["rigged_figure"],
    features=["autorig.classification", "autorig.skeleton_estimation", "autorig.confidence_reporting"],
    timeout_seconds=180,
)
def riggedfigure_lowpoly_adversarial(ctx):
    ctx.open_editor()
    ctx.import_asset("rigged_figure", strip_skinning=True)
    report = ctx.evaluate_item(
        "rigged_figure",
        """({
            rigState: item.assetReport?.rig_state || item.assetReport?.autorig_analysis?.rig_state || null,
            analysis: item.assetReport?.autorig_analysis || null
        })""",
    )
    ctx.record_metric("riggedfigure_classification", report)
    ctx.check(report["rigState"] in {"unrigged_humanoid_candidate", "unrigged_unknown"}, "Low-poly humanoid received an impossible rig classification", report=report)
    if report["rigState"] == "unrigged_humanoid_candidate":
        estimate = open_humanoid_estimate(ctx, "rigged_figure")
        warnings = estimate.get("warnings") or []
        ctx.check((estimate.get("confidence") or 0) > 0.35, "Low-poly humanoid estimate has unreasonably low confidence", confidence=estimate.get("confidence"), warnings=warnings)
        generated = assert_generated_rig_quality(ctx, "rigged_figure", humanoid=True)
        ctx.record_metric("riggedfigure_generated_validation", generated.get("validation"))
    else:
        reasons = (report.get("analysis") or {}).get("classification_reasons") or []
        ctx.check(bool(reasons), "Low-confidence classification did not explain itself", analysis=report.get("analysis"))
    ctx.screenshot("riggedfigure_adversarial")
    ctx.assert_console_clean()


@scenario(
    "rw.autorig.fox_quadruped_assisted",
    title="Strip skinning from Fox and rig it through the assisted quadruped/template path",
    profiles=["core", "full"],
    assets=["fox"],
    features=["autorig.nonhumanoid_templates", "autorig.weight_generation", "autorig.validation_quality", "autorig.nr_slot_isolation"],
    timeout_seconds=240,
)
def fox_quadruped_assisted(ctx):
    ctx.open_editor()
    with ctx.step("import_real_fox_without_skinning"):
        ctx.import_asset("fox", strip_skinning=True)
        summary = ctx.item_summary("fox")
        ctx.check(summary["skinnedMeshes"] == 0, "Derived Fox fixture still has skinning", summary=summary)
    with ctx.step("infer_or_apply_quadruped_template"):
        setup = ctx.page.evaluate(
            """() => {
                const item = window.__rwItems.fox;
                const inference = window.Poser3DAutoRigTemplates.infer(item);
                window.Poser3DFreeformRigEditor.start(item, { template: inference?.template === 'quadruped' ? 'quadruped' : 'quadruped' });
                const state = window.Poser3DFreeformRigEditor.state();
                return {
                    inference,
                    template: state?.template_id,
                    rigType: state?.rig_type,
                    slots: state?.bone_slots || [],
                    jointCount: Object.keys(state?.joints || {}).length
                };
            }"""
        )
        ctx.check(setup["template"] == "quadruped", "Quadruped template did not initialize", setup=setup)
        ctx.check(setup["rigType"] == "nonhumanoid", "Fox template did not use nonhumanoid rig type", setup=setup)
        ctx.check(setup["jointCount"] >= 12, "Quadruped template created too few joints", setup=setup)
        ctx.check(all(str(slot).startswith("NR") for slot in setup["slots"]), "Fox template leaked into canonical humanoid slots", slots=setup["slots"])
    with ctx.step("generate_quadruped_rig"):
        ctx.page.click("#btn-freeform-generate")
        ctx.page.wait_for_function("Boolean(window.__rwItems?.fox?.autoRig)", timeout=90000)
        generated = assert_generated_rig_quality(ctx, "fox", humanoid=False)
        ctx.check(generated["rigType"] == "nonhumanoid", "Fox generated rig type mismatch", generated=generated)
    with ctx.step("serialize_nr_payload"):
        metadata = ctx.page.evaluate("() => window.Poser3DSceneMetadata.build('realworld-node', { includePortableAssets: true })")
        rig = next((obj.get("auto_rig") for obj in metadata.get("objects", []) if obj.get("auto_rig")), None)
        ctx.check(bool(rig), "Fox auto-rig missing from workflow metadata")
        slots = rig.get("skeleton", {}).get("bone_slots") or []
        ctx.check(slots and all(str(slot).startswith("NR") for slot in slots), "Serialized Fox rig contains non-NR slots", slots=slots)
        ctx.write_result_details({"fox_rig_payload_summary": {"slots": slots, "template_id": rig.get("template_id"), "validation": generated.get("validation")}})
    ctx.screenshot("fox_quadruped_rig")
    ctx.assert_console_clean()


@scenario(
    "rw.autorig.avocado_explicit_custom_chain",
    title="Keep a real static prop unrigged by default, then explicitly create a custom reversible chain",
    profiles=["core", "full"],
    assets=["avocado"],
    features=["autorig.static_prop_safety", "autorig.custom_chain", "autorig.nr_slot_isolation", "history.undo_redo"],
    timeout_seconds=180,
)
def avocado_explicit_custom_chain(ctx):
    ctx.open_editor()
    ctx.import_asset("avocado")
    summary = ctx.item_summary("avocado")
    ctx.check(summary["autoRig"] is False, "Static real prop received a rig before explicit user action", summary=summary)
    ctx.check(summary["rigState"] != "unrigged_humanoid_candidate", "Avocado was misclassified as humanoid", summary=summary)
    with ctx.step("explicitly_place_two_point_chain"):
        setup = ctx.page.evaluate(
            """() => {
                const item = window.__rwItems.avocado;
                window.Poser3DFreeformRigEditor.start(item, { template: 'blank' });
                const box = new THREE.Box3().setFromObject(item.root);
                const center = box.getCenter(new THREE.Vector3());
                const size = box.getSize(new THREE.Vector3());
                const inv = new THREE.Matrix4().copy(item.root.matrixWorld).invert();
                const a = center.clone(); a.y -= size.y * 0.22; a.applyMatrix4(inv);
                const b = center.clone(); b.y += size.y * 0.22; b.applyMatrix4(inv);
                window.Poser3DFreeformRigEditor.addJointAt(a.toArray());
                window.Poser3DFreeformRigEditor.addJointAt(b.toArray());
                const state = window.Poser3DFreeformRigEditor.state();
                return { slots: state?.bone_slots || [], jointCount: Object.keys(state?.joints || {}).length, complete: state?.complete };
            }"""
        )
        ctx.check(setup["jointCount"] >= 2, "Custom chain placement failed", setup=setup)
        ctx.check(all(str(slot).startswith("NRCustom") for slot in setup["slots"]), "Custom prop chain did not use NRCustom slots", setup=setup)
    with ctx.step("generate_and_undo_custom_chain"):
        ctx.page.click("#btn-freeform-generate")
        ctx.page.wait_for_function("Boolean(window.__rwItems?.avocado?.autoRig)", timeout=90000)
        generated = assert_generated_rig_quality(ctx, "avocado", humanoid=False)
        ctx.check(generated["rigType"] == "nonhumanoid", "Custom prop chain rig type mismatch", generated=generated)
        ctx.page.click("#btn-undo")
        ctx.page.wait_for_timeout(250)
        undone = ctx.evaluate_item("avocado", "Boolean(item.autoRig)")
        ctx.check(undone is False, "Undo did not unbind the explicit custom prop rig")
        ctx.page.click("#btn-redo")
        ctx.page.wait_for_timeout(350)
        redone = ctx.evaluate_item("avocado", "Boolean(item.autoRig)")
        ctx.check(redone is True, "Redo did not restore the explicit custom prop rig")
    ctx.screenshot("avocado_custom_chain")
    ctx.assert_console_clean()
