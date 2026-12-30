"""Private, crash-tolerant receipts and the shared worker cycle for opt-in accelerators."""

import contextlib
import fcntl
import json
import math
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import tempfile
import time
import uuid

ENGINES = ("vulkan", "vaapi")
PUBLIC = ("id", "engine", "workload", "state", "created", "updated", "waiting_at", "started", "returning_at", "finished", "input_bytes", "output_bytes", "waiting_reason")
ACTIVE = ("uploading", "waiting", "running", "returning")
TERMINAL = ("passed", "failed", "cancelled", "timeout", "interrupted")
RETENTION = 7 * 86400
TIMEOUT = 3600


def root():
    return Path(os.environ.get("DECK_RUNNER_HOME", Path.home() / ".local/share/deck-runner")) / "accelerators"


def process_identity(pid):
    """Linux PID plus start tick and boot identity prevents PID reuse confusion."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return [Path("/proc/sys/kernel/random/boot_id").read_text().strip(), stat[19]]
    except (OSError, IndexError):
        return None


def atomic_write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix="receipt-", delete=False) as f:
        staged = Path(f.name)
        try:
            f.write(json.dumps(value, separators=(",", ":"), allow_nan=False).encode())
            f.flush()
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def read_receipts(directory=None, now=None, limit=2000):
    directory = directory or root()
    now = time.time() if now is None else now
    try:
        paths = sorted(directory.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return []
    rows = []
    for path in paths[:limit]:
        try:
            if not re.fullmatch(r"[0-9a-f]{32}\.json", path.name) or path.stat().st_size > 4096:
                continue
            row = json.loads(path.read_text())
            if (row.get("id") != path.stem or row.get("engine") not in ENGINES or
                    row.get("state") not in ACTIVE + TERMINAL or type(row.get("created")) not in (int, float)):
                continue
            if row["state"] in ACTIVE and row.get("identity") is not None:
                if process_identity(row.get("pid")) != row["identity"]:
                    row = dict(row, state="interrupted", finished=row["updated"])
            if row.get("finished") is not None and row["finished"] < now - RETENTION:
                continue
            # Only a narrow schema leaves the station. No filenames, PIDs or payloads.
            if any(row.get(k) is not None and (type(row[k]) not in (int, float) or not math.isfinite(row[k]) or row[k] < 0)
                   for k in ("created", "updated", "waiting_at", "started", "returning_at", "finished", "input_bytes", "output_bytes")):
                continue
            if not isinstance(row.get("workload"), str) or not re.fullmatch(r"[a-z0-9_-]{1,40}", row["workload"]):
                continue
            public = {k: row.get(k) for k in PUBLIC}
            if public["waiting_reason"] not in (None, "engine", "shared_memory"):
                public["waiting_reason"] = None
            rows.append(public)
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return sorted(rows, key=lambda row: row["created"], reverse=True)


class Receipt:
    def __init__(self, engine, workload, input_bytes, directory=None):
        if engine not in ENGINES or not re.fullmatch(r"[a-z0-9_-]{1,40}", workload):
            raise ValueError("invalid accelerator workload")
        self.directory = directory or root()
        now = time.time()
        self.row = dict(id=uuid.uuid4().hex, engine=engine, workload=workload, state="uploading",
                        created=now, updated=now, started=None, finished=None,
                        input_bytes=input_bytes, output_bytes=None, pid=os.getpid(),
                        identity=process_identity(os.getpid()))
        self.path = self.directory / (self.row["id"] + ".json")
        self.write()

    def write(self):
        try:
            atomic_write(self.path, self.row)
        except OSError as error:
            # Observability must not interrupt the underlying workload.
            print(f"accelerator receipt unavailable: {error.__class__.__name__}", file=sys.stderr)

    def phase(self, state, *, output_bytes=None, waiting_reason=None):
        if state not in ACTIVE + TERMINAL:
            raise ValueError("unknown accelerator phase")
        now = time.time()
        old_state = self.row["state"]
        self.row.update(state=state, updated=now, waiting_reason=waiting_reason if state == "waiting" else None)
        if state in ("waiting", "returning") and old_state != state:
            self.row[state + "_at"] = now
        if state == "running" and self.row["started"] is None:
            self.row["started"] = now
        if state in TERMINAL:
            self.row["finished"] = now
        if output_bytes is not None:
            self.row["output_bytes"] = output_bytes
        self.write()

    def finish(self, error=None):
        if error is None:
            state = "passed"
        elif isinstance(error, TimeoutError):
            state = "timeout"
        elif isinstance(error, (InterruptedError, BrokenPipeError, KeyboardInterrupt)):
            state = "cancelled"
        else:
            state = "failed"
        self.phase(state)

    def prune(self):
        # Only delete old terminal receipts; never delete a live request.
        cutoff = time.time() - RETENTION
        for path in self.directory.glob("*.json"):
            try:
                if path.stat().st_mtime >= cutoff or not re.fullmatch(r"[0-9a-f]{32}\.json", path.name):
                    continue
                row = json.loads(path.read_text())
                if row.get("state") in TERMINAL and row.get("finished", cutoff) < cutoff:
                    path.unlink(missing_ok=True)
                elif row.get("state") in ACTIVE and row.get("identity") is not None and process_identity(row.get("pid")) != row["identity"]:
                    path.unlink(missing_ok=True)
            except (OSError, ValueError, TypeError):
                continue


def available_memory(path=Path("/proc/meminfo")):
    try:
        for line in path.read_text().splitlines():
            fields = line.split()
            if len(fields) == 3 and fields[0] == "MemAvailable:" and fields[2] == "kB":
                return int(fields[1]) * 1024
    except (OSError, ValueError):
        pass
    return None


def wait_for_headroom(receipt, check_lease, deadline, read=available_memory):
    """Do not launch another allocation with the shared APU memory exhausted.

    Floors are conservative admission checks, not GPU allocation estimates. A
    missing sensor is unknown; the existing engine lock remains the fallback.
    The CPU test scheduler keeps its own admission policy.
    """
    floor = (3 if receipt.row["engine"] == "vulkan" else 2) * 1024**3
    waiting = False
    while True:
        if time.monotonic() >= deadline:
            raise TimeoutError("accelerator memory admission timed out")
        available = read()
        if available is None or available >= floor:
            return
        if not waiting:
            receipt.phase("waiting", waiting_reason="shared_memory")
            waiting = True
        check_lease()


def receive(stream, path, length, deadline):
    """A client that goes silent mid-upload must not outlive the deadline."""
    with path.open("wb") as out:
        while length:
            left = deadline - time.monotonic()
            if left <= 0 or not select.select([stream], [], [], left)[0]:
                raise TimeoutError("accelerator upload timed out")
            block = stream.read(min(length, 1 << 20))
            if not block:
                raise EOFError("incomplete accelerator upload")
            out.write(block)
            length -= len(block)


def check_lease(stream, deadline):
    """The client keeps stdin open and silent for as long as it wants the result."""
    if time.monotonic() >= deadline:
        raise TimeoutError("station accelerator timed out")
    if select.select([stream], [], [], .2)[0]:
        if not os.read(stream.fileno(), 1):
            raise InterruptedError("accelerator client disconnected")
        raise ValueError("unexpected data after upload")


def run_exclusive(receipt, lock_path, command, stream, deadline):
    """Hold the engine only while the command runs, never while its result travels."""
    def lease():
        check_lease(stream, deadline)

    with lock_path.open("a+b") as lock:
        receipt.phase("waiting", waiting_reason="engine")
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                lease()
        wait_for_headroom(receipt, lease, deadline)
        receipt.phase("running")
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   start_new_session=True)
        try:
            # sshd can leave this worker running after its client exits; the lease ends it.
            while process.poll() is None:
                lease()
            if process.returncode:
                raise RuntimeError(f"{receipt.row['workload']} failed (exit {process.returncode})")
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


@contextlib.contextmanager
def track(engine, workload, input_bytes, directory=None):
    receipt = Receipt(engine, workload, input_bytes, directory)
    try:
        receipt.prune()
        yield receipt
    except BaseException as error:
        receipt.finish(error)
        raise
    else:
        receipt.finish()
