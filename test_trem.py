"""Real Git remotes, no network and no production project writes."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import trem


class TrainTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.repo = self.tmp / "repo"
        self.remote = self.tmp / "upstream"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.org")
        self.git("init", "-q", "--bare", str(self.remote))
        self.git("remote", "add", "origin", str(self.remote))
        self.base = self.commit("main", "base")
        self.a = self.commit("first", "a")
        self.b = self.commit("second", "b")
        self.t = trem.Train("colmex", self.repo, self.tmp / "state")
        self.enterContext(patch.object(trem, "check_origin"))
        self.cars = [
            {"branch": "first", "sha": self.a},
            {"branch": "second", "sha": self.b},
        ]

    def git(self, *args):
        return subprocess.check_output(
            ["git", *args], cwd=self.repo, stderr=subprocess.PIPE, text=True
        ).strip()

    def commit(self, branch, name):
        if branch == "main" and name != "base":
            self.git("switch", "-q", "main")
        if branch != "main":
            self.git("switch", "-q", "-C", branch, "main")
        (self.repo / name).write_text(branch)
        self.git("add", name)
        self.git("commit", "-qm", name)
        self.git("push", "-q", "--force", "origin", branch)
        return self.git("rev-parse", "HEAD")

    def test_only_tested_commit_can_advance_main(self):
        s = self.t.build(self.cars)
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])
        with patch.object(self.t, "execute", return_value={"status": "ok"}) as execute:
            self.t.test()
            n = execute.call_count
            self.assertGreater(n, 3)
            self.t.test()
            self.assertEqual(n, execute.call_count)
        self.t.ship(s["head"])
        self.assertEqual(
            self.git("ls-remote", "origin", "refs/heads/main").split()[0], s["head"]
        )
        for parent in [self.base, self.a, self.b]:
            self.git("merge-base", "--is-ancestor", parent, s["head"])
        self.assertEqual(self.git("branch", "--show-current"), "second")

    def test_new_base_rejects_old_green(self):
        s = self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            self.t.test()
        self.commit("main", "moved")
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])

    def test_failed_stays_red_and_replay_cannot_ship(self):
        s = self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "failed"}) as run:
            with self.assertRaises(trem.Stop):
                self.t.test()
            self.assertEqual(run.call_count, 1)
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])
        self.assertEqual(self.t.read()["state"], "failed")

    def test_moved_car_and_conflict(self):
        self.commit("second", "other")
        with self.assertRaises(trem.Stop):
            self.t.build(self.cars)
        self.cars[1]["sha"] = self.commit("second", "conflict")
        self.git("switch", "-q", "first")
        (self.repo / "conflict").write_text("first")
        self.git("add", "conflict")
        self.git("commit", "-qm", "conflict")
        self.git("push", "origin", "first")
        self.cars[0]["sha"] = self.git("rev-parse", "HEAD")
        with self.assertRaisesRegex(trem.Stop, "conflito"):
            self.t.build(self.cars)

    def test_green_from_a_different_tree_or_incomplete_gate_is_rejected(self):
        self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            s = self.t.test()
        s["results"]["lint"]["tree"] = self.base
        self.t.write(s)
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])
        s["results"].pop("lint")
        self.t.write(s)
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])

    def test_replay_isolated_even_with_perfect_receipts(self):
        t = trem.Train("colmex", self.repo, self.tmp / "state", True)
        s = t.build(self.cars, self.base)
        with patch.object(t, "execute", return_value={"status": "ok"}):
            t.test()
        with self.assertRaises(trem.Stop):
            t.ship(s["head"])
        self.assertFalse(self.t.path.exists())

    def test_clean_env_full_gate_and_hot_receipt(self):
        # Real child processes with a fake Mix executable and a disposable remote.
        fake = self.tmp / "bin"
        fake.mkdir()
        mix = fake / "mix"
        mix.write_text("""#!/bin/sh
