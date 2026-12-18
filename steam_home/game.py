"""Temporary game priority. Only the runner's user slice is adjusted."""
import os
from pathlib import Path
import time
import subprocess

UID = os.getuid()
RUNTIME = Path(f"/run/user/{UID}")
QUOTA = Path(f"/sys/fs/cgroup/user.slice/user-{UID}.slice/user@{UID}.service/decktests.slice/cpu.max")
BACKUP = RUNTIME / "deck-runner-original-quota"
LEASE = RUNTIME / "deck-runner-playing"


def atomic(path, text):
    temp = path.with_suffix(".tmp")
    temp.write_text(text)
    temp.replace(path)


def apply(value):
    # A direct cpu.max write is reset by systemd when Podman creates a child scope.
    # Update the manager too, without changing the installed slice file.
    quota, period = value.split()
    percent = "" if quota == "max" else f"{int(quota) * 100 / int(period):g}%"
    try:
        subprocess.run(["systemctl", "--user", "set-property", "--runtime",
                        "decktests.slice", "CPUQuota=" + percent],
                       timeout=3, check=True, stdout=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        # Retain protection on user sessions that do not expose SetUnitProperties.
        QUOTA.write_text(value)


def restore():
    LEASE.unlink(missing_ok=True)
    if not BACKUP.exists():
        return
    original, applied = BACKUP.read_text().splitlines()
    # Leave subsequent manual changes in place.
    if QUOTA.exists() and QUOTA.read_text().strip() == applied:
        apply(original)
    BACKUP.unlink(missing_ok=True)


def limit():
    current = QUOTA.read_text().strip()
    quota, period = current.split()
    ceiling = max(1000, (os.cpu_count() or 1) * int(period) // 2)
    if quota != "max" and int(quota) <= ceiling:
        return
    applied = f"{ceiling} {period}"
    atomic(BACKUP, current + "\n" + applied)
    apply(applied)
    if QUOTA.read_text().strip() != applied:
        raise OSError("CPU quota not applied")


def observe(playing):
    if playing is True:
        atomic(LEASE, str(time.monotonic()))
        limit()
    elif playing is False:
        restore()


if __name__ == "__main__":
    restore()
