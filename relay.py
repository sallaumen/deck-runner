"""One opt-in Mac slot. Every transition is serialized with the local claim."""
import base64
import contextlib
import functools
import json
import os
from pathlib import Path
import secrets
import shutil
import time

from profiles import DEFAULT_MIB, MIB, deck_only_job
import storage

CHUNK = 384 * 1024
QUEUE_GRACE = 10
MAX_LOG = 50 * MIB
GRACE = 300
TERMINAL = {"passed", "failed", "cancelled", "interrupted", "timeout", "disk_limit", "output_limit"}


GAME_PRIORITY = Path.home() / ".local/share/deck-runner/steam-home/game-mode"
PLAYING_LEASE = Path(f"/run/user/{os.getuid()}/deck-runner-playing")


@functools.lru_cache(maxsize=1)
def steam_game_running(interval, proc=Path("/proc")):
    """Desktop Steam has no Home bridge. Cache only a boolean per two-second tick."""
    reaper = (Path.home() / ".steam/steam/steamrt64/reaper").resolve()
    try:
        processes = os.listdir(proc)
    except OSError:
        return False
    for pid in processes:
        if not pid.isdecimal():
            continue
        process = proc / pid
        try:
            if (process / "exe").readlink() != reaper:
                continue
            with (process / "cmdline").open("rb") as stream:
                args = stream.read(4096).split(b"\0")
        except OSError:
            continue  # Unrelated or just exited.
        if len(args) < 5 or args[1] != b"SteamLaunch" or args[3] != b"--":
            continue
        prefix, _, app = args[2].partition(b"=")
        # Steam shortcuts (including the runner) have the high bit set.
        if (prefix == b"AppId" and app.isdigit() and len(app) <= 10
                and 0 < int(app) < 2**31 and b"/steamapps/common/" in args[4]):
            return True
    return False


def playing():
    """Prefer the Steam companion lease and also cover desktop Steam launches."""
    now = time.monotonic()
    try:
        if 0 <= now - float(PLAYING_LEASE.read_text()) < 12:
            return True
    except (OSError, ValueError):
        pass
    return GAME_PRIORITY.is_file() and steam_game_running(int(now // 2))


def read(c, key):
    row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else {}


def put(c, key, value):
    c.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, json.dumps(value)))


def change(c, slot=None, message=""):
    value = dict(slot or {}, revision=secrets.token_hex(12), message=message)
    put(c, "mac_slot", value)
    return value


def view(c, now):
    slot = read(c, "mac_slot")
    agent = read(c, "mac_agent")
    return dict(
        **{k: v for k, v in slot.items() if k not in ("token", "owner")},
        configured=bool(agent), online=0 <= now - agent.get("seen", 0) < 15,
        projects=agent.get("projects", []), free_mib=agent.get("free_mib", 0),
        reason=agent.get("reason", ""), assist_enabled=agent.get("assist", False),
    )


def alive(c, now):
    heartbeat = c.execute("SELECT value FROM settings WHERE key='heartbeat'").fetchone()
    return heartbeat and 0 <= now-float(heartbeat[0]) < 15


def available(c, name, now, budget=DEFAULT_MIB):
    if not alive(c, now):
        return "Executor do Deck sem sinal"
    status = view(c, now)
    if not status["online"]:
        return "Mac sem sinal"
    if status["reason"]:
        return status["reason"]
    if name not in status["projects"]:
        return "Projeto sem imagem aprovada no Mac"
    if budget > status["free_mib"]:
        return "Memória insuficiente no Mac"
    if read(c, "paused") == 1:
        return "Fila pausada"
    return ""


def reserve(c, job, meta, now, *, automatic=False, assist=False):
    name = meta["project"]
    project = c.execute("SELECT config FROM projects WHERE name=?", (name,)).fetchone()
    profile = json.loads(project[0]).get("profile") if project else None
    if deck_only_job(profile, meta):
        raise ValueError("Esta validação Mix executa somente no Deck")
    reason = available(c, name, now, meta.get("budget_mib", DEFAULT_MIB))
    if reason:
        raise ValueError(reason)
    first = c.execute("""SELECT id FROM jobs WHERE state='queued'
        AND json_extract(meta,'$.project')=? ORDER BY created,id LIMIT 1""", (name,)).fetchone()
    if not first or first[0] != job:
        raise ValueError("Escolha o primeiro da fila deste projeto")
    # One automatic attempt per job, even after an undo, rejection or expiration.
    # Also protect manual reservations from being re-created automatically.
    c.execute("UPDATE jobs SET meta=json_set(meta,'$.mac_offered',1) WHERE id=?", (job,))
    return change(c, dict(phase="reserved", job=job, project=name, expires=now+120,
                          automatic=automatic, assist=assist,
                          token=secrets.token_hex(24), owner=read(c, "mac_agent")["owner"]))


