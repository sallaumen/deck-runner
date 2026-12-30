"""Regression checks for exact commands in the registered Mix profile."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import client
import profiles
import server


GATES = (
    ["mix", "coveralls", "--warnings-as-errors"],
    ["mix", "dialyzer"],
    ["npm", "test", "--prefix", "assets"],
)


class ProfileGateTest(unittest.TestCase):
    def test_accept_exact_commands_only_on_the_deck(self):
        for command in GATES:
            with self.subTest(command=command):
                profiles.check_command("mix", command, deck=True)
                self.assertTrue(profiles.deck_only_job("mix", {"command": command}))
                for other in ("node", "python", "custom", None):
                    self.assertFalse(profiles.deck_only_job(other, {"command": command}))
                with self.assertRaises(ValueError):
                    profiles.check_command("mix", command)
        for command in (
            ["mix", "coveralls", "--no-compile"],
            GATES[0] + ["--exclude", "security"],
            GATES[1] + ["--ignore-exit-status"],
            ["mix", "do", "run", "script.exs"],
            ["npm", "install"],
            ["npm", "test", "--prefix", "../elsewhere"],
            GATES[2] + ["--", "--passWithNoTests"],
            GATES[2] + [";", "touch", "oops"],
        ):
            with self.subTest(command=command), self.assertRaises(ValueError):
                profiles.check_command("mix", command, deck=True)

    def test_only_the_assets_command_selects_node(self):
        for command, runtime in zip(GATES, ("mix", "mix", "node")):
            self.assertEqual(profiles.runtime_profile("mix", {"command": command}), runtime)
        self.assertEqual(profiles.runtime_profile("mix", {"command": ["mix", "test"]}), "mix")
        self.assertEqual(profiles.runtime_profile("node", {"command": ["npm", "test"]}), "node")

    def test_legacy_executor_refused_before_snapshot(self):
        for command in GATES:
            with (
                self.subTest(command=command),
                patch.object(client.sys, "argv", [
                    "deck-runner", "submit", "--repo", ".", "--agent", "agent", "--label", "gate", "--", *command
                ]),
                patch.object(client, "call", return_value={"alive": True}),
                patch.object(client, "submission_project", return_value={"name": "app", "profile": "mix"}),
                patch.object(client, "snapshot", side_effect=AssertionError("snapshot started")),
            ):
                with self.assertRaises(client.RunnerError) as error:
                    client.main()
                self.assertEqual(error.exception.code, "mix_gate_unavailable")

    def test_coveralls_reports_complete_coverage_footer(self):
        output = "18 tests, 0 failures\n\x1b[32m[TOTAL]  91.2%\x1b[0m\n"
        self.assertEqual(server.test_footer(GATES[0], output), "18 tests, 0 failures · coverage 91.2%")
        self.assertEqual(server.test_footer(GATES[0], "18 tests, 1 failure\n"), "18 tests, 1 failure")
        self.assertIsNone(server.test_footer(GATES[1], output))
        self.assertIsNone(server.test_footer(GATES[0], "[TOTAL] 91.2%\n"))
        self.assertEqual(server.test_footer(GATES[0], "18 tests, 0 failures\n[TOTAL] 90%\n19 tests, 1 failure\n"), "19 tests, 1 failure")

    def test_coveralls_full_table_cannot_hide_suite_count(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        log = root / "output.log"
        log.write_text("18 tests, 0 failures\n" + "coverage row\n" * 8000 + "[TOTAL]  91.2%\n")
        self.assertNotIn("18 tests", server.tail_log(log, 32 * 1024))
        self.assertEqual(server.job_test_summary(GATES[0], log), "18 tests, 0 failures · coverage 91.2%")
        self.assertIsNone(server.job_test_summary(GATES[0], root / "absent.log"))

    def test_gate_client_sizes_and_exact_arguments(self):
        # A submit deletes abandoned copies, so it must never see the real temporary folder.
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(tempfile, "tempdir", folder))
        for command in GATES:
            with (
                self.subTest(command=command),
                patch.object(client.sys, "argv", [
                    "deck-runner", "submit", "--repo", ".", "--agent", "agent", "--label", "gate", "--", *command
                ]),
                patch.object(client, "call", return_value={"mix_gate_commands": list(GATES)}),
                patch.object(client, "submission_project", return_value={"name": "app", "profile": "mix"}),
                patch.object(client, "snapshot", return_value=("package", dict(request_id="r", omitted_untracked_count=0))) as snapshot,
                patch.object(client, "send", return_value={"id": "job"}) as send,
                patch("builtins.print"),
            ):
                self.assertEqual(client.main(), 0)
                self.assertEqual(snapshot.call_args.args[4:], (command, 3600, "app", 5120 if command[0] == "mix" else 2560))
                send.assert_called_once_with("package", "r")


class GateBootstrapTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.seed = self.root / "mix-home"
        self.seed.mkdir()
        (self.seed / "archive").write_text("fixture")
        self.record = self.root / "calls"
        self.work = self.root / "work"
        self.work.mkdir()
        self.stub("runuser", '[ "$1" = -u ] && [ "$2" = runner ] && [ "$3" = -- ] || exit 6; shift 3; exec "$@"')
        self.stub("mix", 'printf "%s|%s|%s\\n" "$MIX_ENV" "$MIX_HOME" "$*" >> "$CALLS"')
        self.stub("npm", 'printf "%s\\n" "$*" >> "$CALLS"; if [ "$1" = test ]; then exit "${FAKE_TEST_CODE:-0}"; fi')
        self.stub("pg_conftool", "exit 7")  # Never start a real cluster.

    def stub(self, name, script):
        path = self.bin / name
        path.write_text("#!/bin/sh\n" + script + "\n")
        path.chmod(0o755)

    def run_gate(self, profile, command, **env):
        script = Path(__file__).with_name("run-project.sh")
        e = dict(os.environ, PATH=str(self.bin)+os.pathsep+os.environ["PATH"],
                 DECK_PROFILE=profile, MIX_HOME=str(self.seed), CALLS=str(self.record),
                 **env)
        return subprocess.run(["sh", str(script), *command], cwd=self.work,
                              env=e, capture_output=True, text=True)

    def test_dialyzer_uses_dev_and_reuses_the_private_mix_home(self):
        for i in range(2):
            result = self.run_gate("mix", GATES[1])
            self.assertEqual(result.returncode, 0, result.stderr)
            home = self.work / "_build/.deck-runner-dialyzer"
            self.assertEqual((home / "archive").read_text(), "fixture")
            if i == 0:
                (home / "core.plt").write_text("cached")
        expected = f"dev|{home}|"
        self.assertEqual(self.record.read_text().splitlines(),
                         [expected+"deps.get", expected+"dialyzer"]*2)
        self.assertEqual((home / "core.plt").read_text(), "cached")

    def test_assets_gate_requires_lock_and_propagates_exact_test_exit(self):
        (self.work / "assets").mkdir()
        (self.work / "assets/package.json").write_text("{}")
        missing = self.run_gate("node", GATES[2], DECK_MIX_ASSETS_GATE="1")
        self.assertEqual(missing.returncode, 2)
        self.assertFalse(self.record.exists())
        (self.work / "assets/package-lock.json").write_text("{}")
        result = self.run_gate("node", GATES[2], DECK_MIX_ASSETS_GATE="1", FAKE_TEST_CODE="3")
        self.assertEqual(result.returncode, 3)
        self.assertEqual(self.record.read_text().splitlines(),
                         ["ci --prefix assets --no-audit --no-fund", "test --prefix assets"])


    def test_existing_node_workspace_keeps_root_dependency_install(self):
        (self.work / "package-lock.json").write_text("{}")
        result = self.run_gate("node", GATES[2], DECK_MIX_ASSETS_GATE="0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.record.read_text().splitlines(),
                         ["ci --no-audit --no-fund", "test --prefix assets"])
