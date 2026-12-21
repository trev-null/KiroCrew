"""Private Shared Crews core: the config reader, the ids and the records."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest

from kiro_crew.private_crews import ids
from kiro_crew.private_crews.config import (
    RETIRED_KEYS,
    ConfigError,
    parse_config,
    resolve_secret,
)
from kiro_crew.private_crews.store import MAX_TOKENS_PER_MEMBER, Store, StoreError

ISSUER = "https://crews.example.com"


class Clock:
    def __init__(self, now: float = 1_800_000_000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def minimal(**over: Any) -> dict[str, Any]:
    raw: dict[str, Any] = {
        "public_url": ISSUER,
        "auth": {
            "providers": [
                {
                    "id": "okta",
                    "issuer": "https://example.okta.com",
                    "client_id": "abc",
                    "client_secret": "env:OKTA_SECRET",
                }
            ]
        },
    }
    raw.update(over)
    return raw


# -- config ----------------------------------------------------------------------------


def test_minimal_config_takes_its_defaults(tmp_path: Path) -> None:
    cfg = parse_config(minimal(), tmp_path)
    assert cfg.public_url == ISSUER
    assert cfg.hosted_ui is True
    assert not cfg.auth.dev_login


@pytest.mark.parametrize(
    "change, field",
    [
        ({"public_url": "http://crews.example.com"}, "public_url"),
        ({"public_url": "https://crews.example.com/path"}, "public_url"),
        ({"surprise": 1}, "unknown keys"),
        ({"auth": {"providers": [], "local_login": False}}, "auth.providers"),
        ({"auth": {"providers": [], "dev_login": True}}, "auth.dev_login"),
        ({"tls": {"cert": "/x"}}, "tls.cert"),
        ({"branding": {"accent_color": "red"}}, "branding.accent_color"),
        ({"trusted_proxies": ["nope"]}, "trusted_proxies"),
    ],
)
def test_a_bad_setting_is_refused_by_name(tmp_path: Path, change: dict, field: str) -> None:
    with pytest.raises(ConfigError, match=field.split(".")[0]):
        parse_config(minimal(**change), tmp_path)


@pytest.mark.parametrize("reserved", ["local", "dev"])
def test_an_oidc_provider_cannot_take_a_reserved_id(tmp_path: Path, reserved: str) -> None:
    # The member id hashes (provider, issuer, subject): a provider named "local"
    # whose issuer is "local" would sign its users in as the local accounts.
    raw = minimal()
    raw["auth"]["providers"][0]["id"] = reserved
    with pytest.raises(ConfigError, match="reserved"):
        parse_config(raw, tmp_path)


def test_a_secret_is_never_inline(tmp_path: Path) -> None:
    raw = minimal()
    raw["auth"]["providers"][0]["client_secret"] = "s3cr3t-value"
    with pytest.raises(ConfigError, match="reference"):
        parse_config(raw, tmp_path)


def test_the_hosted_crews_settings_still_load_and_are_ignored(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """An upgraded server.json starts: each retired key is logged, never refused."""
    old = {
        "crew_domain": "not a domain",
        "region": "us-east-1",
        "sandboxes": {"profiles": [{"id": "k8s", "backend": "kubernetes"}]},
        "limits": {"crews_per_member": 3},
        "run_as": {"service_accounts": [{"id": "bot", "env": {"K": "inline"}}]},
    }
    assert set(old) == set(RETIRED_KEYS)
    with caplog.at_level(logging.WARNING, logger="kiro_crew.private_crews.config"):
        cfg = parse_config(minimal(**old), tmp_path)
    assert cfg.public_url == ISSUER
    for key in RETIRED_KEYS:
        assert key in caplog.text


def test_dev_login_is_loopback_only(tmp_path: Path) -> None:
    cfg = parse_config(
        minimal(public_url="http://127.0.0.1:8443", auth={"dev_login": True}), tmp_path
    )
    assert cfg.auth.dev_login and cfg.is_loopback


def test_resolve_secret_reads_env_and_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PC_TEST_SECRET", " value ")
    assert resolve_secret("env:PC_TEST_SECRET") == "value"
    secret = tmp_path / "s"
    secret.write_text("from-file\n", encoding="utf-8")
    assert resolve_secret(f"file:{secret}") == "from-file"
    monkeypatch.delenv("PC_TEST_SECRET")
    with pytest.raises(ConfigError, match="PC_TEST_SECRET"):
        resolve_secret("env:PC_TEST_SECRET")


# -- ids --------------------------------------------------------------------------------


def test_member_ids_are_stable_and_opaque() -> None:
    a = ids.member_id_for("okta", "https://i", "00u1")
    assert a == ids.member_id_for("okta", "https://i", "00u1")
    assert a != ids.member_id_for("entra", "https://i", "00u1")
    # Length-prefixed parts: moving a character between parts is another person.
    assert ids.member_id_for("ab", "c", "d") != ids.member_id_for("a", "bc", "d")
    assert ids.MEMBER_ID_RE.fullmatch(a)
    assert "00u1" not in a


# -- store ------------------------------------------------------------------------------


@pytest.fixture()
def store(tmp_path: Path) -> Store:
    s = Store(tmp_path / "state.db", clock=Clock())
    yield s
    s.close()


def _member(store: Store, subject: str, *, groups: tuple[str, ...] = (), admin: bool = False):
    return store.upsert_member(
        provider="okta",
        issuer="https://example.okta.com",
        subject=subject,
        email=f"{subject}@example.com",
        name=subject.title(),
        groups=groups,
        make_admin=admin,
    )


def test_a_member_holds_at_most_the_token_limit(store: Store) -> None:
    ana = _member(store, "ana")
    for n in range(MAX_TOKENS_PER_MEMBER):
        store.create_api_token(ana.id, f"t{n}")
    with pytest.raises(StoreError) as refused:
        store.create_api_token(ana.id, "one more")
    assert refused.value.code == "token_limit"
    assert len(store.api_tokens(ana.id)) == MAX_TOKENS_PER_MEMBER
    store.create_api_token(_member(store, "bo").id, "another person's")


def test_the_last_admin_cannot_be_demoted_or_disabled(store: Store) -> None:
    admin = _member(store, "ana", admin=True)
    for change in (
        lambda: store.set_member_role(admin.id, "member"),
        lambda: store.set_member_status(admin.id, "disabled"),
    ):
        with pytest.raises(StoreError) as refused:
            change()
        assert refused.value.code == "last_admin"


def test_a_disabled_member_loses_their_sessions_and_tokens(store: Store) -> None:
    _member(store, "boss", admin=True)
    bo = _member(store, "bo")
    session, _csrf = store.create_web_session(bo.id, 3600)
    _, token = store.create_api_token(bo.id, "ci")
    store.set_member_status(bo.id, "disabled")
    assert store.web_session(session) is None
    # The token stays, but every request reads the status, so it opens nothing.
    holder = store.member_for_api_token(token)
    assert holder is not None and not holder.is_active


def test_secrets_are_stored_as_digests_only(store: Store, tmp_path: Path) -> None:
    owner = _member(store, "ana", admin=True)
    _, token = store.create_api_token(owner.id, "ci")
    registration = store.create_registration_token(owner.id, (), 600)
    _, runner_token = store.register_runner(registration, name="r", labels=(), capacity=1, info={})
    session, _csrf = store.create_web_session(owner.id, 3600)
    store.close()
    raw = (tmp_path / "state.db").read_bytes()
    for secret in (token, registration, runner_token, session):
        assert secret.encode() not in raw


def test_a_registration_token_registers_one_runner(store: Store) -> None:
    admin = _member(store, "ana", admin=True)
    token = store.create_registration_token(admin.id, ("gpu", "linux"), 600)
    runner, secret = store.register_runner(token, name="r1", labels=("linux",), capacity=4, info={})
    assert runner.labels == ("linux",)
    assert store.runner_for_token(secret).id == runner.id
    with pytest.raises(StoreError):
        store.register_runner(token, name="r2", labels=(), capacity=1, info={})


def test_runner_work_is_claimed_once_and_superseded_by_newer_work(store: Store) -> None:
    admin = _member(store, "ana", admin=True)
    runner, _ = store.register_runner(
        store.create_registration_token(admin.id, (), 600), name="r", labels=(), capacity=1, info={}
    )
    store.enqueue_work(runner.id, "l-1", "lease_start", {})
    newer = store.enqueue_work(runner.id, "l-1", "lease_end", {})
    claimed = store.claim_work(runner.id)
    assert [w.id for w in claimed] == [newer]
    assert store.claim_work(runner.id) == []
    done = store.finish_work(runner.id, newer, True, {"ok": True})
    assert done is not None and done.state == "done"


def test_the_token_source_step_finds_earlier_connected_tokens_by_their_audit_row(
    tmp_path: Path,
) -> None:
    import sqlite3

    from kiro_crew.private_crews.store import API_TOKEN_SOURCE_SCHEMA, DB_FILE, MIGRATIONS

    step = MIGRATIONS.index(API_TOKEN_SOURCE_SCHEMA)
    db = sqlite3.connect(tmp_path / DB_FILE)
    db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    for script in MIGRATIONS[:step]:
        db.executescript(script)
    db.execute("INSERT INTO meta VALUES ('schema', ?)", (str(step),))
    db.execute(
        "INSERT INTO members (id, provider, issuer, subject, created_at, last_seen_at)"
        " VALUES ('m1', 'dev', 'dev', 'ada', 1, 1)"
    )
    for token_id, name in (("t1", "Kiro Crew on laptop"), ("t2", "ci")):
        db.execute(
            "INSERT INTO api_tokens (id, member_id, name, digest, created_at)"
            " VALUES (?, 'm1', ?, ?, 1)",
            (token_id, name, "digest-" + token_id),
        )
    db.execute(
        "INSERT INTO audit (at, actor, action, target, detail_json)"
        " VALUES (1, 'm1', 'token.create', 't1', '{\"via\": \"connect\"}')"
    )
    db.execute(
        "INSERT INTO audit (at, actor, action, target, detail_json)"
        " VALUES (1, 'm1', 'token.create', 't2', '{}')"
    )
    db.commit()
    db.close()
    store = Store.open(tmp_path)
    try:
        assert {t.id: (t.source, t.platform) for t in store.api_tokens("m1")} == {
            "t1": ("connect", ""),
            "t2": ("key", ""),
        }
    finally:
        store.close()
