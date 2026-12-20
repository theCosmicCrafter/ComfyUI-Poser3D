import unittest
from pathlib import Path


class HostStatusWidgetTests(unittest.TestCase):
    def test_host_node_exposes_compact_last_send_status_query(self):
        source = (Path(__file__).resolve().parents[1] / "web" / "Poser3DUI.js").read_text(encoding="utf-8")
        self.assertIn('addDOMWidget("Poser3DStatus"', source)
        self.assertIn('fetch(`/Poser3D/Status?node_id=', source)
        self.assertIn('report.summary', source)


if __name__ == "__main__":
    unittest.main()
