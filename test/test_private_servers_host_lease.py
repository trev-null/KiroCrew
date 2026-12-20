"""The Crew's lease client for a Private Shared Crews server (``private_servers.host_lease``).

A separate client from the Kiro lease client: it calls the server's own Crew-host
API and nothing shaped like the Kiro control plane, and the relay provider picks
it (and offers the server's drain extension) only for ``tunnel.relay_private_server_url``.
"""

from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Optional

import pytest
import pytest_asyncio
from aiohttp import web
from aiohttp.test_utils import TestServer

from kiro_crew.private_servers.crew_host_contract import (
    CODE_LEASE_HELD,
    CODE_NOT_GRANTED,
    LEASE_PATH,
    RELEASE_PATH,
)
from kiro_crew.private_servers.host_lease import (
    PrivateServerHostTokenSource,
    server_url_problem,
)
from kiro_crew.relay_client import provider as provider_module
from kiro_crew.relay_client.lease import LeaseHostTokenSource
from kiro_crew.relay_client.provider import (
    RelaySettings,
    RelaySettingsError,
    RelayTunnelProvider,
    lease_token_source,
)
from kiro_crew.relay_client.token_source import HostTokenRetryLater, HostTokenUnavailable

pytestmark = pytest.mark.asyncio

KEY = "pck_" + "k" * 43
ENDPOINT = "a" * 26


def host_token(lifetime: int = 300) -> str:
    def part(doc: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(doc).encode()).decode().rstrip("=")

    claims = {"iat": 1_800_000_000, "exp": 1_800_000_000 + lifetime, "kind": "team"}
    return f"{part({'alg': 'ES256'})}.{part(claims)}.sig"


def lease_answer(**over: Any) -> dict[str, Any]:
    answer = {
        "endpoint_id": ENDPOINT,
        "connect_url": "ws://127.0.0.1:9/crew-host/v1/connect",
        "crew_url": f"https://{ENDPOINT}.crews.localhost",
        "lease_expires_at": 1_800_000_300,
        "renew_in_seconds": 60,
        "host_token": host_token(),
        "host_token_expires_at": 1_800_000_300,
    }
    answer.update(over)
    return answer


class FakeServer:
    """The server's Crew-host API on loopback, answering what the test queued."""

    def __init__(self) -> None:
        self.answers: list[tuple[int, Any]] = []
        self.calls: list[dict[str, Any]] = []
        self._server: Optional[TestServer] = None

    @property
    def url(self) -> str:
        assert self._server is not None
        return f"http://127.0.0.1:{self._server.port}"

    def queue(self, status: int, body: Any) -> None:
        self.answers.append((status, body))

    async def __aenter__(self) -> "FakeServer":
        app = web.Application()
        app.router.add_post(LEASE_PATH, self._lease)
        app.router.add_post(RELEASE_PATH, self._release)
        self._server = TestServer(app, host="127.0.0.1", port=0)
        await self._server.start_server()
        return self

    async def __aexit__(self, *exc: Any) -> None:
        if self._server is not None:
            await self._server.close()

    async def _record(self, request: web.Request) -> None:
        self.calls.append(
            {
                "path": request.path,
                "headers": dict(request.headers),
                "body": json.loads(await request.read()),
            }
        )

    async def _lease(self, request: web.Request) -> web.Response:
        await self._record(request)
        status, body = self.answers.pop(0) if self.answers else (500, {})
        return web.json_response(body, status=status)

    async def _release(self, request: web.Request) -> web.Response:
        await self._record(request)
        return web.json_response({})


async def _parked(delay: float) -> None:
    await asyncio.Event().wait()


@pytest_asyncio.fixture
async def server():
    async with FakeServer() as srv:
        yield srv


def source_for(server: FakeServer, tmp_path: Path) -> PrivateServerHostTokenSource:
    return PrivateServerHostTokenSource(
        server_url=server.url,
        credential="secret://private-crews-crew-key",
        read_credential=lambda _ref: KEY,
        home=tmp_path,
        sleep=_parked,
    )


async def test_a_lease_hands_the_relay_client_its_host_token(
    server: FakeServer, tmp_path: Path
) -> None:
    server.queue(200, lease_answer())
    source = source_for(server, tmp_path)
    try:
        credential = await source.current()
    finally:
        await source.aclose()

    assert credential.host_url == "ws://127.0.0.1:9/crew-host/v1/connect"
    assert credential.crew_url == f"https://{ENDPOINT}.crews.localhost"
    # A loopback http server is a --dev server: the Crew adds the http origin too.
    assert credential.loopback_http is True
    renew, release = server.calls
    assert renew["path"] == LEASE_PATH and release["path"] == RELEASE_PATH
    assert renew["body"]["want_host_token"] is True
    assert renew["body"]["instance_id"] == release["body"]["instance_id"]
    for call in server.calls:
        headers = call["headers"]
        assert headers["Authorization"] == f"Bearer {KEY}"
        assert headers["Content-Type"] == "application/json"
        # Nothing Kiro-control-plane shaped goes to a private server.
        assert "X-Amz-Target" not in headers and "TokenType" not in headers


async def test_a_refused_key_stops_the_renewals(server: FakeServer, tmp_path: Path) -> None:
    server.queue(401, {"error": {"code": "unauthenticated"}, "code": "unauthenticated"})
    source = source_for(server, tmp_path)
    try:
        with pytest.raises(HostTokenUnavailable):
            await source.current()
        assert source.stopped_reason
        with pytest.raises(HostTokenUnavailable):
            await source.renew(host_token_requested=True)
    finally:
        await source.aclose()
    assert [c["path"] for c in server.calls] == [LEASE_PATH, RELEASE_PATH]


