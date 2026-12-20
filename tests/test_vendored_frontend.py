import re
import unittest
from pathlib import Path


class VendoredFrontendTests(unittest.TestCase):
    def test_vendored_fflate_is_outside_zip64_denial_of_service_ranges(self):
        source = (Path(__file__).resolve().parents[1] / "frontend" / "vendor" / "fflate.min.js").read_text(encoding="utf-8")
        match = re.search(r"version (\d+)\.(\d+)\.(\d+)", source[:500])
        self.assertIsNotNone(match, "fflate vendor header must identify its upstream version")
        version = tuple(int(part) for part in match.groups())
        vulnerable_ranges = [
            ((0, 4, 5), (0, 4, 9)),
            ((0, 5, 0), (0, 5, 4)),
            ((0, 6, 0), (0, 6, 11)),
            ((0, 7, 0), (0, 7, 5)),
            ((0, 8, 0), (0, 8, 3)),
        ]
        for introduced, fixed in vulnerable_ranges:
            self.assertFalse(
                introduced <= version < fixed,
                f"fflate {version} is affected by GHSA-px8p-9vwx-vf98; use a patched release",
            )


if __name__ == "__main__":
    unittest.main()