def prefer_mac(c, slot, queue, now, *, assist=False):
    """Called under the same write transaction as the local claim or Mac poll."""
    if slot.get("phase") or not queue:
        return
    status = view(c, now)
    if not status["online"] or status["reason"]:
        return
    seen = set()
    for job, meta in queue:
        name = meta["project"]
        if name in seen:
            continue
        seen.add(name)
        if meta.get("mac_offered") or available(c, name, now, meta.get("budget_mib", DEFAULT_MIB)):
            continue
        project = c.execute("SELECT config FROM projects WHERE name=?", (name,)).fetchone()
        config = json.loads(project[0]) if project else {}
        profile = config.get("profile")
        if config.get("enabled", True) and profile in ("mix", "python") and not deck_only_job(profile, meta):
            return reserve(c, job, meta, now, automatic=True, assist=assist)


def assist_queue(c, root, slot, now):
    """Pull only on a ready worker poll. Never hold a job waiting for the Mac to wake."""
    if slot.get("phase") or read(c, "paused") == 1 or not alive(c, now):
        return
    rows = c.execute("SELECT id,meta,created FROM jobs WHERE state='queued' AND cancel=0 "
                     "ORDER BY created,id").fetchall()
    if not rows or (len(rows) == 1 and now - rows[0]["created"] < QUEUE_GRACE):
        return
    if shutil.disk_usage(root).free < storage.ADMIT_AT:
        return
    queue = [(row["id"], json.loads(row["meta"])) for row in rows]
    return prefer_mac(c, slot, queue, now, assist=True)


def game_reservation(slot):
    return slot.get("automatic") and not slot.get("assist")


def on_submit(c, job, meta):
    slot = read(c, "mac_slot")
    now = time.time()
    if slot.get("phase") == "armed" and slot["project"] == meta["project"] and now < slot["expires"]:
        try:
            reserve(c, job, meta, now)
        except ValueError as e:
            change(c, message=f"{e}. Envio mantido no Deck.")


def select(db, root, action, target, revision):
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        slot = read(c, "mac_slot")
        if revision != slot.get("revision", ""):
            raise ValueError("O destino mudou. Confira a fila.")
        if action == "undo" and slot.get("phase") in ("armed", "reserved"):
            return change(c, message="Reserva desfeita")
        if slot.get("phase"):
            raise ValueError("A vaga do Mac já foi reservada")
        if shutil.disk_usage(root).free < storage.ADMIT_AT:
            raise ValueError("Pouco espaço no Deck")
        now = time.time()
        if action == "next":
            reason = available(c, target, now)
            if reason:
                raise ValueError(reason)
            if not c.execute("""SELECT 1 FROM projects WHERE name=?
                AND coalesce(json_extract(config,'$.enabled'),1)=1""", (target,)).fetchone():
                raise ValueError("Projeto indisponível")
            if c.execute("""SELECT 1 FROM jobs WHERE state='queued'
                         AND json_extract(meta,'$.project')=?""", (target,)).fetchone():
                raise ValueError("Escolha o primeiro pacote que já está na fila")
            return change(c, dict(phase="armed", project=target, expires=now+300))
        if action == "send":
            row = c.execute("SELECT meta FROM jobs WHERE id=? AND state='queued' AND cancel=0", (target,)).fetchone()
            if not row:
                raise ValueError("O pacote já saiu da fila")
            reserve(c, target, json.loads(row[0]), now)
            return
        raise ValueError("Ação indisponível")


def finish(c, slot, state, code, error=""):
    job = slot["job"]
    row = c.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone()
    if row["cancel"]:
        state, error = "cancelled", "Cancelado pelo operador"
    if state not in TERMINAL or (state == "passed" and (code != 0 or error)):
        raise ValueError("Invalid outcome")
    finished = time.time()
    c.execute("""UPDATE jobs SET state=?, exit_code=?, finished=?, error=?, memory=0
                 WHERE id=? AND state='running'""", (state, code, finished, error, job))
    change(c)
    return job


def receipt(db, root, job):
    with contextlib.closing(db()) as c:
        row = dict(c.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone())
    folder = root / "jobs" / job
    row["meta"] = json.loads(row["meta"])
    (folder / "result.json").write_text(json.dumps(row))
    (folder / "snapshot.bundle").unlink(missing_ok=True)


def expire(db, root):
    now = time.time()
    with contextlib.closing(db()) as c, c:
        slot = read(c, "mac_slot")
        abandoned = (slot.get("automatic") and slot.get("phase") == "reserved" and
                     ((game_reservation(slot) and not playing()) or
                      (not slot.get("preparing") and not view(c, now)["online"])))
        if not abandoned and (not slot.get("phase") or now < slot["expires"]):
            return
        c.execute("BEGIN IMMEDIATE")
        if read(c, "mac_slot") != slot:
            return
        if slot["phase"] != "running":
            change(c, message="Reserva expirada")
            return
        job = finish(c, slot, "interrupted", None, "Mac sem confirmação após o prazo")
    receipt(db, root, job)


