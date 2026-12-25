#!/usr/bin/env python3
"""Local integration trains. Private receipts, real Git merges and explicit delivery."""

import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
import re
import subprocess as sp
import sys
import time
import uuid
from pathlib import Path

REPOS = {"colmex": "o_colmex", "forrozin": "forrozin_page", "beatgrid": "beatgrid"}
BOARD = Path.home() / ".local/share/frentes-24dez"
HOME = (
    Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state"))
    / "deck-runner/trains"
)
OID = re.compile(r"[a-f0-9]{40}")
CI = {
    "lint + test",
    "audio analysis (Python CPU)",
    "audio shader (Vulkan software conformance)",
    "booth (JS + WebKit)",
}
VERSION = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


class Stop(Exception):
    pass


def require(ok, why):
    if not ok:
        raise Stop(why)


def command(cwd, *args, timeout=90, env=None):
    # Never forward Git/CLI stderr or credentials into board output.
    result = sp.run(
        args,
        check=False,
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=timeout,
        env=dict(
            os.environ if env is None else env,
            GIT_TERMINAL_PROMPT="0",
            GH_PROMPT_DISABLED="1",
        ),
    )
    require(result.returncode == 0, f"{args[0]} {args[1]} falhou ({result.returncode})")
    return result.stdout.strip()


def git(repo, *args):
    return command(repo, "git", *args)


def check_origin(repo, project):
    slug = "sallaumen/" + REPOS[project]
    for flags in [[], ["--push"]]:
        url = git(repo, "remote", "get-url", *flags, "--all", "origin")
        require(
            url.removesuffix(".git")
            in ("git@github.com:" + slug, "https://github.com/" + slug),
            "origin não corresponde ao projeto",
        )


