"""Read-only Linux hardware sample for the station and its SSH-compatible clients."""
import json
import os
import re
from pathlib import Path
import shutil
import time

SCHEMA = "deck-runner.telemetry.v1"


def read_text(path):
    try:
        return path.read_text().strip()
    except (OSError, UnicodeError):
        return ""


def integer(path):
    try:
        return int(read_text(path))
    except ValueError:
        return None


def remaining_minutes(supply, status):
    if status not in ("Charging", "Discharging"):
        return None
    direct = integer(supply / ("time_to_full_now" if status == "Charging" else "time_to_empty_now"))
    if direct is not None and 0 < direct <= 48 * 3600:
        return max(1, round(direct / 60))
    # Use matching units (Wh/W or Ah/A). The rate is an instantaneous estimate.
    for amount, rate in (("energy", "power"), ("charge", "current")):
        now, speed = integer(supply / (amount + "_now")), integer(supply / (rate + "_now"))
        if now is None or now < 0 or not speed:
            continue
        if status == "Charging":
            full = integer(supply / (amount + "_full"))
            if full is None:
                continue
            now = full - now
        minutes = round(60 * now / abs(speed))
        if 0 < minutes <= 48 * 60:
            return minutes
    return None


def battery(supplies):
    try:
        entries = sorted(supplies.iterdir())
    except OSError:
        return None
    power = []
    batteries = []
    for entry in entries:
        if read_text(entry / "scope") == "Device":
            continue
        kind = read_text(entry / "type")
        if kind == "Battery" and integer(entry / "present") != 0:
            batteries.append(entry)
        elif kind and kind != "Battery":
            online = integer(entry / "online")
            if online in (0, 1):
                power.append(bool(online))
    # Avoid selecting a paired controller when BAT0/BAT1 or a system pack exists.
    batteries.sort(key=lambda p: (read_text(p / "scope") != "System", not p.name.startswith("BAT")))
    if not batteries:
        return None
    pack = batteries[0]
    pct, status = integer(pack / "capacity"), read_text(pack / "status")
    states = {"Charging": "charging", "Discharging": "discharging", "Full": "full", "Not charging": "idle"}
    return dict(percent=pct if pct is not None and 0 <= pct <= 100 else None,
                status=states.get(status, "unknown"), external_power=any(power) if power else None,
                minutes=remaining_minutes(pack, status))


def memory(path):
    fields = {}
    for line in read_text(path).splitlines():
        parts = line.split()
        if len(parts) == 3 and parts[0] in ("MemTotal:", "MemAvailable:") and parts[2] == "kB" and parts[1].isdigit():
            fields[parts[0]] = int(parts[1]) * 1024
    total, available = fields.get("MemTotal:"), fields.get("MemAvailable:")
    if total is not None and available is not None and available > total:
        available = None
    return total, available


def amd_device(drm):
    try:
        cards = [p / "device" for p in drm.iterdir() if re.fullmatch(r"card[0-9]+", p.name)
                 and read_text(p / "device" / "vendor") == "0x1002"]
    except OSError:
        return None
    if not cards:
        return None
    cards.sort(key=lambda p: (read_text(p / "boot_vga") != "1", int(p.parent.name[4:])))
    return cards[0]


def gpu(drm=Path("/sys/class/drm")):
    """AMD's real driver counters; prefer the boot GPU and ignore connectors."""
    unknown = dict(gpu_percent=None, gpu_vram_used=None, gpu_vram_total=None,
                   gpu_gtt_used=None, gpu_gtt_total=None)
    device = amd_device(drm)
    if device is None:
        return unknown
    busy = integer(device / "gpu_busy_percent")
    result = dict(unknown, gpu_percent=busy if busy is not None and 0 <= busy <= 100 else None)
    for kind in ("vram", "gtt"):
        used = integer(device / ("mem_info_" + kind + "_used"))
        total = integer(device / ("mem_info_" + kind + "_total"))
        result["gpu_" + kind + "_total"] = total if total is not None and total > 0 else None
        result["gpu_" + kind + "_used"] = (used if used is not None and used >= 0
                                             and (total is None or used <= total) else None)
    return result


def accelerator_hardware(drm=Path("/sys/class/drm")):
    """AMD video-engine counter plus labeled hardware measurements; no estimates."""
    result = dict(vcn_percent=None, gpu_temperature_c=None, gpu_clock_mhz=None, amd_slow_ppt_w=None)
    device = amd_device(drm)
    if device is None:
        return result
    vcn = integer(device / "vcn_busy_percent")
    if vcn is not None and 0 <= vcn <= 100:
        result["vcn_percent"] = vcn
    for h in sorted((device / "hwmon").glob("hwmon*")):
        if read_text(h / "name") != "amdgpu":
            continue
        specs = (("temp", "edge", "input", "gpu_temperature_c", 1000, -40, 150),
                 ("freq", "sclk", "input", "gpu_clock_mhz", 1000000, 0, 10000),
                 ("power", "slowPPT", "average", "amd_slow_ppt_w", 1000000, 0, 500))
        for prefix, label, kind, key, divisor, low, high in specs:
            for field in h.glob(prefix + "*_label"):
                if read_text(field) != label:
                    continue
                raw = integer(field.with_name(field.name.removesuffix("label") + kind))
                if raw is not None and low <= raw/divisor <= high:
                    result[key] = round(raw/divisor, 2)
                    break
    return result


def cpu_ticks(path="/proc/stat"):
    with open(path) as source:
        fields = source.readline().split()
    if len(fields) < 6 or fields[0] != "cpu":
        raise ValueError("Invalid aggregate CPU counter")
    ticks = [int(value) for value in fields[1:9]]  # guest ticks are already counted in user/nice
    return sum(ticks) - ticks[3] - ticks[4], sum(ticks)


def brief_cpu():
    try:
        busy, total = cpu_ticks()
        time.sleep(0.25)
        end_busy, end_total = cpu_ticks()
        if end_total > total and 0 <= end_busy - busy <= end_total - total:
            return round(100 * (end_busy - busy) / (end_total - total))
    except (OSError, ValueError):
        pass
    return None


def sample(root, cpu=brief_cpu, meminfo=Path("/proc/meminfo"), supplies=Path("/sys/class/power_supply"),
           drm=Path("/sys/class/drm")):
    total, available = memory(meminfo)
    try:
        disk = shutil.disk_usage(root)
    except OSError:
        disk = None
    return dict(schema=SCHEMA, cpu_percent=cpu(), memory_total=total, memory_available=available,
                disk_free=disk.free if disk else None, disk_total=disk.total if disk else None,
                battery=battery(supplies), **gpu(drm), **accelerator_hardware(drm))


if __name__ == "__main__":
    root = Path(os.environ.get("DECK_RUNNER_HOME", Path.home() / ".local/share/deck-runner"))
    print(json.dumps(sample(root), allow_nan=False))
