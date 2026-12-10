import os
import tempfile
import time
import unittest
from pathlib import Path

import media_transport


class TransportTest(unittest.TestCase):
    def test_timeout_while_pipe_is_not_drained(self):
        read, write = os.pipe()
        try:
            os.set_blocking(write, False)
            with self.assertRaises(TimeoutError):
                media_transport.send_bytes(write, b'x'*1000000, time.monotonic()+.05)
        finally:
            os.close(read)
            os.close(write)

    def test_only_explicit_workers_are_bundled(self):
        with self.assertRaises(ValueError):
            media_transport.bundle("../../server.py")
        self.assertIn("sys.modules['accelerator']", media_transport.bundle("video_station.py"))

    def test_same_source_and_destination_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'source'
            source.write_bytes(b'keep')
            with self.assertRaises(ValueError):
                media_transport.transfer('video_station.py', source, source, {}, lambda _: None, max_bytes=10)
            self.assertEqual(source.read_bytes(), b'keep')
