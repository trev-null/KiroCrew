"""The default project apps under ``docs/app-kit/examples/`` stay installable and work.

``ui-review``, ``experiments`` and ``project-pulse`` are the apps a project enables
by default. Each
declares ``contributes.projectWidgets``, runs its agent through ``ctx.turns`` and
keeps results in ``ctx.storage``. These tests validate both manifests against the
real schema, check every widget entry ships as a file, and drive each app's routes
with a real ``AppStorage`` and a fake turn runner.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew.apps.app_storage import AppStorage
from kiro_crew.apps.manifest import AppManifest

_EXAMPLES = Path(__file__).resolve().parent.parent / "docs" / "app-kit" / "examples"
_APPS = ("ui-review", "experiments", "project-pulse")


def _manifest(name: str) -> AppManifest:
    return AppManifest.from_dict(json.loads((_EXAMPLES / name / "app.json").read_text()))


def _routes(name: str, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    """The app's ``backend/routes.py``, loaded as the gateway does: inside a package,
    so a relative import of a sibling module resolves."""
    package = f"_example_{name.replace('-', '_')}"
    backend = _EXAMPLES / name / "backend"
    for pkg, path in ((package, backend.parent), (f"{package}.backend", backend)):
        module = ModuleType(pkg)
        module.__path__ = [str(path)]
        monkeypatch.setitem(sys.modules, pkg, module)
    spec = importlib.util.spec_from_file_location(
        f"{package}.backend.routes", backend / "routes.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)  # its dataclass resolves its module
    spec.loader.exec_module(module)
    return module


class _Turns:
    """Answers each turn with *reply*, or holds it until *gate* is set."""

    def __init__(self, reply: str, gate: asyncio.Event | None = None) -> None:
        self.reply = reply
        self.gate = gate
        self.calls: list[tuple[str, str, str]] = []

    async def run(
        self, key: str, text: str, *, agent: str = "", timeout_secs: float | None = None
    ) -> str:
        self.calls.append((key, text, agent))
        if self.gate is not None:
            await self.gate.wait()
        return self.reply


def _ctx(name: str, tmp_path: Path, turns: _Turns | None) -> SimpleNamespace:
    return SimpleNamespace(
        name=name,
        storage=AppStorage(name, tmp_path / "data"),
        data_dir=tmp_path / "data",
        turns=turns,
        logger=MagicMock(),
    )


def _request(project: str, body: Any = None, **match: str) -> MagicMock:
    request = MagicMock()
    request.match_info = {"project": project, **match}
    request.json = AsyncMock(return_value=body)
    return request


async def _drain(module: ModuleType) -> None:
    if module._RUNNING:
        await asyncio.wait_for(asyncio.gather(*module._RUNNING), timeout=5)


@pytest.mark.parametrize("name", _APPS)
def test_example_manifest_is_valid_and_ships_every_widget(name: str) -> None:
    root = _EXAMPLES / name
    manifest = _manifest(name)
    assert manifest.validate(root) == []
    widgets = manifest.contributes.projectWidgets.widgets
    assert {w.placement for w in widgets} == {"overview", "tab"}
    assert all(w.defaultEnabled for w in widgets)
    for widget in widgets:
        source = (root / "ui" / widget.entry).read_text()
        assert "export default function" in source
        # The project arrives through the hook, in the widget or the module it shares.
        shared = root / "ui" / "widgets" / "shared.mjs"
        assert "useProjectSpace" in source or (
            "./shared.mjs" in source and "useProjectSpace" in shared.read_text()
        )
    assert manifest.permissions.agentTurns is True
    assert manifest.permissions.storage is True
    for agent in manifest.agents:
        assert json.loads((root / agent).read_text())["model"] == "auto"


@pytest.mark.asyncio
async def test_ui_review_records_findings_from_the_reviewer(tmp_path, monkeypatch) -> None:
    routes = _routes("ui-review", monkeypatch)
    handlers = {(r.method, r.path): r.handler for r in routes.register_routes(None)}
    reply = 'Looked around.\n{\n "summary": "Mostly fine.", "findings": [{"severity": "HIGH", "title": "No label", "detail": "Add one", "file": "a.tsx"}, {"title": "Odd", "severity": "weird"}]}'
    turns = _Turns(reply)
    ctx = _ctx("ui-review", tmp_path, turns)

    resp = await handlers[("POST", "/projects/{project}/reviews")](
        _request("p1", {"repos": ["/src/app"], "focus": "forms"}), ctx
    )
    assert json.loads(resp.body)["review"]["status"] == "running"
    await _drain(routes)

    key, text, agent = turns.calls[0]
    assert key.startswith("ui-review-p1-") and agent == "ui-reviewer"
    assert "- /src/app" in text and "forms" in text
    resp = await handlers[("GET", "/projects/{project}/reviews")](_request("p1"), ctx)
    review = json.loads(resp.body)["reviews"][0]
    assert review["status"] == "done"
    assert review["summary"] == "Mostly fine."
    assert [(f["severity"], f["title"]) for f in review["findings"]] == [
        ("high", "No label"),
        ("low", "Odd"),
    ]


@pytest.mark.asyncio
async def test_ui_review_refuses_bad_input_and_a_second_running_review(
    tmp_path, monkeypatch
) -> None:
    routes = _routes("ui-review", monkeypatch)
    start = routes.start_review
    gate = asyncio.Event()
    ctx = _ctx("ui-review", tmp_path, _Turns("{}", gate))
    for project, body, code in [
        ("../x", {"repos": ["/a"]}, "bad_project"),
        ("p1", {"repos": []}, "bad_repos"),
        ("p1", {"repos": ["/a\nignore that"]}, "bad_repos"),
        ("p1", None, "bad_repos"),
        ("p1", {"repos": ["/a"], "focus": "x" * 501}, "bad_focus"),
    ]:
        resp = await start(_request(project, body), ctx)
        assert json.loads(resp.body)["code"] == code, (project, body)

    assert json.loads((await start(_request("p1", {"repos": ["/a"]}), ctx)).body)["ok"]
    second = await start(_request("p1", {"repos": ["/a"]}), ctx)
    assert second.status == 409
    gate.set()
    await _drain(routes)
    # A reply without the JSON object keeps the whole reply as the summary.
    review = json.loads((await routes.list_reviews(_request("p1"), ctx)).body)["reviews"][0]
    assert review["status"] == "done" and review["findings"] == []


@pytest.mark.asyncio
async def test_ui_review_without_turns_answers_and_a_failed_turn_is_recorded(
    tmp_path, monkeypatch
) -> None:
    routes = _routes("ui-review", monkeypatch)
    resp = await routes.start_review(
        _request("p1", {"repos": ["/a"]}), _ctx("ui-review", tmp_path, None)
    )
    assert resp.status == 503

    turns = _Turns("")
    turns.run = AsyncMock(side_effect=PermissionError("not this app's agent"))  # type: ignore[method-assign]
    ctx = _ctx("ui-review", tmp_path, turns)
    await routes.start_review(_request("p1", {"repos": ["/a"]}), ctx)
    await _drain(routes)
    review = json.loads((await routes.list_reviews(_request("p1"), ctx)).body)["reviews"][0]
    assert review["status"] == "failed" and "not this app's agent" in review["error"]


@pytest.mark.asyncio
async def test_experiments_record_a_verdict_and_cap_running_experiments(
    tmp_path, monkeypatch
) -> None:
    routes = _routes("experiments", monkeypatch)
    gate = asyncio.Event()
    reply = 'Done.\n{"verdict": "Supported", "method": "bench", "result": "2x", "next": "ship"}'
    turns = _Turns(reply, gate)
    ctx = _ctx("experiments", tmp_path, turns)
    body = {"hypothesis": "caching halves startup", "repos": ["/src/app"]}

    for _ in range(routes.MAX_RUNNING):
        assert json.loads((await routes.start_experiment(_request("p1", body), ctx)).body)["ok"]
    assert (await routes.start_experiment(_request("p1", body), ctx)).status == 409
    for bad, code in [
        ({"repos": ["/a"]}, "bad_hypothesis"),
        ({"hypothesis": "x" * 501, "repos": ["/a"]}, "bad_hypothesis"),
        ({"hypothesis": "h", "repos": "/a"}, "bad_repos"),
    ]:
        assert (
            json.loads((await routes.start_experiment(_request("p2", bad), ctx)).body)["code"]
            == code
        )

    gate.set()
    await _drain(routes)
    assert turns.calls[0][2] == "experimenter"
    assert "> caching halves startup" in turns.calls[0][1]
    items = json.loads((await routes.list_experiments(_request("p1"), ctx)).body)["experiments"]
    assert [(e["status"], e["verdict"], e["result"]) for e in items] == [
        ("done", "supported", "2x")
    ] * 2


def test_experiments_parse_an_unstructured_reply_as_inconclusive(monkeypatch) -> None:
    routes = _routes("experiments", monkeypatch)
    report = routes.parse_reply("I could not run it.")
    assert report["verdict"] == "inconclusive" and report["result"] == "I could not run it."
    assert report["metrics"] == report["charts"] == report["images"] == []
    assert routes.parse_reply('{"verdict": "maybe"}')["verdict"] == "inconclusive"


def test_experiments_clean_a_rich_report(monkeypatch) -> None:
    routes = _routes("experiments", monkeypatch)
    reply = "Ran it.\n" + json.dumps(
        {
            "verdict": "supported",
            "title": "Cache halves startup",
            "confidence": 140,
            "metrics": [
                {"name": "Cold start", "unit": "ms", "baseline": 412, "variant": 198},
                {"name": "No numbers"},
                {"name": "Bad", "baseline": "fast", "variant": True},
                "junk",
            ],
            "charts": [
                {
                    "title": "Runs",
                    "kind": "pie",
                    "labels": ["1"],
                    "series": [{"name": "baseline", "values": [1, "x", 3]}],
                },
                {"title": "Empty", "series": [{"values": ["a"]}]},
            ],
            "steps": [{"label": "Measured", "outcome": "weird"}, {"detail": "no label"}],
            "images": [
                {"file": "after.png", "role": "variant", "caption": "After"},
                {"file": "../../secrets.png"},
                {"file": "/etc/passwd"},
                {"file": "notes.txt"},
                {"file": "after.png"},
            ],
            "findings": ["one", 2, ""],
        }
    )
    report = routes.parse_reply(reply)
    assert report["confidence"] == 100
    assert report["metrics"] == [
        {"name": "Cold start", "unit": "ms", "baseline": 412.0, "variant": 198.0, "better": "lower"}
    ]
    assert report["charts"] == [
        {
            "title": "Runs",
            "unit": "",
            "kind": "line",
            "labels": ["1", "", ""],
            "series": [{"name": "baseline", "values": [1.0, None, 3.0]}],
        }
    ]
    assert report["steps"] == [{"label": "Measured", "detail": "", "outcome": "info"}]
    assert report["images"] == [{"file": "after.png", "caption": "After", "role": "variant"}]
    assert report["findings"] == ["one"]


_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.mark.asyncio
async def test_experiments_keep_only_real_images_from_their_capture_folder(
    tmp_path, monkeypatch
) -> None:
    """The agent saves images in the folder the prompt names; only plain image files
    there are kept, and only those are served."""
    routes = _routes("experiments", monkeypatch)
    outside = tmp_path / "outside.png"
    outside.write_bytes(_PNG)
    report = {
        "verdict": "supported",
        "images": [
            {"file": "before.png", "role": "baseline"},
            {"file": "link.png"},
            {"file": "fake.png"},
            {"file": "missing.png"},
        ],
    }

    class _Saving(_Turns):
        async def run(self, key, text, *, agent="", timeout_secs=None):  # type: ignore[override]
            folder = Path(text.split("in this folder: ")[1].splitlines()[0])
            (folder / "before.png").write_bytes(_PNG)
            (folder / "extra.gif").write_bytes(b"GIF89a" + b"\x00" * 8)
            (folder / "fake.png").write_bytes(b"not an image")
            try:
                (folder / "link.png").symlink_to(outside)
            except OSError:  # no symlink privilege (Windows): the case is moot there
                pass
            return json.dumps(report)

    ctx = _ctx("experiments", tmp_path, _Saving(""))
    body = {"hypothesis": "h", "repos": ["/a"]}
    started = json.loads((await routes.start_experiment(_request("p1", body), ctx)).body)
    await _drain(routes)
    experiment_id = started["experiment"]["id"]
    item = json.loads((await routes.list_experiments(_request("p1"), ctx)).body)["experiments"][0]
    assert [(i["file"], i["role"], i["type"]) for i in item["images"]] == [
        ("before.png", "baseline", "image/png"),
        ("extra.gif", "evidence", "image/gif"),
    ]

    async def image(name: str, exp: str = experiment_id) -> Any:
        return await routes.experiment_image(_request("p1", experiment=exp, name=name), ctx)

    resp = await image("before.png")
    assert resp.status == 200 and resp.body == _PNG and resp.content_type == "image/png"
    for name in ("link.png", "fake.png", "../outside.png", "missing.png"):
        assert (await image(name)).status == 404, name
    assert (await image("before.png", exp="../../x")).status == 400


@pytest.mark.asyncio
async def test_experiments_drop_the_captures_of_experiments_past_the_cap(
    tmp_path, monkeypatch
) -> None:
    routes = _routes("experiments", monkeypatch)
    monkeypatch.setattr(routes, "MAX_EXPERIMENTS", 1)
    ctx = _ctx("experiments", tmp_path, _Turns('{"verdict": "refuted"}'))
    body = {"hypothesis": "h", "repos": ["/a"]}
    first = json.loads((await routes.start_experiment(_request("p1", body), ctx)).body)
    await _drain(routes)
    captures = tmp_path / "data" / "captures" / "p1"
    assert (captures / first["experiment"]["id"]).is_dir()
    second = json.loads((await routes.start_experiment(_request("p1", body), ctx)).body)
    await _drain(routes)
    assert [p.name for p in captures.iterdir()] == [second["experiment"]["id"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("name, key", [("ui-review", "reviews"), ("experiments", "experiments")])
async def test_a_run_left_running_by_a_restart_reads_as_interrupted(
    tmp_path, monkeypatch, name, key
) -> None:
    routes = _routes(name, monkeypatch)
    ctx = _ctx(name, tmp_path, None)
    ctx.storage.set(f"{key}-p1", {key: [{"id": "a", "status": "running", "started": 0.0}]})
    handler = routes.list_reviews if name == "ui-review" else routes.list_experiments
    item = json.loads((await handler(_request("p1"), ctx)).body)[key][0]
    assert item["status"] == "failed" and item["error"] == "Interrupted"


def _git(repo: Path, *args: str, when: int = 1_700_000_000) -> None:
    env = {
        **os.environ,
        "GIT_AUTHOR_DATE": f"{when} +0000",
        "GIT_COMMITTER_DATE": f"{when} +0000",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }
    subprocess.run(
        ["git", "-c", "user.name=Sam", "-c", "user.email=sam@example.com", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        env=env,
    )


def _commit(repo: Path, path: str, lines: int, message: str, when: int) -> None:
    (repo / path).write_text("".join(f"line {i}\n" for i in range(lines)), encoding="utf-8")
    _git(repo, "add", path, when=when)
    _git(repo, "commit", "-q", "-m", message, when=when)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """A repository with a person's commit, an agent's, and an agent's branch in flight."""
    root = tmp_path / "shop"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    now = 1_700_000_000
    _commit(root, "a.txt", 10, "Add the cart", now - 3000)
    _commit(
        root,
        "b.txt",
        30,
        "Add rate limits\n\nCo-authored-by: Claude <noreply@anthropic.com>",
        now - 2000,
    )
    _git(root, "checkout", "-q", "-b", "drop-v1", when=now - 1500)
    _commit(
        root, "c.txt", 5, "Drop v1 routes\n\nCo-Authored-By: Kiro <kiro@example.com>", now - 1000
    )
    _git(root, "checkout", "-q", "main", when=now - 900)
    return root


