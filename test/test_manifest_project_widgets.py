"""Tests for the declarative `contributes.projectWidgets` contribution point.

A widget is an ESM module the dashboard imports and runs on a project's overview, so
what is pinned is parse and round-trip, that the entry is signature covered and kept
inside the app's `ui/` directory, the per-app cap, and malformed input refusing the
install rather than vanishing.
"""

from __future__ import annotations

import pytest

from kiro_crew.apps.manifest import AppManifest
from kiro_crew.apps.manifest_project_widgets import MAX_PROJECT_WIDGETS_PER_APP
from kiro_crew.apps.startup_modules import BROWSER_ONLY_CONTRIBUTIONS

_WIDGET = {
    "id": "board",
    "title": "Experiments",
    "description": "Running and finished experiments",
    "icon": "FlaskConical",
    "entry": "widgets/board.mjs",
    "size": "large",
    "placement": "overview",
    "defaultEnabled": True,
}


def _manifest(widgets: object) -> AppManifest:
    return AppManifest.from_dict(
        {
            "name": "experiments",
            "version": "1.0.0",
            "displayName": "Experiments",
            "description": "x",
            "contributes": {"projectWidgets": widgets},
        }
    )


def test_round_trip_and_valid() -> None:
    m = _manifest([_WIDGET])
    assert m.validate() == []
    assert m.to_dict()["contributes"]["projectWidgets"] == [_WIDGET]


def test_defaults_fill_size_and_placement() -> None:
    m = _manifest([{"id": "w", "title": "W", "entry": "w.mjs"}])
    assert m.validate() == []
    assert m.to_dict()["contributes"]["projectWidgets"] == [
        {"id": "w", "title": "W", "entry": "w.mjs", "size": "medium", "placement": "overview"}
    ]


def test_entry_is_signature_covered() -> None:
    payload = _manifest([_WIDGET]).signing_payload()
    assert b"projectWidgets" in payload
    moved = dict(_WIDGET, entry="widgets/other.mjs")
    assert _manifest([moved]).signing_payload() != payload


def test_absent_block_adds_nothing_to_the_signed_bytes() -> None:
    plain = AppManifest.from_dict(
        {"name": "experiments", "version": "1.0.0", "displayName": "E", "description": "x"}
    )
    assert b"projectWidgets" not in plain.signing_payload()


def test_an_entry_outside_the_ui_directory_is_refused() -> None:
    errors = _manifest([dict(_WIDGET, entry="../../escape.mjs")]).validate()
    assert any("contributes.projectWidgets entry" in e for e in errors)


@pytest.mark.parametrize(
    ("widgets", "needle"),
    [
        ({"id": "w"}, "must be an array"),
        (["w"], "must be an object"),
        ([dict(_WIDGET, id="Bad")], "storage-safe slug"),
        ([_WIDGET, _WIDGET], "declared twice"),
        ([dict(_WIDGET, title="")], "title is required"),
        ([dict(_WIDGET, title="x" * 121)], "exceeds 120"),
        ([{k: v for k, v in _WIDGET.items() if k != "entry"}], "entry is required"),
        ([dict(_WIDGET, size="huge")], "size must be one of"),
        ([dict(_WIDGET, placement="sidebar")], "placement must be one of"),
        ([dict(_WIDGET, defaultEnabled="yes")], "defaultEnabled must be a boolean"),
        ([dict(_WIDGET, script="x")], "unknown keys: script"),
    ],
)
def test_malformed_widgets_refuse_the_install(widgets: object, needle: str) -> None:
    errors = _manifest(widgets).validate()
    assert any(needle in e for e in errors), errors


def test_over_the_cap_is_refused() -> None:
    rows = [dict(_WIDGET, id=f"w{i}") for i in range(MAX_PROJECT_WIDGETS_PER_APP + 1)]
    assert any("exceeds the limit" in e for e in _manifest(rows).validate())
    assert _manifest(rows[:MAX_PROJECT_WIDGETS_PER_APP]).validate() == []


def test_widgets_are_browser_ui() -> None:
    assert "projectWidgets" in BROWSER_ONLY_CONTRIBUTIONS
