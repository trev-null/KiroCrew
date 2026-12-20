"""Crews on each person: every person's work on the Kiro key they stored.

The server's half: the choice (the default, still beside the owner's account as
a server-wide default and as each Crew's own pick), a launch that hands over
nobody's key, and ``GetMemberCredential``, the one way a Crew on each person
gets a member's key (the Crew's half is test_hosted_person).

Time is the store's injected clock; nothing here waits on time.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from private_crews_helpers import Browser, Clock, add_member, make_ctx, running
from private_crews_relay_helpers import RelayServer
from private_crews_relay_helpers import add_member as relay_member
from private_crews_relay_helpers import relay_context, running_crew

from kiro_crew.private_crews import run_as as rules
from kiro_crew.private_crews.config import RunAsConfig
from kiro_crew.private_crews.crew_host_api import MEMBER_KEY_LIMIT
from kiro_crew.private_crews.sandboxes import base
from kiro_crew.private_crews.sandboxes.join import JoinError, read_launch
from kiro_crew.private_crews.share_credentials import credentials_of
from kiro_crew.private_servers.crew_host_contract import MEMBER_KEY_PATH

ADA_KEY = "ada-kiro-key-value-0001"
BOB_KEY = "bob-kiro-key-value-0002"


# -- choosing -----------------------------------------------------------------------------


def test_anyone_who_sets_run_as_may_pick_each_person(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock())
    ada = add_member(ctx, "ada@corp.example")
    bob = add_member(ctx, "bob@corp.example")
    # Each person lends nobody's account, so it is not the owner's alone to pick.
    assert rules.check_choice(ctx.config.run_as, bob, ada.id, "person") == "person"
    assert rules.mode_of("person") == rules.MODE_PERSON
    off = RunAsConfig(person_allowed=False, default="owner")
    with pytest.raises(rules.RunAsRefused, match="each person"):
        rules.check_choice(off, ada, ada.id, "person")
    assert [c.value for c in rules.choices_for(off, ada)] == ["owner"]


@pytest.mark.asyncio
async def test_a_new_crew_runs_on_each_person_and_its_owner_may_pick_their_own(
    tmp_path: Path,
) -> None:
    ctx = make_ctx(tmp_path, Clock())
    async with running(ctx) as client:
        owner = Browser(client)
        await owner.dev_login("ada@corp.example", "Ada")
        status, body, _ = await owner.post("/api/v1/crews", {"name": "T"})
        assert status == 201
        crew = body["crew"]
        assert (crew["run_as"], crew["run_as_label"]) == ("person", "Each person")
        status, body, _ = await owner.get("/api/v1/run-as")
        assert body["default"] == "person"
        assert [c["value"] for c in body["choices"]] == ["person", "owner"]
        # A shared folder is a Crew too, with the same choice.
        status, body, _ = await owner.post(
            "/api/v1/crews", {"name": "F", "folder": "docs", "run_as": "owner"}
        )
        assert status == 201 and body["crew"]["run_as"] == "owner"
        status, body, _ = await owner.request(
            "PATCH", f"/api/v1/crews/{crew['id']}", json_body={"run_as": "owner"}
        )
        assert status == 200 and body["crew"]["run_as"] == "owner"


@pytest.mark.asyncio
async def test_the_owners_account_stays_a_server_wide_default(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock(), run_as={"default": "owner"})
    async with running(ctx) as client:
        owner = Browser(client)
        await owner.dev_login("ada@corp.example", "Ada")
        _, body, _ = await owner.post("/api/v1/crews", {"name": "T"})
        assert body["crew"]["run_as"] == "owner"
        _, body, _ = await owner.post("/api/v1/crews", {"name": "U", "run_as": "person"})
        assert body["crew"]["run_as"] == "person"


@pytest.mark.asyncio
async def test_the_settings_section_saves_the_default_and_the_switch(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock())
    async with running(ctx) as client:
        admin = Browser(client)
        await admin.dev_login("boss@corp.example")
        status, body, _ = await admin.request(
            "PUT",
            "/api/v1/admin/settings/run_as",
            json_body={"settings": {"default": "owner", "person": {"allowed": False}}},
        )
        assert status == 200, body
        assert ctx.config.run_as.default == "owner"
        assert ctx.config.run_as.person_allowed is False
        status, body, _ = await admin.request(
            "PUT",
            "/api/v1/admin/settings/run_as",
            json_body={"settings": {"default": "person", "person": {"allowed": False}}},
        )
        assert status == 400 and "each person" in str(body)


# -- launching ----------------------------------------------------------------------------


def test_a_person_crew_hands_over_no_key_and_names_its_owner(tmp_path: Path) -> None:
    ctx = make_ctx(tmp_path, Clock())
    ada = add_member(ctx, "ada@corp.example")
    rules.store_member_key(ctx, ada, ADA_KEY)
    crew = ctx.store.create_crew(
        name="p", owner_id=ada.id, profile_id="std", max_per_owner=5, run_as="person"
    )
    assert rules.identity_env(ctx, crew) == {}
    assert base.run_as_marker(crew) == f"person:{ada.id}"
    # Nothing of the owner's rides into the Crew, so sharing it warns of nothing.
    assert credentials_of(ctx.store, crew) == []


def test_join_takes_a_person_launch(tmp_path: Path) -> None:
    env = {
        "KIROCREW_PRIVATE_CREWS_URL": "https://crews.example.com",
        "KIROCREW_PRIVATE_CREWS_KEY": "pck_" + "a" * 43,
        "KIROCREW_HOME": str(tmp_path),
    }
    assert read_launch({**env, base.ENV_RUN_AS: "person:m-abc"}).home == tmp_path
    with pytest.raises(JoinError, match="each person"):
        read_launch({**env, base.ENV_RUN_AS: "everyone"})


# -- GetMemberCredential --------------------------------------------------------------------


@pytest_asyncio.fixture
async def server(tmp_path: Path):
    async with RelayServer(relay_context(tmp_path, Clock())) as srv:
        yield srv


def _person_crew(server: RelayServer) -> tuple[Any, Any, Any, str]:
    store = server.ctx.store
    ada = relay_member(store, "ada")
    bob = relay_member(store, "bob")
    crew = running_crew(store, ada)
    crew = store.update_crew(crew.id, run_as="person")
    store.add_share(crew.id, "member", bob.id, ada.id)
    rules.store_member_key(server.ctx, ada, ADA_KEY)
    rules.store_member_key(server.ctx, bob, BOB_KEY)
    return crew, ada, bob, store.rotate_crew_key(crew.id)


async def _ask(server: RelayServer, key: str, member_id: object) -> tuple[int, dict[str, Any]]:
    status, body, _ = await server.crew_host_call(
        MEMBER_KEY_PATH, {"member_id": member_id}, bearer=key
    )
    return status, body


@pytest.mark.asyncio
async def test_a_person_crew_gets_each_members_own_key(server: RelayServer) -> None:
    crew, ada, bob, key = _person_crew(server)
    assert await _ask(server, key, ada.id) == (200, {"kiro_api_key": ADA_KEY})
    assert await _ask(server, key, bob.id) == (200, {"kiro_api_key": BOB_KEY})
    rows = [e for e in server.ctx.store.audit_entries(limit=20) if e.action == "crew.member_key"]
    assert sorted(r.detail["member"] for r in rows) == sorted([ada.id, bob.id])
    assert all(r.target == crew.id for r in rows)
    assert ADA_KEY not in repr(rows) and BOB_KEY not in repr(rows)


@pytest.mark.asyncio
async def test_a_key_is_refused_unless_every_rule_holds(server: RelayServer) -> None:
    store = server.ctx.store
    crew, ada, bob, key = _person_crew(server)
    eve = relay_member(store, "eve")
    rules.store_member_key(server.ctx, eve, "eve-kiro-key-value-0003")
    status, body = await _ask(server, key, eve.id)
    assert (status, body["error"]["code"]) == (403, rules.KEY_NOT_MEMBER)
    store.delete_member_credential(bob.id, rules.KIRO_API_KEY_KIND)
    status, body = await _ask(server, key, bob.id)
    assert (status, body["error"]["code"]) == (403, rules.KEY_NOT_STORED)
    store.update_crew(crew.id, run_as="owner")
    status, body = await _ask(server, key, ada.id)
    assert (status, body["error"]["code"]) == (403, rules.KEY_NOT_PERSON)
    status, body = await _ask(server, key, "not-a-member")
    assert (status, body["error"]["code"]) == (400, "invalid_request")
    # A member's API token is not a crew key.
    _, token = store.create_api_token(ada.id, "cli")
    status, _body, _ = await server.crew_host_call(
        MEMBER_KEY_PATH, {"member_id": ada.id}, bearer=token
    )
    assert status == 401


@pytest.mark.asyncio
async def test_one_crew_asks_a_bounded_number_of_times(server: RelayServer) -> None:
    _crew, ada, _bob, key = _person_crew(server)
    for _ in range(MEMBER_KEY_LIMIT):
        assert (await _ask(server, key, ada.id))[0] == 200
    status, body = await _ask(server, key, ada.id)
    assert (status, body["error"]["code"]) == (429, "rate_limited")
