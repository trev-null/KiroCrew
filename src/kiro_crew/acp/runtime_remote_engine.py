"""A runtime whose engine runs on a server runner: its harness command is a pipe.

A chat placed on a connected Private Shared Crews server's runner pool runs its
harness on the runner (:mod:`kiro_crew.private_servers.runner_session`). Its
runtime here keeps everything around the harness -- the session, its frames, the
transcript, the dashboard -- and starts, in place of the harness binary, the
loopback pipe client that the runtime's :class:`RunnerSessionRelay` carries to
the runner. ``self._remote_engine`` is that relay, set before the spawn by the
start path (``providers.acp_runtime_start``); unset, the argv is the harness's own.

Instance fields read: ``_remote_engine``.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from kiro_crew.acp.session_handle import AcpRuntimeError

if TYPE_CHECKING:
    from kiro_crew.acp.runtime import AcpRuntime


def set_remote_engine(runtime: Any, relay: Any) -> None:
    """Run ``runtime``'s harness through ``relay`` from its next spawn on."""
    runtime._remote_engine = relay


async def remote_engine_argv(
    self: "AcpRuntime", argv: list[str], private_dir: Path | None
) -> list[str]:
    """The argv to start: the pipe client when the engine is remote, else ``argv``.

    ``private_dir`` is this process's private-state directory, the one the spawn
    mounts for it alone, where the relay token is written.
    """
    relay = getattr(self, "_remote_engine", None)
    if relay is None:
        return argv
    if private_dir is None:
        raise AcpRuntimeError(
            "a chat on a server runner needs a private folder for its relay key, and "
            "none could be made; check that Kiro Crew's data folder is writable"
        )
    await asyncio.to_thread(relay.write_token, private_dir)
    return list(relay.client_argv(sys.executable))


__all__ = ["remote_engine_argv", "set_remote_engine"]
