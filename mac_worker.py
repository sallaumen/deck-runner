#!/usr/bin/env python3
"""Opt-in single-slot worker. The Mac initiates every connection."""
import argparse
import base64
import concurrent.futures
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time

from profiles import MIB, DEFAULT_MIB, check_command, validate_project
from settings import ssh_options

ROOT = Path.home() / ".local/state/deck-runner/worker"
SRC = Path(__file__).resolve().parent
REMOTE = ".local/share/deck-runner/app/server.py"
CHUNK = 384 * 1024
MAX_LOG = 50 * MIB


def save(path, value):
    scratch = path.with_suffix(".new")
    with scratch.open("w") as f:
        json.dump(value, f)
        f.flush()
        os.fsync(f.fileno())
    scratch.replace(path)


def docker(*args, timeout=15):
    return subprocess.check_output(["docker", *args], timeout=timeout,
                                   stderr=subprocess.PIPE).decode().strip()


def blocked(code, reason):
    return dict(projects=[], free_mib=0, reason=reason, code=code)


def capabilities(config):
    if (ROOT / "paused").exists():
        return blocked("paused", "Participação pausada no Mac")
    if shutil.disk_usage(ROOT).free < 8 * 1024 * MIB:
        return blocked("disk", "Pouco espaço no Mac")
    if sys.platform == "darwin":
        try:
            report = subprocess.check_output(["/usr/bin/memory_pressure", "-Q"], timeout=4).decode()
            free = re.search(r"(\d+)%", report)
            if not free or int(free[1]) < 15:
                return blocked("memory", "Pressão de memória no Mac")
        except (OSError, subprocess.SubprocessError):
            return blocked("metrics", "Memória do Mac sem leitura")
    try:
        # Docker Desktop can take longer than six seconds to enumerate its plugins.
        total = int(docker("info", "--format", "{{.MemTotal}}", timeout=15)) // MIB
        images = set(docker("image", "ls", "--no-trunc", "--format", "{{.ID}}").splitlines())
        allowed = [name for name, item in config["projects"].items() if item["image"] in images]
        if not allowed:
            return blocked("images", "Sem imagem aprovada no Mac")
        used = docker("stats", "--no-stream", "--format", "{{.MemUsage}}", timeout=10)
        units = {"B": 1 / MIB, "KiB": 1 / 1024, "MiB": 1, "GiB": 1024, "TiB": 1024**2}
        for line in used.splitlines():
            size = re.fullmatch(r"([0-9.]+)([KMGT]?i?B)", line.partition(" ")[0])
            if not size or size[2] not in units:
                raise ValueError("Unknown memory unit")
            total -= float(size[1]) * units[size[2]]
        return dict(projects=allowed, free_mib=max(0, int(total)-384), reason="", code="ready")
    except FileNotFoundError:
        return blocked("docker_missing", "Docker não instalado")
    except ValueError:
        return blocked("metrics", "Medição do Docker inválida")
    except (OSError, subprocess.SubprocessError):
        try:
            docker("version", "--format", "{{.Server.Version}}", timeout=4)
        except subprocess.TimeoutExpired:
            return blocked("slow", "Docker demorou para responder")
        except (OSError, subprocess.SubprocessError):
            return blocked("docker_down", "Docker indisponível")
        return blocked("metrics", "Docker ligado, recursos sem leitura")


def report_health(caps, connected):
    # No credentials, project names, job ids or command output in the widget.
    try:
        save(ROOT / "health.json", dict(updated=time.time(), code=caps["code"],
             free_mib=caps["free_mib"], projects=len(caps["projects"]), connected=connected))
    except OSError:
        pass  # A presentation failure must never interrupt an execution.


