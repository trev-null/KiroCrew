"""A hosted Crew's lease on the Private Shared Crews server that launched it.

The host token source (``relay_client.token_source.HostTokenSource``) a Crew uses
when ``tunnel.relay_private_server_url`` names its server. It is a separate client
from the Kiro lease client (``relay_client.lease``): it calls only the server's own
Crew-host API (:mod:`.crew_host_contract`), with the crew key as bearer, and the Kiro
control plane's service never sees it. The relay client then dials the
``connect_url`` each lease answer names with the host token it carries.

Calls are made the way the Kiro lease client makes its own: no credential from the
environment (``trust_env=False``), a proxy only when the environment names one, no
redirect followed, at most :data:`CALL_TIMEOUT_SECONDS`, an answer read to
:data:`ANSWER_MAX_BYTES`. The crew key is read for each call from its reference
(``secret://NAME``) and never logged. The instance ID is the Crew's own, kept across
restarts (``relay_client.lease.crew_instance_id``), so a restarted Crew takes its
lease back at once.

What each answer does:

* 200: the lease is held. A new host token goes to the relay client; the next
  renewal is due after ``renew_in_seconds``.
* 401 ``unauthenticated``: the key is not one the server takes: renewals stop.
* 403 ``crew_not_granted``: the Crew may not run now (stopped, its key rotated,
  its owner disabled); asked again every :data:`NOT_GRANTED_RECHECK_SECONDS`.
* 409 ``lease_held``: another instance holds the lease; asked again after its
  ``retry_after_seconds``, with a little jitter.
* anything else, or no answer: the reconnect backoff steps.

A Crew leasing here also agrees the server's drain extension
(``relay_client.protocol.FEATURE_CREW_DRAIN``): the relay provider offers it only
over this source (:attr:`PrivateServerHostTokenSource.offers_drain`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import random
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, NoReturn, Optional, TypeGuard
from urllib.parse import urlsplit

import aiohttp

from kiro_crew.private_servers.crew_host_contract import (
    CODE_LEASE_HELD,
    CODE_NOT_GRANTED,
    LEASE_PATH,
    RELEASE_PATH,
)
from kiro_crew.relay_client.backoff import Backoff
from kiro_crew.relay_client.connection import env_proxy_for
from kiro_crew.relay_client.lease import (
    LeaseCredentialError,
    LeaseCredentialReferenceError,
    crew_instance_id,
    read_lease_credential,
    token_lifetime,
)
from kiro_crew.relay_client.protocol import (
    ENDPOINT_ID_RE,
    crew_url_problem,
    host_url_problem,
    is_loopback_host,
)
from kiro_crew.relay_client.token_source import (
    HOST_TOKEN_NOT_ISSUED_YET,
    ConnectedPeople,
    HostCredential,
    HostTokenRetryLater,
    HostTokenUnavailable,
    NewTokenCallback,
    RelayConnected,
)

logger = logging.getLogger(__name__)

CALL_TIMEOUT_SECONDS = 15.0
#: A release at stop is best effort: the lease lapses on its own anyway.
RELEASE_TIMEOUT_SECONDS = 1.5
ANSWER_MAX_BYTES = 64 * 1024
#: The renewal interval when an answer names none, and the bounds on one it names.
RENEW_DEFAULT_SECONDS = 60.0
RENEW_MIN_SECONDS = 5.0
RENEW_MAX_SECONDS = 240.0
#: A host token is used until this long before it runs out.
TOKEN_EXPIRY_MARGIN_SECONDS = 5.0
#: How often a Crew the server will not run now asks again.
NOT_GRANTED_RECHECK_SECONDS = 60.0
#: The wait after ``lease_held``: the server's ``retry_after_seconds``, stretched by
#: up to this fraction and clamped, so instances racing for a lease do not collide.
TAKEOVER_WAIT_JITTER = 0.2
TAKEOVER_WAIT_MIN_SECONDS = 1.0
TAKEOVER_WAIT_MAX_SECONDS = 330.0
USER_AGENT = "kiro-crew-private-host/1"


def server_url_problem(url: str) -> Optional[str]:
    """Why the crew key must not go to *url*, or ``None``: the server's origin.

    ``https://`` with a host and nothing after it, or ``http://`` on this machine's
    loopback (a ``--dev`` server).
    """
    try:
        parts = urlsplit(url)
        host = parts.hostname
        parts.port  # raises ValueError for a port that is not a number
    except ValueError:
        return "the private server URL does not parse"
    if not host or parts.username is not None or parts.password is not None:
        return "the private server URL must name a host"
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return "the private server URL must be the server's origin, with no path"
    if parts.scheme == "https":
        return None
    if parts.scheme == "http" and is_loopback_host(host):
        return None
    return "the private server URL must be https:// (http:// only on this machine's loopback)"


class _Unusable(Exception):
    """An answer field this client cannot use; the message names the field only."""


@dataclass(frozen=True)
class LeaseAnswer:
    """A lease answer, checked."""

    endpoint_id: str
    connect_url: str
    crew_url: str
    renew_in: float
    host_token: Optional[str] = None


def _is_number(value: Any) -> TypeGuard[float]:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def parse_answer(body: Any) -> LeaseAnswer:
    """Check a lease answer; raise :class:`_Unusable` naming the bad field.

    ``connect_url`` carries the host token as its bearer, so it is ``wss://``, or
    ``ws://`` only on this machine's loopback (``protocol.host_url_problem``).
    """
    if not isinstance(body, dict):
        raise _Unusable("body")
    endpoint = body.get("endpoint_id")
    if not isinstance(endpoint, str) or not ENDPOINT_ID_RE.match(endpoint):
        raise _Unusable("endpoint_id")
    connect = body.get("connect_url")
    if not isinstance(connect, str) or host_url_problem(connect) is not None:
        raise _Unusable("connect_url")
    crew_url = body.get("crew_url")
    if not isinstance(crew_url, str) or crew_url_problem(crew_url) is not None:
        raise _Unusable("crew_url")
    renew = body.get("renew_in_seconds")
    if renew is None:
        renew_in = RENEW_DEFAULT_SECONDS
    elif _is_number(renew) and renew > 0:
        renew_in = min(max(float(renew), RENEW_MIN_SECONDS), RENEW_MAX_SECONDS)
    else:
        raise _Unusable("renew_in_seconds")
    token = body.get("host_token")
    if token is not None and (not isinstance(token, str) or not token):
        raise _Unusable("host_token")
    return LeaseAnswer(
        endpoint_id=endpoint,
        connect_url=connect,
        crew_url=crew_url,
        renew_in=renew_in,
        host_token=token,
    )


def _error(payload: Any) -> tuple[str, dict[str, Any]]:
    """A refusal's ``code`` and its ``error`` object, ``("", {})`` for a body with none."""
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return "", {}
    code = error.get("code")
    return (code if isinstance(code, str) and len(code) <= 64 else ""), error


