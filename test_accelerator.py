import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import accelerator


class ReceiptsTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_phases_are_visible_and_terminal_receipt_has_no_private_pid(self):
        with accelerator.track("vulkan", "whisper", 200, self.root) as r:
            self.assertEqual(accelerator.read_receipts(self.root)[0]["state"], "uploading")
            r.phase("waiting")
            r.phase("running")
            r.phase("returning", output_bytes=50)
        row = accelerator.read_receipts(self.root)[0]
        self.assertEqual(row["state"], "passed")
        self.assertEqual(row["output_bytes"], 50)
        self.assertLessEqual(row["created"], row["started"])
        self.assertLessEqual(row["started"], row["finished"])
        self.assertNotIn("pid", row)
        self.assertNotIn("identity", row)

    def test_failure_timeout_and_disconnect_remain_distinct(self):
        for error, expected in [(ValueError(), "failed"), (TimeoutError(), "timeout"), (BrokenPipeError(), "cancelled")]:
            with self.assertRaises(type(error)):
                with accelerator.track("vaapi", "video", 99, self.root):
                    raise error
            self.assertEqual(accelerator.read_receipts(self.root)[0]["state"], expected)

    def test_orphaned_receipt_is_interrupted_without_mutation(self):
        with patch.object(accelerator, "process_identity", return_value=["boot", "1"]):
            r = accelerator.Receipt("vulkan", "whisper", 1, self.root)
        with patch.object(accelerator, "process_identity", return_value=["boot", "2"]):
            self.assertEqual(accelerator.read_receipts(self.root)[0]["state"], "interrupted")
        self.assertEqual(json.loads(r.path.read_text())["state"], "uploading")

    def test_bad_receipts_ignored_and_expired_history_not_returned(self):
        with accelerator.track("vaapi", "video", 1, self.root) as r:
            pass
        self.assertEqual(accelerator.read_receipts(self.root, now=time.time()+accelerator.RETENTION+5), [])
        (self.root / ('f'*32+'.json')).write_text("bad json")
        self.assertEqual(len(accelerator.read_receipts(self.root)), 1)

    def test_shared_memory_admission_waits_without_resetting_queue_time(self):
        with accelerator.track("vulkan", "whisper", 1, self.root) as receipt:
            receipt.phase("waiting", waiting_reason="engine")
            queued_at = receipt.row["waiting_at"]
            values = iter([1024**3, 2*1024**3, 4*1024**3])
            observed = []
            accelerator.wait_for_headroom(receipt, lambda: observed.append(receipt.row["waiting_reason"]),
                                           time.monotonic()+1, lambda: next(values))
            self.assertEqual(observed, ["shared_memory", "shared_memory"])
            self.assertEqual(receipt.row["waiting_at"], queued_at)
            receipt.phase("running")
            self.assertIsNone(receipt.row["waiting_reason"])

    def test_memory_wait_remains_cancelable(self):
        with self.assertRaises(InterruptedError):
            with accelerator.track("vaapi", "video", 1, self.root) as receipt:
                def cancelled():
                    raise InterruptedError()
                accelerator.wait_for_headroom(receipt, cancelled, time.monotonic()+2, lambda: 0)
        self.assertEqual(accelerator.read_receipts(self.root)[0]["state"], "cancelled")
