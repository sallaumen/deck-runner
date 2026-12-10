#!/usr/bin/env python3
"""Live read-only accelerator console on the Mac; no Deck service restart required."""
import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import urllib.parse
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from acceleratorctl import query
from server import Handler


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
                return self.send(json.dumps(query('status', int(values[0])), allow_nan=False), 'application/json')
            if url.path == '/api/telemetry':
                with urllib.request.urlopen('http://127.0.0.1:4040/api/telemetry', timeout=3) as response:
                    return self.send(response.read(), 'application/json')
            if url.path in ('/', '/accelerators'):
                return self.send((Path(__file__).resolve().parents[1] / 'web/accelerators.html').read_text())
            if url.path in ('/assets/accelerators.css', '/assets/accelerators.js'):
                return super().do_GET()
            return self.send('Not found', code=404)
        except Exception:
            return self.send('Station unavailable', code=503)

    def do_POST(self):
        return self.send('Read-only preview', code=405)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=4042)
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), LivePreview) as server:
        print(f'Live console: http://127.0.0.1:{args.port}/accelerators', flush=True)
        server.serve_forever()
