import concurrent.futures
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

import activity
import catalog
import client
import server


class QueueTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = patch.object(server, "ROOT", Path(self.temp.name))
        self.root.start()
        space = server.shutil.disk_usage(self.temp.name)._replace(free=64 * server.GIB)
        self.enterContext(patch.object(server.shutil, "disk_usage", return_value=space))
        server.db().close()
        server.register(
            dict(
                name="catalogue",
                common="/repos/board",
                profile="mix",
                db_user="board",
                port=5434,
            )
        )
        self.memory = patch.object(
            server, "available_memory", return_value=10 * server.GIB
        )
        self.memory.start()
        # Running the suite on a busy Deck must not sample unrelated containers.
        self.enterContext(patch.object(server, "kernel_headroom", return_value=None))

    def tearDown(self):
        self.memory.stop()
        self.root.stop()
        self.temp.cleanup()

    def add(self, job, created, project="catalogue"):
        with contextlib.closing(server.db()) as c, c:
            c.execute(
                "INSERT INTO jobs(id,meta,state,created) VALUES(?,?,?,?)",
                (job, json.dumps({"project": project}), "queued", created),
            )

    def test_game_changes_admission_without_overwriting_saved_limits(self):
        for i in range(4):
            self.add(f"{i:012x}", i)
        self.assertTrue(server.claim(gaming=True))
        self.assertTrue(server.claim(gaming=True))
        self.assertIsNone(server.claim(gaming=True))
        with patch("relay.playing", return_value=True):
            status = server.status()
        self.assertEqual(status["slots"], 5)
        self.assertEqual(status["scheduler"]["effective_slots"], 2)
        self.assertTrue(server.claim())

    def test_global_and_project_limits_are_atomic_and_work_conserving(self):
        for i, project in enumerate(["catalogue"] * 6 + ["second"] * 2):
            self.add(f"{i:012x}", i, project)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            claims = list(pool.map(lambda _: server.claim(), range(8)))
        active = [server.jobrow(job) for job in claims if job]
        self.assertEqual(len(active), 5)
        lanes = [
            json.loads(j["meta"])["lane"]
            for j in active
            if json.loads(j["meta"])["project"] == "catalogue"
        ]
        self.assertEqual(sorted(lanes), [0, 1, 2])
        self.assertIsNone(server.claim())
        server.update("0" * 12, state="passed", finished=time.time())
        self.assertEqual(server.claim(), f"{3:012x}")

    def test_higher_limits_and_lowering_during_work(self):
        def change(total, per_project, old_total, old_project):
            return server.change_limits({key: [str(n)] for key, n in (
                ("slots", total), ("project_slots", per_project),
                ("previous_slots", old_total), ("previous_project_slots", old_project),
            )})[0]
        for i, project in enumerate(["catalogue"] * 7 + ["second"] * 3):
            self.add(f"{i:012x}", i, project)
        with (
            patch.object(server, "pool_budget", return_value=10240),
            patch.object(server, "available_memory", return_value=13 * server.GIB),
        ):
            self.assertTrue(change(8, 5, 5, 3))
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
                claimed = [job for job in pool.map(lambda _: server.claim(), range(10)) if job]
            self.assertEqual(len(claimed), 8)
            self.assertEqual(sorted(json.loads(server.jobrow(j)["meta"])["lane"]
                                    for j in claimed if int(j, 16) < 7), list(range(5)))
            self.assertTrue(change(3, 2, 8, 5))
            self.assertIn("limite de 3", server.status()["reason"])
            self.assertIsNone(server.claim())
            for i in (0, 1, 2, 7, 8, 9):
                server.update(f"{i:012x}", state="passed", finished=time.time())
            self.assertIsNone(server.claim())
            self.assertIn("por projeto", server.status()["reason"])
            server.update(f"{3:012x}", state="passed", finished=time.time())
            self.assertEqual(server.claim(), f"{5:012x}")
            self.assertEqual(json.loads(server.jobrow(f"{5:012x}")["meta"])["lane"], 0)
            self.assertEqual(server.jobrow(f"{4:012x}")["state"], "running")

    def test_pool_respects_installed_slice_ancestors_and_desktop_reserve(self):
        root = Path(self.temp.name)
        parent = root / "parent"
        leaf = parent / "tests"
        leaf.mkdir(parents=True)
        (parent / "memory.max").write_text("max")
        unit = Path(__file__).with_name("decktests.slice").read_text()
        limit = int(unit.split("MemoryMax=")[1].split("M")[0])
        with patch.object(server, "CGROUP_ROOT", root), patch.object(server, "DECK_SLICE", leaf):
            def pool():
                return server.pool_budget(server.kernel_pool_budget())

            self.assertEqual(pool(), 7680)
            (leaf / "memory.max").write_text(str(limit * server.MIB))
            self.assertEqual(pool(), 14336)
            (parent / "memory.max").write_text(str(9 * server.GIB))
            self.assertEqual(pool(), 8704)
            with patch.object(server, "available_memory", return_value=3 * server.GIB):
                _, _, metrics = server.admission_plan(None, [], [], 5, 3)
                self.assertEqual(metrics["admission_mib"], 1536)

    def test_full_pool_game_and_return_with_live_reservations(self):
        for i, budget in enumerate([5120, 1280, 1280, 1280, 1280]):
            job = f"{i:012x}"
            self.add(job, i)
            server.update(job, meta=json.dumps(dict(project="catalogue" if i < 3 else "second",
                                                   budget_mib=budget)))
        with (
            patch.object(server, "kernel_pool_budget", return_value=14336),
            patch.object(server, "kernel_headroom", return_value=14 * server.GIB) as headroom,
            patch.object(server, "available_memory", return_value=12 * server.GIB),
            patch.object(server.os, "sysconf", side_effect={"SC_PHYS_PAGES": 14797*256,
                                                           "SC_PAGE_SIZE": 4096}.__getitem__),
            patch("relay.playing", return_value=False) as playing,
        ):
            self.assertEqual(server.status()["pool_mib"], 14336)
            for _ in range(3):
                self.assertTrue(server.claim())
            self.assertEqual(server.status()["scheduler"]["hard_reserved_mib"], 7680)
            headroom.return_value = 8 * server.GIB
            self.assertIsNone(server.claim())
            headroom.return_value = 14 * server.GIB
            self.assertTrue(server.claim())  # Previously blocked at 7680 MiB.
            playing.return_value = True
            status = server.status()
            self.assertEqual(status["pool_mib"], 7398)
            self.assertEqual(status["scheduler"]["hard_pool_mib"], 7398)
            self.assertEqual(status["scheduler"]["hard_reserved_mib"], 8960)
            self.assertIsNone(server.claim(gaming=True))
            server.setting("slots", "[12, 3]")
            self.assertIn("memória", server.status()["reason"])
            self.assertIsNone(server.claim(gaming=True))  # Two free slots, no RAM.
            playing.return_value = False
            self.assertEqual(server.status()["pool_mib"], 14336)
            self.assertTrue(server.claim())

    def test_eight_configured_still_waits_for_real_memory(self):
        server.setting("slots", "[8, 5]")
        for i in range(9):
            self.add(f"{i:012x}", i, "catalogue" if i % 2 else "second")
        with (
            patch.object(server, "available_memory", return_value=9 * server.GIB),
            patch.object(server, "pool_budget", return_value=10240),
        ):
            claimed = [server.claim() for _ in range(8)]
            self.assertEqual(len(list(filter(None, claimed))), 6)
            self.assertIn("memória", server.status()["reason"])

    def test_simultaneous_admission_reserves_unused_memory(self):
        self.add("a" * 12, 1)
        self.add("b" * 12, 2)
        with patch.object(server, "available_memory", return_value=3 * server.GIB):
            self.assertEqual(server.claim(), "a" * 12)
            self.assertIsNone(server.claim())

    def test_activity_uses_full_history_and_splits_worker_time_at_bucket_edges(self):
        end = 24 * 3600
        start = end - 6 * 3600
        width = 900
        with contextlib.closing(server.db()) as c, c:
            def insert(name, state, created, started=None, finished=None):
                c.execute("INSERT INTO jobs(id,meta,state,created,started,finished) VALUES(hex(randomblob(6)), ?, ?, ?, ?, ?)",
                          (json.dumps({"project": name}), state, created, started, finished))

            for _ in range(115):
                insert("catalogue", "passed", start, start, start + 1)
            # Submitted yesterday, but its last 70 seconds used a slot in this window.
            insert("catalogue", "passed", start - 3600, start - 40, start + 70)
            insert("catalogue", "failed", start + 800, start + 899, start + 925)
            insert("catalogue", "running", end - 80, end - 30)
            insert("catalogue", "cancelled", start + width)
            insert("catalogue", "queued", end)
            insert("catalogue", "passed", start - 999, start - 800, start)
            insert("archived", "passed", start + 100, start + 101, end - 1)
            result = activity.from_database(c, 6, end)
        self.assertEqual(len(result["projects"]), 1)
        row = result["projects"][0]
        self.assertEqual(result["bucket_seconds"], width)
        self.assertEqual(len(row["requests"]), 24)
        self.assertEqual(server.status()["projects"][0]["color"], row["color"])
        self.assertEqual(row["requests"][:2], [116, 1])
        self.assertEqual(sum(row["requests"]), 118)
        self.assertEqual(row["seconds"][:2], [186, 25])
        self.assertEqual(row["seconds"][-1], 30)
        self.assertEqual(sum(row["seconds"]), 241)

    def test_status_keeps_the_last_result_of_a_quiet_project(self):
        with contextlib.closing(server.db()) as c, c:
            c.executemany(
                "INSERT INTO jobs(id,meta,state,created,finished) VALUES(?,?,'passed',?,?)",
                [
                    (
                        f"{i:012x}",
                        json.dumps({"project": "second" if i else "catalogue"}),
                        i,
                        i,
                    )
                    for i in range(105)
                ],
            )
        results = server.status()["jobs"]
        self.assertEqual(len(results), 101)
        self.assertTrue(any(j["id"] == "0" * 12 for j in results))

    def test_registry_updates_and_removal_preserve_identity_and_pending_work(self):
        p = server.projects()["catalogue"]
        with self.assertRaises(ValueError):
            server.register({**p, "common": "/elsewhere", "update": True})
        self.add("a" * 12, 1)
        with self.assertRaises(ValueError):
            server.remove_project(p["name"])
        server.cancel("a" * 12)
        server.remove_project(p["name"])
        self.assertNotIn(p["name"], server.projects())
        self.assertEqual(server.jobrow("a" * 12)["state"], "cancelled")
        server.register(p)
        server.register({**p, "port": 5435, "update": True})
        self.assertEqual(server.projects()[p["name"]]["port"], 5435)

    def test_mix_image_and_standard_database_are_scoped_to_the_registration(self):
        p = dict(
            server.projects()["catalogue"],
            name="audio-library",
            common="/repos/audio-library",
            image="localhost/deck-audio-library:v1",
            no_test_partition=True,
        )
        with patch.object(server, "run") as run:
            server.register(p)
            run.assert_called_once_with(["podman", "image", "exists", p["image"]])
        self.assertEqual(server.projects()["audio-library"], p)
        self.assertNotIn("no_test_partition", server.projects()["catalogue"])
        with self.assertRaises(ValueError):
            server.register({**p, "profile": "python"})

    def test_cancel_queued_and_running(self):
        self.add("a" * 12, 1)
        self.add("b" * 12, 2)
        server.cancel("a" * 12)
        self.assertEqual(server.jobrow("a" * 12)["state"], "cancelled")
        self.assertEqual(server.claim(), "b" * 12)
        server.cancel("b" * 12)
        self.assertEqual(server.jobrow("b" * 12)["cancel"], 1)
        self.assertIsNone(server.claim())

    def test_pause_and_resource_admission(self):
        server.setting("paused", "1")
        self.add("a" * 12, 1)
        self.assertIsNone(server.claim())
        self.assertIn("Pausado", server.gate())
        server.setting("paused", "0")
        with patch.object(server, "available_memory", return_value=1):
            self.assertIn("memória", server.gate())

    def test_cpu_usage_compares_two_readings(self):
        stat = Path(self.temp.name) / "stat"
        stat.write_text("cpu  100 0 50 800 50 0 0 0 30 0\ncpu0 9 9 9 9 9 9 9 9 9 9\n")
        # Idle and iowait are free time; guest time is already inside user.
        self.assertEqual(server.cpu_ticks(stat), (150, 1000))
        self.enterContext(patch.object(server, "_cpu", None))
        pause = self.enterContext(patch.object(server.time, "sleep"))
        clock = self.enterContext(patch.object(server.time, "monotonic", return_value=50))
        with patch.object(
            server, "cpu_ticks", side_effect=[(150, 1000), (450, 2000)]
        ) as ticks:
            self.assertEqual(server.cpu_usage(), 30)
            pause.assert_called_once()
            # Panels that ask again within a second share the same reading.
            self.assertEqual(server.cpu_usage(), 30)
            self.assertEqual(ticks.call_count, 2)
        clock.return_value = 52
        with patch.object(server, "cpu_ticks", return_value=(1450, 3000)):
            self.assertEqual(server.cpu_usage(), 100)
            self.assertEqual(server.status()["cpu_percent"], 100)
        self.assertEqual(pause.call_count, 1)

    def test_cpu_usage_is_unknown_without_proc_stat(self):
        self.enterContext(patch.object(server, "_cpu", None))
        with patch.object(server, "cpu_ticks", side_effect=FileNotFoundError):
            self.assertIsNone(server.cpu_usage())
            status = server.status()
        self.assertIsNone(status["cpu_percent"])
        self.assertEqual(status["cpu_count"], server.os.cpu_count())

    def test_status_line_shows_cpu_beside_memory(self):
        status = dict(
            alive=True, slots=5, project_slots=3, paused=False, reason="", jobs=[],
            available_memory=int(9.8 * server.GIB), disk_free=56 * server.GIB,
        )
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            client.print_status({**status, "cpu_percent": 37, "cpu_count": 8})
            # A Deck that has not been updated yet reports no CPU reading.
            client.print_status(status)
        lines = out.getvalue().splitlines()
        self.assertEqual(
            lines[1],
            "Memória disponível: 9.8 GiB | CPU em uso: 37% de 8 núcleos | disco livre: 56 GiB",
        )
        self.assertEqual(lines[3], "Memória disponível: 9.8 GiB | disco livre: 56 GiB")

    def test_unsafe_archive_is_rejected(self):
        server.setting("heartbeat", time.time())
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w") as t:
            info = tarfile.TarInfo("../../escape")
            info.size = 1
            t.addfile(info, io.BytesIO(b"x"))
        stream.seek(0)
        with self.assertRaises(ValueError):
            server.ingest(stream)
        self.assertEqual(list((server.ROOT / "jobs").iterdir()), [])

    def test_only_completed_scheduler_cycles_refresh_liveness(self):
        server.setting("heartbeat", time.time() - 60)
        with (
            patch.object(server, "claim", side_effect=RuntimeError("claim failed")),
            patch.object(server.traceback, "print_exc") as logged,
            patch.object(server.time, "sleep", side_effect=KeyboardInterrupt),
        ):
            with self.assertRaises(KeyboardInterrupt):
                server.worker()
            logged.assert_called_once()
        self.assertFalse(server.status()["alive"])
        with self.assertRaisesRegex(ValueError, "offline"):
            server.ingest(io.BytesIO())
        server.setting("paused", "1")
        with patch.object(server.time, "sleep", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                server.worker()
        self.assertTrue(server.status()["alive"])
        server.setting("heartbeat", time.time() + 3600)
        self.assertFalse(server.status()["alive"])

    def test_worker_stalling_during_upload_leaves_no_job_or_snapshot(self):
        server.setting("heartbeat", time.time())
        stream = io.BytesIO()
        meta = dict(project="catalogue", owner="agent", label="fixture", command=["mix", "test"],
                    timeout=60, source_commit="a"*40, snapshot_commit="b"*40, tree="c"*40)
        with tarfile.open(fileobj=stream, mode="w") as archive:
            for name, value in (("meta.json", json.dumps(meta).encode()), ("snapshot.bundle", b"data")):
                info = tarfile.TarInfo(name)
                info.size = len(value)
                archive.addfile(info, io.BytesIO(value))
        stream.seek(0)
        def finish_upload(_):
            server.setting("heartbeat", time.time() - 60)
            return "digest"
        with patch.object(server, "file_digest", side_effect=finish_upload):
            with self.assertRaisesRegex(ValueError, "offline"):
                server.ingest(stream)
        self.assertEqual(server.status()["jobs"], [])
        self.assertEqual(list((server.ROOT / "jobs").iterdir()), [])

    def test_failed_thread_start_releases_the_claimed_slot(self):
        self.add("a" * 12, 1)
        self.add("b" * 12, 2)
        with (
            patch.object(server.threading.Thread, "start", side_effect=RuntimeError("thread limit")),
            patch.object(server.traceback, "print_exc"),
            patch.object(server.time, "sleep", side_effect=KeyboardInterrupt),
        ):
            with self.assertRaises(KeyboardInterrupt):
                server.worker()
        job = server.jobrow("a" * 12)
        self.assertEqual((job["state"], job["error"]), ("failed", "thread limit"))
        self.assertIsNotNone(job["finished"])
        self.assertEqual(server.claim(), "b" * 12)

    def test_metadata_rejects_unprepared_project_and_shell(self):
        m = dict(
            project="catalogue",
            owner="agent",
            label="task",
            source_commit="a" * 40,
            snapshot_commit="b" * 40,
            tree="c" * 40,
            command=["mix", "test"],
            timeout=60,
        )
        server.validate_meta(m)
        with self.assertRaises(ValueError):
            server.validate_meta({**m, "project": "other"})
        with self.assertRaises(ValueError):
            server.validate_meta({**m, "command": ["sh", "-c", "anything"]})


class ClientReadinessTest(unittest.TestCase):
    def setUp(self):
        self.remote = dict(instance="deck", alive=True, disk_free=20, disk_admit=15,
                           reason="", projects=[dict(name="catalogue", common="/repo/.git")])
        self.call = self.enterContext(patch.object(client, "call", return_value=self.remote))
        self.panel = self.enterContext(patch.object(client.urllib.request, "urlopen",
            side_effect=lambda *a, **kw: io.BytesIO(json.dumps(self.remote).encode())))
        self.out = self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def test_doctor_checks_the_station_without_downloading_job_history(self):
        self.assertEqual(client.doctor(None), 0)
        self.call.assert_called_once_with("status", summary=True)
        self.assertTrue(self.panel.call_args.args[0].endswith("/api/status?view=station"))

    def test_front_denied_ssh_with_working_panel(self):
        self.call.side_effect = RuntimeError("Operation not permitted")
        with self.assertRaisesRegex(RuntimeError, "SSH.*Operation not permitted"):
            client.doctor(None)
        self.assertIn("Painel local respondeu", self.out.getvalue())

    def test_ssh_healthy_with_panel_denied_or_pointing_elsewhere(self):
        self.panel.side_effect = PermissionError("Operation not permitted")
        with self.assertRaisesRegex(RuntimeError, "Painel local.*Operation not permitted"):
            client.doctor(None)
        self.assertIn("Executor ativo", self.out.getvalue())
        self.panel.side_effect = lambda *a, **kw: io.BytesIO(b'{"instance":"other"}')
        with self.assertRaisesRegex(RuntimeError, "outra estação"):
            client.doctor(None)

    def test_registered_worktree_and_disk_admission(self):
        common = self.enterContext(patch.object(client.catalog, "common_dir", return_value=Path("/repo/.git")))
        self.assertEqual(client.doctor("."), 0)
        self.remote["disk_free"] = 14
        with self.assertRaisesRegex(RuntimeError, "limite de disco"):
            client.doctor(".")
        self.assertEqual(client.doctor(None), 0)
        del self.remote["disk_admit"]
        common.return_value = Path("/other/.git")
        with self.assertRaisesRegex(RuntimeError, "not registered"):
            client.doctor(".")

    def test_doctor_points_to_ssh_when_only_dashboard_fails(self):
        self.enterContext(patch.object(client.catalog, "common_dir", return_value=Path("/repo/.git")))
        self.panel.side_effect = ConnectionRefusedError("Connection refused")
        with self.assertRaisesRegex(RuntimeError, "preflight --repo") as failure:
            client.doctor("/repo")
        self.assertIn("Connection refused", str(failure.exception))
        self.remote["alive"] = False
        with self.assertRaises(RuntimeError) as failure:
            client.doctor("/repo")
        self.assertNotIn("preflight --repo", str(failure.exception))


class AgentTransportTest(unittest.TestCase):
    def setUp(self):
        self.out = self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.err = self.enterContext(contextlib.redirect_stderr(io.StringIO()))

    def test_preflight_uses_submission_path_when_queue_paused_and_dashboard_unavailable(self):
        state = dict(alive=True, reason="Pausado", projects=[dict(common="/repo/.git", name="app")])
        with (
            patch.object(client, "call", return_value=state) as remote,
            patch.object(client.catalog, "common_dir", return_value=Path("/repo/.git")),
            patch.object(client.urllib.request, "urlopen", side_effect=AssertionError("HTTP used")),
        ):
            self.assertEqual(client.preflight("/repo"), 0)
            remote.assert_called_once_with("status", summary=True)
        report = json.loads(self.out.getvalue())
        self.assertTrue(report["ready"])
        self.assertEqual((report["project"], report["queue_note"]), ("app", "Pausado"))

    def test_preflight_classifies_real_ssh_exit_and_emits_only_json(self):
        denied = "Control socket connect(/tmp/control): Operation not permitted"
        for stderr, code in (
            (denied + "\nssh: Could not resolve hostname deck.local", "session_socket_denied"),
            (denied + "\ndeck@station: Permission denied (publickey).", "ssh_auth"),
            ("Host key verification failed.", "ssh_host_key"),
            ("ssh: Could not resolve hostname nowhere", "ssh_dns"),
            ("ssh: connect to host h port 22: Connection refused", "ssh_connection"),
            ("unexpected SSH failure", "ssh_error"),
        ):
            result = subprocess.CompletedProcess([], 255, b"", stderr.encode())
            with (self.subTest(code=code), patch.object(client.subprocess, "run", return_value=result),
                  patch.object(client.time, "sleep")):
                self.out.seek(0)
                self.out.truncate()
                self.assertEqual(client.preflight("."), 2)
                report = json.loads(self.out.getvalue())
                self.assertFalse(report["ready"])
                self.assertEqual(report["code"], code)
                self.assertTrue(Path(report["guide"]).is_file())
                self.assertIn(stderr, report["detail"])

    def test_submit_and_preflight_share_admission_failures(self):
        for state, code in (
            ({}, "station_response"),
            (dict(alive=False), "executor_offline"),
            (dict(alive=True, projects=[], disk_free=9, disk_admit=10), "disk_limit"),
            (dict(alive=True, projects=[]), "project_registration"),
        ):
            with self.subTest(code=code), patch.object(client, "call", return_value=state):
                self.out.seek(0)
                self.out.truncate()
                self.assertEqual(client.preflight("."), 2)
                self.assertEqual(json.loads(self.out.getvalue())["code"], code)
                with (
                    patch.object(client.sys, "argv", ["deck-runner", "submit", "--agent", "test", "--label", "test"]),
                    patch.object(client, "snapshot", side_effect=AssertionError("snapshot attempted")),
                    self.assertRaises(client.RunnerError) as error,
                ):
                    client.main()
                self.assertEqual(error.exception.code, code)

    def test_wait_recovers_after_transport_loss_and_keeps_same_job(self):
        outage = client.ssh_error("Connection reset by peer")
        sequence = [outage] * 3 + [{"state": "running"}] + [outage] * 3 + [{"state": "passed"}]
        with patch.object(client, "call_once", side_effect=sequence) as remote, patch.object(client.time, "sleep"):
            self.assertEqual(client.wait_job("job-id", 1), 0)
            self.assertEqual([c.args[:2] for c in remote.call_args_list], [("job", "job-id")] * len(sequence))
        self.assertEqual(json.loads(self.out.getvalue())["state"], "passed")

    def test_wait_stops_on_exhaustion_or_permanent_denial_with_resume_id(self):
        for error, attempts in ((client.ssh_error("Connection timed out"), 4),
                                (client.ssh_error("Permission denied (publickey)."), 1)):
            with (
                self.subTest(code=error.code),
                patch.object(client, "call_once", side_effect=error) as remote,
                patch.object(client.time, "sleep") as sleep,
                self.assertRaisesRegex(client.RunnerError, "wait job-id"),
            ):
                client.wait_job("job-id", 1)
            self.assertEqual(remote.call_count, attempts)
            self.assertEqual(sleep.call_count, attempts - 1)
        self.assertEqual(self.out.getvalue(), "")


class ResultSummaryTest(unittest.TestCase):
    def test_recognized_footers_keep_last_observed_counts(self):
        for command, output, expected in (
            (["mix", "test", "test/one.exs"],
             "3 tests, 0 failures\n\x1b[31m1 doctest, 2 tests, 1 failure, 1 skipped\x1b[0m\r\n",
             "1 doctest, 2 tests, 1 failure, 1 skipped"),
            (["python3", "-m", "unittest", "discover"],
             "Ran 7 tests in 2.004s\n\nFAILED (errors=1, skipped=2)\n",
             "Ran 7 tests in 2.004s · FAILED (errors=1, skipped=2)"),
            (["python3", "-m", "unittest"], "Ran 1 test in 0.001s\n\nOK\n", "Ran 1 test in 0.001s · OK"),
            (["node", "--test"], "# tests 4\n# suites 1\n# pass 3\n# fail 0\n# skipped 1\n",
             "tests 4 · suites 1 · pass 3 · fail 0 · skipped 1"),
            (["npm", "test"], "ℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\n",
             "tests 0 · suites 0 · pass 0 · fail 0"),
            (["mix", "compile"], "4 tests, 0 failures\n", None),
            (["mix", "test"], "expected: 4 tests, 0 failures\n", None),
            (["node", "--test"], "# tests 4\n", None),
            (["python3", "-m", "unittest"], "Ran 4 tests in 1.0s\n", None),
        ):
            with self.subTest(command=command, output=output):
                self.assertEqual(server.test_footer(command, output), expected)

    def test_log_tail_preserves_bytes_across_blocks_and_handles_expiry(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "output.log"
            destination = io.BytesIO()
            server.write_log(path, destination, 4)
            self.assertEqual(destination.getvalue(), b"")
            for data in (b"", b"\n", b"a\n\nb\r\n", b"a\n" + b"z" * 150000 + b"\nlast", b"no newline"):
                path.write_bytes(data)
                for lines in (0, 1, 2, 3, 100):
                    with self.subTest(size=len(data), lines=lines):
                        destination = io.BytesIO()
                        server.write_log(path, destination, lines)
                        self.assertEqual(destination.getvalue(), b"".join(data.splitlines(True)[-lines:]))
            footer = b"4 tests, 0 failures\n"
            for prefix, expected in ((b"a related message: ", ""), (b"a complete line\n", footer.decode())):
                path.write_bytes(prefix + footer)
                self.assertEqual(server.tail_log(path, len(footer), whole_lines=True), expected)

    def test_rpc_summary_only_reads_log_on_request_for_a_finished_suite(self):
        job_id = "a" * 12
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(server, "ROOT", root))
        self.enterContext(patch.object(server.sys, "argv", ["server.py", "job", job_id]))
        job = dict(id=job_id, meta=json.dumps(dict(command=["mix", "test"])), state="running")
        self.enterContext(patch.object(server, "jobrow", side_effect=lambda _: job.copy()))
        log_dir = root / "jobs" / job_id
        log_dir.mkdir(parents=True)
        log = log_dir / "output.log"
        log.write_text("5 tests, 0 failures\n")
        for flag, state, expected in (("1", "running", {}), ("0", "passed", {}),
                                      ("1", "passed", {"test_summary": "5 tests, 0 failures"}),
                                      ("1", "failed", {"test_summary": None})):
            job["state"] = state
            if state == "failed":
                log.unlink()
            with (self.subTest(flag=flag, state=state),
                  patch.dict(server.os.environ, DECK_RUNNER_JOB_SUMMARY=flag),
                  contextlib.redirect_stdout(io.StringIO()) as out):
                server.main()
                result = json.loads(out.getvalue())
                self.assertEqual({k: v for k, v in result.items() if k == "test_summary"}, expected)

    def test_cli_receipt_preserves_outcome_scope_and_legacy_job(self):
        job_id = "b" * 12
        meta = dict(project="sample", command=["mix", "test", "test/example.exs"], tree="abc", lane=2)
        for action, state, summary, exit_code, next_action in (
            ("wait", "passed", True, 0, None),
            ("wait", "failed", True, 1, f"deck-runner logs {job_id} --tail 40"),
            ("job", "queued", True, 0, f"deck-runner wait {job_id} --summary"),
            ("job", "failed", False, 0, None),
        ):
            job = dict(id=job_id, state=state, meta=meta, exit_code={"passed": 0, "failed": 1}.get(state))
            if state == "failed":
                job.update(error="post-test command failed", test_summary="4 tests, 0 failures")
            argv = ["deck-runner", action, job_id] + (["--summary"] if summary else [])
            with (self.subTest(argv=argv, state=state),
                  patch.object(client.sys, "argv", argv),
                  patch.object(client, "call", return_value=job) as remote,
                  contextlib.redirect_stdout(io.StringIO()) as out,
                  contextlib.redirect_stderr(io.StringIO()) as err):
                self.assertEqual(client.main(), exit_code)
                result = json.loads(out.getvalue())
                if summary:
                    remote.assert_called_once_with("job", job_id, summary=True)
                    self.assertEqual(result, {
                        "id": job_id, "project": meta["project"], "command": meta["command"], "tree": meta["tree"],
                        "state": state, "exit_code": job["exit_code"], "test_summary": job.get("test_summary"),
                        **({"error": job["error"]} if "error" in job else {}),
                        **({"next": next_action} if next_action else {}),
                    })
                else:
                    self.assertEqual(result, job)
                if action == "wait":
                    self.assertIn(state, err.getvalue())

    def test_log_request_hints_work_with_an_older_executor(self):
        with (patch.object(client.sys, "argv", ["deck-runner", "logs", "abc", "--tail", "2"]),
              patch.object(client.subprocess, "run", return_value=subprocess.CompletedProcess(
                  [], 0, b"first\nsecond\nthird\n", b"")) as ssh,
              contextlib.redirect_stdout(io.StringIO()) as out):
            client.main()
            self.assertEqual(out.getvalue(), "second\nthird\n")
            self.assertTrue(ssh.call_args.args[0][-1].startswith("DECK_RUNNER_LOG_TAIL=2 "))


class LocalCloneRegistrationTest(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.root = Path(area.name)
        self.primary = self.root / "primary"
        self.clone = self.root / "agent"
        subprocess.run(["git", "init", "-q", self.primary], check=True)
        client.git(self.primary, "-c", "user.name=Tester", "-c", "user.email=test@localhost",
                   "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "base")
        subprocess.run(["git", "clone", "-q", self.primary, self.clone], check=True)
        self.project = dict(name="primary", common=str(catalog.common_dir(self.primary)))
        self.state = dict(projects=[self.project])

    def test_doctor_defaults_to_current_checkout_and_supports_station_only(self):
        with patch.object(client, "doctor") as doctor:
            for cwd, flags, expected in (
                (self.clone, ["--repo", str(self.primary)], str(self.primary)),
                (self.clone, [], str(self.clone.resolve())),
                (self.clone, ["--station"], None),
                (self.root, [], None),
            ):
                with (
                    self.subTest(cwd=cwd, flags=flags),
                    contextlib.chdir(cwd),
                    patch.object(client.sys, "argv", ["deck-runner", "doctor", *flags]),
                ):
                    client.main()
                    doctor.assert_called_with(expected)

    def test_clone_and_its_worktree_share_primary_queue(self):
        linked = self.root / "agent-worktree"
        client.git(self.clone, "worktree", "add", "--detach", "-q", str(linked))
        for repo in (self.clone, linked):
            self.assertEqual(client.registered_project(self.state, repo), self.project)
        own = dict(name="independent", common=str(catalog.common_dir(self.clone)))
        self.state["projects"].append(own)
        self.assertEqual(client.registered_project(self.state, linked), own)

    def test_only_exact_local_origin_matches(self):
        for url in (str(self.primary / ".git"), str(self.primary)):
            client.git(self.clone, "remote", "set-url", "origin", url)
            self.assertEqual(client.registered_project(self.state, self.clone), self.project)
        for url in (str(self.root / "other" / "primary"), str(self.primary / "subdir"),
                    "https://example.invalid/primary.git", "../primary"):
            client.git(self.clone, "remote", "set-url", "origin", url)
            with self.subTest(url=url), self.assertRaisesRegex(ValueError, "not registered"):
                client.registered_project(self.state, self.clone)
        client.git(self.clone, "remote", "remove", "origin")
        with self.assertRaisesRegex(ValueError, "not registered"):
            client.registered_project(self.state, self.clone)


class SnapshotTest(unittest.TestCase):
    def abandoned_copy(self, name, change=None):
        """A finished snapshot of a fictional project, as a submit killed during the upload leaves it."""
        repo = self.temp / ("source-" + name)
        repo.mkdir()
        client.git(repo, "init", "-q", "-b", "main")
        (repo / "code").write_text("saved")
        client.git(repo, "add", ".")
        identity = ("-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false")
        client.git(repo, *identity, "commit", "-qm", "base")
        if change:
            change(repo)
        copy = self.temp / ("deck-snapshot-" + name)
        copy.mkdir()
        (copy / client.OWNER_LOCK).touch()
        client.snapshot(repo, copy, "agent", name, ["true"], 60, "fictional")
        return repo, copy

    def private_temp(self):
        # A submit deletes disposable copies, so it must never see the real temporary folder.
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(tempfile, "tempdir", str(self.temp)))

    def assert_kept(self, copy):
        def files():
            return {p: p.read_bytes() for p in copy.rglob("*") if p.is_file() and ".git" not in p.parts}

        before = files()
        os.utime(copy, (0, 0))
        with client.submit_copy():
            pass
        self.assertTrue(copy.is_dir())
        self.assertEqual(files(), before)

    def test_abandoned_copy_of_a_saved_commit_is_removed(self):
        self.private_temp()
        repo, copy = self.abandoned_copy("clean")
        with client.submit_copy():
            self.assertFalse(copy.exists())
        self.assertEqual((repo / "code").read_text(), "saved")

    def test_copy_that_may_be_unique_is_kept(self):
        self.private_temp()
        with self.subTest("unsaved edit"):
            _, copy = self.abandoned_copy("dirty", lambda repo: (repo / "code").write_text("unsaved"))
            self.assert_kept(copy)
        with self.subTest("unsaved edit whose source is gone"):
            repo, copy = self.abandoned_copy("orphan", lambda repo: (repo / "new").write_text("unsaved"))
            shutil.rmtree(repo)
            self.assert_kept(copy)
        with self.subTest("saved commit whose source is gone"):
            repo, copy = self.abandoned_copy("gone")
            shutil.rmtree(repo)
            self.assert_kept(copy)
        with self.subTest("commit that no branch holds"):
            repo, copy = self.abandoned_copy("loose")
            client.git(repo, "checkout", "-q", "--detach")
            client.git(repo, "branch", "-qD", "main")
            self.assert_kept(copy)
        with self.subTest("file changed inside the copy"):
            _, copy = self.abandoned_copy("edited")
            (copy / "checkout" / "code").write_text("rescued by hand")
            self.assert_kept(copy)
        with self.subTest("file ignored inside the copy"):
            _, copy = self.abandoned_copy("ignored")
            (copy / "checkout" / ".git" / "info" / "exclude").write_text("notes\n")
            (copy / "checkout" / "notes").write_text("rescued by hand")
            self.assert_kept(copy)
        with self.subTest("unknown file beside the copy"):
            _, copy = self.abandoned_copy("extra")
            (copy / "notes").write_text("rescued by hand")
            self.assert_kept(copy)
        with self.subTest("killed before the snapshot was complete"):
            _, copy = self.abandoned_copy("partial")
            (copy / "meta.json").unlink()
            self.assert_kept(copy)
        with self.subTest("unreadable description"):
            _, copy = self.abandoned_copy("broken")
            (copy / "meta.json").write_text("[")
            self.assert_kept(copy)

    def test_copy_of_an_older_client_is_kept_at_any_age(self):
        self.private_temp()
        _, copy = self.abandoned_copy("older")
        (copy / client.OWNER_LOCK).unlink()
        self.assert_kept(copy)

    def test_running_submit_keeps_its_copy_until_it_is_killed(self):
        self.private_temp()
        code = "import client, time\nwith client.submit_copy() as c: print(c, flush=True); time.sleep(60)"
        with subprocess.Popen(
            [sys.executable, "-c", code],
            cwd=Path(client.__file__).parent,
            env={**os.environ, "TMPDIR": str(self.temp)},
            stdout=subprocess.PIPE,
            text=True,
        ) as run:
            try:
                copy = Path(run.stdout.readline().strip())
                _, finished = self.abandoned_copy("finished")
                for name in ("checkout", "snapshot.bundle", "meta.json", "upload.tar"):
                    (finished / name).rename(copy / name)
                self.assert_kept(copy)
            finally:
                run.kill()
        self.assertTrue(copy.is_dir())
        with client.submit_copy():
            self.assertFalse(copy.exists())

    def test_dirty_snapshot_and_source_untouched(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            client.git(repo, "init", "-q")
            (repo / "keep").write_text("before")
            (repo / "delete").write_text("gone")
            (repo / ".gitignore").write_text(".env.local\n")
            client.git(repo, "add", ".")
            client.git(
                repo,
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@localhost",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "base",
            )
            head = client.git(repo, "rev-parse", "HEAD")
            (repo / "keep").write_text("after")
            (repo / "delete").unlink()
            (repo / "new").write_text("included")
            (repo / ".env.local").write_text("not transported")
            (repo / ".idea").mkdir()
            (repo / ".idea" / "workspace.xml").write_text("local only")
            before = client.git(repo, "status", "--porcelain")
            out = root / "out"
            out.mkdir()
            package, meta = client.snapshot(
                repo, out, "agent", "dirty", ["mix", "test"], 60, "catalogue"
            )
            clone = root / "verify"
            subprocess.run(
                ["git", "clone", "-q", str(out / "snapshot.bundle"), str(clone)],
                check=True,
            )
            self.assertEqual((clone / "keep").read_text(), "after")
            self.assertEqual((clone / "new").read_text(), "included")
            self.assertFalse((clone / "delete").exists())
            self.assertFalse((clone / ".env.local").exists())
            self.assertFalse((clone / ".idea").exists())
            self.assertEqual(before, client.git(repo, "status", "--porcelain"))
            self.assertEqual(head, client.git(repo, "rev-parse", "HEAD"))
            self.assertEqual(
                client.git(clone, "rev-list", "--count", "HEAD").strip(), b"1"
            )
            self.assertEqual(
                meta["tree"],
                client.git(clone, "rev-parse", "HEAD^{tree}").decode().strip(),
            )


if __name__ == "__main__":
    unittest.main()
