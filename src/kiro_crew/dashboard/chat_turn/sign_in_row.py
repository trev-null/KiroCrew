"""What a signed-out chat's error row carries so its card can sign the harness in again.

A turn that ends because the harness is signed out (its token expired or was
revoked, or it was never signed in) gets a row of one of the sign-in kinds
(:func:`.recovery._terminal_error_meta`). This adds what the card needs to offer
the sign-in inline, read from the chat rather than from the error:

* ``harness``: the stored id of the harness the chat runs on (``claude``,
  ``codex``, ...).
* ``signInCommand``: the terminal command that signs that harness in on this
  machine, when it declares one
  (:attr:`~kiro_crew.agent_sdk.host_auth.AgentAuthDeclaration.terminal_sign_in`).
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from kiro_crew.dashboard.chat_utils_injected_rows import (
    AUTH_REQUIRED_KIND,
    KIRO_CLI_SIGN_IN_KIND,
    SIGN_IN_REQUIRED_KIND,
)

_sign_in_log = logging.getLogger(__name__)

#: Every row kind that says the harness is signed out.
SIGN_IN_KINDS = (AUTH_REQUIRED_KIND, KIRO_CLI_SIGN_IN_KIND, SIGN_IN_REQUIRED_KIND)


def chat_harness(session_key: str) -> Optional[str]:
    """The stored id of the harness *session_key* runs on, or ``None`` when unreadable.

    Asked of the one selection gate, as the slash-command reader asks it: the
    session's own pick, else its Bot's pin, else the member route or the default.
    """
    from kiro_crew.acp_backends import backend_to_stored
    from kiro_crew.config.loader import KiroCrewConfig
    from kiro_crew.crewmate_harness import crewmate_backend_pin
    from kiro_crew.members import select_provider_backend, session_backend_pick

    try:
        cfg = KiroCrewConfig.load()
        pick = session_backend_pick(session_key)
        backend = select_provider_backend(
            session_key,
            cfg.agent.member_acp_backend,
            cfg.agent.acp_backend,
            backend_override=pick,
            crew_backend=crewmate_backend_pin(cfg, session_key) if pick is None else None,
            required_pick=None,
        )
    except Exception:  # noqa: BLE001 - the row must still be written
        _sign_in_log.debug("Reading %s's harness failed", session_key, exc_info=True)
        return None
    return backend_to_stored(backend)


def sign_in_row(session_key: str, meta: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """An error row's *meta*, with the sign-in context added when it is a sign-in row.

    Any other row's is returned as it is. Blocking (it reads config), so an async caller
    runs it off the loop.
    """
    if not isinstance(meta, dict) or meta.get("kind") not in SIGN_IN_KINDS:
        return meta
    from kiro_crew.agent_sdk.host_auth import terminal_sign_in_command

    out = dict(meta)
    harness = chat_harness(session_key)
    if harness:
        out["harness"] = harness
        command = terminal_sign_in_command(harness)
        if command:
            out["signInCommand"] = command
    return out


__all__ = ["SIGN_IN_KINDS", "chat_harness", "sign_in_row"]
