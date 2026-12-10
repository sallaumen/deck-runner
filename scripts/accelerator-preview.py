#!/usr/bin/env python3
"""Live read-only accelerator console on the Mac; no Deck service restart required."""
import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from acceleratorctl import query
from server import Handler
from hardware_history import History


class LiveSource:
    """One cached SSH read per period; a single background sampler keeps history."""
    def __init__(self, history):
        self.history = history
        self.lock = threading.Lock()
        self.cache = {}

    def status(self, hours):
        with self.lock:
            now = time.monotonic()
            cached = self.cache.get(hours)
            if cached and now-cached[0] < 10:
                return cached[1]
            data = query('status', hours)
            self.cache[hours] = (time.monotonic(), data)
            return data

    def telemetry(self):
        with urllib.request.urlopen('http://127.0.0.1:4040/api/telemetry', timeout=3) as response:
            data = json.load(response)
        data.update(self.status(24).get('hardware', {}))
        return data

    def sample(self):
        while True:
            try:
                self.history.record(self.telemetry())
            except Exception:
                pass
            time.sleep(10)


class LivePreview(Handler):
    def do_GET(self):
        if not self.valid_host():
            return self.send("Invalid host", code=403)
        url = urllib.parse.urlsplit(self.path)
        try:
            if url.path == '/api/accelerators':
                values = urllib.parse.parse_qs(url.query).get('hours', ['24'])
                if len(values) != 1 or values[0] not in ('6', '24', '168'):
                    return self.send('Unsupported period', code=400)
                return self.send(json.dumps(self.server.source.status(int(values[0])), allow_nan=False), 'application/json')
            if url.path == '/api/hardware-history':
                values = urllib.parse.parse_qs(url.query, keep_blank_values=True).get('hours', ['1'])
                if len(values) != 1 or values[0] not in ('1', '6', '24', '168'):
                    return self.send('Unsupported period', code=400)
                return self.send(json.dumps(self.server.source.history.snapshot(int(values[0]))), 'application/json')
            if url.path == '/api/telemetry':
                return self.send(json.dumps(self.server.source.telemetry(), allow_nan=False), 'application/json')
            if url.path in ('/', '/accelerators'):
                return self.send((Path(__file__).resolve().parents[1] / 'web/accelerators.html').read_text().replace('href="/"', 'href="http://127.0.0.1:4040/"'))
            if url.path.startswith('/assets/'):
                return super().do_GET()
            return self.send('Not found', code=404)
        except Exception:
            return self.send('Station unavailable', code=503)

    def do_POST(self):
        return self.send('Read-only preview', code=405)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=4042)
    parser.add_argument('--history', type=Path, default=Path(tempfile.gettempdir()) / 'deck-runner-accelerator-preview.sqlite')
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), LivePreview) as server:
        server.source = LiveSource(History(args.history))
        threading.Thread(target=server.source.sample, daemon=True).start()
        print(f'Live console: http://127.0.0.1:{server.server_port}/accelerators', flush=True)
        server.serve_forever()