set -eu
test -z "${LEAK_ME-}"
test "$MIX_ENV" = test
test -z "${DATABASE_URL-}"
test -e a && test -e b
if [ "$1" = test ]; then echo '12 tests, 0 failures'; fi
""")
        mix.chmod(0o700)
        with patch.dict(
            "os.environ",
            PATH=str(fake) + ":" + trem.os.environ["PATH"],
            LEAK_ME="must not escape",
            DATABASE_URL="sensitive",
        ):
            self.t.build(self.cars)
            ok = self.t.test()
            self.assertEqual(ok["results"]["suite"]["tests"], 12)
            self.assertEqual(self.t.test(), ok)
            self.t.ship(ok["head"])

    def test_a_retry_that_passes_does_not_erase_red(self):
        s = self.t.build(self.cars)
        with (
            patch.object(self.t, "execute", return_value={"status": "failed"}),
            self.assertRaises(trem.Stop),
        ):
            self.t.test()
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            self.assertEqual(self.t.diagnose(s["head"])["state"], "failed")
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])

    def test_partial_checkout_blocks_clean_looking_tree(self):
        s = self.t.build(self.cars)
        work = self.t.checkout(s)
        trem.git(work, "update-index", "--skip-worktree", "a")
        (work / "a").unlink()
        self.assertEqual(trem.git(work, "status", "--porcelain"), "")
        with self.assertRaisesRegex(trem.Stop, "parcial"):
            self.t.checkout(s)

    def test_pre_push_hook_sees_train_without_shell_credentials(self):
        s = self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            self.t.test()
        hook = self.repo / ".git/hooks/pre-push"
        hook.write_text(
            """#!/bin/sh
