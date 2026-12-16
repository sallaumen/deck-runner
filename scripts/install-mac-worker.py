#!/usr/bin/env python3
"""Install the optional helper independently of the SSH tunnel and Steam Link."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import secrets
import shlex
import shutil
import subprocess
import sys

SOURCE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SOURCE))
from mac_worker import ROOT, REMOTE, docker, save
from settings import host, ssh_options

LABEL = "io.github.deck-runner.mac-worker"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"
APP = ROOT / "app"


def configure(names, audio):
    station = json.loads(subprocess.check_output(
        ["ssh", *ssh_options(), host(), "python3", REMOTE, "status"], timeout=20))
    if not station.get("instance") or not station["alive"] or "mac" not in station:
        raise SystemExit("Atualize o Deck antes de instalar o auxiliar.")
    if station["mac"].get("phase") or (ROOT / "current").exists():
        raise SystemExit("Aguarde o término da reserva ou tarefa do Mac.")
    if not set(audio).issubset(names):
        raise SystemExit("Cadastre o projeto de áudio na lista de projetos.")
    context = docker("context", "show")
    if not docker("context", "inspect", context, "--format",
                  '{{(index .Endpoints "docker").Host}}').startswith("unix://"):
        raise SystemExit("Use um contexto Docker local.")
    projects = {}
    for name in names:
        project = next((p for p in station["projects"] if p["name"] == name), None)
        if not project or project["profile"] not in ("mix", "python"):
            raise SystemExit(f"Projeto não compatível: {name}")
        project.pop("color", None)
        if project.get("image") and name not in audio:
            raise SystemExit(f"Confira a imagem especial de {name}.")
        tag = "localhost/deck-runner:" + ("audio" if name in audio else "mix")
        info = json.loads(docker("image", "inspect", tag))[0]
        projects[name] = dict(project=project, image=info["Id"], arch=info["Architecture"])
    old = ROOT / "config.json"
    owner = json.loads(old.read_text())["owner"] if old.exists() else secrets.token_hex(24)
    return dict(projects=projects, context=context, host=host(), owner=owner, instance=station["instance"])


def install(config):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    ROOT.chmod(0o700)
    APP.mkdir(exist_ok=True)
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    if subprocess.run(["launchctl", "print", DOMAIN+"/"+LABEL], capture_output=True).returncode == 0:
        subprocess.run(["launchctl", "bootout", DOMAIN+"/"+LABEL], check=True)
    for name in ["mac_worker.py", "settings.py", "profiles.py", "mac-job.sh", "run-project.sh"]:
        shutil.copy2(SOURCE / name, APP / name)
    save(ROOT / "config.json", config)
    cli = Path.home() / ".local/bin/deck-runner-mac"
    cli.parent.mkdir(exist_ok=True, parents=True)
    cli.write_text("#!/bin/sh\nexec "+shlex.join([sys.executable, str(APP / "mac_worker.py")])+' "$@"\n')
    cli.chmod(0o700)
    PLIST.write_bytes(plistlib.dumps(dict(
        Label=LABEL, ProgramArguments=[sys.executable, str(APP / "mac_worker.py"), "serve"],
        EnvironmentVariables=dict(PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"),
        ProcessType="Background", RunAtLoad=True, KeepAlive=True, ThrottleInterval=15,
        StandardErrorPath=str(ROOT / "worker.log"), Umask=0o077)))
    subprocess.run(["launchctl", "bootstrap", DOMAIN, str(PLIST)], check=True)
    print("Auxiliar instalado. Consulte deck-runner-mac status.")


if __name__ == "__main__":
    if sys.platform != "darwin" or sys.version_info < (3, 11):
        raise SystemExit("Requer macOS e Python 3.11+.")
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("projects", nargs="+")
    parser.add_argument("--audio", action="append", default=[])
    args = parser.parse_args()
    install(configure(args.projects, args.audio))
