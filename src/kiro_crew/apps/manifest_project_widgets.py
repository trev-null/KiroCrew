"""The manifest ``contributes.projectWidgets`` block: app widgets on a project.

A project (``kiro_crew.project_spaces``) turns apps on for itself, and each enabled app
may draw widgets there: a card on the project's overview grid, or a tab of its own
beside the overview. The host owns the grid, the tab strip and the layout; the app
supplies only the body, an ESM module mounted through the same in-process app host
``ui.pages`` and ``panelTabs`` use, and it reads the project it is drawn on through
the SDK's ``useProjectSpace()``. No app code runs anywhere a project does not enable it.

What a declaration can and cannot do is decided here, before anything reads it:

- ``id`` is a storage-safe slug (``[a-z][a-z0-9_-]{0,63}``), unique in the app;
- ``title`` (1 to 120 UTF-16 units), ``description`` and ``icon`` (at most 120 each)
  are app literals the host renders as text;
- ``entry`` is required; that it stays inside the app's ``ui/`` directory is checked
  by ``AppManifest.validate``, which knows the app root;
- ``size`` is one of :data:`WIDGET_SIZES` and ``placement`` one of
  :data:`WIDGET_PLACEMENTS`;
- ``defaultEnabled`` is a boolean: a new project turns the app on unless the person
  unticks it;
- an app declares at most :data:`MAX_PROJECT_WIDGETS_PER_APP` widgets.

A malformed block is kept with its errors: ``AppManifest.validate`` refuses the
install. ``website/src/pages/projectSpaces/projectWidgets.ts`` mirrors every rule,
because a manifest can reach the dashboard without passing this check.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

#: Mirrored by ``MAX_PROJECT_WIDGETS_PER_APP`` in ``projectWidgets.ts``.
MAX_PROJECT_WIDGETS_PER_APP = 6
#: Same bound as a panel tab's labels (``_MAX_TITLE`` in ``manifest_contributes``).
MAX_PROJECT_WIDGET_TEXT = 120
#: Same grammar as a panel-tab id: it keys the project's stored layout.
PROJECT_WIDGET_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}\Z")
#: How many grid columns a card spans on the overview: one, two, three or the row.
WIDGET_SIZES = ("small", "medium", "large", "full")
#: ``overview`` is a card on the grid; ``tab`` is a page of its own beside it.
WIDGET_PLACEMENTS = ("overview", "tab")
_KEYS = frozenset(
    {"id", "title", "description", "icon", "entry", "size", "placement", "defaultEnabled"}
)


def _js_len(text: str) -> int:
    """Length the way JavaScript's ``.length`` counts it, so both sides cap alike."""
    return len(text.encode("utf-16-le", errors="surrogatepass")) // 2


@dataclass(frozen=True)
class ProjectWidget:
    id: str
    title: str
    entry: str
    description: str = ""
    icon: str = ""
    size: str = "medium"
    placement: str = "overview"
    defaultEnabled: bool = False  # noqa: N815

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "title": self.title,
            "entry": self.entry,
            "size": self.size,
            "placement": self.placement,
        }
        if self.description:
            out["description"] = self.description
        if self.icon:
            out["icon"] = self.icon
        if self.defaultEnabled:
            out["defaultEnabled"] = True
        return out


def _text_error(where: str, name: str, value: object, *, required: bool) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str):
        return f"{where}.{name} must be a string"
    if required and not value.strip():
        return f"{where}.{name} is required"
    if _js_len(value) > MAX_PROJECT_WIDGET_TEXT:
        return f"{where}.{name} exceeds {MAX_PROJECT_WIDGET_TEXT} characters"
    return None


def _read_entry(where: str, entry: dict[str, Any], seen: set[str]) -> ProjectWidget | str:
    """One widget, or the reason it is refused."""
    widget_id = entry.get("id")
    if not isinstance(widget_id, str) or not PROJECT_WIDGET_ID_RE.match(widget_id):
        return f"{where}.id must be a storage-safe slug ([a-z][a-z0-9_-], at most 64)"
    if widget_id in seen:
        return f"{where}.id {widget_id!r} is declared twice"
    seen.add(widget_id)
    for name, required in (("title", True), ("description", False), ("icon", False)):
        problem = _text_error(where, name, entry.get(name), required=required)
        if problem:
            return problem
    path = entry.get("entry")
    if not isinstance(path, str) or not path:
        return f"{where}.entry is required"
    size = entry.get("size", "medium")
    if size not in WIDGET_SIZES:
        return f"{where}.size must be one of {', '.join(WIDGET_SIZES)}"
    placement = entry.get("placement", "overview")
    if placement not in WIDGET_PLACEMENTS:
        return f"{where}.placement must be one of {', '.join(WIDGET_PLACEMENTS)}"
    default_enabled = entry.get("defaultEnabled", False)
    if not isinstance(default_enabled, bool):
        return f"{where}.defaultEnabled must be a boolean"
    return ProjectWidget(
        id=widget_id,
        title=str(entry["title"]),
        entry=path,
        description=str(entry.get("description") or ""),
        icon=str(entry.get("icon") or ""),
        size=str(size),
        placement=str(placement),
        defaultEnabled=default_enabled,
    )


@dataclass
class ProjectWidgetsConfig:
    widgets: list[ProjectWidget] = field(default_factory=list)
    #: Problems found while reading; any one refuses the install. Not serialized.
    errors: list[str] = field(default_factory=list)

    @classmethod
    def from_value(cls, value: object) -> ProjectWidgetsConfig:
        if value is None:
            return cls()
        if not isinstance(value, list):
            return cls(errors=["contributes.projectWidgets must be an array"])
        if len(value) > MAX_PROJECT_WIDGETS_PER_APP:
            # Refused before any widget is kept, so an over-cap list retains nothing.
            return cls(
                errors=[
                    f"contributes.projectWidgets: {len(value)} widgets exceeds the limit "
                    f"of {MAX_PROJECT_WIDGETS_PER_APP}"
                ]
            )
        errors: list[str] = []
        widgets: list[ProjectWidget] = []
        seen: set[str] = set()
        for index, entry in enumerate(value):
            where = f"contributes.projectWidgets[{index}]"
            if not isinstance(entry, dict):
                errors.append(f"{where} must be an object")
                continue
            unknown = sorted(set(entry) - _KEYS)
            if unknown:
                errors.append(f"{where} has unknown keys: {', '.join(unknown)}")
            read = _read_entry(where, entry, seen)
            if isinstance(read, str):
                errors.append(read)
            else:
                widgets.append(read)
        return cls(widgets=widgets, errors=errors)

    def to_list(self) -> list[dict[str, Any]]:
        return [w.to_dict() for w in self.widgets]
