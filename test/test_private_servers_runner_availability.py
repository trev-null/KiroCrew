"""A chat waiting for a server runner says what it waits on.

Spec: ``docs/system-specs/modules/private-crews.md``, the gateway's half of a
chat on a server's runner pool.
"""

from __future__ import annotations

from typing import Any

import pytest

from kiro_crew.private_servers import runner_session
from kiro_crew.session_environment import (
    SessionEnvironmentUnavailable,
    clear_start_stage,
    start_progress,
)

KEY = "chat-availability-test"


def _waiting(**availability: Any) -> dict[str, Any]:
    base = {
        "pool": "Build",
        "runners_online": 2,
        "capacity": 2,
        "in_use": 2,
        "free": 0,
        "autoscales": False,
        "position": 3,
        "typical_wait_seconds": 40.5,
    }
    return {"id": "l-1", "state": "waiting", "availability": {**base, **availability}}


@pytest.fixture(autouse=True)
def _fast(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(runner_session, "LEASE_POLL_SECONDS", 0)
    clear_start_stage(KEY)
    yield
    clear_start_stage(KEY)


def test_the_servers_reading_is_kept_only_in_its_known_shape() -> None:
    found = runner_session.availability_of(_waiting(pool="P" * 300))
    assert found is not None and len(found["pool"]) == 128
    assert found["position"] == 3 and found["typical_wait_seconds"] == 40.5
    assert runner_session.availability_of({"state": "waiting"}) is None  # an older server
    assert runner_session.availability_of(_waiting(free=-1)) is None
    assert runner_session.availability_of(_waiting(position=True)) is None
    assert runner_session.availability_of(_waiting(typical_wait_seconds="soon")) is not None


@pytest.mark.asyncio
async def test_the_wait_reports_availability_until_the_lease_is_placed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[Any] = []

    async def get_lease(_url: str, _token: str, _lease_id: str) -> dict[str, Any]:
        seen.append(start_progress(KEY))
        return {"id": "l-1", "state": "active", "runner_name": "r-1"}

    monkeypatch.setattr(runner_session.pool_client, "get_lease", get_lease)
    placed = await runner_session._wait_placed("https://s", "t", "l-1", _waiting(), KEY)
    assert placed["state"] == "active"
    progress = seen[0]
    assert progress["stage"] == "waiting_for_runner"
    assert progress["availability"]["position"] == 3
    assert progress["availability"]["free"] == 0


@pytest.mark.asyncio
async def test_a_start_past_waiting_drops_the_reading(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[Any] = []
    answers = [{"id": "l-1", "state": "starting"}, {"id": "l-1", "state": "active"}]

    async def get_lease(_url: str, _token: str, _lease_id: str) -> dict[str, Any]:
        seen.append(start_progress(KEY))
        return answers.pop(0)

    monkeypatch.setattr(runner_session.pool_client, "get_lease", get_lease)
    await runner_session._wait_placed("https://s", "t", "l-1", _waiting(), KEY)
    assert "availability" in seen[0]
    assert seen[1]["stage"] == "provisioning" and "availability" not in seen[1]


@pytest.mark.asyncio
async def test_a_pool_with_no_runner_online_names_that_when_the_wait_runs_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(runner_session, "PLACE_WAIT_SECONDS", -1)
    with pytest.raises(SessionEnvironmentUnavailable, match="no runner came online"):
        await runner_session._wait_placed(
            "https://s", "t", "l-1", _waiting(runners_online=0, capacity=0, in_use=0), KEY
        )
    # A pool that adds runners by itself keeps the plain timeout.
    with pytest.raises(SessionEnvironmentUnavailable, match="took the chat in time"):
        await runner_session._wait_placed(
            "https://s", "t", "l-1", _waiting(runners_online=0, autoscales=True), KEY
        )
