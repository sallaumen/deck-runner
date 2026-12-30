import contextlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

import server

# Stands in for podman: image inspect prints an ID, run executes $FAKE_RUN, rm executes $FAKE_RM.
FAKE_PODMAN = """#!/bin/sh
case "$1" in
  image) echo 0123456789abcdef0123456789abcdef ;;
  run) eval "$FAKE_RUN" ;;
  rm) eval "${FAKE_RM:-:}" ;;
esac
"""


class ExecuteOutcomeTest(unittest.TestCase):
    """The executor's final state is what agents report as the test result."""

    def setUp(self):
        temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(server, "ROOT", temp / "station"))
        space = server.shutil.disk_usage(temp)._replace(free=64 * server.GIB)
        self.enterContext(patch.object(server.shutil, "disk_usage", return_value=space))
        bin_dir = temp / "bin"
        bin_dir.mkdir()
        (bin_dir / "podman").write_text(FAKE_PODMAN)
        (bin_dir / "podman").chmod(0o755)
        self.enterContext(patch.dict(os.environ, PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}"))
        server.register(dict(name="alpha", common="/repos/alpha", profile="python", db_user="test", port=5434))
        source = temp / "source"
        git = ["git", "-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"]
        subprocess.run([*git, "init", "-q", str(source)], check=True)
        (source / "test_ok.py").write_text("pass\n")
        subprocess.run([*git, "-C", str(source), "add", "."], check=True)
        subprocess.run([*git, "-C", str(source), "commit", "-qm", "base"], check=True)
        self.bundle = temp / "snapshot.bundle"
        subprocess.run(["git", "-C", str(source), "bundle", "create", "-q", str(self.bundle), "HEAD"],
                       check=True, capture_output=True)

        def rev(name):
            return subprocess.check_output(["git", "-C", str(source), "rev-parse", name], text=True).strip()

        self.commit, self.tree = rev("HEAD"), rev("HEAD^{tree}")

    def run_job(self, job, fake_run, *, timeout=60, cancel=0, tree=None, fake_rm=":", command=None, lane=0):
        folder = server.ROOT / "jobs" / job
        folder.mkdir(parents=True)
        (folder / "snapshot.bundle").write_bytes(self.bundle.read_bytes())
        meta = dict(project="alpha", command=command or ["python3", "-m", "unittest"], timeout=timeout, lane=lane,
                    owner="test", label="outcome", source_commit=self.commit,
                    snapshot_commit=self.commit, tree=tree or self.tree)
        with contextlib.closing(server.db()) as c, c:
            c.execute("INSERT INTO jobs(id,meta,state,created,started,cancel) VALUES(?,?,?,?,?,?)",
                      (job, json.dumps(meta), "running", 1, 1, cancel))
        with patch.dict(os.environ, FAKE_RUN=fake_run, FAKE_RM=fake_rm):
            server.execute(job)
        return server.jobrow(job)

    def test_mix_reuses_the_container_path_and_lane_across_distinct_snapshots(self):
        server.register(dict(name="alpha", common="/repos/alpha", profile="mix", db_user="test",
                             port=5434, update=True))
        for job in ("aa0000000001", "aa0000000002"):
            row = self.run_job(job, 'printf "%s\\n" "$@"')
            self.assertEqual(row["state"], "passed")
            argv = (server.ROOT/"jobs"/job/"output.log").read_text().splitlines()
            self.assertIn(str(server.ROOT/"worktrees"/job)+":/work:rw", argv)
            self.assertIn("MIX_TEST_PARTITION=_deck_0", argv)
            self.assertEqual(argv[argv.index("-w")+1], "/work")
            self.assertTrue(any(a.endswith("-0/_build:/work/_build:rw") for a in argv))
            self.assertTrue(any(a.endswith("-0/deps:/work/deps:rw") for a in argv))

    def test_mix_assets_gate_uses_node_runtime_without_mix_cache(self):
        server.register(dict(name="alpha", common="/repos/alpha", profile="mix",
                             db_user="test", port=5434, update=True))
        command = ["npm", "test", "--prefix", "assets"]
        job = "a90000000001"
        row = self.run_job(job, 'printf "%s\\n" "$@"', command=command)
        self.assertEqual(row["state"], "passed")
        args = (server.ROOT / "jobs" / job / "output.log").read_text().splitlines()
        self.assertIn("DECK_PROFILE=node", args)
        self.assertIn("DECK_MIX_ASSETS_GATE=1", args)
        self.assertIn("--user=1000", args)
        self.assertFalse(any(a.endswith("/deps:rw") or a.endswith("/_build:rw") for a in args))
        self.assertEqual(args[args.index("/deck-test")+1:args.index("/deck-test")+5], command)
        self.assertEqual(json.loads(row["meta"])["command"], command)

    def test_node_job_with_assets_prefix_keeps_original_runtime_environment(self):
        server.register(dict(name="alpha", common="/repos/alpha", profile="node",
                             db_user="test", port=5434, update=True))
        command = ["npm", "test", "--prefix", "assets"]
        job = "a90000000005"
        row = self.run_job(job, 'printf "%s\\n" "$@"', command=command)
        self.assertEqual(row["state"], "passed")
        args = (server.ROOT / "jobs" / job / "output.log").read_text().splitlines()
        self.assertIn("DECK_PROFILE=node", args)
        self.assertNotIn("DECK_MIX_ASSETS_GATE=1", args)

    def test_coveralls_has_a_fresh_container_partition_and_lane_cache(self):
        server.register(dict(name="alpha", common="/repos/alpha", profile="mix",
                             db_user="test", port=5434, update=True))
        command = ["mix", "coveralls", "--warnings-as-errors"]
        for lane, job in enumerate(("a90000000002", "a90000000003")):
            row = self.run_job(job, 'printf "%s\\n" "$@"', command=command, lane=lane)
            self.assertEqual(row["state"], "passed")
            args = (server.ROOT / "jobs" / job / "output.log").read_text().splitlines()
            for flag in ("DECK_PROFILE=mix", "DECK_DB_USER=test", "DECK_DB_PORT=5434",
                         f"MIX_TEST_PARTITION=_deck_{lane}", "--user=0", "deck-job-"+job):
                self.assertIn(flag, args)
            self.assertIn(str(server.ROOT/"worktrees"/job)+":/work:rw", args)
            self.assertTrue(any(a.endswith(f"-{lane}/_build:/work/_build:rw") for a in args))
            self.assertTrue(any(a.endswith(f"-{lane}/deps:/work/deps:rw") for a in args))
            self.assertEqual(args[args.index("/deck-test")+1:args.index("/deck-test")+4], command)
            self.assertEqual(json.loads(row["meta"])["command"], command)
            # Database storage stays in the disposable container, not a host volume.
            self.assertFalse(any(":/var/lib/postgresql" in a for a in args))

        failed = self.run_job("a90000000004",
                              'printf "18 tests, 0 failures\\n[TOTAL] 91.2%%\\n"; exit 3',
                              command=command)
        self.assertEqual((failed["state"], failed["exit_code"]), ("failed", 3))
        self.assertEqual(server.job_test_summary(command, server.ROOT / "jobs" / "a90000000004" / "output.log"),
                         "18 tests, 0 failures · coverage 91.2%")

    def test_exit_code_decides_passed_or_failed(self):
        passed = self.run_job("a00000000001", "exit 0")
        failed = self.run_job("a00000000002", "exit 3")
        self.assertEqual((passed["state"], passed["exit_code"]), ("passed", 0))
        self.assertEqual((failed["state"], failed["exit_code"]), ("failed", 3))
        log = (server.ROOT / "jobs" / "a00000000002" / "output.log").read_text()
        self.assertIn("Executor result: failed; exit code: 3", log)
        self.assertFalse((server.ROOT / "jobs" / "a00000000001" / "snapshot.bundle").exists())

    def test_cancel_and_timeout_never_report_a_pass(self):
        cancelled = self.run_job("b00000000001", "sleep 1; exit 0", cancel=1)
        timed_out = self.run_job("b00000000002", "sleep 3; exit 0", timeout=1)
        self.assertEqual(cancelled["state"], "cancelled")
        self.assertEqual(timed_out["state"], "timeout")

    def test_slow_podman_stop_still_records_the_cancellation(self):
        # Seen on the Deck: a cancelled job was reported as "timeout" when podman was slow.
        with patch.object(server, "STOP_GRACE", 1):
            started = time.monotonic()
            lingering = self.run_job("d00000000001", "exec sleep 30", cancel=1)
            hung_rm = self.run_job("d00000000002", "exec sleep 30", cancel=1, fake_rm="exec sleep 30")
        self.assertEqual((lingering["state"], hung_rm["state"]), ("cancelled", "cancelled"))
        self.assertIsNotNone(hung_rm["finished"])
        self.assertLess(time.monotonic() - started, 15)

    def test_snapshot_identity_mismatch_fails_before_running(self):
        row = self.run_job("c00000000001", "exit 0", tree="f" * 40)
        self.assertEqual(row["state"], "failed")
        self.assertIn("Snapshot identity mismatch", row["error"])


if __name__ == "__main__":
    unittest.main()
