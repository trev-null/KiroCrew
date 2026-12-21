"""The harness sign-ins a Private Shared Crews server keeps for this person.

A chat placed on a server's runner pool runs its agent on the runner, signed in
with the sign-in the person keeps on that server for the chat's harness
(``private_crews.harness_profiles``). The person sets it up from this computer,
when they connect the server or later from Settings: these are the calls this
gateway makes for that, with the same transport and refusals as :mod:`.client`,
plus what this computer could send for a harness (a vault secret of the
variable's name, else the gateway's environment).

No value is ever logged or answered back; :func:`read_profile` returns names and
hints only, as the server does.
"""

from __future__ import annotations

import os
from typing import Any, Optional
from urllib.parse import quote

from kiro_crew.private_servers.client import (
    API_PREFIX,
    SERVER_ERROR,
    ServerRefused,
    _refused,
    _request,
)

PATH = API_PREFIX + "/me/harness-profile"


def _profile_path(harness: str) -> str:
    return PATH + "/" + quote(harness, safe="")


async def read_profile(url: str, token: str) -> dict[str, Any]:
    """``GET /api/v1/me/harness-profile``: ``{"harnesses": [...], "suggested": {h: [names]}}``."""
    status, payload = await _request("GET", url + PATH, token=token)
    if status != 200 or not isinstance(payload, dict):
        raise _refused(status, payload, "harness profile")
    rows = payload.get("harnesses")
    suggested = payload.get("suggested")
    return {
        "harnesses": [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else [],
        "suggested": (
            {
                str(h): [str(n) for n in names if isinstance(n, str)]
                for h, names in suggested.items()
                if isinstance(names, list)
            }
            if isinstance(suggested, dict)
            else {}
        ),
    }


async def set_profile(url: str, token: str, harness: str, env: dict[str, str]) -> dict[str, Any]:
    """``PUT /api/v1/me/harness-profile/{harness}``: the stored row, names and hints only."""
    status, payload = await _request(
        "PUT", url + _profile_path(harness), token=token, body={"env": env}
    )
    stored = payload.get("harness") if isinstance(payload, dict) else None
    if status != 200 or not isinstance(stored, dict):
        if status == 200:
            raise ServerRefused(SERVER_ERROR, "the profile answer has no harness", status=status)
        raise _refused_with_message(status, payload)
    return stored


async def remove_profile(url: str, token: str, harness: str) -> bool:
    """``DELETE /api/v1/me/harness-profile/{harness}``: whether the server held one."""
    status, payload = await _request("DELETE", url + _profile_path(harness), token=token)
    if status != 200:
        raise _refused(status, payload, "harness profile")
    return bool(payload.get("removed")) if isinstance(payload, dict) else False


def _refused_with_message(status: int, payload: Any) -> ServerRefused:
    """The server's own sentence for a value it refused (a bad name, too long)."""
    refused = _refused(status, payload, "harness profile")
    error = payload.get("error") if isinstance(payload, dict) else None
    message = error if isinstance(error, str) else None
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        message = error["message"]
    if 400 <= status < 500 and refused.status != 401 and message:
        refused.args = (message[:500],)
    return refused


def local_value(name: str) -> Optional[str]:
    """This computer's value for ``name``: a vault secret of that name, else the environment."""
    from kiro_crew.config.paths import config_dir
    from kiro_crew.secrets.vault import SecretVault

    try:
        found = SecretVault(config_dir()).get(name)
    except Exception:  # noqa: BLE001 -- an unreadable vault offers nothing
        found = None
    if found is not None:
        value = found.reveal()
        if value:
            return value
    return os.environ.get(name) or None


def local_names(suggested: dict[str, list[str]]) -> dict[str, list[str]]:
    """For each harness, the variables this computer has a value for."""
    return {
        harness: [n for n in names if local_value(n) is not None]
        for harness, names in suggested.items()
    }


def local_env(names: list[str]) -> dict[str, str]:
    """The values this computer has for ``names``."""
    out: dict[str, str] = {}
    for name in names:
        value = local_value(name)
        if value is not None:
            out[name] = value
    return out


__all__ = [
    "PATH",
    "local_env",
    "local_names",
    "local_value",
    "read_profile",
    "remove_profile",
    "set_profile",
]
