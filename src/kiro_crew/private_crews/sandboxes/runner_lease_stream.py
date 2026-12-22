"""A pool runner's half of a lease stream: run one command with its stdio on a WebSocket.

The server queues ``lease_stream`` work naming a channel and a command
(:mod:`kiro_crew.private_servers.lease_stream_contract`). The runner opens the
channel's WebSocket with its own token, starts the command in the lease
(:class:`.runner_lease_shell.LeaseShell`), and copies: stdin frames to the
process, its stdout and stderr out as frames, then its exit code. The stream ends
when the command exits or the socket closes; a closed socket stops the command's
process tree.
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import Any, Optional

import aiohttp

from kiro_crew import platform_compat
from kiro_crew.private_crews.sandboxes.base import SandboxError
from kiro_crew.private_crews.sandboxes.runner_lease_shell import LeaseShell
from kiro_crew.private_servers import lease_stream_contract as contract

_CHUNK = 64 * 1024


async def run_stream(
    http: aiohttp.ClientSession,
    url: str,
    token: str,
    shell: LeaseShell,
    command: str,
) -> Optional[int]:
    """Serve one stream at ``url``; the command's exit code, None when it was stopped."""
    async with http.ws_connect(
        url,
        headers={"Authorization": f"Bearer {token}"},
        max_msg_size=contract.MAX_FRAME_BYTES + 1024,
        heartbeat=25.0,
    ) as ws:
        try:
            proc = await shell.start(["/bin/sh", "-c", command])
        except (SandboxError, OSError) as exc:
            await ws.send_bytes(contract.frame(contract.STDERR, str(exc).encode()[:2000] + b"\n"))
            await ws.send_bytes(contract.frame(contract.EXIT, b"127"))
            return 127
        assert proc.stdin and proc.stdout and proc.stderr

        async def feed() -> None:
            assert proc.stdin is not None
            async for msg in ws:
                if msg.type != aiohttp.WSMsgType.BINARY or not msg.data:
                    if msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.ERROR):
                        break
                    continue
                if msg.data[0] == contract.STDIN_EOF:
                    break
                if msg.data[0] == contract.STDIN:
                    proc.stdin.write(msg.data[1:])
                    with contextlib.suppress(ConnectionError):
                        await proc.stdin.drain()
            with contextlib.suppress(Exception):
                proc.stdin.close()

        async def pump(stream: asyncio.StreamReader, tag: int) -> None:
            while chunk := await stream.read(_CHUNK):
                await ws.send_bytes(contract.frame(tag, chunk))

        feeder = asyncio.ensure_future(feed())
        pumps = asyncio.gather(
            pump(proc.stdout, contract.STDOUT), pump(proc.stderr, contract.STDERR)
        )
        try:
            await pumps
            code = await proc.wait()
            await ws.send_bytes(contract.frame(contract.EXIT, str(code).encode("ascii")))
            return code
        finally:
            feeder.cancel()
            pumps.cancel()
            await asyncio.gather(feeder, pumps, return_exceptions=True)
            if proc.returncode is None:
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(platform_compat.kill_process_tree, proc.pid)
                await platform_compat.kill_and_reap(proc)


def stream_url(server: str, channel: str) -> str:
    """The channel's WebSocket URL on ``server`` (an ``http(s)://`` origin)."""
    return "ws" + server[4:] + contract.RUNNER_PATH.format(channel=channel)


async def serve_work(
    http: aiohttp.ClientSession,
    server: str,
    token: str,
    work_id: int,
    item: dict[str, Any],
    payload: dict[str, Any],
    shell_for: Any,
) -> dict[str, Any]:
    """Do one ``lease_stream`` item; the result the server is told."""
    lease_id = str(payload.get("lease_id", ""))
    channel = payload.get("channel")
    command = payload.get("command")
    if (
        lease_id != item.get("lease_id")
        or not isinstance(channel, str)
        or not isinstance(command, str)
    ):
        return {"id": work_id, "ok": False, "detail": "the work names another lease"}
    if not channel.isalnum() or len(channel) > 64:
        return {"id": work_id, "ok": False, "detail": "the stream's channel is malformed"}
    try:
        code = await run_stream(
            http, stream_url(server, channel), token, shell_for(lease_id), command
        )
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as exc:
        return {"id": work_id, "ok": False, "detail": f"the stream failed: {type(exc).__name__}"}
    return {"id": work_id, "ok": True, "detail": f"exit {code}"}


__all__ = ["run_stream", "serve_work", "stream_url"]
