"""Bounded, independent time series of actual station measurements."""
from contextlib import closing
import math
from pathlib import Path
import sqlite3
import time

FIELDS = ('cpu_percent', 'gpu_percent', 'vcn_percent', 'gpu_temperature_c', 'running', 'queued')
HOURS = (1, 6, 24, 168)
RETENTION = 7 * 3600 * 24
STEP = 10


def number(value, low, high):
    return value if type(value) in (int, float) and math.isfinite(value) and low <= value <= high else None


class History:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as c, c:
            c.execute('CREATE TABLE IF NOT EXISTS samples (at INTEGER PRIMARY KEY, cpu_percent REAL, gpu_percent REAL, vcn_percent REAL, gpu_temperature_c REAL, running INTEGER, queued INTEGER)')

    def connect(self):
        return sqlite3.connect(self.path, timeout=3)

    def record(self, telemetry, now=None):
        at = int(time.time() if now is None else now) // STEP * STEP
        runner = telemetry.get('runner') or {}
        values = [number(telemetry.get(k), 0, 100) for k in FIELDS[:3]]
        values.append(number(telemetry.get('gpu_temperature_c'), -40, 150))
        values.extend(number(runner.get(k), 0, 100000) for k in FIELDS[-2:])
        with closing(self.connect()) as c, c:
            c.execute('INSERT OR IGNORE INTO samples VALUES (?,?,?,?,?,?,?)', (at, *values))
            c.execute('DELETE FROM samples WHERE at < ?', (at - RETENTION,))

    def snapshot(self, hours, now=None):
        if hours not in HOURS:
            raise ValueError('unsupported hardware history period')
        now = int(time.time() if now is None else now)
        width = hours * 3600 // 60
        # Align intervals to stable boundaries, retain the current partial interval.
        end = (now // width + 1) * width
        start = end - 60 * width
        fields = ','.join('avg(' + k + '),max(' + k + '),count(' + k + ')' for k in FIELDS)
        with closing(self.connect()) as c:
            rows = c.execute(f'SELECT (at-?)/? AS bucket,count(*),{fields} FROM samples WHERE at>=? AND at<=? GROUP BY bucket', (start, width, start, now)).fetchall()
        series = {k: {'mean': [None]*60, 'peak': [None]*60, 'count': [0]*60} for k in FIELDS}
        counts = [0]*60
        for bucket, count, *values in rows:
            counts[bucket] = count
            for i, k in enumerate(FIELDS):
                mean, peak, n = values[i*3:i*3+3]
                for label, v in [('mean', mean), ('peak', peak), ('count', n)]:
                    series[k][label][bucket] = round(v, 2) if v is not None else None
        return dict(schema='deck-runner.hardware-history.v1', observed_at=now, start=start, bucket_seconds=width,
                    sample_seconds=STEP, sample_counts=counts, series=series)

    def collect(self, sample, stop, interval=STEP):
        while not stop.is_set():
            try:
                self.record(sample())
            except (OSError, sqlite3.Error, ValueError):
                pass  # A broken sensor or disk never interrupts the executor.
            stop.wait(interval)
