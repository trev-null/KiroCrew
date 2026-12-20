"""The Crew-host API a Private Shared Crews server serves to the Crews it hosts.

A Crew the server launched holds its relay endpoint through these calls, never
through the Kiro control plane's service: the server speaks only its own names.
Both sides import this module: the server (``private_crews.crew_host_api``) and
the Crew's own client (:mod:`kiro_crew.private_servers.host_lease`), so a path or
an error code cannot drift between them.

Every call is ``POST`` with a JSON body and ``Authorization: Bearer <crew key>``
(``pck_...``), under :data:`PREFIX` on the server's public URL:

* :data:`LEASE_PATH` -- ``{instance_id, want_host_token}`` holds the Crew's lease
  for :data:`LEASE_SECONDS` and answers ``{endpoint_id, connect_url, crew_url,
  lease_expires_at, renew_in_seconds}``, plus ``host_token`` and
  ``host_token_expires_at`` when a new host token was minted.
* :data:`RELEASE_PATH` -- ``{instance_id}`` ends the lease at once; ``{}``.
* :data:`CREDENTIALS_PATH` -- ``{credentials: [...]}`` keeps the labels of the
  credentials the Crew holds, for the share warning; ``{}``.
* :data:`MEMBER_KEY_PATH` -- ``{member_id}`` answers ``{kiro_api_key}``, that
  member's own stored Kiro key, on a Crew that runs on each person; a refusal's
  code says why (``run_as.KEY_NOT_STORED`` and its siblings).

The host connection is a WebSocket at :data:`CONNECT_PATH` (the lease answer's
``connect_url``), with the host token as its bearer.

A refusal is the server's uniform error body, ``{"error": {"code", "message"},
"code"}``, with one of the codes below; :data:`CODE_LEASE_HELD` adds
``retry_after_seconds`` to ``error``.
"""

from __future__ import annotations

#: Where the Crew-host calls live on the server's public URL.
PREFIX = "/crew-host/v1"
LEASE_PATH = PREFIX + "/lease"
RELEASE_PATH = PREFIX + "/lease/release"
CREDENTIALS_PATH = PREFIX + "/credentials"
MEMBER_KEY_PATH = PREFIX + "/member-key"
#: The host connection's WebSocket.
CONNECT_PATH = PREFIX + "/connect"

#: How long one renewal holds the lease.
LEASE_SECONDS = 300

#: The bearer is missing, malformed, or names no Crew this server knows of.
CODE_UNAUTHENTICATED = "unauthenticated"
#: The Crew may not run now: stopped, deleted, its key revoked or its owner disabled.
CODE_NOT_GRANTED = "crew_not_granted"
#: Another instance holds the lease; ``retry_after_seconds`` says when it lapses.
CODE_LEASE_HELD = "lease_held"
CODE_INVALID = "invalid_request"
CODE_INTERNAL = "internal_error"
CODE_RATE_LIMITED = "rate_limited"

#: The member API's access token for one Crew a person can open (``/api/v1``).
ACCESS_TOKEN_PATH = "/api/v1/crews/{crew_id}/access-token"
