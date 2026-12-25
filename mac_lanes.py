#!/usr/bin/env python3
"""Cooperative admission for native jobs sharing the Mac with the Docker worker."""

import contextlib
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess as sp
import sys
import time
import uuid
from pathlib import Path

STATE = Path.home() / ".local/state/deck-runner"
# Sandboxed worktrees share /tmp, but cannot always write the user state dir.
ROOT = Path("/tmp") / f"deck-runner-lanes-{os.getuid()}"
BOARD = Path.home() / ".local/share/frentes-24dez"
SHIM = Path.home() / ".local/lib/deck-runner-lanes/bin"


def scope(path):
    path = str(path.resolve())
    projects = str(Path.home() / "projects") + "/"
    return path.startswith(
        tuple(
            projects + p + "/.claude/worktrees/"
            for p in ("beatgrid", "o_colmex", "forrozin_page")
        )
        + ("/private/tmp/beatgrid-", "/tmp/beatgrid-")
    )


def workspace(path):
    path = path.resolve()
    return next((d for d in [path, *path.parents] if (d / ".git").exists()), path)


def budget(cpus, load, free, docker, ceiling=3):
    limit = min(3, max(1, ceiling), max(1, (cpus - 2) // 2))
    if free is None or free < 20 or load >= 2 * cpus:
        return 1, "pressão alta ou dados incompletos"
    if free < 35 or load >= cpus:
        limit = min(limit, 2)
    if docker:
        limit = max(1, limit - 1)
    return limit, "Docker ativo" if docker else "carga e memória"


def capture(*args):
    return sp.check_output(args, text=True, stderr=sp.DEVNULL, timeout=2)


def legacy():
    # Read executable names, never arguments or environments. Only count
    # external BEAMs in front worktrees, excluding the Docker VM and shop.
    parents, beams = {}, []
    for line in capture("/bin/ps", "-axo", "pid=,ppid=,stat=,comm=").splitlines():
        fields = line.split(None, 3)
        if len(fields) != 4:
            continue
        pid, parent, status, name = fields
        parents[pid] = parent
        if name.split("/")[-1] == "beam.smp" and "T" not in status:
            beams.append(pid)
    if not beams:
        return []
    rows = capture("/usr/sbin/lsof", "-a", "-d", "cwd", "-Fpn", "-p", ",".join(beams))
    result = []
    for line in rows.splitlines():
        if line.startswith("p"):
            pid = line[1:]
        elif line.startswith("n") and scope(Path(line[1:])):
            chain = []
            while pid in parents and pid not in chain:
                chain.append(pid)
                pid = parents[pid]
            result.append(chain)
    return result


def sensors(root):
    # Called under the queue lock. Many waiters share one sample.
    cache = root / "sample"
    now = time.monotonic()
    try:
        sample = json.loads(cache.read_text())
        if 0 <= now - sample["time"] < 4:
            return sample
    except (OSError, ValueError, KeyError):
        pass
    free, beams = None, []
    if sys.platform == "darwin":
        try:
            beams = legacy()
            free = int(
                re.findall(r"(\d+)%", capture("/usr/bin/memory_pressure", "-Q"))[-1]
            )
        except (OSError, sp.SubprocessError, IndexError, ValueError):
            pass
    sample = {
        "time": now,
        "load": round(os.getloadavg()[0], 1),
        "free": free,
        "beams": beams,
    }
    cache.write_text(json.dumps(sample))
    return sample


def capacity(root, active):
    sample = sensors(root)
    docker = (STATE / "worker/current/state.json").exists()
    try:
        ceiling = int((BOARD / "guarda.max").read_text())
    except (ValueError, OSError):
        ceiling = 3
    limit, reason = budget(
        os.cpu_count() or 1, sample["load"], sample["free"], docker, ceiling
    )
    owners = {p.name.split(".")[1] for p in active}
    external = sum(owners.isdisjoint(chain) for chain in sample["beams"])
    return {
        "limit": limit,
        "reason": reason,
        "external": external,
        "docker": docker,
        "free": sample["free"],
        "load": sample["load"],
    }


@contextlib.contextmanager
def mutex(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    meta = root.lstat()
    if (
        not stat.S_ISDIR(meta.st_mode)
        or meta.st_uid != os.getuid()
        or meta.st_mode & 0o077
    ):
        raise PermissionError("diretório da fila precisa ser privado")
    with (root / "lock").open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def snapshot(root):
    active, waiting = [], []
    for ticket in sorted(root.glob("*.job")):
        with ticket.open("r") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                (active if ticket.name.endswith(".run.job") else waiting).append(ticket)
            else:
                # Only an abandoned ticket can be locked. No PID/age heuristics.
                ticket.unlink()
    return active, waiting


def next_up(active, waiting):
    busy = {p.name.split(".")[2] for p in active}
    return next((p for p in waiting if p.name.split(".")[2] not in busy), None)


def admissible(active, waiting, ticket, info, elapsed):
    if next_up(active, waiting) != ticket or len(active) >= info["limit"]:
        return False
    # An unrelated server may live for days. External BEAMs reduce capacity
    # but cannot starve the first managed slot forever.
    return len(active) + info["external"] < info["limit"] or (
        not active and elapsed >= 30
    )


@contextlib.contextmanager
def lane(work, root=ROOT, kind="front"):
    start = time.monotonic()
    key = hashlib.sha256(os.fsencode(workspace(work))).hexdigest()[:24]
    with mutex(root):
        ticket = (
            root
            / f"{time.monotonic_ns():020}.{os.getpid()}.{key}.{kind}.{uuid.uuid4().hex}.wait.job"
        )
        lease = ticket.open("x")
        fcntl.flock(lease, fcntl.LOCK_EX)
    with lease:
        warned = False
        try:
            while True:
                with mutex(root):
                    active, waiting = snapshot(root)
                    info = capacity(root, active)
                    if admissible(
                        active, waiting, ticket, info, time.monotonic() - start
                    ):
                        ticket = ticket.rename(
                            ticket.with_name(
                                ticket.name.replace(".wait.job", ".run.job")
                            )
                        )
                        break
                if not warned:
                    print(
                        "Aguardando vaga no Mac · frente status",
                        file=sys.stderr,
                        flush=True,
                    )
                    warned = True
                time.sleep(1)
            yield lease.fileno()
        finally:
            with mutex(root):
                ticket.unlink(missing_ok=True)


def status(root=ROOT):
    with mutex(root):
        active, waiting = snapshot(root)
        info = capacity(root, active)
        info.update(
            running=len(active),
            waiting=len(waiting),
            trains=sum(".train." in p.name for p in active),
            trains_waiting=sum(".train." in p.name for p in waiting),
        )
        return info


TASKS = {
    "compile",
    "coveralls",
    "test",
    "lint",
    "credo",
    "do",
    "dialyzer",
    "check",
    "sobelow",
    "precommit",
    "format",
    "deps.compile",
}


def main(args):
    if args in (["status"], ["status", "--json"]):
        s = status()
        print(
            json.dumps(s)
            if "--json" in args
            else "Mac · {running} em execução + {external} BEAM externos / teto {limit} · {waiting} na fila · trens {trains} ativos, {trains_waiting} esperando · carga {load} · memória livre {free}% · Docker {docker} · {reason}".format(
                **s
            )
        )
        return
    shim = args[:1] == ["--mix"]
    if (
        not args
        or args[0] not in ("--", "--test", "--mix")
        or (not shim and len(args) < 2)
    ):
        raise SystemExit("frente status [--json] | frente [--test | --] COMANDO ...")
    cmd = (["mix"] if shim else []) + args[1:]
    path = os.pathsep.join(
        p for p in os.environ["PATH"].split(os.pathsep) if p != str(SHIM)
    )
    if shim and (not scope(Path.cwd()) or not args[1:] or args[1] not in TASKS):
        os.execvpe("mix", cmd, dict(os.environ, PATH=path))
    env = (
        dict(os.environ, PATH=path)
        if shim
        else {"HOME": str(Path.home()), "PATH": path, "LANG": "en_US.UTF-8"}
    )
    if args[0] == "--test":
        env["MIX_ENV"] = "test"
    if not re.search(
        r"(?:^|\s)\+S", env.get("ERL_FLAGS", "") + " " + env.get("ERL_AFLAGS", "")
    ):
        env["ERL_FLAGS"] = (env.get("ERL_FLAGS", "") + " +S 2:2").strip()
    with lane(Path.cwd()) as fd:
        with contextlib.suppress(PermissionError):  # restricted shells
            os.nice(5)
        os.set_inheritable(fd, True)
        os.execvpe(cmd[0], cmd, env)


if __name__ == "__main__":
    main(sys.argv[1:])
