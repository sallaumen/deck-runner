#!/usr/bin/env python3
"""Multi-project test executor. SSH is the submission boundary."""

from collections import Counter
import activity
import accelerator
import accelerator_activity
import hardware_history
import live
import storage
import telemetry
import scheduler
import relay
import argparse
import contextlib
from datetime import datetime, timezone
import fcntl
import gzip
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import signal
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import threading
import time
import traceback
import urllib.parse
import uuid

from telemetry import cpu_ticks
from settings import PORT
from profiles import (
    DEFAULT_MIB,
    DESKTOP_MIB,
    FALLBACK_POOL_MIB,
    GLOBAL_LIMIT,
    MIB,
    POOL_MIB,
    POOL_CPUS,
    PROJECT_LIMIT,
    check_command,
    MIX_GATE_COMMANDS,
    runtime_profile,
    validate_project,
)

REPO_LOCK = threading.Lock()
CACHE_LOCK = threading.Lock()
ROOT = Path(
    os.environ.get("DECK_RUNNER_HOME", str(Path.home() / ".local/share/deck-runner"))
)
GIB = storage.GIB
IMAGE = "localhost/deck-runner:mix"
TOKEN = secrets.token_urlsafe(32)
MAX_SLOTS = 32
STOP_GRACE = 30  # Seconds podman gets to stop a job container.
REMOTE_PLAY_PORT = 27036
CGROUP_ROOT = Path("/sys/fs/cgroup")
DECK_SLICE = (
    CGROUP_ROOT / "user.slice" / f"user-{os.getuid()}.slice"
    / f"user@{os.getuid()}.service" / "decktests.slice"
)


def slot_limits(c):
    row = c.execute("SELECT value FROM settings WHERE key='slots'").fetchone()
    return tuple(json.loads(row[0])) if row else (GLOBAL_LIMIT, PROJECT_LIMIT)


def change_limits(form):
    def number(key):
        values = form.get(key, [])
        if len(values) != 1 or not re.fullmatch(r"[1-9][0-9]?", values[0]):
            raise ValueError("Informe dois limites inteiros.")
        return int(values[0])

    new = (number("slots"), number("project_slots"))
    previous = (number("previous_slots"), number("previous_project_slots"))
    if not 1 <= new[1] <= new[0] <= MAX_SLOTS:
        raise ValueError(f"Use de 1 a {MAX_SLOTS} vagas. O limite por projeto precisa caber no total.")
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        current = slot_limits(c)
        if current != previous and new != current:
            return False, current
        c.execute("INSERT OR REPLACE INTO settings VALUES ('slots',?)", (json.dumps(new),))
    return True, new


def kernel_pool_budget():
    """Finite ancestor cgroup ceiling, less executor overhead; unknown is None."""
    limits = []
    path = DECK_SLICE
    try:
        while path != CGROUP_ROOT:
            limit = (path / "memory.max").read_text().strip()
            if limit != "max":
                limits.append(max(0, int(limit) // MIB - 512))
            path = path.parent
    except (OSError, ValueError):
        return None
    return min(limits) if limits else None


def kernel_headroom():
    """Remaining bytes in every finite ancestor, including sibling usage."""
    remaining = []
    path = DECK_SLICE
    try:
        while path != CGROUP_ROOT:
            limit = (path / "memory.max").read_text().strip()
            if limit != "max":
                current = int((path / "memory.current").read_text())
                remaining.append(max(0, int(limit) - current - 512 * MIB))
            path = path.parent
    except (OSError, ValueError):
        return None
    return min(remaining) if remaining else None


def cpu_pool_limit():
    """Report the effective finite quota, including any ancestor ceiling."""
    limits = []
    path = DECK_SLICE
    try:
        while path != CGROUP_ROOT:
            quota, period = (path / "cpu.max").read_text().split()
            if quota != "max":
                cores = int(quota) / int(period)
                if cores <= 0:
                    return None
                limits.append(cores)
            path = path.parent
    except (OSError, ValueError, ZeroDivisionError):
        return None
    return min(limits) if limits else None


def pool_budget(kernel):
    """Changing the number of slots must not change the shared RAM budget."""
    return FALLBACK_POOL_MIB if kernel is None else min(POOL_MIB, kernel)


def db():
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    c = sqlite3.connect(ROOT / "queue.sqlite", timeout=30)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)")
    c.execute("""CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, meta TEXT NOT NULL, state TEXT NOT NULL,
      created REAL NOT NULL, started REAL, finished REAL, exit_code INTEGER,
      cancel INTEGER DEFAULT 0, memory INTEGER DEFAULT 0, peak INTEGER DEFAULT 0,
      error TEXT DEFAULT '')""")
    c.execute(
        "CREATE TABLE IF NOT EXISTS projects (name TEXT PRIMARY KEY, common TEXT NOT NULL UNIQUE, config TEXT NOT NULL)"
    )
    c.execute("""CREATE INDEX IF NOT EXISTS jobs_project_result
                 ON jobs(json_extract(meta,'$.project'), finished DESC, id DESC)
                 WHERE finished IS NOT NULL""")
    c.execute("CREATE INDEX IF NOT EXISTS jobs_unfinished ON jobs(id) WHERE finished IS NULL")
    c.execute("CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created)")
    c.execute("CREATE INDEX IF NOT EXISTS jobs_finished ON jobs(finished) WHERE finished IS NOT NULL")
    c.execute("CREATE INDEX IF NOT EXISTS jobs_running_start ON jobs(started) WHERE state='running'")
    return c


def registered_projects(connection):
    return connection.execute("""
        SELECT name, config, rowid - 1 AS color FROM projects
        WHERE coalesce(json_extract(config, '$.enabled'), 1) = 1 ORDER BY name
    """)


def projects():
    with contextlib.closing(db()) as c:
        return {row["name"]: json.loads(row["config"]) for row in registered_projects(c)}


def register(p):
    change = p.pop("update", False)
    validate_project(p)
    if "image" in p:
        run(["podman", "image", "exists", p["image"]])
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT config FROM projects WHERE common=? OR name=?",
            (p["common"], p["name"]),
        ).fetchone()
        if row:
            previous = json.loads(row[0])
            was_enabled = previous.pop("enabled", True)
            if previous == p and was_enabled:
                return p
            if previous != p and not change:
                raise ValueError(
                    "Different settings already registered. Use add --update to change them."
                )
            if previous["common"] != p["common"] or previous["name"] != p["name"]:
                raise ValueError("Project identity belongs to another registration")
            require_idle_project(c, p["name"])
            c.execute(
                "UPDATE projects SET config=? WHERE name=?", (json.dumps(p), p["name"])
            )
            return p
        c.execute(
            "INSERT INTO projects VALUES (?,?,?)",
            (p["name"], p["common"], json.dumps(p)),
        )
    return p


