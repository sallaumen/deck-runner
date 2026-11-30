"""Receive a WAV on stdin and return the completed whisper.cpp JSON on stdout."""

import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time


def cancel(_signal, _frame):
    raise InterruptedError("transcription canceled")


def main():
    signal.signal(signal.SIGHUP, cancel)
    signal.signal(signal.SIGTERM, cancel)
    cache = Path.home() / ".cache" / "beatgrid" / "whisper"
    model = cache / "ggml-large-v3-turbo-q5_0.bin"
    if not model.is_file():
        raise FileNotFoundError("multilingual model missing on station")
    stream = sys.stdin.buffer
    header = json.loads(stream.readline(512))
    length = header["bytes"]
    if type(length) is not int or length <= 0:
        raise ValueError("empty audio source")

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
                   "-f", str(audio), "-oj", "-of", str(prefix)]
        for flag, key in [("-np", "quiet"), ("-sns", "suppress"), ("-sow", "split")]:
            if header.get(key) is True:
                command.append(flag)
        limit = header.get("length", 0)
        if type(limit) is not int or not 0 <= limit <= 4096:
            raise ValueError("invalid segment length")
        if limit:
            command.extend(["-ml", str(limit)])
        # sshd can leave a non-interactive process running after its client exits.
        # Keep stdin open as a lease, release the inference group when it closes.
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   start_new_session=True)
        try:
            deadline = time.monotonic() + 3600
            while process.poll() is None:
                if time.monotonic() >= deadline:
                    raise TimeoutError("station transcription timed out")
                if select.select([stream], [], [], .2)[0] and not os.read(stream.fileno(), 1):
                    raise InterruptedError("transcription client disconnected")
            if process.returncode:
                raise RuntimeError(f"whisper-cli exited with status {process.returncode}")
            with prefix.with_suffix(".json").open() as source:
                result = json.load(source)
            if not isinstance(result.get("transcription"), list):
                raise ValueError("station returned incomplete transcription JSON")
            json.dump(result, sys.stdout, ensure_ascii=False)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


if __name__ == "__main__":
    try:
        main()
    except (OSError, EOFError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
