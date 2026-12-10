"""Requests and occupied worker time for registered projects, in equal time buckets."""

from collections import defaultdict
from datetime import timedelta

BUCKETS = 24
PERIODS = (6, 24)


class QueueHistory:
    """Reconstruct all queue transitions from the durable job timestamps."""

    def __init__(self, start, end, width):
        self.start, self.end, self.width = start, end, width
        self.events = defaultdict(lambda: [0, 0])
        self.series = {key: [0] * BUCKETS for key in
                       ("arrivals", "started", "finished", "queued", "running",
                        "queued_peak", "running_peak")}

    def flow(self, key, timestamp):
        if timestamp is not None and self.start <= timestamp < self.end:
            self.series[key][int((timestamp - self.start) // self.width)] += 1

    def interval(self, kind, left, right):
        left, right = max(self.start, left), min(self.end, right)
        if left < right:
            self.events[left][kind] += 1
            self.events[right][kind] -= 1

    def add(self, created, started, finished, state):
        self.flow("arrivals", created)
        self.flow("started", started)
        self.flow("finished", finished)
        # A cancellation before execution exits the queue without starting.
        if started is not None:
            self.interval(0, created, started)
            if finished is not None or state == "running":
                self.interval(1, started, self.end if finished is None else finished)
        elif finished is not None or state == "queued":
            self.interval(0, created, self.end if finished is None else finished)

    def result(self):
        # Combine simultaneous transitions before computing peaks. End samples
        # describe the instant immediately before the next bucket boundary.
        events = iter(sorted(self.events.items()))
        event = next(events, None)
        queued = running = 0
        for i in range(BUCKETS):
            left = self.start + i * self.width
            right = left + self.width
            while event is not None and event[0] <= left:
                queued += event[1][0]
                running += event[1][1]
                event = next(events, None)
            qp, rp = queued, running
            while event is not None and event[0] < right:
                queued += event[1][0]
                running += event[1][1]
                qp, rp = max(qp, queued), max(rp, running)
                event = next(events, None)
            self.series["queued"][i], self.series["running"][i] = queued, running
            self.series["queued_peak"][i], self.series["running_peak"][i] = qp, rp
        return self.series


def summarize(hours, end, projects, jobs):
    width = hours * 3600 // BUCKETS
    start = end - width * BUCKETS
    series = {
        name: dict(name=name, color=color, requests=[0] * BUCKETS, seconds=[0.0] * BUCKETS)
        for name, color in projects
    }
    queue = QueueHistory(start, end, width)
    for name, created, started, finished, state in jobs:
        queue.add(created, started, finished, state)
        row = series.get(name)
        if row is None:
            continue
        if start <= created < end:
            row["requests"][int((created - start) // width)] += 1
        if started is None or (finished is None and state != "running"):
            continue
        left = max(start, started)
        right = min(end, end if finished is None else finished)
        while left < right:
            i = int((left - start) // width)
            boundary = min(right, start + (i + 1) * width)
            row["seconds"][i] += boundary - left
            left = boundary
    for row in series.values():
        row["seconds"] = [round(value, 3) for value in row["seconds"]]
    return dict(start=start, end=end, bucket_seconds=width, projects=list(series.values()),
                queue=queue.result())


def from_database(connection, hours, end):
    start = end - hours * 3600
    # Include a run that started before the window, and a queue entry that never ran.
    # The dashboard's short list of recent results cannot answer either question reliably.
    projects = connection.execute("""
        SELECT name, rowid - 1 FROM projects
        WHERE coalesce(json_extract(config, '$.enabled'), 1) = 1 ORDER BY rowid
    """)
    jobs = connection.execute("""
        SELECT json_extract(meta, '$.project'), created, started, finished, state
        FROM jobs WHERE id IN (
            SELECT id FROM jobs WHERE created >= ? AND created < ?
            UNION SELECT id FROM jobs WHERE finished >= ? AND created < ?
            UNION SELECT id FROM jobs WHERE finished IS NULL AND state IN ('queued', 'running') AND created < ?
        )
    """, (start, end, start, end, end))
    return summarize(hours, end, projects, jobs)


def weekly(connection, today):
    """UTC daily submission counts; days before the first receipt are unknown."""
    start = today - timedelta(days=83)
    first = connection.execute("SELECT date(min(created), 'unixepoch') FROM jobs").fetchone()[0]
    days = dict(connection.execute("""
        SELECT date(created, 'unixepoch'), count(*) FROM jobs
        WHERE created >= unixepoch(?) AND created < unixepoch(?, '+1 day')
        GROUP BY date(created, 'unixepoch')
    """, (start.isoformat(), today.isoformat())))
    return dict(today=today.isoformat(), start=start.isoformat(), first=first, days=days)
