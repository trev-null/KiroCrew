"""The Crew-host API: how a hosted Crew holds its relay endpoint on this server.

This server's own calls, under its own names
(:mod:`kiro_crew.private_servers.crew_host_contract` is the contract both sides
import). A Crew this server launched leases, reports its credential labels and
releases here with its crew key; it never calls, and this server never imitates,
the Kiro control plane's service.

* ``POST /crew-host/v1/lease`` holds the Crew's lease for
  :data:`~kiro_crew.private_servers.crew_host_contract.LEASE_SECONDS` on one
  instance (``instance_id``) and mints a host token when the Crew asks for one
  (``want_host_token``) or the held one has less than :data:`MINT_THRESHOLD_SECONDS`
  left. Another instance's renewal while one holds is ``lease_held`` with
  ``retry_after_seconds``. A Crew that may not run (stopped, deleted, a revoked key,
  a disabled owner) is ``crew_not_granted``.
* ``POST /crew-host/v1/lease/release`` ends the lease at once.
* ``POST /crew-host/v1/credentials`` keeps the labels of what the Crew's home holds
  (``private_crews.share_credentials``).
* ``POST /crew-host/v1/member-key`` gives a Crew that runs on each person the Kiro
  API key the named member stored (``kiro_crew.hosted_person``), under the rules of
  :func:`~kiro_crew.private_crews.run_as.member_key_for_crew`. Every delivery is an
  audit row naming the member, never the key, and one Crew asks at most
  :data:`MEMBER_KEY_LIMIT` times in :data:`MEMBER_KEY_WINDOW_SECONDS`.

A person's access token for one Crew is minted by the member API
(``POST /api/v1/crews/{crew_id}/access-token``, :func:`create_access_token`), rate
limited per member. No credential is logged, echoed or put in an audit row.
"""

from __future__ import annotations

import json
import logging
import math
import random
from collections import deque
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

from aiohttp import web

from kiro_crew.private_crews import ids
from kiro_crew.private_crews.api_common import (
    ApiError,
    ctx_of,
    error_response,
    json_ok,
    member_of,
)
from kiro_crew.private_crews.context import ServerContext, context_of
from kiro_crew.private_crews.store import DESIRED_RUNNING, Crew, Store
from kiro_crew.private_servers.crew_host_contract import (
    CODE_INTERNAL,
    CODE_INVALID,
    CODE_LEASE_HELD,
    CODE_NOT_GRANTED,
    CODE_RATE_LIMITED,
    CODE_UNAUTHENTICATED,
    CREDENTIALS_PATH,
    LEASE_PATH,
    LEASE_SECONDS,
    MEMBER_KEY_PATH,
    RELEASE_PATH,
)
from kiro_crew.stream_capped_read import read_capped

logger = logging.getLogger(__name__)

#: A renewal that finds less than this left on the held host token gets a new
#: one; above the renewal interval with its spread, so a token never lapses
#: between two renewals.
MINT_THRESHOLD_SECONDS = 90
#: ``renew_in_seconds``: the renewal interval minus a random spread, so Crews that
#: started together do not renew in the same second.
RENEW_SECONDS = 60
RENEW_SPREAD_SECONDS = 6
#: ``renew_in_seconds`` of an access token answer, with its own spread.
ACCESS_RENEW_SECONDS = 240
ACCESS_RENEW_SPREAD_SECONDS = 15
#: Access tokens one member may mint in :data:`MINT_WINDOW_SECONDS`.
MINT_LIMIT = 30
MINT_WINDOW_SECONDS = 60.0
#: Members whose mint history is kept; the oldest is dropped past it.
MINT_TRACKED_MEMBERS = 10_000
#: Key requests one Crew may make in :data:`MEMBER_KEY_WINDOW_SECONDS`; the Crew
#: keeps each key for minutes, so this is far above a busy Crew's need.
MEMBER_KEY_LIMIT = 60
MEMBER_KEY_WINDOW_SECONDS = 60.0
#: The largest request body read.
REQUEST_MAX_BYTES = 64 * 1024
MAX_BEARER_CHARS = 4096


