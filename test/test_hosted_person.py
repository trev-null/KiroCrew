"""A hosted Crew on each person: every turn runs on its sender's own Kiro key.

The Crew's half (``kiro_crew.hosted_person``): who sent a turn, fetching that
person's key from the server, the session env that carries it, the switch to a
new agent process when someone else writes in the chat, and the KAS spawn plan
signing in with that key. The server's half is test_private_crews_run_as_person;
the fetch is also run here against that server's real Crew-host API.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from private_crews_relay_helpers import Clock, RelayServer
from private_crews_relay_helpers import add_member as relay_member
from private_crews_relay_helpers import relay_context, running_crew
from real_session_manager import open_session, real_sessions

from kiro_crew import hosted_person as hp
from kiro_crew.dashboard.kiro_relay.caller import RelayCaller, RelayCallerKind
from kiro_crew.private_crews import run_as as rules
from kiro_crew.shared_crew import people
from kiro_crew.shared_crew.attribution import author_stamp
from kiro_crew.shared_crew.identity import local_operator_principal, relay_principal

OWNER = "m-" + "a" * 26
BOB = "m-" + "b" * 26
SERVER = "https://crews.example.com"
PERSON_ENV = {
    "KIROCREW_PRIVATE_CREWS_URL": SERVER,
    "KIROCREW_PRIVATE_CREWS_RUN_AS": f"person:{OWNER}",
}


@pytest.fixture(autouse=True)
def _fresh() -> Any:
    hp.reset_for_tests()
    yield
    hp.reset_for_tests()


def _teammate(member_id: str = BOB) -> Any:
    principal = relay_principal(RelayCaller(member_id, RelayCallerKind.TEAMMATE), "owner-subject")
    people.observe(principal)
    return principal


def _row(principal: Any) -> dict[str, Any]:
    return {"role": "user", "text": "hi", "meta": {"author": author_stamp(principal)}}


class FakeKeys(hp.PersonKeys):
    def __init__(self, keys: dict[str, str], *, fail: bool = False) -> None:
        super().__init__(SERVER, key=lambda: "pck_crew", send=self._send)
        self.keys = keys
        self.fail = fail
        self.asked: list[str] = []

    async def _send(self, url: str, crew_key: str, member_id: str) -> str:
        self.asked.append(member_id)
        if self.fail:
            raise OSError("unreachable")
        if member_id not in self.keys:
            raise hp.FetchRefused(403, hp.REASON_KEY_NOT_STORED)
        return self.keys[member_id]


# -- who and which key ---------------------------------------------------------------------


def test_only_a_crew_hosted_on_each_person_names_its_owner() -> None:
    assert hp.person_owner(PERSON_ENV) == OWNER
    assert hp.person_owner({**PERSON_ENV, "KIROCREW_PRIVATE_CREWS_RUN_AS": f"owner:{OWNER}"}) == ""
    assert hp.person_owner({"KIROCREW_PRIVATE_CREWS_RUN_AS": f"person:{OWNER}"}) == ""


def test_a_relayed_teammate_is_their_member_and_everyone_else_the_owner() -> None:
    from kiro_crew.shared_crew.attribution import message_author

    bob = _teammate()
    assert hp.turn_member(message_author(_row(bob)["meta"]), OWNER) == BOB
    local = local_operator_principal("owner-subject")
    assert hp.turn_member(message_author(_row(local)["meta"]), OWNER) == OWNER
    assert hp.turn_member(message_author(None), OWNER) == OWNER


def test_a_teammate_this_gateway_never_saw_is_refused_not_run_as_the_owner() -> None:
    from kiro_crew.shared_crew.attribution import message_author

    stamp = author_stamp(relay_principal(RelayCaller(BOB, RelayCallerKind.TEAMMATE), "o"))
    with pytest.raises(hp.PersonKeyUnavailable, match="Send your message again"):
        hp.turn_member(message_author({"author": stamp}), OWNER)


@pytest.mark.asyncio
async def test_a_key_is_kept_for_minutes_then_fetched_again() -> None:
    now = [0.0]
    keys = FakeKeys({BOB: "bob-key"})
    keys._monotonic = lambda: now[0]
    assert await keys.key_for(BOB) == "bob-key"
    assert await keys.key_for(BOB) == "bob-key"
    assert keys.asked == [BOB]
    now[0] = hp.KEY_TTL_SECONDS + 1
    keys.keys[BOB] = "bob-key-2"
    assert await keys.key_for(BOB) == "bob-key-2"
    assert keys.asked == [BOB, BOB]


@pytest.mark.asyncio
async def test_each_person_runs_on_their_own_key_and_never_on_another() -> None:
    keys = FakeKeys({OWNER: "ada-key", BOB: "bob-key"})
    assert await hp.person_env(BOB, OWNER, keys) == {hp.ENV_PERSON: BOB, "KIRO_API_KEY": "bob-key"}
    assert await hp.person_env(OWNER, OWNER, keys) == {
        hp.ENV_PERSON: OWNER,
        "KIRO_API_KEY": "ada-key",
    }
    # The owner without a stored key uses the sign-in inside the Crew, their own.
    assert await hp.person_env(OWNER, OWNER, FakeKeys({})) == {hp.ENV_PERSON: OWNER}
    assert await hp.person_env(OWNER, OWNER, FakeKeys({}, fail=True)) == {hp.ENV_PERSON: OWNER}
    # A teammate never falls back to it.
    with pytest.raises(hp.PersonKeyUnavailable, match="Store your Kiro API key"):
        await hp.person_env(BOB, OWNER, FakeKeys({OWNER: "ada-key"}))
    with pytest.raises(hp.PersonKeyUnavailable, match="could not be fetched"):
        await hp.person_env(BOB, OWNER, FakeKeys({}, fail=True))


# -- the turn ------------------------------------------------------------------------------


class RecordingSessions:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str, bool]] = []

    async def retire_unless_env(
        self, key: str, name: str, value: str, *, idle_resumes: bool = True
    ) -> bool:
        self.calls.append((key, name, value, idle_resumes))
        return False


@pytest.mark.asyncio
async def test_a_turn_elsewhere_is_left_alone() -> None:
    kwargs: dict[str, Any] = {"model": None}
    sessions = RecordingSessions()
    member = await hp.apply_turn_identity(
        sessions, "dash:1", _row(_teammate()), kwargs, environ={}, keys=FakeKeys({})
    )
    assert member == "" and kwargs == {"model": None} and sessions.calls == []


@pytest.mark.asyncio
async def test_a_teammates_turn_carries_their_key_and_switches_the_process() -> None:
    keys = FakeKeys({OWNER: "ada-key", BOB: "bob-key"})
    sessions = RecordingSessions()
    kwargs: dict[str, Any] = {"extra_env": {"OTHER": "1"}}
    owner_row = _row(local_operator_principal("owner-subject"))
    assert (
        await hp.apply_turn_identity(
            sessions, "dash:1", owner_row, kwargs, environ=PERSON_ENV, keys=keys
        )
        == OWNER
    )
    assert kwargs["extra_env"] == {"OTHER": "1", hp.ENV_PERSON: OWNER, "KIRO_API_KEY": "ada-key"}
    kwargs = {}
    await hp.apply_turn_identity(
        sessions, "dash:1", _row(_teammate()), kwargs, environ=PERSON_ENV, keys=keys
    )
    assert kwargs["extra_env"] == {hp.ENV_PERSON: BOB, "KIRO_API_KEY": "bob-key"}
    await hp.apply_turn_identity(
        sessions, "dash:1", _row(_teammate()), {}, environ=PERSON_ENV, keys=keys
    )
    # A chat seen first here keeps no resume pointer; the same person's next turn does.
    assert sessions.calls == [
        ("dash:1", hp.ENV_PERSON, OWNER, False),
        ("dash:1", hp.ENV_PERSON, BOB, False),
        ("dash:1", hp.ENV_PERSON, BOB, True),
    ]


@pytest.mark.asyncio
async def test_another_persons_turn_gets_a_new_process_on_their_account() -> None:
    mgr = real_sessions()
    try:
        ada = {hp.ENV_PERSON: OWNER, "KIRO_API_KEY": "ada-key"}
        bob = {hp.ENV_PERSON: BOB, "KIRO_API_KEY": "bob-key"}
        key = await open_session(mgr, "dash:chat", extra_env=ada)
        first = mgr._sessions[key].provider
        # The same person keeps the process.
        assert await mgr.retire_unless_env(key, hp.ENV_PERSON, OWNER) is False
        assert mgr._sessions[key].retire_on_identity_change is False
        # Someone else retires it, and the next claim starts theirs.
        assert await mgr.retire_unless_env(key, hp.ENV_PERSON, BOB) is True
        assert mgr._sessions[key].retire_on_identity_change is True
        _client, is_new, _resumed = await mgr.get_or_create(key, extra_env=bob)
        mgr.release(key)
        assert is_new is True
        assert mgr._sessions[key].provider is not first
        assert mgr._sessions[key].extra_env == bob
    finally:
        await mgr.close_all()


# -- the spawn -----------------------------------------------------------------------------


def test_the_spawn_signs_in_with_a_persons_key_only() -> None:
    assert hp.overlay_key_signs_in({hp.ENV_PERSON: BOB, "KIRO_API_KEY": "bob-key"}) is True
    # The owner without a key: the Crew's own sign-in answers.
    assert hp.overlay_key_signs_in({hp.ENV_PERSON: OWNER}) is False
    assert hp.overlay_key_signs_in({"KIRO_API_KEY": "some-key"}) is False


# -- against the server --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_fetch_speaks_the_servers_own_operation(tmp_path: Path) -> None:
    async with RelayServer(relay_context(tmp_path, Clock())) as server:
        store = server.ctx.store
        ada = relay_member(store, "ada")
        bob = relay_member(store, "bob")
        crew = store.update_crew(running_crew(store, ada).id, run_as="person")
        store.add_share(crew.id, "member", bob.id, ada.id)
        rules.store_member_key(server.ctx, bob, "bob-kiro-key-value")
        crew_key = store.rotate_crew_key(crew.id)
        keys = hp.PersonKeys(server.base, key=lambda: crew_key)
        assert await keys.key_for(bob.id) == "bob-kiro-key-value"
        # Stored none: the owner's own turns then use the Crew's sign-in.
        assert await keys.key_for(ada.id) == ""
        with pytest.raises(hp.FetchRefused) as refused:
            await keys.key_for("m-" + "c" * 26)
        assert refused.value.reason == rules.KEY_NOT_MEMBER