class Channel:
    def __init__(self, config):
        self.config = config
        self.process = None

    def close(self):
        if self.process:
            self.process.kill()
            self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
            self.process = None

    def __call__(self, op, **fields):
        connecting = not self.process
        if connecting:
            self.process = subprocess.Popen(
                ["ssh", *ssh_options(), self.config["host"], "python3", REMOTE, "mac"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        payload = dict(fields, op=op, version=1, owner=self.config["owner"],
                       instance=self.config["instance"])
        signal.alarm(25 if connecting else 12)
        try:
            print(json.dumps(payload), file=self.process.stdin, flush=True)
            limit = 4 * 600000 if op == "fetch" else 600000
            reply = json.loads(self.process.stdout.readline(limit))
            if "error" in reply:
                raise OSError(reply["error"])
            return reply
        except (OSError, ValueError) as exc:
            self.close()
            if isinstance(exc, ValueError):
                raise OSError("SSH response interrupted") from exc
            raise
        finally:
            signal.alarm(0)


def validate(config, offer):
    meta, project = offer["meta"], offer["project"]
    validate_project(project)
    name = project["name"]
    allowed = config["projects"].get(name)
    if not allowed or project != allowed["project"] or name != meta["project"]:
        raise ValueError("Project registration changed")
    if project["profile"] not in ("python", "mix"):
        raise ValueError("Unsupported runtime")
    check_command(project["profile"], meta["command"])
    if not re.fullmatch("[0-9a-f]{12}", offer["job"]) or not re.fullmatch("[0-9a-f]{48}", offer["token"]):
        raise ValueError("Invalid identifier")
    if not all(re.fullmatch("[0-9a-f]{40}", meta[k]) for k in ("tree", "snapshot_commit")):
        raise ValueError("Invalid Git identity")
    if meta.get("budget_mib", DEFAULT_MIB) not in (1280, 2560, 5120) or not 30 <= meta["timeout"] <= 7200:
        raise ValueError("Invalid limits")
    return allowed


def verify_bundle(bundle, meta):
    # A bare repository verifies identity and the cache key without extracting
    # submitted files onto the Mac. Only the container checks out the tree.
    repo = bundle.parent / "check.git"
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args],
                                       timeout=60, stderr=subprocess.PIPE).decode().strip()
    repo.mkdir()
    git("init", "--bare", "-q")
    git("fetch", "-q", str(bundle), "HEAD")
    if git("rev-parse", "FETCH_HEAD") != meta["snapshot_commit"] or git(
            "rev-parse", "FETCH_HEAD^{tree}") != meta["tree"]:
        raise ValueError("Git identity mismatch")
    lock = git("ls-tree", "FETCH_HEAD", "--", "mix.lock")
    return lock.split()[2][:16] if lock else "unlocked"


def prepare(config, contact, offer):
    allowed = validate(config, offer)
    meta, project, token = offer["meta"], offer["project"], offer["token"]
    image = allowed["image"]
    budget = meta.get("budget_mib", DEFAULT_MIB)
    folder = ROOT / "current"
    bundle = folder / "input.bundle"
    digest = hashlib.sha256()
    with bundle.open("wb") as output:
        while True:
            # A fetch only reads immutable bytes. Repeat once at the same offset.
            try:
                reply = contact("fetch", token=token, offset=output.tell(), bulk=True)
            except OSError:
                reply = contact("fetch", token=token, offset=output.tell(), bulk=True)
            if reply.get("stale"):
                raise ValueError("Expired")
            chunk = base64.b64decode(reply["chunk"], validate=True)
            if not chunk:
                break
            if output.tell()+len(chunk) > 1024*MIB:
                raise ValueError("Oversized snapshot")
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != meta["bundle_sha256"]:
        raise ValueError("Bundle digest mismatch")
    lock = verify_bundle(bundle, meta)
    cap = capabilities(config)
    if meta["project"] not in cap["projects"] or budget > cap["free_mib"]:
        raise ValueError("Capacity changed")
    # Read the Docker VM itself right before accepting. Container statistics
    # alone do not include the kernel, build services or other VM processes.
    available = docker("run", "--pull=never", "--rm", "--network=none", "--read-only",
                       "--user=1000", "--entrypoint=/bin/sh", image, "-c",
                       "awk '/^MemAvailable:/{print $2}' /proc/meminfo; "
                       "df -Pk /tmp | awk 'END{print $4}'; "
                       "awk '/^some /{print $3}' /proc/pressure/cpu").split()
    if (int(available[0]) < (budget+256)*1024 or int(available[1]) < 4*1024*1024 or
            (len(available)>2 and float(available[2].split("=")[1]) >= 25)):
        raise ValueError("Docker VM under pressure")
    profile = project["profile"]
    name = "dr-mac-" + token[:24]
    env = dict(DECK_TREE=meta["tree"], DECK_COMMIT=meta["snapshot_commit"],
               DECK_PROFILE=profile, DECK_DB_USER=project["db_user"],
               DECK_DB_PORT=project["port"], ERL_FLAGS="+S 2:2", TEST_MAX_CASES=2)
    if not project.get("no_test_partition"):
        env["MIX_TEST_PARTITION"] = "_deck_mac" if profile == "mix" else "_deck_" + offer["job"]
    mounts = []
    if profile == "mix":
        volume = f"dr-cache-{project['name']}-{image[7:23]}"
        for part in ("deps", "_build"):
            mounts.extend(["--volume", f"{volume}-{lock}-{part}:/work/{part}"])
    docker("create", "--name", name, "--label", "local.deck-runner.mac=true",
           "--pull=never", "--cpus=2", "--memory="+str(budget)+"m", "--memory-swap="+str(budget)+"m",
           "--pids-limit=1024", "--security-opt=no-new-privileges", "--log-driver=json-file",
           "--log-opt=max-size=55m", "--log-opt=max-file=2", *mounts,
           *[f"--env={k}={v}" for k, v in env.items()],
           "--entrypoint=/usr/bin/timeout", image, "-k", "5", str(meta["timeout"]),
           "/bin/sh", "/mac-job", *meta["command"])
    docker("cp", str(bundle), name+":/tmp/input.bundle", timeout=90)
    docker("cp", str(SRC / "run-project.sh"), name+":/deck-test")
    docker("cp", str(SRC / "mac-job.sh"), name+":/mac-job")
    return dict(token=token, name=name, digest=digest.hexdigest(), image=image,
                job=offer["job"], project=meta["project"],
                arch=allowed["arch"], timeout=meta["timeout"], phase="ready")