class Refusal(Exception):
    """A Crew-host refusal: HTTP status, a stable code, and facts for the caller."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        detail: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.detail = detail or {}
        self.headers = headers or {}


def _signed_out() -> Refusal:
    return Refusal(401, CODE_UNAUTHENTICATED, "Send this Crew's key as the bearer.")


def _not_granted() -> Refusal:
    return Refusal(403, CODE_NOT_GRANTED, "This Crew may not run on this server now.")


def _invalid(message: str = "Invalid request.") -> Refusal:
    return Refusal(400, CODE_INVALID, message)


def crew_https_url(ctx: ServerContext, endpoint_id: str) -> str:
    """The Crew's relay URL as a lease answer names it: always the ``https`` spelling.

    The Crew accepts only an ``https://`` Crew URL. On a loopback ``http`` dev
    server the browser's origin is the ``http`` spelling, which the Crew adds
    itself because its server is a loopback ``http`` URL
    (``relay_client.protocol.crew_origin``).
    """
    url = ctx.config.crew_url(endpoint_id)
    return "https://" + url.split("://", 1)[1] if url.startswith("http://") else url


def host_token_subject(crew: Crew) -> str:
    """A host token's ``sub``: the Crew's id."""
    return crew.id


@dataclass(frozen=True)
class _Renewal:
    crew: Crew
    lease_expires_at: float
    started: bool
    token: Optional[str]
    token_expires_at: float


Operation = Callable[[web.Request, ServerContext, Crew], Awaitable[dict[str, Any]]]


def _charge(
    windows: dict[str, deque[float]], who: str, now: float, limit: int, seconds: float
) -> Optional[int]:
    """Count one call by *who*; the seconds to wait when the window is full, else ``None``."""
    window = windows.pop(who, None) or deque()
    while window and now - window[0] >= seconds:
        window.popleft()
    # Re-inserted last, so the dict's order is least recently used first.
    windows[who] = window
    while len(windows) > MINT_TRACKED_MEMBERS:
        windows.pop(next(iter(windows)))
    if len(window) >= limit:
        return max(1, math.ceil(seconds - (now - window[0])))
    window.append(now)
    return None


class CrewHostApi:
    """The ``/crew-host/v1`` handlers."""

    def __init__(self, *, rng: Optional[random.Random] = None) -> None:
        self._rng = rng or random.SystemRandom()
        self._key_asks: dict[str, deque[float]] = {}

    def handler(self, operation: Operation) -> Callable[[web.Request], Awaitable[web.Response]]:
        async def handle(request: web.Request) -> web.Response:
            ctx = context_of(request.app)
            try:
                crew = await self._crew_for_key(request, ctx)
                answer = await operation(request, ctx, crew)
            except Refusal as refusal:
                response = error_response(
                    refusal.status, refusal.code, refusal.message, refusal.detail
                )
                response.headers.update(refusal.headers)
            except Exception:  # noqa: BLE001 - every failure answers the uniform body
                logger.exception("crew host api: %s failed", request.path)
                response = error_response(500, CODE_INTERNAL, "Something went wrong.")
            else:
                response = web.json_response(answer)
            response.headers["Cache-Control"] = "no-store"
            return response

        return handle

    # -- request helpers ------------------------------------------------------------------
    @staticmethod
    async def _body(request: web.Request) -> dict[str, Any]:
        if request.content_length is not None and request.content_length > REQUEST_MAX_BYTES:
            raise _invalid("The request is too large.")
        raw = await read_capped(request.content, REQUEST_MAX_BYTES)
        if len(raw) > REQUEST_MAX_BYTES:
            raise _invalid("The request is too large.")
        if not raw.strip():
            return {}
        try:
            body = json.loads(raw)
        except (ValueError, RecursionError):
            raise _invalid("The body is not valid JSON.") from None
        if not isinstance(body, dict):
            raise _invalid("The body must be a JSON object.")
        return body

    @staticmethod
    async def _crew_for_key(request: web.Request, ctx: ServerContext) -> Crew:
        value = request.headers.get("Authorization", "")
        if not value.startswith("Bearer "):
            raise _signed_out()
        key = value[len("Bearer ") :].strip()
        if not key.startswith(ids.CREW_KEY_PREFIX) or len(key) > MAX_BEARER_CHARS:
            raise _signed_out()
        crew = await ctx.store.call(ctx.store.crew_for_key, key)
        if crew is None:
            # A key that names no Crew was rotated or revoked, or never existed.
            raise _not_granted()
        return crew

    @staticmethod
    def _instance_id(body: dict[str, Any]) -> str:
        instance = body.get("instance_id")
        if not isinstance(instance, str) or not ids.INSTANCE_ID_RE.fullmatch(instance):
            raise _invalid("instance_id is missing or malformed.")
        return instance

    # -- operations -----------------------------------------------------------------------
    async def renew(self, request: web.Request, ctx: ServerContext, crew: Crew) -> dict[str, Any]:
        body = await self._body(request)
        instance = self._instance_id(body)
        want = body.get("want_host_token", False)
        if not isinstance(want, bool):
            raise _invalid("want_host_token must be true or false.")
        renewal = await ctx.store.call(_renew_lease, ctx, crew.id, instance, mint=want)
        if renewal.started:
            ctx.audit("relay", "crew.lease.start", renewal.crew.id, instance=instance)
        answer: dict[str, Any] = {
            "endpoint_id": renewal.crew.endpoint_id,
            "connect_url": ctx.config.host_url,
            "crew_url": crew_https_url(ctx, renewal.crew.endpoint_id),
            "lease_expires_at": int(math.floor(renewal.lease_expires_at)),
            "renew_in_seconds": RENEW_SECONDS - self._rng.randint(0, RENEW_SPREAD_SECONDS),
        }
        if renewal.token is not None:
            answer["host_token"] = renewal.token
            answer["host_token_expires_at"] = int(renewal.token_expires_at)
        return answer

    async def release(self, request: web.Request, ctx: ServerContext, crew: Crew) -> dict[str, Any]:
        instance = self._instance_id(await self._body(request))
        released = await ctx.store.call(ctx.store.release_lease, crew.id, instance)
        if released:
            ctx.audit("relay", "crew.lease.release", crew.id, instance=instance)
        return {}

    async def report(self, request: web.Request, ctx: ServerContext, crew: Crew) -> dict[str, Any]:
        from kiro_crew.private_crews.share_credentials import clean_report

        labels = clean_report((await self._body(request)).get("credentials"))
        if labels is None:
            raise _invalid("credentials must be a list of known labels.")
        if labels != crew.credentials or not crew.credentials_at:
            await ctx.store.call(
                ctx.store.update_crew, crew.id, credentials=labels, credentials_at=ctx.clock()
            )
        return {}

    async def member_key(
        self, request: web.Request, ctx: ServerContext, crew: Crew
    ) -> dict[str, Any]:
        from kiro_crew.private_crews.run_as import MemberKeyRefused, member_key_for_crew

        member_id = (await self._body(request)).get("member_id")
        if not isinstance(member_id, str) or not ids.MEMBER_ID_RE.fullmatch(member_id):
            raise _invalid("member_id is missing or malformed.")
        wait = _charge(
            self._key_asks, crew.id, ctx.clock(), MEMBER_KEY_LIMIT, MEMBER_KEY_WINDOW_SECONDS
        )
        if wait is not None:
            raise Refusal(
                429,
                CODE_RATE_LIMITED,
                "Too many key requests; try again shortly.",
                detail={"retry_after_seconds": wait},
                headers={"Retry-After": str(wait)},
            )
        try:
            key = await ctx.store.call(member_key_for_crew, ctx, crew, member_id)
        except MemberKeyRefused as refused:
            raise Refusal(403, refused.code, str(refused)) from None
        ctx.audit("relay", "crew.member_key", crew.id, member=member_id)
        return {"kiro_api_key": key}


def _owner_active(store: Store, crew: Crew) -> bool:
    owner = store.member(crew.owner_id)
    return owner is not None and owner.is_active


def _renew_lease(ctx: ServerContext, crew_id: str, instance: str, *, mint: bool) -> _Renewal:
    """Check the Crew may run, hold its lease, and mint a host token when one is due.

    Runs as one store call with no ``await`` between the reads and the hold, so
    they see one moment.
    """
    store = ctx.store
    crew = store.crew(crew_id)
    if crew is None or crew.desired != DESIRED_RUNNING or not _owner_active(store, crew):
        raise _not_granted()
    now = ctx.clock()
    before = store.lease(crew.id)
    held, blocking = store.hold_lease(crew.id, instance, LEASE_SECONDS)
    if held is None:
        assert blocking is not None
        wait = max(1, int(math.ceil(blocking.expires_at - now)))
        raise Refusal(
            409,
            CODE_LEASE_HELD,
            "Another instance of this Crew holds its lease.",
            detail={"retry_after_seconds": wait},
            headers={"Retry-After": str(wait)},
        )
    started = before is None or before.instance_id != instance or before.expires_at <= now
    token: Optional[str] = None
    token_expires = 0.0
    if mint or not held.host_token_jti or held.host_token_exp - now < MINT_THRESHOLD_SECONDS:
        token, claims = ctx.signer.mint_host_token(
            endpoint_id=crew.endpoint_id,
            subject=host_token_subject(crew),
            instance_id=instance,
        )
        store.record_host_token(crew.id, instance, claims.jti, claims.expires_at)
        token_expires = claims.expires_at
    return _Renewal(
        crew=crew,
        lease_expires_at=held.expires_at,
        started=started,
        token=token,
        token_expires_at=token_expires,
    )


# -- a person's access token (the member API) ------------------------------------------


class MintLimiter:
    """Access tokens per member in a sliding window, least recently used dropped first."""

    def __init__(self) -> None:
        self._mints: dict[str, deque[float]] = {}

    def charge(self, member_id: str, now: float) -> None:
        wait = _charge(self._mints, member_id, now, MINT_LIMIT, MINT_WINDOW_SECONDS)
        if wait is not None:
            raise ApiError(
                429,
                CODE_RATE_LIMITED,
                "Too many access tokens; try again shortly.",
                {"retry_after_seconds": wait},
            )


MINT_LIMITER_EXTRA = "crew_host_mint_limiter"


def _limiter(ctx: ServerContext) -> MintLimiter:
    limiter = ctx.extras.get(MINT_LIMITER_EXTRA)
    if not isinstance(limiter, MintLimiter):
        limiter = ctx.extras[MINT_LIMITER_EXTRA] = MintLimiter()
    return limiter


ACCESS_TOKEN_RESPONSE = {
    "type": "object",
    "properties": {
        "access_token": {"type": "string"},
        "expires_in": {"type": "integer"},
        "renew_in_seconds": {"type": "integer"},
        "endpoint_id": {"type": "string"},
    },
}


async def create_access_token(request: web.Request) -> web.Response:
    """``POST /api/v1/crews/{crew_id}/access-token``: open one Crew as a machine viewer.

    For a Kiro Crew client that opens the Crew through its own relay viewer: the
    token goes in ``Kiro-Relay-Authorization`` on the Crew's host name.
    """
    from kiro_crew.private_crews.api_crews import load_crew

    crew, _access, _ = await load_crew(request, need="open")
    ctx = ctx_of(request)
    member = member_of(request)
    if crew.desired != DESIRED_RUNNING:
        raise ApiError(409, "crew_not_running", "Start the Crew first.")
    if ctx.hub is None or not ctx.hub.is_connected(crew.endpoint_id):
        raise ApiError(409, "crew_not_connected", "The Crew is not connected yet.")
    now = ctx.clock()
    _limiter(ctx).charge(member.id, now)
    token, expires_at = ctx.signer.mint_access_token(
        user=ids.relay_user_id(member.id), endpoint_id=crew.endpoint_id
    )
    rng = random.SystemRandom()
    return json_ok(
        {
            "access_token": token,
            "expires_in": max(0, int(expires_at - now)),
            "renew_in_seconds": ACCESS_RENEW_SECONDS - rng.randint(0, ACCESS_RENEW_SPREAD_SECONDS),
            "endpoint_id": crew.endpoint_id,
        }
    )


API_KEY: web.AppKey[CrewHostApi] = web.AppKey("private_crews_crew_host_api", CrewHostApi)


def install(app: web.Application, api: Optional[CrewHostApi] = None) -> CrewHostApi:
    """Route the ``/crew-host/v1`` calls to one :class:`CrewHostApi`."""
    api = api or CrewHostApi()
    app[API_KEY] = api
    app.router.add_post(LEASE_PATH, api.handler(api.renew))
    app.router.add_post(RELEASE_PATH, api.handler(api.release))
    app.router.add_post(CREDENTIALS_PATH, api.handler(api.report))
    app.router.add_post(MEMBER_KEY_PATH, api.handler(api.member_key))
    return api
