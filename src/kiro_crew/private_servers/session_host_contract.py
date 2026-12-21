"""The session channel: clients reach the agent a runner hosts for a lease.

A chat placed on a Private Shared Crews runner pool runs its agent on the runner,
so it keeps going while the person's computer is asleep or offline. The runner's
**session host** (``private_crews.sandboxes.session_host``) runs one harness per
session over ACP in the lease's folder and proxies that ACP to whichever clients
are attached. Clients come and go; the harness does not.

Two WebSockets, spliced by the server (``private_crews.pools.session_channel``):

* the runner's **host leg**, :data:`HOST_PATH`, runner token as bearer, opened
  when the runner starts a ``workspace`` lease and redialled while it holds it;
* each client's **client leg**, :data:`CLIENT_PATH`, the lease owner's member
  token as bearer. Several may be open at once.

Every frame is one JSON text message. The server stamps each client frame with
``"client"`` (an id it minted for that socket) and ``"member"`` (the signed-in
member's id) before passing it to the host, and hands each host frame to every
client, or to the one named in ``"to"``.

A lease holds several **sessions** (a chat and its subagents; a shared folder's
many conversations). Every ``acp`` frame names one in ``"session"``, a key the
client chooses (at most :data:`MAX_SESSION_KEY_CHARS` of ``[A-Za-z0-9._-]``); the
host runs one harness process per session, so two sessions of one lease may run
different harnesses.

Client to host:

* ``{"type": "hello", "since": <seq>}``: the first frame. ``since`` replays the
  numbered frames after it.
* ``{"type": "acp", "session": <key>, "harness": "<backend id>", "msg": <JSON-RPC>}``.
  ``harness`` is read when the session's harness is not running yet. A
  ``session/new`` may carry ``"join": true`` (:data:`FIELD_JOIN`): when the
  session already holds a conversation, the host answers with its id instead of
  starting another, so a shared folder's members all talk in one conversation. A
  ``session/prompt`` request also carries ``"mode"``: the sender's approval mode
  for that turn, which answers a harness's permission ask while no client of the
  sender is attached.

The server adds ``"env"`` (:data:`FIELD_ENV`) to the ``acp`` frames that start
harness work (:data:`ENV_METHODS`: ``initialize``, which may start the harness,
``session/new``, ``session/load``, ``session/prompt``) and to no other, so the credential crosses the wire as
rarely as it can: the sender's harness sign-in from their profile, as that
harness's environment. The host starts a session's harness with it and restarts the
harness (``session/load``) before a prompt whose ``env`` differs from the one it
runs on, so each turn runs on its sender's sign-in. The host keeps it in memory
only. A client never sends ``env``; the server drops one it finds.

Host to client:

* ``{"type": "acp", "session": <key>, "msg": ..., "seq": <n>}``: a harness
  notification or request, numbered and kept in the lease folder's history; or
  (with ``"to"`` and no ``seq``) the answer to that client's own request. A
  harness request (a permission ask) goes ``"to"`` the client whose prompt is
  running, else to every client of its sender, else the turn's ``mode`` answers.
* ``{"type": "state", "sessions": {<key>: {"harness", "running"}}, "clients": <n>}``.
* ``{"type": "error", "code": ..., "message": ...}``.

Server to client, before any host frame: ``{"type": "error", "code":
`` :data:`CODE_HOST_ABSENT` ``}`` when the runner's host leg is not connected.
"""

from __future__ import annotations

from typing import Final

HOST_PATH: Final[str] = "/runner/v1/leases/{lease_id}/host"
CLIENT_PATH: Final[str] = "/api/v1/leases/{lease_id}/session"

TYPE_HELLO: Final[str] = "hello"
TYPE_ACP: Final[str] = "acp"
TYPE_STATE: Final[str] = "state"
TYPE_ERROR: Final[str] = "error"

#: The field the server adds to an ``acp`` frame: the sender's harness environment.
FIELD_ENV: Final[str] = "env"
#: A ``session/new`` field: join the session's conversation when it already has one.
FIELD_JOIN: Final[str] = "join"
#: The ACP methods whose frames the server adds the sender's ``env`` to.
ENV_METHODS: Final[tuple[str, ...]] = (
    "initialize",
    "session/new",
    "session/load",
    "session/prompt",
)
#: The longest session key a frame may name.
MAX_SESSION_KEY_CHARS: Final[int] = 128

#: Approval modes a prompt may carry; anything else is ``ask``.
MODE_ASK: Final[str] = "ask"
MODE_TRUST: Final[str] = "trust"
MODES: Final[tuple[str, ...]] = (MODE_ASK, MODE_TRUST)

#: The largest frame either leg carries.
MAX_FRAME_BYTES: Final[int] = 4 << 20
#: How many clients one lease may have attached at once.
MAX_CLIENTS_PER_LEASE: Final[int] = 16

CODE_HOST_ABSENT: Final[str] = "host_not_connected"
CODE_BAD_FRAME: Final[str] = "invalid_frame"
CODE_HARNESS: Final[str] = "harness_unavailable"
CODE_TOO_MANY: Final[str] = "too_many_clients"
CODE_NOT_RUNNING: Final[str] = "lease_not_running"

__all__ = [
    "CLIENT_PATH",
    "CODE_BAD_FRAME",
    "CODE_HARNESS",
    "CODE_HOST_ABSENT",
    "CODE_NOT_RUNNING",
    "CODE_TOO_MANY",
    "HOST_PATH",
    "MAX_CLIENTS_PER_LEASE",
    "ENV_METHODS",
    "FIELD_ENV",
    "FIELD_JOIN",
    "MAX_FRAME_BYTES",
    "MAX_SESSION_KEY_CHARS",
    "MODES",
    "MODE_ASK",
    "MODE_TRUST",
    "TYPE_ACP",
    "TYPE_ERROR",
    "TYPE_HELLO",
    "TYPE_STATE",
]