def require_idle_project(c, name):
    busy = c.execute(
        "SELECT 1 FROM jobs WHERE state IN ('running','queued') AND json_extract(meta,'$.project')=?",
        (name,),
    ).fetchone()
    if busy:
        raise ValueError("Aguarde o término das tarefas deste projeto.")


def remove_project(name):
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        require_idle_project(c, name)
        changed = c.execute(
            "UPDATE projects SET config=json_set(config,'$.enabled',0) WHERE name=?",
            (name,),
        )
        if not changed.rowcount:
            raise ValueError("Unknown project")
    return {"name": name, "enabled": False}


def setting(key, value=None):
    with contextlib.closing(db()) as c, c:
        if value is not None:
            c.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, str(value)))
        row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row[0] if row else ""


def update(job, **values):
    with contextlib.closing(db()) as c, c:
        c.execute(
            "UPDATE jobs SET " + ",".join(k + "=?" for k in values) + " WHERE id=?",
            (*values.values(), job),
        )


def worker_alive(c):
    row = c.execute("SELECT value FROM settings WHERE key='heartbeat'").fetchone()
    return row is not None and 0 <= time.time() - float(row[0]) < 15


def jobrow(job):
    if not re.fullmatch("[a-f0-9]{12}", job):
        raise ValueError("Invalid task ID")
    with contextlib.closing(db()) as c:
        row = c.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone()
    if row is None:
        raise ValueError("Task not found")
    return dict(row)


def available_memory():
    return accelerator.available_memory() or 0


_cpu = None  # busy ticks, total ticks, percentage and time of the last reading
_cpu_lock = threading.Lock()


def cpu_usage():
    """Busy share of all cores, in percent, between two readings of /proc/stat."""
    global _cpu
    try:
        with _cpu_lock:
            if _cpu is None:
                # A one-shot `status` has no earlier reading to compare with.
                _cpu = (*cpu_ticks(), None, float("-inf"))
                time.sleep(0.25)
            busy, total, percent, read = _cpu
            # Panels polling together share one reading; shorter windows are noise.
            if time.monotonic() - read >= 1:
                now_busy, now_total = cpu_ticks()
                if now_total > total:
                    percent = round(100 * (now_busy - busy) / (now_total - total))
                _cpu = (now_busy, now_total, percent, time.monotonic())
            return percent
    except (OSError, ValueError, IndexError):
        return None  # No /proc/stat outside Linux.


def gate(available=None):
    if setting("paused") == "1":
        return "Pausado: tarefas novas aguardam na fila."
    if shutil.disk_usage(ROOT).free < storage.ADMIT_AT:
        return "Espaço baixo. Novos testes exigem 15 GiB livres, com 10 GiB reservados para o Deck."
    if setting("cpu_guard") == "1":
        return "CPU saturada. Aguardando alívio ou envio manual ao Mac."
    if available is None:
        available = available_memory()
    if available < (DEFAULT_MIB + DESKTOP_MIB) * MIB:
        return "Aguardando memória livre no Deck."
    return ""


def pending_bytes(active):
    return sum(max(0, scheduler.budget_mib(m) * MIB - used) for m, used in active)


