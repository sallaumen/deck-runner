"""Install or remove only the optional Game Mode companion, as the Deck user."""

import argparse
import os
import subprocess
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
DEST = Path.home() / ".local/share/deck-runner/steam-home"
UNIT = "deck-runner-home.service"
TARGET = "gamescope-session.target"
SERVICE = Path.home() / ".config/systemd/user" / UNIT
FILES = [SOURCE / "bridge.py", SOURCE / "home.js", SOURCE / "game.py",
         SOURCE.parent / "web/icon.svg", SOURCE.parent / "web/station-scene.webp"]


def systemctl(*args, check=True):
    return subprocess.run(["systemctl", "--user", *args], check=check).returncode


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as staging:
        staging.write(data)
    os.replace(staging.name, path)


def install(game_mode=None):
    subprocess.run(["/usr/bin/python3", "-I", "-c", "import aiohttp"], check=True)
    subprocess.run(["systemctl", "--user", "cat", TARGET], check=True, stdout=subprocess.DEVNULL)
    files = {DEST / item.name: item.read_bytes() for item in FILES}
    files[SERVICE] = (SOURCE / UNIT).read_bytes()
    for path, contents in files.items():
        put(path, contents)
    if game_mode is True:
        put(DEST / "game-mode", b"1")
    elif game_mode is False:
        (DEST / "game-mode").unlink(missing_ok=True)
    systemctl("daemon-reload")
    systemctl("enable", UNIT)
    if systemctl("is-active", "--quiet", TARGET, check=False) == 0:
        systemctl("restart", UNIT)
        print("Resumo instalado. Confira a Home do Steam.")
    else:
        print("Resumo instalado. Ativação na próxima entrada no Modo Jogo.")


def uninstall():
    if SERVICE.exists():
        systemctl("disable", "--now", UNIT)
        SERVICE.unlink()
    (DEST / "game-mode").unlink(missing_ok=True)
    for item in FILES:
        (DEST / item.name).unlink(missing_ok=True)
    if DEST.is_dir() and not any(DEST.iterdir()):
        DEST.rmdir()
    systemctl("daemon-reload")
    print("Resumo removido. O executor e o atalho foram preservados.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uninstall", action="store_true")
    parser.add_argument("--game-mode", action=argparse.BooleanOptionalAction,
                        help="Limita os testes ao jogar e prefere o Mac já autorizado")
    args = parser.parse_args()
    if os.geteuid() == 0:
        parser.error("Execute como o usuário do Deck, sem sudo.")
    uninstall() if args.uninstall else install(args.game_mode)
