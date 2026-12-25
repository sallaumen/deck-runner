"""Read-only projection of local train receipts for the Deck's static dashboard."""

import contextlib
import json
import re
import subprocess
import time

import settings
import trem

# Static service permits .js assets. Send a JSON array, never executable
# templates. The browser uses fetch + response.json(), never a script tag.
UPLOAD = """set -eu
cd "$HOME/.local/share/deck-runner/app/web"
umask 077
stage=$(mktemp .train-receipts.XXXXXXXX)
trap 'rm -f "$stage"' EXIT
cat > "$stage"
python3 -m json.tool "$stage" >/dev/null
mv -f "$stage" train-receipts.js
"""


def car(row, train):
    critical = row.get("critical") or "revisar" in row.get("risk", "").lower()
    missing = bool(critical)
    if missing and train:
        try:
            trem.check_reviews(dict(train, cars=[row]))
            missing = False
        except trem.Stop:
            pass
    return {"branch": row["branch"], "sha": row["sha"], "review": missing}


def project_rows(slug, project, now):
    board = trem.BOARD / (slug + ".md")
    folder = trem.HOME / slug / "live"
    path = folder / "current.json"
    pending = trem.ready(board) if board.exists() else {}
    if path.exists():
        s = json.loads(path.read_text())
        trem.require(s["project"] == slug and not s["replay"], "recibo inválido")
        state = s["state"]
        if state in ("waiting", "running"):
            # A receipt alone cannot prove its process is still running.
            with contextlib.suppress(trem.Stop), trem.locked(folder / "integrator.lock"):
                state = "blocked"
        if state == "green":
            if not 0 <= now - s["completed"] < 86400:
                state = "expired"
            else:
                try:
                    trem.Train(slug, trem.HOME, trem.HOME).green(s)
                    trem.require(s["version"] == trem.VERSION, "versão antiga")
                    for row in s["cars"]:
                        if row.get("board"):
                            original = {
                                k: v
                                for k, v in row.items()
                                if k not in ("board", "satisfied")
                            }
                            trem.require(
                                pending.get(row["branch"]) == original,
                                "quadro alterado",
                            )
                except trem.Stop:
                    state = "blocked"
                if state == "green":
                    try:
                        trem.check_reviews(s)
                    except trem.Stop:
                        state = "review"
        steps = []
        for name, _, _ in trem.steps(slug):
            result = s["results"].get(name, {})
            status = result.get("status", "pending")
            if status == "ok":
                status = "passed"
            elif name == s.get("active") and state == "running":
                status = "running"
            item = {"name": name, "state": status, "seconds": result.get("seconds")}
            if status == "failed":
                for source in result.get("touched", {}):
                    if re.fullmatch(
                        r"(?:lib|test|assets|config)/[\w./-]+(?::\d+)?", source
                    ):
                        item["file"] = source
                        break
            steps.append(item)
        for row in s["cars"]:
            if pending.get(row["branch"], {}).get("sha") == row["sha"]:
                pending.pop(row["branch"])
        yield {
            "slug": slug,
            "project": project,
            "created": s["created"],
            "state": state,
            "base": s["base"],
            "head": s["head"],
            "tree": s["tree"],
            "cars": [car(x, s) for x in s["cars"]],
            "steps": steps,
        }
    if pending:
        yield {
            "slug": slug,
            "project": project,
            "state": "registered",
            "created": board.stat().st_mtime,
            "steps": [],
            "cars": [car(x, None) for x in pending.values()],
        }


def snapshot():
    now = time.time()
    rows = []
    for slug, project in trem.REPOS.items():
        try:
            rows.extend(list(project_rows(slug, project, now)))
        except (ValueError, KeyError, TypeError, OSError, trem.Stop):
            rows.append(
                {
                    "slug": slug,
                    "project": project,
                    "state": "blocked",
                    "created": now,
                    "steps": [],
                    "cars": [],
                }
            )
    return json.dumps([now, rows], ensure_ascii=True, allow_nan=False).encode()


def publish():
    body = snapshot()
    trem.require(len(body) <= 262144, "resumo muito grande")
    subprocess.run(
        ["ssh", *settings.ssh_options(), settings.host(), UPLOAD],
        input=body,
        timeout=25,
        check=True,
    )


if __name__ == "__main__":
    publish()
