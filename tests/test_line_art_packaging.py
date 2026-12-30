import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]


class LineArtPackagingTests(unittest.TestCase):
    def test_line_art_expander_output_is_append_only(self):
        companions = (REPO_ROOT / "companions.py").read_text(encoding="utf-8")
        manifest_output = companions.index('io.String.Output("control_pack_json"')
        line_art_output = companions.index('io.Image.Output("line_art_image"')
        self.assertGreater(line_art_output, manifest_output)
        self.assertIn('control_pack.get("line_art", torch.zeros_like(control_pack["normal"]))', companions)
        edge_control_output = companions.index('io.Image.Output("edge_control_image"')
        self.assertGreater(edge_control_output, line_art_output)

    def test_line_art_is_decoded_and_documented_in_manifest(self):
        node = (REPO_ROOT / "node.py").read_text(encoding="utf-8")
        control_passes = (REPO_ROOT / "frontend" / "controlPasses.js").read_text(encoding="utf-8")
        self.assertIn('line_art, _ = pass_tensor("line_art")', node)
        self.assertIn('"line_art": line_art', node)
        self.assertIn('"pass_semantics"', node)
        self.assertIn("white-background edge/crease ink raster", node)
        self.assertIn("line_art: lineArt", control_passes)


if __name__ == "__main__":
    unittest.main()