def exchange(db, root, msg):
    """SSH only. A lost acknowledgement can be retried at the same byte offset."""
    with contextlib.closing(db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        instance = c.execute("SELECT value FROM settings WHERE key='instance_id'").fetchone()
        if not instance or msg.get("instance") != instance[0] or msg.get("version") != 1:
            raise ValueError("Wrong station or protocol")
        now = time.time()
        slot = read(c, "mac_slot")
        owner, op = msg["owner"], msg["op"]
        if op == "poll":
            previous = read(c, "mac_agent")
            if previous and previous["owner"] != owner and now - previous["seen"] < 15:
                return {"busy": True}
            assist = msg.get("assist") is True
            put(c, "mac_agent", dict(owner=owner, seen=now, projects=msg["projects"],
                                     free_mib=msg["free_mib"], reason=msg.get("reason", ""), assist=assist))
            if assist and not msg.get("reason"):
                slot = assist_queue(c, root, slot, now) or slot
            elif slot.get("assist") and slot.get("phase") == "reserved" and slot["owner"] == owner:
                change(c, message="Mac indisponível. Pacote mantido no Deck.")
                return {}
            if slot.get("phase") != "reserved" or slot["owner"] != owner or now >= slot["expires"]:
                return {}
            row = c.execute("""SELECT meta,config FROM jobs JOIN projects
                ON projects.name=json_extract(meta,'$.project') WHERE jobs.id=? AND state='queued'""",
                            (slot["job"],)).fetchone()
            if not row:
                return {}
            return dict(token=slot["token"], job=slot["job"], assist=slot.get("assist", False), meta=json.loads(row["meta"]),
                        project=json.loads(row["config"]))
        if (not slot.get("token") or slot["owner"] != owner or
                not secrets.compare_digest(slot["token"], msg["token"]) or now >= slot["expires"]):
            return {"stale": True}
        job = slot["job"]
        folder = root / "jobs" / job
        row = c.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone()
        meta = json.loads(row["meta"])
        agent = read(c, "mac_agent")
        if agent.get("owner") == owner and now - agent["seen"] >= 3:
            put(c, "mac_agent", dict(agent, seen=now))
        if slot["phase"] == "reserved":
            if op == "fetch":
                # Preparing a verified snapshot can exceed the 15 s poll heartbeat.
                # Keep the original two-minute deadline, even across repeated fetches.
                if slot.get("automatic") and not slot.get("preparing"):
                    put(c, "mac_slot", dict(slot, preparing=True))
                with (folder / "snapshot.bundle").open("rb") as f:
                    f.seek(msg["offset"])
                    size = 4 * CHUNK if msg.get("bulk") is True else CHUNK
                    return {"chunk": base64.b64encode(f.read(size)).decode()}
            if op == "reject":
                change(c, message="Preparo recusado pelo Mac. Pacote mantido no Deck.")
                return {}
            if op != "start" or row["state"] != "queued" or row["cancel"]:
                return {"stale": True}
            if ((game_reservation(slot) and not playing()) or
                    not alive(c, now) or read(c, "paused") == 1 or shutil.disk_usage(root).free < storage.ADMIT_AT or
                    msg["digest"] != meta["bundle_sha256"]):
                change(c, message="Início recusado. Pacote mantido no Deck.")
                return {"stale": True}
            meta.update(executor="mac", runtime_image=msg["image"], architecture=msg["arch"])
            c.execute("UPDATE jobs SET state='running', started=?, meta=? WHERE id=?",
                      (now, json.dumps(meta), job))
            slot = change(c, dict(slot, phase="running", expires=now+meta["timeout"]+GRACE))
        if slot["phase"] != "running":
            return {"stale": True}
        path = folder / "output.log"
        offset = path.stat().st_size if path.exists() else 0
        low = shutil.disk_usage(root).free <= storage.STOP_AT
        if op == "log" and msg["offset"] == offset and not low:
            chunk = base64.b64decode(msg["chunk"], validate=True)
            if len(chunk) > CHUNK or offset + len(chunk) > MAX_LOG:
                raise ValueError("Oversize log")
            with path.open("ab", buffering=0) as log:
                offset += log.write(chunk)
                os.fsync(log.fileno())
        if op == "finish":
            if not low and msg["offset"] != offset:
                return {"offset": offset}
            state = "disk_limit" if low else msg["state"]
            c.execute("UPDATE jobs SET peak=? WHERE id=?", (int(msg.get("peak", 0)), job))
            finish(c, slot, state, msg["code"], msg.get("error", "")[:500])
        else:
            return dict(offset=offset, cancel=bool(row["cancel"]), disk_limit=low,
                        timeout=now >= slot["expires"]-GRACE)
    receipt(db, root, job)
    return {"done": True}


def bridge(db, root, source, dest):
    for line in iter(lambda: source.readline(600000), ""):
        try:
            answer = exchange(db, root, json.loads(line))
        except (ValueError, KeyError, TypeError, OSError) as e:
            answer = {"error": str(e)}
        print(json.dumps(answer), file=dest, flush=True)