def save(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


@contextlib.contextmanager
def locked(path, wait=False):
    with path.open("a+") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            raise Stop("outro integrador ativo. Consulte status") from None
        yield


def car(spec):
    name, sep, sha = spec.rpartition("@")
    require(
        sep
        and OID.fullmatch(sha)
        and re.fullmatch(r"[\w][\w./-]*", name)
        and name != "main",
        "use branch@SHA-completo",
    )
    return {"branch": name, "sha": sha}


def ready(path, withheld=None):
    # A free-form note is never executable input. Only a final, explicit PRONTO
    # with a full SHA, risk and dependency declaration can enter a train.
    rows = {}
    for line in path.read_text().splitlines():
        fields = [v.strip() for v in line.split("|")]
        if len(fields) < 4:
            continue
        _, author, spec, state, *extra = fields
        if not re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", spec):
            continue
        item = car(spec)
        name = item["branch"]
        if state in ("RETIRADO", "BLOQUEADO", "ENTREGUE"):
            rows.pop(name, None)
            if withheld is not None and state != "ENTREGUE":
                withheld[name] = item["sha"]
        elif state == "PRONTO":
            require(
                len(extra) == 2 and extra[0] and extra[1] and author,
                "linha PRONTO incompleta",
            )
            if withheld is not None:
                withheld.pop(name, None)
            rows[name] = dict(
                item,
                author=author,
                risk=extra[0],
                deps=[] if extra[1] == "-" else extra[1].split(","),
            )
    return rows


def order(items):
    todo = {r["branch"]: r for r in items}
    require(len(todo) == len(items) and todo, "sem vagões ou branch repetida")
    done = {}
    while todo:
        for name, row in list(todo.items()):
            if set(row.get("deps", [])) - set(row.get("satisfied", [])) <= done.keys():
                done[name] = todo.pop(name)
                break
        else:
            raise Stop("dependência ausente ou circular em " + ", ".join(todo))
    return list(done.values())


def check_reviews(s):
    for item in s["cars"]:
        if item.get("critical") or "revisar" in item.get("risk", "").lower():
            review = s.get("reviews", {}).get(item["branch"], {})
            require(
                review.get("head") == s["head"]
                and review.get("sha") == item["sha"]
                and review.get("by")
                and review["by"] != item.get("author")
                and review.get("evidence"),
                "falta revisão independente de " + item["branch"],
            )


def steps(project):
    if project == "beatgrid":
        return [("actions", "github", "CI")]
    tasks = [
        ("deps", "test", "mix deps.get --check-locked"),
        ("diff", "test", "mix credo"),
        ("compile", "test", "mix compile --warnings-as-errors"),
        # Both projects run format --check-formatted inside the full lint alias.
        ("lint", "test", "mix lint"),
    ]
    if project == "forrozin":
        tasks += [
            ("assets", "test", "npm ci --prefix assets"),
            ("js", "test", "npm test --prefix assets"),
            ("types", "dev", "mix dialyzer"),
        ]
    return tasks + [
        ("create", "test", "mix ecto.create --quiet"),
        ("migrate", "test", "mix ecto.migrate --quiet"),
        (
            "suite",
            "test",
            "mix test" if project == "colmex" else "mix coveralls --warnings-as-errors",
        ),
    ]


def clean_env(work, mode):
    bins = []
    versions = work / ".tool-versions"
    for line in versions.read_text().splitlines() if versions.exists() else []:
        pair = line.split()
        if len(pair) < 2 or pair[0] not in ("erlang", "elixir", "nodejs"):
            continue
        tool, version = pair[:2]
        require(re.fullmatch(r"[\w.+-]+", version), "versão de ferramenta inválida")
        path = Path.home() / ".asdf/installs" / tool / version / "bin"
        if path.is_dir():
            bins.append(str(path))
    # Equivalent to env -i. No inherited DB credentials, CI flags or release keys.
    return {
        "HOME": str(Path.home()),
        "PATH": os.pathsep.join(bins + [os.environ["PATH"]]),
        "LANG": "en_US.UTF-8",
        "MIX_ENV": mode,
        "ERL_FLAGS": "+S 2:2",
        "TEST_MAX_CASES": "2",
    }


def summary(text):
    clean = re.sub(r"\x1b\[[0-9;]*m", "", text)
    counts = re.findall(r"(\d+) tests?, (\d+) failures?", clean)
    elapsed = re.findall(r"Finished in ([0-9.]+) seconds", clean)
    files = list(
        dict.fromkeys(
            re.findall(
                r"\b(?:test|lib|config|assets)/[\w./-]+\.(?:exs?|js|heex)(?::\d+)?",
                clean,
            )
        )
    )
    return {
        "tests": int(counts[-1][0]) if counts else None,
        "failures": sum(int(f) for _, f in counts) if counts else None,
        "test_seconds": float(elapsed[-1]) if elapsed else None,
        "paths": files[:6],
    }


def cache_dir(work):
    key = hashlib.sha256()
    for name in ("mix.lock", "mix.exs", ".tool-versions"):
        file = work / name
        key.update(name.encode())
        if file.is_file():
            key.update(file.read_bytes())
    key.update(clean_env(work, "test")["PATH"].encode())
    return work.parent / "cache" / key.hexdigest()[:24]


def changed_sources(work, base):
    # File names are argv entries, never shell fragments or Credo options.
    names = git(
        work,
        "diff",
        "--name-only",
        "-z",
        "--diff-filter=ACMR",
        base,
        "HEAD",
        "--",
        "lib",
        "test",
    )
    return [
        path
        for path in names.split("\0")
        if re.fullmatch(r"(?:lib|test)/[\w./-]+\.exs?", path)
    ]


def run_stage(work, stage, log, *, base=None):
    name, mode, cmd = stage
    env = clean_env(work, mode)
    cache = cache_dir(work)
    cache.mkdir(parents=True, exist_ok=True)
    env.update(MIX_BUILD_ROOT=str(cache / "_build"), MIX_DEPS_PATH=str(cache / "deps"))
    argv = cmd.split()
    sources = changed_sources(work, base) if name == "diff" else []
    if name == "diff" and not sources:
        return {"status": "ok", "seconds": 0, "scope": 0}
    # Credo suggest replaces --files-included with its positional paths.
    argv.extend(sources)
    start = time.monotonic()
    with log.open("xb") as out:
        result = sp.run(
            argv,
            check=False,
            cwd=work,
            env=env,
            stdin=sp.DEVNULL,
            stdout=out,
            stderr=sp.STDOUT,
        )
    text = log.read_text(errors="replace")
    info = summary(text)
    ok = result.returncode == 0
    if name == "lint" and "cannot open '.git/FETCH_HEAD'" in text:
        info["hint"] = "auditoria não atualizada"
        ok = False
    if name == "lint" and "warning: mix deps.audit" in text:
        info["hint"] = "deps.audit requer análise · consulte o log"
        ok = False
    if name == "suite":
        ok = ok and bool(info["tests"]) and info["failures"] == 0
        if "coveralls" in cmd:
            match = re.search(
                r"(?m)^\s*\[TOTAL\]\s*([0-9]+(?:\.[0-9]+)?)%",
                re.sub(r"\x1b\[[0-9;]*m", "", text),
            )
            info["coverage"] = match[1] + "%" if match else None
            if not match:
                info["hint"] = "cobertura sem total reconhecido"
                ok = False
            elif float(match[1]) < 84:
                info["hint"] = "cobertura abaixo de 84%"
                ok = False
    return dict(
        info,
        status="ok" if ok else "failed",
        code=result.returncode,
        scope=len(sources),
        seconds=round(time.monotonic() - start, 2),
        log=str(log),
    )


class Train:
    def __init__(self, project, repo, root, replay=False):
        self.project, self.repo, self.root = project, repo.resolve(), root.resolve()
        self.replay = replay
        self.folder = self.root / project / ("replay" if replay else "live")
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = self.folder / "current.json"

    def read(self):
        require(self.path.exists(), "nenhum trem montado")
        s = json.loads(self.path.read_text())
        require(
            s["repo"] == str(self.repo)
            and s["project"] == self.project
            and s["replay"] == self.replay,
            "recibo de outro projeto",
        )
        return s

    def write(self, s):
        save(self.folder / (s["id"] + ".json"), s)
        save(self.path, s)

    def tips(self, cars, fetch=False):
        check_origin(self.repo, self.project)
        names = ["main"] + [x["branch"] for x in cars]
        refs = ["refs/heads/" + n for n in names]
        for name in names:
            git(self.repo, "check-ref-format", "--branch", name)
        if fetch:
            git(
                self.repo,
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "origin",
                *refs,
            )
        tips = {
            ref: sha
            for sha, ref in (
                r.split()
                for r in git(
                    self.repo, "ls-remote", "--refs", "origin", *refs
                ).splitlines()
            )
        }
        for row in cars:
            require(
                tips.get("refs/heads/" + row["branch"]) == row["sha"],
                "vagão mudou ou desapareceu · " + row["branch"],
            )
        require("refs/heads/main" in tips, "main ausente")
        return tips["refs/heads/main"]

    def from_board(self):
        # Known commits already reachable from main need no surviving branch.
        require(not self.replay, "replay usa SHAs explícitos")
        rows = ready(BOARD / (self.project + ".md"))
        require(rows, "nenhuma linha PRONTO com SHA completo. Use pronto")
        check_origin(self.repo, self.project)
        git(
            self.repo,
            "fetch",
            "--no-write-fetch-head",
            "--no-tags",
            "origin",
            "+refs/heads/main:refs/trains/base",
        )
        done = {
            name
            for name, row in rows.items()
            if sp.run(
                ["git", "merge-base", "--is-ancestor", row["sha"], "refs/trains/base"],
                cwd=self.repo,
                check=False,
                capture_output=True,
            ).returncode
            == 0
        }
        return [
            dict(item, board=True, satisfied=sorted(set(item["deps"]) & done))
            for name, item in rows.items()
            if name not in done
        ]

    def verify_board(self, cars, base, head):
        if not any(x.get("board") for x in cars):
            return
        withheld = {}
        rows = ready(BOARD / (self.project + ".md"), withheld)
        for x in cars:
            original = {k: v for k, v in x.items() if k not in ("board", "satisfied")}
            require(
                rows.get(x["branch"]) == original,
                "vagão retirado ou atualizado · " + x["branch"],
            )
        # A stacked branch can silently bring a rejected wagon back.
        if withheld:
            added = set(git(self.repo, "rev-list", base + ".." + head).splitlines())
            for name, sha in withheld.items():
                require(
                    sha not in added, "vagão retirado presente no histórico · " + name
                )

    def build(self, cars, base=None):
        start = time.monotonic()
        cars = order(cars)
        for r in cars:
            car(r["branch"] + "@" + r["sha"])
        if self.replay:
            require(base and OID.fullmatch(base), "replay exige a base exata")
        else:
            base = self.tips(cars, fetch=True)
        head = base
        for item in cars:
            sha = item["sha"]
            git(self.repo, "cat-file", "-e", sha + "^{commit}")
            if git(self.repo, "merge-base", head, sha) == sha:
                require(
                    git(self.repo, "merge-base", base, sha) != sha,
                    "já entregue · " + item["branch"],
                )
                continue
            result = sp.run(
                ["git", "merge-tree", "--write-tree", head, sha],
                cwd=self.repo,
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode:
                paths = re.findall(r"\t([^\n]+)", result.stdout)
                raise Stop(
                    "conflito ou histórico incompatível · "
                    + item["branch"]
                    + " · "
                    + ", ".join(dict.fromkeys(paths))[:220]
                )
            tree = result.stdout.splitlines()[0]
            head = git(
                self.repo,
                "commit-tree",
                tree,
                "-p",
                head,
                "-p",
                sha,
                "-m",
                "Trem · " + item["branch"],
            )
        require(head != base, "sem mudanças")
        tree = git(self.repo, "rev-parse", head + "^{tree}")
        if not self.replay:
            self.verify_board(cars, base, head)
        if self.path.exists():
            prev = self.read()
            if (base, tree, cars, VERSION) == (
                prev["base"],
                prev["tree"],
                prev["cars"],
                prev["version"],
            ) and (prev["state"] != "green" or time.time() - prev["completed"] < 86400):
                return prev
        uid = uuid.uuid4().hex[:12]
        git(self.repo, "update-ref", "refs/trains/" + uid, head)
        s = {
            "id": uid,
            "repo": str(self.repo),
            "project": self.project,
            "replay": self.replay,
            "state": "ready",
            "base": base,
            "head": head,
            "tree": tree,
            "cars": cars,
            "version": VERSION,
            "results": {},
            "reviews": {},
            "created": time.time(),
            "assembly": round(time.monotonic() - start, 2),
        }
        self.write(s)
        return s

    def current(self, s):
        require(s["version"] == VERSION, "ferramenta mudou. Monte novamente")
        require(
            git(self.repo, "rev-parse", s["head"] + "^{tree}") == s["tree"],
            "árvore divergente",
        )
        if not self.replay:
            require(self.tips(s["cars"]) == s["base"], "main avançou. Monte novamente")
            self.verify_board(s["cars"], s["base"], s["head"])

    def checkout(self, s):
        work = self.folder / s["id"]
        if not work.exists():
            git(self.repo, "worktree", "add", "--detach", str(work), s["head"])

        require(
            work.resolve() == work
            and (work / ".git").is_file()
            and git(work, "rev-parse", "--show-toplevel") == str(work)
            and git(work, "rev-parse", "HEAD") == s["head"]
            and not git(work, "status", "--porcelain", "--untracked-files=normal"),
            "worktree alterada",
        )
        # Clean status alone does not rule out sparse and assume-unchanged files.
        entries = git(work, "ls-files", "-v", "-z").split("\0")
        require(all(not e or e.startswith("H ") for e in entries), "checkout parcial")
        return work

    def push(self, s, *args):
        # A repository hook may run Mix. Let it check the tested commit, never
        # the operator's checkout, and never inherit credentials from the shell.
        work = self.checkout(s)
        env = clean_env(work, "dev")
        cache = cache_dir(work)
        env.update(
            MIX_BUILD_ROOT=str(cache / "_build"), MIX_DEPS_PATH=str(cache / "deps")
        )
        command(work, "git", "push", *args, timeout=1800, env=env)

    def execute(self, s, stage):
        if stage[0] == "actions":
            return self.actions(s)
        work = self.checkout(s)
        result = run_stage(
            work,
            stage,
            self.folder
            / (s["id"] + "-" + stage[0] + "-" + uuid.uuid4().hex[:8] + ".log"),
            base=s["base"],
        )
        self.checkout(s)
        if result["status"] == "failed":
            touched = {}
            for row in s["cars"]:
                names = git(
                    work, "diff", "--name-only", s["base"] + "..." + row["sha"]
                ).splitlines()
                for path in result.get("paths", []):
                    if path.split(":")[0] in names:
                        touched.setdefault(path, []).append(row["branch"])
            result["touched"] = touched
        return result

    @contextlib.contextmanager
    def local_gate(self):
        if self.project == "beatgrid":
            yield
            return
        with locked(self.root / "mac.lock", wait=True):
            # Standalone installs keep the original train lock. The paired
            # installation also shares admission with native worktrees.
            if (Path(__file__).parent / "mac_lanes.py").is_file():
                import mac_lanes

                lanes = (
                    mac_lanes.ROOT
                    if self.root == HOME.resolve()
                    else self.root / "lanes"
                )
                with mac_lanes.lane(self.folder, lanes, "train"):
                    yield
            else:
                yield

    def test(self):
        s = self.read()
        self.current(s)
        s.pop("problem", None)
        if s["state"] == "green":
            self.green(s)
            return s
        require(
            s["state"] not in ("failed", "delivered"),
            "trem encerrado. Corrija o vagão e remonte",
        )
        start = time.monotonic()
        s.update(state="waiting", active="vaga", since=time.time())
        self.write(s)
        with self.local_gate():
            self.current(s)
            s["wait"] = round(time.monotonic() - start, 2)
            for stage in steps(self.project):
                name = stage[0]
                if s["results"].get(name, {}).get("status") == "ok":
                    continue
                if name in ("compile", "suite"):
                    self.current(s)
                s.update(state="running", active=name, since=time.time())
                self.write(s)
                result = dict(self.execute(s, stage))
                result.update(head=s["head"], tree=s["tree"], command=stage[2])
                s["results"][name] = result
                if result["status"] != "ok":
                    s["state"] = result["status"]
                    self.write(s)
                    raise Stop(name + " · " + s["state"])
                self.write(s)
            self.current(s)
            s.update(state="green", active=None, completed=time.time())
            self.write(s)
        return s

    def green(self, s):
        require(
            s["state"] == "green" and time.time() - s["completed"] < 86400,
            "sem verde válido",
        )
        for name, _, cmd in steps(self.project):
            r = s["results"].get(name, {})
            require(
                (r.get("head"), r.get("tree"), r.get("command"), r.get("status"))
                == (s["head"], s["tree"], cmd, "ok"),
                "recibo incompleto · " + name,
            )

    def release_checkout(self, s):
        # Only a linked, unmodified, train-owned checkout. Never force removal.
        work = self.folder / s["id"]
        if not work.exists():
            return
        require(
            work.resolve() == work
            and (work / ".git").is_file()
            and git(work, "rev-parse", "HEAD") == s["head"]
            and git(work, "rev-parse", "--show-toplevel") == str(work)
            and not git(work, "status", "--porcelain"),
            "checkout alterado. Preservado",
        )
        git(self.repo, "worktree", "remove", str(work))

    def ship(self, expected):
        s = self.read()
        require(not self.replay and expected == s["head"], "replay ou head diferente")
        self.green(s)
        check_reviews(s)
        if self.project == "beatgrid":
            receipt = self.actions(s)
            require(
                receipt["status"] == "ok"
                and all(
                    receipt[k] == s["results"]["actions"].get(k)
                    for k in ("merge", "url", "attempt")
                ),
                "Actions mudou ou não está verde",
            )
        self.current(s)
        git(self.repo, "merge-base", "--is-ancestor", s["base"], s["head"])
        self.push(
            s,
            "--force-with-lease=refs/heads/main:" + s["base"],
            "origin",
            s["head"] + ":refs/heads/main",
        )
        require(
            git(self.repo, "ls-remote", "origin", "refs/heads/main").split()[0]
            == s["head"],
            "confira a main remota antes de repetir a entrega",
        )
        s.update(state="delivered", delivered=time.time())
        self.write(s)
        try:
            self.release_checkout(s)
        except (Stop, OSError, sp.SubprocessError):
            print("entregue · checkout local preservado", file=sys.stderr)
        return s

    def actions(self, s):
        # BeatGrid alone. A PR workflow runs on GitHub's synthetic merge, so
        # verify its tree and both parents as well as the PR head and run.
        require(
            self.project == "beatgrid" and not self.replay, "Actions só para BeatGrid"
        )
        prefix = "repos/sallaumen/beatgrid"

        def api(path):
            return json.loads(command(self.repo, "gh", "api", prefix + path))

        prs = api("/pulls?state=open&base=main&head=sallaumen:trem/" + s["id"])
        if len(prs) != 1:
            return {"status": "pending", "hint": "abra o PR do trem com publicar"}
        pr = api("/pulls/" + str(prs[0]["number"]))
        require(
            pr["head"]["sha"] == s["head"]
            and pr["base"]["sha"] == s["base"]
            and not pr["draft"],
            "PR divergente ou em rascunho",
        )
        merge = pr.get("merge_commit_sha")
        if not merge or pr["mergeable"] is None:
            return {"status": "pending", "hint": "calculando merge no GitHub"}
        candidate = api("/git/commits/" + merge)
        require(
            pr["mergeable"]
            and candidate["tree"]["sha"] == s["tree"]
            and [p["sha"] for p in candidate["parents"]] == [s["base"], s["head"]],
            "merge do GitHub não corresponde ao trem",
        )
        runs = api(
            "/actions/runs?event=pull_request&head_sha=" + s["head"] + "&per_page=100"
        )
        require(
            runs["total_count"] == len(runs["workflow_runs"]),
            "lista de execuções incompleta",
        )
        eligible = [
            r
            for r in runs["workflow_runs"]
            if r["head_sha"] == s["head"]
            and any(
                p["number"] == pr["number"]
                and p["base"]["sha"] == s["base"]
                and p["head"]["sha"] == s["head"]
                for p in r["pull_requests"]
            )
        ]
        ci = [r for r in eligible if r["path"] == ".github/workflows/ci.yml"]
        paths = git(self.repo, "diff", "--name-only", s["base"], s["head"]).splitlines()
        mac = any(
            f.startswith(("macos/", "test/macos/"))
            or f in ("config/runtime.exs", ".github/workflows/macos.yml")
            for f in paths
        )
        if mac and not any(
            r["path"] == ".github/workflows/macos.yml" for r in eligible
        ):
            return {"status": "pending", "hint": "aguardando macOS"}
        if not ci or any(r["status"] != "completed" for r in eligible):
            return {"status": "pending", "hint": "aguardando Actions"}
        if any(r["conclusion"] != "success" for r in eligible):
            return {"status": "failed", "hint": pr["html_url"] + "/checks"}
        run = max(ci, key=lambda r: r["id"])
        jobs = api("/actions/runs/" + str(run["id"]) + "/jobs?per_page=100")
        require(
            jobs["total_count"] == len(jobs["jobs"])
            and CI <= {j["name"] for j in jobs["jobs"] if j["conclusion"] == "success"},
            "CI incompleta no BeatGrid",
        )
        return {
            "status": "ok",
            "url": run["html_url"],
            "attempt": run["run_attempt"],
            "merge": merge,
        }

    def diagnose(self, expected):
        s = self.read()
        require(
            s["state"] == "failed" and s["head"] == expected, "indique o head vermelho"
        )
        require(self.project != "beatgrid", "consulte os jobs no GitHub")
        stage = next(st for st in steps(self.project) if st[0] == s["active"])
        with self.local_gate():
            result = self.execute(s, stage)
        result["diagnosis"] = (
            "intermitente ou ambiente"
            if result["status"] == "ok"
            else "falhou novamente"
        )
        s.setdefault("diagnostics", []).append(result)
        self.write(s)
        return s

    def publish(self):
        s = self.read()
        require(not self.replay, "replay não publica PR")
        if self.project != "beatgrid":
            self.green(s)
        self.current(s)
        name = "trem/" + s["id"]
        self.push(s, "origin", s["head"] + ":refs/heads/" + name)
        return command(
            self.repo,
            "gh",
            "pr",
            "create",
            "--repo",
            "sallaumen/" + REPOS[self.project],
            "--base",
            "main",
            "--head",
            name,
            "--title",
            "Trem " + s["id"],
            "--body",
            "\n".join(
                [s["base"] + " → " + s["head"], "Tree " + s["tree"]]
                + [x["branch"] + " " + x["sha"] for x in s["cars"]]
                + [
                    r["command"]
                    + " · "
                    + r["status"]
                    + " · "
                    + (
                        f"{r['tests']} testes, {r['failures']} falhas"
                        if r.get("tests")
                        else ""
                    )
                    + (" · cobertura " + r["coverage"] if r.get("coverage") else "")
                    for r in s["results"].values()
                ]
            ),
        )

    def review(self, branch, head, by, evidence):
        s = self.read()
        require(
            head == s["head"] and by.strip() and evidence.strip(),
            "informe head, revisor e evidência",
        )
        item = next((r for r in s["cars"] if r["branch"] == branch), None)
        require(
            item and item.get("author") != by, "vagão ausente ou autor não independente"
        )
        s["reviews"][branch] = {
            "head": head,
            "sha": item["sha"],
            "by": by,
            "evidence": evidence,
        }
        self.write(s)
        return s


def display(s):
    age = int(time.time() - s.get("since", s["created"]))
    names = {
        "ready": "MONTADO",
        "running": "RODANDO",
        "waiting": "ESPERA",
        "failed": "FALHOU",
        "pending": "PENDENTE",
        "green": "VERDE",
        "delivered": "ENTREGUE",
        "blocked": "BLOQUEADO",
    }
    state = names[s["state"]]
    if s["state"] in ("running", "waiting"):
        state += " · " + str(s["active"]) + " " + str(age) + "s"
    print(
        ("REPLAY · " if s["replay"] else "")
        + s["project"]
        + " · "
        + state
        + " · "
        + str(len(s["cars"]))
        + " vagões · "
        + s["base"][:9]
        + " → "
        + s["head"][:9]
    )
    print("head", s["head"], "· árvore", s["tree"][:12])
    parts = [f"montagem {s['assembly']}s", f"espera {s.get('wait', 0)}s"]
    for label, _, _ in steps(s["project"]):
        result = s["results"].get(label, {})
        parts.append(
            label
            + " "
            + {"ok": "✓", "failed": "✗", "pending": "…"}.get(result.get("status"), "—")
            + (str(result["seconds"]) + "s" if "seconds" in result else "")
        )
    print(" · ".join(parts))
    for r in s["cars"]:
        pending = (r.get("critical") or "revisar" in r.get("risk", "").lower()) and r[
            "branch"
        ] not in s["reviews"]
        print("! revisão" if pending else "  ", r["branch"], r["sha"][:9])
    for r in s["results"].values():
        if r.get("tests"):
            print(
                r["tests"],
                "testes ·",
                r["failures"],
                "falhas ·",
                r["test_seconds"],
                "s",
                r.get("coverage") or "",
            )
        if r["status"] != "ok":
            print(
                r["command"], r.get("hint", ""), *r.get("paths", []), r.get("log", "")
            )
    for result in s["results"].values():
        for path, names in result.get("touched", {}).items():
            print(path, "· alterado por", ", ".join(names))
    for r in s.get("diagnostics", []):
        print("diagnóstico ·", r["diagnosis"], "· continua vermelho")
    if s.get("problem"):
        print(s["problem"])


def overview():
    """Read-only. Never import raw logs or a Deck snapshot as a green receipt."""
    import urllib.request

    for name in REPOS:
        here = HOME / name / "live" / "current.json"
        board = BOARD / (name + ".md")
        try:
            count = len(ready(board)) if board.exists() else 0
            note = f"{count} inscrições com SHA"
        except (ValueError, Stop, OSError):
            note = "quadro inválido"
        if here.exists():
            s = json.loads(here.read_text())
            needed = [
                key
                for key, _, _ in steps(name)
                if s["results"].get(key, {}).get("status") != "ok"
            ]
            print(
                name,
                s["state"],
                s["head"][:9],
                f"{len(s['cars'])} vagões",
                s.get("active") or "",
                "· falta",
                ", ".join(needed) or "conferir entrega",
                "·",
                note,
            )
        else:
            print(name, "· sem recibo do novo trem ·", note)
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open("http://127.0.0.1:4040/api/status", timeout=1.5) as response:
            deck = json.load(response)
        jobs = [j for j in deck["jobs"] if j["state"] in ("running", "queued")]
        print(
            "Deck ·",
            "pausado" if deck["paused"] else "ativo" if deck["alive"] else "sem sinal",
            "· fila",
            sum(j["state"] == "queued" for j in jobs),
            "· CPU",
            deck.get("cpu_percent"),
            "%",
        )
        for j in jobs:
            if j["state"] != "running":
                continue
            meta = j["meta"]
            print(
                " ",
                meta.get("executor", "deck"),
                meta["project"],
                j["id"],
                str(int((time.time() - j["started"]) / 60)) + " min",
                " ".join(meta["command"][:2]),
                meta.get("tree", "")[:9],
                "· árvore diferente" if meta.get("source_dirty") else "",
            )
    except (OSError, ValueError, KeyError, TypeError):
        print("Deck · painel indisponível")


def main(argv=None):
    os.umask(0o077)
    if (argv if argv is not None else sys.argv[1:]) == ["status"]:
        overview()
        return
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("project", choices=REPOS)
    cli.add_argument("--repo", type=Path)
    cli.add_argument(
        "--replay", action="store_true", help="espaço isolado, entrega impossível"
    )
    sub = cli.add_subparsers(dest="op", required=True)
    for op in ("montar", "partir"):
        p = sub.add_parser(op)
        p.add_argument("cars", nargs="*", metavar="BRANCH@SHA")
        p.add_argument("--quadro", action="store_true")
        p.add_argument("--base", help="SHA do replay")
    sub.add_parser("testar")
    sub.add_parser("limpar")
    sub.add_parser("publicar")
    p = sub.add_parser("status")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("entregar")
    p.add_argument("head")
    sub.add_parser("diagnosticar").add_argument("head")
    p = sub.add_parser("revisar")
    for arg in ["branch", "head", "by", "evidence"]:
        p.add_argument(arg)
    p = sub.add_parser("pronto")
    p.add_argument("author")
    p.add_argument("risk")
    p.add_argument(
        "--registrar", action="store_true", help="acrescenta a linha ao quadro"
    )
    p.add_argument("--dep", action="append", default=[])
    args = cli.parse_args(argv)
    repo = args.repo or Path.home() / "projects" / REPOS[args.project]
    if args.op == "pronto":
        repo = args.repo or Path.cwd()
        check_origin(repo, args.project)
        require(not git(repo, "status", "--porcelain"), "worktree suja")
        name = git(repo, "branch", "--show-current")
        sha = git(repo, "rev-parse", "HEAD")
        car(name + "@" + sha)
        require(
            git(repo, "ls-remote", "origin", "refs/heads/" + name).split()[:1] == [sha],
            "publique a branch antes de marcar PRONTO",
        )
        values = [args.author, args.risk, *args.dep]
        require(
            all(v.strip() and not re.search(r"[|\r\n]", v) for v in values),
            "campo inválido",
        )
        line = " | ".join(
            [
                dt.datetime.now().strftime("%H:%M"),
                args.author,
                name + "@" + sha,
                "PRONTO",
                args.risk,
                ",".join(args.dep) or "-",
            ]
        )
        if args.registrar:
            require(not args.replay, "replay não escreve no quadro")
            board = BOARD / (args.project + ".md")
            require(board.is_file(), "quadro não encontrado")
            with board.open("a") as out:
                out.write(line + "\n")
        print(line)
        return
    t = Train(args.project, repo, HOME, args.replay)
    if args.op == "status":
        s = t.read()
        if s["state"] in ("running", "waiting"):
            try:
                with locked(t.folder / "integrator.lock"):
                    s = t.read()
                    if s["state"] in ("running", "waiting"):
                        s.update(
                            state="blocked",
                            problem="integrador saiu. Use testar para retomar",
                        )
            except Stop:
                pass
        print(json.dumps(s, ensure_ascii=False)) if args.json else display(s)
        return
    with locked(t.folder / "integrator.lock"):
        if args.op in ("montar", "partir"):
            require(bool(args.cars) != args.quadro, "escolha --quadro ou branch@SHA")
            if args.quadro:
                cars = t.from_board()
            else:
                cars = [dict(car(spec), critical=not args.replay) for spec in args.cars]
            s = t.build(cars, args.base)
        if args.op in ("testar", "partir"):
            try:
                s = t.test()
            except (Stop, OSError, sp.SubprocessError, KeyboardInterrupt) as e:
                s = t.read()
                if s["state"] in ("running", "waiting"):
                    s.update(
                        state="blocked",
                        problem=str(e) if isinstance(e, Stop) else type(e).__name__,
                    )
                    t.write(s)
                display(s)
                raise
        if args.op == "limpar":
            s = t.read()
            require(
                s["state"] in ("failed", "delivered")
                or (t.replay and s["state"] == "green"),
                "limpeza só depois do encerramento",
            )
            t.release_checkout(s)
        if args.op == "diagnosticar":
            s = t.diagnose(args.head)
        if args.op == "entregar":
            s = t.ship(args.head)
        if args.op == "revisar":
            s = t.review(args.branch, args.head, args.by, args.evidence)
        if args.op == "publicar":
            print(t.publish())
            return
        display(s)


if __name__ == "__main__":
    try:
        main()
    except (Stop, OSError, ValueError, KeyError, sp.SubprocessError) as exc:
        sys.exit(
            "trem · " + (str(exc) if isinstance(exc, Stop) else type(exc).__name__)
        )
