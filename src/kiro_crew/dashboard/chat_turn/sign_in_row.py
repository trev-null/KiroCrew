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
* ``server`` and ``serverName``: set when the chat runs on a connected Private
  Shared Crews server's runner (a pool or a shared folder). There the harness runs
  on the sign-in this computer shared with that server
  (``private_servers.harness_profile``), if any, so the fix is to sign in here and
  share it with the server, whatever the harness: the row takes the
  ``sign_in_required`` kind, never the Kiro sign-in card or kiro-cli's commands,
  which would fix this computer's own sign-in and not the server's. Its prose
  says so in place of a remedy that names a terminal on this machine.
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


def runner_server(session_key: str) -> Optional[tuple[str, str]]:
    """``(server id, server name)`` when *session_key* runs on a connected server's runner.

    Read from the chat's recorded environment choice: a server pool's or a shared
    folder's choice id names its server. ``None`` for a chat on this machine or on
    any other environment, and when the choice cannot be read.
    """
    from kiro_crew.private_servers import folder_choices, pool_choices, store
    from kiro_crew.session_environment import _choices

    try:
        resolved = _choices().resolve_choice(session_key)
    except Exception:  # noqa: BLE001 - an unreadable choice keeps the plain row
        _sign_in_log.debug("Reading %s's environment failed", session_key, exc_info=True)
        return None
    if resolved is None:
        return None
    choice = resolved[0]
    parsed = pool_choices.parse_choice_id(choice) or folder_choices.parse_choice_id(choice)
    if parsed is None:
        return None
    server_id = parsed[0]
    try:
        row = store.server(server_id)
    except Exception:  # noqa: BLE001 - the id alone still lets the card share again
        row = None
    name = str(row.get("name") or "") if row else ""
    return server_id, name or server_id


def runner_signed_out_text(harness_label: str, server_name: str) -> str:
    """The row's prose for a harness that ran signed out on a server's runner.

    True whether the sign-in shared with the server stopped working or none ever was:
    the harness reports both the same way.
    """
    return (
        f"{harness_label} is signed out on {server_name}: it has no working sign-in "
        f"from you there. Sign in on this computer, share the sign-in with "
        f"{server_name}, then resume."
    )


def sign_in_row(
    session_key: str, text: str, meta: Optional[dict[str, Any]]
) -> tuple[str, Optional[dict[str, Any]]]:
    """``(text, meta)`` for an error row, with the sign-in context added to a sign-in row.

    A row of any other kind is returned as it is. Blocking (it reads config and the
    environment choices), so an async caller runs it off the loop.
    """
    if not isinstance(meta, dict) or meta.get("kind") not in SIGN_IN_KINDS:
        return text, meta
    from kiro_crew.agent_sdk.host_auth import terminal_sign_in_command
    from kiro_crew.crewmate_harness import harness_label

    out: dict[str, Any] = dict(meta)
    harness = chat_harness(session_key)
    if harness:
        out["harness"] = harness
    server = runner_server(session_key)
    if server is not None:
        server_id, server_name = server
        # The server's sign-in, not this computer's: no Kiro card, no kiro-cli
        # commands, and no notice token that words a local remedy.
        out = {"kind": SIGN_IN_REQUIRED_KIND, "server": server_id, "serverName": server_name}
        if harness:
            out["harness"] = harness
        label = harness_label(harness) if harness else "The coding agent"
        return runner_signed_out_text(label, server_name), out
    command = terminal_sign_in_command(harness) if harness else ""
    if command:
        out["signInCommand"] = command
    return text, out


__all__ = [
    "SIGN_IN_KINDS",
    "chat_harness",
    "runner_server",
    "runner_signed_out_text",
    "sign_in_row",
]
