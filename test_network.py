"""Mac client against a real queue behind a connection that drops at chosen moments."""

import concurrent.futures
import contextlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import tarfile
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

import client
import server

REQUEST = "f" * 32


def package(request=REQUEST):
    meta = dict(project="catalogue", owner="agent", label="fixture", command=["mix", "test"], timeout=60,
                source_commit="a" * 40, snapshot_commit="b" * 40, tree="c" * 40,
                request_id=request, omitted_untracked_count=0)
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for name, value in (("snapshot.bundle", b"data" * 5000), ("meta.json", json.dumps(meta).encode())):
            info = tarfile.TarInfo(name)
            info.size = len(value)
            archive.addfile(info, io.BytesIO(value))
    return stream.getvalue(), meta


class NetworkFailureTest(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(server, "ROOT", folder / "station"))
        space = server.shutil.disk_usage(folder)._replace(free=64 * server.GIB)
        self.enterContext(patch.object(server.shutil, "disk_usage", return_value=space))
        server.register(dict(name="catalogue", common="/repos/board", profile="mix", db_user="board", port=5434))
        server.setting("heartbeat", time.time())
        data, meta = package()
        (folder / "upload.tar").write_bytes(data)
        self.enterContext(patch.object(client, "snapshot", return_value=(folder / "upload.tar", meta)))
        self.enterContext(patch.object(client.catalog, "common_dir", return_value=Path("/repos/board")))
        self.enterContext(patch.object(client.subprocess, "run", side_effect=self.ssh))
        self.sleep = self.enterContext(patch.object(client.time, "sleep"))
        self.enterContext(patch.object(client, "UPLOAD_TURN", folder / "upload.lock"))
        self.enterContext(patch.object(client, "ADDRESS", folder / "address"))
        self.enterContext(patch.object(client.socket, "getaddrinfo", return_value=[object()]))
        self.faults, self.calls, self.argv, self.old_executor = {}, [], [], False

    def ssh(self, argv, stdin=None, **_kwargs):
        words = [w for w in shlex.split(argv[-1]) if "=" not in w][2:]
        action = words[0]
        self.calls.append(action)
        self.argv.append(argv)
        planned = self.faults.get(action, [])
        fault = planned.pop(0) if planned else None
        if isinstance(fault, str) and fault not in ("upload", "reply", "stall"):
            return subprocess.CompletedProcess(argv, 255, b"", fault.encode())
        data = stdin.read() if stdin else b""
        if fault == "upload":
            data = data[: len(data) // 2]
        out = io.BytesIO()
        text = io.TextIOWrapper(out, write_through=True)
        code, error = 0, ""
        try:
            if self.old_executor and action == "submit" and fault != "upload":
                self.accept(package()[1])
                text.write(json.dumps({"id": self.jobs()[-1], "state": "queued"}))
            else:
                with (patch.object(server.sys, "argv", ["server.py", *words]), contextlib.redirect_stdout(text),
                      patch.object(server.sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(data)))):
                    server.main()
        except (ValueError, OSError, tarfile.TarError) as exc:
            code, error = 2, str(exc)
        if callable(fault):
            fault()
        if fault == "stall":
            raise subprocess.TimeoutExpired(argv, 1)
        if fault in ("upload", "reply"):
            # A dying shared connection ends every session with 255 and no explanation.
            return subprocess.CompletedProcess(argv, 255, out.getvalue()[:10], b"")
        return subprocess.CompletedProcess(argv, code, out.getvalue(), error.encode())

    def accept(self, meta):
        with contextlib.closing(server.db()) as c, c:
            c.execute("INSERT INTO jobs(id,meta,state,created) VALUES(?,?,?,?)",
                      (server.uuid.uuid4().hex[:12], json.dumps(meta), "queued", time.time()))

    def jobs(self, state="queued"):
        with contextlib.closing(server.db()) as c:
            return [r["id"] for r in c.execute("SELECT id FROM jobs WHERE state=? ORDER BY created", (state,))]

    def cli(self, *args):
        out = io.StringIO()
        with (patch.object(client.sys, "argv", ["deck-runner", *args]), contextlib.redirect_stdout(out),
              contextlib.redirect_stderr(io.StringIO())):
            self.code = client.main()
        return out.getvalue()

    def submit(self):
        return json.loads(self.cli("submit", "--agent", "agent", "--label", "fixture"))

    def test_submit_never_deletes_the_copy_of_another_submit(self):
        temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(tempfile, "tempdir", str(temp)))
        for name in ("unsaved-edits", "older-client-uploading"):
            copy = temp / ("deck-snapshot-" + name)
            copy.mkdir()
            (copy / "only-version").write_text(name)
            os.utime(copy, (0, 0))
        self.submit()
        self.assertEqual({p.parent.name: p.read_text() for p in temp.glob("*/*")}, {
            "deck-snapshot-unsaved-edits": "unsaved-edits",
            "deck-snapshot-older-client-uploading": "older-client-uploading",
        })

    def test_station_checks_skip_history_but_recovery_keeps_request_ids(self):
        job = self.submit()["id"]
        self.assertIn("DECK_RUNNER_STATION_ONLY=1 ", self.argv[0][-1])
        with patch.dict(server.os.environ, DECK_RUNNER_STATION_ONLY="1"):
            station = client.call("status", summary=True)
        self.assertNotIn("jobs", station)
        self.assertTrue(station["alive"])
        self.assertEqual(station["projects"][0]["name"], "catalogue")
        self.assertEqual(client.resolve_request(REQUEST), job)
        self.assertNotIn("DECK_RUNNER_STATION_ONLY=", self.argv[-1][-1])

    def test_agents_on_the_same_mac_upload_one_at_a_time(self):
        held, started, never = [], threading.Event(), threading.Event()

        def upload(action, stdin=None, **_kwargs):
            held.append(action)
            started.set()
            never.wait(0.3)
            self.assertEqual(len(held), 1)
            held.pop()
            return {"id": "a" * 12, "state": "queued"}

        with (patch.object(client, "call", side_effect=upload), contextlib.redirect_stderr(io.StringIO()) as notice,
              concurrent.futures.ThreadPoolExecutor(3) as pool):
            package_path = client.snapshot()[0]
            sent = [pool.submit(client.send, package_path, REQUEST) for _ in range(3)]
            self.assertTrue(started.wait(5))
            self.assertEqual([job.result(10)["state"] for job in sent], ["queued"] * 3)
        self.assertIn("Aguardando a vez", notice.getvalue())

    def test_first_upload_and_retry_leave_the_dashboard_connection_free(self):
        self.faults = {"submit": ["upload"]}
        result = self.submit()
        self.assertEqual(self.jobs(), [result["id"]])
        self.assertEqual(self.calls.count("submit"), 2)
        for action, argv in zip(self.calls, self.argv):
            control = next(value for value in argv if value.startswith("ControlPath="))
            if action == "submit":
                self.assertEqual(control, "ControlPath=none")
                self.assertIn("StrictHostKeyChecking=yes", argv)
                self.assertIn("BatchMode=yes", argv)
            else:
                self.assertEqual(control, client.SSH[2])

    def test_mac_local_upload_prefers_available_ipv4_and_retry_uses_automatic_selection(self):
        with (patch.object(client.sys, "platform", "darwin"),
              patch.object(client, "HOST", "deck@station.local"),
              patch.object(client.socket, "getaddrinfo", return_value=[object()]) as lookup):
            self.faults = {"submit": ["upload"]}
            self.submit()
        lookup.assert_called_once_with("station.local", 22, client.socket.AF_INET, client.socket.SOCK_STREAM)
        first, retry = [v for op, v in zip(self.calls, self.argv) if op == "submit"]
        self.assertIn("-4", first)
        self.assertNotIn("-4", retry)
        self.assertIn("StrictHostKeyChecking=yes", first)
        self.assertNotIn("-4", self.argv[0])

    def test_ipv4_preference_does_not_retry_a_host_key_rejection(self):
        with (patch.object(client.sys, "platform", "darwin"),
              patch.object(client, "HOST", "deck@station.local")):
            self.faults = {"submit": ["Host key verification failed."]}
            client.ADDRESS.write_text("192.0.2.7")
            with self.assertRaises(client.RunnerError) as failure:
                self.submit()
            self.assertEqual(failure.exception.code, "ssh_host_key")
            self.assertEqual(self.calls, ["status", "submit"])
            self.assertTrue(client.ADDRESS.exists())

    def test_ipv6_only_local_name_and_other_destinations_keep_normal_resolution(self):
        with (patch.object(client.sys, "platform", "darwin"),
              patch.object(client.socket, "getaddrinfo", side_effect=OSError) as lookup):
            for host in ("deck@station.local", "deck@station.example", "deck@192.0.2.7"):
                with patch.object(client, "HOST", host):
                    self.submit()
                    self.assertNotIn("-4", self.argv[-1])
            self.assertEqual(lookup.call_count, 1)

    def test_submit_survives_each_moment_of_a_drop_with_one_job(self):
        for fault, uploads in (("ssh: connect to host h port 22: Operation timed out", 2),
                               ("ssh: Could not resolve hostname h", 2), ("ssh: connect to host h: Host is down", 2),
                               ("upload", 2), ("reply", 1), ("stall", 1)):
            with self.subTest(fault=fault):
                self.calls.clear()
                self.faults = {"submit": [fault]}
                result = self.submit()
                self.assertEqual(self.jobs(), [result["id"]])
                self.assertEqual((result["state"], result["tree"]), ("queued", "c" * 40))
                self.assertEqual(self.calls.count("submit"), uploads)
                self.assertEqual([p.name for p in (server.ROOT / "jobs").iterdir()], [result["id"]])
                with contextlib.closing(server.db()) as c, c:
                    c.execute("DELETE FROM jobs")
                server.shutil.rmtree(server.ROOT / "jobs")

    def test_executor_without_request_support_never_keeps_two_jobs(self):
        self.old_executor = True
        self.faults = {"submit": ["reply"]}
        result = self.submit()
        self.assertEqual(self.jobs(), [result["id"]])
        # The first upload is still being checked when the client looks for it.
        with contextlib.closing(server.db()) as c, c:
            c.execute("DELETE FROM jobs")
        self.faults = {"submit": ["Connection reset by peer"], "status": [None, lambda: self.accept(package()[1])]}
        result = self.submit()
        self.assertEqual(self.jobs(), [result["id"]])
        self.assertEqual(len(self.jobs("cancelled")), 1)

    def test_losing_the_network_while_dropping_a_copy_keeps_the_way_back(self):
        self.old_executor = True
        self.faults = {"submit": ["Connection reset by peer", "reply"], "cancel": ["Connection reset by peer"] * 4,
                       "status": [None, lambda: self.accept(package()[1])]}
        with self.assertRaisesRegex(client.RunnerError, f"deck-runner wait {REQUEST}"):
            self.submit()

    def test_lost_answers_are_asked_again_without_a_new_job(self):
        job = self.submit()["id"]
        log = server.ROOT / "jobs" / job / "output.log"
        log.write_text("one\ntwo\n")
        server.update(job, state="passed", finished=time.time(), exit_code=0)
        for args in (("wait", job, "--summary"), ("job", job), ("job", job, "--summary"), ("logs", job),
                     ("status", "--json"), ("cancel", job)):
            for fault in ("reply", "stall", "Connection closed by remote host"):
                with self.subTest(args=args, fault=fault):
                    self.faults = {args[0].replace("wait", "job"): [fault, fault, fault]}
                    self.assertIn("two" if args[0] == "logs" else job, self.cli(*args))
                    self.assertEqual(self.code, 0)
        self.assertEqual(self.calls.count("submit"), 1)

    def test_only_network_failures_are_repeated(self):
        for error, code in (("Permission denied (publickey).", "ssh_auth"),
                            ("Host key verification failed.", "ssh_host_key")):
            with self.subTest(code=code), self.assertRaises(client.RunnerError) as failure:
                self.calls.clear()
                self.faults = {"submit": [error] * 9}
                self.submit()
            self.assertEqual((failure.exception.code, self.calls), (code, ["status", "submit"]))
        self.calls.clear()
        self.faults = {}
        with patch.object(server, "ingest", side_effect=ValueError("Envio recusado. Disco cheio.")):
            with self.assertRaisesRegex(RuntimeError, "Disco cheio"):
                self.submit()
        self.assertEqual(self.calls, ["status", "submit"])
        self.sleep.assert_not_called()

    def test_waits_grow_and_differ_between_sessions(self):
        waits = []
        for _ in range(2):
            self.sleep.reset_mock()
            self.faults = {"status": ["Connection reset by peer"] * 9}
            with self.assertRaisesRegex(client.RunnerError, "4 tentativas"):
                self.cli("status")
            waits.append([c.args[0] for c in self.sleep.call_args_list])
        self.assertEqual(len(waits[0]), 3)
        self.assertGreater(waits[0][2], waits[0][0])
        self.assertNotEqual(waits[0], waits[1])

    def test_giving_up_says_whether_the_job_exists_and_how_to_resume(self):
        self.faults = {"submit": ["Connection reset by peer"] * 4}
        with self.assertRaisesRegex(client.RunnerError, "(?s)4 tentativas.*não existe no Deck.*de novo"):
            self.submit()
        self.assertEqual(self.jobs(), [])
        with self.assertRaisesRegex(client.RunnerError, "não tem tarefa"):
            self.cli("wait", REQUEST)
        self.faults = {"submit": ["reply"], "status": [None] + ["Connection reset by peer"] * 4}
        with self.assertRaisesRegex(client.RunnerError, f"(?s)sem confirmação.*deck-runner wait {REQUEST} --summary"):
            self.submit()
        job, = self.jobs()
        server.update(job, state="passed", finished=time.time(), exit_code=0)
        self.assertEqual(json.loads(self.cli("wait", REQUEST, "--summary"))["id"], job)

    def test_repeat_leaves_the_shared_connection_and_a_silent_name(self):
        address = Path(self.enterContext(tempfile.TemporaryDirectory())) / "address"
        self.enterContext(patch.object(client, "ADDRESS", address))
        self.enterContext(patch.object(client, "HOST", "deck@steamdeck.local"))
        address.write_text("192.0.2.7")
        silent = "ssh: Could not resolve hostname steamdeck.local"
        # The remembered address now answers as another machine, so the name is tried again.
        self.faults = {"status": [silent, "Host key verification failed."]}
        self.cli("status")
        first, by_address, by_name = self.argv
        self.assertNotIn("ControlPath=none", first)
        self.assertLess(by_address.index("ControlPath=none"), by_address.index(client.SSH[2]))
        self.assertIn("HostName=192.0.2.7", by_address)
        self.assertIn("HostKeyAlias=steamdeck.local", by_address)
        self.assertNotIn("HostName=192.0.2.7", by_name)
        self.assertFalse(address.exists())

    def test_every_call_has_a_limit_that_follows_the_upload_size(self):
        limits = {}

        def record(argv, stdin=None, timeout=None, **kwargs):
            limits[shlex.split(argv[-1])[-1]] = timeout
            return self.ssh(argv, stdin)

        with patch.object(client.subprocess, "run", side_effect=record):
            self.submit()
        self.assertGreaterEqual(limits["status"], 45)
        self.assertGreater(limits["submit"], limits["status"])


