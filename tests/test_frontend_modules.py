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
        self.assertRegex(app, r"function markSceneDirty\(\)\s*\{[\s\S]*?Poser3DRequestRender")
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


if __name__ == "__main__":
    unittest.main()
