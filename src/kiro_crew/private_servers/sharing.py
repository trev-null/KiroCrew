"""Share a sidebar folder or a chat on a Private Shared Crews server, from its right-click Share.

Sharing a folder makes a shared folder on the server, and sharing a chat a shared
session (``private_crews.folders``, of that ``kind``), named like it and shared
with the people named, and links it
to the folder or chat (:mod:`.shares`). Nothing moves: the chats keep running
where they ran, and :mod:`.mirror` posts each of their turns to the shared
folder's sessions, so the people it is shared with can read them and continue
them on the folder's runner.

The shared folder lives on the first place the person may use on that server
that is not a desktop (a compute group or a pool), since a shared folder's
runner serves everyone it is shared with. Changing who it is shared with
replaces the server's list; stopping deletes the shared folder there and drops
the links here.
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional

from kiro_crew.private_servers import folder_client, mirror, pool_client, shares
from kiro_crew.private_servers.client import ServerRefused

KIND_FOLDER = folder_client.KIND_FOLDER
KIND_SESSION = folder_client.KIND_SESSION
KINDS = (KIND_FOLDER, KIND_SESSION)


class ShareRefused(Exception):
    """A share this computer will not make; ``code`` for the dashboard."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


async def _reach(server_id: str) -> tuple[dict[str, str], str]:
    from kiro_crew.private_servers import store

    row = await asyncio.to_thread(store.server, server_id)
    conn = await asyncio.to_thread(store.connection, server_id) if row else None
    if row is None:
        raise ShareRefused("NOT_FOUND", "That server is not connected.")
    if conn is None:
        raise ShareRefused("SIGNED_OUT", f"Sign in to {row['name']} again first.")
    return row, conn.token


async def _link(kind: str, local_id: str) -> Optional[dict[str, Any]]:
    if kind == KIND_FOLDER:
        return await asyncio.to_thread(shares.folder_link, local_id)
    link = await asyncio.to_thread(shares.session_link, local_id)
    return link if link and link.get("own") else None


def _people(folder: dict[str, Any]) -> list[dict[str, str]]:
    out = []
    for share in folder.get("shares") or []:
        if isinstance(share, dict):
            out.append(
                {
                    "type": str(share.get("type") or ""),
                    "id": str(share.get("id") or ""),
                    "name": str(share.get("name") or ""),
                    "email": str(share.get("email") or ""),
                }
            )
    return out


def _view(server: dict[str, str], folder: dict[str, Any]) -> dict[str, Any]:
    return {
        "serverId": server["id"],
        "serverName": server["name"],
        "folderId": str(folder.get("id") or ""),
        "people": _people(folder),
    }


async def current(kind: str, local_id: str) -> Optional[dict[str, Any]]:
    """Who the folder or chat is shared with now, or ``None`` when it is not shared.

    A shared folder the server no longer has drops its links here.
    """
    link = await _link(kind, local_id)
    if link is None:
        return None
    server, token = await _reach(link["server"])
    try:
        folder = await folder_client.get_folder(server["url"], token, link["folder"])
    except ServerRefused as exc:
        if exc.status == 404:
            await asyncio.to_thread(shares.unlink_remote_folder, link["server"], link["folder"])
            return None
        raise
    return _view(server, folder)


async def _place(url: str, token: str) -> str:
    """The first place on the server a shared folder may live: not a desktop."""
    rows = [p for p in await pool_client.list_compute(url, token) if not p.get("desktop")]
    if not rows:
        raise ShareRefused("NO_RUNNERS", "This server has no runners to share on yet.")
    rows.sort(key=lambda p: 0 if (p.get("free") or 0) > 0 else 1)
    return str(rows[0].get("id") or "")


async def share(
    kind: str,
    local_id: str,
    name: str,
    server_id: str,
    people: list[dict[str, str]],
    messages: Optional[list[dict[str, Any]]] = None,
    session_key: str = "",
) -> dict[str, Any]:
    """Share the folder or chat with ``people``, or change who an existing share names.

    ``messages`` is a shared chat's window, posted as its session's first entries, and
    ``session_key`` the session its turns run on (``effective_session_key``).
    """
    link = await _link(kind, local_id)
    if link is not None:
        server, token = await _reach(link["server"])
        folder = await folder_client.set_shares(server["url"], token, link["folder"], people)
        if kind != KIND_FOLDER and messages:
            # Whatever an earlier post did not deliver; posted turns are not sent again.
            await mirror.post_turns(local_id, session_key, name, [], messages)
        return _view(server, folder)
    server, token = await _reach(server_id)
    place = await _place(server["url"], token)
    folder = await folder_client.create_folder(
        server["url"], token, (name.strip() or "Shared")[:64], place, people, kind
    )
    remote = str(folder.get("id") or "")
    if kind == KIND_FOLDER:
        await asyncio.to_thread(shares.link_folder, local_id, server_id, remote)
    else:
        made = folder.get("session") or {}
        await asyncio.to_thread(
            shares.link_session, local_id, server_id, remote, str(made.get("id") or ""), own=True
        )
        if messages:
            await mirror.post_turns(local_id, session_key, name, [], messages)
    return _view(server, folder)


async def stop(kind: str, local_id: str) -> bool:
    """Stop sharing: delete the shared folder on the server and forget its links."""
    link = await _link(kind, local_id)
    if link is None:
        return False
    server, token = await _reach(link["server"])
    try:
        await folder_client.delete_folder(server["url"], token, link["folder"])
    except ServerRefused as exc:
        if exc.status != 404:
            raise
    await asyncio.to_thread(shares.unlink_remote_folder, link["server"], link["folder"])
    return True


async def catch_up(
    server_id: str, folder_id: str, session_id: str, slot_key: str
) -> list[dict[str, Any]]:
    """The rows another chat posted to a folder session, to show in the chat opening it."""
    server, token = await _reach(server_id)
    entries = await folder_client.list_all_entries(server["url"], token, folder_id, session_id)
    return mirror.catch_up_rows(entries, mirror.origin_of(slot_key), session_id)


async def suggest(server_id: str, query: str, limit: int = 8) -> list[dict[str, str]]:
    """People and groups on the server whose name, email or group holds ``query``.

    Each is a share row (``{type, id, name, email}``) the share call takes as is.
    """
    server, token = await _reach(server_id)
    found = await folder_client.directory(server["url"], token, query, limit)
    out: list[dict[str, str]] = []
    for row in found["members"]:
        member_id = str(row.get("id") or "")
        if member_id:
            name, email = str(row.get("name") or ""), str(row.get("email") or "")
            out.append({"type": "member", "id": member_id, "name": name, "email": email})
    for group in found["groups"]:
        out.append({"type": "group", "id": group, "name": group, "email": ""})
    return out[: max(1, limit) * 2]


__all__ = ["KINDS", "ShareRefused", "catch_up", "current", "share", "stop", "suggest"]