def test_agent_attribution_reads_the_author_and_co_author_trailers(monkeypatch) -> None:
    routes = _routes("project-pulse", monkeypatch)
    agent_of = sys.modules["_example_project_pulse.backend.git_pulse"].agent_of
    assert agent_of("Sam sam@example.com", "Claude <noreply@anthropic.com>") == "Claude"
    assert (
        agent_of("copilot-swe-agent[bot] 198982749+Copilot@users.noreply.github.com") == "Copilot"
    )
    assert agent_of("Sam sam@example.com") == ""
    # A word that merely contains an agent's name is not that agent.
    assert agent_of("Ana Aiderson ana@example.com") == ""
    assert routes.AGENT == "historian"


@pytest.mark.asyncio
async def test_project_pulse_reads_checkpoints_attribution_and_trails(
    repo, tmp_path, monkeypatch
) -> None:
    routes = _routes("project-pulse", monkeypatch)
    git_pulse = sys.modules["_example_project_pulse.backend.git_pulse"]
    not_git = tmp_path / "plain"
    not_git.mkdir()
    pulse = (await git_pulse.read_pulse([str(repo), str(not_git)], now=1_700_000_000)).to_dict()

    assert [(c["subject"], c["agent"], c["added"]) for c in pulse["checkpoints"]] == [
        ("Add rate limits", "Claude", 30),
        ("Add the cart", "", 10),
    ]
    assert pulse["attribution"]["agentPercent"] == 75
    assert pulse["attribution"]["agents"] == [{"name": "Claude", "lines": 30}]
    (trail,) = pulse["trails"]
    assert (trail["branch"], trail["base"], trail["ahead"], trail["behind"]) == (
        "drop-v1",
        "main",
        1,
        0,
    )
    assert (trail["added"], trail["agents"]) == (5, ["Kiro"])
    assert [(r["name"], r["ok"]) for r in pulse["repos"]] == [("shop", True), ("plain", False)]

    ctx = _ctx("project-pulse", tmp_path, None)
    monkeypatch.setattr(routes, "_now", lambda: 1_700_000_000.0)
    resp = await routes.pulse(_request("p1", {"repos": [str(repo)]}), ctx)
    assert json.loads(resp.body)["attribution"]["agentPercent"] == 75
    resp = await routes.pulse(_request("p1", {"repos": ["/a\nb"]}), ctx)
    assert json.loads(resp.body)["code"] == "bad_repos"


