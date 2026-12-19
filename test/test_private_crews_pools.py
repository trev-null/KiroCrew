"""Runner pools: settings, placement, enrollment, leases with holds, rotation and demand.

Spec: ``docs/system-specs/modules/private-crews.md`` section 4, Runner pools.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, AsyncIterator

import pytest
from aiohttp.test_utils import TestClient
from private_crews_helpers import Browser, Clock, make_ctx, raw_config, running

from kiro_crew.private_crews.config import ConfigError, parse_config
from kiro_crew.private_crews.context import ServerContext
from kiro_crew.private_crews.pools import model
from kiro_crew.private_crews.pools.api import LEASES_KEY
from kiro_crew.private_crews.pools.leases import LeaseService
from kiro_crew.private_crews.pools.placement import (
    STEP_FULL,
    STEP_PLACED,
    STEP_SPILL,
    STEP_UNSATISFIABLE,
    Candidate,
    PoolView,
    plan,
)
from kiro_crew.private_crews.sandboxes.runners import RunnerBackend, RunnerQueue

ADMIN = "boss@corp.example"
LINUX = {"os": "linux", "arch": "x86_64", "cpu": 8, "memory_gb": 32}
MAC = {"os": "darwin", "arch": "aarch64", "os_version": "15.1", "cpu": 10}


# -- the model -----------------------------------------------------------------------------


def test_settings_default_and_name_the_bad_field() -> None:
    settings = model.parse_settings({})
    assert settings.hold.minutes == model.DEFAULT_HOLD_MINUTES
    assert settings.strategy == model.STRATEGY_LEAST_LOADED and not settings.everyone
    for bad, where in (
        ({"strategy": "random"}, "strategy"),
        ({"hold": {"minutes": 600, "max_minutes": 60}}, "hold.minutes"),
        ({"autoscale": {"min": 5, "max": 2}}, "autoscale.max"),
        ({"isolation": "ephemeral", "autoscale": {"slots_per_runner": 2}}, "slots_per_runner"),
        ({"surprise": 1}, "settings"),
    ):
        with pytest.raises(model.PoolError) as caught:
            model.parse_settings(bad)
        assert where in caught.value.field


def test_runner_facts_are_folded_bounded_and_unknown_keys_dropped() -> None:
    facts = model.runner_facts({**MAC, "evil": "<script>", "gpu_models": ["A" * 200]})
    assert facts["os"] == "macos" and facts["arch"] == "arm64"
    assert "evil" not in facts and len(facts["gpu_models"][0]) == 64
    assert model.facts_label(facts) == "arm64 · macOS 15.1"


def test_requirements_tighten_and_a_conflict_is_named() -> None:
    mac = model.parse_requires({"os": "darwin", "cpu": 4})
    arm = model.parse_requires({"arch": ["arm64", "x86_64"], "cpu": 8})
    both = mac.tighten(arm)
    assert both.os == ("macos",) and both.cpu == 8
    assert both.missing(model.runner_facts(LINUX), ()) == "os macos"
    assert both.missing(model.runner_facts(MAC), ()) == ""
    with pytest.raises(model.PoolError, match="needs macos and linux"):
        mac.tighten(model.parse_requires({"os": "linux"}))


def test_demand_counts_holds_and_clamps_to_the_autoscale_range() -> None:
    settings = model.parse_settings({"autoscale": {"min": 1, "max": 4, "spare": 1}})
    found = model.demand(settings, active=2, held=1, waiting=3, online_runners=2)
    assert found.desired_slots == 7 and found.desired_runners == 4
    idle = model.demand(settings, active=0, held=0, waiting=0, online_runners=3)
    assert idle.desired_runners == 1
    fixed = model.demand(model.PoolSettings(), active=9, held=0, waiting=9, online_runners=3)
    assert fixed.desired_runners == 3  # not autoscaled: asks for what it has


# -- placement -------------------------------------------------------------------------------


def _view(pool_id: str, *runners: Candidate, **settings: Any) -> PoolView:
    return PoolView(pool_id, pool_id, model.parse_settings(settings), True, runners)


def _runner(rid: str, used: int = 0, cap: int = 2, facts: Any = None, **kw: Any) -> Candidate:
    return Candidate(rid, rid, cap, used, True, facts=model.runner_facts(facts or LINUX), **kw)


def test_placement_tries_pools_in_order_and_says_why_it_skipped() -> None:
    full = _view("p-a", _runner("r-1", used=2))
    spill = _view("p-b", _runner("r-2", used=1), spill_at=50)
    free = _view("p-c", _runner("r-3"), _runner("r-4", used=1))
    result = plan([full, spill, free], model.Requires())
    assert [s.outcome for s in result.steps] == [STEP_FULL, STEP_SPILL, STEP_PLACED]
    assert result.runner == "r-3" and not result.unsatisfiable


def test_a_requirement_no_runner_could_meet_is_unsatisfiable_not_waiting() -> None:
    linux = _view("p-a", _runner("r-1"))
    need = model.parse_requires({"os": "macos"})
    result = plan([linux], need)
    assert result.steps[0].outcome == STEP_UNSATISFIABLE
    assert result.steps[0].missing == "os macos" and result.unsatisfiable
    # A pool that autoscales macOS runners keeps it waiting instead.
    macs = _view("p-m", requires={"os": "macos"}, autoscale={"max": 3})
    assert not plan([macs], need).unsatisfiable


def test_strategies_pick_as_named() -> None:
    runners = (_runner("r-a", used=1), _runner("r-b"), _runner("r-c", used=1))
    assert plan([_view("p", *runners)], model.Requires()).runner == "r-b"
    first = plan([_view("p", *runners, strategy="first_free")], model.Requires())
    assert first.runner == "r-a"
    turn = PoolView(
        "p", "p", model.parse_settings({"strategy": "round_robin"}), True, runners, cursor=0
    )
    assert plan([turn], model.Requires()).runner == "r-b"
    weighted = plan([_view("p", *runners, strategy="weighted")], model.Requires(), rng=lambda: 0.99)
    assert weighted.runner == "r-c"


def test_a_draining_or_offline_runner_takes_nothing() -> None:
    gone = Candidate("r-1", "r-1", 2, 0, False, facts=model.runner_facts(LINUX))
    draining = _runner("r-2", draining=True)
    assert plan([_view("p", gone, draining)], model.Requires()).steps[0].outcome == STEP_FULL


# -- the server --------------------------------------------------------------------------------


@dataclass
class World:
    ctx: ServerContext
    client: TestClient
    clock: Clock
    admin: Browser
    ada: Browser

    @property
    def leases(self) -> LeaseService:
        service = self.ctx.extras[LEASES_KEY]
        assert isinstance(service, LeaseService)
        return service

    async def runner_call(self, path: str, token: str, body: Any = None) -> tuple[int, Any]:
        async with self.client.post(
            path, json=body or {}, headers={"Authorization": f"Bearer {token}"}
        ) as response:
            return response.status, await response.json()

    async def enroll(self, secret: str, name: str, facts: Any, **extra: Any) -> dict[str, Any]:
        async with self.client.post(
            "/runner/v1/register",
            json={"enrollment_token": secret, "name": name, "capacity": 2, "facts": facts, **extra},
        ) as response:
            body = await response.json()
            assert response.status == 200, body
            return dict(body)

    async def poll(self, token: str) -> dict[str, Any]:
        status, body = await self.runner_call("/runner/v1/poll", token, {"wait": 0})
        assert status == 200, body
        return dict(body)


@asynccontextmanager
async def world(tmp_path: Path) -> AsyncIterator[World]:
    clock = Clock()
    ctx = make_ctx(tmp_path, clock)
    async with running(ctx) as client:
        admin, ada = Browser(client), Browser(client)
        await admin.dev_login(ADMIN)
        await ada.dev_login("ada@corp.example", "Ada")
        yield World(ctx, client, clock, admin, ada)


async def _pool(w: World, **settings: Any) -> dict[str, Any]:
    status, body, _ = await w.admin.post(
        "/api/v1/admin/pools", {"name": "Build", "settings": settings}
    )
    assert status == 201, body
    return dict(body["pool"])


async def _enroll_token(w: World, pool_id: str, **extra: Any) -> dict[str, Any]:
    status, body, _ = await w.admin.post(
        f"/api/v1/admin/pools/{pool_id}/tokens", {"kind": "enroll", **extra}
    )
    assert status == 201, body
    return dict(body)


@pytest.mark.asyncio
async def test_a_lease_is_placed_started_held_resumed_and_ended(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, hold={"minutes": 30, "max_minutes": 120})
        token = await _enroll_token(w, pool["id"])
        assert token["command"].startswith("kirocrew private-crews runner --server")
        assert "--enrollment-token" in token["command"]
        runner = await w.enroll(token["secret"], "linux-1", LINUX)
        assert runner["pool_id"] == pool["id"] and runner["runner_token"].startswith("pcr_")

        # Ada is not a member yet.
        status, body, _ = await w.ada.post(
            "/api/v1/leases", {"kind": "workspace", "pools": [pool["id"]]}
        )
        assert status == 403 and body["error"]["code"] == "not_member"
        me = w.ctx.store.members_by_email("ada@corp.example")[0]
        status, _b, _h = await w.admin.request(
            "PATCH",
            f"/api/v1/admin/pools/{pool['id']}",
            json_body={"members": [{"type": "member", "id": me.id}]},
        )
        assert status == 200

        _s, listed, _ = await w.ada.get("/api/v1/pools")
        assert [p["id"] for p in listed["pools"]] == [pool["id"]]
        assert listed["pools"][0]["targets"][0]["label"] == "x86_64 · Linux"
        assert "settings" not in listed["pools"][0]

        status, body, _ = await w.ada.post(
            "/api/v1/leases", {"kind": "workspace", "pools": [pool["id"]], "label": "my thread"}
        )
        assert status == 201, body
        lease = body["lease"]
        assert lease["state"] == "starting" and lease["runner_name"] == "linux-1"
        assert body["exec_secret"].startswith("pcs_lx_")

        work = (await w.poll(runner["runner_token"]))["work"]
        assert [(i["action"], i["crew_id"]) for i in work] == [("lease_start", lease["id"])]
        status, _r = await w.runner_call(
            "/runner/v1/report",
            runner["runner_token"],
            {"results": [{"id": work[0]["id"], "ok": True}]},
        )
        assert status == 200
        path = f"/api/v1/leases/{lease['id']}"
        _s, body, _ = await w.ada.get(path)
        assert body["lease"]["state"] == "active"

        _s, body, _ = await w.ada.post(path + "/release", {})
        assert body["lease"]["state"] == "held"
        assert body["lease"]["hold_until"] == w.clock.now + 30 * 60
        _s, body, _ = await w.ada.post(path + "/resume")
        assert body["lease"]["state"] == "active"
        _s, body, _ = await w.ada.post(path + "/release", {})
        w.clock.now += 31 * 60
        assert (await w.poll(runner["runner_token"]))["work"] == []  # the runner stays seen
        # The background loop may sweep first; either way the hold has expired once.
        w.leases.sweep()
        _s, body, _ = await w.ada.get(path)
        assert body["lease"]["state"] == "ended" and body["lease"]["end_reason"] == "hold_expired"
        work = (await w.poll(runner["runner_token"]))["work"]
        assert [i["action"] for i in work] == ["lease_end"]
    actions = [e.action for e in w.ctx.store.audit_entries()]
    assert {"pool.create", "runner.enroll", "lease.request", "lease.hold", "lease.end"} <= set(
        actions
    )


@pytest.mark.asyncio
async def test_a_lease_waits_for_a_runner_and_an_impossible_one_is_refused(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, everyone=True)
        token = await _enroll_token(w, pool["id"])
        await w.enroll(token["secret"], "linux-1", LINUX)
        status, body, _ = await w.ada.post(
            "/api/v1/leases",
            {"kind": "workspace", "pools": [pool["id"]], "requires": {"os": "macos"}},
        )
        assert status == 409 and body["error"]["code"] == "unsatisfiable"
        assert "os macos" in body["error"]["message"]

        first = second = None
        for _ in range(3):
            status, body, _ = await w.ada.post(
                "/api/v1/leases", {"kind": "workspace", "pools": [pool["id"]]}
            )
            assert status == 201
            first, second = second, body["lease"]
        assert second is not None and second["state"] == "waiting"
        # The first one ends: the sweep places the one waiting.
        assert first is not None
        await w.ada.request("DELETE", f"/api/v1/leases/{first['id']}")
        # Ending a lease wakes the loop; a sweep here places it if the loop has not yet.
        w.leases.sweep()
        _s, body, _ = await w.ada.get(f"/api/v1/leases/{second['id']}")
        assert body["lease"]["state"] == "starting"


@pytest.mark.asyncio
async def test_a_hold_past_the_persons_cap_ends_the_lease(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, everyone=True, hold={"per_person": 1})
        token = await _enroll_token(w, pool["id"])
        runner = await w.enroll(token["secret"], "linux-1", LINUX)
        ids = []
        for _ in range(2):
            _s, body, _ = await w.ada.post(
                "/api/v1/leases", {"kind": "workspace", "pools": [pool["id"]]}
            )
            ids.append(body["lease"]["id"])
        work = (await w.poll(runner["runner_token"]))["work"]
        await w.runner_call(
            "/runner/v1/report",
            runner["runner_token"],
            {"results": [{"id": i["id"], "ok": True} for i in work]},
        )
        _s, one, _ = await w.ada.post(f"/api/v1/leases/{ids[0]}/release", {})
        _s, two, _ = await w.ada.post(f"/api/v1/leases/{ids[1]}/release", {})
        assert one["lease"]["state"] == "held" and two["lease"]["state"] == "ended"


@pytest.mark.asyncio
async def test_a_borrowed_runner_ends_with_its_thread(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        linux = await _pool(w, everyone=True)
        status, body, _ = await w.admin.post(
            "/api/v1/admin/pools",
            {"name": "Macs", "settings": {"everyone": True, "aux": {"per_person": 1}}},
        )
        macs = body["pool"]
        await w.enroll((await _enroll_token(w, linux["id"]))["secret"], "linux-1", LINUX)
        await w.enroll((await _enroll_token(w, macs["id"]))["secret"], "mini-1", MAC)
        _s, body, _ = await w.ada.post(
            "/api/v1/leases", {"kind": "workspace", "pools": [linux["id"]]}
        )
        parent = body["lease"]

        status, body, _ = await w.ada.post(
            "/api/v1/pools/preview", {"pools": [macs["id"]], "requires": {"os": "macos"}}
        )
        assert status == 200 and body["plan"]["placed"] and body["class"] == "os=macos"

        status, body, _ = await w.ada.post(
            "/api/v1/leases",
            {
                "kind": "aux",
                "pools": [macs["id"]],
                "requires": {"os": "macos", "arch": "arm64"},
                "parent_id": parent["id"],
            },
        )
        assert status == 201, body
        borrowed = body["lease"]
        assert borrowed["runner_name"] == "mini-1" and borrowed["runner_facts"]["os"] == "macos"
        status, body, _ = await w.ada.post(
            "/api/v1/leases",
            {"kind": "aux", "pools": [macs["id"]], "parent_id": parent["id"]},
        )
        assert status == 409 and body["error"]["code"] == "aux_limit"

        await w.ada.request("DELETE", f"/api/v1/leases/{parent['id']}")
        _s, body, _ = await w.ada.get(f"/api/v1/leases/{borrowed['id']}")
        assert body["lease"]["state"] == "ended" and body["lease"]["end_reason"] == "parent_ended"


@pytest.mark.asyncio
async def test_rotation_overlap_revocation_and_the_scale_endpoint(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, everyone=True, autoscale={"max": 5, "spare": 1})
        token = await _enroll_token(w, pool["id"])
        runner = await w.enroll(token["secret"], "linux-1", LINUX)
        old = runner["runner_token"]
        _s, scale, _ = await w.admin.post(
            f"/api/v1/admin/pools/{pool['id']}/tokens", {"kind": "scale"}
        )
        assert _s == 201, scale
        assert scale["scale_url"].endswith(f"/runner/v1/pools/{pool['id']}/scale")
        member = w.ctx.store.members_by_email("ada@corp.example")[0]

        w.clock.now += 25 * 3600
        assert (await w.poll(old))["rotate"] is True
        status, body = await w.runner_call("/runner/v1/rotate", old)
        assert status == 200
        new = body["runner_token"]
        assert (await w.poll(new))["rotate"] is False
        assert (await w.runner_call("/runner/v1/poll", old, {"wait": 0}))[0] == 200
        w.clock.now += 61
        assert (await w.runner_call("/runner/v1/poll", old, {"wait": 0}))[0] == 401

        # A day on, the browser sessions have lapsed: the lease comes straight from the store.
        await w.leases.request(member, kind="workspace", pools=(pool["id"],))
        async with w.client.get(
            f"/runner/v1/pools/{pool['id']}/scale",
            headers={"Authorization": f"Bearer {scale['secret']}"},
        ) as response:
            demand = await response.json()
        assert response.status == 200
        assert demand["active"] == 1 and demand["desired_runners"] == 2
        assert demand["protected_runners"] == [runner["runner_id"]]
        async with w.client.get(
            f"/runner/v1/pools/{pool['id']}/scale",
            headers={"Authorization": f"Bearer {token['secret']}"},
        ) as response:
            assert response.status == 401  # an enrollment token reads no demand

        await w.admin.dev_login(ADMIN)
        status, body, _ = await w.admin.request(
            "DELETE",
            f"/api/v1/admin/pools/{pool['id']}/tokens/{token['token']['id']}",
            params={"runners": "true"},
        )
        assert status == 200 and body["runners_revoked"] == 1
        assert (await w.runner_call("/runner/v1/poll", new, {"wait": 0}))[0] == 401
        async with w.client.post(
            "/runner/v1/register",
            json={"enrollment_token": token["secret"], "name": "late", "facts": LINUX},
        ) as response:
            assert response.status == 403


@pytest.mark.asyncio
async def test_a_draining_runner_takes_nothing_and_a_pool_in_use_stays(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, everyone=True)
        token = await _enroll_token(w, pool["id"])
        runner = await w.enroll(token["secret"], "linux-1", LINUX)
        status, body = await w.runner_call("/runner/v1/drain", runner["runner_token"])
        assert status == 200 and body["draining"] is True
        _s, body, _ = await w.ada.post(
            "/api/v1/leases", {"kind": "workspace", "pools": [pool["id"]]}
        )
        assert body["lease"]["state"] == "waiting"
        status, body, _ = await w.admin.request("DELETE", f"/api/v1/admin/pools/{pool['id']}")
        assert status == 409 and body["error"]["code"] == "pool_in_use"


@pytest.mark.asyncio
async def test_pool_routes_are_for_admins_and_settings_are_checked(tmp_path: Path) -> None:
    async with world(tmp_path) as w:
        status, _b, _h = await w.ada.post("/api/v1/admin/pools", {"name": "Mine"})
        assert status == 403
        status, body, _ = await w.admin.post(
            "/api/v1/admin/pools", {"name": "Bad", "settings": {"strategy": "random"}}
        )
        assert status == 400 and body["error"]["code"] == "invalid_settings"
        await _pool(w)
        status, body, _ = await w.admin.post("/api/v1/admin/pools", {"name": "Build"})
        assert status == 400 and body["error"]["code"] == "name_taken"


def test_a_runner_profile_names_its_pool_by_id(tmp_path: Path) -> None:
    raw = raw_config()
    profile = raw["sandboxes"]["profiles"][0]
    profile["runner"] = {"pool": "p-bxpwtxo5hrcm7wln"}
    assert parse_config(raw, tmp_path).profiles[0].settings["pool"] == "p-bxpwtxo5hrcm7wln"
    profile["runner"] = {"pool": "Build"}
    with pytest.raises(ConfigError, match="pool must be a pool id"):
        parse_config(raw, tmp_path)


@pytest.mark.asyncio
async def test_a_crew_places_only_on_its_profiles_pool_and_that_pool_stays(
    tmp_path: Path,
) -> None:
    async with world(tmp_path) as w:
        pool = await _pool(w, everyone=True)
        await w.enroll((await _enroll_token(w, pool["id"]))["secret"], "pooled-1", LINUX)
        store = w.ctx.store
        me = store.members_by_email("ada@corp.example")[0]
        profile = w.ctx.config.profiles[0]
        crew = store.create_crew(name="c", owner_id=me.id, profile_id=profile.id, max_per_owner=5)
        backend = RunnerBackend(w.ctx, RunnerQueue())
        assert backend._pick(profile, crew) is None  # unpooled profile, pooled runner
        pooled = replace(profile, settings={**profile.settings, "pool": pool["id"]})
        picked = backend._pick(pooled, crew)
        assert picked is not None and picked.name == "pooled-1"

        w.ctx.apply_config(replace(w.ctx.config, profiles=(pooled, *w.ctx.config.profiles[1:])))
        await w.enroll((await _enroll_token(w, pool["id"]))["secret"], "pooled-2", LINUX)
        status, body, _ = await w.admin.request("DELETE", f"/api/v1/admin/pools/{pool['id']}")
        assert status == 409 and "places Crews in this pool" in body["error"]["message"]