def admission_plan(c, active, queue, slots, project_slots, gaming=False):
    """One decision for claim and status. Keep FIFO within each project."""
    kernel = kernel_pool_budget()
    pool = pool_budget(kernel)
    hard_pool = pool if kernel is None else min(POOL_MIB, kernel)
    if gaming:
        # Restrict new admissions, never lower memory.max underneath running tests.
        slots = max(1, slots // 2)
        half_ram = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") // (2 * MIB)
        hard_pool = min(hard_pool, half_ram)
        pool = min(pool, hard_pool)
    available = available_memory()
    caps = sum(scheduler.budget_mib(m) for m, _ in active)
    reserved = sum(scheduler.reservation_mib(m, used) for m, used in active)
    unused = pending_bytes(active)
    host = available - DESKTOP_MIB * MIB - unused
    headroom = kernel_headroom()
    physical = (hard_pool - caps) * MIB
    if headroom is not None:
        physical = min(physical, headroom - unused)
    nominal = min((pool - caps) * MIB, physical, host)
    sample = scheduler.pressure()
    sensors = kernel is not None and headroom is not None and not gaming
    elastic = sensors and scheduler.permits_elastic(sample)
    # Discount only the unused part of proven active budgets. Keep the new
    # job at full price, and check every kernel ceiling against the full caps.
    discount = min(caps - reserved, scheduler.MAX_HOST_DISCOUNT_MIB)
    extra = min(physical, host + discount * MIB)
    capacity = max(nominal, extra) if elastic else nominal
    metrics = dict(game_mode=gaming, effective_slots=slots,
                   nominal_pool_mib=pool, hard_pool_mib=hard_pool,
                   hard_reserved_mib=caps, estimated_reserved_mib=reserved,
                   pending_mib=unused // MIB, available_bytes=available,
                   host_discount_mib=discount if elastic else 0,
                   admission_mib=max(0, capacity // MIB),
                   pressure=sample, elastic_allowed=elastic,
                   elastic_capacity_mib=max(0, extra // MIB) if elastic else None)
    if not queue:
        return None, "", metrics
    if len(active) >= slots:
        return None, f"Limite do Deck atingido ({len(active)} em execução, limite de {slots}).", metrics
    counts = Counter(m["project"] for m, _ in active)
    seen = set()
    waiting = []
    for job, meta in sorted(queue, key=lambda item: counts[item[1]["project"]]):
        name = meta["project"]
        if name in seen:
            continue
        seen.add(name)
        if counts[name] >= project_slots:
            continue
        estimate = scheduler.estimate(c, meta)
        budget = scheduler.budget_mib(meta) * MIB
        if budget <= nominal or (elastic and budget <= extra and reserved + estimate <= pool):
            return (job, dict(meta, reservation_mib=estimate)), "", metrics
        waiting.append((budget, estimate))
    if not waiting:
        return None, f"Os projetos na fila atingiram o limite de {project_slots} por projeto.", metrics
    need = min(budget for budget, _ in waiting) // MIB
    metrics["waiting_mib"] = need
    metrics["memory_bound"] = ("host" if host + metrics["host_discount_mib"] * MIB < physical
                               else "pool" if physical == (hard_pool - caps) * MIB else "cgroup")
    reason = (f"Aguardando memória para a próxima tarefa. Cabem {metrics['admission_mib']} MiB"
              f" e a menor tarefa elegível pede {need} MiB.")
    if sensors and not elastic and any(b <= extra and reserved + e <= pool for b, e in waiting):
        reason += " Margem elástica indisponível por pressão do sistema ou falta de telemetria."
    return None, reason, metrics


def tail_log(path, size, *, whole_lines=False):
    try:
        with path.open("rb") as source:
            start = max(0, os.fstat(source.fileno()).st_size - size)
            source.seek(start)
            if start and whole_lines:
                source.seek(start - 1)
                if source.read(1) != b"\n":
                    source.readline(size)
            return source.read(size).decode(errors="replace")
    except FileNotFoundError:
        return ""


MIX_TEST_FOOTER = (r"^(?:\d+ (?:doctests?|properties|property), )*\d+ tests?, \d+ failures?"
                   r"(?:, \d+ (?:excluded|skipped|invalid|pending))*$")
COVERAGE_TOTAL = re.compile(r"^\[TOTAL\]\s+(\d+(?:\.\d+)?%)\s*$")


def coveralls_footer(lines):
    """Coverage tables can be larger than the ordinary 32 KiB log tail."""
    summary = coverage = None
    for line in lines:
        line = re.sub(r"\x1b\[[0-9;]*m", "", line).strip("\r\n")
        if re.fullmatch(MIX_TEST_FOOTER, line):
            summary, coverage = line, None
        elif summary and (match := COVERAGE_TOTAL.fullmatch(line)):
            coverage = match[1]
    return f"{summary} · coverage {coverage}" if coverage else summary


def job_test_summary(command, path):
    if command[:2] == ["mix", "coveralls"]:
        try:
            with path.open(encoding="utf-8", errors="replace") as output:
                return coveralls_footer(output)
        except FileNotFoundError:
            return None
    return test_footer(command, tail_log(path, 32 * 1024, whole_lines=True))


def test_footer(command, output):
    """Last complete, recognizable suite footer. The executor owns the job outcome."""
    output = re.sub(r"\x1b\[[0-9;]*m", "", output).replace("\r\n", "\n").replace("\r", "\n")
    if command[:2] == ["mix", "coveralls"]:
        return coveralls_footer(output.splitlines())
    if command[:2] == ["mix", "test"]:
        pattern = MIX_TEST_FOOTER
    elif command[:3] == ["python3", "-m", "unittest"]:
        pattern = (r"^Ran \d+ tests? in [0-9.]+s\n\n(?:OK|FAILED)"
                   r"(?: \([a-z ]+=\d+(?:, [a-z ]+=\d+)*\))?$")
    elif command[:2] in (["npm", "test"], ["node", "--test"]):
        pattern = (r"^(?:#|ℹ) tests \d+\n(?:#|ℹ) suites \d+\n(?:#|ℹ) pass \d+\n(?:#|ℹ) fail \d+"
                   r"(?:\n(?:#|ℹ) (?:cancelled|skipped|todo) \d+)*$")
    else:
        return None
    matches = re.findall(pattern, output, re.MULTILINE)
    if not matches:
        return None
    return " · ".join(line.removeprefix("# ").removeprefix("ℹ ") for line in matches[-1].splitlines() if line)


def write_log(path, destination, lines):
    try:
        with path.open("rb") as source:
            if lines <= 0:
                shutil.copyfileobj(source, destination)
                return
            end = source.seek(0, os.SEEK_END)
            # A trailing newline belongs to the last line. Search before the final byte.
            position = max(0, end - 1)
            start = 0
            while position > 0:
                length = min(position, 64 * 1024)
                position -= length
                source.seek(position)
                block = source.read(length)
                breaks = block.count(b"\n")
                if breaks >= lines:
                    start = position + len(block.rsplit(b"\n", lines)[0]) + 1
                    break
                lines -= breaks
            source.seek(start)
            remaining = end - start
            while remaining > 0:
                chunk = source.read(min(remaining, 64 * 1024))
                if not chunk:
                    break
                destination.write(chunk)
                remaining -= len(chunk)
    except FileNotFoundError:
        pass  # Queued jobs and expired logs can both have no output yet available.


def station_telemetry():
    metrics = telemetry.sample(ROOT, cpu=cpu_usage)
    with contextlib.closing(db()) as c:
        c.execute("BEGIN")
        settings = dict(c.execute("SELECT key,value FROM settings WHERE key IN ('instance_id','paused')"))
        counts = dict(c.execute("""SELECT state,count(*) FROM jobs WHERE finished IS NULL
                                   AND state IN ('running','queued') GROUP BY state"""))
        metrics.update(instance=settings.get("instance_id"), disk_admit=storage.ADMIT_AT, disk_reserve=storage.RESERVE,
                       runner=dict(alive=worker_alive(c), paused=settings.get("paused") == "1",
                                   slots=slot_limits(c)[0], running=counts.get("running", 0), queued=counts.get("queued", 0)))
    return metrics



STATION_ICONS = frozenset(("robot", "dice", "audio", "cargo", "music", "hive", "terminal", "orbit", "layers", "grid"))


def station_appearance(projects):
    """Optional local icon choices; never return unrecognized project or config fields."""
    try:
        with (ROOT / "appearance.json").open() as file:
            choices = json.load(file)
    except (OSError, ValueError):
        return {}
    if not isinstance(choices, dict):
        return {}
    result = {}
    for project in projects:
        name = project["name"]
        choice = choices.get(name)
        icon = choice.get("icon") if isinstance(choice, dict) else None
        if isinstance(icon, str) and icon in STATION_ICONS:
            result[name] = {"icon": icon}
    return result

def station_status():
    """Probe the same executor without sending commands and metadata for past jobs."""
    return {k: v for k, v in status().items() if k != "jobs"}


def status():
    observed_at = time.time()
    with contextlib.closing(db()) as c:
        c.execute("BEGIN")
        slots, project_slots = slot_limits(c)
        alive = worker_alive(c)
        registry = [
            dict(json.loads(row["config"]), color=row["color"])
            for row in registered_projects(c)
        ]
        rows = c.execute("""
            SELECT * FROM jobs WHERE id IN (
                SELECT id FROM jobs WHERE state IN ('running','queued')
                UNION ALL
                SELECT id FROM (SELECT id FROM jobs WHERE finished IS NOT NULL
                                ORDER BY finished DESC, id DESC LIMIT 100)
                UNION ALL
                SELECT (SELECT id FROM jobs
                        WHERE json_extract(meta,'$.project') = p.name AND finished IS NOT NULL
                        ORDER BY finished DESC, id DESC LIMIT 1)
                FROM projects AS p WHERE coalesce(json_extract(config,'$.enabled'),1) = 1
            ) ORDER BY created DESC""").fetchall()
        mac = relay.view(c, observed_at)
        active = [(json.loads(r["meta"]), r["memory"]) for r in rows
                  if r["state"] == "running" and r["id"] != mac.get("job")]
        queue = [(r["id"], json.loads(r["meta"])) for r in sorted(rows, key=lambda r: (r["created"], r["id"]))
                 if r["state"] == "queued" and not (
                     mac.get("phase") == "reserved" and json.loads(r["meta"])["project"] == mac["project"])]
        _, admission_reason, admission = admission_plan(c, active, queue, slots, project_slots, relay.playing())
    jobs = []
    for row in rows:
        j = dict(row)
        j["meta"] = json.loads(j["meta"])
        if j["state"] == "running":
            tail = (
                tail_log(ROOT / "jobs" / j["id"] / "output.log", 4096)
                .strip()
                .splitlines()
            )
            j["activity"] = tail[-1][-160:] if tail else ""
        jobs.append(j)
    available = admission.pop("available_bytes")
    reason = gate(available) or admission_reason
    pool = admission["nominal_pool_mib"]
    effective_cpu_pool = cpu_pool_limit()
    return dict(
        instance=setting("instance_id"),
        observed_at=observed_at,
        jobs=jobs,
        paused=setting("paused") == "1",
        reason=reason,
        alive=alive,
        available_memory=available,
        cpu_percent=cpu_usage(),
        **telemetry.gpu(),
        **telemetry.accelerator_hardware(),
        cpu_count=os.cpu_count(),
        disk_free=shutil.disk_usage(ROOT).free,
        disk_reserve=storage.RESERVE,
        disk_admit=storage.ADMIT_AT,
        slots=slots,
        project_slots=project_slots,
        mix_gate_commands=MIX_GATE_COMMANDS,
        max_slots=MAX_SLOTS,
        projects=registry,
        appearance=station_appearance(registry),
        memory_limit=DEFAULT_MIB * MIB,
        pool_mib=pool,
        scheduler=admission,
        mac=mac,
        cpu_guard=setting("cpu_guard") == "1",
        reserve_mib=DESKTOP_MIB,
        cpu_limit=3,
        pool_cpus=effective_cpu_pool if effective_cpu_pool is not None else POOL_CPUS,
        pool_cpu_quota_measured=effective_cpu_pool is not None,
    )


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def validate_meta(m):
    project = projects().get(m.get("project"))
    if not project:
        raise ValueError("Register this repository from the Mac first")
    budget = m.get("budget_mib", DEFAULT_MIB)
    if type(budget) is not int or budget not in (DEFAULT_MIB, 2560, 5120):
        raise ValueError("Invalid task memory budget")
    for field in ("owner", "label"):
        if not isinstance(m.get(field), str) or not 1 <= len(m[field]) <= 160:
            raise ValueError("Owner and label are required (1–160 characters)")
    for field in ("source_commit", "snapshot_commit", "tree"):
        if not re.fullmatch("[a-f0-9]{40}", m.get(field, "")):
            raise ValueError("Invalid source identity")
    if "request_id" in m and not re.fullmatch("[a-f0-9]{32}", str(m["request_id"])):
        raise ValueError("Invalid request identity")
    check_command(project["profile"], m.get("command"), project.get("test"), deck=True)
    if not isinstance(m.get("timeout"), int) or not 30 <= m["timeout"] <= 7200:
        raise ValueError("Timeout must be between 30 and 7200 seconds")


def file_digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def ingest(stream):
    with contextlib.closing(db()) as c:
        if not worker_alive(c):
            raise ValueError("Executor offline; no task submitted")
    if shutil.disk_usage(ROOT).free < storage.ADMIT_AT:
        raise ValueError("Envio recusado. São necessários 15 GiB livres para preservar 10 GiB no Deck.")
    job = uuid.uuid4().hex[:12]
    folder = ROOT / "jobs" / job
    folder.mkdir(parents=True)
    try:
        package = folder / "upload.tar"
        count = 0
        with package.open("wb") as out:
            while chunk := stream.read(1024 * 1024):
                count += len(chunk)
                if count > 1024 * MIB:
                    raise ValueError("Snapshot exceeds 1 GiB")
                if shutil.disk_usage(ROOT).free - len(chunk) <= storage.STOP_AT:
                    raise ValueError("Envio interrompido para preservar a reserva do Deck.")
                out.write(chunk)
        with tarfile.open(package, mode="r:") as tar:
            members = tar.getmembers()
            if sorted(x.name for x in members) != [
                "meta.json",
                "snapshot.bundle",
            ] or any(not x.isfile() for x in members):
                raise ValueError("Invalid snapshot package")
            if tar.getmember("meta.json").size > 65536:
                raise ValueError("Metadata too large")
            meta = json.load(tar.extractfile("meta.json"))
            validate_meta(meta)
            with (folder / "snapshot.bundle").open("wb") as f:
                source = tar.extractfile("snapshot.bundle")
                while chunk := source.read(MIB):
                    if shutil.disk_usage(ROOT).free - len(chunk) <= storage.STOP_AT:
                        raise ValueError("Espaço insuficiente para armazenar o teste.")
                    f.write(chunk)
        package.unlink()
        for key in ("reservation_mib", "executor", "runtime_image", "architecture", "lane"):
            meta.pop(key, None)
        meta["bundle_sha256"] = file_digest(folder / "snapshot.bundle")
        with contextlib.closing(db()) as c, c:
            c.execute("BEGIN IMMEDIATE")
            # The Mac repeats an upload when the reply is lost. The same request keeps its first job.
            sent = c.execute(
                "SELECT id,state FROM jobs WHERE json_extract(meta,'$.request_id')=? AND created>?",
                (meta.get("request_id"), time.time() - 86400),
            ).fetchone()
            if sent:
                shutil.rmtree(folder)
                return {**sent, "snapshot_commit": meta["snapshot_commit"], "tree": meta["tree"]}
            if not worker_alive(c):
                raise ValueError("Executor offline; no task submitted")
            validate_meta(meta)
            if shutil.disk_usage(ROOT).free < storage.ADMIT_AT:
                raise ValueError("Disco abaixo de 15 GiB livres. Teste não enviado.")
            c.execute(
                "INSERT INTO jobs (id,meta,state,created) VALUES (?,?,?,?)",
                (job, json.dumps(meta), "queued", time.time()),
            )
            relay.on_submit(c, job, meta)
        return {
            "id": job,
            "state": "queued",
            "snapshot_commit": meta["snapshot_commit"],
            "tree": meta["tree"],
        }
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


def claim(*, gaming=False, local_blocked=False):
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        paused = c.execute("SELECT value FROM settings WHERE key='paused'").fetchone()
        if paused and paused[0] == "1":
            return None
        if shutil.disk_usage(ROOT).free < storage.ADMIT_AT:
            return None
        slot = relay.read(c, "mac_slot")
        active = [
            (json.loads(r["meta"]), r["memory"])
            for r in c.execute("SELECT meta,memory FROM jobs WHERE state='running' AND id<>?", (slot.get("job",""),))
        ]
        slots, project_slots = slot_limits(c)
        queue = [
            (row["id"], json.loads(row["meta"]))
            for row in c.execute(
                "SELECT id,meta FROM jobs WHERE state='queued' ORDER BY created,id"
            )
        ]
        if gaming:
            slot = relay.prefer_mac(c, slot, queue, time.time()) or slot
        if local_blocked or relay.read(c, "cpu_guard") == 1 or len(active) >= slots:
            return None
        if slot.get("phase") == "reserved":
            queue = [(j, m) for j, m in queue if m["project"] != slot["project"]]
        decision, _, _ = admission_plan(c, active, queue, slots, project_slots, gaming)
        if decision is None:
            return None
        job, m = decision
        used = {other.get("lane", 0) for other, _ in active if other["project"] == m["project"]}
        m["lane"] = next(i for i in range(project_slots) if i not in used)
        c.execute(
            "UPDATE jobs SET state='running',started=?,meta=? WHERE id=?",
            (time.time(), json.dumps(m), job),
        )
        return job


def cancel(job):
    jobrow(job)
    with contextlib.closing(db()) as c, c:
        c.execute(
            "UPDATE jobs SET cancel=1 WHERE id=? AND state IN ('queued','running')",
            (job,),
        )
        c.execute(
            "UPDATE jobs SET state='cancelled',finished=? WHERE id=? AND state='queued'",
            (time.time(), job),
        )
        slot = relay.read(c, "mac_slot")
        if slot.get("job") == job and slot["phase"] == "reserved":
            relay.change(c)


def stop_container(job):
    # A slow podman must never keep the executor from recording the job's state.
    with contextlib.suppress(subprocess.TimeoutExpired):
        subprocess.run(
            ["podman", "rm", "-f", "deck-job-" + job],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=STOP_GRACE,
        )


def reap(process):
    """Exit code of `podman run`; a client still attached after the stop is killed."""
    try:
        return process.wait(timeout=STOP_GRACE)
    except subprocess.TimeoutExpired:
        process.kill()
        return process.wait()


def sample_memory(job):
    try:
        pid = (
            subprocess.check_output(
                ["podman", "inspect", "--format", "{{.State.Pid}}", "deck-job-" + job],
                stderr=subprocess.DEVNULL,
                timeout=5,
            )
            .decode()
            .strip()
        )
        cg = Path("/proc", pid, "cgroup").read_text().strip().split("::", 1)[1]
        root = Path("/sys/fs/cgroup") / cg.lstrip("/")
        return int((root / "memory.current").read_text()), int(
            (root / "memory.peak").read_text()
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0, 0


class DiskReserveError(Exception):
    pass


def prepare_command(argv, log, timeout):
    # Git can write a large checkout before the test container starts.
    deadline = time.monotonic() + timeout

    def check_space():
        if shutil.disk_usage(ROOT).free <= storage.STOP_AT:
            raise DiskReserveError(
                "Preparação interrompida para preservar 10 GiB no Deck."
            )

    check_space()
    with subprocess.Popen(
        argv, stdout=log, stderr=subprocess.STDOUT, start_new_session=True
    ) as child:
        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(argv, timeout)
                try:
                    code = child.wait(timeout=min(0.5, remaining))
                except subprocess.TimeoutExpired:
                    check_space()
                    continue
                if code:
                    raise subprocess.CalledProcessError(code, argv)
                return
        finally:
            if child.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGKILL)


def execute(job):
    row = jobrow(job)
    meta = json.loads(row["meta"])
    folder = ROOT / "jobs" / job
    project = projects()[meta["project"]]
    repo = ROOT / "repos" / (project["name"] + ".git")
    work = ROOT / "worktrees" / job
    started = time.monotonic()
    outcome, code, error = "failed", 1, ""
    process = None
    try:
        with (folder / "output.log").open("wb", buffering=0) as log:

            def remaining():
                # Each preparation step: up to 2 minutes, never past the job's own limit.
                return min(120, meta["timeout"] - (time.monotonic() - started))

            def command(argv):
                return prepare_command(argv, log, remaining())

            repo.parent.mkdir(exist_ok=True)
            work.parent.mkdir(exist_ok=True)
            with REPO_LOCK:
                if not repo.exists():
                    command(["git", "init", "--bare", str(repo)])
                command(
                    [
                        "git",
                        "-C",
                        str(repo),
                        "fetch",
                        str(folder / "snapshot.bundle"),
                        "HEAD:refs/jobs/" + job,
                    ]
                )
            snapshot = (
                subprocess.check_output(
                    ["git", "-C", str(repo), "rev-parse", "refs/jobs/" + job]
                )
                .decode()
                .strip()
            )
            tree = (
                subprocess.check_output(
                    ["git", "-C", str(repo), "rev-parse", snapshot + "^{tree}"]
                )
                .decode()
                .strip()
            )
            if snapshot != meta["snapshot_commit"] or tree != meta["tree"]:
                raise ValueError("Snapshot identity mismatch")
            command(
                [
                    "git",
                    "-C",
                    str(repo),
                    "worktree",
                    "add",
                    "--detach",
                    str(work),
                    snapshot,
                ]
            )
            lockfile = work / "mix.lock"
            lock = file_digest(lockfile)[:16] if lockfile.exists() else "unlocked"
            profile = runtime_profile(project["profile"], meta)
            image = (
                "docker.io/library/node:22-bookworm-slim"
                if profile == "node"
                else project.get("image", IMAGE)
            )
            image_id = (
                subprocess.check_output(
                    ["podman", "image", "inspect", "--format", "{{.Id}}", image],
                    timeout=remaining(),  # podman's storage lock is slow when jobs start together.
                )
                .decode()
                .strip()
            )
            meta["runtime_image"] = image_id
            update(job, meta=json.dumps(meta))
            cache = (
                ROOT
                / "cache"
                / (f"{project['name']}-{image_id[:12]}-{lock}-{meta['lane']}")
            )
            # Mix 1.19 invalidates its manifest on a cwd change. The host keeps
            # unique worktrees, while each isolated container sees a stable path.
            destination = "/work" if profile == "mix" else str(work)
            mounts = []
            if profile == "mix":
                with CACHE_LOCK:
                    for name in ("deps", "_build"):
                        (cache / name).mkdir(parents=True, exist_ok=True)
                        (work / name).mkdir(exist_ok=True)
                        mounts += ["-v", f"{cache / name}:{destination}/{name}:rw"]
                    os.utime(cache, None)
            budget = str(meta.get("budget_mib", DEFAULT_MIB)) + "m"
            argv = [
                "podman",
                "run",
                "--name",
                "deck-job-" + job,
                "--pull=never",
                "--userns=keep-id",
                "--user=1000" if profile in ("node", "custom") else "--user=0",
                "--memory=" + budget,
                "--memory-swap=" + budget,
                "--cgroup-parent=decktests.slice",
                "--cpus=3",
                "--pids-limit=1024",
                "--security-opt=no-new-privileges",
                "--label",
                "local.deck-runner=true",
                "-v",
                f"{work}:{destination}:rw",
                "-v",
                f"{repo}:{repo}:ro",
                *mounts,
                "-w",
                destination,
                *(
                    []
                    if project.get("no_test_partition")
                    else ["-e", "MIX_TEST_PARTITION=_deck_" + (str(meta["lane"]) if profile == "mix" else job)]
                ),
                "-e",
                "DECK_PROFILE=" + profile,
                *(["-e", "DECK_MIX_ASSETS_GATE=1"]
                  if project["profile"] == "mix" and profile == "node" else []),
                "-e",
                "DECK_DB_USER=" + project["db_user"],
                "-e",
                "DECK_DB_PORT=" + str(project["port"]),
                "-e",
                "ERL_FLAGS=+S 2:2",
                "-e",
                "TEST_MAX_CASES=2",
                "-v",
                f"{Path(__file__).resolve().parent / 'run-project.sh'}:/deck-test:ro",
                "--entrypoint=/bin/sh",
                image_id,
                "/deck-test",
                *meta["command"],
            ]
            log.write(
                (
                    "Source: "
                    + meta["source_commit"]
                    + "\nSnapshot: "
                    + snapshot
                    + "\nTree: "
                    + tree
                    + "\n"
                ).encode()
            )
            if profile == "custom":
                # Run the enrolled command directly. Custom images need no shell or project bootstrap.
                entry = argv.index("--entrypoint=/bin/sh")
                argv[entry:] = [
                    "--entrypoint=" + meta["command"][0],
                    image_id,
                    *meta["command"][1:],
                ]
            if shutil.disk_usage(ROOT).free <= storage.STOP_AT:
                raise DiskReserveError("Teste interrompido para preservar 10 GiB no Deck.")
            process = subprocess.Popen(argv, stdout=log, stderr=subprocess.STDOUT)
            next_sample = 0
            while process.poll() is None:
                if jobrow(job)["cancel"]:
                    outcome, error = "cancelled", "Cancelled by request"
                    stop_container(job)
                    break
                if time.monotonic() - started > meta["timeout"]:
                    outcome, error = "timeout", "Task exceeded its time limit"
                    stop_container(job)
                    break
                if (folder / "output.log").stat().st_size > 50 * 1024 * 1024:
                    outcome, error = "output_limit", "Log exceeded 50 MiB"
                    stop_container(job)
                    break
                if shutil.disk_usage(ROOT).free <= storage.STOP_AT:
                    outcome, error = "disk_limit", "Teste interrompido para preservar 10 GiB no Deck."
                    stop_container(job)
                    break
                if time.monotonic() > next_sample:
                    current, peak = sample_memory(job)
                    update(job, memory=current, peak=max(peak, jobrow(job)["peak"]))
                    next_sample = time.monotonic() + 5
                time.sleep(0.5)
            code = reap(process)
            if not error:
                outcome = "passed" if code == 0 else "failed"
                if jobrow(job)["cancel"]:
                    outcome, error = (
                        "cancelled",
                        "Cancellation requested before completion",
                    )
            log.write(f"\nExecutor result: {outcome}; exit code: {code}\n".encode())
    except Exception as exc:
        if isinstance(exc, DiskReserveError):
            outcome = "disk_limit"
        elif isinstance(exc, subprocess.TimeoutExpired):
            outcome = "timeout"
        error = str(exc)
        with (folder / "output.log").open("a") as log:
            traceback.print_exc(file=log)
    finally:
        stop_container(job)
        if process and process.poll() is None:
            process.kill()
            process.wait()
        # Keep output files for inspection for one day; dependency caches are separate.
        (folder / "snapshot.bundle").unlink(missing_ok=True)
        update(
            job,
            state=outcome,
            exit_code=code,
            finished=time.time(),
            memory=0,
            error=error,
        )
        (folder / "result.json").write_text(
            json.dumps({**jobrow(job), "meta": meta}, indent=2)
        )


def cleanup():
    with contextlib.closing(db()) as c:
        rows = c.execute(
            "SELECT id,finished,meta FROM jobs WHERE finished IS NOT NULL"
        ).fetchall()
    for row in rows:
        repo = ROOT / "repos" / (json.loads(row["meta"])["project"] + ".git")
        age = time.time() - row["finished"]
        work = ROOT / "worktrees" / row["id"]
        if age > 86400 and work.exists():
            storage.remove_checkout(ROOT, row["id"], json.loads(row["meta"])["project"])
        # Rows are kept forever; the folder marks a job whose files are still on disk.
        if age > 7 * 86400 and (ROOT / "jobs" / row["id"]).exists():
            shutil.rmtree(ROOT / "jobs" / row["id"], ignore_errors=True)
            subprocess.run(
                ["git", "-C", str(repo), "update-ref", "-d", "refs/jobs/" + row["id"]],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    for cache in (ROOT / "cache").glob("*") if (ROOT / "cache").exists() else []:
        with CACHE_LOCK:
            if time.time() - cache.stat().st_mtime > 7 * 86400:
                shutil.rmtree(cache)


def worker():
    guard = scheduler.CpuGuard()
    setting("cpu_guard", "0")
    last = False
    while True:
        try:
            blocked = guard.sample(time.monotonic(), cpu_usage())
            if blocked != last:
                setting("cpu_guard", "1" if blocked else "0")
                last = blocked
            relay.expire(db, ROOT)
            gaming = relay.playing()
            blocked_locally = bool(gate())
            if (gaming or not blocked_locally) and (job := claim(gaming=gaming, local_blocked=blocked_locally)):
                try:
                    threading.Thread(target=execute, args=(job,), daemon=True).start()
                except RuntimeError as exc:
                    # The claim is durable, even if no execution thread could start.
                    update(job, state="failed", finished=time.time(), error=str(exc))
                    raise
            # A paused or full queue still completes a scheduling cycle.
            setting("heartbeat", time.time())
        except Exception:
            traceback.print_exc()
        time.sleep(2)


def maintenance():
    while True:
        try:
            cleanup()
        except Exception:
            traceback.print_exc()
        time.sleep(3600)


def remote_play_ready(proc=Path("/proc"), pid_file=Path.home() / ".steam/steam.pid"):
    """Check Steam's listening socket without connecting or waking the host."""
    try:
        pid = pid_file.read_text().strip()
        if not pid.isdecimal():
            return False
        listeners = set()
        for protocol in ("tcp", "tcp6"):
            try:
                rows = (proc / "net" / protocol).read_text().splitlines()[1:]
            except FileNotFoundError:
                continue
            for row in rows:
                fields = row.split()
                if (len(fields) >= 10 and fields[3] == "0A"
                        and fields[1].endswith(f":{REMOTE_PLAY_PORT:04X}")):
                    listeners.add(f"socket:[{fields[9]}]")
        if listeners:
            for fd in (proc / pid / "fd").iterdir():
                try:
                    if os.readlink(fd) in listeners:
                        return True
                except FileNotFoundError:
                    continue  # Steam closed this descriptor during the sample.
    except OSError:
        pass
    return False


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, kind="text/html; charset=utf-8", code=200, *, compress=False):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        if compress:
            self.send_header("Vary", "Accept-Encoding")
            encodings = self.headers.get("Accept-Encoding", "").lower().split(",")
            if any(item.strip() == "gzip" for item in encodings):
                data = gzip.compress(data, compresslevel=1)
                self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; form-action 'self'",
        )
        self.end_headers()
        self.wfile.write(data)

    def valid_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def activity(self, hours):
        with contextlib.closing(db()) as connection:
            connection.execute("BEGIN")
            return activity.from_database(connection, hours, int(time.time()))

    def weekly(self):
        with contextlib.closing(db()) as connection:
            connection.execute("BEGIN")
            return activity.weekly(connection, datetime.now(timezone.utc).date())

    def do_GET(self):
        if not self.valid_host():
            return self.send("Invalid host", code=403)
        path = urllib.parse.urlsplit(self.path).path
        try:
            assets = Path(__file__).parent / "web"
            # Any static asset shipped in web/. A basename-only pattern
            # rules out paths and HTML; font and sprite names may use hyphens.
            name = path.removeprefix("/assets/")
            if (path.startswith("/assets/") and re.fullmatch(r"[a-z][a-z0-9-]*\.(?:css|js|svg|png|webp|ttf)", name)
                    and (assets / name).is_file()):
                asset = assets / name
                mime = {
                    ".css": "text/css",
                    ".js": "application/javascript",
                    ".svg": "image/svg+xml",
                    ".png": "image/png",
                    ".webp": "image/webp",
                    ".ttf": "font/ttf",
                }[asset.suffix]
                return self.send(asset.read_bytes(), mime if asset.suffix in (".png", ".webp", ".ttf") else mime + "; charset=utf-8")
            if path == "/api/weekly":
                return self.send(json.dumps(self.weekly()), "application/json")
            if path == "/api/activity":
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True)
                values = query.get("hours", ["6"])
                if len(values) != 1 or values[0] not in tuple(map(str, activity.PERIODS)):
                    return self.send("Unsupported period", code=400)
                return self.send(json.dumps(self.activity(int(values[0]))), "application/json")
            if path == "/api/hardware-history":
                values = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True).get("hours", ["1"])
                if len(values) != 1 or values[0] not in ("1", "6", "24", "168"):
                    return self.send("Unsupported period", code=400)
                try:
                    history = getattr(self.server, "hardware_history", None) or hardware_history.History(ROOT / "hardware-history.sqlite")
                    return self.send(json.dumps(history.snapshot(int(values[0])), allow_nan=False), "application/json")
                except (OSError, sqlite3.Error):
                    return self.send("History unavailable", code=503)
            if path == "/api/accelerators":
                values = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True).get("hours", ["24"])
                if len(values) != 1 or values[0] not in ("6", "24", "168"):
                    return self.send("Unsupported period", code=400)
                return self.send(json.dumps(accelerator_activity.snapshot(ROOT / "accelerators", int(values[0])), allow_nan=False), "application/json")
            if path == "/api/events":
                return self.server.changes.stream(self)
            if path == "/api/storage":
                return self.send(json.dumps(self.server.inventory.view()), "application/json")
            if path == "/api/telemetry":
                return self.send(json.dumps(station_telemetry(), allow_nan=False), "application/json")
            if path == "/api/boot":
                if not remote_play_ready():
                    return self.send("Aguardando o Steam Remote Play", "text/plain; charset=utf-8", 503)
                return self.send(Path("/proc/sys/kernel/random/boot_id").read_text().strip(), "text/plain")
            if path == "/api/status":
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                if query.get("view") == ["station"]:
                    return self.send(json.dumps(station_status()), "application/json")
                return self.send(json.dumps(status()), "application/json", compress=True)
            if path.startswith("/logs/"):
                job = path.removeprefix("/logs/")
                jobrow(job)
                p = ROOT / "jobs" / job / "output.log"
                text = (
                    tail_log(p, 250000)
                    or "Aguardando execução; logs são mantidos por sete dias."
                )
                return self.send(text, "text/plain; charset=utf-8")
            if path.startswith("/result/"):
                row = jobrow(path.removeprefix("/result/"))
                row["meta"] = json.loads(row["meta"])
                return self.send(
                    json.dumps(row, indent=2, ensure_ascii=False), "application/json"
                )
            if path == "/accelerators":
                return self.send((assets / "accelerators.html").read_text())
            if path != "/":
                return self.send("Not found", code=404)
            page = (assets / "dashboard.html").read_text().replace("__TOKEN__", TOKEN)
            return self.send(page)
        except ValueError as e:
            self.send(str(e), code=404)

    def do_POST(self):
        if not self.valid_host() or self.headers.get(
            "Origin"
        ) != "http://" + self.headers.get("Host", ""):
            return self.send("Forbidden", code=403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size < 4096:
                raise ValueError
            form = urllib.parse.parse_qs(self.rfile.read(size).decode())
        except ValueError:  # Also a body that is not UTF-8.
            return self.send("Invalid request", code=400)
        if not secrets.compare_digest(form.get("token", [""])[0], TOKEN):
            return self.send("Invalid token; reload the page", code=403)
        if self.path == "/mac":
            try:
                relay.select(db, ROOT, form.get("action", [""])[0],
                             form.get("target", [""])[0], form.get("revision", [""])[0])
            except ValueError as e:
                return self.send(str(e), "text/plain; charset=utf-8", 409)
            return self.send("", code=204)
        if self.path == "/storage/clean":
            started = self.server.inventory.clean(form.get("plan", [""])[0])
            return self.send(json.dumps({"started": started}), "application/json", code=202 if started else 409)
        if self.path == "/limits":
            try:
                changed, (slots, project_slots) = change_limits(form)
            except ValueError as e:
                return self.send(str(e), code=400)
            return self.send(
                json.dumps(dict(slots=slots, project_slots=project_slots)),
                "application/json", code=200 if changed else 409,
            )
        if self.path == "/pause":
            setting("paused", "1")
        elif self.path == "/resume":
            setting("paused", "0")
        elif self.path == "/display/close":
            try:
                subprocess.run(
                    ["systemctl", "--user", "start", "deck-runner-close-display.service"],
                    check=True, timeout=30,
                )
            except (OSError, subprocess.SubprocessError):
                return self.send("Display unavailable", code=503)
            return self.send("", code=204)
        elif self.path.startswith("/cancel/"):
            try:
                cancel(self.path.removeprefix("/cancel/"))
            except ValueError as e:
                return self.send(str(e), code=404)
        else:
            return self.send("Not found", code=404)
        self.send_response(303)
        self.send_header("Location", "/")
        self.end_headers()


class LegacyRedirect(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        # Keep the destination local even for an absolute or scheme-relative request.
        url = urllib.parse.urlsplit(self.path)
        path = url.path if url.path.startswith("/") else "/"
        self.send_response(302)
        self.send_header(
            "Location",
            urllib.parse.urlunsplit(("http", f"127.0.0.1:{PORT}", path, url.query, "")),
        )
        self.end_headers()

    def log_message(self, *args):
        pass


def serve():
    with (ROOT / "worker.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        setting("heartbeat", 0)
        with contextlib.closing(db()) as c:
            rows = c.execute("SELECT id FROM jobs WHERE state='running' AND json_extract(meta,'$.executor') IS NOT 'mac'").fetchall()
        for row in rows:
            stop_container(row["id"])
            update(
                row["id"],
                state="interrupted",
                finished=time.time(),
                memory=0,
                error="Executor restarted; task was not reported as passed",
            )
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
        if not setting("instance_id"):
            setting("instance_id", uuid.uuid4().hex)
        legacy = os.environ.get("DECK_RUNNER_LEGACY_PORT")
        if legacy and int(legacy) != PORT:
            try:
                redirect = http.server.ThreadingHTTPServer(
                    ("127.0.0.1", int(legacy)), LegacyRedirect
                )
                threading.Thread(target=redirect.serve_forever, daemon=True).start()
            except OSError as err:
                print(f"Old bookmarks unavailable: {err}", file=sys.stderr)
        try:
            httpd.hardware_history = hardware_history.History(ROOT / "hardware-history.sqlite")
            threading.Thread(target=httpd.hardware_history.collect, args=(station_telemetry, threading.Event()), daemon=True).start()
        except (OSError, sqlite3.Error) as error:
            print(f"Hardware history unavailable: {error.__class__.__name__}", file=sys.stderr)
        httpd.inventory = storage.Inventory(ROOT, db)
        httpd.changes = live.Changes()
        threading.Thread(target=httpd.changes.observe, args=(db,), daemon=True).start()
        threading.Thread(target=maintenance, daemon=True).start()
        threading.Thread(target=worker, daemon=True).start()
        httpd.serve_forever()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        choices=[
            "serve",
            "mac",
            "register",
            "remove",
            "submit",
            "status",
            "job",
            "logs",
            "cancel",
            "pause",
            "resume",
        ],
    )
    parser.add_argument("id", nargs="?")
    args = parser.parse_args()
    with contextlib.closing(db()):
        pass
    if args.action == "mac":
        return relay.bridge(db, ROOT, sys.stdin, sys.stdout)
    if args.action == "serve":
        return serve()
    if args.action == "register":
        result = register(json.load(sys.stdin))
    elif args.action == "remove":
        result = remove_project(args.id)
    elif args.action == "submit":
        result = ingest(sys.stdin.buffer)
    elif args.action == "status":
        result = station_status() if os.environ.get("DECK_RUNNER_STATION_ONLY") == "1" else status()
    elif args.action == "job":
        result = jobrow(args.id)
        result["meta"] = json.loads(result["meta"])
        if os.environ.get("DECK_RUNNER_JOB_SUMMARY") == "1" and result["state"] in ("passed", "failed"):
            result["test_summary"] = job_test_summary(
                result["meta"].get("command", []), ROOT / "jobs" / args.id / "output.log")
    elif args.action == "logs":
        jobrow(args.id)
        p = ROOT / "jobs" / args.id / "output.log"
        write_log(p, sys.stdout.buffer, int(os.environ.get("DECK_RUNNER_LOG_TAIL", "0")))
        return
    elif args.action == "cancel":
        cancel(args.id)
        result = jobrow(args.id)
    else:
        setting("paused", "1" if args.action == "pause" else "0")
        result = status()
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, subprocess.SubprocessError, OSError) as e:
        print(str(e), file=sys.stderr)
        sys.exit(2)
