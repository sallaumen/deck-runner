import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from steam_home import bridge, game, install


def status(*jobs, **fields):
    return dict(observed_at=100, jobs=list(jobs), alive=True, paused=False, **fields)


class SummaryTests(unittest.TestCase):
    def test_whitelist_and_priority(self):
        meta = dict(project="project-1", owner="private", command="private", executor="mac")
        running = dict(state="running", meta=meta, started=83, activity="private")
        data = status(dict(state="passed", finished=96), dict(state="queued", created=98),
                      dict(running, started=90), running, slots=5, reason="private",
                      cpu_percent=23.2, gpu_percent=0, available_memory=5 * 2**30)
        self.assertEqual(bridge.summary(data, 100), {
            "alive": True, "paused": False, "running": 2, "queued": 1, "slots": 5,
            "cpu": 23, "gpu": 0, "free": 5.0, "project": "project-1", "remote": True,
            "state": "running", "age": 17, "history": ["passed"],
        })

    def test_oldest_queued_and_latest_finished_are_independent_of_creation_order(self):
        queue = [dict(state="queued", created=created) for created in (98, 70)]
        done = [dict(state="passed", finished=20), dict(state="timeout", finished=90)]
        self.assertEqual(bridge.summary(status(*queue, *done), 100)["age"], 30)
        result = bridge.summary(status(*done), 100)
        self.assertEqual((result["state"], result["age"]), ("timeout", 10))
        history = [dict(state="passed", finished=i) for i in range(19)] + done
        self.assertEqual(bridge.summary(status(*history), 100)["history"], ["passed"] * 11 + ["timeout"])

    def test_missing_or_expired_data_never_means_success(self):
        for data in [None, {}, status({}), status(""), status() | {"observed_at": 91},
                     status() | {"alive": "true"}, status() | {"observed_at": float("nan")}]:
            self.assertIsNone(bridge.summary(data, 100))
        raw = status(dict(state="running", meta={"project": "</script>"}), slots=True,
                     cpu_percent=float("inf"), gpu_percent=-1, available_memory=-1)
        summary = bridge.summary(raw, 100)
        self.assertTrue(all(summary[k] is None for k in ("project", "slots", "cpu", "gpu", "free", "age")))
        self.assertIsNone(bridge.summary(status(), 100)["state"])
        self.assertNotIn("script", json.dumps(summary, allow_nan=False))

    def test_only_local_shared_context(self):
        key = "A" * 32
        endpoint = "ws://127.0.0.1:8080/devtools/page/" + key
        target = dict(id=key, type="page", title="SharedJSContext", webSocketDebuggerUrl=endpoint,
                      url="https://steamloopback.host/routes/library/home")
        for change in [dict(title="Steam"), dict(type="iframe"), dict(id="../x"),
                       dict(url="https://steamloopback.host.example/"),
                       dict(webSocketDebuggerUrl="ws://example.org/")]:
            self.assertIsNone(bridge.endpoint([target | change]))
        self.assertEqual(bridge.endpoint([None, target]), endpoint)


class SessionTests(unittest.IsolatedAsyncioTestCase):
    async def test_wrong_route_never_polls_and_dispose_runs(self):
        socket = AsyncMock()
        socket.closed = False
        def result(i, value):
            return {"id": i, "result": {"result": {"value": value}}}
        socket.receive_json.side_effect = [
            {"method": "event"}, result(1, True), result(2, False), result(3, None), result(4, True)
        ]
        with patch.object(bridge, "fetch", new_callable=AsyncMock) as fetch, patch("asyncio.sleep"):
            await bridge.run_session(None, socket, "true", OSError)
        fetch.assert_not_called()
        last = socket.send_json.call_args.args[0]
        self.assertIn("dispose()", last["params"]["expression"])
        self.assertIn(bridge.TRUSTED, last["params"]["expression"])


class GameTests(unittest.TestCase):
    def test_set_property_uses_runtime_user_slice_and_falls_back_on_failure(self):
        with patch.object(game.subprocess, "run") as run:
            game.apply("400000 100000")
            self.assertEqual(run.call_args.args[0],
                ["systemctl", "--user", "set-property", "--runtime", "decktests.slice", "CPUQuota=400%"])
            run.side_effect = OSError()
            with patch.object(game, "QUOTA") as quota:
                game.apply("700000 100000")
                quota.write_text.assert_called_once_with("700000 100000")

    def test_quota_is_shared_preserves_stricter_limits_and_restores_after_exit(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for key in ("QUOTA", "BACKUP", "LEASE"):
            self.enterContext(patch.object(game, key, folder/key))
        self.enterContext(patch.object(game.os, "cpu_count", return_value=8))
        self.enterContext(patch.object(game, "apply", side_effect=game.QUOTA.write_text))
        for initial, limited in [("700000", "400000"), ("max", "400000"), ("150000", "150000")]:
            game.QUOTA.write_text(initial + " 100000")
            game.observe(True)
            game.observe(True)
            self.assertTrue(game.LEASE.exists())
            self.assertEqual(game.QUOTA.read_text(), limited + " 100000")
            game.observe(False)
            self.assertFalse(game.LEASE.exists())
            self.assertEqual(game.QUOTA.read_text(), initial + " 100000")
        game.QUOTA.write_text("700000 100000")
        game.observe(True)
        game.QUOTA.write_text("200000 100000")
        game.restore()
        self.assertEqual(game.QUOTA.read_text(), "200000 100000")


class InstallationTests(unittest.TestCase):
    def test_reinstall_and_remove_only_companion_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "home"
            unit = Path(tmp) / install.UNIT
            with (patch.object(install, "DEST", dest), patch.object(install, "SERVICE", unit),
                  patch.object(install, "systemctl", return_value=0) as ctl,
                  patch.object(install.subprocess, "run"), patch("builtins.print")):
                install.install()
                install.install()
                self.assertTrue(unit.exists())
                with patch.object(bridge, "ROOT", dest):
                    self.assertIn("data:image/webp;base64,", bridge.installer())
                (dest / "keep").touch()
                install.uninstall()
                install.uninstall()
                self.assertEqual(list(dest.iterdir()), [dest / "keep"])
                self.assertFalse(unit.exists())
                ctl.assert_any_call("restart", install.UNIT)
                ctl.assert_any_call("disable", "--now", install.UNIT)
                self.assertNotIn("deck-runner.service", str(ctl.call_args_list))
