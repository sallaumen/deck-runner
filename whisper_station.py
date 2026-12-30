"""Receive a WAV on stdin and return the completed whisper.cpp JSON on stdout."""

import json
from pathlib import Path
import signal
import sys
import tempfile
import time

from accelerator import TIMEOUT, receive, run_exclusive, track


def cancel(_signal, _frame):
    raise InterruptedError("transcription canceled")


def main():
    signal.signal(signal.SIGHUP, cancel)
    signal.signal(signal.SIGTERM, cancel)
    deadline = time.monotonic() + TIMEOUT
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
            receive(stream, audio, length, deadline)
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
            run_exclusive(receipt, cache / ".gpu.lock", command, stream, deadline)
            with prefix.with_suffix(".json").open() as source:
                result = json.load(source)
            if not isinstance(result.get("transcription"), list):
                raise ValueError("station returned incomplete transcription JSON")
            encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
            receipt.phase("returning", output_bytes=len(encoded))
            sys.stdout.buffer.write(encoded)
            sys.stdout.buffer.flush()


if __name__ == "__main__":
    try:
        main()
    except (OSError, EOFError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