class RepeatedRequestTest(unittest.TestCase):
    setUp, accept, jobs = NetworkFailureTest.setUp, NetworkFailureTest.accept, NetworkFailureTest.jobs
    ssh = NetworkFailureTest.ssh

    def test_simultaneous_copies_of_a_request_become_one_job(self):
        data, _ = package()
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(lambda _: server.ingest(io.BytesIO(data)), range(4)))
        self.assertEqual({r["id"] for r in replies}, set(self.jobs()))
        self.assertEqual(len(self.jobs()), 1)
        self.assertEqual([p.name for p in (server.ROOT / "jobs").iterdir()], self.jobs())
        self.assertNotEqual(server.ingest(io.BytesIO(package("e" * 32)[0]))["id"], replies[0]["id"])
        with self.assertRaises(ValueError):
            server.ingest(io.BytesIO(package("not-an-id")[0]))

    def test_an_upload_cut_anywhere_leaves_nothing(self):
        data, _ = package()
        end = data.rindex(b"}") + 1
        for size in (0, 100, 512, 9000, 20480, 20992, 21000, end - 1):
            with self.subTest(size=size), self.assertRaises((ValueError, tarfile.TarError)):
                server.ingest(io.BytesIO(data[:size]))
            self.assertEqual((self.jobs(), list((server.ROOT / "jobs").iterdir())), ([], []))


if __name__ == "__main__":
    unittest.main()
