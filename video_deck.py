#!/usr/bin/env python3
"""Encode an H.264/AAC gallery MP4 using the Deck's VA-API video engine."""

import argparse
import json
import math
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile

from settings import host, ssh_options
from video_station import MAX_BYTES, TIMEOUT


def cancel(_signal, _frame):
    raise InterruptedError("video encode canceled")


def validate(path):
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format",
                            "-of", "json", str(path)], check=True, capture_output=True, timeout=30)
    data = json.loads(probe.stdout)
    video = [s for s in data["streams"] if s.get("codec_type") == "video"]
    audio = [s for s in data["streams"] if s.get("codec_type") == "audio"]
    duration = float(data["format"].get("duration", 0))
    if (len(video) != 1 or video[0].get("codec_name") != "h264" or
            video[0].get("pix_fmt") != "yuv420p" or
            any(not 0 < video[0][axis] <= 1280 or video[0][axis] % 2
                for axis in ("width", "height")) or
            len(audio) > 1 or any(s.get("codec_name") != "aac" for s in audio) or
            "mp4" not in data["format"].get("format_name", "").split(",") or
            not math.isfinite(duration) or duration <= 0):
        raise ValueError("station returned an incompatible or empty MP4")


def transcode(source, destination):
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve():
        raise ValueError("source and destination must differ")
    if not shutil.which("ffprobe"):
        raise ValueError("ffprobe is required to validate the returned MP4")
    worker = Path(__file__).with_name("video_station.py").read_text()
    command = ["ssh", "-T", *ssh_options(), host(), "python3 -c " + shlex.quote(worker)]
    with source.open("rb") as video:
        length = os.fstat(video.fileno()).st_size
        if not 0 < length <= MAX_BYTES:
            raise ValueError("video input must be between 1 byte and 1 GiB")
        with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=".mp4", delete=False) as stage:
            staging = Path(stage.name)
            try:
                process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=stage)
                try:
                    process.stdin.write((json.dumps({"bytes": length}) + "\n").encode("ascii"))
                    shutil.copyfileobj(video, process.stdin)
                    process.stdin.flush()
                    if process.wait(timeout=TIMEOUT + 30):
                        raise RuntimeError("station video encode failed")
                finally:
                    process.stdin.close()
                    if process.poll() is None:
                        process.terminate()
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait()
                validate(staging)
                os.replace(staging, destination)
            finally:
                staging.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    transcode(args.source, args.destination)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, cancel)
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
