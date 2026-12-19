"""The two default project apps under ``docs/app-kit/examples/`` stay installable and work.

``ui-review`` and ``experiments`` are the apps a project enables by default. Each
declares ``contributes.projectWidgets``, runs its agent through ``ctx.turns`` and
keeps results in ``ctx.storage``. These tests validate both manifests against the
real schema, check every widget entry ships as a file, and drive each app's routes
with a real ``AppStorage`` and a fake turn runner.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew.apps.app_storage import AppStorage
from kiro_crew.apps.manifest import AppManifest

_EXAMPLES = Path(__file__).resolve().parent.parent / "docs" / "app-kit" / "examples"
_APPS = ("ui-review", "experiments")


def _manifest(name: str) -> AppManifest:
    return AppManifest.from_dict(json.loads((_EXAMPLES / name / "app.json").read_text()))


def _routes(name: str, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        f"{name.replace('-', '_')}_routes", _EXAMPLES / name / "backend" / "routes.py"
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
        turns=turns,
        logger=MagicMock(),
    )


def _request(project: str, body: Any = None) -> MagicMock:
    request = MagicMock()
    request.match_info = {"project": project}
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
        assert "useProjectSpace" in source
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
    assert routes.parse_reply("I could not run it.") == {
        "verdict": "inconclusive",
        "method": "",
        "result": "I could not run it.",
        "next": "",
    }
    assert routes.parse_reply('{"verdict": "maybe"}')["verdict"] == "inconclusive"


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
