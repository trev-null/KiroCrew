"""Each person's turns on their own Kiro account, in a Crew hosted on ``person``.

A Private Shared Crews server can run a Crew on **each person**
(``private_crews.run_as``): the launch names it as
``KIROCREW_PRIVATE_CREWS_RUN_AS=person:<owner member id>`` and hands over no Kiro
key at all. This module is the Crew's half. Before a dashboard turn claims its
session (``dashboard.chat_turn.turn_admission``), :func:`apply_turn_identity`:

* names the person who sent the turn (:func:`turn_member`): a teammate the Kiro
  relay named is that member (the relay names a member by their member id); the
  owner, the local operator, and work no person sent (a schedule, a sub-agent's
  report, a channel message) are the owner;
* asks the server for that person's own stored Kiro API key
  (``POST <KIROCREW_PRIVATE_CREWS_URL>/cps``, operation :data:`MEMBER_KEY_TARGET`,
  the crew key as bearer, as the lease renewal does), kept in memory for
  :data:`KEY_TTL_SECONDS`;
* puts the key, and the member's id as :data:`ENV_PERSON`, in the session's
  ``extra_env``, so the agent process that runs the turn is that person's own
  (one runtime per person, upstream's per-person execution R7) and signs in with
  their key (:func:`overlay_key_signs_in`, read by the KAS spawn plan);
* retires the chat's live agent process when it was started for someone else
  (``SessionManager.retire_unless_env``): the next claim cold-starts a process
  for this person, which picks the conversation up from the chat's own history,
  since a model conversation loads only on the account that wrote it.

A teammate who stored no key is refused with words they can act on
(:class:`PersonKeyUnavailable`): their turn never falls back to the owner's
account. The owner without a stored key runs on the sign-in made inside the Crew,
which is the owner's own.

Not covered: a sub-agent or schedule a teammate's turn starts runs as work nobody
sent, on the owner. The key sits in that person's agent process environment; the
sandbox shares one user id, so another agent process of the same Crew could read
it while it runs, as it could the owner's key on ``owner``.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Mapping, MutableMapping, Optional

logger = logging.getLogger(__name__)

#: Names the person whose agent process this is, in a session's ``extra_env``.
ENV_PERSON = "KIROCREW_HOSTED_PERSON"
ENV_KIRO_API_KEY = "KIRO_API_KEY"
MEMBER_KEY_TARGET = "KiroControlPlaneBearerService.GetMemberCredential"
#: The server's refusal reason when the member stored no key (``run_as.KEY_NOT_STORED``).
REASON_KEY_NOT_STORED = "MEMBER_KEY_NOT_STORED"
RUN_AS_PERSON_PREFIX = "person:"
#: How long a fetched key is reused before the server is asked again.
KEY_TTL_SECONDS = 300.0
#: Members whose key is kept in memory at once.
MAX_CACHED_KEYS = 256
#: Chats whose last person is remembered, to keep a resume pointer across idle.
MAX_REMEMBERED_CHATS = 4096
_REQUEST_TIMEOUT_SECONDS = 10.0
_MAX_KEY_CHARS = 4096


class PersonKeyUnavailable(Exception):
    """This person's turn cannot run on their own account; the message is theirs to read."""


def person_owner(environ: Optional[Mapping[str, str]] = None) -> str:
    """The owner's member id when this Crew runs on each person, else ``""``."""
    from kiro_crew.hosted_sign_in import hosting

    host = hosting(environ)
    if host is None or not host.run_as.startswith(RUN_AS_PERSON_PREFIX):
        return ""
    return host.run_as[len(RUN_AS_PERSON_PREFIX) :].strip()


