"""The ``runner_pools`` feature preview: default off, read live, off when unread.

Runner pools sit on top of Session Environments, so two switches must both be on:

* Session Environments' developer flag
  (:func:`kiro_crew.session_environment.session_environments_enabled`), which a
  gateway reads once at start; and
* this preview, ``dashboard.feature_previews.runner_pools`` (Settings > Developer >
  Feature Previews), read per call, so turning it on or off needs no restart.

While either is off no chat is placed on a runner, no lease is taken, the picker
offers no runner profile and every ``/api/runners`` route reports the feature off.
A chat already placed on a runner keeps running there (its files are there); it
simply holds no lease while the preview is off.
"""

from __future__ import annotations

from typing import Any, Final, Optional

#: The ``dashboard.feature_previews`` name, and the ``mc-preview-runner-pools`` key
#: of ``website/src/utils/previewFlags.ts`` (the two lists are pinned equal).
PREVIEW_NAME: Final[str] = "runner_pools"

#: Why runner pools are off when the preview switch is the one that is off.
DISABLED_REASON: Final[str] = (
    "Runner pools is turned off on this gateway; turn it on in "
    "Settings > Developer > Feature Previews"
)
#: Why runner pools are off when the gateway started without the developer flag.
DEVELOPER_GATE_REASON: Final[str] = (
    "Runner pools needs Session Environments on this gateway: restart it "
    "with KIROCREW_DEV_MODE=1"
)


def refusal(cfg: Any = None) -> Optional[str]:
    """Why runner pools may not be used on this gateway now, or None when they may."""
    from kiro_crew.edition_locks import preview_on
    from kiro_crew.session_environment import session_environments_enabled

    if not session_environments_enabled():
        return DEVELOPER_GATE_REASON
    if not preview_on(PREVIEW_NAME, cfg):
        return DISABLED_REASON
    return None


def runner_pools_enabled(cfg: Any = None) -> bool:
    """Whether this gateway places chats on runner pools."""
    return refusal(cfg) is None


def refusal_code(cfg: Any = None) -> Optional[str]:
    """:func:`refusal` as a stable code for the dashboard: ``developer_flag``,
    ``preview_off``, or None when runner pools are on."""
    reason = refusal(cfg)
    if reason is None:
        return None
    return "developer_flag" if reason == DEVELOPER_GATE_REASON else "preview_off"
