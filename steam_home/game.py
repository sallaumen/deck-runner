"""Temporary game priority. Only the runner's user slice is adjusted."""
import os
from pathlib import Path
import time

UID = os.getuid()
RUNTIME = Path(f"/run/user/{UID}")
QUOTA = Path(f"/sys/fs/cgroup/user.slice/user-{UID}.slice/user@{UID}.service/decktests.slice/cpu.max")
BACKUP = RUNTIME / "deck-runner-original-quota"
LEASE = RUNTIME / "deck-runner-playing"


def atomic(path, text):
    temp = path.with_suffix(".tmp")
    temp.write_text(text)
    temp.replace(path)


def restore():
    LEASE.unlink(missing_ok=True)
    if not BACKUP.exists():
        return
    original, applied = BACKUP.read_text().splitlines()
    # Leave subsequent manual changes in place.
    if QUOTA.exists() and QUOTA.read_text().strip() == applied:
        QUOTA.write_text(original)
    BACKUP.unlink(missing_ok=True)


def limit():
    current = QUOTA.read_text().strip()
    quota, period = current.split()
    ceiling = max(1000, (os.cpu_count() or 1) * int(period) // 2)
    if quota != "max" and int(quota) <= ceiling:
        return
    applied = f"{ceiling} {period}"
    atomic(BACKUP, current + "\n" + applied)
    QUOTA.write_text(applied)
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
