"""The live stream into a workspace lease: one command, its stdin, stdout, stderr and exit.

A gateway chat placed on a Private Shared Crews runner pool keeps its workspace on
a runner, inside a ``workspace`` lease. The gateway reaches that workspace the way
it reaches a sprite: it runs commands there with stdin (install, start and stop
the guest worker) and holds a byte stream open to a guest worker
(``worker.py attach``). Both are one primitive, a **lease stream**: a command
started in the lease's folder with its stdio carried over WebSockets that the
server splices, so no port opens on the runner or the gateway.

1. The lease's owner opens :data:`OWNER_PATH` (member token as bearer) and sends
   one text frame, ``{"command": "..."}``.
2. The server queues :data:`ACTION` work for the lease's runner with a fresh
   channel id, and waits up to :data:`ATTACH_SECONDS` for the runner to open
   :data:`RUNNER_PATH` with its runner token (only the runner the lease is on).
3. The server answers the owner ``{"type": "ready"}`` and copies binary frames
   both ways until either side closes. A refusal is
   ``{"type": "error", "code": ..., "message": ...}`` and a close.

Binary frames carry one tag byte, then data: :data:`STDIN` and :data:`STDIN_EOF`
from the owner; :data:`STDOUT`, :data:`STDERR` and :data:`EXIT` (an ASCII exit
code; the last frame) from the runner. Both sides import this module: the server
(``private_crews.pools.streams``), the runner agent
(``private_crews.sandboxes.runner_agent``) and the gateway
(:mod:`.lease_stream`), so a path or tag cannot drift between them.
"""

from __future__ import annotations

from typing import Final

OWNER_PATH: Final[str] = "/api/v1/leases/{lease_id}/stream"
RUNNER_PATH: Final[str] = "/runner/v1/streams/{channel}"
#: The runner's work item that opens a stream.
ACTION: Final[str] = "lease_stream"

STDIN: Final[int] = 0
STDOUT: Final[int] = 1
STDERR: Final[int] = 2
EXIT: Final[int] = 3
STDIN_EOF: Final[int] = 4

#: How long the server waits for the runner to attach before it refuses the owner.
ATTACH_SECONDS: Final[float] = 30.0
#: The largest frame either side sends (the tag byte included).
MAX_FRAME_BYTES: Final[int] = 1 << 20
#: A command is at most this long, like a lease's one-shot command.
MAX_COMMAND_CHARS: Final[int] = 16384
#: How many streams one lease may hold open at once.
MAX_STREAMS_PER_LEASE: Final[int] = 64

#: Refusal codes in an ``error`` frame.
CODE_NOT_RUNNING: Final[str] = "lease_not_running"
CODE_NOT_WORKSPACE: Final[str] = "not_a_workspace"
CODE_RUNNER_ABSENT: Final[str] = "runner_did_not_attach"
CODE_BAD_REQUEST: Final[str] = "invalid_request"
CODE_TOO_MANY: Final[str] = "too_many_streams"


def frame(tag: int, data: bytes = b"") -> bytes:
    """One binary frame: ``tag`` then ``data``."""
    return bytes((tag,)) + data


__all__ = [
    "ACTION",
    "ATTACH_SECONDS",
    "CODE_BAD_REQUEST",
    "CODE_NOT_RUNNING",
    "CODE_NOT_WORKSPACE",
    "CODE_RUNNER_ABSENT",
    "CODE_TOO_MANY",
    "EXIT",
    "MAX_COMMAND_CHARS",
    "MAX_FRAME_BYTES",
    "MAX_STREAMS_PER_LEASE",
    "OWNER_PATH",
    "RUNNER_PATH",
    "STDERR",
    "STDIN",
    "STDIN_EOF",
    "STDOUT",
    "frame",
]
