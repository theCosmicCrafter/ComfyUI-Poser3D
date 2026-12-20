import json
import unittest
from pathlib import Path


class WorkflowTemplateTests(unittest.TestCase):
    def test_template_links_are_attached_to_matching_endpoint_slots(self):
        errors = []
        for path in sorted((Path(__file__).resolve().parents[1] / "workflows").glob("*.json")):
            data = json.loads(path.read_text(encoding="utf-8"))
            nodes = {node["id"]: node for node in data.get("nodes", [])}
            for link in data.get("links", []):
                if len(link) < 6:
                    errors.append(f"{path.name}: malformed link {link}")
                    continue
                link_id, source_id, source_slot, target_id, target_slot, link_type = link[:6]
                source = nodes.get(source_id)
                target = nodes.get(target_id)
                if source is None or target is None:
                    errors.append(f"{path.name}: link {link_id} has a missing endpoint")
                    continue
                outputs = source.get("outputs") or []
                inputs = target.get("inputs") or []
                if source_slot >= len(outputs):
                    errors.append(f"{path.name}: link {link_id} uses missing output slot {source_slot} on {source.get('type')}")
                    continue
                if target_slot >= len(inputs):
                    errors.append(f"{path.name}: link {link_id} uses missing input slot {target_slot} on {target.get('type')}")
                    continue
                output = outputs[source_slot]
                input_slot = inputs[target_slot]
                if link_id not in (output.get("links") or []):
                    errors.append(f"{path.name}: link {link_id} is not attached to output {source.get('type')}[{source_slot}]")
                if input_slot.get("link") != link_id:
                    errors.append(f"{path.name}: link {link_id} is not attached to input {target.get('type')}[{target_slot}]")
                if output.get("type") != link_type or input_slot.get("type") not in (link_type, "*"):
                    errors.append(
                        f"{path.name}: link {link_id} type {link_type} does not match "
                        f"{output.get('type')} -> {input_slot.get('type')}"
                    )
        self.assertEqual([], errors)


if __name__ == "__main__":
    unittest.main()
