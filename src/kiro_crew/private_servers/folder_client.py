"""The shared-folder calls this gateway makes to a Private Shared Crews server.

The same transport and refusals as :mod:`.pool_client`, signed in with the
person's member token: list, make, rename, share and delete folders, open one
(which puts its lease on a runner), and list or start its sessions. A chat in a
folder then attaches to the folder's lease over the session channel
(:mod:`.runner_session`). Server side: ``private_crews.api_folders``.
"""

from __future__ import annotations

from typing import Any, Optional
from urllib.parse import quote

from kiro_crew.private_servers.client import API_PREFIX, SERVER_ERROR, ServerRefused, _request
from kiro_crew.private_servers.pool_client import _field, _refused_with_message


def _path(folder_id: str = "", tail: str = "") -> str:
    base = API_PREFIX + "/folders"
    return base + ("/" + quote(folder_id, safe="") if folder_id else "") + tail


def _rows(payload: Any, key: str, status: int) -> list[dict[str, Any]]:
    rows = payload.get(key) if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise ServerRefused(SERVER_ERROR, f"the {key} answer is not a list", status=status)
    return [r for r in rows if isinstance(r, dict)]


async def list_folders(url: str, token: str) -> list[dict[str, Any]]:
    status, payload = await _request("GET", url + _path(), token=token)
    if status != 200:
        raise _refused_with_message(status, payload, "folders")
    return _rows(payload, "folders", status)


async def get_folder(url: str, token: str, folder_id: str) -> dict[str, Any]:
    status, payload = await _request("GET", url + _path(folder_id), token=token)
    if status != 200:
        raise _refused_with_message(status, payload, "folder")
    return _field(payload, "folder", status, "folder")


async def create_folder(
    url: str, token: str, name: str, pool_id: str, shares: Optional[list[dict[str, str]]] = None
) -> dict[str, Any]:
    body: dict[str, Any] = {"name": name, "pool_id": pool_id}
    if shares:
        body["shares"] = shares
    status, payload = await _request("POST", url + _path(), token=token, body=body)
    if status != 201:
        raise _refused_with_message(status, payload, "create folder")
    return _field(payload, "folder", status, "create folder")


async def rename_folder(url: str, token: str, folder_id: str, name: str) -> dict[str, Any]:
    status, payload = await _request(
        "PATCH", url + _path(folder_id), token=token, body={"name": name}
    )
    if status != 200:
        raise _refused_with_message(status, payload, "rename folder")
    return _field(payload, "folder", status, "rename folder")


async def delete_folder(url: str, token: str, folder_id: str) -> bool:
    status, payload = await _request("DELETE", url + _path(folder_id), token=token)
    if status != 200:
        raise _refused_with_message(status, payload, "delete folder")
    return bool(isinstance(payload, dict) and payload.get("deleted"))


async def open_folder(url: str, token: str, folder_id: str) -> dict[str, Any]:
    """``POST .../open``: the folder, with its lease resumed or started again."""
    status, payload = await _request("POST", url + _path(folder_id, "/open"), token=token, body={})
    if status != 200:
        raise _refused_with_message(status, payload, "open folder")
    return _field(payload, "folder", status, "open folder")


async def set_shares(
    url: str, token: str, folder_id: str, shares: list[dict[str, str]]
) -> dict[str, Any]:
    status, payload = await _request(
        "PUT", url + _path(folder_id, "/shares"), token=token, body={"shares": shares}
    )
    if status != 200:
        raise _refused_with_message(status, payload, "share folder")
    return _field(payload, "folder", status, "share folder")


async def list_sessions(url: str, token: str, folder_id: str) -> list[dict[str, Any]]:
    status, payload = await _request("GET", url + _path(folder_id, "/sessions"), token=token)
    if status != 200:
        raise _refused_with_message(status, payload, "folder sessions")
    return _rows(payload, "sessions", status)


async def create_session(url: str, token: str, folder_id: str, title: str = "") -> dict[str, Any]:
    status, payload = await _request(
        "POST", url + _path(folder_id, "/sessions"), token=token, body={"title": title}
    )
    if status != 201:
        raise _refused_with_message(status, payload, "start folder session")
    return _field(payload, "session", status, "start folder session")


__all__ = [
    "create_folder",
    "create_session",
    "delete_folder",
    "get_folder",
    "list_folders",
    "list_sessions",
    "open_folder",
    "rename_folder",
    "set_shares",
]
