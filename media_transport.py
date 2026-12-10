"""Shared bounded SSH file transport for the two explicit accelerator adapters."""
import json
import os
from pathlib import Path
import select
import shlex
import subprocess
import tempfile
import time

from settings import host, ssh_options

ROOT = Path(__file__).resolve().parent
WORKERS = ("whisper_station.py", "video_station.py")


def bundle(worker):
    if worker not in WORKERS:
        raise ValueError("unknown accelerator worker")
    module = (ROOT / "accelerator.py").read_text()
    source = (ROOT / worker).read_text()
    return ("import sys, types\n_m=types.ModuleType('accelerator')\n"
            "sys.modules['accelerator']=_m\n"
            f"exec({module!r}, _m.__dict__)\nexec({source!r})\n")


def remaining(deadline):
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError("accelerator transport timed out")
    return left


def send_bytes(fd, data, deadline):
    data = memoryview(data)
    while data:
        if not select.select([], [fd], [], remaining(deadline))[1]:
            raise TimeoutError("accelerator upload timed out")
        try:
            data = data[os.write(fd, data):]
        except BlockingIOError:
            continue


def transfer(worker, source, destination, header, validate, *, max_bytes, timeout=3630, suffix=""):
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve():
        raise ValueError("source and destination must differ")
    deadline = time.monotonic() + timeout
    command = ["ssh", "-T", *ssh_options(), host(), "python3 -c " + shlex.quote(bundle(worker))]
    with source.open("rb") as media:
        length = os.fstat(media.fileno()).st_size
        if not 0 < length <= max_bytes:
            raise ValueError("media size outside allowed bounds")
        with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=suffix, delete=False) as stage:
            staged = Path(stage.name)
            try:
                process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=stage)
                try:
                    fd = process.stdin.fileno()
                    os.set_blocking(fd, False)
                    send_bytes(fd, (json.dumps(dict(header, bytes=length)) + "\n").encode("ascii"), deadline)
                    while length:
                        block = media.read(min(length, 1 << 20))
                        if not block:
                            raise EOFError("source became shorter during transfer")
                        send_bytes(fd, block, deadline)
                        length -= len(block)
                    # stdin stays open as the worker's cancellation lease.
                    try:
                        code = process.wait(timeout=remaining(deadline))
                    except subprocess.TimeoutExpired as error:
                        raise TimeoutError("accelerator response timed out") from error
                    if code:
                        raise RuntimeError(f"station accelerator failed (exit {code})")
                finally:
                    process.stdin.close()
                    if process.poll() is None:
                        process.terminate()
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait()
                validate(staged)
                os.replace(staged, destination)
            finally:
                staged.unlink(missing_ok=True)
