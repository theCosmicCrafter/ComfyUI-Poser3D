"""Feature coverage matrix for Poser3D validation.

Coverage is evidence-oriented: a feature is green only when at least one real-world
scenario and/or a named executable regression test covers it. The matrix is data so
new features must declare their evidence when they are added.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Iterable

from .scenario_api import SCENARIOS


@dataclass(frozen=True)
class FeatureSpec:
    key: str
    title: str
    area: str
    criticality: str = "required"
    synthetic_tests: tuple[str, ...] = ()
    unit_tests: tuple[str, ...] = ()
    notes: str = ""


# Keys intentionally use stable dotted names because they are also scenario metadata.
FEATURES: tuple[FeatureSpec, ...] = (
    FeatureSpec("render.on_demand", "On-demand dirty rendering and render ownership", "rendering", synthetic_tests=("test_render_loop.py",)),
    FeatureSpec("render.lens_postprocess", "Lens camera/post-process bypass for control captures", "rendering", synthetic_tests=("test_lens_postprocess.py",)),
    FeatureSpec("render.performance_budget", "Interactive and capture render performance budgets", "rendering", synthetic_tests=("test_autorig_performance.py",), notes="Real-world metric budgets are recorded by the stress scenarios."),
    FeatureSpec("control_passes.capture", "OpenPose/depth/normal/line-art control capture", "control output", synthetic_tests=("test_line_art_pass.py", "test_spatial_bbox.py")),
    FeatureSpec("control_passes.optical_flow", "Sequence optical-flow control pass", "control output", unit_tests=("test_frontend_modules.py", "test_sequence_batch.py")),
    FeatureSpec("control_passes.generated_rig", "Control passes remain valid for generated auto-rigs", "control output", synthetic_tests=("test_autorig_binding.py",)),
    FeatureSpec("control_pack.backend_contract", "ComfyUI control-pack backend contract and node outputs", "backend", unit_tests=("test_control_pack_info.py", "test_control_preprocessor.py", "test_pose_control.py")),
    FeatureSpec("asset_import.loader", "GLB loader import and scene registration", "asset import", synthetic_tests=("test_scene_primitives_assets.py",)),
    FeatureSpec("asset_import.ui_upload", "UI upload endpoint and bootstrap import path", "asset import", synthetic_tests=("test_history_asset_restore.py",)),
    FeatureSpec("asset_import.bootstrap_persistence", "Portable uploaded asset persistence and workflow restore", "asset import", synthetic_tests=("test_history_asset_restore.py",)),
    FeatureSpec("asset_import.smart_import", "Smart import metadata and compatibility analysis", "asset import", synthetic_tests=("test_guides_lighting_smart_import.py",)),
    FeatureSpec("rigging.skinned_import", "Skinned GLB import with bones and animation preserved", "rigging", synthetic_tests=("test_animation_scrubber.py",)),
    FeatureSpec("asset_import.pbr_materials", "Real PBR material ingestion without destructive material loss", "asset import", synthetic_tests=("test_scene_primitives_assets.py",)),
    FeatureSpec("rigging.humanoid_detection", "Humanoid canonical rig detection and aliases", "rigging", synthetic_tests=("test_humanoid_rig.py", "test_autorig_diagnostics.py")),
    FeatureSpec("rigging.mhr_detection", "MeRiTA/MHR skeleton detection and mapping preset", "rigging", synthetic_tests=("test_autorig_diagnostics.py",)),
    FeatureSpec("rigging.bone_mapping_ui", "Manual bone mapping interface and remap persistence", "rigging", synthetic_tests=("test_bone_mapping_ui.py",)),
    FeatureSpec("rigging.skin_selection", "Skin-weight surface bone selection and occlusion cycling", "posing", synthetic_tests=("test_skin_selection.py",)),
    FeatureSpec("posing.direct_mesh_drag", "Direct skinned-mesh drag posing", "posing", synthetic_tests=("test_direct_pose.py",)),
    FeatureSpec("posing.analytic_ik", "Analytic two-bone IK and pinned effectors", "posing", synthetic_tests=("test_analytic_two_bone_ik.py", "test_ik_hardening.py")),
    FeatureSpec("posing.anatomical_limits", "Opt-in anatomical joint limits", "posing", synthetic_tests=("test_anatomical_limits.py",)),
    FeatureSpec("posing.autopose_lite", "Autopose-lite support visualization and planted-foot hips-follow behavior", "posing", synthetic_tests=("test_autopose_lite.py",)),
    FeatureSpec("posing.floor_lying", "Floor-lying pose presets and support behavior", "posing", synthetic_tests=("test_floor_lying_poses.py",)),
    FeatureSpec("posing.pose_presets", "Pose preset coverage across all bundled mannequins", "posing", synthetic_tests=("test_all_poses_all_mannequins.py",)),
    FeatureSpec("posing.pose_transfer", "Canonical pose JSON export/import and cross-axis compatibility", "posing", synthetic_tests=("test_pose_json_transfer.py",)),
    FeatureSpec("posing.photo_pose", "Photo-to-pose estimation and refinement", "posing", synthetic_tests=("test_photo_to_pose.py", "test_photo_pose_refinements.py")),
    FeatureSpec("posing.pose_mask_blend", "Pose masking and blending", "posing", synthetic_tests=("test_pose_mask_and_blend.py",)),
    FeatureSpec("hands.advanced_state", "Advanced hand state, curls, spread, palm fan, and mirroring", "posing", synthetic_tests=("test_advanced_hands.py", "test_hand_pose_mirror.py", "test_hand_grips_and_custom.py")),
    FeatureSpec("morph.controls", "Morph-target discovery, normalized controls, reset, undo, and lock behavior", "deformation", synthetic_tests=("test_morph_targets.py",)),
    FeatureSpec("proportions.controls", "Non-destructive body proportions", "deformation", synthetic_tests=("test_proportions.py",)),
    FeatureSpec("animation.clip_scrubber", "Imported animation clip scrubbing and exact state restore", "animation", synthetic_tests=("test_animation_scrubber.py",)),
    FeatureSpec("animation.unskinned_clips", "Unskinned node-transform animation clips", "animation", synthetic_tests=("test_animation_scrubber.py",)),
    FeatureSpec("mocap.bvh_import", "BVH mocap import and canonical retargeting", "animation", unit_tests=("test_frontend_modules.py",)),
    FeatureSpec("sequence.keyframes", "Timeline keyframe authoring", "animation", synthetic_tests=("test_sequence_timeline.py",)),
    FeatureSpec("sequence.motion_presets", "Timeline body/camera motion presets", "animation", synthetic_tests=("test_sequence_timeline.py",)),
    FeatureSpec("sequence.serialization", "Timeline serialization and exact restore", "animation", synthetic_tests=("test_sequence_timeline.py",)),
    FeatureSpec("sequence.export", "Batched multi-pass sequence export host contract", "animation", unit_tests=("test_sequence_batch.py",)),
    FeatureSpec("objects.primitives", "Layout primitive creation and serialization", "scene building", synthetic_tests=("test_scene_primitives_assets.py",)),
    FeatureSpec("scene_objects.catalog", "Bundled furniture/scene-object catalog spawning and grounding", "scene building", synthetic_tests=("test_scene_object_catalog.py",)),
    FeatureSpec("objects.metadata_locking", "Object semantic metadata and lock behavior", "scene building", synthetic_tests=("test_scene_object_semantics.py",)),
    FeatureSpec("constraints.attachments", "Prop attachments and contact pins", "scene building", synthetic_tests=("test_constraints_attachments.py",)),
    FeatureSpec("constraints.lookat", "Look-at/gaze constraints", "scene building", synthetic_tests=("test_lookat_gaze.py",)),
    FeatureSpec("editor.framing", "Frame-selected/frame-all camera framing", "editor", synthetic_tests=("test_frame_fit_controls.py",)),
    FeatureSpec("editor.plan_grid_guides", "Plan view, grid snapping, layout aids, and viewport guides", "editor", synthetic_tests=("test_scene_plan_view.py", "test_guides_lighting_smart_import.py")),
    FeatureSpec("editor.lighting", "Lighting presets and camera-relative lighting", "editor", synthetic_tests=("test_guides_lighting_smart_import.py",)),
    FeatureSpec("editor.render_camera", "Render camera lock/orthographic/roll state", "editor", synthetic_tests=("test_render_camera_separation.py",)),
    FeatureSpec("editor.material_modes", "Original/clay material mode switching", "editor", synthetic_tests=("test_morph_targets.py",)),
    FeatureSpec("editor.diagnostics", "Editor diagnostics and support reporting", "editor", synthetic_tests=("test_editor_diagnostics.py",)),
    FeatureSpec("workflow.serialization_restore", "Full workflow scene serialization and restore", "workflow", synthetic_tests=("test_history_asset_restore.py", "test_history_background_restore.py")),
    FeatureSpec("workflow.portable_asset_metadata", "Portable asset metadata embedded in workflow payloads", "workflow", synthetic_tests=("test_autorig_binding.py",)),
    FeatureSpec("workflow.templates", "Workflow template packaging", "workflow", unit_tests=("test_workflow_templates.py",)),
    FeatureSpec("history.undo_redo", "Undo/redo correctness across scene edits", "workflow", synthetic_tests=("test_interaction_history.py", "test_review_bugfixes.py")),
    FeatureSpec("host.status_endpoints", "Poser3D host status, upload, clear, and send endpoints", "backend", unit_tests=("test_host_status_widget.py", "test_send_status.py")),
    FeatureSpec("turntable.capture", "Turntable/character-sheet capture", "output", synthetic_tests=("test_turntable_and_bg_opacity.py",)),
    FeatureSpec("background.controls", "Background image, opacity, export inclusion, and restore", "editor", synthetic_tests=("test_turntable_and_bg_opacity.py", "test_history_background_restore.py")),
    FeatureSpec("autorig.classification", "Real mesh auto-rig classification with explicit confidence/reasons", "auto-rigging", synthetic_tests=("test_autorig_diagnostics.py",)),
    FeatureSpec("autorig.skeleton_estimation", "Editable humanoid skeleton estimation", "auto-rigging", synthetic_tests=("test_autorig_skeleton.py",)),
    FeatureSpec("autorig.confidence_reporting", "Low-confidence and adversarial auto-rig reporting", "auto-rigging", synthetic_tests=("test_autorig_skeleton.py",)),
    FeatureSpec("autorig.weight_generation", "Generated skin-weight binding", "auto-rigging", synthetic_tests=("test_autorig_binding.py", "test_autorig_performance.py")),
    FeatureSpec("autorig.validation_quality", "Generated-rig validation and deformation quality gates", "auto-rigging", synthetic_tests=("test_autorig_binding.py", "test_autorig_correctives.py")),
    FeatureSpec("autorig.workflow_restore", "Generated-rig workflow serialization/unbind/restore", "auto-rigging", synthetic_tests=("test_autorig_binding.py",)),
    FeatureSpec("autorig.correctives", "Corrective weights, inspection, and targeted rebinding", "auto-rigging", synthetic_tests=("test_autorig_correctives.py",)),
    FeatureSpec("autorig.nonhumanoid_templates", "Quadruped/serpent/winged/hinge templates", "auto-rigging", synthetic_tests=("test_autorig_templates.py",)),
    FeatureSpec("autorig.custom_chain", "Explicit click/stroke custom-chain rigging", "auto-rigging", synthetic_tests=("test_autorig_templates.py",)),
    FeatureSpec("autorig.static_prop_safety", "Static props remain unrigged unless explicitly articulated", "auto-rigging", synthetic_tests=("test_autorig_templates.py",)),
    FeatureSpec("autorig.nr_slot_isolation", "Nonhumanoid generated slots remain outside canonical humanoid slots", "auto-rigging", synthetic_tests=("test_autorig_templates.py",)),
)


def scenario_feature_index() -> dict[str, list[str]]:
    index: dict[str, list[str]] = {}
    for scenario_id, spec in SCENARIOS.items():
        for feature in spec.get("features", ()):
            index.setdefault(feature, []).append(scenario_id)
    return index


def load_builtin_scenarios():
    if SCENARIOS:
        return SCENARIOS
    from . import scenarios as _scenarios  # noqa: F401
    return SCENARIOS


def coverage_matrix(
    existing_test_files: Iterable[str] | None = None,
    executed_scenario_ids: Iterable[str] | None = None,
    passed_synthetic_test_files: Iterable[str] | None = None,
    passed_unit_test_files: Iterable[str] | None = None,
) -> list[dict]:
    load_builtin_scenarios()
    test_files = set(existing_test_files or ())
    executed = set(executed_scenario_ids) if executed_scenario_ids is not None else None
    passed_synthetic = set(passed_synthetic_test_files) if passed_synthetic_test_files is not None else None
    passed_unit = set(passed_unit_test_files) if passed_unit_test_files is not None else None
    by_feature = scenario_feature_index()
    rows = []
    for spec in FEATURES:
        declared_realworld = sorted(by_feature.get(spec.key, ()))
        realworld = declared_realworld if executed is None else sorted(set(declared_realworld) & executed)
        if passed_synthetic is None:
            synthetic = [name for name in spec.synthetic_tests if not test_files or name in test_files]
        else:
            synthetic = [name for name in spec.synthetic_tests if name in passed_synthetic]
        if passed_unit is None:
            unit = list(spec.unit_tests)
        else:
            unit = [name for name in spec.unit_tests if name in passed_unit]
        if realworld and (synthetic or unit):
            status = "strong"
        elif realworld:
            status = "realworld-only"
        elif synthetic or unit:
            status = "synthetic-only"
        else:
            status = "uncovered"
        row = asdict(spec)
        row.update({
            "status": status,
            "realworld_scenarios": realworld,
            "declared_realworld_scenarios": declared_realworld,
            "synthetic_tests_declared": list(spec.synthetic_tests),
            "synthetic_tests_present": synthetic,
            "unit_tests_declared": list(spec.unit_tests),
            "unit_tests_passed": unit,
        })
        rows.append(row)
    return rows


def coverage_summary(rows: list[dict]) -> dict:
    counts = {}
    for row in rows:
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    total = len(rows)
    covered = sum(1 for row in rows if row["status"] != "uncovered")
    return {
        "total_features": total,
        "covered_features": covered,
        "coverage_ratio": covered / total if total else 0,
        "status_counts": counts,
    }


def write_coverage_json(rows: list[dict], path: Path):
    payload = {"schema": "poser3d-realworld-coverage/v1", "summary": coverage_summary(rows), "features": rows}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n")
    return payload
