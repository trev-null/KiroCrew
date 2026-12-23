"""The rules of a Kiro agent that runs on a runner, from one Kiro Crew to another.

A Kiro engine asks before a call, and part of what the answer rests on is known to the
Kiro Crew that opened the session alone: the agent file's shell and write allowlists and
its denies. The computer the chat is on reads them off its session (:func:`agent_rules`)
and the chat's own Kiro Crew on the runner decides by them (:func:`follow_rules`,
``acp.remote_engine.joined_rules``).
"""

from __future__ import annotations

from typing import Any


def agent_rules(provider: object) -> dict[str, Any] | None:
    """What *provider*'s session holds its agents to; ``None`` when it registered none.

    Each agent's id, permission rules and gate-only records. Not its prompt, nor its
    servers with their keys.
    """
    # circular import: the ACP layer imports this package as it loads.
    from kiro_crew.acp.kas_parent_limits import CREW_PARENT_LIMITS_KEY
    from kiro_crew.acp.kas_permissions import CREW_ONLY_ENTRY_KEYS
    from kiro_crew.acp.kas_settings_mcp import CREW_SETTINGS_MCP_KEY

    kept = (CREW_ONLY_ENTRY_KEYS - {CREW_SETTINGS_MCP_KEY}) | {
        "id",
        "permissions",
        CREW_PARENT_LIMITS_KEY,
    }
    registered = getattr(provider, "kas_registered_agents", None)
    agent = getattr(provider, "kas_projected_agent", "")
    if not isinstance(registered, list) or not agent:
        return None
    agents = [{k: v for k, v in entry.items() if k in kept} for entry in registered]
    # An agent the engine brought itself has rules nobody here knows.
    return {"agent": agent, "agents": agents} if any(a.get("id") == agent for a in agents) else None


def follow_rules(provider: object) -> None:
    """Have *provider*'s joined session decide by the rules its engine names now."""
    from kiro_crew.acp.remote_engine import joined_rules

    handle = getattr(getattr(provider, "_client", None), "_handle", None)
    runtime = getattr(handle, "_runtime", None)
    if runtime is not None and joined_rules(runtime) is not None:
        runtime._harness.record_session_projection(handle, None, "")


__all__ = ["agent_rules", "follow_rules"]