set -eu
test -z "${LEAK_ME-}"
test "$MIX_ENV" = dev
test -e a && test -e b
test "$(git rev-parse HEAD)" = """
            + s["head"]
            + "\n"
        )
        hook.chmod(0o700)
        with patch.dict("os.environ", LEAK_ME="secret"):
            self.t.ship(s["head"])
        self.assertEqual(self.git("branch", "--show-current"), "second")

    def test_branch_races_push_after_check(self):
        s = self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            self.t.test()
        verify = self.t.current

        def race(state):
            verify(state)
            self.commit("main", "concurrent")

        with (
            patch.object(self.t, "current", side_effect=race),
            self.assertRaises(trem.Stop),
        ):
            self.t.ship(s["head"])
        self.assertEqual(
            self.git("ls-remote", "origin", "refs/heads/main").split()[0],
            self.git("rev-parse", "HEAD"),
        )

    def test_withdrawal_blocks_shipping_and_ready_batches_handle_ancestry(self):
        board = self.tmp / "colmex.md"
        board.write_text(
            f"12:00 | A | first@{self.a} | PRONTO | texto | -\n"
            f"12:01 | B | second@{self.b} | PRONTO | teste | first\n"
        )
        with patch.object(trem, "BOARD", self.tmp):
            s = self.t.build(self.t.from_board())
            with patch.object(self.t, "execute", return_value={"status": "ok"}):
                self.t.test()
            board.write_text(
                board.read_text() + f"12:02 | B | second@{self.b} | RETIRADO\n"
            )
            with self.assertRaisesRegex(trem.Stop, "retirado"):
                self.t.ship(s["head"])

    def test_stacked_branch_does_not_reintroduce_withdrawn_change(self):
        self.git("switch", "-qc", "stacked", "first")
        (self.repo / "new").write_text("dependent")
        self.git("add", "new")
        self.git("commit", "-qm", "stacked")
        self.git("push", "-q", "origin", "stacked")
        sha = self.git("rev-parse", "HEAD")
        (self.tmp / "colmex.md").write_text(
            f"12:00 | A | first@{self.a} | RETIRADO\n"
            f"12:01 | B | stacked@{sha} | PRONTO | teste | -\n"
        )
        with (
            patch.object(trem, "BOARD", self.tmp),
            self.assertRaisesRegex(trem.Stop, "histórico"),
        ):
            self.t.build(self.t.from_board())

    def test_expired_receipt_gets_a_fresh_gate(self):
        s = self.t.build(self.cars)
        s.update(state="green", completed=1)
        self.t.write(s)
        rebuilt = self.t.build(self.cars)
        self.assertNotEqual(rebuilt["id"], s["id"])
        self.assertFalse(rebuilt["results"])

    def test_critical_head_needs_review(self):
        self.cars[0].update(author="Alice", risk="[revisar] cobrar")
        s = self.t.build(self.cars)
        with patch.object(self.t, "execute", return_value={"status": "ok"}):
            self.t.test()
        with self.assertRaises(trem.Stop):
            self.t.ship(s["head"])
        with self.assertRaises(trem.Stop):
            self.t.review("first", s["head"], "Alice", "own")
        self.t.review("first", s["head"], "Bob", "inspected diff")
        self.t.ship(s["head"])


class GuardTest(unittest.TestCase):
    def test_dependencies_reviews_and_withdrawals(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rows"
            a, b = "a" * 40, "b" * 40
            path.write_text(
                f"12:00 | Ana | b@{b} | PRONTO | [revisar] venda | a\n"
                f"12:01 | Bob | a@{a} | PRONTO | cópia | -\n"
            )
            rows = trem.ready(path)
            self.assertEqual(
                [r["branch"] for r in trem.order(list(rows.values()))], ["a", "b"]
            )
            s = {"head": "x", "cars": list(rows.values())}
            for actor in ["Ana", None]:
                s["reviews"] = {
                    "b": {"by": actor, "evidence": "link", "sha": b, "head": "x"}
                }
                with self.assertRaises(trem.Stop):
                    trem.check_reviews(s)
            s["reviews"]["b"]["by"] = "Bob"
            trem.check_reviews(s)
            s["head"] = "changed"
            with self.assertRaises(trem.Stop):
                trem.check_reviews(s)
            path.write_text(path.read_text() + f"12:02 | Bob | a@{a} | RETIRADO\n")
            with self.assertRaises(trem.Stop):
                trem.order(list(trem.ready(path).values()))

    def test_forrozin_full_contract(self):
        commands = [cmd for _, _, cmd in trem.steps("forrozin")]
        for cmd in (
            "mix lint",
            "mix coveralls --warnings-as-errors",
            "mix dialyzer",
            "npm test --prefix assets",
        ):
            self.assertIn(cmd, commands)
        self.assertEqual(trem.steps("beatgrid"), [("actions", "github", "CI")])

    def test_forrozin_coverage_must_be_present_and_meet_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "work"
            work.mkdir()
            for i, (report, expected) in enumerate(
                [
                    ("Total time 99%", "failed"),
                    ("[TOTAL] 83.9%", "failed"),
                    ("[TOTAL]  84.0%", "ok"),
                ]
            ):

                def run(*args, stdout, report=report, **kw):
                    stdout.write(("10 tests, 0 failures\n" + report + "\n").encode())
                    return subprocess.CompletedProcess(args, 0)

                with patch.object(trem.sp, "run", side_effect=run):
                    result = trem.run_stage(
                        work, trem.steps("forrozin")[-1], work / str(i)
                    )
                self.assertEqual(result["status"], expected)

    def test_exclusive_mac(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp) / "slot"
            with trem.locked(lock), self.assertRaises(trem.Stop), trem.locked(lock):
                self.fail("concurrent mac execution")

    def test_no_silent_success_without_suite_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "run"
            path.mkdir()
            result = trem.run_stage(path, ("suite", "test", "true"), path / "log")
            self.assertEqual(result["status"], "failed")

    def test_actions_bound_to_pr_and_merge_tree(self):
        import json

        with tempfile.TemporaryDirectory() as tmp:
            t = trem.Train("beatgrid", Path(tmp), Path(tmp))
            s = {"id": "train", "head": "new", "tree": "tested", "base": "original"}
            pr = {
                "number": 1,
                "draft": False,
                "merge_commit_sha": "merge",
                "mergeable": True,
                "head": {"sha": "new"},
                "base": {"sha": "original"},
            }
            merge = {
                "parents": [{"sha": "original"}, {"sha": "new"}],
                "tree": {"sha": "tested"},
            }
            run = {
                "id": 1,
                "path": ".github/workflows/ci.yml",
                "pull_requests": [pr],
                "head_sha": "new",
                "run_attempt": 1,
                "status": "completed",
                "conclusion": "success",
                "html_url": "url",
            }
            jobs = {
                "total_count": 4,
                "jobs": [{"name": name, "conclusion": "success"} for name in trem.CI],
            }

            def verify():
                values = [
                    [pr],
                    pr,
                    merge,
                    {"total_count": 1, "workflow_runs": [run]},
                    jobs,
                ]
                with (
                    patch.object(
                        trem, "command", side_effect=list(map(json.dumps, values))
                    ),
                    patch.object(trem, "git", return_value="mix.exs"),
                ):
                    return t.actions(s)["status"]

            self.assertEqual(verify(), "ok")
            run["head_sha"] = "old"
            self.assertEqual(verify(), "pending")
            run["head_sha"] = "new"
            jobs["jobs"][0]["conclusion"] = "skipped"
            with self.assertRaises(trem.Stop):
                verify()
            merge["tree"]["sha"] = "other"
            with self.assertRaises(trem.Stop):
                verify()
