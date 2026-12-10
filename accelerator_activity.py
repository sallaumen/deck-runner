"""Read-only bounded accelerator inventory and activity summary."""
from collections import Counter
import time

from accelerator import ACTIVE, ENGINES, TERMINAL, read_receipts

SCHEMA = "deck-runner.accelerators.v1"


def interval(row, start, end, now):
    if row.get(start) is None:
        return 0
    stop = row.get(end)
    if stop is None:
        stop = row.get("finished") or now
    return max(0, stop - row[start])


def snapshot(directory, hours=24, now=None):
    if hours not in (6, 24, 168):
        raise ValueError("unsupported accelerator history period")
    now = time.time() if now is None else now
    start = now - hours * 3600
    width = hours * 3600 / 24
    rows = read_receipts(directory, now)
    engines = []
    for engine in ENGINES:
        all_rows = [r for r in rows if r["engine"] == engine]
        active = [r for r in all_rows if r["state"] in ACTIVE]
        period = [r for r in all_rows if r.get("finished") is not None and r["finished"] >= start]
        counts = Counter(r["state"] for r in active + period)
        execution = [interval(r, "started", "returning_at", now) for r in period if r["started"] is not None]
        waiting = [interval(r, "waiting_at", "started", now) for r in period if r.get("waiting_at") is not None]
        buckets = [0.0] * 24
        for r in all_rows:
            if r["started"] is None:
                continue
            stop = r.get("returning_at") or r.get("finished") or now
            for i in range(24):
                buckets[i] += max(0, min(stop, start+(i+1)*width) - max(r["started"], start+i*width))
        engines.append(dict(engine=engine, active={s: counts[s] for s in ACTIVE},
                            completed={s: counts[s] for s in TERMINAL},
                            input_bytes=sum(r.get("input_bytes") or 0 for r in period),
                            output_bytes=sum(r.get("output_bytes") or 0 for r in period),
                            mean_execution_seconds=round(sum(execution)/len(execution), 2) if execution else None,
                            mean_queue_seconds=round(sum(waiting)/len(waiting), 2) if waiting else None,
                            execution_seconds=[round(v, 2) for v in buckets]))
    active = [r for r in rows if r["state"] in ACTIVE]
    recent = [r for r in rows if r["state"] in TERMINAL and r.get("finished") is not None and r["finished"] >= start][:50]
    return dict(schema=SCHEMA, observed_at=now, hours=hours, start=start, bucket_seconds=width,
                engines=engines, active=active, recent=recent)