async def test_a_crew_that_may_not_run_waits_as_cannot_host_yet(
    server: FakeServer, tmp_path: Path
) -> None:
    server.queue(403, {"error": {"code": CODE_NOT_GRANTED}, "code": CODE_NOT_GRANTED})
    source = source_for(server, tmp_path)
    try:
        with pytest.raises(HostTokenRetryLater) as refused:
            await source.current()
        assert refused.value.cannot_host_yet is True
        # Held: the next ask does not call the server again.
        with pytest.raises(HostTokenRetryLater):
            await source.current()
    finally:
        await source.aclose()
    assert [c["path"] for c in server.calls].count(LEASE_PATH) == 1


async def test_a_held_lease_waits_for_the_servers_retry_after(
    server: FakeServer, tmp_path: Path
) -> None:
    refusal = {"code": CODE_LEASE_HELD, "retry_after_seconds": 40}
    server.queue(409, {"error": refusal, "code": CODE_LEASE_HELD})
    source = source_for(server, tmp_path)
    try:
        with pytest.raises(HostTokenRetryLater) as refused:
            await source.current()
        assert "another instance" in str(refused.value)
        assert refused.value.cannot_host_yet is False
        wait = source._hold_until - source._monotonic()
        assert 39 <= wait <= 40 * 1.2 + 1
    finally:
        await source.aclose()


@pytest.mark.parametrize(
    "status, body",
    [(500, {}), (200, {"endpoint_id": "x"}), (200, lease_answer(connect_url="http://evil"))],
)
async def test_a_failed_or_unusable_answer_backs_off(
    server: FakeServer, tmp_path: Path, status: int, body: Any
) -> None:
    server.queue(status, body)
    source = source_for(server, tmp_path)
    try:
        with pytest.raises(HostTokenRetryLater):
            await source.current()
        assert not source.stopped_reason
    finally:
        await source.aclose()


@pytest.mark.parametrize(
    "url, ok",
    [
        ("https://crews.example.com", True),
        ("https://crews.example.com:8443", True),
        ("http://127.0.0.1:8470", True),
        ("http://localhost:8470", True),
        ("http://crews.example.com", False),
        ("https://crews.example.com/cps", False),
        ("https://user@crews.example.com", False),
        ("ftp://crews.example.com", False),
        ("https://", False),
    ],
)
async def test_only_a_servers_https_origin_or_a_loopback_dev_server_gets_the_key(
    url: str, ok: bool
) -> None:
    assert (server_url_problem(url) is None) is ok


# -- the provider picks it ------------------------------------------------------------


def _settings(**tunnel: Any) -> RelaySettings:
    base = {"relay_enabled": True, "relay_lease_token_type": "API_KEY"}
    base.update(tunnel)
    return RelaySettings.from_config(SimpleNamespace(tunnel=SimpleNamespace(**base)))


async def test_a_private_server_url_selects_the_private_client() -> None:
    settings = _settings(
        relay_private_server_url="https://crews.example.com",
        relay_lease_credential="secret://private-crews-crew-key",
    )
    settings.validate()
    assert not settings.uses_built_in_lease
    assert isinstance(lease_token_source(settings), PrivateServerHostTokenSource)

    kiro = _settings(relay_lease_credential="secret://crew-key")
    assert isinstance(lease_token_source(kiro), LeaseHostTokenSource)


@pytest.mark.parametrize(
    "tunnel",
    [
        {"relay_private_server_url": "http://crews.example.com"},
        {
            "relay_private_server_url": "https://crews.example.com",
            "relay_lease_credential": "the-key-itself",
        },
    ],
)
async def test_a_bad_private_server_setting_is_refused(tunnel: dict[str, Any]) -> None:
    tunnel.setdefault("relay_lease_credential", "secret://private-crews-crew-key")
    with pytest.raises(RelaySettingsError):
        _settings(**tunnel).validate()


class _Client:
    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs
        self.running = False

    def register_callbacks(self, **_: Any) -> None:
        return None

    async def start(self) -> None:
        self.running = True

    async def stop(self) -> None:
        self.running = False


@pytest.mark.parametrize("private", [True, False])
async def test_the_drain_is_offered_only_to_a_private_servers_relay(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private: bool
) -> None:
    async def drain(seconds: int, reason: str) -> str:
        return "drained"

    monkeypatch.setattr(provider_module, "_gateway_drain", drain)
    tunnel: dict[str, Any] = {"relay_lease_credential": "secret://private-crews-crew-key"}
    if private:
        tunnel["relay_private_server_url"] = "https://crews.example.com"
    settings = _settings(**tunnel)
    made: list[_Client] = []

    def factory(**kwargs: Any) -> _Client:
        made.append(_Client(**kwargs))
        return made[-1]

    class _Ingress:
        async def aclose(self) -> None:
            return None

    provider = RelayTunnelProvider(
        settings,
        token_source=lease_token_source(settings),
        ingress_factory=_Ingress,  # type: ignore[arg-type]
        client_version="0.0.0-test",
        client_factory=factory,  # type: ignore[arg-type]
    )
    await provider.start()
    try:
        assert len(made) == 1
        assert (made[0].kwargs.get("drain") is drain) is private
    finally:
        await provider.stop()
