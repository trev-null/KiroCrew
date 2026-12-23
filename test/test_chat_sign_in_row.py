"""What a signed-out chat's error row carries (``dashboard.chat_turn.sign_in_row``).

The claims: a sign-in row names the chat's harness and that harness's own terminal
sign-in, any other row is untouched, and a harness that cannot be read leaves the row as
it was. Also pins the Claude Code signed-out wordings the ACP classifier reads as a
sign-in stop.
"""

from __future__ import annotations

import pytest

from kiro_crew.dashboard.chat_turn import sign_in_row as mod
from kiro_crew.dashboard.chat_utils_injected_rows import SIGN_IN_REQUIRED_KIND


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch):
    """Set the harness the chat runs on."""
    # The chat_turn owners share chat_runner's namespace (``chat_turn.compose``).
    from kiro_crew.dashboard import chat_runner

    return lambda name: monkeypatch.setattr(chat_runner, "chat_harness", lambda _key: name)


@pytest.mark.parametrize(
    "name, more",
    [
        ("claude", {"harness": "claude", "signInCommand": "claude auth login"}),
        ("codex", {"harness": "codex", "signInCommand": "codex login"}),
        ("strands", {"harness": "strands"}),
        (None, {}),
    ],
)
def test_a_sign_in_row_names_the_harness_and_its_terminal_sign_in(harness, name, more) -> None:
    harness(name)
    meta = {"kind": SIGN_IN_REQUIRED_KIND}
    assert mod.sign_in_row("dash:1", meta) == {**meta, **more}
    assert meta == {"kind": SIGN_IN_REQUIRED_KIND}


def test_other_rows_are_untouched(harness) -> None:
    harness("claude")
    assert mod.sign_in_row("dash:1", {"kind": "usage_limit"}) == {"kind": "usage_limit"}
    assert mod.sign_in_row("dash:1", None) is None


@pytest.mark.parametrize(
    "said",
    [
        "API Error: 401 OAuth token has expired. Please obtain a new token.",
        "OAuth token has been revoked",
        "Invalid API key · Please run /login",
    ],
)
def test_claude_codes_signed_out_words_read_as_a_sign_in_stop(said: str) -> None:
    from kiro_crew.acp.transport_errors_classification import _is_session_expired

    assert _is_session_expired(said)


def test_a_row_is_still_written_when_the_harness_cannot_be_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from kiro_crew.config import loader

    assert mod.chat_harness("dashboard:1") is not None

    def broken(*_args: object, **_kwargs: object) -> object:
        raise OSError("the disk went away")

    monkeypatch.setattr(loader.KiroCrewConfig, "load", broken)
    assert mod.chat_harness("dashboard:1") is None
