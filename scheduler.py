"""Conservative, history-aware admission above the nominal test pool."""

import json
import math
from pathlib import Path
import time

from profiles import DEFAULT_MIB, MIB

HISTORY_DAYS = 14
HISTORY_LIMIT = 8
MIN_SAMPLES = 3
MARGIN_MIB = 256
QUANTUM_MIB = 128
MAX_HOST_DISCOUNT_MIB = 1024  # Shared by all active tasks, never per container.


def budget_mib(meta):
    return meta.get("budget_mib", DEFAULT_MIB)


def padded_mib(peak):
    return math.ceil((peak * 1.25 / MIB + MARGIN_MIB) / QUANTUM_MIB) * QUANTUM_MIB


def estimate(connection, meta, now=None):
    """Use the maximum recent successful peak for the exact project/command.

    Explicit cancellations are not failed tests. Keep their measured peaks
    as a floor without counting them towards the required successes.
    Drop unstarted queue cancellations before limiting the sample window.
    Aligned command arguments distinguish focused tests and coverage/lint.
    The estimate is not a change to the user's container memory limit.
    """
    budget = budget_mib(meta)
    if budget <= DEFAULT_MIB or not isinstance(meta.get("command"), list):
        return budget
    cutoff = (time.time() if now is None else now) - HISTORY_DAYS * 86400
    rows = connection.execute("""
        SELECT state, peak, cancel, exit_code FROM jobs
        WHERE json_extract(meta,'$.project') = ?
          AND json_extract(meta,'$.command') = ?
          AND json_extract(meta,'$.executor') IS NOT 'mac' AND finished >= ?
          AND NOT (state='cancelled' AND cancel=1 AND started IS NULL
                   AND peak=0 AND exit_code IS NULL)
        ORDER BY finished DESC, id DESC LIMIT ?
    """, (meta["project"], json.dumps(meta["command"], separators=(",", ":")),
          cutoff, HISTORY_LIMIT)).fetchall()
    successes = 0
    peak = 0
    for state, measured, cancelled, code in rows:
        if state == "passed" and measured > 0:
            successes += 1
        elif state != "cancelled" or not cancelled or code == 137:
            return budget
        peak = max(peak, measured)
    if successes < MIN_SAMPLES:
        return budget
    return min(budget, max(DEFAULT_MIB, padded_mib(peak)))


def reservation_mib(meta, used=0):
    """An active reservation never goes below its forecast or padded live use."""
    budget = budget_mib(meta)
    estimate = meta.get("reservation_mib", budget)
    if type(estimate) is not int or not DEFAULT_MIB <= estimate <= budget:
        estimate = budget
    return min(budget, max(estimate, padded_mib(used)))


def pressure_avg(path, category, window):
    try:
        for line in Path(path).read_text().splitlines():
            name, *fields = line.split()
            if name == category:
                value = float(dict(field.split("=", 1) for field in fields)[window])
                return value if math.isfinite(value) and 0 <= value <= 100 else None
    except (OSError, ValueError, KeyError):
        pass
    return None


def pressure():
    return dict(cpu_some_avg60=pressure_avg("/proc/pressure/cpu", "some", "avg60"),
                memory_full_avg10=pressure_avg("/proc/pressure/memory", "full", "avg10"))


def permits_elastic(sample):
    cpu, memory = sample["cpu_some_avg60"], sample["memory_full_avg10"]
    # PSI measures time stalled waiting for a resource, not just utilization.
    # Missing telemetry or sustained contention never enables extra admission.
    return cpu is not None and memory is not None and cpu < 25 and memory < 1


class CpuGuard:
    """Use whole windows, not the cadence of HTTP status requests."""
    def __init__(self):
        self.samples = []
        self.blocked = False

    def sample(self, now, usage):
        if usage is None or (self.samples and now - self.samples[-1][0] > 6):
            self.samples.clear()
            self.blocked = False
        if usage is None:
            return False
        self.samples.append((now, usage))
        window = 15 if self.blocked else 10
        while len(self.samples) > 1 and self.samples[1][0] <= now-window:
            self.samples.pop(0)
        if now - self.samples[0][0] >= window:
            average = sum(x for _, x in self.samples) / len(self.samples)
            if (self.blocked and average < 85) or (not self.blocked and average >= 95):
                self.blocked = not self.blocked
                self.samples = [(now, usage)]
        return self.blocked
