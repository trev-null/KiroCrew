"""Shared folders on a connected Private Shared Crews server, managed from this computer.

A shared folder lives on the server's runner pool and is shared with people and
groups there (``private_crews.api_folders``); these routes are how the desktop
client lists, makes, shares and deletes them, and lists a folder's sessions so
a person can open one (a chat bound to it with ``PUT
/api/chat/slots/{slot}/environment`` naming the folder and ``folderSession``):

* ``GET /api/private-servers/{server_id}/folders``: the folders you may open, and
  the pools you may make one on.
* ``POST /api/private-servers/{server_id}/folders`` ``{"name", "poolId", "shareWith"?}``.
* ``PUT /api/private-servers/{server_id}/folders/{folder_id}/shares`` ``{"shares": [...]}``.
* ``DELETE /api/private-servers/{server_id}/folders/{folder_id}``.
* ``GET /api/private-servers/{server_id}/folders/{folder_id}/sessions``.

Owner-only and never through the relay, like every ``/api/private-servers``
route (:func:`.private_servers._gate`), and off in a build that locks ``tunnel``.
"""

from __future__ import annotations

import re
from typing import Any

from aiohttp import web

from kiro_crew.dashboard.handlers.private_server_harness_profile import _signed_in
from kiro_crew.dashboard.handlers.private_servers import _body, _error, _ok, _refused

_FOLDER_RE = re.compile(r"f-[a-z2-7]{16}")
_SHARE_TYPES = ("member", "group", "email")
_MAX_SHARES = 200


def _folder_id(request: web.Request) -> str:
    folder_id = request.match_info.get("folder_id", "")
    return folder_id if _FOLDER_RE.fullmatch(folder_id) else ""


def _shares(raw: Any) -> list[dict[str, str]] | None:
    """``raw`` as share rows, or ``None`` when it is not a list of them."""
    if not isinstance(raw, list) or len(raw) > _MAX_SHARES:
        return None
    out: list[dict[str, str]] = []
    for row in raw:
        if not isinstance(row, dict):
            return None
        kind, value = row.get("type"), row.get("id")
        if kind not in _SHARE_TYPES or not isinstance(value, str) or not value.strip():
            return None
        out.append({"type": str(kind), "id": value.strip()[:200]})
    return out


async def api_folders_get(request: web.Request) -> web.Response:
    """GET: the folders you may open on the server, and the pools you may make one on."""
    from kiro_crew.private_servers import client, folder_client, pool_client

    row, token, refused = await _signed_in(request, "private_servers.folders.read")
    if refused is not None or row is None:
        return refused or _error("No such server.", "NOT_FOUND")
    try:
        folders = await folder_client.list_folders(row["url"], token)
        pools = await pool_client.list_pools(row["url"], token)
    except client.ServerRefused as exc:
        return _refused(exc)
    return _ok(
        {
            "folders": folders,
            "pools": [{"id": p.get("id"), "name": p.get("name")} for p in pools],
        }
    )


async def api_folders_post(request: web.Request) -> web.Response:
    """POST: make a folder on one of the server's pools, shared with whom you name."""
    from kiro_crew.private_servers import client, folder_client

    row, token, refused = await _signed_in(request, "private_servers.folders.write")
    if refused is not None or row is None:
        return refused or _error("No such server.", "NOT_FOUND")
    body = await _body(request)
    name, pool_id = body.get("name"), body.get("poolId")
    if not isinstance(name, str) or not name.strip() or not isinstance(pool_id, str):
        return _error("Name the folder and pick a pool.", "INVALID_REQUEST")
    shares = _shares(body.get("shareWith", []))
    if shares is None:
        return _error("shareWith is a list of {type, id}.", "INVALID_REQUEST")
    try:
        folder = await folder_client.create_folder(
            row["url"], token, name.strip()[:64], pool_id, shares
        )
    except client.ServerRefused as exc:
        return _refused(exc)
    return _ok({"folder": folder})


async def api_folder_shares_put(request: web.Request) -> web.Response:
    """PUT: replace who the folder is shared with."""
    from kiro_crew.private_servers import client, folder_client

    row, token, refused = await _signed_in(request, "private_servers.folders.write")
    if refused is not None or row is None:
        return refused or _error("No such server.", "NOT_FOUND")
    folder_id = _folder_id(request)
    shares = _shares((await _body(request)).get("shares"))
    if not folder_id or shares is None:
        return _error("Name a folder and its shares.", "INVALID_REQUEST")
    try:
        folder = await folder_client.set_shares(row["url"], token, folder_id, shares)
    except client.ServerRefused as exc:
        return _refused(exc)
    return _ok({"folder": folder})


async def api_folder_delete(request: web.Request) -> web.Response:
    """DELETE: delete the folder on the server, ending its runner lease."""
    from kiro_crew.private_servers import client, folder_client

    row, token, refused = await _signed_in(request, "private_servers.folders.write")
    if refused is not None or row is None:
        return refused or _error("No such server.", "NOT_FOUND")
    folder_id = _folder_id(request)
    if not folder_id:
        return _error("No such folder.", "NOT_FOUND")
    try:
        deleted = await folder_client.delete_folder(row["url"], token, folder_id)
    except client.ServerRefused as exc:
        return _refused(exc)
    return _ok({"deleted": deleted})


async def api_folder_sessions_get(request: web.Request) -> web.Response:
    """GET: the folder's sessions, most recently active first."""
    from kiro_crew.private_servers import client, folder_client

    row, token, refused = await _signed_in(request, "private_servers.folders.read")
    if refused is not None or row is None:
        return refused or _error("No such server.", "NOT_FOUND")
    folder_id = _folder_id(request)
    if not folder_id:
        return _error("No such folder.", "NOT_FOUND")
    try:
        sessions = await folder_client.list_sessions(row["url"], token, folder_id)
    except client.ServerRefused as exc:
        return _refused(exc)
    return _ok({"sessions": sessions})


def install(app: web.Application) -> None:
    base = "/api/private-servers/{server_id}/folders"
    app.router.add_get(base, api_folders_get)
    app.router.add_post(base, api_folders_post)
    app.router.add_put(base + "/{folder_id}/shares", api_folder_shares_put)
    app.router.add_delete(base + "/{folder_id}", api_folder_delete)
    app.router.add_get(base + "/{folder_id}/sessions", api_folder_sessions_get)


__all__ = [
    "api_folder_delete",
    "api_folder_sessions_get",
    "api_folder_shares_put",
    "api_folders_get",
    "api_folders_post",
    "install",
]
