"""One opt-in hardware video encode; never participates in the test queue."""

import json
from pathlib import Path
import shutil
import signal
import sys
import tempfile
import time

from accelerator import TIMEOUT, receive, run_exclusive, track

MAX_BYTES = 1024**3
DEVICE = "/dev/dri/renderD128"


def cancel(_signal, _frame):
    raise InterruptedError("video client disconnected")


def encode_args(source, output):
    # Match the gallery's compatibility and size ceiling, not its CPU CRF.
    scale = ("scale=w='min(1280,iw)':h='min(1280,ih)':"
             "force_original_aspect_ratio=decrease:force_divisible_by=2,format=nv12,hwupload")
    return ["nice", "-n", "12", "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-xerror", "-vaapi_device", DEVICE, "-threads", "2", "-filter_threads", "1",
            "-i", str(source), "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
            "-vf", scale, "-c:v", "h264_vaapi", "-profile:v", "main", "-b:v", "2M",
            "-maxrate", "2M", "-bufsize", "4M", "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart", str(output)]


def main():
    signal.signal(signal.SIGHUP, cancel)
    signal.signal(signal.SIGTERM, cancel)
    deadline = time.monotonic() + TIMEOUT
    # Unbuffered: bytes held in a Python buffer would be invisible to the select() lease.
    stream = sys.stdin.buffer.raw
    header = json.loads(stream.readline(512))
    length = header.get("bytes")
    if type(length) is not int or not 0 < length <= MAX_BYTES:
        raise ValueError("video input must be between 1 byte and 1 GiB")
    with track("vaapi", "video_h264", length) as receipt:
        cache = Path.home() / ".cache" / "deck-runner" / "video"
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        if shutil.disk_usage(cache).free < 2 * length + 2 * 1024**3:
            raise ValueError("insufficient free space for video encode")
        # Uploads are private and may overlap; only the encode holds the video engine,
        # which bounds CPU pressure and is independent of Whisper's lock.
        with tempfile.TemporaryDirectory(prefix="job-", dir=cache) as tmp:
            source, result = Path(tmp) / "source", Path(tmp) / "result.mp4"
            receive(stream, source, length, deadline)
            run_exclusive(receipt, cache / ".vcn.lock", encode_args(source, result), stream, deadline)
            if not result.is_file() or result.stat().st_size == 0:
                raise RuntimeError("VA-API encode produced no output")
            receipt.phase("returning", output_bytes=result.stat().st_size)
            with result.open("rb") as encoded:
                shutil.copyfileobj(encoded, sys.stdout.buffer)
            sys.stdout.buffer.flush()


if __name__ == "__main__":
    try:
        main()
    except (OSError, EOFError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
