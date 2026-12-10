import tempfile
import unittest
from pathlib import Path

import accelerator
from accelerator_activity import snapshot


class ActivityTest(unittest.TestCase):
    def test_real_phases_and_bounds(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            r = accelerator.Receipt("vulkan", "whisper", 200, root)
            r.row.update(created=10000, waiting_at=10005, started=10015, returning_at=10035,
                         finished=10037, updated=10037, state="passed", output_bytes=40)
            r.write()
            r2 = accelerator.Receipt("vaapi", "video_h264", 300, root)
            r2.row.update(created=10040, updated=10040, waiting_at=10040, state="waiting")
            r2.write()
            data = snapshot(root, 6, now=10100)
            gpu, vcn = data["engines"]
            self.assertEqual(gpu["completed"]["passed"], 1)
            self.assertEqual(gpu["mean_execution_seconds"], 20)
            self.assertEqual(gpu["mean_queue_seconds"], 10)
            self.assertEqual(sum(gpu["execution_seconds"]), 20)
            self.assertEqual(vcn["active"]["waiting"], 1)
            self.assertEqual(len(data["recent"]), 1)
            self.assertEqual(len(data["active"]), 1)

    def test_missing_directory_is_empty_not_fake_activity(self):
        with tempfile.TemporaryDirectory() as name:
            data = snapshot(Path(name) / "none")
            self.assertEqual(data["active"], [])
            self.assertIsNone(data["engines"][0]["mean_execution_seconds"])
