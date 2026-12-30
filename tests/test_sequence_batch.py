import base64
import json
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from sequence_store import SequenceStore  # noqa: E402


def _make_png_b64(color: tuple[int, int, int], size: tuple[int, int] = (64, 48)) -> str:
    img = Image.new("RGB", size, color)
    buf = BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class SequenceStoreTests(unittest.TestCase):
    def test_begin_write_finish_resolve_and_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp, max_sessions=4)
            manifest = store.begin_session(
                node_id="node_42",
                fps=24,
                frame_count=3,
                width=64,
                height=48,
                passes=["openpose", "depth"],
                mode="keyframes",
            )
            sid = manifest["sequence_id"]
            self.assertFalse(manifest["finalized"])

            for i, col in enumerate(((255, 0, 0), (0, 255, 0), (0, 0, 255))):
                res = store.write_frame(
                    sid,
                    i,
                    {
                        "openpose": _make_png_b64(col),
                        "depth": _make_png_b64((i * 80, i * 80, i * 80)),
                    },
                )
                self.assertEqual(sorted(res["written_passes"]), ["depth", "openpose"])

            fin = store.finish_session(sid, node_id="node_42")
            self.assertTrue(fin["finalized"])
            self.assertEqual(fin["frame_count"], 3)
            self.assertEqual(fin["available_passes"], ["openpose", "depth"])
            self.assertEqual(fin["revision"], 1)

            sdir, resolved = store.resolve_session(node_id="node_42")
            self.assertIsNotNone(sdir)
            self.assertEqual(resolved["sequence_id"], sid)

            # Explicit sequence_id survives memory reset (fresh SequenceStore pointing to same dir)
            store2 = SequenceStore(root_dir=tmp, max_sessions=4)
            sdir2, resolved2 = store2.resolve_session(sequence_id=sid)
            self.assertIsNotNone(sdir2)
            self.assertEqual(resolved2["frame_count"], 3)

            self.assertTrue(store.clear_session(node_id="node_42"))
            self.assertFalse(store.describe_status(node_id="node_42")["has_sequence"])

    def test_rejects_path_traversal_and_out_of_bounds_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp)
            with self.assertRaises(ValueError):
                store.resolve_session(sequence_id="../escape")
            m = store.begin_session(frame_count=2, width=32, height=32, passes=["openpose"])
            with self.assertRaises(ValueError):
                store.write_frame(m["sequence_id"], 2, {"openpose": _make_png_b64((10, 20, 30), (32, 32))})

    def test_evicts_oldest_sessions_beyond_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp, max_sessions=2)
            s1 = store.begin_session(frame_count=1, width=32, height=32, passes=["openpose"])["sequence_id"]
            s2 = store.begin_session(frame_count=1, width=32, height=32, passes=["openpose"])["sequence_id"]
            s3 = store.begin_session(frame_count=1, width=32, height=32, passes=["openpose"])["sequence_id"]
            existing = {p.name for p in Path(tmp).iterdir() if p.is_dir()}
            self.assertEqual(len(existing), 2)
            self.assertIn(s3, existing)
            self.assertFalse((Path(tmp) / s1).exists() and (Path(tmp) / s2).exists() and (Path(tmp) / s3).exists())

    def test_write_frames_batch_writes_multiple_frames_and_rejects_oversized_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp)
            sid = store.begin_session(node_id="batch_n", frame_count=4, width=32, height=32, passes=["openpose"])["sequence_id"]
            res = store.write_frames_batch(
                sid,
                [
                    {"frame_index": 0, "passes": {"openpose": _make_png_b64((10, 20, 30), (32, 32))}},
                    {"frame_index": 1, "passes": {"openpose": _make_png_b64((40, 50, 60), (32, 32))}},
                    {"frame_index": 2, "passes": {"openpose": _make_png_b64((70, 80, 90), (32, 32))}},
                ],
            )
            self.assertEqual(res["frames_written"], 3)
            fin = store.finish_session(sid, node_id="batch_n")
            self.assertEqual(fin["frame_count"], 3)
            with self.assertRaises(ValueError):
                store.write_frames_batch(
                    sid,
                    [{"frame_index": 0, "passes": {"openpose": _make_png_b64((1, 2, 3), (32, 32))}}] * 33,
                )


class Poser3DSequenceBatchNodeTests(unittest.TestCase):
    def test_node_loads_tensor_batch_slices_and_rejects_missing_pass(self):
        try:
            from companions import Poser3DSequenceBatch
        except Exception as exc:
            self.skipTest(f"ComfyUI runtime modules unavailable: {exc}")

        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp)
            sid = store.begin_session(node_id="seq_node", fps=24, frame_count=4, width=64, height=48, passes=["openpose"])["sequence_id"]
            for i in range(4):
                store.write_frame(sid, i, {"openpose": _make_png_b64((i * 50, 10, 20), (64, 48))})
            store.finish_session(sid, node_id="seq_node")

            with mock.patch.object(Poser3DSequenceBatch, "_store", return_value=store):
                fp1 = Poser3DSequenceBatch.fingerprint_inputs(pass_name="openpose", node_id="seq_node")
                self.assertEqual(fp1[-1], 1)

                out = Poser3DSequenceBatch.execute(
                    pass_name="openpose",
                    node_id="seq_node",
                    start_frame=1,
                    max_frames=2,
                )
                batch, count, fps, w, h, manifest_json = out.args
                self.assertEqual(tuple(batch.shape), (2, 48, 64, 3))
                self.assertEqual(count, 2)
                self.assertEqual(fps, 24.0)
                self.assertEqual((w, h), (64, 48))
                parsed = json.loads(manifest_json)
                self.assertEqual(parsed["sequence_id"], sid)
                self.assertEqual(parsed["start_frame"], 1)

                with self.assertRaises(ValueError):
                    Poser3DSequenceBatch.execute(pass_name="depth", node_id="seq_node")

    def test_sequence_store_and_batch_support_optical_flow(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SequenceStore(root_dir=tmp)
            manifest = store.begin_session(
                node_id="flow_node",
                fps=24,
                frame_count=2,
                width=32,
                height=32,
                passes=["optical_flow"],
                mode="keyframes",
            )
            sid = manifest["sequence_id"]
            store.write_frame(sid, 0, {"optical_flow": _make_png_b64((0, 0, 0), (32, 32))})
            store.write_frame(sid, 1, {"optical_flow": _make_png_b64((255, 64, 0), (32, 32))})
            fin = store.finish_session(sid, node_id="flow_node")
            self.assertEqual(fin["available_passes"], ["optical_flow"])


if __name__ == "__main__":
    unittest.main()
