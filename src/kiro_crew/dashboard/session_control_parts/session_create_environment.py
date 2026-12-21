"""Where a session opened from another chat runs: on the same kind of machine.

``session_create`` and a fork record the environment of the chat they came from
before the child can start, so a thread an orchestrator opens on a server runner
runs on that runner type and never on the gateway machine. The child is its own
session there: it takes its own lease, workspace or shared folder session, unlike a
subagent, which works inside its parent's (``coder.session_launch.inherit``).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Iterator
from typing import TYPE_CHECKING, NamedTuple

from kiro_crew.dashboard.chat_utils import effective_session_key
from kiro_crew.dashboard.session_control_parts.caller_access import SessionControlError
from kiro_crew.session_environment import SessionEnvironmentUnavailable, _choices

if TYPE_CHECKING:
    from kiro_crew.dashboard.state import _ChatSlot

# The module's original logger name, which log filters and caplog assertions key on.
logger = logging.getLogger("kiro_crew.dashboard.session_control")

#: The placement keys a new session keeps. The others (``lease``, ``session``,
#: ``server``, ``folder``, ``pool``) name what the source chat itself was given.
_KEPT_PLACEMENT = ("person", "label")


class NewEnvironment(NamedTuple):
    """The choice a new session's row records."""

    profile: str
    provider: str
    placement: dict[str, str]

    @property
    def label(self) -> str:
        """What to call it: the name it was picked by, else its id."""
        return self.placement.get("label") or self.profile


def _environment_like(source_key: str) -> NewEnvironment | None:
    """The environment a new session opened from *source_key* takes; None for local."""
    from kiro_crew.coder.session_launch import RUNNER_PROFILE_PROVIDER_ID

    choices = _choices()
    resolved = choices.resolve_choice(source_key)
    if resolved is None:
        return None
    profile, owner, provider = resolved
    row = choices.placement(owner)
    placement = {k: row[k] for k in _KEPT_PLACEMENT if row.get(k)}
    if row.get("runner_profile"):
        # Placed on one runner of a pool: the child is placed afresh by the same
        # runner profile, by the pool's load when it starts.
        profile, provider = row["runner_profile"], RUNNER_PROFILE_PROVIDER_ID
    return NewEnvironment(profile, provider, placement)


async def environment_for_child(source: "_ChatSlot") -> NewEnvironment | None:
    """The environment a session opened from *source* takes; None for this machine.

    A placement that cannot be read refuses the create: reading it as "local" would
    run the work on the wrong machine.
    """
    try:
        return await asyncio.to_thread(_environment_like, effective_session_key(source))
    except SessionEnvironmentUnavailable as exc:
        raise SessionControlError(
            f"cannot tell where this session runs, so a new one was not opened: {exc}",
            code="environment_unavailable",
            status=409,
        ) from None


async def same_environment(source: "_ChatSlot", child: "_ChatSlot") -> bool:
    """Whether *child*, not started yet, is where a session *source* opens now would be."""
    return await environment_for_child(source) == await environment_for_child(child)


def place_child(child_key: str, environment: NewEnvironment | None) -> None:
    """Record *environment* for *child_key*; nothing for a local one. Blocking."""
    if environment is not None:
        _choices().set(
            child_key,
            environment.profile,
            environment.provider,
            placement=environment.placement,
        )


@contextlib.contextmanager
def placed_at_birth(child_key: str, environment: NewEnvironment | None) -> Iterator[None]:
    """:func:`place_child`, undone if the block raises. Blocking.

    Entered before the child's birth is committed, so the child is never on record
    without the machine it runs on.
    """
    place_child(child_key, environment)
    try:
        yield
    except BaseException:
        forget_placement(child_key)
        raise


def forget_placement(child_key: str) -> None:
    """Drop a withdrawn child's row (blocking, best effort: its key is never reused)."""
    choices = _choices()
    if not choices.may_be_bound(child_key):
        return
    try:
        choices.set(child_key, None)
    except (OSError, ValueError, SessionEnvironmentUnavailable):
        logger.warning("could not drop the placement of %s", child_key, exc_info=True)
