"""The embed grant of a relay access token: which console may frame the Crew.

Apart from :mod:`.access_token`, which verifies the token and needs the
``cryptography`` wheel: a relayed caller carries a grant, and every tool approval
imports the caller's module (``test_approval_chain_no_cryptography``).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from kiro_crew.embedding.catalog import COMPONENT_IDS
from kiro_crew.embedding.claims import EMBED_COMPONENTS_CLAIM, EMBED_ORIGIN_CLAIM
from kiro_crew.embedding.origins import OriginError, normalize_origin


class AccessTokenRefused(Exception):
    """An access token that does not admit its request. ``code`` names the reason only."""

    def __init__(self, code: str) -> None:
        super().__init__(f"the relay's access token was refused ({code})")
        self.code = code


@dataclass(frozen=True)
class EmbedGrant:
    """The console a verified access token lets frame the Crew, and its components."""

    origin: str
    components: tuple[str, ...]

    def header_value(self) -> str:
        """The one-line form the relay client stamps: ``<origin> <id>,<id>``."""
        return f"{self.origin} {','.join(self.components)}"

    @classmethod
    def from_header(cls, value: object) -> Optional["EmbedGrant"]:
        """The grant :meth:`header_value` wrote, or ``None`` for anything else."""
        if not isinstance(value, str):
            return None
        origin, sep, components = value.partition(" ")
        if not sep:
            return None
        try:
            return embed_grant({EMBED_ORIGIN_CLAIM: origin, EMBED_COMPONENTS_CLAIM: components})
        except AccessTokenRefused:
            return None


def embed_grant(claims: Dict[str, Any]) -> Optional[EmbedGrant]:
    """The embed grant *claims* carry; ``None`` for none. Raises for a malformed one."""
    origin = claims.get(EMBED_ORIGIN_CLAIM)
    components = claims.get(EMBED_COMPONENTS_CLAIM)
    if origin is None and components is None:
        return None
    if not isinstance(origin, str) or not isinstance(components, str):
        raise AccessTokenRefused("embed")
    try:
        canonical = normalize_origin(origin)
    except OriginError:
        raise AccessTokenRefused("embed") from None
    ids = tuple(components.split(","))
    if (
        canonical != origin
        or any(cid not in COMPONENT_IDS for cid in ids)
        or len(set(ids)) != len(ids)
    ):
        raise AccessTokenRefused("embed")
    return EmbedGrant(origin=origin, components=ids)
