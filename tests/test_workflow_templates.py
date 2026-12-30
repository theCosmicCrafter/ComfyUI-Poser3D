import json
import unittest
from pathlib import Path


class WorkflowTemplateTests(unittest.TestCase):
    def test_template_links_are_attached_to_matching_endpoint_slots(self):
        errors = []
        wf_dir = Path(__file__).resolve().parents[1] / "example_workflows"
        for path in sorted(wf_dir.glob("*.json")):
            data = json.loads(path.read_text(encoding="utf-8"))
            nodes_list = data.get("nodes", [])
            nodes = {node["id"]: node for node in nodes_list}
            links = data.get("links", [])
            seen_links = set()
            for link in links:
                if len(link) < 6:
                    errors.append(f"{path.name}: malformed link {link}")
                    continue
                link_id, source_id, source_slot, target_id, target_slot, link_type = link[:6]
                if link_id in seen_links:
                    errors.append(f"{path.name}: duplicate link_id {link_id}")
                seen_links.add(link_id)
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

            # ComfyUI template standards: Note node, thumbnail, clean ids, zero overlaps
            if not any(n.get("type") == "Note" for n in nodes_list):
                errors.append(f"{path.name}: missing onboarding Note node")
            else:
                note_texts = [
                    str((n.get("widgets_values") or [""])[0])
                    for n in nodes_list
                    if n.get("type") == "Note"
                ]
                if not any("Pop Out" in txt for txt in note_texts):
                    errors.append(f"{path.name}: Note node missing Pop Out browser window tip")
            if not path.with_suffix(".jpg").is_file():
                errors.append(f"{path.name}: missing preview thumbnail {path.with_suffix('.jpg').name}")
            if nodes_list and data.get("last_node_id", 0) < max(n["id"] for n in nodes_list):
                errors.append(f"{path.name}: last_node_id is smaller than max node id")
            if links and data.get("last_link_id", 0) < max(lnk[0] for lnk in links):
                errors.append(f"{path.name}: last_link_id is smaller than max link id")

            for i in range(len(nodes_list)):
                for j in range(i + 1, len(nodes_list)):
                    a, b = nodes_list[i], nodes_list[j]
                    ax0, ay0 = a["pos"][:2]
                    ax1, ay1 = ax0 + a["size"][0], ay0 + a["size"][1]
                    bx0, by0 = b["pos"][:2]
                    bx1, by1 = bx0 + b["size"][0], by0 + b["size"][1]
                    if ax0 < bx1 and ax1 > bx0 and ay0 < by1 and ay1 > by0:
                        errors.append(f"{path.name}: overlapping nodes {a['id']}({a.get('type')}) and {b['id']}({b.get('type')})")

        self.assertEqual([], errors)


if __name__ == "__main__":
    unittest.main()