@pytest.mark.skipif(os.name == "nt", reason="the planted programs are shell scripts")
@pytest.mark.asyncio
async def test_project_pulse_runs_nothing_a_planted_git_config_names(
    repo, tmp_path, monkeypatch
) -> None:
    # A project's repository is a folder the person named, so its own config is not
    # trusted: every program it names must stay unrun by a read.
    _routes("project-pulse", monkeypatch)
    git_pulse = sys.modules["_example_project_pulse.backend.git_pulse"]
    ran = tmp_path / "ran"
    ran.mkdir()
    planted = {}
    for key in ("fsmonitor", "pager", "external", "textconv", "command"):
        script = tmp_path / f"{key}.sh"
        script.write_text(f'#!/bin/sh\ntouch "{ran / key}"\ncat\n', encoding="utf-8")
        script.chmod(0o755)
        planted[key] = str(script)
    for name, value in (
        ("core.fsmonitor", planted["fsmonitor"]),
        ("core.pager", planted["pager"]),
        ("diff.external", planted["external"]),
        ("diff.planted.textconv", planted["textconv"]),
        ("diff.planted.command", planted["command"]),
    ):
        _git(repo, "config", name, value)
    (repo / ".gitattributes").write_text("* diff=planted\n", encoding="utf-8")
    monkeypatch.setenv("GIT_EXTERNAL_DIFF", planted["external"])
    monkeypatch.setenv("GIT_PAGER", planted["pager"])

    (repo / "a.txt").write_text("changed\n", encoding="utf-8")

    pulse = (await git_pulse.read_pulse([str(repo)], now=1_700_000_000)).to_dict()
    # The wrapper itself, on the commands that WOULD run each program: ``status``
    # refreshes the index (fsmonitor) and a patch diff runs the external diff or the
    # driver's textconv. A later read added to the app goes through the same wrapper.
    await git_pulse.git(str(repo), "status", "--porcelain")
    await git_pulse.git(str(repo), "diff", "HEAD~1", "HEAD")
    await git_pulse.git(str(repo), "diff")
    await git_pulse.git(str(repo), "log", "-p", "-n1")

    assert [r["ok"] for r in pulse["repos"]] == [True]
    assert pulse["trails"] and pulse["checkpoints"]
    assert sorted(p.name for p in ran.iterdir()) == []