def turn_member(author: Any, owner_id: str) -> str:
    """The member a turn by *author* (a message's stored author) runs as.

    A Kiro relay teammate is the member the relay named, looked up in the people
    this gateway saw (``shared_crew.people``), since a stored author carries no
    subject. Anyone else (the owner, the local operator, work no person sent) is
    the owner. A relay teammate this gateway has not seen since it started (a turn
    queued before a restart) cannot be named, so the turn is refused rather than
    run on the owner's account.
    """
    from kiro_crew.shared_crew.identity import KIRO_ISSUER, PROVIDER_KIRO
    from kiro_crew.shared_crew.people import registry

    if getattr(author, "provider", "") != PROVIDER_KIRO:
        return owner_id
    seen = registry().principal(str(getattr(author, "id", "") or ""))
    if (
        seen is not None
        and seen.provider == PROVIDER_KIRO
        and seen.issuer == KIRO_ISSUER
        and seen.subject
    ):
        return seen.subject
    raise PersonKeyUnavailable(
        "This Crew runs each person's work on their own Kiro account, and it restarted"
        " since this message was sent. Send your message again."
    )


def overlay_key_signs_in(extra_env: Mapping[str, str]) -> bool:
    """Whether a spawn's ``extra_env`` carries a person's own key to sign in with.

    The KAS spawn plan then lets the engine sign in with ``KIRO_API_KEY`` itself
    instead of asking the Crew's stored sign-in, which is the owner's.
    """
    return bool(extra_env.get(ENV_PERSON)) and bool(extra_env.get(ENV_KIRO_API_KEY))


class FetchRefused(Exception):
    """The server answered the key request with a refusal; ``reason`` is its own."""

    def __init__(self, status: int, reason: str) -> None:
        super().__init__(f"{status} {reason}")
        self.status = status
        self.reason = reason


async def _post_member_key(server_url: str, crew_key: str, member_id: str) -> str:
    import aiohttp

    from kiro_crew.relay_client.lease import AWS_JSON_CONTENT_TYPE

    headers = {
        "Authorization": f"Bearer {crew_key}",
        "TokenType": "API_KEY",
        "X-Amz-Target": MEMBER_KEY_TARGET,
        "Content-Type": AWS_JSON_CONTENT_TYPE,
    }
    timeout = aiohttp.ClientTimeout(total=_REQUEST_TIMEOUT_SECONDS)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(
            server_url + "/cps",
            data=json.dumps({"memberId": member_id}),
            headers=headers,
            allow_redirects=False,
        ) as answer:
            raw = await answer.content.read(64 * 1024)
            try:
                body = json.loads(raw) if raw else {}
            except ValueError:
                body = {}
            if not isinstance(body, dict):
                body = {}
            if answer.status != 200:
                raise FetchRefused(answer.status, str(body.get("reason") or ""))
            key = body.get("kiroApiKey")
            if not isinstance(key, str) or not key.strip() or len(key) > _MAX_KEY_CHARS:
                raise FetchRefused(answer.status, "malformed")
            return key.strip()


def _crew_key() -> str:
    from kiro_crew.hosted_credentials import _crew_key as read

    return read()


