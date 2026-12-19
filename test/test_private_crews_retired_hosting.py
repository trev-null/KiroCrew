"""Kubernetes and E2B hosting were removed: what a server upgraded with such a
profile does, and how a Crew on one moves to a runner profile.

Spec: ``docs/system-specs/modules/private-crews.md`` section 4, Profiles.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from private_crews_helpers import (
    Browser,
    Clock,
    FakeHub,
    FakeOrchestrator,
    make_ctx,
    raw_config,
    running,
)

RETIRED = {"id": "k8s", "name": "Cluster", "backend": "kubernetes"}


def _sandboxes() -> dict[str, Any]:
    profiles = raw_config()["sandboxes"]["profiles"]
    return {"profiles": [*profiles, RETIRED]}


@pytest.mark.asyncio
async def test_a_crew_on_removed_hosting_is_flagged_and_moves_to_a_runner(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock(), sandboxes=_sandboxes())
    orchestrator = FakeOrchestrator(ctx)
    ctx.orchestrator = orchestrator  # type: ignore[assignment]
    async with running(ctx) as client:
        ctx.hub = FakeHub()  # type: ignore[assignment]
        ada = Browser(client)
        await ada.dev_login("ada@corp.example")

        _s, listed, _ = await ada.get("/api/v1/profiles")
        assert [p["id"] for p in listed["profiles"]] == ["std", "local"]

        status, body, _ = await ada.post("/api/v1/crews", {"name": "Old", "profile_id": "k8s"})
        assert status == 400 and body["error"]["code"] == "backend_removed"
        assert "Move this Crew to a runner profile" in body["error"]["message"]

        status, body, _ = await ada.post("/api/v1/crews", {"name": "Old"})
        crew = body["crew"]
        assert crew["profile_retired"] is False
        path = f"/api/v1/crews/{crew['id']}"
        status, body, _ = await ada.request("PATCH", path, json_body={"profile_id": "local"})
        assert status == 409 and body["error"]["code"] == "profile_in_use"

        # An upgrade finds it on removed hosting, failed, with a sandbox record.
        ctx.store.update_crew(
            crew["id"],
            profile_id="k8s",
            state="failed",
            state_detail="gone",
            sandbox={"backend": "kubernetes", "name": "kc-x"},
        )
        _s, body, _ = await ada.get(path)
        assert body["crew"]["profile_retired"] is True

        status, body, _ = await ada.request("PATCH", path, json_body={"profile_id": "k8s"})
        assert status == 200  # naming its own profile changes nothing
        status, body, _ = await ada.request("PATCH", path, json_body={"profile_id": "nope"})
        assert status == 400 and body["error"]["code"] == "invalid_profile"

        status, body, _ = await ada.request("PATCH", path, json_body={"profile_id": "local"})
        assert status == 200, body
        moved = body["crew"]
        assert moved["profile_id"] == "local" and moved["profile_retired"] is False
        assert moved["state"] == "stopped" and moved["state_detail"] == ""
    stored = ctx.store.crew(crew["id"])
    assert stored is not None and stored.sandbox == {} and stored.failures == 0
    move = [e for e in ctx.store.audit_entries() if e.action == "crew.move"]
    assert len(move) == 1 and move[0].detail == {"before": "k8s", "after": "local"}
