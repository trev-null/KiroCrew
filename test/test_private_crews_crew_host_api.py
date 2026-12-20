"""The Crew-host API (``/crew-host/v1``) and the member API's access-token route.

The server answers a hosted Crew under its own names only: these tests also pin
that nothing Kiro-control-plane-shaped (``/cps``, ``X-Amz-Target``) is served.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from private_crews_helpers import Browser, FakeHub
from private_crews_helpers import add_member as add_api_member
from private_crews_helpers import make_ctx, running
from private_crews_relay_helpers import (
    INSTANCE,
    OTHER_INSTANCE,
    Clock,
    RelayServer,
    add_member,
    relay_context,
    relay_user,
    running_crew,
)

from kiro_crew.private_crews import ids
from kiro_crew.private_crews.crew_host_api import MINT_LIMIT, MINT_THRESHOLD_SECONDS
from kiro_crew.private_servers.crew_host_contract import (
    CODE_INVALID,
    CODE_LEASE_HELD,
    CODE_NOT_GRANTED,
    CODE_UNAUTHENTICATED,
    CREDENTIALS_PATH,
    LEASE_PATH,
    LEASE_SECONDS,
    RELEASE_PATH,
)
from kiro_crew.private_servers.host_lease import parse_answer
from kiro_crew.relay_client import access_token as crew_access_token

pytestmark = pytest.mark.asyncio


def _claims(token: str) -> dict[str, Any]:
    payload = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


def _renew(instance: str = INSTANCE, **over: Any) -> dict[str, Any]:
    return {"instance_id": instance, "want_host_token": True, **over}


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest_asyncio.fixture
async def server(tmp_path: Path, clock: Clock):
    async with RelayServer(relay_context(tmp_path, clock)) as srv:
        yield srv


async def test_a_first_renewal_holds_the_lease_and_mints_a_host_token(
    server: RelayServer, clock: Clock
) -> None:
    store = server.ctx.store
    owner = add_member(store, "owner")
    crew = running_crew(store, owner)
    key = store.rotate_crew_key(crew.id)

    status, body, headers = await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    assert status == 200, body
    assert set(body) == {
        "endpoint_id",
        "connect_url",
        "crew_url",
        "lease_expires_at",
        "renew_in_seconds",
        "host_token",
        "host_token_expires_at",
    }
    assert body["endpoint_id"] == crew.endpoint_id
    assert body["connect_url"] == "wss://crews.example.com/crew-host/v1/connect"
    assert body["crew_url"] == f"https://{crew.endpoint_id}.crews.example.com"
    assert body["lease_expires_at"] == int(clock.now) + LEASE_SECONDS
    assert 54 <= body["renew_in_seconds"] <= 60
    assert headers["Content-Type"].startswith("application/json")
    assert headers["Cache-Control"] == "no-store"
    # The Crew's own client takes it, and the token is one this server admits.
    answer = parse_answer(body)
    assert answer.host_token == body["host_token"]
    claims = server.ctx.signer.verify_host_token(body["host_token"])
    assert (claims.endpoint_id, claims.instance_id) == (crew.endpoint_id, INSTANCE)
    assert claims.subject == crew.id != relay_user(owner)
    assert _claims(body["host_token"])["kind"] == "team"
    assert body["host_token_expires_at"] == int(claims.expires_at)
    lease = store.lease(crew.id)
    assert lease is not None and lease.instance_id == INSTANCE
    assert [e.action for e in store.audit_entries()] == ["crew.lease.start"]


async def test_nothing_kiro_control_plane_shaped_is_served(server: RelayServer) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    assert server.session is not None
    for path in ("/cps", "/cps/", "/_relay/host"):
        async with server.session.post(
            server.base + path,
            data=json.dumps({"crewInstanceId": INSTANCE}),
            headers={
                "Authorization": f"Bearer {key}",
                "TokenType": "API_KEY",
                "X-Amz-Target": "KiroControlPlaneBearerService.RenewCrewLease",
            },
        ) as response:
            assert response.status in (404, 405), path
    assert store.lease(crew.id) is None


async def test_a_crew_reports_its_credential_labels_with_its_key(
    server: RelayServer, clock: Clock
) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    labels = ["ssh_keys", "harness_login:codex", "kiro_sign_in"]

    status, body, _ = await server.crew_host_call(
        CREDENTIALS_PATH, {"credentials": labels}, bearer=key
    )

    assert (status, body) == (200, {})
    held = store.crew(crew.id)
    assert held is not None
    assert held.credentials == ("harness_login:codex", "kiro_sign_in", "ssh_keys")
    assert held.credentials_at == clock.now


@pytest.mark.parametrize(
    "credentials", [["a secret value"], "ssh_keys", ["harness_login:Bad Id"], ["x"] * 40]
)
async def test_a_report_of_anything_but_known_labels_is_refused(
    server: RelayServer, credentials: object
) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)

    status, body, _ = await server.crew_host_call(
        CREDENTIALS_PATH, {"credentials": credentials}, bearer=key
    )

    assert status == 400 and body["error"]["code"] == CODE_INVALID
    held = store.crew(crew.id)
    assert held is not None and held.credentials == ()


async def test_a_report_needs_the_crews_own_key(server: RelayServer) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    _, token = store.create_api_token(crew.owner_id, "cli")

    status, body, _ = await server.crew_host_call(
        CREDENTIALS_PATH, {"credentials": ["ssh_keys"]}, bearer=token
    )

    assert status == 401 and body["error"]["code"] == CODE_UNAUTHENTICATED
    held = store.crew(crew.id)
    assert held is not None and held.credentials == ()


async def test_a_renewal_mints_again_only_when_asked_or_near_the_tokens_end(
    server: RelayServer, clock: Clock
) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    _, first, _ = await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    clock.now += 60
    _, second, _ = await server.crew_host_call(
        LEASE_PATH, _renew(want_host_token=False), bearer=key
    )
    assert "host_token" not in second
    assert second["lease_expires_at"] == int(clock.now) + LEASE_SECONDS

    clock.now = first["host_token_expires_at"] - MINT_THRESHOLD_SECONDS + 1
    _, third, _ = await server.crew_host_call(LEASE_PATH, _renew(want_host_token=False), bearer=key)
    assert third["host_token"] != first["host_token"]

    _, fourth, _ = await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)
    assert fourth["host_token"] not in (first["host_token"], third["host_token"])
    # Only the start is an audit row, never a renewal.
    assert [e.action for e in store.audit_entries()] == ["crew.lease.start"]


async def test_another_instance_waits_until_the_lease_lapses(
    server: RelayServer, clock: Clock
) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    clock.now += 100
    status, body, headers = await server.crew_host_call(
        LEASE_PATH, _renew(OTHER_INSTANCE), bearer=key
    )

    assert status == 409
    assert body["error"]["code"] == CODE_LEASE_HELD
    assert body["error"]["retry_after_seconds"] == LEASE_SECONDS - 100
    assert headers["Retry-After"] == str(LEASE_SECONDS - 100)

    clock.now += LEASE_SECONDS
    status, body, _ = await server.crew_host_call(LEASE_PATH, _renew(OTHER_INSTANCE), bearer=key)
    assert status == 200 and "host_token" in body
    assert [e.action for e in store.audit_entries()].count("crew.lease.start") == 2


@pytest.mark.parametrize("why", ["stopped", "deleted", "rotated", "owner_disabled"])
async def test_a_crew_that_may_not_run_is_not_granted(server: RelayServer, why: str) -> None:
    store = server.ctx.store
    owner = add_member(store, "owner")
    add_member(store, "admin")
    store.set_member_role(store.members(query="admin")[0].id, "admin")
    crew = running_crew(store, owner)
    key = store.rotate_crew_key(crew.id)
    if why == "stopped":
        store.update_crew(crew.id, desired="stopped")
    elif why == "deleted":
        store.delete_crew(crew.id)
    elif why == "rotated":
        store.rotate_crew_key(crew.id)
    else:
        store.set_member_status(owner.id, "disabled")

    status, body, _ = await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    assert status == 403 and body["error"]["code"] == CODE_NOT_GRANTED
    assert store.lease(crew.id) is None


@pytest.mark.parametrize("bearer", ["", "not-a-crew-key", "pcs_pat_xyz"])
async def test_a_call_without_a_crew_key_is_a_sign_in_failure(
    server: RelayServer, bearer: str
) -> None:
    store = server.ctx.store
    running_crew(store, add_member(store, "owner"))

    status, body, _ = await server.crew_host_call(LEASE_PATH, _renew(), bearer=bearer)

    assert status == 401 and body["error"]["code"] == CODE_UNAUTHENTICATED


@pytest.mark.parametrize(
    "body",
    [
        {"instance_id": ""},
        {"instance_id": "has space"},
        {"instance_id": INSTANCE, "want_host_token": "yes"},
        ["not", "an", "object"],
    ],
)
async def test_a_malformed_renewal_is_refused(server: RelayServer, body: Any) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)

    status, answer, _ = await server.crew_host_call(LEASE_PATH, body, bearer=key)

    assert status == 400 and answer["error"]["code"] == CODE_INVALID


async def test_a_release_ends_the_lease_at_once(server: RelayServer) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    status, answer, _ = await server.crew_host_call(
        RELEASE_PATH, {"instance_id": INSTANCE}, bearer=key
    )

    assert (status, answer) == (200, {})
    assert store.lease(crew.id) is None
    status, _, _ = await server.crew_host_call(LEASE_PATH, _renew(OTHER_INSTANCE), bearer=key)
    assert status == 200
    assert "crew.lease.release" in [e.action for e in store.audit_entries()]


async def test_no_credential_reaches_the_audit_log(server: RelayServer) -> None:
    store = server.ctx.store
    crew = running_crew(store, add_member(store, "owner"))
    key = store.rotate_crew_key(crew.id)
    _, body, _ = await server.crew_host_call(LEASE_PATH, _renew(), bearer=key)

    rows = json.dumps([e.to_public() for e in store.audit_entries()])
    assert key not in rows and body["host_token"] not in rows


# -- the member API's access token ------------------------------------------------------


async def test_an_access_token_is_minted_for_an_openable_connected_crew(
    tmp_path: Path, clock: Clock
) -> None:
    ctx = make_ctx(tmp_path, clock)
    async with running(ctx) as client:
        hub = FakeHub()
        ctx.hub = hub
        owner = add_api_member(ctx, "owner@corp.example")
        me = add_api_member(ctx, "me@corp.example")
        crew = ctx.store.create_crew(
            name="Team", owner_id=owner.id, profile_id="std", max_per_owner=50
        )
        crew = ctx.store.update_crew(crew.id, desired="running", state="running")
        assert crew is not None
        ctx.store.add_share(crew.id, "member", me.id, owner.id)
        hub.connected.add(crew.endpoint_id)
        browser = Browser(client)
        _, browser.token = ctx.store.create_api_token(me.id, "cli")

        status, body, _ = await browser.post(f"/api/v1/crews/{crew.id}/access-token", {})

    assert status == 200, body
    assert set(body) == {"access_token", "expires_in", "renew_in_seconds", "endpoint_id"}
    assert body["expires_in"] == 300 and body["endpoint_id"] == crew.endpoint_id
    assert 225 <= body["renew_in_seconds"] <= 240
    # What the Crew checks it with: its own verifier, against this server's key set.
    key_set = json.dumps(ctx.signer.key_set()).encode()

    async def fetch(url: str) -> bytes:
        assert url == ctx.signer.issuer + "/.well-known/jwks.json"
        return key_set

    verifier = crew_access_token.AccessTokenVerifier(fetch=fetch, clock=clock)
    scope = crew_access_token.AccessScope(
        issuer=ctx.signer.issuer,
        region=ctx.signer.region,
        endpoint_id=crew.endpoint_id,
        crew_kind="team",
    )
    user = ids.relay_user_id(me.id)
    assert await verifier.verify(body["access_token"], scope=scope, user=user) == user


async def test_an_access_token_is_refused_when_the_crew_cannot_be_opened(
    tmp_path: Path, clock: Clock
) -> None:
    ctx = make_ctx(tmp_path, clock)
    async with running(ctx) as client:
        hub = FakeHub()
        ctx.hub = hub
        owner = add_api_member(ctx, "owner@corp.example")
        me = add_api_member(ctx, "me@corp.example")

        def crew(owner_id: str, *, desired: str = "running") -> str:
            made = ctx.store.create_crew(
                name="C", owner_id=owner_id, profile_id="std", max_per_owner=50
            )
            made = ctx.store.update_crew(made.id, desired=desired, state="running")
            assert made is not None
            return made.id

        not_shared = crew(owner.id)
        offline = crew(me.id)
        stopped = crew(me.id, desired="stopped")
        for crew_id in (not_shared, stopped):
            found = ctx.store.crew(crew_id)
            assert found is not None
            hub.connected.add(found.endpoint_id)
        browser = Browser(client)
        _, browser.token = ctx.store.create_api_token(me.id, "cli")
        answers = {}
        for crew_id in (not_shared, offline, stopped, "crw_nope"):
            status, body, _ = await browser.post(f"/api/v1/crews/{crew_id}/access-token", {})
            answers[crew_id] = (status, body["error"]["code"])

    assert answers[not_shared][0] == 404
    assert answers[offline] == (409, "crew_not_connected")
    assert answers[stopped] == (409, "crew_not_running")
    assert answers["crw_nope"][0] == 404


async def test_access_token_mints_are_rate_limited_per_member(tmp_path: Path, clock: Clock) -> None:
    ctx = make_ctx(tmp_path, clock)
    async with running(ctx) as client:
        hub = FakeHub()
        ctx.hub = hub
        me = add_api_member(ctx, "me@corp.example")
        made = ctx.store.create_crew(name="C", owner_id=me.id, profile_id="std", max_per_owner=50)
        made = ctx.store.update_crew(made.id, desired="running", state="running")
        assert made is not None
        hub.connected.add(made.endpoint_id)
        browser = Browser(client)
        _, browser.token = ctx.store.create_api_token(me.id, "cli")
        path = f"/api/v1/crews/{made.id}/access-token"
        for _ in range(MINT_LIMIT):
            status, _, _ = await browser.post(path, {})
            assert status == 200

        status, refusal, _ = await browser.post(path, {})
        assert (status, refusal["error"]["code"]) == (429, "rate_limited")
        assert 1 <= refusal["error"]["retry_after_seconds"] <= 60

        clock.now += 60
        status, _, _ = await browser.post(path, {})
        assert status == 200
