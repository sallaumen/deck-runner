import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import mac_lanes as m
import trem


class LanesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = self.tmp / "slots"
        self.sample = {"load": 0, "free": 70, "beams": []}
        self.enterContext(patch.object(m, "sensors", return_value=self.sample))
        self.enterContext(patch.object(m, "STATE", self.tmp))
        self.enterContext(patch.object(m, "BOARD", self.tmp))

    def test_budget(self):
        for load, free, worker, expected in [
            (5, 50, False, 3),
            (5, 50, True, 2),
            (18, 45, False, 2),
            (18, 45, True, 1),
            (41, 50, False, 1),
            (3, 17, False, 1),
            (0, None, False, 1),
        ]:
            self.assertEqual(m.budget(14, load, free, worker)[0], expected)
        self.assertEqual(m.budget(14, 0, 80, False, 1)[0], 1)

    def test_one_worktree_and_fifo_among_eligible(self):
        a, b, c = [Path("01.100." + key + ".front.wait.job") for key in "abc"]
        self.assertEqual(m.next_up([a], [a, b, c]), b)
        self.assertEqual(m.next_up([], [a, b, c]), a)
        info = {"limit": 1, "external": 6}
        self.assertFalse(m.admissible([], [b], b, info, 29))
        self.assertTrue(m.admissible([], [b], b, info, 30))
        self.assertFalse(m.admissible([a], [b], b, info, 100))
        (self.tmp / ".git").touch()
        self.assertEqual(m.workspace(self.tmp / "subdir"), self.tmp)

    def test_running_train_counts_once_even_at_zero_cpu(self):
        t = trem.Train("colmex", self.tmp, self.tmp / "train")
        root = t.root / "lanes"
        with t.local_gate():
            self.sample["beams"] = [["567", str(os.getpid())], ["222"]]
            s = m.status(root)
            self.assertEqual((s["running"], s["trains"], s["external"]), (1, 1, 1))
        self.assertEqual(m.status(root)["running"], 0)
        with patch.object(m, "lane") as lane:
            t.project = "beatgrid"
            with t.local_gate():
                lane.assert_not_called()

    def test_public_checkout_and_store_are_out_of_scope(self):
        self.assertFalse(m.scope(Path.home() / "projects/o_colmex"))
        self.assertFalse(m.scope(Path.home() / "Colmex/service"))
        self.assertTrue(
            m.scope(Path.home() / "projects/beatgrid/.claude/worktrees/frontend")
        )

    def test_exit_and_abrupt_death_reclaim_capacity(self):
        # Actual exec and OS locks, separate interpreter. No inherited test keys.
        code = """
from pathlib import Path
import sys, mac_lanes as m
root=Path(sys.argv[1])
m.capacity=lambda *_:dict(limit=1,external=0)
lane=m.lane
m.lane=lambda w:lane(w,root)
m.main(["--test", sys.executable, "-c", sys.argv[2]])
"""
        child = """
import json,os,sys
print(json.dumps([os.environ.get("FAKE_SECRET"),os.environ["MIX_ENV"],os.environ["ERL_FLAGS"]]),flush=True)
input()
sys.exit(17)
"""
        for kill in (False, True):
            with subprocess.Popen(
                [sys.executable, "-c", code, str(self.root), child],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                text=True,
                env=dict(os.environ, FAKE_SECRET="probe"),
            ) as p:
                try:
                    self.assertEqual(
                        json.loads(p.stdout.readline()), [None, "test", "+S 2:2"]
                    )
                    self.assertEqual(m.status(self.root)["running"], 1)
                    if kill:
                        p.kill()
                    else:
                        p.stdin.write("\n")
                        p.stdin.flush()
                    self.assertEqual(p.wait(timeout=10), -9 if kill else 17)
                finally:
                    if p.poll() is None:
                        p.kill()
            self.assertEqual(m.status(self.root)["running"], 0)
            self.assertFalse(list(self.root.glob("*.job")))

    def test_private_directory_required(self):
        self.root.mkdir(mode=0o700)
        link = self.tmp / "link"
        link.symlink_to(self.root)
        with self.assertRaises(PermissionError):
            m.status(link)

    def test_shim_strips_itself_and_honors_existing_scheduler_flags(self):
        with (
            patch.object(m, "scope", return_value=True),
            patch.dict(os.environ, PATH=f"{m.SHIM}:/usr/bin", ERL_FLAGS="+S 1:1"),
            patch.object(m, "lane") as lane,
            patch.object(os, "execvpe") as execute,
            patch.object(os, "nice"),
            patch.object(os, "set_inheritable"),
        ):
            execute.side_effect = SystemExit
            with self.assertRaises(SystemExit):
                m.main(["--mix", "phx.server"])
            lane.assert_not_called()
            with self.assertRaises(SystemExit):
                m.main(["--mix", "test", "file with spaces"])
            lane.assert_called_once()
            name, cmd, env = execute.call_args.args
            self.assertEqual(cmd, [name, "test", "file with spaces"])
            self.assertEqual(env["PATH"], "/usr/bin")
            self.assertEqual(env["ERL_FLAGS"], "+S 1:1")
