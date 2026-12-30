import base64
import concurrent.futures
import contextlib
import hashlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import client
import mac_worker
import relay
import scheduler
import server


class GameSignalTest(unittest.TestCase):
    def test_desktop_launch_and_exit_ignore_shortcuts_and_unrelated_processes(self):
        proc = Path(self.enterContext(tempfile.TemporaryDirectory()))
        pid = proc / "123"
        pid.mkdir()
        command = pid / "cmdline"
        exe = pid / "exe"
        exe.symlink_to((Path.home() / ".steam/steam/steamrt64/reaper").resolve())
        def launch(app):
            command.write_bytes(b"\0".join([b"reaper", b"SteamLaunch", b"AppId=" + app,
                                             b"--", b"/disk/steamapps/common/Game/run", b""]))
        launch(b"3000000000")
        self.assertFalse(relay.steam_game_running(1, proc))
        launch(b"123")
        self.assertTrue(relay.steam_game_running(2, proc))
        command.unlink()
        self.assertFalse(relay.steam_game_running(3, proc))
        launch(b"123")
        exe.unlink()
        exe.symlink_to("/bin/other")
        self.assertFalse(relay.steam_game_running(4, proc))

    def test_desktop_detection_requires_opt_in_and_expired_lease(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        with (patch.object(relay, "GAME_PRIORITY", root / "priority"),
              patch.object(relay, "PLAYING_LEASE", root / "lease"),
              patch.object(relay, "steam_game_running", return_value=True) as scan,
              patch.object(relay.time, "monotonic", return_value=100)):
            self.assertFalse(relay.playing())
            relay.GAME_PRIORITY.touch()
            relay.PLAYING_LEASE.write_text("95")
            self.assertTrue(relay.playing())
            scan.assert_not_called()
            relay.PLAYING_LEASE.write_text("88")
            self.assertTrue(relay.playing())
            scan.assert_called_once()
            scan.return_value = False
            self.assertFalse(relay.playing())


class MacStartFeedTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(mac_worker, "ROOT", root))
        (root / "current").mkdir()
        self.feed = root / "recent-starts.json"
        self.task = dict(phase="ready", token="private", name="container", job="a"*12,
                         project="fixture", timeout=30, arch="arm64", digest="hash", image="image")

    def test_only_confirmed_docker_start_and_no_replay_on_recovery(self):
        with patch.object(mac_worker, "docker", return_value="") as docker:
            for reason in ("stale", "cancel", "timeout", "disk_limit"):
                mac_worker.run(lambda op, **kw: {reason: True} if op == "start" else {"stale": True},
                               self.task.copy())
            self.assertFalse(self.feed.exists())
            with patch.object(mac_worker, "docker", side_effect=OSError), self.assertRaises(OSError):
                mac_worker.run(lambda *a, **kw: {}, self.task.copy())
            self.assertFalse(self.feed.exists())
            def contact(op, **kw):
                return {"stale": op == "sync"}
            mac_worker.run(contact, self.task)
            docker.assert_any_call("start", "container", timeout=30)
            row, = json.loads(self.feed.read_text())
            self.assertEqual(row, dict(job="a"*12, project="fixture", started=unittest.mock.ANY))
            self.assertIs(type(row["started"]), int)
            self.feed.unlink()
            mac_worker.run(contact, self.task)
            self.assertFalse(self.feed.exists())

    def test_bounded_deduplicated_feed_recovers_and_ignores_legacy_records(self):
        mac_worker.record_start({})
        self.assertFalse(self.feed.exists())
        self.feed.write_text("invalid")
        for index in range(36):
            task = dict(self.task, job=f"{index:012x}")
            mac_worker.record_start(task)
            mac_worker.record_start(task)
        rows = json.loads(self.feed.read_text())
        self.assertEqual([r["job"] for r in rows], [f"{n:012x}" for n in range(4, 36)])
        self.assertNotIn("private", self.feed.read_text())
        with patch.object(mac_worker, "save", side_effect=OSError), contextlib.redirect_stderr(None):
            mac_worker.record_start(self.task)


class MacSlotTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(server, "ROOT", root))
        self.enterContext(patch.object(server, "available_memory", return_value=10*server.GIB))
        space = server.shutil.disk_usage(root)._replace(free=32*server.GIB)
        self.enterContext(patch.object(server.shutil, "disk_usage", return_value=space))
        server.setting("instance_id", "demo")
        server.setting("heartbeat", time.time())
        self.project = server.register(dict(name="fixture", profile="python", common="/demo",
                                             port=5432, db_user="postgres"))
        self.job = "a"*12
        self.poll()

    def rpc(self, op, **kw):
        return relay.exchange(server.db, server.ROOT, dict(version=1, instance="demo",
                              owner="session", op=op, **kw))

    def poll(self, free=4096):
        return self.rpc("poll", projects=["fixture"], free_mib=free)

    def enqueue(self, job=None, budget=1280):
        job = job or self.job
        path = server.ROOT / "jobs" / job
        path.mkdir(parents=True)
        (path / "snapshot.bundle").write_bytes(b"demo")
        meta = dict(project="fixture", timeout=30, tree="2"*40, snapshot_commit="3"*40,
                    command=["python3","-m","unittest"], budget_mib=budget,
                    bundle_sha256=hashlib.sha256(b"demo").hexdigest())
        with contextlib.closing(server.db()) as c, c:
            c.execute("INSERT INTO jobs(id,state,created,meta) VALUES(?,'queued',?,?)",
                      (job, time.time(), json.dumps(meta)))
            relay.on_submit(c, job, meta)

    def select(self, action="send", target=None, revision=""):
        relay.select(server.db, server.ROOT, action, target or self.job, revision)

    def start(self):
        self.enqueue()
        self.select()
        offer = self.poll()
        token = offer["token"]
        self.assertEqual(self.rpc("fetch", token=token, offset=0)["chunk"], "ZGVtbw==")
        self.rpc("start", token=token, image="id", arch="arm64", digest=offer["meta"]["bundle_sha256"])
        return token

    def assist(self, free=4096, reason=""):
        return self.rpc("poll", projects=["fixture"], free_mib=free, assist=True, reason=reason)

    def test_expanded_mix_gates_are_not_offered_to_an_older_mac_worker(self):
        server.register(dict(name="fixture", profile="mix", common="/demo",
                             port=5432, db_user="postgres", update=True))
        self.enqueue()
        meta = json.loads(server.jobrow(self.job)["meta"])
        meta["command"] = ["npm", "test", "--prefix", "assets"]
        server.update(self.job, meta=json.dumps(meta))
        self.enqueue("b"*12)
        with self.assertRaisesRegex(ValueError, "somente no Deck"):
            self.select()
        self.assist()
        self.assertFalse(server.status()["mac"].get("phase"))
        self.assertEqual(server.claim(gaming=True), self.job)
        self.assertFalse(server.status()["mac"].get("phase"))

    def test_mix_gate_guard_does_not_change_existing_node_reservation(self):
        server.register(dict(name="fixture", profile="node", common="/demo",
                             port=5432, db_user="postgres", update=True))
        self.enqueue()
        meta = json.loads(server.jobrow(self.job)["meta"])
        meta["command"] = ["npm", "test", "--prefix", "assets"]
        server.update(self.job, meta=json.dumps(meta))
        self.select()
        self.assertEqual(server.status()["mac"]["job"], self.job)

    def test_mac_pulls_backlog_without_game_during_local_cpu_guard(self):
        self.enqueue()
        self.enqueue("b"*12)
        server.setting("cpu_guard", "1")
        self.assertEqual(self.poll(), {})
        offer = self.assist()
        self.assertTrue(offer["assist"])
        self.assertEqual(offer["job"], self.job)
        self.assertTrue(server.status()["mac"]["assist_enabled"])
        self.assertEqual(self.assist()["token"], offer["token"])
        relay.expire(server.db, server.ROOT)
        self.rpc("fetch", token=offer["token"], offset=0, bulk=True)
        response = self.rpc("start", token=offer["token"], image="id", arch="arm64",
                            digest=offer["meta"]["bundle_sha256"])
        self.assertEqual(response["offset"], 0)
        self.assertEqual(self.assist(), {})
        self.assertTrue(self.rpc("finish", token=offer["token"], offset=0, code=2, state="failed")["done"])
        receipt = json.loads((server.ROOT/"jobs"/self.job/"result.json").read_text())
        self.assertEqual((receipt["id"], receipt["state"], receipt["meta"]["executor"]),
                         (self.job, "failed", "mac"))

    def test_single_waiter_gets_deck_grace_then_can_move(self):
        self.enqueue()
        self.assertEqual(self.assist(), {})
        server.update(self.job, created=time.time()-11)
        self.assertEqual(self.assist()["job"], self.job)
        self.assertEqual(self.poll(), {})  # operator reverted to manual
        self.assertEqual(self.assist(), {})
        self.assertEqual(server.claim(), self.job)

    def test_assist_never_skips_project_head_or_overrides_pause_or_reservation(self):
        self.enqueue(budget=2560)
        self.enqueue("b"*12)
        self.assertEqual(self.assist(free=1280), {})
        self.assertEqual(self.assist(reason="Ocupado"), {})
        server.setting("paused", "1")
        self.assertEqual(self.assist(), {})
        server.setting("paused", "0")
        self.select()
        self.assertFalse(self.assist()["assist"])
        self.select("undo", revision=server.status()["mac"]["revision"])
        self.assertEqual(self.assist(), {})
        self.assertEqual(server.claim(), self.job)

    def test_fetch_preserves_old_chunk_size_and_supports_larger_reads(self):
        self.enqueue()
        data = b"z"*(4*relay.CHUNK+9)
        (server.ROOT/"jobs"/self.job/"snapshot.bundle").write_bytes(data)
        self.select()
        token = self.poll()["token"]
        def get(offset, **kw):
            return base64.b64decode(self.rpc("fetch", token=token, offset=offset, **kw)["chunk"])
        self.assertEqual(len(get(0)), relay.CHUNK)
        self.assertEqual(get(0, bulk=True)+get(4*relay.CHUNK, bulk=True), data)

    def test_worker_retries_only_the_missing_bytes_and_preserves_the_cache_key(self):
        self.enqueue()
        self.select()
        offer = self.poll()
        offer["project"]["profile"] = "mix"
        offer["meta"]["command"] = ["mix", "test"]
        cfg = dict(projects={"fixture":dict(project=offer["project"], image="sha256:"+"a"*64, arch="arm64")})
        offsets = []
        def fetch(op, **kwargs):
            self.assertEqual(op, "fetch")
            self.assertTrue(kwargs["bulk"])
            offsets.append(kwargs["offset"])
            if len(offsets) == 2:
                raise TimeoutError("response lost")
            return self.rpc(op, **kwargs)
        (server.ROOT/"current").mkdir()
        caps = dict(projects=["fixture"], free_mib=3000)
        with (patch.object(mac_worker, "ROOT", server.ROOT),
              patch.object(mac_worker, "capabilities", return_value=caps),
              patch.object(mac_worker, "verify_bundle", return_value="abc"),
              patch.object(mac_worker, "docker", return_value="5000000 5000000 avg60=0") as docker):
            ready = mac_worker.prepare(cfg, fetch, offer)
        self.assertEqual(ready["digest"], offer["meta"]["bundle_sha256"])
        self.assertEqual(offsets, [0, 4, 4])
        create = next(call.args for call in docker.call_args_list if call.args[0]=="create")
        self.assertIn("--env=MIX_TEST_PARTITION=_deck_mac", create)
        self.assertTrue(any(item.endswith("-abc-_build:/work/_build") for item in create))

    def test_undo_after_automatic_offer_cannot_restart_or_duplicate(self):
        self.enqueue()
        self.enqueue("b"*12)
        offer = self.assist()
        self.select("undo", revision=server.status()["mac"]["revision"])
        self.assertTrue(self.rpc("start", token=offer["token"])["stale"])
        self.assertEqual(self.assist(), {})
        self.assertEqual(server.claim(), self.job)

    def test_game_offloads_even_when_local_cpu_blocked_and_does_not_repeat(self):
        self.enqueue()
        self.assertIsNone(server.claim(gaming=True, local_blocked=True))
        offer = self.poll()
        self.assertEqual(offer["job"], self.job)
        self.assertTrue(server.status()["mac"]["automatic"])
        self.rpc("reject", token=offer["token"])
        self.assertEqual(server.claim(gaming=True), self.job)
        self.assertNotIn("job", self.poll())

    def test_game_falls_back_when_mac_lacks_ram_or_is_stale(self):
        self.poll(free=1024)
        self.enqueue()
        self.assertEqual(server.claim(gaming=True), self.job)
        self.enqueue("b"*12)
        self.poll()
        with patch("relay.time.time", return_value=time.time()+20):
            self.assertEqual(server.claim(gaming=True), "b"*12)

    @patch("relay.playing", return_value=True)
    def test_slow_preparation_keeps_original_deadline(self, _):
        self.enqueue()
        server.claim(gaming=True)
        token = self.poll()["token"]
        self.rpc("fetch", token=token, offset=0)
        now = time.time()
        with patch("relay.time.time", return_value=now+20):
            relay.expire(server.db, server.ROOT)
            self.assertIsNone(server.claim(gaming=True))
            self.rpc("fetch", token=token, offset=0)
        with patch("relay.time.time", return_value=now+121):
            relay.expire(server.db, server.ROOT)
            self.assertEqual(server.claim(gaming=True), self.job)
            self.assertTrue(self.rpc("start", token=token)["stale"])

    @patch("relay.playing", return_value=True)
    def test_silent_mac_before_fetch_releases_reservation(self, _):
        self.enqueue()
        server.claim(gaming=True)
        with patch("relay.time.time", return_value=time.time()+20):
            relay.expire(server.db, server.ROOT)
            self.assertEqual(server.claim(gaming=True), self.job)

    def test_end_of_game_releases_unstarted_automatic_offer(self):
        self.enqueue()
        self.assertIsNone(server.claim(gaming=True))
        offer = self.poll()
        with patch("relay.playing", return_value=False):
            relay.expire(server.db, server.ROOT)
        self.assertTrue(self.rpc("start", token=offer["token"])["stale"])
        self.assertEqual(server.claim(), self.job)

    def test_end_of_game_never_duplicates_started_work(self):
        self.enqueue()
        server.claim(gaming=True)
        offer = self.poll()
        with patch("relay.playing", return_value=True):
            self.rpc("start", token=offer["token"], image="id", arch="arm64",
                     digest=offer["meta"]["bundle_sha256"])
        with patch("relay.playing", return_value=False):
            relay.expire(server.db, server.ROOT)
        self.assertEqual(server.jobrow(self.job)["state"], "running")
        self.assertIsNone(server.claim())

    def test_game_respects_pause_and_explicit_reservation(self):
        self.enqueue()
        server.setting("paused", "1")
        self.assertIsNone(server.claim(gaming=True))
        self.assertNotIn("job", self.poll())
        server.setting("paused", "0")
        self.select()
        server.claim(gaming=True)
        slot = server.status()["mac"]
        self.assertFalse(slot["automatic"])
        self.select("undo", revision=slot["revision"])
        self.assertEqual(server.claim(gaming=True), self.job)

    def test_docker_timeout_does_not_report_an_offline_engine(self):
        cfg = {"projects": {"sample": {"image": "image-id"}}}
        for error, code in [("29.0","metrics"), (OSError(), "docker_down"),
                            (mac_worker.subprocess.TimeoutExpired("docker", 4), "slow")]:
            with patch.object(mac_worker, "ROOT", server.ROOT), patch.object(
                    mac_worker, "docker", side_effect=[mac_worker.subprocess.TimeoutExpired("docker", 15), error]
                    ), patch.object(mac_worker.sys, "platform", "linux"):
                self.assertEqual(mac_worker.capabilities(cfg)["code"], code)

    def test_single_authorization_across_local_and_manual_claims(self):
        self.enqueue()
        def take(i):
            try:
                if i % 2:
                    self.select()
                    return "mac"
                return server.claim()
            except ValueError:
                return None
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            self.assertEqual(sum(bool(j) for j in pool.map(take, range(8))), 1)

    def test_fifo_undo_expiration_and_stale_start(self):
        self.enqueue()
        self.enqueue("b"*12)
        with self.assertRaises(ValueError):
            self.select(target="b"*12)
        self.select()
        offer = self.poll()
        self.assertIsNone(server.claim())
        mac = server.status()["mac"]
        self.assertNotIn("token", mac)
        self.assertNotIn("owner", mac)
        self.select("undo", revision=mac["revision"])
        self.assertTrue(self.rpc("start", token=offer["token"])["stale"])
        with self.assertRaises(ValueError):
            self.select()
        self.select(revision=server.status()["mac"]["revision"])
        with patch("relay.time.time", return_value=time.time()+121):
            relay.expire(server.db, server.ROOT)
        self.assertEqual(server.claim(), self.job)

    def test_next_consumed_once_and_no_reserved_local_resources(self):
        self.select("next", "fixture")
        self.enqueue()
        self.enqueue("b"*12)
        offer = self.poll()
        self.assertEqual(offer["job"], self.job)
        self.rpc("start", token=offer["token"], digest=offer["meta"]["bundle_sha256"], image="id", arch="arm64")
        self.assertEqual(server.status()["scheduler"]["hard_reserved_mib"], 0)
        self.assertEqual(server.claim(), "b"*12)
        self.assertEqual(self.poll(), {})

    def test_logs_resume_after_lost_ack_and_wait_contract(self):
        token = self.start()
        text = b"Ran 4 tests in 0.1s\n\nOK\n"
        chunk = base64.b64encode(text).decode()
        for offset, expected in [(9,0), (0,len(text)), (0,len(text))]:
            self.assertEqual(self.rpc("log", token=token, offset=offset, chunk=chunk)["offset"], expected)
        args = dict(token=token, state="passed", code=0)
        self.assertEqual(self.rpc("finish", offset=0, **args)["offset"], len(text))
        self.assertTrue(self.rpc("finish", offset=len(text), **args)["done"])
        self.assertTrue(self.rpc("finish", offset=len(text), **args)["stale"])
        folder = server.ROOT/"jobs"/self.job
        self.assertEqual((folder/"output.log").read_bytes(), text)
        self.assertFalse((folder/"snapshot.bundle").exists())
        receipt = json.loads((folder/"result.json").read_text())
        self.assertEqual(receipt["meta"]["executor"], "mac")
        self.assertEqual(client.job_summary(receipt)["tree"], "2"*40)
        self.assertEqual(receipt["state"], "passed")

    def test_cancel_beats_late_success(self):
        token = self.start()
        server.cancel(self.job)
        self.assertTrue(self.rpc("sync", token=token)["cancel"])
        self.rpc("finish", token=token, state="passed", code=0, offset=0)
        self.assertEqual(server.jobrow(self.job)["state"], "cancelled")

    def test_expired_running_job_never_reenters_queue(self):
        token = self.start()
        with patch("relay.time.time", return_value=time.time()+relay.GRACE+40):
            relay.expire(server.db, server.ROOT)
        self.assertEqual(server.jobrow(self.job)["state"], "interrupted")
        self.assertTrue(self.rpc("sync", token=token)["stale"])
        self.assertIsNone(server.claim())

    def test_preparation_failure_preserves_position(self):
        self.enqueue()
        self.select()
        token = self.poll()["token"]
        self.rpc("reject", token=token)
        self.assertEqual(server.claim(), self.job)

    def test_offline_memory_pause_and_station_mismatch(self):
        self.enqueue(budget=2560)
        self.poll(free=2000)
        with self.assertRaisesRegex(ValueError, "Memória"):
            self.select()
        self.poll()
        with patch("relay.time.time", return_value=time.time()+16), self.assertRaisesRegex(ValueError, "sinal"):
            self.select()
        server.setting("paused", "1")
        with self.assertRaisesRegex(ValueError, "pausada"):
            self.select()
        server.setting("instance_id", "other")
        with self.assertRaises(ValueError):
            self.poll()

    def test_pause_after_download_invalidates_reservation(self):
        self.enqueue()
        self.select()
        offer = self.poll()
        server.setting("paused", "1")
        self.assertTrue(self.rpc("start", token=offer["token"])["stale"])
        self.assertEqual(server.jobrow(self.job)["state"], "queued")

    def test_cpu_pressure_blocks_only_local_start(self):
        server.setting("cpu_guard", "1")
        self.enqueue()
        self.assertIsNone(server.claim())
        self.select()
        self.assertEqual(self.poll()["job"], self.job)

    def test_local_allowlist_must_match_project_and_command(self):
        self.enqueue()
        self.select()
        offer = self.poll()
        config = {"projects":{"fixture":{"project":self.project}}}
        mac_worker.validate(config, offer)
        offer["meta"]["command"] = ["sh"]
        with self.assertRaises(ValueError):
            mac_worker.validate(config, offer)

    def test_memory_estimate_accounts_for_other_docker_containers(self):
        cfg = {"projects": {"sample": {"image": "image-id"}}}
        values = [str(3072*server.MIB), "image-id", "512MiB / 3GiB\n1GiB / 3GiB"]
        with patch.object(mac_worker, "ROOT", server.ROOT), patch.object(
                mac_worker, "docker", side_effect=values), patch.object(mac_worker.sys, "platform", "linux"):
            self.assertEqual(mac_worker.capabilities(cfg)["free_mib"], 1152)

    def test_next_expires_without_consuming_a_later_submission(self):
        self.select("next", "fixture")
        with patch("relay.time.time", return_value=time.time()+301):
            relay.expire(server.db, server.ROOT)
        self.enqueue()
        self.assertEqual(self.poll(), {})
        self.assertEqual(server.claim(), self.job)

    def test_reservation_cancellation_never_waits_for_mac(self):
        self.enqueue()
        self.select()
        token = self.poll()["token"]
        server.cancel(self.job)
        self.assertEqual(server.jobrow(self.job)["state"], "cancelled")
        self.assertTrue(self.rpc("start", token=token)["stale"])
        self.assertNotIn("phase", server.status()["mac"])

    def test_cpu_windows_do_not_flap(self):
        guard = scheduler.CpuGuard()
        for i in range(0, 10, 2):
            self.assertFalse(guard.sample(i, 99))
        self.assertTrue(guard.sample(10, 99))
        for i in range(12, 26, 2):
            self.assertTrue(guard.sample(i, 80))
        self.assertFalse(guard.sample(26, 80))
        self.assertFalse(guard.sample(29, None))