def inspect(name):
    return json.loads(docker("inspect", "--format", "{{json .State}}", name))


def discard(folder, name):
    if name:
        names = docker("ps", "-a", "--filter", "label=local.deck-runner.mac=true",
                       "--format", "{{.Names}}").splitlines()
        if name in names:
            docker("rm", "-f", "-v", name)
    shutil.rmtree(folder)


def record_start(current):
    """Best-effort local feed for the Mac widget, independent of job recovery."""
    path = ROOT / "recent-starts.json"
    if "job" not in current or "project" not in current:  # pre-upgrade state
        return
    try:
        history = json.loads(path.read_text())
    except (OSError, ValueError):
        history = []
    if not isinstance(history, list):
        history = []
    entries = []
    for row in history[-32:]:
        if (isinstance(row, dict) and isinstance(row.get("job"), str)
                and isinstance(row.get("project"), str) and type(row.get("started")) is int
                and re.fullmatch("[0-9a-f]{12}", row["job"])
                and re.fullmatch("[a-z0-9][a-z0-9._-]{0,63}", row["project"])):
            if row["job"] == current["job"]:
                return
            entries.append(dict(job=row["job"], project=row["project"], started=row["started"]))
    entries.append(dict(job=current["job"], project=current["project"], started=int(time.time())))
    try:
        save(path, entries[-32:])
    except OSError:
        print("Could not update the local task feed", file=sys.stderr, flush=True)


def run(contact, current):
    """The start intent is durable before docker start. Never restart an exited job."""
    token, name = current["token"], current["name"]
    folder = ROOT / "current"
    record = folder / "state.json"
    if current["phase"] == "ready":
        reply = contact("start", token=token, digest=current["digest"],
                        image=current["image"], arch=current["arch"])
        if reply.get("stale"):
            return
        current.update(phase="started", deadline=time.time()+current["timeout"])
        save(record, current)
        if not any(reply.get(k) for k in ("timeout", "cancel", "disk_limit")):
            docker("start", name, timeout=30)
            record_start(current)
    output = folder / "log"
    if name not in docker("ps", "-a", "--filter", "label=local.deck-runner.mac=true",
                          "--format", "{{.Names}}").splitlines():
        reply = contact("sync", token=token)
        if not reply.get("stale"):
            contact("finish", token=token, state="interrupted", code=None, offset=reply["offset"],
                    error="Container ausente após reconexão")
        return
    with output.open("wb") as log, subprocess.Popen(
            ["docker", "logs", "--follow", name], stdout=log, stderr=subprocess.STDOUT) as tail:
        try:
            drain(contact, current, tail, output)
        finally:
            if tail.poll() is None:
                tail.kill()


