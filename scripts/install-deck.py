#!/usr/bin/env python3
"""Install/update the Linux user service without losing a queue or an active job."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

SRC = Path(__file__).resolve().parents[1]
HOME = Path.home()
ROOT = HOME / ".local/share/deck-runner"
APP = ROOT / "app"
UNITS = HOME / ".config/systemd/user"
sys.path.insert(0, str(SRC))
from settings import PORT


def ctl(*args, check=True):
    return subprocess.run(
        ["systemctl", "--user", *args], check=check, stdout=subprocess.PIPE, text=True
    )


def old(action):
    return json.loads(
        subprocess.check_output([sys.executable, APP / "server.py", action])
    )


def install_panel():
    """Ship only static files, in dependency order, without touching admission."""
    folder = APP / "web"
    source = SRC / "web"
    if not folder.is_dir() or folder.resolve() == source.resolve():
        raise SystemExit("Use um checkout separado e um Deck já instalado.")
    if not old("status")["alive"]:
        raise SystemExit("Executor sem resposta. O painel foi preservado.")
    assets = [p for p in source.iterdir() if p.is_file()
              and not p.name.startswith(".") and p.name != "train-receipts.js"]
    if not any(p.name == "dashboard.html" for p in assets):
        raise SystemExit("Painel ausente na origem.")
    changed = {}
    # A stale or interrupted transfer must not expose references to missing assets.
    with tempfile.TemporaryDirectory(dir=ROOT, prefix="panel-") as scratch:
        try:
            for item in sorted(assets, key=lambda p: (p.suffix == ".html", p.name)):
                target = folder / item.name
                if target.exists() and item.read_bytes() == target.read_bytes():
                    continue
                staging = Path(scratch) / item.name
                backup = Path(scratch) / (item.name + ".previous")
                shutil.copy2(item, staging)
                if target.exists():
                    shutil.copy2(target, backup)
                staging.replace(target)
                changed[target] = backup
            if not old("status")["alive"]:
                raise RuntimeError("Executor sem resposta após a publicação.")
        except BaseException:
            for target, backup in reversed(changed.items()):
                if backup.exists():
                    backup.replace(target)
                else:
                    target.unlink(missing_ok=True)
            raise
    print(f"Painel atualizado · {len(changed)} arquivo(s) · fila preservada")


def install():
    if os.getuid() != 1000 or sys.version_info < (3, 11):
        raise SystemExit(
            "Use a conta de desktop de UID 1000 e Python 3.11 ou superior."
        )
    subprocess.run(["podman", "info"], check=True, stdout=subprocess.DEVNULL)
    if (SRC / "server.py").resolve() == (APP / "server.py").resolve():
        raise SystemExit(
            "Execute o instalador a partir de um checkout separado da instalação."
        )
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    files = {
        APP / f: SRC / f
        for f in [
            "activity.py",
            "accelerator.py",
            "accelerator_activity.py",
            "hardware_history.py",
            "live.py",
            "storage.py",
            "telemetry.py",
            "scheduler.py",
            "relay.py",
            "profiles.py",
            "settings.py",
            "run-project.sh",
            "open-panel.sh",
            "display.py",
            "server.py",
        ]
    }
    files.update(
        {
            APP / "web" / f.name: f
            for f in sorted((SRC / "web").iterdir())
            if f.is_file() and not f.name.startswith(".")
        }
    )
    files.update(
        {
            UNITS / f: SRC / f
            for f in [
                "deck-runner.service",
                "deck-runner-display.service",
                "deck-runner-close-display.service",
                "decktests.slice",
            ]
        }
    )
    files[HOME / ".local/share/applications/deck-runner.desktop"] = SRC / "deck-runner.desktop"
    files[HOME / ".local/share/icons/hicolor/scalable/apps/deck-runner.svg"] = (
        SRC / "web/icon.svg"
    )
    already = (
        ctl("is-active", "--quiet", "deck-runner.service", check=False).returncode == 0
    )
    paused = old("status")["paused"] if already else False
    with tempfile.TemporaryDirectory(dir=ROOT, prefix="install-") as scratch:
        autostart = HOME / ".config/autostart/deck-runner.desktop"
        previous_autostart = Path(scratch) / "autostart.desktop"
        backup = {}
        for dest, source in files.items():
            if not source.is_file():
                raise FileNotFoundError(source)
            if dest.exists():
                backup[dest] = Path(scratch) / str(len(backup))
                shutil.copy2(dest, backup[dest])
        touched = []
        try:
            if already:
                if not paused:
                    # Pause can persist even when its response fails to decode.
                    old("pause")
                deadline = time.monotonic() + 120
                while any(j["state"] == "running" for j in old("status")["jobs"]):
                    if time.monotonic() >= deadline:
                        raise RuntimeError("Ainda há execuções. Atualização cancelada.")
                    time.sleep(2)
            for dest, source in files.items():
                dest.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as temp:
                    new = Path(temp.name)
                shutil.copy2(source, new)
                new.replace(dest)
                touched.append(dest)
            legacy_exec = b"Exec=/usr/bin/systemctl --user start --no-block deck-runner-display.service"
            if autostart.is_file() and legacy_exec in autostart.read_bytes().splitlines():
                autostart.replace(previous_autostart)
            ctl("daemon-reload")
            ctl("enable", "deck-runner.service")
            ctl("restart", "deck-runner.service")
            for attempt in range(30):
                try:
                    with urllib.request.urlopen(
                        f"http://127.0.0.1:{PORT}/api/status", timeout=2
                    ) as reply:
                        s = json.load(reply)
                    if (
                        s.get("instance")
                        and s["alive"]
                        and s["instance"] == old("status")["instance"]
                    ):
                        break
                except OSError:
                    pass
                time.sleep(1)
            else:
                raise RuntimeError("O novo executor não respondeu.")
        except BaseException:
            if not touched:
                # No rollback restart while existing jobs are draining.
                raise
            if previous_autostart.exists() or previous_autostart.is_symlink():
                previous_autostart.replace(autostart)
            for dest in reversed(touched):
                if dest in backup:
                    shutil.copy2(backup[dest], dest)
                else:
                    dest.unlink(missing_ok=True)
            ctl("daemon-reload")
            if already:
                ctl("restart", "deck-runner.service")
            raise
        finally:
            if already and not paused:
                old("resume")
    print(
        f"Executor ativo em http://127.0.0.1:{PORT}/. Abra Deck Runner pelo menu de aplicativos do Plasma."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--panel-only", action="store_true",
                        help="Publicar os arquivos do painel sem pausar nem reiniciar")
    if parser.parse_args().panel_only:
        install_panel()
    else:
        install()
