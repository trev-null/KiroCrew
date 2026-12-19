"""Shared folders: a Crew that works in one named folder, shared like any Crew."""

from __future__ import annotations

from pathlib import Path

import pytest
from private_crews_helpers import (
    Browser,
    Clock,
    FakeHub,
    FakeOrchestrator,
    add_member,
    make_ctx,
    running,
)

from kiro_crew.private_crews.sandboxes.base import ENV_WORKSPACE, public_launch_env


@pytest.mark.asyncio
async def test_a_shared_folder_is_a_crew_that_works_in_its_folder(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock())
    ctx.orchestrator = FakeOrchestrator(ctx)
    async with running(ctx) as client:
        ctx.hub = FakeHub()
        ada, bob = Browser(client), Browser(client)
        await ada.dev_login("ada@corp.example")
        await bob.dev_login("bob@corp.example")
        status, body, _ = await ada.post("/api/v1/crews", {"name": "Website", "folder": "website"})
        assert status == 201, body
        crew = body["crew"]
        assert crew["folder"] == "website"
        await ada.post(f"/api/v1/crews/{crew['id']}/shares", {"email": "bob@corp.example"})
        _s, listed, _ = await bob.get("/api/v1/crews")
        assert [(c["folder"], c["access"]) for c in listed["crews"]] == [("website", "teammate")]

        stored = ctx.store.crew(crew["id"])
        assert stored is not None
        env = public_launch_env(ctx.config, stored, ctx.config.profiles[0], data_home="/data")
        assert env[ENV_WORKSPACE] == "/data/folders/website"

        status, body, _ = await ada.post("/api/v1/crews", {"name": "Plain"})
        plain = ctx.store.crew(body["crew"]["id"])
        assert body["crew"]["folder"] is None and plain is not None
        assert ENV_WORKSPACE not in public_launch_env(
            ctx.config, plain, ctx.config.profiles[0], data_home="/data"
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("folder", ["../up", "a/b", ".", "..", "-lead", "x" * 64])
async def test_a_folder_name_is_one_plain_path_component(tmp_path: Path, folder: str) -> None:
    ctx = make_ctx(tmp_path, Clock())
    ctx.orchestrator = FakeOrchestrator(ctx)
    add_member(ctx, "ada@corp.example")
    async with running(ctx) as client:
        ada = Browser(client)
        await ada.dev_login("ada@corp.example")
        status, body, _ = await ada.post("/api/v1/crews", {"name": "F", "folder": folder})
        assert status == 400, body
        assert body["error"]["code"] in ("invalid_folder", "invalid_request")