class PersonKeys:
    """Each member's own Kiro key, fetched from the Crew's server and kept briefly."""

    def __init__(
        self,
        server_url: str,
        *,
        key: Callable[[], str] = _crew_key,
        send: Callable[[str, str, str], Awaitable[str]] = _post_member_key,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._url = server_url.rstrip("/")
        self._key = key
        self._send = send
        self._monotonic = monotonic
        self._cache: OrderedDict[str, tuple[str, float]] = OrderedDict()

    def forget(self, member_id: str) -> None:
        self._cache.pop(member_id, None)

    async def key_for(self, member_id: str) -> str:
        """*member_id*'s key; ``""`` when they stored none. Raises on any other failure."""
        now = self._monotonic()
        held = self._cache.get(member_id)
        if held is not None and held[1] > now:
            self._cache.move_to_end(member_id)
            return held[0]
        crew_key = await asyncio.to_thread(self._key)
        if not crew_key:
            raise FetchRefused(0, "no_crew_key")
        try:
            value = await self._send(self._url, crew_key, member_id)
        except FetchRefused as refused:
            if refused.reason == REASON_KEY_NOT_STORED:
                self.forget(member_id)
                return ""
            raise
        self._cache[member_id] = (value, now + KEY_TTL_SECONDS)
        self._cache.move_to_end(member_id)
        while len(self._cache) > MAX_CACHED_KEYS:
            self._cache.popitem(last=False)
        return value


_keys: Optional[PersonKeys] = None
_last_person: OrderedDict[str, str] = OrderedDict()


def _person_keys() -> PersonKeys:
    global _keys
    from kiro_crew.hosted_sign_in import hosting

    host = hosting()
    url = host.server_url if host is not None else ""
    if _keys is None or _keys._url != url.rstrip("/"):
        _keys = PersonKeys(url)
    return _keys


def reset_for_tests() -> None:
    """Drop the fetched keys and the remembered chats."""
    global _keys
    _keys = None
    _last_person.clear()


async def person_env(member_id: str, owner_id: str, keys: PersonKeys) -> dict[str, str]:
    """The ``extra_env`` that runs *member_id*'s turns on their own account."""
    env = {ENV_PERSON: member_id}
    try:
        key = await keys.key_for(member_id)
    except Exception as exc:  # noqa: BLE001 - every failure has one answer per person
        if member_id == owner_id:
            # The owner's own sign-in inside the Crew is the same account.
            logger.warning("the owner's Kiro key could not be fetched (%s)", exc)
            return env
        logger.warning("a teammate's Kiro key could not be fetched (%s)", exc)
        raise PersonKeyUnavailable(
            "This Crew runs each person's work on their own Kiro account, and yours"
            " could not be fetched from the server just now. Try again in a moment."
        ) from None
    if key:
        env[ENV_KIRO_API_KEY] = key
    elif member_id != owner_id:
        raise PersonKeyUnavailable(
            "This Crew runs each person's work on their own Kiro account. Store your"
            " Kiro API key under Account in the Crews portal, then send your message again."
        )
    return env


async def apply_turn_identity(
    sessions: Any,
    session_key: str,
    current_message: Optional[Mapping[str, Any]],
    allocation_kwargs: MutableMapping[str, Any],
    *,
    environ: Optional[Mapping[str, str]] = None,
    keys: Optional[PersonKeys] = None,
) -> str:
    """Run this turn on its sender's own account when the Crew runs on each person.

    Adds :func:`person_env` to *allocation_kwargs*' ``extra_env`` and retires the
    chat's process when it belongs to someone else. Returns the member id, or
    ``""`` on any other Crew, where it changes nothing. Raises
    :class:`PersonKeyUnavailable` for a teammate whose key cannot be had.
    """
    owner_id = person_owner(environ)
    if not owner_id:
        return ""
    from kiro_crew.shared_crew.attribution import message_author

    meta = current_message.get("meta") if isinstance(current_message, Mapping) else None
    member = turn_member(message_author(meta if isinstance(meta, Mapping) else None), owner_id)
    env = await person_env(member, owner_id, keys or _person_keys())
    allocation_kwargs["extra_env"] = {**(allocation_kwargs.get("extra_env") or {}), **env}
    retire = getattr(sessions, "retire_unless_env", None)
    if retire is not None:
        await retire(
            session_key,
            ENV_PERSON,
            member,
            idle_resumes=_last_person.get(session_key) == member,
        )
    _last_person[session_key] = member
    _last_person.move_to_end(session_key)
    while len(_last_person) > MAX_REMEMBERED_CHATS:
        _last_person.popitem(last=False)
    return member


__all__ = [
    "ENV_PERSON",
    "MEMBER_KEY_TARGET",
    "PersonKeyUnavailable",
    "PersonKeys",
    "apply_turn_identity",
    "overlay_key_signs_in",
    "person_env",
    "person_owner",
    "turn_member",
]