def drain(contact, current, tail, output):
    token, name = current["token"], current["name"]
    reason = current.get("reason", "")
    last_report = float("-inf")
    while True:
        state = inspect(name)
        if not reason:
            if time.time() >= current["deadline"]:
                reason = "timeout"
            elif output.stat().st_size > MAX_LOG:
                reason = "output_limit"
            elif shutil.disk_usage(ROOT).free < 4*1024*MIB:
                reason = "disk_limit"
        if reason and state["Running"]:
            current["reason"] = reason
            save(output.parent / "state.json", current)
            docker("kill", name)
            continue
        try:
            reply = contact("sync", token=token)
            if time.monotonic() - last_report >= 10:
                report_health(blocked("busy", ""), True)
                last_report = time.monotonic()
            if reply.get("stale"):
                return
            if reply.get("cancel"):
                reason = "cancelled"
            elif reply.get("disk_limit"):
                reason = "disk_limit"
            elif reply.get("timeout"):
                reason = "timeout"
            if state["Running"] and reason:
                continue
            offset = reply["offset"]
            if not reply.get("disk_limit"):
                with output.open("rb") as src:
                    src.seek(offset)
                    chunk = src.read(min(CHUNK, MAX_LOG-offset))
                if chunk:
                    contact("log", token=token, offset=offset, chunk=base64.b64encode(chunk).decode())
                    continue
            if not state["Running"] and tail.poll() is not None:
                if not reply.get("disk_limit") and offset < min(output.stat().st_size, MAX_LOG):
                    continue
                if output.stat().st_size < offset:
                    reason = reason or "interrupted"
                code = state["ExitCode"]
                if state["Status"] != "exited" or tail.returncode or state.get("Error"):
                    reason = reason or "interrupted"
                if code == 124:
                    reason = reason or "timeout"
                outcome = reason or ("passed" if code == 0 else "failed")
                peak = 0
                try:
                    path = output.parent / "peak"
                    docker("cp", name+":/run/deck-peak", str(path))
                    if path.is_file() and not path.is_symlink() and path.stat().st_size < 30:
                        peak = int(path.read_text())
                except (OSError, ValueError, subprocess.SubprocessError):
                    pass
                ack = contact("finish", token=token, state=outcome, code=code, offset=offset, peak=peak,
                              error=state.get("Error", "") or reason)
                if ack.get("done") or ack.get("stale"):
                    return
        except (OSError, ValueError):
            time.sleep(2)
        time.sleep(1)


def work(config, contact, probes):
    folder = ROOT / "current"
    record = folder / "state.json"
    last, was_paused = float("-inf"), False
    caps = blocked("checking", "Conferindo o Mac")
    pending = None
    refresh = ROOT / "recheck"
    while True:
        try:
            if record.exists():
                current = json.loads(record.read_text())
                if current["phase"] == "preparing":
                    contact("reject", token=current["token"])
                else:
                    run(contact, current)
                discard(folder, current["name"])
                last = float("-inf")
                caps = blocked("checking", "Conferindo o Mac")
                pending = None
                continue
            paused = (ROOT / "paused").exists()
            # Keep the five-second SSH heartbeat even during a slow Docker probe.
            if pending is not None and pending.done():
                finished, pending = pending, None
                caps = finished.result()
                last = time.monotonic()
            interval = 30 if caps["code"] == "ready" else 10
            if pending is None and (time.monotonic()-last >= interval or paused != was_paused or refresh.exists()):
                refresh.unlink(missing_ok=True)
                pending = probes.submit(capabilities, config)
                was_paused = paused
            if paused:
                caps = blocked("paused", "Participação pausada no Mac")
            if time.monotonic()-last > 45 and pending and not paused:
                caps = blocked("checking", "Conferindo o Mac")
            try:
                offer = contact("poll", assist=(ROOT / "auto").is_file() and not paused, **caps)
            except (OSError, ValueError):
                report_health(caps, False)
                raise
            report_health(caps, not offer.get("busy"))
            if not offer.get("job"):
                time.sleep(5)
                continue
            try:
                validate(config, offer)
            except ValueError:
                contact("reject", token=offer["token"])
                continue
            folder.mkdir(exist_ok=True)
            save(record, dict(phase="preparing", token=offer["token"], name="dr-mac-"+offer["token"][:24]))
            prepared = prepare(config, contact, offer)
            if (ROOT / "paused").exists() or (offer.get("assist") and not (ROOT / "auto").is_file()):
                contact("reject", token=offer["token"])
                discard(folder, prepared["name"])
                continue
            save(record, prepared)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
            print(type(exc).__name__, str(exc)[:160] if not isinstance(exc, subprocess.SubprocessError)
                  else "Docker unavailable", file=sys.stderr, flush=True)
            time.sleep(4)


def timed_out(*args):
    raise TimeoutError("SSH timeout")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["serve", "pause", "resume", "status", "auto", "manual"])
    args = parser.parse_args()
    config = json.loads((ROOT / "config.json").read_text())
    os.environ.pop("DOCKER_HOST", None)
    os.environ["DOCKER_CONTEXT"] = config["context"]
    if args.action == "pause":
        (ROOT / "paused").touch()
    elif args.action == "resume":
        (ROOT / "paused").unlink(missing_ok=True)
    elif args.action == "auto":
        (ROOT / "auto").touch()
    elif args.action == "manual":
        (ROOT / "auto").unlink(missing_ok=True)
    elif args.action == "status":
        print(json.dumps(dict(capabilities(config), assist=(ROOT / "auto").is_file())))
    else:
        signal.signal(signal.SIGALRM, timed_out)
        with (ROOT / "lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            channel = Channel(config)
            try:
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as probes:
                    work(config, channel, probes)
            finally:
                channel.close()


if __name__ == "__main__":
    main()
