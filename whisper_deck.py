#!/usr/bin/env python3
"""A whisper-cli-compatible Portuguese transcription command for a Deck station."""

import argparse
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile

from settings import host, ssh_options


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-m", required=True, type=Path, metavar="MODEL")
    parser.add_argument("-l", required=True, choices=["pt"])
    parser.add_argument("-f", required=True, type=Path, metavar="WAV")
    parser.add_argument("-np", action="store_true")
    parser.add_argument("-sns", action="store_true")
    parser.add_argument("-sow", action="store_true")
    parser.add_argument("-ml", type=int, default=0, metavar="LENGTH")
    parser.add_argument("-nfa", action="store_true")
    parser.add_argument("-dtw", choices=["large.v3.turbo"])
    parser.add_argument("-mc", type=int, metavar="TOKENS")
    output = parser.add_mutually_exclusive_group(required=True)
    output.add_argument("-oj", action="store_true")
    output.add_argument("-ojf", action="store_true")
    parser.add_argument("-of", required=True, type=Path, metavar="PREFIX")
    args = parser.parse_args()
    if args.m.name != "ggml-large-v3-turbo-q5_0.bin":
        parser.error("the station uses ggml-large-v3-turbo-q5_0.bin")
    if not 0 <= args.ml <= 4096:
        parser.error("segment length must be between 0 and 4096")
    if args.dtw and not args.nfa:
        parser.error("token alignment requires -nfa")
    if args.mc is not None and not -1 <= args.mc <= 4096:
        parser.error("context must be between -1 and 4096 tokens")
    worker = Path(__file__).with_name("whisper_station.py").read_text()
    # Only the installed worker program crosses the shell boundary. Request
    # length, audio bytes and results travel over stdin/stdout.
    command = ["ssh", "-T", *ssh_options(), host(), "python3 -c " + shlex.quote(worker)]
    destination = Path(str(args.of) + ".json")
    with args.f.open("rb") as audio:
        length = os.fstat(audio.fileno()).st_size
        if not length:
            raise ValueError("empty audio source")
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stage:
            staging = Path(stage.name)
            try:
                process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=stage)
                try:
                    header = {"bytes": length, "quiet": args.np, "suppress": args.sns,
                              "split": args.sow, "length": args.ml,
                              "no_flash": args.nfa, "dtw": args.dtw,
                              "max_context": args.mc, "full_json": args.ojf}
                    process.stdin.write((json.dumps(header) + "\n").encode("ascii"))
                    shutil.copyfileobj(audio, process.stdin)
                    process.stdin.flush()
                    # Closing this pipe while waiting tells the worker to cancel.
                    if process.wait():
                        raise RuntimeError("station transcription failed")
                finally:
                    process.stdin.close()
                    if process.poll() is None:
                        process.terminate()
                        process.wait()
                with staging.open() as received:
                    if not isinstance(json.load(received).get("transcription"), list):
                        raise ValueError("incomplete station result")
                os.replace(staging, destination)
            finally:
                staging.unlink(missing_ok=True)


def cancel(_signal, _frame):
    raise InterruptedError("transcription canceled")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, cancel)
    try:
        main()
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
