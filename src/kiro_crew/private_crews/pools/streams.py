"""Lease streams, server side: splice a lease owner's WebSocket to the runner's.

The protocol is :mod:`kiro_crew.private_servers.lease_stream_contract`. The owner
(a gateway, signed in with the person's member token) opens
``GET /api/v1/leases/{id}/stream`` on a ``workspace`` lease it owns and names one
command. The server queues ``lease_stream`` work for the lease's runner with a
fresh channel id; the runner opens ``GET /runner/v1/streams/{channel}`` with its
own runner token, and only the runner the lease is placed on is taken. Then
binary frames are copied both ways, each direction holding only its own tags,
until either side closes.

Pairing is in memory, like the relay's host connections: one server process
serves a database (private-crews.md, "One node per database"). A held lease is
resumed on its runner when a stream opens, and a lease with an open stream counts
as active, so the idle sweep does not hold it under a running chat.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
from dataclasses import dataclass, field
from typing import Any, Optional

from aiohttp import WSMsgType, web

from kiro_crew.private_crews import ids
from kiro_crew.private_crews.api_common import (
    ApiError,
    ctx_of,
    error_response,
    member_of,
    not_found,
)
from kiro_crew.private_crews.context import ServerContext
from kiro_crew.private_crews.pools.lease_access import opens
from kiro_crew.private_crews.pools.store_pools import (
    LEASE_ACTIVE,
    LEASE_HELD,
    LEASE_WORKSPACE,
    RunnerLease,
)
from kiro_crew.private_crews.store import Runner
from kiro_crew.private_servers import lease_stream_contract as contract
from kiro_crew.private_servers.lease_secret_contract import (
    CODE_SECRET_REQUIRED,
    SECRET_REQUIRED_MESSAGE,
)

logger = logging.getLogger(__name__)

#: How long the owner has to send its command after the upgrade.
COMMAND_SECONDS = 10.0
#: While a stream is open, the lease's last activity is refreshed this often.
TOUCH_SECONDS = 60.0
_OWNER_TAGS = frozenset({contract.STDIN, contract.STDIN_EOF})
_RUNNER_TAGS = frozenset({contract.STDOUT, contract.STDERR, contract.EXIT})
_WS_LIMIT = contract.MAX_FRAME_BYTES + 1024
_CHANNEL_CHARS = 32


@dataclass
class _Pending:
    lease_id: str
    runner_id: str
    attached: "asyncio.Future[web.WebSocketResponse]"
    done: asyncio.Event = field(default_factory=asyncio.Event)


class LeaseStreams:
    """The channels waiting for, or spliced to, a runner, and each lease's open count."""

    def __init__(self, ctx: ServerContext, leases: Any) -> None:
        self.ctx = ctx
        self.leases = leases
        self._channels: dict[str, _Pending] = {}
        self._open: dict[str, int] = {}

    # -- the owner's side -----------------------------------------------------------------
    async def owner(self, request: web.Request) -> web.StreamResponse:
        ctx = ctx_of(request)
        member = member_of(request)
        lease_id = request.match_info["lease_id"]
        store = ctx.store
        lease: Optional[RunnerLease] = (
            await store.call(store.runner_lease, lease_id)
            if ids.LEASE_ID_RE.fullmatch(lease_id)
            else None
        )
        # Only the owner: an administrator sees a lease but never types into it.
        if lease is None or lease.owner_id != member.id:
            raise not_found("lease")
        allowed = opens(lease, request)
        if lease.kind != LEASE_WORKSPACE:
            raise ApiError(
                409, contract.CODE_NOT_WORKSPACE, "Only a workspace lease takes a stream."
            )
        ws = web.WebSocketResponse(autoping=True, heartbeat=25.0, max_msg_size=_WS_LIMIT)
        if not ws.can_prepare(request).ok:
            raise ApiError(426, "upgrade_required", "Open this path as a WebSocket.")
        await ws.prepare(request)
        try:
            if not allowed:
                await _refuse(ws, CODE_SECRET_REQUIRED, SECRET_REQUIRED_MESSAGE)
                return ws
            command = await self._command(ws)
            if command is None:
                return ws
            lease = await self._running(lease, member)
            if lease is None:
                await _refuse(
                    ws,
                    contract.CODE_NOT_RUNNING,
                    "The lease is not on a runner; wait until it is active.",
                )
                return ws
            if self._open.get(lease.id, 0) >= contract.MAX_STREAMS_PER_LEASE:
                await _refuse(ws, contract.CODE_TOO_MANY, "This lease has too many open streams.")
                return ws
            await self._splice(ws, lease, member, command)
        finally:
            if not ws.closed:
                await ws.close()
        return ws

    async def _command(self, ws: web.WebSocketResponse) -> Optional[str]:
        try:
            msg = await ws.receive(timeout=COMMAND_SECONDS)
        except asyncio.TimeoutError:
            await _refuse(ws, contract.CODE_BAD_REQUEST, "Send the command first.")
            return None
        command: Any = None
        if msg.type == WSMsgType.TEXT:
            with contextlib.suppress(ValueError, AttributeError, RecursionError):
                command = json.loads(msg.data).get("command")
        if (
            not isinstance(command, str)
            or not command.strip()
            or len(command) > contract.MAX_COMMAND_CHARS
        ):
            await _refuse(
                ws,
                contract.CODE_BAD_REQUEST,
                f'The first frame is {{"command": ...}}, 1 to {contract.MAX_COMMAND_CHARS} characters.',
            )
            return None
        return command

    async def _running(self, lease: RunnerLease, member: Any) -> Optional[RunnerLease]:
        """The lease on its runner: a held one is taken back first."""
        if lease.state == LEASE_HELD:
            try:
                lease = await self.leases.resume(lease, member)
            except Exception:  # noqa: BLE001 -- a lease that cannot resume is not running
                logger.info("lease %s: resume for a stream failed", lease.id, exc_info=True)
                return None
        if lease.state != LEASE_ACTIVE or not lease.runner_id:
            return None
        return lease

    async def _splice(
        self, ws: web.WebSocketResponse, lease: RunnerLease, member: Any, command: str
    ) -> None:
        loop = asyncio.get_running_loop()
        channel = secrets.token_hex(_CHANNEL_CHARS // 2)
        pending = _Pending(lease.id, lease.runner_id, loop.create_future())
        self._channels[channel] = pending
        self._open[lease.id] = self._open.get(lease.id, 0) + 1
        store = self.ctx.store
        try:
            await store.call(
                store.enqueue_work,
                lease.runner_id,
                lease.id,
                contract.ACTION,
                {"lease_id": lease.id, "channel": channel, "command": command},
                supersede=False,
            )
            self.leases.queue.notify(lease.runner_id)
            await store.call(
                self.ctx.audit, member, "lease.stream", lease.id, command=command[:200]
            )
            try:
                runner_ws = await asyncio.wait_for(
                    asyncio.shield(pending.attached), contract.ATTACH_SECONDS
                )
            except asyncio.TimeoutError:
                await _refuse(
                    ws,
                    contract.CODE_RUNNER_ABSENT,
                    "The runner did not pick up the stream; try again.",
                )
                return
            await ws.send_str(json.dumps({"type": "ready"}))
            await _pipe_both(ws, runner_ws, self._touch(lease))
        finally:
            self._channels.pop(channel, None)
            pending.done.set()
            if not pending.attached.done():
                pending.attached.cancel()
            left = self._open.get(lease.id, 1) - 1
            if left > 0:
                self._open[lease.id] = left
            else:
                self._open.pop(lease.id, None)

    async def _touch(self, lease: RunnerLease) -> None:
        while True:
            await asyncio.sleep(TOUCH_SECONDS)
            with contextlib.suppress(Exception):
                await self.leases.touch(lease)

    # -- the runner's side ----------------------------------------------------------------
    async def runner(self, request: web.Request) -> web.StreamResponse:
        scheme, _, token = request.headers.get("Authorization", "").partition(" ")
        store = self.ctx.store
        found: Optional[Runner] = None
        if scheme.lower() == "bearer" and token.strip():
            found = await store.call(store.runner_for_token, token.strip())
        if found is None:
            return _plain(401, "unauthorized", "a valid runner token is required")
        pending = self._channels.get(request.match_info["channel"])
        if pending is None or pending.runner_id != found.id or pending.attached.done():
            return _plain(404, "not_found", "No such stream for this runner.")
        ws = web.WebSocketResponse(autoping=True, heartbeat=25.0, max_msg_size=_WS_LIMIT)
        if not ws.can_prepare(request).ok:
            return _plain(426, "upgrade_required", "Open this path as a WebSocket.")
        await ws.prepare(request)
        pending.attached.set_result(ws)
        # The owner's handler copies the frames; this one only keeps the socket open.
        await pending.done.wait()
        if not ws.closed:
            await ws.close()
        return ws

    def install(self, app: web.Application) -> None:
        app.router.add_get(contract.RUNNER_PATH, self.runner)


async def _pipe(
    source: web.WebSocketResponse, sink: web.WebSocketResponse, tags: frozenset[int]
) -> None:
    """Copy ``source``'s binary frames carrying one of ``tags`` to ``sink``; end on close."""
    async for msg in source:
        if msg.type != WSMsgType.BINARY:
            if msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                return
            continue
        data = msg.data
        if not data or data[0] not in tags:
            continue
        await sink.send_bytes(data)
        if data[0] == contract.EXIT:
            return


async def _pipe_both(
    owner: web.WebSocketResponse, runner: web.WebSocketResponse, touch: Any
) -> None:
    tasks = [
        asyncio.ensure_future(_pipe(owner, runner, _OWNER_TAGS)),
        asyncio.ensure_future(_pipe(runner, owner, _RUNNER_TAGS)),
        asyncio.ensure_future(touch),
    ]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for ws in (owner, runner):
            if not ws.closed:
                with contextlib.suppress(Exception):
                    await ws.close()


async def _refuse(ws: web.WebSocketResponse, code: str, message: str) -> None:
    with contextlib.suppress(Exception):
        await ws.send_str(json.dumps({"type": "error", "code": code, "message": message}))
        await ws.close()


def _plain(status: int, code: str, message: str) -> web.Response:
    return error_response(status, code, message)


async def owner_stream(request: web.Request) -> web.StreamResponse:
    """The ``GET /leases/{id}/stream`` route: the server's :class:`LeaseStreams`."""
    from kiro_crew.private_crews.pools.api import leases_of

    service = leases_of(ctx_of(request))
    streams = getattr(service, "streams", None)
    if not isinstance(streams, LeaseStreams):
        raise ApiError(503, "unavailable", "Runner pools are not running on this server.")
    return await streams.owner(request)


__all__ = ["COMMAND_SECONDS", "LeaseStreams", "TOUCH_SECONDS", "owner_stream"]
