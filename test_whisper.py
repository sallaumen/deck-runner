import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).parent


class WhisperStationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.cache = self.home / ".cache" / "beatgrid" / "whisper"
        self.cache.mkdir(parents=True)
        self.model = self.cache / "ggml-large-v3-turbo-q5_0.bin"
        self.model.touch()
        self.binary = self.cache / "whisper-cli-vulkan"
        self.output = self.home / "mix com 'aspas'"
        self.input = self.home / 'track $() "a".wav'
        self.input.write_bytes(b"private-audio-123")
        self.env = {**os.environ, "HOME": str(self.home)}
        # The final SSH argument is the same quoted command executed by sshd.
        ssh = self.home / "ssh"
        ssh.write_text('#!/usr/bin/env python3\nimport os,sys\nos.execl("/bin/sh", "sh", "-c", sys.argv[-1])\n')
        ssh.chmod(0o700)
        self.env["PATH"] = str(self.home) + os.pathsep + self.env["PATH"]

    def fake_whisper(self, body):
        self.binary.write_text("#!/usr/bin/env python3\nimport json,os,sys,time\nfrom pathlib import Path\n" + body)
        self.binary.chmod(0o700)

    def invoke(self):
        return subprocess.run(
            [sys.executable, str(ROOT / "whisper_deck.py"), "-m", str(self.model),
             "-l", "pt", "-np", "-sns", "-ml", "80", "-sow", "-f", str(self.input), "-oj", "-of", str(self.output)],
            env=self.env, capture_output=True, timeout=8
        )

    def test_clip_returns_atomically_from_a_private_remote_job(self):
        self.fake_whisper(
            'assert "-sns" in sys.argv and "-sow" in sys.argv and sys.argv[sys.argv.index("-ml")+1] == "80"\n'
            'assert Path(sys.argv[sys.argv.index("-f")+1]).read_bytes() == b"private-audio-123"\n'
            'Path(sys.argv[sys.argv.index("-of")+1]+".json").write_text(json.dumps('
            '{"transcription":[{"offsets":{"from":0,"to":1800},"text":"sanfoninha"}]}))\n'
        )
        result = self.invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        output = Path(str(self.output) + ".json")
        self.assertEqual(json.loads(output.read_text())["transcription"][0]["text"], "sanfoninha")
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertFalse(list(self.cache.glob("job-*")))
        receipts = list((self.home / ".local/share/deck-runner/accelerators").glob("*.json"))
        self.assertEqual(len(receipts), 1)
        row = json.loads(receipts[0].read_text())
        self.assertEqual((row["engine"], row["state"], row["input_bytes"]), ("vulkan", "passed", len(self.input.read_bytes())))
        self.assertGreater(row["output_bytes"], 0)

    def test_beatgrid_alignment_flags_preserve_token_json(self):
        self.fake_whisper(
            'assert "-ojf" in sys.argv and "-oj" not in sys.argv and "-nfa" in sys.argv\n'
            'assert sys.argv[sys.argv.index("-dtw")+1] == "large.v3.turbo"\n'
            'assert sys.argv[sys.argv.index("-mc")+1] == "0"\n'
            'Path(sys.argv[sys.argv.index("-of")+1]+".json").write_text(json.dumps('
            '{"transcription":[{"tokens":[{"text":"olá","t_dtw":42}]}]}))\n'
        )
        args = [sys.executable, str(ROOT / "whisper_deck.py"), "-m", str(self.model),
                "-l", "pt", "-np", "-sns", "-nfa", "-dtw", "large.v3.turbo", "-mc", "0",
                "-f", str(self.input), "-ojf", "-of", str(self.output)]
        result = subprocess.run(args, env=self.env, capture_output=True, timeout=8)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(Path(str(self.output) + ".json").read_text())["transcription"][0]["tokens"][0]["t_dtw"], 42)

    def test_bytes_beyond_the_declared_audio_are_rejected(self):
        # Sent in one write, so the extra byte arrives together with the audio.
        self.fake_whisper("time.sleep(5)\n")
        audio = b"private-audio-123"
        worker = subprocess.Popen([sys.executable, str(ROOT / "whisper_station.py")], env=self.env,
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        self.addCleanup(worker.stderr.close)
        self.addCleanup(worker.stdin.close)
        worker.stdin.write(json.dumps({"bytes": len(audio)}).encode() + b"\n" + audio + b"!")
        worker.stdin.flush()
        try:
            self.assertNotEqual(worker.wait(timeout=8), 0)
        finally:
            worker.kill()
        self.assertIn(b"unexpected data after upload", worker.stderr.read())

    def test_waiting_gpu_request_disconnect_does_not_start_second_model(self):
        import fcntl
        mark = self.home / "second-started"
        self.fake_whisper('Path.home().joinpath("second-started").touch()\n')
        with (self.cache / ".gpu.lock").open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            worker = subprocess.Popen([sys.executable, str(ROOT / "whisper_station.py")], env=self.env,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.addCleanup(worker.kill)
            data = self.input.read_bytes()
            worker.stdin.write((json.dumps({"bytes": len(data)}) + "\n").encode() + data)
            worker.stdin.flush()
            time.sleep(.3)
            self.assertIsNone(worker.poll())
            self.assertFalse(mark.exists())
            worker.stdin.close()
            self.assertNotEqual(worker.wait(timeout=3), 0)
            worker.stdout.close()
            worker.stderr.close()
        self.assertFalse(mark.exists())
        self.assertFalse(list(self.cache.glob("job-*")))

    def test_failed_backend_preserves_old_result(self):
        self.fake_whisper("sys.exit(4)\n")
        target = Path(str(self.output) + ".json")
        target.write_text("keep")
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertEqual(target.read_text(), "keep")
        self.assertFalse(list(self.cache.glob("job-*")))

    def test_offline_station_does_not_publish_an_empty_result(self):
        (self.home / "ssh").write_text("#!/bin/sh\nexit 255\n")
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertFalse(Path(str(self.output) + ".json").exists())

    def test_request_disconnect_stops_inference_and_cleans_private_audio(self):
        mark = self.home / "child.pid"
        self.fake_whisper('Path.home().joinpath("child.pid").write_text(str(os.getpid()))\ntime.sleep(60)\n')
        worker = subprocess.Popen([sys.executable, str(ROOT / "whisper_station.py")], env=self.env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(worker.kill)
        data = self.input.read_bytes()
        worker.stdin.write((json.dumps({"bytes": len(data)}) + "\n").encode() + data)
        worker.stdin.flush()
        for _ in range(100):
            if mark.exists():
                break
            time.sleep(.02)
        self.assertTrue(mark.exists())
        worker.stdin.close()
        self.assertNotEqual(worker.wait(timeout=3), 0)
        worker.stdout.close()
        worker.stderr.close()
        with self.assertRaises(ProcessLookupError):
            os.kill(int(mark.read_text()), 0)
        self.assertFalse(list(self.cache.glob("job-*")))

    def test_stalled_upload_ends_as_timeout(self):
        worker = subprocess.Popen([sys.executable, "-c", "import whisper_station as s; s.TIMEOUT = .5; s.main()"],
                                  cwd=ROOT, env=self.env, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.addCleanup(worker.stdin.close)
        worker.stdin.write(json.dumps({"bytes": 100}).encode() + b"\nhalf")
        worker.stdin.flush()
        try:
            self.assertNotEqual(worker.wait(timeout=5), 0)
        finally:
            worker.kill()
            worker.wait()
        receipt, = (self.home / ".local/share/deck-runner/accelerators").glob("*.json")
        self.assertEqual(json.loads(receipt.read_text())["state"], "timeout")
        self.assertFalse(list(self.cache.glob("job-*")))
