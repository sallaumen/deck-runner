"""Receive a WAV on stdin and return the completed whisper.cpp JSON on stdout."""

import fcntl
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time

from accelerator import track, wait_for_headroom


def cancel(_signal, _frame):
    raise InterruptedError("transcription canceled")


def check_lease(stream, wait):
    if select.select([stream], [], [], wait)[0]:
        if not os.read(stream.fileno(), 1):
            raise InterruptedError("transcription client disconnected")
        raise ValueError("unexpected data after audio upload")


def acquire_gpu(lock, stream, deadline):
    """Only one model owns the shared GPU at a time; waiters can disconnect."""
    while True:
        if time.monotonic() >= deadline:
            raise TimeoutError("station transcription timed out")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            check_lease(stream, .2)


def main():
    signal.signal(signal.SIGHUP, cancel)
    signal.signal(signal.SIGTERM, cancel)
    cache = Path.home() / ".cache" / "beatgrid" / "whisper"
    model = cache / "ggml-large-v3-turbo-q5_0.bin"
    if not model.is_file():
        raise FileNotFoundError("multilingual model missing on station")
    # Unbuffered: bytes held in a Python buffer would be invisible to the select() lease.
    stream = sys.stdin.buffer.raw
    header = json.loads(stream.readline(512))
    length = header["bytes"]
    if type(length) is not int or length <= 0:
        raise ValueError("empty audio source")

    with track("vulkan", "whisper_alignment" if header.get("dtw") else "whisper", length) as receipt:
        with tempfile.TemporaryDirectory(prefix="job-", dir=cache) as tmp:
            audio, prefix = Path(tmp) / "source.wav", Path(tmp) / "result"
            with audio.open("wb") as out:
                while length:
                    block = stream.read(min(length, 1 << 20))
                    if not block:
                        raise EOFError("incomplete audio transfer")
                    out.write(block)
                    length -= len(block)
            command = [str(cache / "whisper-cli-vulkan"), "-m", str(model), "-l", "pt",
                       "-f", str(audio), "-ojf" if header.get("full_json") is True else "-oj",
                       "-of", str(prefix)]
            for flag, key in [("-np", "quiet"), ("-sns", "suppress"), ("-sow", "split")]:
                if header.get(key) is True:
                    command.append(flag)
            limit = header.get("length", 0)
            if type(limit) is not int or not 0 <= limit <= 4096:
                raise ValueError("invalid segment length")
            if limit:
                command.extend(["-ml", str(limit)])
            dtw = header.get("dtw")
            no_flash = header.get("no_flash") is True
            if dtw is not None and (dtw != "large.v3.turbo" or not no_flash):
                raise ValueError("invalid token alignment preset")
            if no_flash:
                command.append("-nfa")
            if dtw is not None:
                command.extend(["-dtw", dtw])
            context = header.get("max_context")
            if context is not None:
                if type(context) is not int or not -1 <= context <= 4096:
                    raise ValueError("invalid context length")
                command.extend(["-mc", str(context)])
            # sshd can leave a non-interactive process running after its client exits.
            # Keep stdin open as a lease, release the inference group when it closes.
            deadline = time.monotonic() + 3600
            with (cache / ".gpu.lock").open("a+b") as lock:
                receipt.phase("waiting", waiting_reason="engine")
                acquire_gpu(lock, stream, deadline)
                wait_for_headroom(receipt, lambda: check_lease(stream, .2), deadline)
                receipt.phase("running")
                process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                           start_new_session=True)
                try:
                    while process.poll() is None:
                        if time.monotonic() >= deadline:
                            raise TimeoutError("station transcription timed out")
                        check_lease(stream, .2)
                    if process.returncode:
                        raise RuntimeError(f"whisper-cli exited with status {process.returncode}")
                    with prefix.with_suffix(".json").open() as source:
                        result = json.load(source)
                    if not isinstance(result.get("transcription"), list):
                        raise ValueError("station returned incomplete transcription JSON")
                    encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
                    receipt.phase("returning", output_bytes=len(encoded))
                    sys.stdout.buffer.write(encoded)
                    sys.stdout.buffer.flush()
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()



if __name__ == "__main__":
    try:
        main()
    except (OSError, EOFError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
