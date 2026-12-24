#!/usr/bin/env python3
"""Install the Mac's train dashboard publisher separately from the runner."""

import os
import plistlib
import subprocess
import sys
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1]
LABEL = "io.github.deck-runner.train-feed"
TARGET = Path.home() / ".local/lib/deck-runner-trains"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")


def install():
    if sys.platform != "darwin" or sys.version_info < (3, 11):
        raise SystemExit("Requer macOS e Python 3.11+.")
    cli = Path.home() / ".local/bin/trem"
    if not cli.is_file() or cli.read_bytes() != (SOURCE / "trem.py").read_bytes():
        raise SystemExit("Confira a versão de ~/.local/bin/trem antes de instalar.")
    if PLIST.exists() or TARGET.exists():
        raise SystemExit("Publicador já instalado. Preserve o agente existente.")
    TARGET.mkdir(parents=True, mode=0o700)
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    domain = f"gui/{os.getuid()}"
    try:
        (TARGET / "trem.py").symlink_to(cli)
        for name in ("settings.py", "train_feed.py"):
            (TARGET / name).write_bytes((SOURCE / name).read_bytes())
        spec = {
            "Label": LABEL,
            "ProgramArguments": [sys.executable, "-B", str(TARGET / "train_feed.py")],
            "RunAtLoad": True,
            "ProcessType": "Background",
            "StartInterval": 30,
        }
        with tempfile.NamedTemporaryFile(dir=PLIST.parent, delete=False) as f:
            plistlib.dump(spec, f)
        Path(f.name).replace(PLIST)
        subprocess.run(["launchctl", "bootstrap", domain, str(PLIST)], check=True)
    except Exception:
        PLIST.unlink(missing_ok=True)
        for name in ("settings.py", "train_feed.py", "trem.py"):
            (TARGET / name).unlink(missing_ok=True)
        TARGET.rmdir()
        raise


if __name__ == "__main__":
    install()
