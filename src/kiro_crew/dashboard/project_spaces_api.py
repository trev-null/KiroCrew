"""HTTP routes for projects (``kiro_crew.project_spaces``).

A project owns one chat folder, and each repository it names beyond the first is a
folder under that one, so its threads are ordinary sessions filed there. These
routes write the project record and create those folders through the one folder
create path (``create_folder_record``), so a project's folders get exactly the
directory checks, caps and audit a folder made in the sidebar gets.

Every write is the person's: an app credential is refused, a dashboard session that
is neither the owner nor a teammate is refused by ``require_owner_for_dashboard_caller``,
and an agent acting for the person (the internal transport) may read and write as the
person does. Each write leaves a Security Event Log row.

Deleting a project removes its record only. Its folder and threads stay in the
sidebar, because a thread is the person's work and a project is only a view of it.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any

from aiohttp import web

from kiro_crew.dashboard.handlers._shared import (
    read_bounded_json,
    require_owner_for_dashboard_caller,
)
from kiro_crew.project_spaces import store
from kiro_crew.sel import sel

if TYPE_CHECKING:
    from kiro_crew.dashboard.state import DashboardState

logger = logging.getLogger(__name__)


def _refusal(error: str, code: str, status: int = 400) -> web.Response:
    return web.json_response({"error": error, "code": code}, status=status)


async def _gate(request: web.Request, operation: str, *, write: bool) -> web.Response | None:
    """Refuse a caller that may not reach projects; ``None`` admits it."""
    if write and request.get("app"):
        # An app has its own storage and reads its project through the SDK; a
        # project's shape is the person's to change.
        sel().log_api_access(
            caller=str(request.get("app")),
            operation=operation,
            outcome="denied",
            source="app_isolation",
            error="apps cannot change projects",
        )
        return _refusal("apps cannot change projects", "project_app_refused", 403)
    return await require_owner_for_dashboard_caller(request, operation)


def _audit(operation: str, project_id: str) -> None:
    sel().log_api_access(
        caller="dashboard", operation=operation, outcome="allowed", resources=project_id
    )


def _view(state: DashboardState, row: dict[str, Any]) -> dict[str, Any]:
    """The project as the dashboard reads it: the record plus whether its folder is live."""
    folder_ids = {str(f.get("id")) for f in state._folders}
    out = dict(row)
    out["folder_present"] = row["folder_id"] in folder_ids
    out["repos"] = [dict(r, folder_present=r["folder_id"] in folder_ids) for r in row["repos"]]
    return out


async def _validate_repo_paths(raw: object) -> list[str]:
    """Each requested repository directory, resolved, or raise the first refusal."""
    from kiro_crew.dashboard.chat_folders_paths import (
        _folder_project_overlap_denied,
        _validate_project_dir,
    )

    if raw is None:
        return []
    if not isinstance(raw, list) or not all(isinstance(p, str) and p.strip() for p in raw):
        raise store.ProjectFieldError(
            "repos must be a list of directory paths", "project_repos_invalid"
        )
    if len(raw) > store.MAX_REPOS:
        raise store.ProjectFieldError(
            f"a project holds at most {store.MAX_REPOS} repositories", "project_repos_too_many"
        )
    resolved: list[str] = []
    for path in raw:
        # Off-loop: realpath, isdir and the sensitive-path scan touch the disk.
        clean, err = await asyncio.to_thread(_validate_project_dir, path.strip())
        if err:
            raise store.ProjectFieldError(f"{path}: {err}", "project_repo_refused")
        conflict = await asyncio.to_thread(_folder_project_overlap_denied, clean)
        if conflict:
            raise store.ProjectFieldError(f"{path}: {conflict}", "project_repo_refused")
        if clean not in resolved:
            resolved.append(clean)
    return resolved


async def _drop_folders(state: DashboardState, folder_ids: list[str]) -> None:
    """Remove folders this request created when a later step failed. Best effort."""
    if not folder_ids:
        return
    doomed = set(folder_ids)

    def _remove(folders: list[dict[str, Any]]) -> tuple[bool, None]:
        before = len(folders)
        folders[:] = [f for f in folders if f.get("id") not in doomed]
        return len(folders) != before, None

    try:
        await state.mutate_folders(_remove)
    except Exception:
        logger.warning("could not roll back project folders %s", folder_ids, exc_info=True)


async def _create_folder(
    state: DashboardState, *, name: str, parent_id: str, project_dir: str
) -> dict[str, Any]:
    from kiro_crew.dashboard.chat_folders_records import FolderCreateError, create_folder_record

    try:
        return await create_folder_record(
            state, name=name, parent_id=parent_id, project_dir=project_dir
        )
    except FolderCreateError as exc:
        raise store.ProjectFieldError(str(exc), exc.code or "project_folder_refused") from exc


def _repo_name(path: str) -> str:
    return Path(path).name or path


async def api_projects_list(request: web.Request) -> web.Response:
    """GET /api/project-spaces -- every project, oldest first."""
    if (refused := await _gate(request, "project_spaces.read", write=False)) is not None:
        return refused
    state: DashboardState = request.app["state"]
    rows = await asyncio.to_thread(store.load)
    return web.json_response({"projects": [_view(state, r) for r in rows]})


async def api_project_get(request: web.Request) -> web.Response:
    """GET /api/project-spaces/{id} -- one project."""
    if (refused := await _gate(request, "project_spaces.read", write=False)) is not None:
        return refused
    state: DashboardState = request.app["state"]
    row = await asyncio.to_thread(store.get, request.match_info["id"])
    if row is None:
        return _refusal("project not found", "project_not_found", 404)
    return web.json_response(_view(state, row))


async def api_project_create(request: web.Request) -> web.Response:
    """POST /api/project-spaces -- ``{name, description?, repos?, apps?, bots?}``.

    Files the project's folder (on the first repository) and one folder per further
    repository beneath it, then stores the record. A failure after a folder was made
    removes the folders this request made.
    """
    if (refused := await _gate(request, "project_spaces.create", write=True)) is not None:
        return refused
    state: DashboardState = request.app["state"]
    body, err = await read_bounded_json(request)
    if err is not None:
        return err
    assert body is not None
    made: list[str] = []
    try:
        name = store.clean_name(body.get("name"))
        description = store.clean_description(body.get("description"))
        apps = store.clean_apps(body.get("apps"))
        bots = store.clean_bots(body.get("bots"))
        repo_paths = await _validate_repo_paths(body.get("repos"))
        root = await _create_folder(
            state, name=name, parent_id="", project_dir=repo_paths[0] if repo_paths else ""
        )
        made.append(root["id"])
        repos: list[dict[str, str]] = []
        for index, path in enumerate(repo_paths):
            if index == 0:
                folder_id = root["id"]
            else:
                child = await _create_folder(
                    state, name=_repo_name(path), parent_id=root["id"], project_dir=path
                )
                made.append(child["id"])
                folder_id = child["id"]
            repos.append({"path": path, "folder_id": folder_id, "name": _repo_name(path)})
        record = {
            "id": store.new_id(),
            "name": name,
            "description": description,
            "folder_id": root["id"],
            "repos": repos,
            "apps": apps,
            "bots": bots,
            "hidden_widgets": [],
        }
        row = await asyncio.to_thread(store.create, record)
    except store.ProjectFieldError as exc:
        await _drop_folders(state, made)
        status = 409 if exc.code == "project_cap_reached" else 400
        return _refusal(str(exc), exc.code, status)
    except Exception:
        await _drop_folders(state, made)
        logger.warning("project create failed", exc_info=True)
        return _refusal("could not save the project", "project_write_failed", 500)
    state.push_slots_update()
    _audit("project_spaces.create", row["id"])
    return web.json_response(_view(state, row), status=201)


async def api_project_update(request: web.Request) -> web.Response:
    """PATCH /api/project-spaces/{id} -- any of :data:`store.EDITABLE_FIELDS`.

    ``repos`` takes the paths to keep: a subset of the stored rows. The folder of a
    repository taken off the project stays in the sidebar.
    """
    if (refused := await _gate(request, "project_spaces.update", write=True)) is not None:
        return refused
    state: DashboardState = request.app["state"]
    body, err = await read_bounded_json(request)
    if err is not None:
        return err
    assert body is not None
    unknown = sorted(set(body) - set(store.EDITABLE_FIELDS))
    if unknown:
        return _refusal(f"unknown fields: {', '.join(unknown)}", "project_field_unknown")
    try:
        fields: dict[str, Any] = {}
        if "name" in body:
            fields["name"] = store.clean_name(body["name"])
        if "description" in body:
            fields["description"] = store.clean_description(body["description"])
        if "apps" in body:
            fields["apps"] = store.clean_apps(body["apps"])
        if "bots" in body:
            fields["bots"] = store.clean_bots(body["bots"])
        if "hidden_widgets" in body:
            fields["hidden_widgets"] = store.clean_hidden_widgets(body["hidden_widgets"])
        keep = body.get("repos")
        if "repos" in body and (
            not isinstance(keep, list) or not all(isinstance(p, str) for p in keep)
        ):
            raise store.ProjectFieldError(
                "repos must be the list of paths to keep", "project_repos_invalid"
            )

        def _apply(row: dict[str, Any]) -> None:
            row.update(fields)
            if "repos" in body:
                stored = {r["path"] for r in row["repos"]}
                if not set(keep or []) <= stored:
                    raise store.ProjectFieldError(
                        "add a repository through its own route", "project_repos_not_subset"
                    )
                row["repos"] = [r for r in row["repos"] if r["path"] in set(keep or [])]

        row = await asyncio.to_thread(store.update, request.match_info["id"], _apply)
    except store.ProjectFieldError as exc:
        return _refusal(str(exc), exc.code)
    except Exception:
        logger.warning("project update failed", exc_info=True)
        return _refusal("could not save the project", "project_write_failed", 500)
    if row is None:
        return _refusal("project not found", "project_not_found", 404)
    _audit("project_spaces.update", row["id"])
    return web.json_response(_view(state, row))


async def api_project_add_repo(request: web.Request) -> web.Response:
    """POST /api/project-spaces/{id}/repos -- ``{path}``: file a folder for one more repository."""
    if (refused := await _gate(request, "project_spaces.add_repo", write=True)) is not None:
        return refused
    state: DashboardState = request.app["state"]
    body, err = await read_bounded_json(request)
    if err is not None:
        return err
    assert body is not None
    project_id = request.match_info["id"]
    current = await asyncio.to_thread(store.get, project_id)
    if current is None:
        return _refusal("project not found", "project_not_found", 404)
    made: list[str] = []
    try:
        (path,) = await _validate_repo_paths([body.get("path")])
        if any(r["path"] == path for r in current["repos"]):
            return _refusal("that repository is already in the project", "project_repo_exists", 409)
        if len(current["repos"]) >= store.MAX_REPOS:
            raise store.ProjectFieldError(
                f"a project holds at most {store.MAX_REPOS} repositories",
                "project_repos_too_many",
            )
        folder = await _create_folder(
            state, name=_repo_name(path), parent_id=current["folder_id"], project_dir=path
        )
        made.append(folder["id"])

        def _apply(row: dict[str, Any]) -> None:
            # The stored row can hold a path the served one left out (a directory that
            # was missing when it was read); re-adding it replaces that row.
            row["repos"] = [r for r in row["repos"] if r["path"] != path]
            row["repos"].append({"path": path, "folder_id": folder["id"], "name": _repo_name(path)})

        row = await asyncio.to_thread(store.update, project_id, _apply)
    except store.ProjectFieldError as exc:
        await _drop_folders(state, made)
        return _refusal(str(exc), exc.code)
    except Exception:
        await _drop_folders(state, made)
        logger.warning("project repo add failed", exc_info=True)
        return _refusal("could not save the project", "project_write_failed", 500)
    if row is None:
        await _drop_folders(state, made)
        return _refusal("project not found", "project_not_found", 404)
    state.push_slots_update()
    _audit("project_spaces.add_repo", row["id"])
    return web.json_response(_view(state, row), status=201)


async def api_project_delete(request: web.Request) -> web.Response:
    """DELETE /api/project-spaces/{id} -- the record only; its folders and threads stay."""
    if (refused := await _gate(request, "project_spaces.delete", write=True)) is not None:
        return refused
    try:
        row = await asyncio.to_thread(store.delete, request.match_info["id"])
    except Exception:
        logger.warning("project delete failed", exc_info=True)
        return _refusal("could not save the project", "project_write_failed", 500)
    if row is None:
        return _refusal("project not found", "project_not_found", 404)
    _audit("project_spaces.delete", row["id"])
    return web.json_response({"ok": True})


def register(app: web.Application) -> None:
    app.router.add_get("/api/project-spaces", api_projects_list)
    app.router.add_post("/api/project-spaces", api_project_create)
    app.router.add_get("/api/project-spaces/{id}", api_project_get)
    app.router.add_patch("/api/project-spaces/{id}", api_project_update)
    app.router.add_delete("/api/project-spaces/{id}", api_project_delete)
    app.router.add_post("/api/project-spaces/{id}/repos", api_project_add_repo)
