"""Optional, user-local Game Mode companion. No inbound listener or queue actions."""

import asyncio
import base64
import json
import math
import re
import signal
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
TARGETS = "http://127.0.0.1:8080/json/list"
STATUS = "http://127.0.0.1:4040/api/status"
TRUSTED = "location.origin==='https://steamloopback.host' && document.title==='SharedJSContext'"
HOME = "globalThis.__deckRunnerHome"
TERMINAL = {"passed", "failed", "timeout", "cancelled", "interrupted", "output_limit", "disk_limit"}


def number(value):
    return type(value) in (int, float) and 0 <= value < 2**53 and math.isfinite(value)


def percent(value):
    return round(value) if number(value) and value <= 100 else None


def summary(data, now):
    """Project a closed, display-only schema. Never forward a job or the raw response."""
    if not isinstance(data, dict) or not number(data.get("observed_at")):
        return None
    if abs(now - data["observed_at"]) > 8 or type(data.get("alive")) is not bool:
        return None
    jobs = data.get("jobs")
    if not isinstance(jobs, list) or type(data.get("paused")) is not bool:
        return None
    if not all(isinstance(j, dict) and isinstance(j.get("state"), str) for j in jobs):
        return None
    active = [j for j in jobs if j["state"] == "running"]
    queue = [j for j in jobs if j["state"] == "queued"]
    recent = [j for j in jobs if j["state"] in TERMINAL and number(j.get("finished"))]
    recent.sort(key=lambda j: j["finished"], reverse=True)
    if active:
        job = min(active, key=lambda j: j["started"] if number(j.get("started")) else now)
        stamp = job.get("started")
    elif queue:
        job = min(queue, key=lambda j: j["created"] if number(j.get("created")) else now)
        stamp = job.get("created")
    else:
        job = recent[0] if recent else {}
        stamp = job.get("finished")
    meta = job.get("meta")
    project = meta.get("project") if isinstance(meta, dict) else None
    if not isinstance(project, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", project):
        project = None
    memory = data.get("available_memory")
    scheduler = data.get("scheduler") or {}
    slots = scheduler.get("effective_slots", data.get("slots")) if isinstance(scheduler, dict) else None
    return {
        "alive": data["alive"], "paused": data["paused"],
        "running": len(active), "queued": len(queue),
        "remote": any(isinstance(j.get("meta"), dict) and j["meta"].get("executor") == "mac" for j in active),
        "slots": slots if type(slots) is int and 0 < slots < 100 else None,
        "cpu": percent(data.get("cpu_percent")), "gpu": percent(data.get("gpu_percent")),
        "free": round(memory / 2**30, 1) if number(memory) else None,
        "history": [j["state"] for j in reversed(recent[:12])],
        "project": project, "state": job.get("state"),
        "age": int(now - stamp) if number(stamp) and stamp <= now else None,
    }


def endpoint(targets):
    """Only Steam's shared UI on the existing loopback CEF server. No supplied URLs."""
    if not isinstance(targets, list):
        return None
    for target in targets:
        if not isinstance(target, dict) or target.get("type") != "page":
            continue
        if target.get("title") != "SharedJSContext":
            continue
        url = urlsplit(str(target.get("url")))
        key = str(target.get("id"))
        if url.scheme != "https" or url.netloc != "steamloopback.host":
            continue
        if re.fullmatch("[A-Fa-f0-9]{32}", key):
            address = "ws://127.0.0.1:8080/devtools/page/" + key
            if target.get("webSocketDebuggerUrl") == address:
                return address
    return None


def installer():
    def asset(name, mime):
        raw = (ROOT / name).read_bytes()
        return "data:" + mime + ";base64," + base64.b64encode(raw).decode("ascii")

    art = {"scene": asset("station-scene.webp", "image/webp"), "logo": asset("icon.svg", "image/svg+xml")}
    return "(" + (ROOT / "home.js").read_text() + ")(" + json.dumps(art) + ")"


async def fetch(session, url):
    async with session.get(url, allow_redirects=False) as response:
        if response.status != 200:
            return None
        return await response.json(content_type=None)


async def run_session(session, socket, install, client_error, observe=None):
    serial = 0

    async def evaluate(code):
        nonlocal serial
        serial += 1
        await socket.send_json({"id": serial, "method": "Runtime.evaluate", "params": {
            "expression": f"({TRUSTED}) && ({code})", "returnByValue": True, "silent": True,
        }})
        while True:
            message = await socket.receive_json()
            if message.get("id") == serial:
                result = message.get("result", {})
                if "exceptionDetails" in result or "error" in message:
                    raise ValueError("Steam UI unavailable")
                return result.get("result", {}).get("value")

    async def call(code):
        return await asyncio.wait_for(evaluate(code), 3)

    if await call(install) is not True:
        raise ValueError("Wrong Steam context")
    connected = False
    quota_failed = False
    try:
        while True:
            if observe:
                playing = await call(HOME + "?.playing()")
                try:
                    observe(playing is True)
                    quota_failed = False
                except (OSError, ValueError) as error:
                    if not quota_failed:
                        print(f"Limite de jogo indisponível ({type(error).__name__}).", flush=True)
                    quota_failed = True
            visible = await call(HOME + "?.visible()")
            if visible is True:
                try:
                    data = summary(await fetch(session, STATUS), time.time())
                except (client_error, TimeoutError, ValueError):
                    data = None
                payload = json.dumps(data, allow_nan=False, separators=(",", ":"))
                if not await call(f"{HOME}?.update({payload})"):
                    break
            elif visible is not False:
                break
            if not connected:
                print("Steam conectado.", flush=True)
                connected = True
            await asyncio.sleep(2)
    finally:
        if not socket.closed:
            try:
                await call(HOME + "?.dispose()")
            except (client_error, TimeoutError, ValueError, TypeError, ConnectionError):
                pass  # The view also expires its own heartbeat.


async def main():
    import aiohttp  # Optional dependency on SteamOS only.

    async def refuse_redirect(*_):
        raise ValueError("Redirect refused")

    trace = aiohttp.TraceConfig()
    trace.on_request_redirect.append(refuse_redirect)
    observe = None
    if (ROOT / "game-mode").is_file():
        sys.path.insert(0, str(ROOT))
        from game import observe
    install = installer()
    delay = 1
    timeout = aiohttp.ClientTimeout(total=2)
    async with aiohttp.ClientSession(timeout=timeout, trust_env=False, trace_configs=[trace]) as session:
        while True:
            try:
                url = endpoint(await fetch(session, TARGETS))
                if url:
                    async with session.ws_connect(url) as socket:
                        started = time.monotonic()
                        try:
                            await run_session(session, socket, install, aiohttp.ClientError, observe)
                        finally:
                            if time.monotonic() - started > 10:
                                delay = 1
            except (aiohttp.ClientError, OSError, ValueError, TypeError, TimeoutError) as exc:
                if delay == 1:
                    print(f"Interface local indisponível ({type(exc).__name__}). Tentando novamente.", flush=True)
            if observe:
                observe(False)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 15)


async def serve():
    task = asyncio.create_task(main())
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, task.cancel)
    try:
        await task
    except asyncio.CancelledError:
        pass


if __name__ == "__main__":
    asyncio.run(serve())
