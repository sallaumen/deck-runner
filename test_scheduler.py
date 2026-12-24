import contextlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import scheduler
import server

MIB = scheduler.MIB
LOW = dict(cpu_some_avg60=4, memory_full_avg10=0)
HIGH = dict(cpu_some_avg60=50, memory_full_avg10=0)


class AdaptiveAdmissionTest(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(server, "ROOT", Path(temp)))
        space = server.shutil.disk_usage(temp)._replace(free=64 * server.GIB)
        self.enterContext(patch.object(server.shutil, "disk_usage", return_value=space))
        self.enterContext(patch.object(server, "available_memory", return_value=12 * 1024 * MIB))
        self.enterContext(patch.object(server, "pool_budget", return_value=7680))
        self.enterContext(patch.object(server, "kernel_pool_budget", return_value=11264))
        self.headroom = self.enterContext(patch.object(server, "kernel_headroom", return_value=10 * 1024 * MIB))
        self.pressure = self.enterContext(patch.object(scheduler, "pressure", return_value=LOW))
        self.now = time.time()
        server.setting("slots", "[8, 6]")

    def insert(self, job, *, project="beatgrid", command=None, budget=5120,
               state="queued", peak=0, memory=0, created=None, finished=None, **extra):
        meta = dict(project=project, command=command or ["mix", "test"], budget_mib=budget, **extra)
        with contextlib.closing(server.db()) as c, c:
            c.execute("INSERT INTO jobs(id,meta,state,created,finished,peak,memory) VALUES(?,?,?,?,?,?,?)",
                      (job, json.dumps(meta), state, self.now if created is None else created,
                       finished, peak * MIB, memory * MIB))
        return meta

    def history(self, project="beatgrid", command=None, peaks=(1500, 1600, 1700), state="passed"):
        for i, peak in enumerate(peaks):
            self.insert(f"{project}-{i}-{state}", project=project, command=command, state=state,
                        peak=peak, finished=self.now - i - 5)

    def estimate(self, meta):
        with contextlib.closing(server.db()) as c:
            return scheduler.estimate(c, meta, self.now)

    def test_history_exact_command_and_project_with_margin(self):
        self.history()
        meta = self.insert("queued")
        self.assertEqual(self.estimate(meta), 2432)
        self.assertEqual(self.estimate(dict(meta, command=["mix", "test", "--cover"])), 5120)
        self.assertEqual(self.estimate(dict(meta, project="other")), 5120)

    def test_history_matches_commands_with_accents(self):
        # Rows store the default JSON escapes; the lookup must use the same form.
        command = ["mix", "test", "--only", "describe:ação"]
        self.history(command=command)
        self.assertEqual(self.estimate(self.insert("queued", command=command)), 2432)

    def test_fallback_for_insufficient_stale_failed_or_unmeasured_history(self):
        self.history(peaks=(1000, 1000))
        meta = self.insert("queued")
        self.assertEqual(self.estimate(meta), 5120)
        self.insert("old", state="passed", peak=1000, finished=self.now - 15 * 86400)
        self.assertEqual(self.estimate(meta), 5120)
        self.insert("unmeasured", state="passed", finished=self.now - 1)
        self.assertEqual(self.estimate(meta), 5120)
        self.insert("failed", state="failed", peak=5000, finished=self.now)
        self.assertEqual(self.estimate(meta), 5120)

    def test_only_explicit_cancellations_can_be_skipped_and_their_peaks_still_count(self):
        self.history(peaks=(1200, 1300))
        meta = self.insert("queued")
        self.insert("cancel", state="cancelled", finished=self.now, peak=2602)
        server.update("cancel", cancel=1, exit_code=143)
        self.assertEqual(self.estimate(meta), 5120)
        self.insert("third", state="passed", peak=1400, finished=self.now)
        self.assertEqual(self.estimate(meta), 3584)
        server.update("cancel", exit_code=137)
        self.assertEqual(self.estimate(meta), 5120)
        server.update("cancel", cancel=0, exit_code=143)
        self.assertEqual(self.estimate(meta), 5120)

    def test_cancelling_a_backlog_does_not_evict_measured_runs(self):
        self.history()
        meta = self.insert("queued")
        for i in range(scheduler.HISTORY_LIMIT + 1):
            job = f"cancel-{i}"
            self.insert(job, state="cancelled", finished=self.now + 1)
            server.update(job, cancel=1)
        self.assertEqual(self.estimate(meta), 2432)
        server.update("cancel-0", started=self.now, peak=2602*MIB)
        self.assertEqual(self.estimate(meta), 3584)
        server.update("cancel-1", exit_code=137)
        self.assertEqual(self.estimate(meta), 5120)

    def full_pool(self):
        self.enterContext(patch.object(server, "pool_budget", return_value=14336))
        self.enterContext(patch.object(server, "kernel_pool_budget", return_value=14336))
        self.enterContext(patch.object(server, "available_memory", return_value=8773*MIB))
        self.headroom.return_value = 12000*MIB
        self.insert("abcdef123456", state="running", budget=5120, memory=836, reservation_mib=3584, lane=0)
        self.insert("large", project="billing", state="running", budget=2560, memory=687, lane=0)
        self.insert("small", project="player", state="running", budget=1280, memory=544, lane=0)
        self.insert("next", project="other", budget=1280, created=self.now-1)
        self.insert("later", project="other", budget=1280)

    def test_host_discount_is_shared_and_nominal_capacity_is_reported(self):
        self.full_pool()
        metrics = server.status()["scheduler"]
        self.assertEqual(metrics["hard_reserved_mib"], 8960)
        self.assertEqual(metrics["estimated_reserved_mib"], 7424)
        self.assertEqual(metrics["pending_mib"], 6893)
        self.assertEqual(metrics["admission_mib"], 1368)
        self.assertEqual(server.claim(), "next")
        self.assertIsNone(server.claim())
        metrics = server.status()["scheduler"]
        self.assertEqual(metrics["admission_mib"], 88)
        self.assertEqual(metrics["waiting_mib"], 1280)
        self.assertEqual(metrics["memory_bound"], "host")
        self.assertEqual(json.loads(server.jobrow("abcdef123456")["meta"])["budget_mib"], 5120)

    def test_host_discount_requires_low_pressure_and_measured_headroom(self):
        self.full_pool()
        for sample in (HIGH, dict(cpu_some_avg60=2, memory_full_avg10=1),
                       dict(cpu_some_avg60=None, memory_full_avg10=0)):
            self.pressure.return_value = sample
            self.assertIsNone(server.claim())
            self.assertIn("Margem elástica", server.status()["reason"])
        self.pressure.return_value = LOW
        self.headroom.return_value = None
        self.assertIsNone(server.claim())
        self.headroom.return_value = 8000*MIB
        self.assertIsNone(server.claim())
        self.assertEqual(server.status()["scheduler"]["memory_bound"], "cgroup")
        self.headroom.return_value = 12000*MIB
        with patch.object(server.os, "sysconf", return_value=262144):
            self.assertIsNone(server.claim(gaming=True))
        server.update("abcdef123456", memory=4000*MIB)
        with patch.object(server, "available_memory", return_value=(8773-4000+836)*MIB):
            self.assertIsNone(server.claim())
            self.assertNotIn("Margem elástica", server.status()["reason"])

    def test_elastic_start_preserves_hard_limits_and_live_pressure(self):
        self.history()
        self.insert("000000000001")
        self.assertEqual(server.claim(), "000000000001")
        learned = json.loads(server.jobrow("000000000001")["meta"])
        self.assertEqual(learned["reservation_mib"], 2432)
        self.assertEqual(learned["budget_mib"], 5120)
        server.update("000000000001", memory=1600*MIB)
        self.insert("active-b", project="forrozin", state="running", budget=2560, memory=1500,
                    reservation_mib=2048, lane=0)
        self.insert("a1b2c3d4e5f6", project="colmex", budget=1280)
        self.assertEqual(server.claim(), "a1b2c3d4e5f6")
        meta = json.loads(server.jobrow("a1b2c3d4e5f6")["meta"])
        self.assertEqual(meta["budget_mib"], 1280)
        self.assertEqual(meta["reservation_mib"], 1280)
        self.assertEqual(server.status()["scheduler"]["hard_reserved_mib"], 8960)
        self.insert("b1c2d3e4f5a6", project="colmex", budget=2560)
        self.assertIsNone(server.claim())  # hard physical pool would be exceeded

    def test_elastic_capacity_is_disabled_when_pressure_or_kernel_unknown(self):
        self.history()
        self.insert("a", state="running", memory=1600, reservation_mib=2432, lane=0)
        self.insert("b", project="forrozin", state="running", budget=2560, memory=1500, lane=0)
        self.insert("a1b2c3d4e5f6", project="colmex", budget=1280)
        self.pressure.return_value = HIGH
        self.assertIsNone(server.claim())
        self.assertIn("pressão", server.status()["reason"])
        self.pressure.return_value = LOW
        self.headroom.return_value = None
        self.assertIsNone(server.claim())
        self.headroom.return_value = 10 * 1024 * MIB
        self.assertEqual(server.claim(), "a1b2c3d4e5f6")

    def test_ancestor_usage_and_desktop_reserve_still_bound_admission(self):
        self.history()
        self.insert("a", state="running", memory=1600, reservation_mib=2432, lane=0)
        self.insert("b", project="forrozin", state="running", budget=2560, memory=1500, lane=0)
        self.insert("a1b2c3d4e5f6", project="colmex", budget=1280)
        self.headroom.return_value = 5 * 1024 * MIB
        self.assertIsNone(server.claim())
        self.headroom.return_value = 10 * 1024 * MIB
        with patch.object(server, "available_memory", return_value=6 * 1024 * MIB):
            self.assertIsNone(server.claim())
        self.assertEqual(server.claim(), "a1b2c3d4e5f6")

    def test_pressure_never_blocks_nominally_admissible_tasks(self):
        self.pressure.return_value = HIGH
        self.insert("000000000011")
        self.assertEqual(server.claim(), "000000000011")

    def test_no_history_cannot_extend_pool_and_status_matches_claim(self):
        self.insert("a", state="running", memory=1600, lane=0)
        self.insert("b", project="other", state="running", budget=2560, memory=1500, lane=0)
        self.insert("a1b2c3d4e5f6", project="third", budget=1280)
        self.assertIsNone(server.claim())
        self.assertIn("memória", server.status()["reason"])

    def test_running_reservation_accounts_for_growth(self):
        self.assertEqual(scheduler.reservation_mib(dict(budget_mib=5120, reservation_mib=1280), 3000*MIB), 4096)
        self.assertEqual(scheduler.reservation_mib(dict(budget_mib=5120), 1500*MIB), 5120)