class _Stop(Exception):
    """Renewals are over until Remote Control restarts."""


class _Later(Exception):
    """No answer this time; the schedule says when to try again."""

    def __init__(self, message: str, *, cannot_host_yet: bool = False) -> None:
        super().__init__(message)
        self.cannot_host_yet = cannot_host_yet


class _Unreachable(Exception):
    """No answer from the server."""


def _never_connected() -> bool:
    return False


def _nobody() -> int:
    return 0


Sleep = Callable[[float], Any]


class PrivateServerHostTokenSource:
    """Holds this Crew's lease on its Private Shared Crews server."""

    #: The relay this source leases from agrees the server's drain extension.
    offers_drain = True

    def __init__(
        self,
        *,
        server_url: str,
        credential: str,
        home: Optional[Path] = None,
        read_credential: Optional[Callable[[str], str]] = None,
        rng: Optional[random.Random] = None,
        sleep: Sleep = asyncio.sleep,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._server_url = server_url.rstrip("/")
        self._credential_ref = credential
        self._home = home
        self._read_credential = read_credential or (
            lambda ref: read_lease_credential(ref, home=self._home)
        )
        # A ``--dev`` server on loopback serves the Crew's own URL over http too.
        parts = urlsplit(self._server_url)
        self._loopback_http = parts.scheme == "http" and is_loopback_host(parts.hostname or "")
        self._rng = rng or random.Random()
        self._sleep = sleep
        self._monotonic = monotonic
        self._backoff = Backoff(rng=self._rng)
        self._lock = asyncio.Lock()
        self._wake = asyncio.Event()
        self._session: Optional[aiohttp.ClientSession] = None
        self._timer: Optional[asyncio.Task[None]] = None
        self._callback: Optional[NewTokenCallback] = None
        self._instance_id: Optional[str] = None
        self._endpoint_id = ""
        self._held: Optional[HostCredential] = None
        self._held_until = 0.0
        self._next_at = 0.0
        self._hold_until = 0.0
        self._hold_reason = ""
        self._hold_cannot_host_yet = False
        self._said = ""
        self._stopped = ""

    def __repr__(self) -> str:
        return f"PrivateServerHostTokenSource(url={self._server_url!r})"

    @property
    def stopped_reason(self) -> str:
        return self._stopped

    @property
    def endpoint_id(self) -> str:
        """The endpoint ID the server last gave this Crew, or "" before an answer."""
        return self._endpoint_id

    # ── HostTokenSource ──

    async def current(self) -> HostCredential:
        held = self._usable()
        if held is not None:
            return held
        return await self._renew_for_client(want_host_token=True, reuse_held=True)

    async def renew(self, *, host_token_requested: bool) -> HostCredential:
        return await self._renew_for_client(want_host_token=host_token_requested, reuse_held=False)

    def on_new_token(self, callback: Optional[NewTokenCallback]) -> None:
        self._callback = callback

    def track_relay(
        self,
        connected: Optional[RelayConnected],
        people: Optional[ConnectedPeople] = None,
    ) -> None:
        # The server sees the host connection itself; a renewal reports nothing.
        return None

    def relay_ready(self) -> None:
        return None

    async def aclose(self) -> None:
        """End the renewals and the lease, and forget its state."""
        timer, self._timer = self._timer, None
        if timer is not None:
            timer.cancel()
            await asyncio.gather(timer, return_exceptions=True)
        instance_id, self._instance_id = self._instance_id, None
        self._callback = None
        self._held = None
        self._held_until = self._next_at = self._hold_until = 0.0
        self._hold_reason = self._stopped = self._said = ""
        self._hold_cannot_host_yet = False
        self._backoff.reset()
        try:
            if instance_id is not None:
                await self._release(instance_id)
        finally:
            session, self._session = self._session, None
            if session is not None:
                await session.close()

    # ── calls ──

    def _usable(self) -> Optional[HostCredential]:
        if self._held is not None and self._monotonic() < self._held_until:
            return self._held
        return None

    async def _renew_for_client(self, *, want_host_token: bool, reuse_held: bool) -> HostCredential:
        async with self._lock:
            if reuse_held:
                held = self._usable()
                if held is not None:
                    return held
            elif want_host_token:
                # The client holds no usable token, so the one held here is no use either.
                self._held = None
            try:
                await self._call(want_host_token or self._usable() is None)
            except _Stop as exc:
                raise HostTokenUnavailable(str(exc)) from None
            except _Later as exc:
                raise HostTokenRetryLater(str(exc), cannot_host_yet=exc.cannot_host_yet) from None
            finally:
                self._ensure_timer()
            held = self._usable()
        if held is None:
            raise HostTokenRetryLater(HOST_TOKEN_NOT_ISSUED_YET)
        return held

    async def _key(self) -> str:
        try:
            return await asyncio.to_thread(self._read_credential, self._credential_ref)
        except LeaseCredentialReferenceError as exc:
            self._stop(f"tunnel.relay_lease_credential names no credential: {exc}")
        except LeaseCredentialError as exc:
            self._back_off(f"the Crew's key could not be read: {exc}")

    async def _call(self, want_host_token: bool) -> None:
        """One lease renewal, with its outcome applied. The lock is held."""
        if self._stopped:
            raise _Stop(self._stopped)
        now = self._monotonic()
        if now < self._hold_until:
            raise _Later(
                f"{self._hold_reason}; next try in {self._hold_until - now:.0f}s",
                cannot_host_yet=self._hold_cannot_host_yet,
            )
        problem = server_url_problem(self._server_url)
        if problem is not None:
            self._stop(f"tunnel.relay_private_server_url: {problem}")
        key = await self._key()
        if self._instance_id is None:
            home = self._home if self._home is not None else _data_home()
            try:
                self._instance_id = await asyncio.to_thread(crew_instance_id, home)
            except OSError as exc:
                self._back_off(f"the Crew's instance ID could not be read ({type(exc).__name__})")
        body = {"instance_id": self._instance_id, "want_host_token": want_host_token}
        try:
            status, payload = await self._post(LEASE_PATH, key, body)
        except _Unreachable as exc:
            self._back_off(str(exc))
        arrived = self._monotonic()
        if status == 200:
            try:
                answer = parse_answer(payload)
            except _Unusable as exc:
                self._back_off(f"the private server's lease answer has no usable {exc}")
            self._apply(answer, arrived)
            return
        code, error = _error(payload)
        if status == 401:
            self._stop(
                "the private server refused this Crew's key (HTTP 401): the Crew must be "
                "started again by its server"
            )
        if code == CODE_NOT_GRANTED:
            self._hold(
                arrived + NOT_GRANTED_RECHECK_SECONDS,
                "the private server will not run this Crew now (it is stopped, its key "
                "was rotated, or its owner is disabled)",
                cannot_host_yet=True,
            )
            self._say(logging.WARNING, self._hold_reason)
            raise _Later(self._hold_reason, cannot_host_yet=True)
        if code == CODE_LEASE_HELD:
            raw = error.get("retry_after_seconds")
            wait = float(raw) if _is_number(raw) else TAKEOVER_WAIT_MAX_SECONDS
            wait *= self._rng.uniform(1.0, 1.0 + TAKEOVER_WAIT_JITTER)
            wait = min(max(wait, TAKEOVER_WAIT_MIN_SECONDS), TAKEOVER_WAIT_MAX_SECONDS)
            self._hold(arrived + wait, "another instance of this Crew holds its lease")
            logger.warning(
                "the private server says another instance holds the lease; waiting %.0fs", wait
            )
            raise _Later(self._hold_reason)
        if status == 400:
            self._stop(
                f"the private server refused the lease call ({code or 'HTTP 400'}): this Crew "
                "and its server disagree on the Crew-host API; upgrade the one that is older"
            )
        self._back_off(f"the private server refused the lease call ({code or f'HTTP {status}'})")

    async def _release(self, instance_id: str) -> None:
        """One best-effort release; a failure leaves the lease to lapse."""

        async def call() -> int:
            key = await asyncio.to_thread(self._read_credential, self._credential_ref)
            return (await self._post(RELEASE_PATH, key, {"instance_id": instance_id}))[0]

        try:
            status = await asyncio.wait_for(call(), RELEASE_TIMEOUT_SECONDS)
        except Exception as exc:  # noqa: BLE001 - a release never fails the stop
            logger.info("ending the lease failed (%s); it lapses on its own", type(exc).__name__)
            return
        if status != 200:
            logger.info("the private server did not end the lease (HTTP %d)", status)

    def _client_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            # trust_env=False: the call carries the crew key, so the session never
            # reads netrc or any other credential from the environment.
            self._session = aiohttp.ClientSession(trust_env=False)
        return self._session

    async def _post(self, path: str, key: str, body: dict[str, Any]) -> tuple[int, Any]:
        url = self._server_url + path
        headers = {
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        }
        try:
            async with self._client_session().post(
                url,
                data=json.dumps(body).encode("utf-8"),
                headers=headers,
                allow_redirects=False,
                proxy=env_proxy_for(url),
                timeout=aiohttp.ClientTimeout(total=CALL_TIMEOUT_SECONDS),
            ) as response:
                status = response.status
                raw = await _read_capped(response.content, ANSWER_MAX_BYTES)
        except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as exc:
            raise _Unreachable(
                f"the private server could not be reached ({type(exc).__name__})"
            ) from None
        try:
            payload = json.loads(raw) if raw else None
        except (ValueError, RecursionError):
            payload = None
        return status, payload

    def _apply(self, answer: LeaseAnswer, arrived: float) -> None:
        self._hold_until = 0.0
        self._hold_reason = self._said = ""
        self._hold_cannot_host_yet = False
        self._backoff.reset()
        self._endpoint_id = answer.endpoint_id
        self._next_at = arrived + answer.renew_in
        fresh = False
        if answer.host_token is not None:
            lifetime = token_lifetime(answer.host_token)
            if lifetime is None or lifetime <= TOKEN_EXPIRY_MARGIN_SECONDS:
                logger.warning("the private server issued a host token with no lifetime left")
            else:
                try:
                    credential = HostCredential(
                        token=answer.host_token,
                        host_url=answer.connect_url,
                        crew_url=answer.crew_url,
                        loopback_http=self._loopback_http,
                    )
                except ValueError:
                    logger.warning("the private server issued a malformed host token")
                else:
                    self._held = credential
                    self._held_until = arrived + lifetime - TOKEN_EXPIRY_MARGIN_SECONDS
                    fresh = True
        if (
            not fresh
            and self._held is not None
            and (
                self._held.host_url != answer.connect_url or self._held.crew_url != answer.crew_url
            )
        ):
            self._held = replace(self._held, host_url=answer.connect_url, crew_url=answer.crew_url)
        logger.info(
            "lease renewed on the private server (%s); next renewal in %.0fs",
            "new host token" if fresh else "same host token",
            answer.renew_in,
        )

    def _hold(self, until: float, reason: str, *, cannot_host_yet: bool = False) -> None:
        self._hold_until = until
        self._hold_reason = reason
        self._hold_cannot_host_yet = cannot_host_yet
        self._next_at = until

    def _say(self, level: int, message: str) -> None:
        """Log *message* once per change, so a held Crew does not repeat itself."""
        if self._said != message:
            self._said = message
            logger.log(level, "private server lease held: %s", message)

    def _back_off(self, problem: str) -> NoReturn:
        delay = self._backoff.next_delay()
        self._hold(self._monotonic() + delay, problem)
        logger.warning("lease renewal failed (%s); next try in %.1fs", problem, delay)
        raise _Later(problem)

    def _stop(self, reason: str) -> NoReturn:
        self._stopped = reason
        logger.warning("lease renewals stopped: %s", reason)
        raise _Stop(reason)

    # ── the schedule ──

    def _ensure_timer(self) -> None:
        self._wake.set()
        if self._stopped or (self._timer is not None and not self._timer.done()):
            return
        self._timer = asyncio.create_task(self._run_timer(), name="private-server-lease")

    async def _run_timer(self) -> None:
        while not self._stopped:
            self._wake.clear()
            delay = max(self._next_at, self._hold_until) - self._monotonic()
            if delay > 0:
                await self._sleep_or_wake(delay)
                continue
            fresh: Optional[HostCredential] = None
            async with self._lock:
                if self._stopped or max(self._next_at, self._hold_until) > self._monotonic():
                    continue
                before = self._held
                try:
                    await self._call(self._usable() is None)
                except (_Stop, _Later):
                    continue
                except Exception:  # noqa: BLE001 - keep renewing after a fault of this code
                    logger.exception("a lease renewal failed")
                    self._hold(self._monotonic() + self._backoff.next_delay(), "a renewal failed")
                    continue
                if self._held is not before:
                    fresh = self._usable()
            if fresh is not None and self._callback is not None:
                try:
                    await self._callback(fresh)
                except Exception:  # noqa: BLE001 - the next renewal tries again
                    logger.warning(
                        "handing the relay client its new host token failed", exc_info=True
                    )

    async def _sleep_or_wake(self, delay: float) -> None:
        sleeper = asyncio.ensure_future(self._sleep(delay))
        waker = asyncio.ensure_future(self._wake.wait())
        try:
            await asyncio.wait({sleeper, waker}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            sleeper.cancel()
            waker.cancel()
            await asyncio.gather(sleeper, waker, return_exceptions=True)


def _data_home() -> Path:
    from kiro_crew.config.paths import data_home

    return data_home()


async def _read_capped(stream: aiohttp.StreamReader, limit: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in stream.iter_chunked(8192):
        total += len(chunk)
        if total > limit:
            raise _Unreachable("the private server's answer is too large")
        chunks.append(chunk)
    return b"".join(chunks)
