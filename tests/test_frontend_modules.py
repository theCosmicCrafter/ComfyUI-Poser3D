import re
import shutil
import subprocess
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "frontend"
WEB_DIR = REPO_ROOT / "web"


class FrontendModulesTests(unittest.TestCase):
    def test_index_html_local_assets_exist_and_share_version(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        refs = re.findall(r'(?:src|href)="([^"]+)"', html)
        non_vendor_versions = set()

        for ref in refs:
            if ref.startswith(("http://", "https://", "data:")):
                continue
            path_part, _, query_part = ref.partition("?")
            asset_path = FRONTEND_DIR / path_part
            self.assertTrue(asset_path.is_file(), f"Missing frontend asset referenced by index.html: {path_part}")
            if not path_part.startswith("vendor/"):
                match = re.fullmatch(r"v=([^&]+)", query_part)
                self.assertIsNotNone(match, f"Non-vendor asset {path_part} must carry a ?v=<version> query string")
                non_vendor_versions.add(match.group(1))

        self.assertEqual(
            len(non_vendor_versions),
            1,
            f"Expected one consistent cache-bust version across non-vendor assets, got {sorted(non_vendor_versions)}",
        )

    def test_non_vendor_js_passes_node_syntax_check(self):
        node_exe = shutil.which("node.exe") or shutil.which("node")
        if not node_exe:
            self.skipTest("node is not installed")

        js_files = [
            path
            for path in sorted(FRONTEND_DIR.rglob("*.js"))
            if "vendor" not in path.relative_to(FRONTEND_DIR).parts
        ]
        js_files.extend(sorted(WEB_DIR.glob("*.js")))
        self.assertTrue(js_files, "Expected frontend/web JS files to check")

        for path in js_files:
            result = subprocess.run(
                [node_exe, "--check", str(path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(
                result.returncode,
                0,
                f"node --check failed for {path}:\n{result.stdout}\n{result.stderr}",
            )

    def test_editor_render_loop_is_request_driven(self):
        bootstrap = (FRONTEND_DIR / "modules" / "bootstrap.js").read_text(encoding="utf-8")
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        animation = (FRONTEND_DIR / "modules" / "animationScrubber.js").read_text(encoding="utf-8")
        skeleton = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")

        self.assertIsNone(
            re.search(r"function animate\(\)\s*\{\s*requestAnimationFrame\(animate\)", bootstrap),
            "animate() must not unconditionally schedule continuous rendering",
        )
        self.assertIn("window.Poser3DRequestRender = requestPoser3DRender", bootstrap)
        self.assertIn("renderFrameId = requestAnimationFrame(animate)", bootstrap)
        self.assertRegex(app, r"function markSceneDirty\(options = \{\}\)\s*\{[\s\S]*?Poser3DRequestRender")
        self.assertIn("return activeCount;", animation)
        self.assertIn("window.SkeletonRig?.updateFrame?.()", bootstrap)
        self.assertIn("updateFrame: updateSkeletonVisualization", skeleton)
        self.assertNotIn("requestAnimationFrame(skelLoop)", skeleton)

    def test_lens_postprocess_bypasses_offscreen_renders(self):
        lens = (FRONTEND_DIR / "lensCamera.js").read_text(encoding="utf-8")
        self.assertIn("renderer.getRenderTarget() === null", lens)
        self.assertIn('window.Poser3DRequestRender("lens-postprocess")', lens)

    def test_background_texture_load_invalidates_rendering(self):
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        self.assertRegex(
            app,
            r"scene\.background = texture;[\s\S]{0,240}Poser3DRequestRender\(\"background-texture\"\)",
            "TextureLoader's successful background callback must request a redraw after assigning scene.background",
        )

    def test_humanoid_rig_foundation_is_loaded_and_scale_safe(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        rig = (FRONTEND_DIR / "modules" / "humanoidRig.js").read_text(encoding="utf-8")
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        assets = (FRONTEND_DIR / "modules" / "materialsAndAssets.js").read_text(encoding="utf-8")

        self.assertIn('src="modules/humanoidRig.js?v=', html)
        self.assertIn("const CANONICAL_SLOTS = [...CORE_SLOTS, ...FINGER_SLOTS];", rig)
        self.assertIn("polarOrthogonal3(rows)", rig)
        self.assertIn("captureRestPose(bones, slots, boneToSlot, charLeftWorld, root)", rig)
        self.assertIn("remap: remapHumanoidRig", rig)
        self.assertIn("item.humanoidRig = window.Poser3DHumanoidRig?.build?.(rootGroup, item.boneMap)", app)
        self.assertIn("window.Poser3DHumanoidRig.remap(item.humanoidRig, item.boneMap || {})", assets)

    def test_skin_selection_is_loaded_and_integrated(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        skin = (FRONTEND_DIR / "modules" / "skinSelection.js").read_text(encoding="utf-8")
        skeleton = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")

        self.assertIn('src="modules/skinSelection.js?v=', html)
        self.assertIn("window.Poser3DSkinSelection", skin)
        self.assertIn("pickAllBonesBySkinWeights", skin)
        self.assertIn("THREE.Triangle.getBarycoord", skin)
        self.assertIn("mesh.boneTransform(index, out)", skin)
        self.assertIn("withExpandedSkinnedBounds", skin)
        self.assertIn("handleSkinSelection(event)", skeleton)
        self.assertIn("skinPickCycle", skeleton)
        self.assertIn("getSelectedBoneNames", skeleton)

    def test_sequence_timeline_is_loaded_and_hooked_to_render_loop(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        bootstrap = (FRONTEND_DIR / "modules" / "bootstrap.js").read_text(encoding="utf-8")
        seq = (FRONTEND_DIR / "modules" / "sequenceTimeline.js").read_text(encoding="utf-8")
        bvh = (FRONTEND_DIR / "modules" / "bvhMocap.js").read_text(encoding="utf-8")
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")

        self.assertIn('src="modules/bvhMocap.js?v=', html)
        self.assertIn('src="modules/sequenceTimeline.js?v=', html)
        self.assertIn("Poser3DSequenceTimeline?.tick?.(dt)", bootstrap)
        self.assertIn("window.Poser3DSequenceTimeline", seq)
        self.assertIn("/Poser3D/Sequence/Begin", seq)
        self.assertIn("/Poser3D/Sequence/FramesBatch", seq)
        self.assertIn("/Poser3D/Sequence/Finish", seq)
        self.assertIn("window.Poser3DBVHMocap", bvh)
        self.assertIn("passes: requestedPasses", cp)
        self.assertIn("sequence_timeline:", ser)

    def test_camera_zoom_framing_and_queue_flush_wiring(self):
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        bootstrap = (FRONTEND_DIR / "modules" / "bootstrap.js").read_text(encoding="utf-8")
        lens = (FRONTEND_DIR / "lensCamera.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")
        ui = (WEB_DIR / "Poser3DUI.js").read_text(encoding="utf-8")

        self.assertIn("function flushCameraDamping()", app)
        self.assertRegex(app, r"function prepareSceneForDirectRender\(\)\s*\{\s*flushCameraDamping\(\);")
        self.assertRegex(app, r"function frameSceneItems\([\s\S]*?flushCameraDamping\(\);[\s\S]*?syncRenderCameraState\(\);")
        self.assertIn('event.data?.type === "poser3d:flush_sync"', app)
        self.assertIn('"poser3d:flush_done"', app)

        self.assertIn("let wasCameraMoving = false;", bootstrap)
        self.assertRegex(bootstrap, r"if \(wasCameraMoving && !cameraChanged\)\s*\{\s*markSceneDirty\(\);")

        self.assertIn('setSliderVal("lens-focal-slider"', lens)
        self.assertIn("window.Poser3DCamera?.sync?.();", lens)
        self.assertIn("renderTarget.width !== sz.w || renderTarget.height !== sz.h", lens)
        self.assertIn("syncRenderTargetSize: updateRTSize", lens)

        self.assertIn("Framing guidance:", ser)

        self.assertIn("flushAllPoser3DIframes", ui)
        self.assertIn('"poser3d:flush_sync"', ui)
        self.assertIn('"poser3d:flush_done"', ui)
        self.assertIn("app.__poser3dQueuePromptWrapped", ui)

    def test_depth_pass_uses_non_clipping_disparity_foreground_band(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        self.assertIn("1.0 / max(vViewZ, safeNear)", cp)
        self.assertIn("mix(0.32, 0.96, t)", cp)
        self.assertIn('"disparity_fg_band"', cp)

    def test_workflow_scene_restore_handshake_and_overwrite_guard(self):
        ui = (WEB_DIR / "Poser3DUI.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        node_py = (REPO_ROOT / "node.py").read_text(encoding="utf-8")

        self.assertIn("nodeRestorePending", ui)
        self.assertIn("poser3d:request_stored_scene", ui)
        self.assertIn("poser3d:restore_complete", ui)
        self.assertIn("if (nodeRestorePending.has(node))", ui)

        self.assertIn("window.Poser3DIsRestoring", ser)
        self.assertIn("poser3d:request_stored_scene", ser)
        self.assertIn("poser3d:restore_complete", ser)
        self.assertIn("activeHasBones", ser)

        self.assertIn("if (!window.Poser3DIsRestoring?.())", app)
        self.assertIn("io.Hidden.extra_pnginfo", node_py)
        self.assertIn('props["poser3d_scene_state"] = scene_json', node_py)

    def test_control_pass_materials_gate_skinning_to_skinned_meshes(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        self.assertIn("function meshMaterialFlags(mesh)", cp)
        self.assertIn("Boolean(mesh?.isSkinnedMesh && mesh?.skeleton)", cp)
        self.assertNotIn("material.skinning = true;", cp)

    def test_floor_depth_pass_and_toggle_are_wired(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")

        self.assertIn("function makeSceneFloorDepthMaterial(", cp)
        self.assertIn("includeFloorInDepth", cp)
        self.assertIn("floor_included:", cp)
        self.assertIn("depthFloorEnabled", app)
        self.assertIn('id="depth-floor-toggle"', html)
        self.assertIn("depth_floor:", ser)

    def test_camera_relative_facing_occlusion_and_deduplicated_depth_shader(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        app = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")

        self.assertEqual(
            cp.count("function makeSceneFloorDepthMaterial("),
            1,
            "makeSceneFloorDepthMaterial must be defined exactly once",
        )
        self.assertIn("frustumFloorNear", cp)
        self.assertIn("mix(0.06, 0.88, t)", cp)
        self.assertIn("objectLabels[index] > 0", cp)
        self.assertIn("renderOverlays", cp)

        self.assertIn("function cameraRelativeYawDegrees(", app)
        self.assertIn("cameraYawDegrees: cameraRelativeYawDegrees", app)
        self.assertIn("window.Poser3DFacing?.cameraYawDegrees", ser)
        self.assertIn("window.Poser3DFacing?.cameraYawDegrees", cp)

        self.assertIn("const frontDot = forward.dot(toCam);", cp)
        self.assertIn("const rightDot = lateral.dot(toCam);", cp)
        self.assertIn("function isPointOccluded(", cp)
        self.assertIn("occlusionCtx", cp)

    def test_head_bone_orientation_foot_landmarks_and_optical_flow(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        seq = (FRONTEND_DIR / "modules" / "sequenceTimeline.js").read_text(encoding="utf-8")
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")

        self.assertIn("function computeBoneWorldDeltaQuat(", cp)
        self.assertIn("function footKeypointsForSide(", cp)
        self.assertIn("foot_keypoints_2d:", cp)
        self.assertIn("function makeOpticalFlowMaterial(", cp)
        self.assertIn("function captureMotionSnapshot(", cp)
        self.assertIn("optical_flow:", cp)

        self.assertIn('"optical_flow"', seq)
        self.assertIn("captureMotionSnapshot", seq)
        self.assertIn('id="seq-pass-optical_flow"', html)

    def test_pr19_review_fixes_present_in_frontend_modules(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        rig = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")
        si = (FRONTEND_DIR / "modules" / "smartImport.js").read_text(encoding="utf-8")

        self.assertIn("flowGeom.index = null;", cp)
        self.assertIn("flowGeom.attributes = { prevWorldPos: prevAttr };", cp)
        self.assertIn("var solvedPos = b.position.clone();", rig)
        self.assertIn("refreshHandPresets: refreshHandPresetSelect", rig)
        self.assertIn("function getExistingLights()", lp)
        self.assertIn("const lights = getExistingLights();", lp)
        self.assertIn('if (schema !== "poser3d-scene/v1")', si)

    def test_lighting_shadow_controls_and_pass_wired(self):
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")

        self.assertIn("function setKeyDirection(", lp)
        self.assertIn("function cameraRelativeLighting(", lp)
        self.assertIn("lighting_shadow:", cp)
        self.assertIn("camera_relative:", ser)
        self.assertIn('id="light-azimuth"', html)
        self.assertIn('id="light-elevation"', html)

    def test_lighting_shadow_exposure_normalization_and_storage_helper(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        app_js = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        pp = (FRONTEND_DIR / "modules" / "photoPose.js").read_text(encoding="utf-8")

        self.assertIn("savedLights.push({ light: obj, intensity: obj.intensity, castShadow: obj.castShadow });", cp)
        self.assertIn("const dirScale = maxDir > 1.25 ? (1.25 / maxDir) : 1.0;", cp)
        self.assertIn("new THREE.PlaneGeometry(120, 120)", cp)
        self.assertIn("renderer.shadowMap.needsUpdate = true;", cp)
        self.assertIn("scene.background = new THREE.Color(allLightsDisabled ? 0x000000 : 0x46464a);", cp)
        self.assertIn("scene.background = prevBg;", cp)
        self.assertIn("function poser3dStorageSet(key, value)", app_js)
        self.assertIn("window.poser3dStorageSet = poser3dStorageSet;", app_js)
        self.assertIn("renderCamera.isOrthographicCamera = !!camera.isOrthographicCamera;", app_js)
        self.assertIn("renderCamera.updateProjectionMatrix = function () {", lp)
        self.assertIn("Number(obj.intensity) > 0", lp)
        self.assertIn("const horizKey = new THREE.Vector3(keyDirWorld.x, 0, keyDirWorld.z);", lp)
        self.assertIn("setKeyDirection?.(this.value, undefined,", html)
        self.assertIn("setKeyDirection?.(undefined, this.value,", html)
        self.assertIn("const restoredKeyPosition = Boolean(light.studio_preset?.lights?.key?.position);", ser)
        self.assertIn('document.getElementById("photo-adjust-panel")', pp)

    def test_pr19_milestone1_hardening_guards_present(self):
        cp = (FRONTEND_DIR / "controlPasses.js").read_text(encoding="utf-8")
        app_js = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")
        pp = (FRONTEND_DIR / "modules" / "photoPose.js").read_text(encoding="utf-8")
        rig = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")
        ser = (FRONTEND_DIR / "modules" / "serialization.js").read_text(encoding="utf-8")

        self.assertIn("captureBoneSnapshot:", rig)
        self.assertIn("applyAdvancedHandState(side, customPreset)", rig)
        self.assertIn('opt.value = "custom:" + n;', rig)
        self.assertIn("var safeThumbCurl = [0, 1, 2].map(function (idx)", rig)
        self.assertIn("isMatchingActiveTarget()", pp)
        self.assertIn("poser3d:active-item-changed", pp)
        self.assertIn("renderCamera.zoom = camera.zoom;", app_js)
        self.assertIn("poser3dLockedOrthoHalfHeight", app_js)
        self.assertIn("cam.isOrthographicCamera", app_js)
        self.assertIn("camera.isOrthographicCamera", cp)
        self.assertIn("isEffectivelyVisible(entry.light)", cp)
        self.assertIn("isLightEffectivelyVisible(obj)", lp)
        self.assertIn("setPlanViewEnabled(false", lp)
        self.assertIn("ortho_half_height:", ser)

    def test_studio_tools_and_devin_edge_cases_wired(self):
        st = (FRONTEND_DIR / "modules" / "studioTools.js").read_text(encoding="utf-8")
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")
        tc = (FRONTEND_DIR / "modules" / "turntableCapture.js").read_text(encoding="utf-8")
        app_js = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        rig = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")

        for fn_name in ("setPassPeek", "setLightGizmoVisible", "groundObject", "groundAll", "applyStagePreset", "setExportHidden"):
            self.assertIn(fn_name, st)
        self.assertIn("golden_hour:", lp)
        self.assertIn("cyberpunk_neon:", lp)
        self.assertIn("moonlight_noir:", lp)
        self.assertIn("poser3dOrthoTargetOverride", lp)
        self.assertIn("domLight.target.getWorldPosition", lp)
        self.assertIn("poser3dOrthoTargetOverride", tc)
        self.assertIn("ortho_half_height:", app_js)
        self.assertIn("if (!useBaseSnapshot)", rig)
        self.assertIn("rawDef[idx]", rig)
        self.assertIn('id="btn-camera-ortho"', html)
        self.assertIn('id="pass-peek-select"', html)
        self.assertIn('id="btn-drop-floor"', html)
        self.assertIn('id="stage-preset-select"', html)
        self.assertIn('id="btn-light-gizmo"', html)
        self.assertRegex(html, r'src="modules/studioTools\.js\?v=[^"]+"')

    def test_popout_window_sync_and_notes_wired(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        app_js = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")
        ext_js = (FRONTEND_DIR.parent / "web" / "Poser3DUI.js").read_text(encoding="utf-8")

        self.assertIn('id="btn-popout-window"', html)
        self.assertIn('id="popout-link-badge"', html)
        self.assertIn("Pop Out ↗", html)
        self.assertIn("poser3d-window-sync", html if False else app_js)
        self.assertIn("POPOUT_SESSION_ID", app_js)
        self.assertIn("linkedPopoutWindow", app_js)
        self.assertIn("poser3d:popout_ready", app_js)
        self.assertIn("poser3d:popout_handoff", app_js)
        self.assertIn("poser3d:popout_sent", app_js)
        self.assertIn("poser3d_popout_session_", app_js)
        self.assertIn("poser3d:trigger_queue", app_js)
        self.assertIn("poser3d:trigger_queue", ext_js)
        self.assertNotIn('new BroadcastChannel("poser3d-window-sync")', ext_js)

    def test_studio_ui_redesign_tabbed_dock_and_accordions(self):
        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        css = (FRONTEND_DIR / "style.css").read_text(encoding="utf-8")
        st = (FRONTEND_DIR / "modules" / "studioTools.js").read_text(encoding="utf-8")
        rig = (FRONTEND_DIR / "skeletonRig.js").read_text(encoding="utf-8")
        lp = (FRONTEND_DIR / "modules" / "lightingPresets.js").read_text(encoding="utf-8")

        self.assertIn('id="btn-poses-toggle"', html)
        self.assertIn('data-dock-tab="scene"', html)
        self.assertIn('data-dock-tab="camera"', html)
        self.assertIn('data-dock-tab="light"', html)
        self.assertIn('data-dock-tab="backdrop"', html)
        self.assertIn('class="scene-accordion"', html)
        self.assertIn('class="plp-accordion"', rig)
        self.assertIn("setPoseLibraryOpen:", rig)
        self.assertIn("v.isPoserCharacter === true", st)
        self.assertIn("if (ch.locked) continue;", st)
        self.assertIn("setActiveDockTab", st)
        self.assertIn("syncDockReserve", st)
        self.assertIn("function setOrthographic(enabled, options = {})", lp)
        self.assertIn("left: 50%;", css)
        self.assertIn(".dock-ribbon .dock-group--row", css)


if __name__ == "__main__":
    unittest.main()
