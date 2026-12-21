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

The same frames carry ``"secrets"`` (:data:`FIELD_SECRETS`): the secrets the sender
keeps on the server for their chats, each ``{"id", "kind", "fields"}``
(``private_crews.secret_kinds``). The host puts them in place before it starts the
harness and takes back what an earlier frame had that this one has not. The list
is empty on a lease someone else can run agents on too, and a client's own
``secrets`` is dropped as its ``env`` is.

Host to client:

* ``{"type": "acp", "session": <key>, "msg": ..., "seq": <n>}``: a harness
  notification or request, numbered and kept in the lease folder's history; or
  (with ``"to"`` and no ``seq``) the answer to that client's own request. A
  harness request (a permission ask) goes ``"to"`` the client whose prompt is
  running, else to every client of its sender, else the turn's ``mode`` answers.
* ``{"type": "state", "sessions": {<key>: {"harness", "running"}}, "clients": <n>}``.
* ``{"type": "error", "code": ..., "message": ...}``.

**Tool servers** (``mcp`` frames, :data:`TYPE_MCP`). The agent's MCP servers
(Kiro Crew's own: threads, subagents, the board, memory, artifacts; and the
person's connectors) are programs on the person's computer, so they run there,
under the chat's own sandbox, and their stdio is carried over the channel. A
client's ``session/new`` and ``session/load`` name each such server as a
placeholder entry (:data:`TUNNEL_COMMAND`, its one argument the server's id);
the host swaps each for a bridge the harness starts on the runner, and the
bridge's lines travel as ``mcp`` frames:

* host to client: ``{"type": "mcp", "session", "channel", "op": "open",
  "server": <id>, "name": <name>}``, then ``"op": "data", "line": <JSON-RPC
  text>``, and ``"op": "close"``. A channel opens on the client whose turn is
  running (else the sender's other clients, else the client that last spoke
  for the session), so a tool call acts as the person whose turn it is.
* client to host: ``"op": "data"`` and ``"op": "close"`` for a channel the host
  opened to that client; any other channel's frame is dropped.

Server to host: ``{"type": "left", "client": <id>}`` (:data:`TYPE_LEFT`) when a
client leg closes, so the host stops routing to it and fails the tool calls
it held.

Server to client, before any host frame: ``{"type": "error", "code":
`` :data:`CODE_HOST_ABSENT` ``}`` when the runner's host leg is not connected.

Server to client, when the member may no longer open the lease (a shared folder
or chat they were removed from): ``{"type": "error", "code":
`` :data:`CODE_NOT_SHARED` ``}``, sent when the share ends and again for each
frame they send after. The leg stays open and carries no host frame until they
may open the lease again.
"""

from __future__ import annotations

from typing import Final

HOST_PATH: Final[str] = "/runner/v1/leases/{lease_id}/host"
CLIENT_PATH: Final[str] = "/api/v1/leases/{lease_id}/session"

TYPE_HELLO: Final[str] = "hello"
TYPE_ACP: Final[str] = "acp"
TYPE_STATE: Final[str] = "state"
TYPE_ERROR: Final[str] = "error"
TYPE_MCP: Final[str] = "mcp"
TYPE_LEFT: Final[str] = "left"

#: ``mcp`` frame operations.
MCP_OPEN: Final[str] = "open"
MCP_DATA: Final[str] = "data"
MCP_CLOSE: Final[str] = "close"
#: The ``command`` of a client's placeholder ``mcpServers`` entry: a server the
#: client runs on its own computer, which the host replaces with a bridge to it.
TUNNEL_COMMAND: Final[str] = "kirocrew-session-mcp"
#: The JSON-RPC method the gateway's pipe client and its relay carry ``mcp``
#: frames under, on the loopback pipe between them (never on the channel).
PIPE_MCP_METHOD: Final[str] = "_kirocrew/mcp"

#: The field the server adds to an ``acp`` frame: the sender's harness environment.
FIELD_ENV: Final[str] = "env"
#: The field the server adds beside ``env``: the secrets the sender's chat starts with.
FIELD_SECRETS: Final[str] = "secrets"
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
#: What the server may add to a client's frame (its stamps, ``env`` and ``secrets``)
#: on its way to the host.
MAX_ADDED_BYTES: Final[int] = 2 << 20
#: How many clients one lease may have attached at once.
MAX_CLIENTS_PER_LEASE: Final[int] = 16

CODE_HOST_ABSENT: Final[str] = "host_not_connected"
CODE_BAD_FRAME: Final[str] = "invalid_frame"
CODE_HARNESS: Final[str] = "harness_unavailable"
CODE_TOO_MANY: Final[str] = "too_many_clients"
CODE_NOT_RUNNING: Final[str] = "lease_not_running"
CODE_NOT_SHARED: Final[str] = "not_shared"
#: What the person reads for :data:`CODE_NOT_SHARED`.
NOT_SHARED_MESSAGE: Final[str] = "This chat is no longer shared with you."

__all__ = [
    "CLIENT_PATH",
    "CODE_BAD_FRAME",
    "CODE_HARNESS",
    "CODE_HOST_ABSENT",
    "CODE_NOT_RUNNING",
    "CODE_NOT_SHARED",
    "CODE_TOO_MANY",
    "HOST_PATH",
    "MAX_CLIENTS_PER_LEASE",
    "ENV_METHODS",
    "FIELD_ENV",
    "FIELD_JOIN",
    "FIELD_SECRETS",
    "MAX_ADDED_BYTES",
    "MAX_FRAME_BYTES",
    "MAX_SESSION_KEY_CHARS",
    "MODES",
    "MODE_ASK",
    "MODE_TRUST",
    "MCP_CLOSE",
    "MCP_DATA",
    "MCP_OPEN",
    "NOT_SHARED_MESSAGE",
    "PIPE_MCP_METHOD",
    "TUNNEL_COMMAND",
    "TYPE_ACP",
    "TYPE_ERROR",
    "TYPE_HELLO",
    "TYPE_LEFT",
    "TYPE_MCP",
    "TYPE_STATE",
]