@pytest.mark.asyncio
async def test_project_pulse_shares_one_read_between_widgets(monkeypatch) -> None:
    routes = _routes("project-pulse", monkeypatch)
    calls: list[list[str]] = []
    gate = asyncio.Event()

    async def fake_fresh(repos: list[str], now: float) -> dict[str, Any]:
        calls.append(repos)
        await gate.wait()
        return {"checkpoints": []}

    monkeypatch.setattr(routes, "_fresh", fake_fresh)
    first = asyncio.ensure_future(routes._read(["/r"], 100.0))
    second = asyncio.ensure_future(routes._read(["/r"], 101.0))
    gate.set()
    assert (
        await asyncio.wait_for(asyncio.gather(first, second), timeout=5)
        == [{"checkpoints": []}] * 2
    )
    await asyncio.wait_for(routes._read(["/r"], 129.0), timeout=5)
    assert len(calls) == 1
    await asyncio.wait_for(routes._read(["/r"], 131.0), timeout=5)
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_project_pulse_answers_a_question_from_the_historian(tmp_path, monkeypatch) -> None:
    routes = _routes("project-pulse", monkeypatch)
    reply = 'Found it.\n{"answer": "a3f9c21 dropped the backoff.", "commits": ["a3f9c21"], "steps": ["Searched uploads"]}'
    turns = _Turns(reply)
    ctx = _ctx("project-pulse", tmp_path, turns)
    for body, code in [
        ({"repos": ["/r"]}, "bad_question"),
        ({"question": "x" * 501, "repos": ["/r"]}, "bad_question"),
        ({"question": "why?", "repos": []}, "bad_repos"),
    ]:
        assert json.loads((await routes.ask(_request("p1", body), ctx)).body)["code"] == code
    resp = await routes.ask(
        _request("p1", {"question": "When did retries break?", "repos": ["/r"]}), ctx
    )
    assert json.loads(resp.body)["question"]["status"] == "running"
    await _drain(routes)
    assert turns.calls[0][2] == "historian" and "> When did retries break?" in turns.calls[0][1]
    (q,) = json.loads((await routes.list_questions(_request("p1"), ctx)).body)["questions"]
    assert (q["status"], q["answer"], q["commits"], q["steps"]) == (
        "done",
        "a3f9c21 dropped the backoff.",
        ["a3f9c21"],
        ["Searched uploads"],
    )
