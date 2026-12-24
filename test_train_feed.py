import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import train_feed
import trem


class FeedTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(trem, HOME=self.root, BOARD=self.root))
        self.folder = self.root / "colmex/live"
        self.folder.mkdir(parents=True)
        self.row = {
            "branch": "feature",
            "sha": "a" * 40,
            "risk": "[revisar] private-text",
            "author": "who",
        }
        self.data = {
            "project": "colmex",
            "created": time.time(),
            "replay": False,
            "version": trem.VERSION,
            "state": "green",
            "completed": time.time(),
            "head": "b" * 40,
            "base": "c" * 40,
            "tree": "d" * 40,
            "cars": [self.row],
            "results": {
                name: {
                    "command": cmd,
                    "status": "ok",
                    "head": "b" * 40,
                    "tree": "d" * 40,
                    "log": "/private/path",
                }
                for name, _, cmd in trem.steps("colmex")
            },
        }

    def read(self):
        (self.folder / "current.json").write_text(json.dumps(self.data))
        raw = train_feed.snapshot()
        for x in (b"private", b"who", b"evidence"):
            self.assertNotIn(x, raw)
        return json.loads(raw)[1][0]

    def test_invalid_expired_and_unreviewed_receipts(self):
        self.assertEqual(self.read()["state"], "review")
        self.data["reviews"] = {
            "feature": {
                "by": "other",
                "evidence": "private",
                "sha": "a" * 40,
                "head": "b" * 40,
            }
        }
        self.assertEqual(self.read()["state"], "green")
        self.data["results"].pop("suite")
        self.assertEqual(self.read()["state"], "blocked")
        self.data["completed"] = 0
        self.assertEqual(self.read()["state"], "expired")
        self.data["replay"] = True
        self.assertEqual(self.read()["state"], "blocked")

    def test_lost_worker_is_not_running(self):
        self.data.update(state="running", active="suite")
        self.data["results"].pop("suite")
        self.assertEqual(self.read()["state"], "blocked")
        with trem.locked(self.folder / "integrator.lock"):
            self.assertEqual(self.read()["steps"][-1]["state"], "running")

    def test_future_batch_is_separate_and_red_stays_visible(self):
        (self.root / "colmex.md").write_text(
            "12:00 | A | next@" + "e" * 40 + " | PRONTO | small | -\n"
        )
        self.data.update(state="failed")
        self.data["results"]["suite"].update(
            status="failed", touched={"test/a.exs:1": ["feature"]}
        )
        self.assertEqual(self.read()["steps"][-1]["file"], "test/a.exs:1")
        self.assertEqual(
            json.loads(train_feed.snapshot())[1][1]["cars"][0]["branch"], "next"
        )
