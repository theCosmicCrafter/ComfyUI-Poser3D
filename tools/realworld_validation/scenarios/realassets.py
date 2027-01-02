"""Real user-asset interaction and photo-pose scenarios."""

import base64

from ..scenario_api import scenario
from .autorig import assert_generated_rig_quality, assert_workflow_rig_roundtrip, open_humanoid_estimate


def _positions_delta(before, after, names):
    return {
        name: sum((float(after[name][index]) - float(before[name][index])) ** 2 for index in range(3)) ** 0.5
        for name in names
    }


@scenario(
    "rw.realassets.yedp_fingered_interaction",
    title="Exercise the complete posing stack on a real fingered Mixamo-style rig",
    profiles=["core", "full", "userlocal"],
    assets=["yedp_fingered_rig"],
    features=[
        "asset_import.loader",
        "asset_import.smart_import",
        "rigging.skinned_import",
        "rigging.humanoid_detection",
        "rigging.skin_selection",
        "posing.direct_mesh_drag",
        "posing.analytic_ik",
        "posing.anatomical_limits",
        "posing.autopose_lite",
        "posing.floor_lying",
        "posing.pose_presets",
        "posing.pose_transfer",
        "posing.pose_mask_blend",
        "hands.advanced_state",
        "proportions.controls",
        "control_passes.capture",
    ],
    timeout_seconds=240,
)
def yedp_fingered_interaction(ctx):
    ctx.open_editor()
    with ctx.step("import_real_fingered_rig"):
        ctx.import_asset("yedp_fingered_rig")
        summary = ctx.item_summary("yedp_fingered_rig")
        ctx.check(summary["skinnedMeshes"] > 0, "Yedp rig lost skinned meshes", summary=summary)
        ctx.check(summary["bones"] >= 100, "Yedp rig lost its dense finger skeleton", summary=summary)
        coverage = summary.get("humanoidCoverage") or {}
        ctx.check(coverage.get("matched_count") == 52, "Yedp canonical humanoid detection is incomplete", coverage=coverage)
        ctx.check(coverage.get("has_fingers") is True, "Yedp finger chain detection failed", coverage=coverage)
        ctx.check(summary.get("rigState") == "pre_skinned", "Yedp rig was not classified as pre-skinned", summary=summary)
        ctx.record_metric("yedp_import_summary", summary)

    with ctx.step("skin_weight_surface_selection"):
        picks = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                const rig = item.humanoidRig;
                const hand = rig.getBone('LeftHand').getWorldPosition(new THREE.Vector3());
                const rows = [];
                [[0, 1, 0], [0, 0, 1], [0, 0, -1]].forEach((direction) => {
                    const axis = new THREE.Vector3(...direction);
                    const raycaster = new THREE.Raycaster(
                        hand.clone().add(axis.clone().multiplyScalar(0.25)),
                        axis.clone().multiplyScalar(-1).normalize()
                    );
                    const hit = window.Poser3DSkinSelection.pickBoneBySkinWeights(raycaster, [item]);
                    if (hit) rows.push({ bone: hit.bone?.name, slot: hit.slot });
                });
                return rows;
            }""",
        )
        ctx.check(any(row.get("slot") == "LeftHand" for row in picks), "Skin-weight picking did not resolve the real hand surface", picks=picks)
        ctx.record_metric("yedp_skin_picks", picks)

    with ctx.step("direct_drag_and_analytic_ik"):
        result = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                const rig = item.humanoidRig;
                const world = (slot) => rig.getBone(slot).getWorldPosition(new THREE.Vector3());
                const dist = (a, b) => a.distanceTo(b);
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const descriptor = window.Poser3DDirectPose.resolveChain(rig, 'LeftHand');
                const start = new THREE.Vector3();
                const anchor = new THREE.Vector3();
                window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, start, anchor);
                const before = world('LeftHand').clone();
                const session = {
                    item,
                    root: item.root,
                    humanoidRig: rig,
                    descriptor,
                    startTargetWorld: start.clone(),
                    poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
                };
                const target = start.clone().add(new THREE.Vector3(-0.0005, -0.0005, 0));
                const dragSolved = window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: false });
                item.root.updateMatrixWorld(true);
                const direct = {
                    solved: Boolean(dragSolved),
                    moved: dist(before, world('LeftHand')),
                    error: dist(world('LeftHand'), target)
                };
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const beforeIK = world('RightHand').clone();
                const targetIK = beforeIK.clone().add(new THREE.Vector3(0.0005, -0.0005, 0));
                const ikSolved = window.SkeletonRig.solveIKTarget('righthand', targetIK.toArray());
                item.root.updateMatrixWorld(true);
                return {
                    direct,
                    ik: {
                        ok: ikSolved.ok,
                        canonical: ikSolved.canonical,
                        method: ikSolved.method,
                        clamped: ikSolved.clamped,
                        moved: dist(beforeIK, world('RightHand')),
                        error: dist(world('RightHand'), targetIK)
                    }
                };
            }""",
        )
        ctx.check(result["direct"]["solved"] is True, "Direct mesh drag did not solve on Yedp", result=result)
        ctx.check(result["direct"]["error"] < 1e-5, "Direct mesh drag missed its reachable target", result=result)
        ctx.check(result["ik"]["ok"] is True and result["ik"]["canonical"] is True, "Canonical analytic IK failed on Yedp", result=result)
        ctx.check(result["ik"]["error"] < 1e-5, "Analytic IK missed its reachable target", result=result)
        ctx.record_metric("yedp_direct_ik", result)

    with ctx.step("anatomical_limits_on_real_axes"):
        limits = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                const rig = item.humanoidRig;
                const adapter = rig.adapter;
                const bone = rig.getBone('LeftForeArm');
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
                adapter.setBoneFromCanonicalWorldQuaternion('LeftForeArm', bone, base.clone().multiply(new THREE.Quaternion().setFromAxisAngle(
                    new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(-30)
                )));
                window.SkeletonRig.setAnatomicalLimitsEnabled(true);
                window.SkeletonRig.updateFrame();
                item.root.updateMatrixWorld(true);
                const clamped = adapter.getCanonicalWorldQuaternion('LeftForeArm', bone, new THREE.Quaternion());
                const delta = base.clone().invert().multiply(clamped).normalize();
                const output = {
                    angleFromRest: 2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180 / Math.PI,
                    hits: window.SkeletonRig.getAnatomicalLimitHitBoneNames(),
                    atLimit: adapter.isSlotAtCanonicalLimit('LeftForeArm', bone)
                };
                window.SkeletonRig.setAnatomicalLimitsEnabled(false);
                return output;
            }""",
        )
        ctx.check(5.0 < limits["angleFromRest"] < 7.0, "Real-rig hinge limit did not clamp to the expected range", limits=limits)
        ctx.check("LeftForeArm" in limits["hits"] and limits["atLimit"] is True, "Real-rig hinge limit hit was not reported", limits=limits)

    with ctx.step("autopose_planted_feet"):
        autopose = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                const rig = item.humanoidRig;
                const state = (slots) => Object.fromEntries(slots.map((slot) => [
                    slot, rig.getBone(slot).getWorldPosition(new THREE.Vector3()).toArray()
                ]));
                const input = document.getElementById('autopose-enable');
                input.checked = true;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const before = state(['Hips', 'LeftFoot', 'RightFoot']);
                const descriptor = window.Poser3DDirectPose.resolveChain(rig, 'Hips');
                const start = new THREE.Vector3();
                const anchor = new THREE.Vector3();
                window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, start, anchor);
                const session = {
                    item,
                    root: item.root,
                    humanoidRig: rig,
                    descriptor,
                    startTargetWorld: start.clone(),
                    poseSnapshot: window.Poser3DDirectPose.capturePose(item.root)
                };
                const target = start.clone().add(new THREE.Vector3(0, -0.08, 0.02));
                const solved = window.Poser3DDirectPose.solveFrame(session, target, { mirrorMode: false });
                item.root.updateMatrixWorld(true);
                const after = state(['Hips', 'LeftFoot', 'RightFoot']);
                const distance = (a, b) => Math.sqrt(a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0));
                input.checked = false;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return {
                    solved: Boolean(solved),
                    hipMoved: distance(before.Hips, after.Hips),
                    leftFootMoved: distance(before.LeftFoot, after.LeftFoot),
                    rightFootMoved: distance(before.RightFoot, after.RightFoot),
                    sectionVisible: !document.getElementById('autopose-section')?.hidden
                };
            }""",
        )
        ctx.check(autopose["solved"] is True and autopose["hipMoved"] > 0.05, "Autopose hips drag did not solve on Yedp", autopose=autopose)
        ctx.check(autopose["leftFootMoved"] < 1e-4 and autopose["rightFootMoved"] < 1e-4, "Autopose failed to keep real feet planted", autopose=autopose)
        ctx.record_metric("yedp_autopose", autopose)

    with ctx.step("poses_transfer_masks_floor_and_hands"):
        posing = ctx.evaluate_item(
            "yedp_fingered_rig",
            """async () => {
                const rig = item.humanoidRig;
                const world = (slot) => rig.getBone(slot).getWorldPosition(new THREE.Vector3()).toArray();
                window.SkeletonRig.resetAll();
                item.root.updateMatrixWorld(true);
                const rest = { hips: world('Hips'), head: world('Head'), leftFoot: world('LeftFoot') };
                const floorValidation = window.SkeletonRig.applyBuiltinPose('Lying Prone');
                await new Promise((resolve) => setTimeout(resolve, 180));
                item.root.updateMatrixWorld(true);
                const prone = { hips: world('Hips'), head: world('Head'), leftFoot: world('LeftFoot') };
                const poseNames = window.SkeletonRig.getBuiltinPoseNames();
                const payload = window.SkeletonRig.exportCurrentPoseJSON('YedpRealPose');
                window.SkeletonRig.resetAll();
                const imported = window.SkeletonRig.importPoseJSON(payload);
                const masked = window.Poser3DPoseTransfer.applyCanonicalPose(rig, payload.canonical, { regions: ['left_arm'] });
                const fingerBefore = rig.getBone('LeftHandIndex1').quaternion.toArray();
                const rightBefore = rig.getBone('RightHandIndex1').quaternion.toArray();
                const hands = window.SkeletonRig.applyAdvancedHandState('left', {
                    palmSpread: -0.5,
                    curl: { thumb: 0.5, index: 0.7, middle: 0.7, ring: 0.7, pinky: 0.7 },
                    spread: { thumb: 0, index: 0.4, middle: 0, ring: 0, pinky: 0 }
                });
                const fingerAfter = rig.getBone('LeftHandIndex1').quaternion.toArray();
                const rightAfter = rig.getBone('RightHandIndex1').quaternion.toArray();
                const qdelta = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));
                return {
                    poseNames,
                    floorMoved: Math.max(
                        Math.sqrt(rest.hips.reduce((sum, v, i) => sum + (v - prone.hips[i]) ** 2, 0)),
                        Math.sqrt(rest.head.reduce((sum, v, i) => sum + (v - prone.head[i]) ** 2, 0))
                    ),
                    floorValidation,
                    proneHeadForward: prone.head[2] - prone.hips[2],
                    proneFootBack: prone.hips[2] - prone.leftFoot[2],
                    transfer: { schema: payload.schema, ok: imported.ok, appliedBones: imported.applied_bones, method: imported.method },
                    masked,
                    hands: { ok: hands.ok, applied: hands.applied, leftDelta: qdelta(fingerBefore, fingerAfter), rightDelta: qdelta(rightBefore, rightAfter) }
                };
            }""",
        )
        ctx.check("Lying Prone" in posing["poseNames"], "Floor-lying preset missing", poseNames=posing["poseNames"])
        ctx.check(posing["floorMoved"] > 0.2, "Floor-lying preset did not move the real rig", posing=posing)
        ctx.check((posing.get("floorValidation") or {}).get("ok") is True, "Floor-lying preset targets did not solve on the real rig", validation=posing["floorValidation"])
        ctx.check(posing["proneHeadForward"] > 0.32 and posing["proneFootBack"] > 0.38, "Floor-lying preset did not rotate the real rig prone", posing=posing)
        ctx.check(posing["transfer"]["schema"] == "poser3d-pose/v2" and posing["transfer"]["ok"] is True, "Real-rig pose transfer failed", transfer=posing["transfer"])
        ctx.check(posing["transfer"]["appliedBones"] >= 52, "Pose transfer applied too few real-rig bones", transfer=posing["transfer"])
        ctx.check(posing["masked"]["ok"] is True and posing["masked"]["applied"] >= 3, "Pose mask/blend did not apply to the real arm", masked=posing["masked"])
        ctx.check(posing["hands"]["ok"] is True and posing["hands"]["leftDelta"] > 0.05, "Advanced hand state did not deform real fingers", hands=posing["hands"])
        ctx.check(posing["hands"]["rightDelta"] < 1e-8, "Left-hand control leaked into the real right hand", hands=posing["hands"])
        ctx.record_metric("yedp_posing", posing)

    with ctx.step("proportions_and_control_capture"):
        deformation = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                window.SkeletonRig.resetAll();
                const supported = window.Poser3DProportions.supported(item);
                const applied = window.Poser3DProportions.apply(item, { armLength: 1.15, shoulderWidth: 1.1 }, { force: true, markDirty: false });
                const state = { ...item.proportions };
                const reset = window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
                const bundle = window.Poser3DCamera.captureControlBundle({ width: 160, height: 160, passes: ['openpose', 'depth', 'line_art'] });
                return {
                    supported,
                    applied,
                    state,
                    reset,
                    passLengths: Object.fromEntries(Object.entries(bundle.passes || {}).map(([name, value]) => [name, value.length]))
                };
            }""",
        )
        ctx.check(deformation["supported"] is True and deformation["applied"] is True, "Proportions rejected the real canonical rig", deformation=deformation)
        ctx.check(abs(deformation["state"].get("armLength") - 1.15) < 1e-6, "Real-rig arm proportion was not stored", deformation=deformation)
        for name in ["openpose", "depth", "line_art"]:
            ctx.check(deformation["passLengths"].get(name, 0) > 1000, f"Real-rig {name} control capture missing", deformation=deformation)
        ctx.record_metric("yedp_proportions_capture", deformation)
    ctx.screenshot("yedp_fingered_interaction")
    ctx.assert_console_clean()


@scenario(
    "rw.realassets.yedp_editor_output_controls",
    title="Exercise editor diagnostics, gaze, rendering, turntable, lens and background controls on a real rig",
    profiles=["core", "full", "userlocal"],
    assets=["yedp_fingered_rig"],
    features=[
        "render.on_demand",
        "render.lens_postprocess",
        "control_passes.capture",
        "constraints.lookat",
        "editor.diagnostics",
        "turntable.capture",
        "background.controls",
    ],
    timeout_seconds=240,
)
def yedp_editor_output_controls(ctx):
    ctx.open_editor()
    ctx.import_asset("yedp_fingered_rig")
    with ctx.step("diagnostics_and_lookat"):
        result = ctx.evaluate_item(
            "yedp_fingered_rig",
            """() => {
                const diagnostics = window.Poser3DDiagnostics.validateSceneForSend();
                const before = window.Poser3DConstraints.diagnostics();
                const set = window.Poser3DConstraints.setLookAt('camera', { hostObjectId: String(item.id) });
                window.Poser3DConstraints.apply();
                const during = window.Poser3DConstraints.diagnostics();
                const cleared = window.Poser3DConstraints.clearLookAt();
                window.Poser3DConstraints.apply();
                const after = window.Poser3DConstraints.diagnostics();
                return { diagnostics, before, set, during, cleared, after };
            }""",
        )
        ctx.check(result["diagnostics"].get("valid") is True and result["diagnostics"].get("rigged_object_count") >= 1, "Editor diagnostics rejected a valid real rig scene", result=result)
        ctx.check(result["set"].get("ok") is True and result["during"].get("look_at_count") == 1, "Look-at constraint did not activate on the real rig", result=result)
        ctx.check(result["after"].get("look_at_count") == 0, "Look-at constraint did not clear", result=result)
        ctx.record_metric("yedp_diagnostics_lookat", result)

    with ctx.step("on_demand_render_and_lens_control_bypass"):
        lens = ctx.page.evaluate("""async () => {
            const stats = () => window.Poser3DRenderLoop.stats();
            const before = stats();
            window.LensCamera.setState({
                mode: 'normal', focal_length_mm: 50, distortion: 0.65, blur_amount: 0,
                vignette_amount: 0.8, chromatic_aberration: 0.01
            });
            await new Promise((resolve) => setTimeout(resolve, 180));
            const after = stats();
            const capture = () => window.Poser3DCamera.captureControlBundle({ width: 160, height: 160 }).passes;
            window.LensCamera.reset();
            const off = capture();
            window.LensCamera.setState({
                mode: 'normal', focal_length_mm: 50, distortion: 0.65, blur_amount: 0,
                vignette_amount: 0.8, chromatic_aberration: 0.01
            });
            const on = capture();
            return {
                before,
                after,
                renderedAdvanced: after.rendered > before.rendered,
                active: window.LensCamera.isActive(),
                depthSame: off.depth === on.depth,
                normalSame: off.normal === on.normal,
                shadedSame: off.shaded_mesh === on.shaded_mesh,
                passLengths: Object.fromEntries(Object.entries(on).map(([name, value]) => [name, value.length]))
            };
        }""")
        ctx.check(lens["renderedAdvanced"] is True, "Lens state did not request an on-demand render", lens=lens)
        ctx.check(lens["active"] is True and lens["depthSame"] is True and lens["normalSame"] is True and lens["shadedSame"] is True, "Lens postprocess leaked into control passes", lens=lens)
        ctx.record_metric("yedp_lens_render", lens)

    with ctx.step("turntable_capture_restores_camera"):
        turntable = ctx.page.evaluate("""async () => {
            const camBefore = camera.position.toArray();
            const targetBefore = controls.target.toArray();
            const renderBefore = renderCamera.position.toArray();
            const output = await window.Poser3DTurntable.capture('core_4', { download: false, width: 160, height: 160 });
            return {
                ok: output.ok,
                frameCount: output.frame_count,
                passes: Object.keys(output.frames?.[0]?.passes || {}),
                sheetPrefix: (output.contact_sheet_data_url || '').slice(0, 22),
                cameraRestored: camBefore.every((value, index) => Math.abs(value - camera.position.toArray()[index]) < 1e-4),
                targetRestored: targetBefore.every((value, index) => Math.abs(value - controls.target.toArray()[index]) < 1e-4),
                renderCameraRestored: renderBefore.every((value, index) => Math.abs(value - renderCamera.position.toArray()[index]) < 1e-4)
            };
        }""")
        ctx.check(turntable["ok"] is True and turntable["frameCount"] == 4, "Turntable capture failed on real rig", turntable=turntable)
        ctx.check({"openpose", "depth", "normal", "shaded_mesh"}.issubset(set(turntable["passes"])), "Turntable pass set incomplete", turntable=turntable)
        ctx.check(turntable["cameraRestored"] and turntable["targetRestored"] and turntable["renderCameraRestored"], "Turntable did not restore cameras", turntable=turntable)
        ctx.record_metric("yedp_turntable", turntable)

    with ctx.step("background_controls_and_workflow_restore"):
        png_bytes = (ctx.repo_root / "tools" / "realworld_validation" / "transparent_pixel.png").read_bytes() if hasattr(ctx, "repo_root") else None
        if png_bytes is None:
            png_bytes = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
        data_url = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
        background = ctx.page.evaluate(
            """async (dataUrl) => {
                const accepted = window.Poser3DBackground.loadDataUrl(dataUrl, 'validation-bg.png');
                await new Promise((resolve) => setTimeout(resolve, 250));
                window.Poser3DBackground.setOpacity(0.45, { markDirty: false });
                const metadata = window.Poser3DSceneMetadata.build('realworld-background', { includePortableAssets: true });
                const backgroundState = metadata.background || null;
                const assets = Object.values(metadata.assets || {}).filter((asset) => asset.kind === 'background');
                window.Poser3DBackground.setOpacity(0.12, { markDirty: false });
                const acceptedRestore = restoreSceneState(metadata);
                await new Promise((resolve) => setTimeout(resolve, 250));
                return {
                    accepted,
                    opacity: window.Poser3DBackground.getOpacity(),
                    backgroundState,
                    assetCount: assets.length,
                    portable: assets[0]?.portable === true,
                    acceptedRestore,
                    restoredOpacity: window.Poser3DBackground.getOpacity()
                };
            }""",
            data_url,
        )
        ctx.check(background["accepted"] is True and background["assetCount"] >= 1, "Real background asset was not stored portably", background=background)
        ctx.check(background["acceptedRestore"] is True, "Background workflow restore was rejected", background=background)
        ctx.check(background["backgroundState"].get("present") is True, "Background state missing from workflow metadata", background=background)
        ctx.check(abs(background["restoredOpacity"] - 0.45) < 0.02, "Background opacity did not restore", background=background)
        ctx.record_metric("yedp_background", background)
    ctx.screenshot("yedp_editor_output_controls")
    ctx.assert_console_clean()


@scenario(
    "rw.userlocal.photo_pose_real_estimator",
    title="Run real local YOLO photo-pose inference from user images and apply it to a real rig",
    profiles=["userlocal"],
    assets=["yedp_fingered_rig", "photo_pose_apose_stylized", "photo_pose_seated_occluded", "photo_pose_walking_silhouette"],
    features=["posing.photo_pose", "rigging.humanoid_detection", "posing.pose_transfer"],
    timeout_seconds=300,
)
def photo_pose_real_estimator(ctx):
    ctx.open_editor()
    ctx.import_asset("yedp_fingered_rig")

    def run_image(asset_id):
        path = ctx.asset_file(asset_id)
        encoded = base64.b64encode(path.read_bytes()).decode("ascii")
        return ctx.page.evaluate(
            """async (args) => {
                const bytes = Uint8Array.from(atob(args.base64), (c) => c.charCodeAt(0));
                const file = new File([bytes], args.fileName, { type: 'image/png' });
                const before = JSON.stringify(window.SkeletonRig.getPoseMetadata()?.bones || []);
                const applied = await window.Poser3DPhotoPose.matchFromFile(file);
                const after = JSON.stringify(window.SkeletonRig.getPoseMetadata()?.bones || []);
                return {
                    applied,
                    changed: before !== after,
                    found: applied?.estimate?.found === true,
                    backend: applied?.estimate?.backend || null,
                    facing: applied?.facing || applied?.estimate?.facing || null,
                    keypointCount: Object.keys(applied?.estimate?.keypoints || {}).length,
                    confidentKeypoints: Object.values(applied?.estimate?.keypoints || {}).filter((point) => point[2] >= 0.3).length
                };
            }""",
            {"base64": encoded, "fileName": path.name},
        )

    with ctx.step("estimate_and_apply_clear_pose"):
        clear = run_image("photo_pose_apose_stylized")
        ctx.check(clear["found"] is True and clear["applied"].get("ok") is True, "Real YOLO pose did not apply to the real rig", result=clear)
        ctx.check(clear["backend"] == "yolo11n-pose.pt", "Photo pose did not use the pinned local YOLO estimator", result=clear)
        ctx.check(clear["confidentKeypoints"] >= 12, "Real estimator returned too few confident keypoints", result=clear)
        ctx.check(clear["changed"] is True, "Photo pose did not change the real rig pose", result=clear)
        ctx.record_metric("photo_pose_clear", clear)

    with ctx.step("refine_cached_estimate_without_reinference"):
        refined = ctx.page.evaluate("""() => {
            const before = window.Poser3DPhotoPose.getLastEstimate();
            const flipped = window.Poser3DPhotoPose.setRefinements({ mirrored: true, depthScale: 0.7, strength: 0.8 });
            const mirrored = window.Poser3DPhotoPose.getLastEstimate();
            const reset = window.Poser3DPhotoPose.resetRefinements();
            const after = window.Poser3DPhotoPose.getLastEstimate();
            return {
                cached: before?.estimate?.found === true,
                flippedOk: flipped?.ok === true,
                mirrored: mirrored?.refinements?.mirrored === true,
                depthScale: mirrored?.refinements?.depthScale,
                strength: mirrored?.refinements?.strength,
                resetOk: reset?.ok === true,
                resetMirrored: after?.refinements?.mirrored === true,
                resetDepth: after?.refinements?.depthScale
            };
        }""")
        ctx.check(refined["cached"] and refined["flippedOk"] and refined["mirrored"], "Cached photo-pose refinement failed", refined=refined)
        ctx.check(abs(refined["depthScale"] - 0.7) < 1e-6 and abs(refined["strength"] - 0.8) < 1e-6, "Photo-pose refinement values were not retained", refined=refined)
        ctx.check(refined["resetOk"] and not refined["resetMirrored"] and abs(refined["resetDepth"] - 1.0) < 1e-6, "Photo-pose refinement reset failed", refined=refined)
        ctx.record_metric("photo_pose_refinements", refined)

    with ctx.step("estimate_occluded_pose"):
        occluded = run_image("photo_pose_seated_occluded")
        ctx.check(occluded["found"] is True, "Real estimator did not detect the occluded seated subject", result=occluded)
        ctx.check(occluded["confidentKeypoints"] >= 10, "Occluded seated pose has too little real evidence", result=occluded)
        ctx.record_metric("photo_pose_occluded", occluded)

    with ctx.step("low_quality_image_fails_closed"):
        low = run_image("photo_pose_walking_silhouette")
        ctx.check(low["found"] is True, "Low-quality silhouette was not evaluated by the real estimator", result=low)
        ctx.check(isinstance(low["applied"], dict), "Low-quality photo-pose path did not return a structured result", result=low)
        ctx.record_metric("photo_pose_low_quality", low)
    ctx.write_result_details({"clear": clear, "refined": refined, "occluded": occluded, "low_quality": low})
    ctx.screenshot("photo_pose_real_estimator")
    ctx.assert_console_clean()


@scenario(
    "rw.userlocal.sam3d_mhr_detection",
    title="Detect and canonicalize a real SAM3D/MHR FBX skeleton from the user asset corpus",
    profiles=["userlocal"],
    assets=["sam3d_mhr_rigged"],
    features=["asset_import.smart_import", "rigging.humanoid_detection", "rigging.mhr_detection", "posing.pose_transfer"],
    timeout_seconds=300,
)
def sam3d_mhr_detection(ctx):
    ctx.open_editor()
    with ctx.step("import_real_sam3d_mhr_fbx"):
        imported = ctx.import_asset("sam3d_mhr_rigged", timeout_ms=60000)
        summary = ctx.item_summary("sam3d_mhr_rigged")
        ctx.check(summary["bones"] == 127, "SAM3D/MHR fixture did not expose 127 joints", summary=summary)
        ctx.check(summary["skinnedMeshes"] >= 1, "SAM3D/MHR fixture lost its skinned mesh", summary=summary)
        ctx.record_metric("sam3d_import", {"imported": imported, "summary": summary})
    with ctx.step("validate_mhr_family_mapping"):
        coverage = ctx.evaluate_item(
            "sam3d_mhr_rigged",
            """() => {
                const rig = item.humanoidRig;
                const coverage = rig?.summary?.() || null;
                const analysis = item.assetReport?.autorig_analysis || {};
                const bone = rig?.getBone?.('LeftArm');
                const before = bone?.quaternion.clone();
                const canonical = bone && rig.adapter.getCanonicalWorldQuaternion('LeftArm', bone, new THREE.Quaternion());
                if (bone && canonical) rig.adapter.setBoneFromCanonicalWorldQuaternion('LeftArm', bone, canonical);
                bone?.updateMatrixWorld(true);
                return {
                    coverage,
                    rigFamily: analysis.rig_family || null,
                    familyJointCount: analysis.rig_family_joint_count || 0,
                    roundTripError: before && bone ? before.angleTo(bone.quaternion) : null,
                    hand: Boolean(rig?.getBone?.('LeftHand')),
                    fingers: Boolean(rig?.getBone?.('LeftHandIndex1') && rig?.getBone?.('RightHandPinky3'))
                };
            }""",
        )
        ctx.check(coverage["rigFamily"] == "mhr" and coverage["familyJointCount"] == 127, "Real SAM3D rig was not identified as MHR", coverage=coverage)
        ctx.check((coverage["coverage"] or {}).get("required_matched") == 20, "MHR canonical mapping did not cover every required body slot", coverage=coverage)
        ctx.check((coverage["coverage"] or {}).get("matched_count") == 52, "MHR canonical mapping did not cover body and finger slots", coverage=coverage)
        ctx.check(coverage["hand"] and coverage["fingers"], "MHR hand/finger slots did not resolve", coverage=coverage)
        ctx.check(coverage["roundTripError"] is not None and coverage["roundTripError"] < 1e-7, "MHR canonical rotation adapter is unstable", coverage=coverage)
        ctx.record_metric("sam3d_mhr_coverage", coverage)
    with ctx.step("canonical_pose_transfer_on_mhr"):
        transfer = ctx.evaluate_item(
            "sam3d_mhr_rigged",
            """() => {
                const rig = item.humanoidRig;
                const before = rig.getBone('LeftArm').quaternion.toArray();
                const canonical = {};
                const base = rig.adapter.getCanonicalWorldQuaternion('LeftArm', rig.getBone('LeftArm'), new THREE.Quaternion());
                const delta = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.25);
                canonical.LeftArm = rig.adapter.getCanonicalWorldQuaternion('LeftArm', rig.getBone('LeftArm'), new THREE.Quaternion()).multiply(delta).toArray();
                const result = window.Poser3DPoseTransfer.applyCanonicalPose(rig, { schema: 'poser3d-canonical-pose/v1', bones: canonical }, { regions: ['left_arm'] });
                const after = rig.getBone('LeftArm').quaternion.toArray();
                return {
                    result,
                    delta: Math.max(...before.map((value, index) => Math.abs(value - after[index]))),
                    baseLength: base.length()
                };
            }""",
        )
        ctx.check(transfer["result"].get("ok") is True and transfer["result"].get("applied") >= 1, "Canonical pose transfer did not apply to the real MHR rig", transfer=transfer)
        ctx.check(transfer["delta"] > 1e-5, "Canonical pose transfer did not move the real MHR arm", transfer=transfer)
        ctx.record_metric("sam3d_pose_transfer", transfer)
    ctx.screenshot("sam3d_mhr_detection")
    ctx.assert_console_clean()


@scenario(
    "rw.userlocal.complex_manual_bone_mapping",
    title="Use the manual bone-mapping UI on a complex real control/deformation rig and persist the remap",
    profiles=["userlocal"],
    assets=["complex_fingered_humanoid"],
    features=["asset_import.smart_import", "rigging.humanoid_detection", "rigging.bone_mapping_ui", "posing.pose_transfer", "workflow.serialization_restore"],
    timeout_seconds=300,
)
def complex_manual_bone_mapping(ctx):
    ctx.open_editor()
    ctx.import_asset("complex_fingered_humanoid", timeout_ms=60000)
    summary = ctx.item_summary("complex_fingered_humanoid")
    ctx.check(summary["bones"] > 500, "Complex fingered fixture did not preserve its dense control/deformation skeleton", summary=summary)
    coverage = summary.get("humanoidCoverage") or {}
    ctx.check(coverage.get("status") == "mixamo" and coverage.get("matched_count") == 52, "Rigify-style deformation bones were not canonicalized", coverage=coverage)
    ctx.record_metric("complex_import_summary", summary)

    with ctx.step("canonical_pose_transfer_on_deformation_rig"):
        transfer = ctx.evaluate_item(
            "complex_fingered_humanoid",
            """() => {
                const rig = item.humanoidRig;
                const bone = rig.getBone('LeftHandIndex1');
                const before = bone.quaternion.toArray();
                const canonicalBone = rig.adapter.getCanonicalWorldQuaternion('LeftHandIndex1', bone, new THREE.Quaternion());
                const delta = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.2);
                const result = window.Poser3DPoseTransfer.applyCanonicalPose(rig, {
                    schema: 'poser3d-canonical-pose/v1',
                    bones: { LeftHandIndex1: canonicalBone.multiply(delta).toArray() }
                }, { regions: ['left_hand'] });
                const after = bone.quaternion.toArray();
                return {
                    result,
                    delta: Math.max(...before.map((value, index) => Math.abs(value - after[index]))),
                    family: item.assetReport?.autorig_analysis?.rig_family || null
                };
            }""",
        )
        ctx.check(transfer["family"] == "rigify", "Complex fixture was not identified as a Rigify-family rig", transfer=transfer)
        ctx.check(transfer["result"].get("ok") is True and transfer["delta"] > 1e-5, "Canonical pose transfer did not move a real Rigify finger", transfer=transfer)
        ctx.record_metric("complex_pose_transfer", transfer)

    with ctx.step("open_mapping_ui_and_choose_real_rig_bones"):
        ctx.page.evaluate("""() => {
            document.querySelectorAll('details.scene-accordion').forEach((details) => {
                if (details.textContent.includes('Object Metadata')) details.open = true;
            });
        }""")
        ctx.page.wait_for_function("document.getElementById('btn-open-bone-map')?.hidden === false", timeout=15000)
        ctx.page.click("#btn-open-bone-map")
        ctx.page.wait_for_function("window.Poser3DBoneMappingUI.isOpen() === true", timeout=10000)
        chosen = ctx.page.evaluate("""() => {
            const values = {};
            const wanted = {
                head: /^(DEF-spine006_rig|head_rig)$/,
                neck: /^(DEF-spine005_rig|neck_rig)$/,
                hips: /^(DEF-spine_rig|hips_rig)$/,
                left_wrist: /^(DEF-handL_rig|ORG-handL_rig)$/,
                right_wrist: /^(DEF-handR_rig|ORG-handR_rig)$/,
                left_ankle: /^(DEF-footL_rig|ORG-footL_rig)$/,
                right_ankle: /^(DEF-footR_rig|ORG-footR_rig)$/
            };
            Object.entries(wanted).forEach(([key, pattern]) => {
                const select = document.getElementById(`bone-map-select-${key}`);
                const option = select && [...select.options].find((entry) => pattern.test(entry.value));
                if (select && option) {
                    select.value = option.value;
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    values[key] = option.value;
                }
            });
            return {
                values,
                rowCount: document.querySelectorAll('#bone-map-rows .bone-map-row').length,
                headOptions: document.querySelectorAll('#bone-map-select-head option').length
            };
        }""")
        ctx.check(len(chosen["values"]) >= 6, "Real Rigify-style bone names were not available in the manual mapping UI", chosen=chosen)
        ctx.page.click("#btn-bone-map-apply")
        applied = ctx.evaluate_item(
            "complex_fingered_humanoid",
            """() => ({
                map: window.Poser3DBoneMapping.get(item.id),
                metadata: window.Poser3DSceneMetadata.build('realworld-bone-map', { includePortableAssets: false }).objects.find((entry) => String(entry.object_id || entry.id) === String(item.id))?.bone_map || null
            })""",
        )
        ctx.check(applied["map"].get("head") == chosen["values"]["head"], "Manual head remap did not apply to the real rig", chosen=chosen, applied=applied)
        ctx.check(applied["metadata"].get("left_wrist") == chosen["values"]["left_wrist"], "Manual remap did not persist into workflow metadata", applied=applied)
        ctx.record_metric("complex_manual_mapping", {"chosen": chosen, "applied": applied})
    with ctx.step("close_and_reset_mapping_ui"):
        ctx.page.click("#btn-bone-map-reset")
        reset = ctx.evaluate_item("complex_fingered_humanoid", "window.Poser3DBoneMapping.get(item.id)")
        ctx.check(reset == {}, "Manual bone-map reset failed on the real rig", reset=reset)
        ctx.page.click("#btn-bone-map-close")
        ctx.check(ctx.page.evaluate("window.Poser3DBoneMappingUI.isOpen()") is False, "Manual bone-mapping UI did not close")
    ctx.screenshot("complex_manual_bone_mapping")
    ctx.assert_console_clean()


@scenario(
    "rw.userlocal.private_unrigged_autorig_benchmark",
    title="Benchmark conservative classification on private user assets and auto-rig a real clothed humanoid",
    profiles=["userlocal"],
    assets=[
        "armored_warrior_unrigged",
        "bear_unrigged",
        "magical_dragon_unrigged",
        "purple_hair_unrigged",
        "rosa_unrigged",
        "tiefling_unrigged",
    ],
    features=[
        "autorig.classification",
        "autorig.confidence_reporting",
        "autorig.skeleton_estimation",
        "autorig.weight_generation",
        "autorig.validation_quality",
        "autorig.correctives",
        "autorig.workflow_restore",
    ],
    timeout_seconds=480,
)
def private_unrigged_autorig_benchmark(ctx):
    expectations = {
        "tiefling_unrigged": {"unrigged_humanoid_candidate"},
        "bear_unrigged": {"unrigged_humanoid_candidate"},
        "armored_warrior_unrigged": {"unrigged_humanoid_candidate"},
        "purple_hair_unrigged": {"unrigged_humanoid_candidate"},
        "rosa_unrigged": {"unrigged_unknown", "static_prop"},
        "magical_dragon_unrigged": {"unrigged_unknown", "static_prop"},
    }
    ctx.open_editor()
    rows = {}
    with ctx.step("private_asset_classification_matrix"):
        for asset_id, accepted_states in expectations.items():
            ctx.import_asset(asset_id)
            row = ctx.evaluate_item(
                asset_id,
                """({
                    rigState: item.assetReport?.rig_state || null,
                    confidence: item.assetReport?.autorig_analysis?.humanoid_confidence ?? null,
                    orientation: item.assetReport?.autorig_analysis?.orientation_confidence ?? null,
                    symmetry: item.assetReport?.autorig_analysis?.symmetry_score ?? null,
                    legGap: item.assetReport?.autorig_analysis?.lower_body_separation_score ?? null,
                    vertices: item.assetReport?.vertex_count || 0,
                    performance: item.assetReport?.autorig_analysis?.performance_class || null,
                    reasons: item.assetReport?.autorig_analysis?.classification_reasons || []
                })""",
            )
            rows[asset_id] = row
            ctx.check(row["rigState"] in accepted_states, f"Unexpected conservative classification for {asset_id}", row=row, accepted=sorted(accepted_states))
            ctx.clear_scene()
        ctx.record_metric("private_classification_matrix", rows)

    with ctx.step("estimate_real_clothed_humanoid_skeleton"):
        ctx.import_asset("armored_warrior_unrigged")
        estimate = open_humanoid_estimate(ctx, "armored_warrior_unrigged")
        joints = estimate.get("joints") or {}
        ctx.check((estimate.get("confidence") or 0) >= 0.35, "Real clothed humanoid skeleton estimate confidence collapsed", confidence=estimate.get("confidence"), warnings=estimate.get("warnings"))
        for slot in ["Hips", "Head", "LeftArm", "RightArm", "LeftHand", "RightHand", "LeftFoot", "RightFoot"]:
            ctx.check(slot in joints, f"Real clothed humanoid estimate missing {slot}", slots=list(joints))
        ctx.record_metric("armored_skeleton_estimate", {"confidence": estimate.get("confidence"), "warnings": estimate.get("warnings"), "jointCount": len(joints)})
        ctx.screenshot("armored_skeleton_estimate")

    with ctx.step("generate_validate_and_restore_real_clothed_humanoid_rig"):
        generated = assert_generated_rig_quality(ctx, "armored_warrior_unrigged", humanoid=True)
        ctx.record_metric("armored_generated_validation", generated.get("validation"))
        roundtrip = assert_workflow_rig_roundtrip(ctx, "armored_warrior_unrigged")
        ctx.write_result_details({"classification": rows, "roundtrip": roundtrip})
        ctx.screenshot("armored_generated_rig")
    ctx.assert_console_clean()