class KernelSignalsTest(unittest.TestCase):
    def test_ancestor_headroom_includes_sibling_process_usage(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            parent = root / "parent"
            leaf = parent / "tests"
            leaf.mkdir(parents=True)
            for path, limit, current in ((parent, 10, 8), (leaf, 9, 2)):
                (path / "memory.max").write_text(str(limit * 1024 * MIB))
                (path / "memory.current").write_text(str(current * 1024 * MIB))
            with patch.object(server, "CGROUP_ROOT", root), patch.object(server, "DECK_SLICE", leaf):
                self.assertEqual(server.kernel_pool_budget(), 8704)
                self.assertEqual(server.kernel_headroom(), 1536*MIB)
                (leaf / "memory.current").unlink()
                self.assertIsNone(server.kernel_headroom())

    def test_cpu_pool_reports_effective_ancestor_quota(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            parent = root / "parent"
            leaf = parent / "tests"
            leaf.mkdir(parents=True)
            (leaf / "cpu.max").write_text("600000 100000")
            (parent / "cpu.max").write_text("450000 100000")
            with patch.object(server, "CGROUP_ROOT", root), patch.object(server, "DECK_SLICE", leaf):
                self.assertEqual(server.cpu_pool_limit(), 4.5)
                (parent / "cpu.max").write_text("max 100000")
                self.assertEqual(server.cpu_pool_limit(), 6)
                (leaf / "cpu.max").write_text("malformed")
                self.assertIsNone(server.cpu_pool_limit())

    def test_pressure_parser_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "cpu"
            self.assertIsNone(scheduler.pressure_avg(path, "some", "avg60"))
            path.write_text("some avg10=5.0 avg60=20.5 avg300=3.0 total=100\n")
            self.assertEqual(scheduler.pressure_avg(path, "some", "avg60"), 20.5)
            path.write_text("some avg60=nan\n")
            self.assertIsNone(scheduler.pressure_avg(path, "some", "avg60"))
            self.assertFalse(scheduler.permits_elastic(dict(cpu_some_avg60=None, memory_full_avg10=0)))


if __name__ == "__main__":
    unittest.main()
