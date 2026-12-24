"""Projects: the ``/api/project-spaces`` routes and the store behind them.

A project owns a chat folder, and each repository past the first is a folder under
it. What is pinned here is that the routes create those folders through the one
folder create path (so a refused directory is refused the same way), that a
failure part way leaves no orphan folder, that a stored row is re-validated on
every write, that an app credential cannot change a project, and that deleting a
project keeps the person's folders and threads.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from chat_test_helpers import _make_state

from kiro_crew.dashboard import project_spaces_api
from kiro_crew.project_spaces import store


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "home"
    path.mkdir()
    monkeypatch.setattr("kiro_crew.dashboard.state.config_dir", lambda: path)
    monkeypatch.setattr(store, "config_dir", lambda: path)
    return path


@pytest.fixture
def state(home: Path, tmp_path: Path) -> Any:
    return _make_state(tmp_path)


@pytest.fixture
def repos(tmp_path: Path) -> list[Path]:
    out = []
    for name in ("web", "api"):
        p = tmp_path / "work" / name
        p.mkdir(parents=True)
        out.append(p)
    return out


def _app(state: Any, app_claim: str | None = None) -> web.Application:
    @web.middleware
    async def claim(request: web.Request, handler: Any) -> web.StreamResponse:
        if app_claim is not None:
            request["app"] = app_claim
        return await handler(request)

    app = web.Application(middlewares=[claim])
    app["state"] = state
    project_spaces_api.register(app)
    return app


@pytest.mark.asyncio
async def test_create_files_a_folder_per_repository_under_the_project(
    state: Any, repos: list[Path]
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        resp = await client.post(
            "/api/project-spaces",
            json={
                "name": "  Storefront ",
                "description": "The shop",
                "repos": [str(r) for r in repos],
                "apps": ["ui-review"],
                "bots": ["Reviewer"],
            },
        )
        assert resp.status == 201, await resp.text()
        body = await resp.json()
    assert body["name"] == "Storefront"
    assert body["apps"] == ["ui-review"] and body["bots"] == ["Reviewer"]
    root = next(f for f in state._folders if f["id"] == body["folder_id"])
    assert root["project_dir"] == str(repos[0].resolve())
    assert [r["name"] for r in body["repos"]] == ["web", "api"]
    # The first repository is the project's own folder; the second is nested in it.
    assert body["repos"][0]["folder_id"] == root["id"]
    child = next(f for f in state._folders if f["id"] == body["repos"][1]["folder_id"])
    assert child["parent_id"] == root["id"]
    assert child["project_dir"] == str(repos[1].resolve())
    assert body["folder_present"] is True
    assert store.get(body["id"])["repos"] == [
        {k: v for k, v in r.items() if k != "folder_present"} for r in body["repos"]
    ]


@pytest.mark.asyncio
async def test_a_refused_repository_leaves_no_folder_behind(
    state: Any, repos: list[Path], tmp_path: Path
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        resp = await client.post(
            "/api/project-spaces",
            json={"name": "X", "repos": [str(repos[0]), str(tmp_path / "missing")]},
        )
        assert resp.status == 400
        assert (await resp.json())["code"] == "project_repo_refused"
    assert state._folders == []
    assert store.load() == []


@pytest.mark.asyncio
async def test_a_store_failure_rolls_the_new_folders_back(
    state: Any, repos: list[Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(record: dict[str, Any]) -> dict[str, Any]:
        raise OSError("disk full")

    monkeypatch.setattr(store, "create", boom)
    async with TestClient(TestServer(_app(state))) as client:
        resp = await client.post(
            "/api/project-spaces", json={"name": "X", "repos": [str(r) for r in repos]}
        )
        assert resp.status == 500
    assert state._folders == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"name": ""}, "project_name_required"),
        ({"name": "x", "apps": ["Not An App"]}, "project_apps_invalid"),
        ({"name": "x", "bots": [3]}, "project_bots_invalid"),
        ({"name": "x", "repos": "nope"}, "project_repos_invalid"),
        ({"name": "x", "repos": ["relative/path"]}, "project_repo_refused"),
    ],
)
async def test_create_refuses_a_malformed_field(
    state: Any, body: dict[str, Any], code: str
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        resp = await client.post("/api/project-spaces", json=body)
        assert resp.status == 400
        assert (await resp.json())["code"] == code
    assert state._folders == []


@pytest.mark.asyncio
async def test_an_app_credential_cannot_change_a_project_but_the_person_can(
    state: Any, repos: list[Path]
) -> None:
    async with TestClient(TestServer(_app(state, app_claim="some-app"))) as client:
        resp = await client.post("/api/project-spaces", json={"name": "X"})
        assert resp.status == 403
        assert (await resp.json())["code"] == "project_app_refused"
    assert store.load() == []


@pytest.mark.asyncio
async def test_update_edits_fields_and_only_ever_removes_repositories(
    state: Any, repos: list[Path], tmp_path: Path
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        created = await (
            await client.post(
                "/api/project-spaces", json={"name": "X", "repos": [str(r) for r in repos]}
            )
        ).json()
        url = f"/api/project-spaces/{created['id']}"
        resp = await client.patch(
            url,
            json={
                "description": "new",
                "apps": ["experiments"],
                "hidden_widgets": ["experiments:board"],
                "repos": [created["repos"][0]["path"]],
            },
        )
        assert resp.status == 200, await resp.text()
        body = await resp.json()
        assert body["description"] == "new"
        assert body["hidden_widgets"] == ["experiments:board"]
        assert [r["name"] for r in body["repos"]] == ["web"]
        # The removed repository's folder stays in the sidebar.
        assert len(state._folders) == 2
        resp = await client.patch(url, json={"repos": [str(tmp_path)]})
        assert (await resp.json())["code"] == "project_repos_not_subset"
        resp = await client.patch(url, json={"folder_id": "elsewhere"})
        assert (await resp.json())["code"] == "project_field_unknown"
        resp = await client.patch(url, json={"hidden_widgets": ["no-colon"]})
        assert (await resp.json())["code"] == "project_hidden_widgets_invalid"
        assert store.get(created["id"])["folder_id"] == created["folder_id"]


@pytest.mark.asyncio
async def test_add_repo_nests_a_folder_and_refuses_a_duplicate(
    state: Any, repos: list[Path]
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        created = await (
            await client.post("/api/project-spaces", json={"name": "X", "repos": [str(repos[0])]})
        ).json()
        url = f"/api/project-spaces/{created['id']}/repos"
        resp = await client.post(url, json={"path": str(repos[1])})
        assert resp.status == 201, await resp.text()
        body = await resp.json()
        assert [r["name"] for r in body["repos"]] == ["web", "api"]
        child = next(f for f in state._folders if f["id"] == body["repos"][1]["folder_id"])
        assert child["parent_id"] == created["folder_id"]
        resp = await client.post(url, json={"path": str(repos[1])})
        assert resp.status == 409
        assert len(state._folders) == 2


@pytest.mark.asyncio
async def test_delete_removes_the_record_and_keeps_the_folders(
    state: Any, repos: list[Path]
) -> None:
    async with TestClient(TestServer(_app(state))) as client:
        created = await (
            await client.post("/api/project-spaces", json={"name": "X", "repos": [str(repos[0])]})
        ).json()
        resp = await client.delete(f"/api/project-spaces/{created['id']}")
        assert resp.status == 200
        resp = await client.get(f"/api/project-spaces/{created['id']}")
        assert resp.status == 404
        listed = await (await client.get("/api/project-spaces")).json()
    assert listed == {"projects": []}
    assert [f["id"] for f in state._folders] == [created["folder_id"]]


def test_a_hand_edited_file_keeps_every_well_formed_row(home: Path, repos: list[Path]) -> None:
    web_repo = str(repos[0].resolve())
    (home / "project_spaces.json").write_text(
        json.dumps(
            {
                "projects": [
                    {"id": "a", "name": "Good", "folder_id": "f1", "apps": ["BAD APP"]},
                    {"id": "b", "folder_id": "f2"},
                    "not a row",
                    {"id": "a", "name": "Duplicate id", "folder_id": "f3"},
                    {
                        "id": "c",
                        "name": "Repos",
                        "folder_id": "f4",
                        "repos": [{"path": web_repo, "folder_id": "f5"}, {"path": 3}],
                        "extra": "dropped",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    rows = store.load()
    assert [r["id"] for r in rows] == ["a", "c"]
    # A malformed field degrades on its own; the row keeps the rest.
    assert rows[0]["apps"] == []
    assert rows[1]["repos"] == [{"path": web_repo, "folder_id": "f5", "name": "web"}]
    assert "extra" not in rows[1]


def _plant(home: Path, repo_paths: list[str]) -> None:
    rows = [{"path": p, "folder_id": f"f{i}", "name": f"r{i}"} for i, p in enumerate(repo_paths)]
    record = {"id": "p", "name": "Planted", "folder_id": "root", "repos": rows}
    (home / "project_spaces.json").write_text(
        json.dumps({"version": 1, "projects": [record]}), encoding="utf-8"
    )


def test_a_planted_repository_that_fails_project_dir_validation_is_not_served(
    home: Path, repos: list[Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from kiro_crew.dashboard import chat_folders_paths

    good = str(repos[0].resolve())
    alias = tmp_path / "alias"
    alias.symlink_to(repos[1].resolve(), target_is_directory=True)
    secret = tmp_path / "secret"
    secret.mkdir()
    secret_path = str(secret.resolve())
    monkeypatch.setattr(
        chat_folders_paths,
        "canonical_path_refusal",
        lambda p: "sensitive" if p == secret_path else None,
    )
    monkeypatch.setattr(chat_folders_paths, "sel", lambda: MagicMock())
    planted = [
        good,
        "relative/dir",  # not absolute
        str(tmp_path / "missing"),  # not a directory
        str(alias),  # does not resolve to itself, so no route wrote it
        secret_path,  # a sensitive path
    ]
    _plant(home, planted)

    assert [r["path"] for r in store.load()[0]["repos"]] == [good]
    assert [r["path"] for r in store.get("p")["repos"]] == [good]  # type: ignore[index]
    # Only what is served is filtered: the stored row keeps every entry, so a
    # directory that is briefly missing comes back when it does.
    assert [r["path"] for r in store.load(strict=True)[0]["repos"]] == planted


def test_a_write_returns_the_served_row_and_keeps_the_stored_one(
    home: Path, repos: list[Path], tmp_path: Path
) -> None:
    good = str(repos[0].resolve())
    _plant(home, [good, str(tmp_path / "missing")])

    row = store.update("p", lambda r: r.update(name="Renamed"))

    assert row is not None and [r["path"] for r in row["repos"]] == [good]
    stored = store.load(strict=True)[0]
    assert stored["name"] == "Renamed"
    assert len(stored["repos"]) == 2


def test_a_pre_created_empty_record_reads_as_no_projects(home: Path) -> None:
    # What the sandbox pre-creates so the read-only seal has a target.
    (home / "project_spaces.json").write_text("{}", encoding="utf-8")
    assert store.load() == []
    store.create({"id": "a", "name": "First", "folder_id": "f"})
    assert [r["id"] for r in store.load()] == ["a"]


@pytest.mark.skipif(not hasattr(__import__("os"), "geteuid"), reason="POSIX inode semantics")
def test_a_save_keeps_the_inode_a_running_sandbox_sealed(home: Path) -> None:
    # A rename over the file would detach a live sandbox's read-only bind and leave
    # the new file writable inside it, so a save must rewrite the same inode.
    record = home / "project_spaces.json"
    record.write_text("{}", encoding="utf-8")
    before = record.stat().st_ino
    store.create({"id": "a", "name": "First", "folder_id": "f"})
    store.update("a", lambda r: r.update(name="Second"))
    store.delete("a")
    assert record.stat().st_ino == before


def test_the_project_list_is_sealed_read_only_in_the_sandbox() -> None:
    from kiro_crew import sandbox_leaves, sandbox_precreate
    from kiro_crew.security import paths_lists

    assert "project_spaces.json" in sandbox_leaves._CREW_READONLY_LEAVES
    assert "project_spaces.json" in sandbox_leaves._CREW_CHILD_READABLE_LEAVES
    assert "project_spaces.json" in sandbox_precreate._CREW_PRECREATE_READONLY_FILE_LEAVES
    assert "project_spaces.json" in paths_lists._CREW_SECRET_LEAVES


def test_a_writer_never_replaces_an_unreadable_file(home: Path) -> None:
    (home / "project_spaces.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(ValueError):
        store.create({"id": "a", "name": "X", "folder_id": "f"})
    assert (home / "project_spaces.json").read_text(encoding="utf-8") == "{not json"
