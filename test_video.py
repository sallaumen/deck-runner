import json
import os
from pathlib import Path
import subprocess
import time
import sys
import tempfile
import unittest

ROOT = Path(__file__).parent


class VideoTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = {**os.environ, "HOME": str(self.home),
                    "PATH": str(self.home) + os.pathsep + os.environ["PATH"]}
        self.source = self.home / "private $(not-a-command).mov"
        self.source.write_bytes(b"video fixture")
        self.destination = self.home / "output with 'quotes'.mp4"
        self.fake("ssh", 'import os,sys\nos.execl("/bin/sh", "sh", "-c", sys.argv[-1])')
        self.fake("nice", 'import os,sys\nos.execvp(sys.argv[3], sys.argv[3:])')
        self.fake("ffmpeg", '''import sys
from pathlib import Path
assert sys.argv[sys.argv.index("-c:v")+1] == "h264_vaapi"
assert sys.argv[sys.argv.index("-vaapi_device")+1] == "/dev/dri/renderD128"
assert "-map_metadata" in sys.argv and "hwupload" in sys.argv[sys.argv.index("-vf")+1]
assert Path(sys.argv[sys.argv.index("-i")+1]).read_bytes() == b"video fixture"
Path(sys.argv[-1]).write_bytes(b"gpu result")
''')
        self.probe = {"streams": [{"codec_type": "video", "codec_name": "h264", "pix_fmt": "yuv420p",
                                    "width": 720, "height": 1280}, {"codec_type": "audio", "codec_name": "aac"}],
                      "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "6.0"}}
        self.fake_probe()

    def fake(self, name, body):
        exe = self.home / name
        exe.write_text("#!/usr/bin/env python3\n" + body + "\n")
        exe.chmod(0o700)

    def fake_probe(self):
        self.fake("ffprobe", 'print(' + repr(json.dumps(self.probe)) + ')')

    def invoke(self):
        return subprocess.run([sys.executable, str(ROOT / "video_deck.py"), str(self.source),
                               str(self.destination)], env=self.env, capture_output=True, timeout=8)

    def assert_clean(self):
        cache = self.home / ".cache" / "deck-runner" / "video"
        self.assertFalse(list(cache.glob("job-*")))
        self.assertEqual(list(self.home.glob("tmp*.mp4")), [])

    def test_validated_output_is_published_privately_and_atomically(self):
        result = self.invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.destination.read_bytes(), b"gpu result")
        self.assertEqual(self.destination.stat().st_mode & 0o777, 0o600)
        receipts = list((self.home / ".local/share/deck-runner/accelerators").glob("*.json"))
        self.assertEqual(len(receipts), 1)
        row = json.loads(receipts[0].read_text())
        self.assertEqual((row["engine"], row["state"], row["output_bytes"]), ("vaapi", "passed", len(b"gpu result")))
        self.assert_clean()

    def test_gpu_failure_preserves_previous_output(self):
        self.destination.write_bytes(b"keep")
        self.fake("ffmpeg", "raise SystemExit(1)")
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertEqual(self.destination.read_bytes(), b"keep")
        self.assert_clean()

    def test_incompatible_output_preserves_previous_output(self):
        self.destination.write_bytes(b"keep")
        self.probe["streams"][0]["width"] = 2000
        self.fake_probe()
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertEqual(self.destination.read_bytes(), b"keep")
        self.assert_clean()

    def test_offline_station_never_publishes_empty_output(self):
        self.fake("ssh", "raise SystemExit(255)")
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertFalse(self.destination.exists())
        self.assert_clean()

    def test_empty_input_is_rejected(self):
        self.source.write_bytes(b"")
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertFalse(self.destination.exists())
        self.assert_clean()

    def test_bytes_beyond_the_declared_video_are_rejected(self):
        # Sent in one write, so the extra byte arrives together with the video.
        self.fake("ffmpeg", "import time\ntime.sleep(5)")
        video = b"video fixture"
        worker = subprocess.Popen([sys.executable, str(ROOT / "video_station.py")], env=self.env,
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        self.addCleanup(worker.stderr.close)
        self.addCleanup(worker.stdin.close)
        worker.stdin.write(json.dumps({"bytes": len(video)}).encode() + b"\n" + video + b"!")
        worker.stdin.flush()
        try:
            self.assertNotEqual(worker.wait(timeout=8), 0)
        finally:
            worker.kill()
        self.assertIn(b"unexpected data after video upload", worker.stderr.read())

    def test_waiting_encode_disconnect_does_not_start_second_process(self):
        import fcntl

        cache = self.home / ".cache" / "deck-runner" / "video"
        cache.mkdir(parents=True)
        marker = self.home / "started"
        self.fake("ffmpeg", 'from pathlib import Path\nPath.home().joinpath("started").touch()')
        with (cache / ".vcn.lock").open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            worker = subprocess.Popen([sys.executable, str(ROOT / "video_station.py")],
                                      env=self.env, stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                data = self.source.read_bytes()
                worker.stdin.write((json.dumps({"bytes": len(data)}) + "\n").encode() + data)
                worker.stdin.flush()
                for _ in range(100):
                    if list(cache.glob("job-*/source")):
                        break
                    time.sleep(.02)
                self.assertTrue(list(cache.glob("job-*/source")))
                self.assertIsNone(worker.poll())
                self.assertFalse(marker.exists())
                worker.stdin.close()
                self.assertNotEqual(worker.wait(timeout=3), 0)
            finally:
                if worker.poll() is None:
                    worker.kill()
                    worker.wait()
                worker.stdin.close()
                worker.stdout.close()
                worker.stderr.close()
        self.assertFalse(marker.exists())
        self.assert_clean()
