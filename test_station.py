import contextlib
import gzip
import http.client
import importlib.util
import io
import json
import shutil
import socket
import subprocess
import tempfile
import threading
import unittest
import urllib.parse
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import display
import server
import settings
from mac import link_status


class HttpTest(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(server, "ROOT", Path(tmp)))
        self.enterContext(
            patch.object(server, "available_memory", return_value=9 * server.GIB)
        )
        self.http = self.serve(server.Handler)

    def serve(self, handler):
        http = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.addCleanup(http.server_close)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        return http

    def request(self, path="/", method="GET", body=None, headers=None, station=None):
        with contextlib.closing(
            http.client.HTTPConnection(
                "127.0.0.1", (station or self.http).server_port, timeout=2
            )
        ) as c:
            c.request(method, path, body, headers or {})
            r = c.getresponse()
            return r.status, dict(r.getheaders()), r.read()

    def test_accelerator_console_and_api_are_read_only_and_host_checked(self):
        from accelerator import Receipt
        receipt = Receipt("vulkan", "whisper_alignment", 123, server.ROOT / "accelerators")
        receipt.phase("running")
        receipt.phase("returning", output_bytes=51)
        receipt.finish()
        code, _, raw = self.request("/api/accelerators?hours=6")
        self.assertEqual(code, 200)
        data = json.loads(raw)
        self.assertEqual(data["recent"][0]["output_bytes"], 51)
        self.assertEqual(data["recent"][0]["state"], "passed")
        self.assertNotIn("pid", data["recent"][0])
        self.assertEqual(self.request("/api/accelerators?hours=7")[0], 400)
        self.assertEqual(self.request("/api/accelerators?hours=6&hours=24")[0], 400)
        self.assertEqual(self.request("/api/accelerators", headers={"Host": "elsewhere.invalid"})[0], 403)
        code, _, raw = self.request("/api/hardware-history?hours=1")
        self.assertEqual(code, 200)
        self.assertEqual(len(json.loads(raw)["series"]["gpu_percent"]["mean"]), 60)
        self.assertEqual(self.request("/api/hardware-history?hours=2")[0], 400)
        for url in ("/accelerators", "/assets/accelerators.js", "/assets/accelerators.css"):
            self.assertEqual(self.request(url)[0], 200)

    def test_status_negotiates_gzip_without_changing_history_or_other_responses(self):
        state = dict(instance="station", alive=True, jobs=[{"id": str(i)} for i in range(300)])
        with patch.object(server, "status", return_value=state):
            _, _, plain = self.request("/api/status")
            self.assertEqual(json.loads(plain), state)
            for encoding in ("identity", "br, gzip;q=0", "xgzip"):
                _, headers, body = self.request("/api/status", headers={"Accept-Encoding": encoding})
                self.assertNotIn("Content-Encoding", headers)
                self.assertEqual(body, plain)
            accept = {"Accept-Encoding": "br, GZip, deflate"}
            code, headers, body = self.request("/api/status", headers=accept)
            self.assertEqual(code, 200)
            self.assertEqual(headers.get("Content-Encoding"), "gzip")
            self.assertEqual(headers.get("Vary"), "Accept-Encoding")
            self.assertEqual(int(headers["Content-Length"]), len(body))
            self.assertLess(len(body), len(plain))
            self.assertEqual(gzip.decompress(body), plain)
            self.assertNotIn("Content-Encoding", self.request("/", headers=accept)[1])

    def test_station_probe_omits_jobs_without_changing_regular_status(self):
        state = dict(instance="station", alive=True, jobs=[{"id": "active"}])
        with patch.object(server, "status", return_value=state):
            code, _, body = self.request("/api/status?view=station")
            self.assertEqual(code, 200)
            self.assertEqual(json.loads(body), {"instance": "station", "alive": True})
            self.assertEqual(json.loads(self.request("/api/status")[2])["jobs"], [{"id": "active"}])

    def test_assets_and_status_are_served_only_on_expected_host(self):
        for url in [
            "/",
            "/assets/dashboard.css",
            "/assets/dashboard.js",
            "/assets/motion.js",
            "/assets/motion.css",
            "/assets/station.css",
            "/assets/gantry.webp",
            "/assets/cargo.webp",
            "/assets/pilot.png",
            "/assets/station-pixel-atlas.webp",
            "/assets/pet-expressions.webp",
            "/assets/barlow-semibold.ttf",
            "/assets/chakrapetch-semibold.ttf",
            "/assets/dispatch-motion.js",
            "/assets/controller.js",
            "/assets/activity.js",
            "/assets/limits.js",
            "/assets/icon.svg",
        ]:
            code, headers, body = self.request(url)
            self.assertEqual(code, 200)
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            self.assertTrue(body)
            if url.endswith(".webp"):
                self.assertEqual(headers["Content-Type"], "image/webp")
                self.assertEqual(body[8:12], b"WEBP")
        for url in ("/assets/dashboard.html", "/assets/missing.js", "/assets/../server.py",
                    "/assets/web/icon.svg", "/assets/Icon.svg"):
            self.assertEqual(self.request(url)[0], 404, url)
        self.assertEqual(
            self.request(headers={"Host": "not-the-station.invalid"})[0], 403
        )
        self.assertEqual(json.loads(self.request("/api/status")[2])["slots"], 5)

    def test_local_appearance_is_optional_and_only_returns_valid_registered_icons(self):
        path = server.ROOT / 'appearance.json'
        projects = [{'name': 'atlas'}, {'name': 'orbita'}, {'name': 'sinal'}]
        self.assertEqual(server.station_appearance(projects), {})
        path.write_text('{')
        self.assertEqual(server.station_appearance(projects), {})
        path.write_text(json.dumps({
            'atlas': {'icon': 'robot', 'unrelated': 'ignored'},
            'orbita': {'icon': 'invalid'},
            'sinal': {'icon': ['cargo']},
            'other': {'icon': 'music'},
        }))
        self.assertEqual(server.station_appearance(projects), {'atlas': {'icon': 'robot'}})
        with contextlib.closing(server.db()) as c, c:
            c.execute('INSERT INTO projects VALUES (?,?,?)', ('atlas', '/repo/.git', '{"name":"atlas"}'))
        self.assertEqual(json.loads(self.request('/api/status')[2])['appearance'], {'atlas': {'icon': 'robot'}})

    def test_weekly_is_bounded_and_does_not_fabricate_early_days(self):
        from datetime import datetime, timezone, timedelta
        now = datetime.now(timezone.utc)
        with contextlib.closing(server.db()) as c, c:
            for i, age in enumerate((100, 1, 0, 0)):
                c.execute("INSERT INTO jobs(id,meta,state,created) VALUES(?,?,?,?)",
                          (str(i), '{}', 'queued', (now - timedelta(days=age)).timestamp()))
        code, _, raw = self.request("/api/weekly")
        self.assertEqual(code, 200)
        data = json.loads(raw)
        self.assertEqual(data['first'], (now - timedelta(days=100)).date().isoformat())
        self.assertEqual(data['start'], (now - timedelta(days=83)).date().isoformat())
        self.assertEqual(data['days'], {now.date().isoformat(): 2,
                                       (now - timedelta(days=1)).date().isoformat(): 1})
        self.assertEqual(self.request('/api/weekly', headers={'Host': 'elsewhere.invalid'})[0], 403)

    def test_all_shipped_browser_assets_match_files(self):
        mime = {'.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml',
                '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf'}
        for path in Path(server.__file__).with_name('web').iterdir():
            if path.suffix not in mime:
                continue
            with self.subTest(asset=path.name):
                code, headers, body = self.request('/assets/' + path.name)
                self.assertEqual(code, 200)
                self.assertEqual(headers['Content-Type'].split(';')[0], mime[path.suffix])
                self.assertEqual(body, path.read_bytes())

    def test_telemetry_contains_only_live_counts_and_machine_measurements(self):
        server.setting("instance_id", "bench")
        server.setting("paused", "1")
        with contextlib.closing(server.db()) as c, c:
            for state in ["running", "queued", "queued", "passed"]:
                c.execute("INSERT INTO jobs(id,meta,state,created,finished) VALUES(hex(randomblob(6)),?,?,1,?)",
                          ('{"project":"private-project"}', state, 2 if state == "passed" else None))
        with patch.object(server, "status", side_effect=AssertionError("full history read")), \
                patch.object(server, "tail_log", side_effect=AssertionError("log read")):
            with patch.object(server.telemetry, "gpu", return_value=dict(
                    gpu_percent=37, gpu_vram_used=256, gpu_vram_total=1024,
                    gpu_gtt_used=None, gpu_gtt_total=None)):
                code, headers, raw = self.request("/api/telemetry")
        data = json.loads(raw)
        self.assertEqual((code, headers["Cache-Control"], data["instance"]), (200, "no-store", "bench"))
        self.assertEqual(data["schema"], "deck-runner.telemetry.v1")
        self.assertEqual(data["gpu_percent"], 37)
        self.assertEqual(data["gpu_vram_total"], 1024)
        self.assertIsNone(data["gpu_gtt_used"])
        self.assertEqual(data["runner"], dict(alive=False, paused=True, slots=5, running=1, queued=2))
        self.assertEqual((data["disk_admit"], data["disk_reserve"]), (server.storage.ADMIT_AT, server.storage.RESERVE))
        self.assertLess(len(raw), 2048)
        self.assertNotIn(b"private-project", raw)
        self.assertEqual(self.request("/api/telemetry", headers={"Host": "elsewhere.invalid"})[0], 403)

    def test_activity_is_available_with_empty_history_and_rejects_unknown_periods(self):
        for query, seconds in [("", 900), ("?hours=24", 3600)]:
            code, _, raw = self.request("/api/activity" + query)
            self.assertEqual(code, 200)
            view = json.loads(raw)
            self.assertEqual(view["bucket_seconds"], seconds)
            self.assertEqual(view["end"] - view["start"], 24 * seconds)
            self.assertEqual(view["projects"], [])
            self.assertEqual(set(view["queue"]), {"arrivals", "started", "finished", "queued",
                             "running", "queued_peak", "running_peak"})
            self.assertTrue(all(values == [0] * 24 for values in view["queue"].values()))
        for query in ["?hours=0", "?hours=", "?hours=6&hours=24"]:
            self.assertEqual(self.request("/api/activity" + query)[0], 400)

    def test_boot_signal_waits_for_steam_without_blocking_the_queue(self):
        with patch.object(server, "remote_play_ready", return_value=False):
            code, headers, _ = self.request("/api/boot")
            self.assertEqual((code, headers["Cache-Control"]), (503, "no-store"))
            self.assertEqual(self.request("/api/status")[0], 200)
        with patch.object(server, "remote_play_ready", return_value=True), patch.object(
            Path, "read_text", return_value="be3a0602-c41e-4e67-ad02-522bf7bbd703\n"
        ):
            code, _, boot = self.request("/api/boot")
            self.assertEqual((code, boot), (200, b"be3a0602-c41e-4e67-ad02-522bf7bbd703"))

    def test_limits_are_atomic_persistent_and_protected_against_stale_edits(self):
        headers = {"Origin": f"http://127.0.0.1:{self.http.server_port}"}
        form = dict(token=server.TOKEN, slots="8", project_slots="5",
                    previous_slots="5", previous_project_slots="3")
        def post(**changes):
            return self.request("/limits", "POST", urllib.parse.urlencode({**form, **changes}), headers)
        self.assertEqual(self.request("/limits", "POST", urllib.parse.urlencode(form))[0], 403)
        self.assertEqual(post(token="wrong")[0], 403)
        for invalid in ({"slots": "0"}, {"slots": "33"}, {"project_slots": "9"},
                        {"previous_slots": ""}, {"slots": "8.5"}):
            self.assertEqual(post(**invalid)[0], 400)
        self.assertEqual(post()[0], 200)
        self.assertEqual(post()[0], 200)  # retry after a lost confirmation
        code, _, body = post(project_slots="4")
        self.assertEqual(code, 409)
        self.assertEqual(json.loads(body), {"slots": 8, "project_slots": 5})
        current = json.loads(self.request("/api/status")[2])
        self.assertEqual((current["slots"], current["project_slots"]), (8, 5))

    def test_pause_and_resume_require_same_origin_and_valid_action_token(self):
        form = urllib.parse.urlencode({"token": server.TOKEN})
        headers = {"Origin": f"http://127.0.0.1:{self.http.server_port}"}
        self.assertEqual(self.request("/pause", "POST", form)[0], 403)
        self.assertEqual(self.request("/pause", "POST", "token=wrong", headers)[0], 403)
        for route, flag in [("/pause", True), ("/resume", False)]:
            self.assertEqual(self.request(route, "POST", form, headers)[0], 303)
            self.assertIs(json.loads(self.request("/api/status")[2])["paused"], flag)

    def test_malformed_posts_get_an_answer_instead_of_a_dropped_connection(self):
        headers = {"Origin": f"http://127.0.0.1:{self.http.server_port}"}
        form = urllib.parse.urlencode({"token": server.TOKEN})
        self.assertEqual(self.request("/pause", "POST", form, {**headers, "Content-Length": "abc"})[0], 400)
        self.assertEqual(self.request("/pause", "POST", b"token=\xff", headers)[0], 400)
        for job in ("not-a-job", "0" * 12):
            code, _, body = self.request("/cancel/" + job, "POST", form, headers)
            self.assertEqual(code, 404, body)
        self.assertIs(json.loads(self.request("/api/status")[2])["paused"], False)

    def test_close_only_stops_display_and_requires_same_origin_and_token(self):
        headers = {"Origin": f"http://127.0.0.1:{self.http.server_port}"}
        form = urllib.parse.urlencode({"token": server.TOKEN})
        with patch.object(server.subprocess, "run") as stop:
            self.assertEqual(self.request("/display/close", "GET")[0], 404)
            self.assertEqual(self.request("/display/close", "POST", form)[0], 403)
            self.assertEqual(self.request("/display/close", "POST", "token=bad", headers)[0], 403)
            stop.assert_not_called()
            self.assertEqual(self.request("/display/close", "POST", form, headers)[0], 204)
            stop.assert_called_once_with(
                ["systemctl", "--user", "start", "deck-runner-close-display.service"],
                check=True, timeout=30,
            )
            stop.side_effect = OSError("systemd unavailable")
            self.assertEqual(self.request("/display/close", "POST", form, headers)[0], 503)

    def test_old_bookmarks_keep_the_path_on_the_new_station(self):
        redirect = self.serve(server.LegacyRedirect)
        code, headers, _ = self.request("/?screen=1", station=redirect)
        self.assertEqual(
            (code, headers["Location"]),
            (302, f"http://127.0.0.1:{settings.PORT}/?screen=1"),
        )

    def test_host_configuration(self):
        self.assertEqual(
            settings.valid_host("deck@steamdeck.local"), "deck@steamdeck.local"
        )
        for value in ["", "-F", "with space", "ssh://host"]:
            with self.assertRaises(ValueError):
                settings.valid_host(value)


class TunnelTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ssh"), "OpenSSH client not installed")
    def test_tunnel_recovers_from_a_socket_left_by_a_crashed_master(self):
        spec = importlib.util.spec_from_file_location(
            "install_mac", Path(__file__).resolve().parent / "scripts/install-mac.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        stale = Path(self.enterContext(tempfile.TemporaryDirectory())) / "link"
        with socket.socket(socket.AF_UNIX) as orphan:
            orphan.bind(str(stale))  # Closed without unlinking, like a killed master.
        argv = [("ControlPath=" + str(stale)) if arg.startswith("ControlPath=") else arg
                for arg in installer.tunnel("deck@host.invalid", None)["ProgramArguments"]]
        subprocess.run(argv, capture_output=True, timeout=30)
        self.assertFalse(stale.exists())


class RemotePlayTest(unittest.TestCase):
    def test_only_the_steam_process_listening_on_the_host_port_is_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pid = root / "steam.pid"
            (root / "net").mkdir()
            fds = root / "123" / "fd"
            fds.mkdir(parents=True)
            self.assertFalse(server.remote_play_ready(root, pid))
            pid.write_text("123\n")
            fd = fds / "5"
            fd.symlink_to("socket:[101]")
            for protocol, port, state, inode, ready in [
                ("tcp", "699C", "01", "101", False),  # Connected, not listening.
                ("tcp", "699D", "0A", "101", False),
                ("tcp", "699C", "0A", "202", False),  # A different process.
                ("tcp", "699C", "0A", "101", True),
                ("tcp6", "699C", "0A", "101", True),
            ]:
                with self.subTest(protocol=protocol, port=port, state=state, inode=inode):
                    table = root / "net" / protocol
                    table.write_text(f"header\n0: 00000000:{port} 00000000:0000 {state} 0:0 0:0 0 1000 0 {inode}\n")
                    self.assertEqual(server.remote_play_ready(root, pid), ready)
                    table.unlink()


class VideoStatusTest(unittest.TestCase):
    def test_signed_probe_recognizes_both_video_titles_and_the_home_screen(self):
        def respond(args, **_kwargs):
            Path(args[args.index("--stdout") + 1]).write_text(
                f"accessibility=true boot=true window={title}\n"
            )
            self.assertEqual(args[-1], "--status")
            # LaunchServices can lose its wait handle after a short-lived probe exits.
            return subprocess.CompletedProcess(args, 1)

        with patch.object(subprocess, "run", side_effect=respond):
            for title, streaming in [
                ("Personal document [Streaming]", True), ("Streaming Client", True), ("", False)
            ]:
                with self.subTest(title=title):
                    self.assertEqual(link_status.probe(Path("/example.app")), (True, True, streaming))

    def test_open_close_and_reopen_are_read_only(self):
        self.enterContext(patch.object(link_status.sys, "platform", "darwin"))
        self.enterContext(patch.object(Path, "is_dir", return_value=True))
        for opened, streaming, access, title in (
            (False, False, True, "Steam Link fechado"),
            (True, False, True, "Steam Link aberto"),
            (True, True, True, "Transmitindo"),
            (True, False, False, "autorize Acessibilidade"),
        ):
            with self.subTest(title=title):
                commands = [
                    subprocess.CompletedProcess([], 0, stdout="\tstate = running\n"),
                    subprocess.CompletedProcess([], 0 if opened else 1),
                ]
                with (
                    patch.object(link_status, "probe", return_value=(access, True, streaming)),
                    patch.object(subprocess, "run", side_effect=commands) as run,
                    contextlib.redirect_stdout(io.StringIO()) as out,
                ):
                    code = link_status.diagnose()
                self.assertIn(title, out.getvalue().splitlines()[0])
                self.assertEqual(code, 0 if access else 1)
                self.assertEqual([c.args[0][0] for c in run.call_args_list], ["launchctl", "pgrep"])


class DisplayTest(unittest.TestCase):
    def test_install_migrates_login_entry_and_keeps_manual_launcher(self):
        self.check_install()

    def test_failed_upgrade_restores_previous_login_entry(self):
        self.check_install(fail=True)

    def test_panel_only_never_pauses_and_preserves_previous_files_on_failure(self):
        installer, _, ctl, old, _ = self.installer()
        web = installer.APP / "web"
        web.mkdir(parents=True)
        html = web / "dashboard.html"
        html.write_text("original")
        old.side_effect = [dict(alive=True), dict(alive=False)]
        with self.assertRaises(RuntimeError):
            installer.install_panel()
        self.assertEqual(html.read_text(), "original")
        self.assertFalse((web / "trains.js").exists())
        old.side_effect = None
        installer.install_panel()
        self.assertIn("train-open", html.read_text())
        self.assertTrue(all(c.args == ("status",) for c in old.call_args_list))
        ctl.assert_not_called()

    def test_ambiguous_pause_reply_and_slow_drain_resume_without_restart(self):
        installer, _, ctl, old, _ = self.installer()
        active = dict(paused=False, jobs=[dict(state="running")])
        old.side_effect = [active, ValueError("reply"), active]
        with self.assertRaises(ValueError):
            installer.install()
        self.assertEqual(old.call_args.args, ("resume",))
        old.side_effect = None
        old.return_value = active
        with patch.object(installer.time, "monotonic", side_effect=[0, 121]), self.assertRaises(RuntimeError):
            installer.install()
        self.assertEqual(old.call_args.args, ("resume",))
        self.assertFalse(any(c.args[0] == "restart" for c in ctl.call_args_list))

    def test_manual_pause_is_preserved_by_both_installers(self):
        installer, _, _, old, _ = self.installer()
        old.return_value["paused"] = True
        installer.install()
        installer.install_panel()
        self.assertTrue(all(c.args == ("status",) for c in old.call_args_list))

    def installer(self):
        src = Path(__file__).resolve().parent
        spec = importlib.util.spec_from_file_location("install_deck", src / "scripts/install-deck.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root = home / ".local/share/deck-runner"
        units = home / ".config/systemd/user"
        self.enterContext(patch.multiple(installer, HOME=home, ROOT=root, APP=root / "app", UNITS=units))
        self.enterContext(patch.object(installer.os, "getuid", return_value=1000))
        self.enterContext(patch.object(installer.subprocess, "run"))
        ctl = self.enterContext(patch.object(installer, "ctl", return_value=subprocess.CompletedProcess([], 0)))
        station = dict(paused=False, instance="test", alive=True, jobs=[])
        old = self.enterContext(patch.object(installer, "old", return_value=station))
        probe = self.enterContext(patch.object(installer.urllib.request, "urlopen",
            side_effect=lambda *a, **kw: io.BytesIO(json.dumps(station).encode())))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        return installer, home, ctl, old, probe

    def check_install(self, fail=False):
        installer, home, ctl, old, probe = self.installer()
        src, root, units = installer.SRC, installer.ROOT, installer.UNITS
        entry = home / ".config/autostart/deck-runner.desktop"
        entry.parent.mkdir(parents=True)
        legacy = b"[Desktop Entry]\nExec=/usr/bin/systemctl --user start --no-block deck-runner-display.service\n"
        entry.write_bytes(legacy)
        if fail:
            probe.side_effect = ValueError("incomplete response")
            with self.assertRaisesRegex(ValueError, "incomplete response"):
                installer.install()
            self.assertEqual(entry.read_bytes(), legacy)
        else:
            for _ in range(2):
                installer.install()
                self.assertFalse(entry.exists())
                self.assertEqual((home / ".local/share/applications/deck-runner.desktop").read_bytes(),
                                 (src / "deck-runner.desktop").read_bytes())
                self.assertTrue((units / "deck-runner-close-display.service").is_file())
                self.assertEqual(sorted(p.name for p in (root / "app/web").iterdir()),
                                 sorted(p.name for p in (src / "web").iterdir()))
            entry.write_bytes(b"[Desktop Entry]\nExec=/home/deck/my-custom-command\n")
            installer.install()
            self.assertIn(b"my-custom-command", entry.read_bytes())
        self.assertEqual(old.call_args.args, ("resume",))
        for call in ctl.call_args_list:
            if call.args[0] in ("start", "restart", "enable"):
                self.assertEqual(call.args[1:], ("deck-runner.service",))

    def test_supervision_only_matches_the_main_browser_of_the_station(self):
        main = [
            b"/app/extra/chrome",
            display.PROFILE_ARG.encode(),
            ("--app=" + display.URL).encode(),
        ]
        self.assertTrue(display.is_display(main))
        self.assertFalse(display.is_display(main + [b"--type=renderer"]))
        self.assertFalse(
            display.is_display([main[0], b"--user-data-dir=/personal", main[2]])
        )
        self.assertFalse(
            display.is_display([main[0], main[1], b"--app=https://example.org/"])
        )
