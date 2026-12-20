"""The project store: ``project_spaces.json`` under the data home.

Every read is lenient and every write is strict. The file is the person's own and
may be hand-edited, so a read keeps each well-formed project and drops a malformed
field or row on its own rather than failing the whole list; a write re-validates
every field it is handed, so nothing the dashboard sends reaches disk unchecked.

Writes are serialized across processes by a sidecar ``flock`` (the same helper the
milestones table uses), so two gateways on one home, or a CLI beside a gateway,
cannot lose each other's change.

The file is a ``READONLY`` crew-home leaf: an agent shell can read it but never write
it, because its ``repos[]`` name the directories app agents and git reads run in.
Saves therefore go through ``rewrite_in_place``, which keeps the inode a running
sandbox has bound read-only; a rename would detach that seal and leave the new file
writable inside it. A read in this process waits on the same lock as a write, so it
never sees a rewrite half done. A served row's repositories are re-validated the way
a folder's ``project_dir`` is, so a hand-planted path never reaches an app.

What a project may hold is closed here: the fields of :data:`EDITABLE_FIELDS`, the
repository rows the create route writes, and the id, folder and timestamps the
server stamps. A key the server did not write is dropped on the next save.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import unicodedata
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from kiro_crew.atomic_write import rewrite_in_place
from kiro_crew.config.paths import config_dir
from kiro_crew.platform_lock_compat import file_lock, open_lock_file
from kiro_crew.user_json import loads_user_json

logger = logging.getLogger(__name__)

_FILE = "project_spaces.json"
_VERSION = 1

#: Held by every read and write in this process. ``rewrite_in_place`` is not
#: crash-atomic, so a read racing a save could otherwise see a torn record.
_IO_LOCK = threading.Lock()

#: Most projects one home holds. Each owns a chat folder, and the folder store has
#: its own cap (``MAX_CHAT_FOLDERS``), so this stays well under it.
MAX_WORKSPACES = 200
MAX_NAME = 100
MAX_DESCRIPTION = 2000
#: Repositories per project; each is a chat folder under the project's own.
MAX_REPOS = 12
MAX_APPS = 32
MAX_BOTS = 16
#: Longest Bot reference: a Bot's name, as ``GET /v1/crew/bots`` gives it.
MAX_BOT_REF = 100
#: An app name, as ``KEBAB_RE`` in ``apps.manifest_names`` reads one, capped.
MAX_APP_NAME = 64
#: ``<app>:<widget>`` keys of widgets the person hid on this project's overview.
MAX_HIDDEN_WIDGETS = MAX_APPS * 6

#: The fields a PATCH may change. ``repos`` takes only a subset of the rows already
#: stored (removing a repository); adding one goes through the repos route, which
#: validates the directory and files a folder for it.
EDITABLE_FIELDS = ("name", "description", "apps", "bots", "hidden_widgets", "repos")


class ProjectFieldError(ValueError):
    """A field the dashboard sent cannot be stored; ``code`` is the wire contract."""

    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


def _path() -> Path:
    return config_dir() / _FILE


def _clean_text(raw: object, limit: int) -> str | None:
    """*raw* trimmed with control characters removed, or ``None`` when not text."""
    if not isinstance(raw, str):
        return None
    kept = "".join(ch for ch in raw if ch in "\n\t" or not unicodedata.category(ch).startswith("C"))
    return kept.strip()[:limit]


def _app_name_ok(name: object) -> bool:
    from kiro_crew.apps.manifest_names import KEBAB_RE

    return isinstance(name, str) and 0 < len(name) <= MAX_APP_NAME and bool(KEBAB_RE.match(name))


def _bot_ref_ok(ref: object) -> bool:
    cleaned = _clean_text(ref, MAX_BOT_REF)
    return bool(cleaned) and cleaned == ref


def _widget_key_ok(key: object) -> bool:
    if not isinstance(key, str) or key.count(":") != 1:
        return False
    app, widget = key.split(":")
    from kiro_crew.apps.manifest_project_widgets import PROJECT_WIDGET_ID_RE

    return _app_name_ok(app) and bool(PROJECT_WIDGET_ID_RE.match(widget))


def _unique(values: list[Any]) -> list[Any]:
    return list(dict.fromkeys(values))


def clean_name(raw: object) -> str:
    name = _clean_text(raw, MAX_NAME)
    if not name:
        raise ProjectFieldError("name is required", "project_name_required")
    return name.replace("\n", " ").replace("\t", " ")


def clean_description(raw: object) -> str:
    if raw is None:
        return ""
    text = _clean_text(raw, MAX_DESCRIPTION)
    if text is None:
        raise ProjectFieldError("description must be text", "project_description_invalid")
    return text


def _clean_list(raw: object, *, ok: Callable[[object], bool], limit: int, field: str) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, list) or not all(ok(v) for v in raw):
        raise ProjectFieldError(f"{field} must be a list of names", f"project_{field}_invalid")
    kept = _unique(raw)
    if len(kept) > limit:
        raise ProjectFieldError(
            f"a project holds at most {limit} {field}", f"project_{field}_too_many"
        )
    return kept


def clean_apps(raw: object) -> list[str]:
    return _clean_list(raw, ok=_app_name_ok, limit=MAX_APPS, field="apps")


def clean_bots(raw: object) -> list[str]:
    return _clean_list(raw, ok=_bot_ref_ok, limit=MAX_BOTS, field="bots")


def clean_hidden_widgets(raw: object) -> list[str]:
    return _clean_list(raw, ok=_widget_key_ok, limit=MAX_HIDDEN_WIDGETS, field="hidden_widgets")


def _repo_row(raw: object) -> dict[str, str] | None:
    """One stored repository row, or ``None`` when it is not one the server wrote."""
    if not isinstance(raw, dict):
        return None
    path, folder_id, name = raw.get("path"), raw.get("folder_id"), raw.get("name")
    if not (isinstance(path, str) and path and isinstance(folder_id, str) and folder_id):
        return None
    label = _clean_text(name, MAX_NAME) or Path(path).name or path
    return {"path": path, "folder_id": folder_id, "name": label}


def _row(raw: object) -> dict[str, Any] | None:
    """One stored project, each field read on its own; ``None`` when unusable."""
    if not isinstance(raw, dict):
        return None
    wid, folder_id = raw.get("id"), raw.get("folder_id")
    if not (isinstance(wid, str) and wid and isinstance(folder_id, str) and folder_id):
        return None
    try:
        name = clean_name(raw.get("name"))
    except ProjectFieldError:
        return None

    def lenient(clean: Callable[[object], Any], value: object, empty: Any) -> Any:
        try:
            return clean(value)
        except ProjectFieldError:
            return empty

    repos = [r for r in (_repo_row(x) for x in raw.get("repos") or []) if r is not None]
    created = raw.get("created_at")
    updated = raw.get("updated_at")
    return {
        "id": wid,
        "name": name,
        "description": lenient(clean_description, raw.get("description"), ""),
        "folder_id": folder_id,
        "repos": repos[:MAX_REPOS],
        "apps": lenient(clean_apps, raw.get("apps"), []),
        "bots": lenient(clean_bots, raw.get("bots"), []),
        "hidden_widgets": lenient(clean_hidden_widgets, raw.get("hidden_widgets"), []),
        "created_at": created if isinstance(created, (int, float)) else 0,
        "updated_at": updated if isinstance(updated, (int, float)) else 0,
    }


def _repo_still_valid(path: str) -> bool:
    """Whether a stored repository *path* still passes the ``project_dir`` checks.

    The create and repos routes store the resolved path, so a row whose path no
    longer resolves to itself, or that is relative, sensitive or not a directory,
    was not written by them as it stands: it is left out of what is served.
    """
    from kiro_crew.dashboard.chat_folders_paths import _resolve_project_dir

    resolved, err = _resolve_project_dir(path)
    return err is None and os.path.normcase(resolved) == os.path.normcase(path)


def served(row: dict[str, Any]) -> dict[str, Any]:
    """*row* with only the repositories that still validate. Blocking (touches disk).

    Only what is served is filtered: the stored row keeps every repository, so a
    directory that is briefly missing (an unmounted drive) comes back when it does.
    """
    return dict(row, repos=[r for r in row["repos"] if _repo_still_valid(r["path"])])


def load(*, strict: bool = False) -> list[dict[str, Any]]:
    """Every readable project, oldest first, as served. Blocking.

    ``strict`` raises on an unreadable file or a non-object root, so a writer never
    replaces a file it could not read with an empty list. A strict load is the
    writer's and returns the rows as stored; a lenient one re-validates each row's
    repositories (:func:`served`).
    """
    if strict:
        return _read(strict=True)
    with _IO_LOCK:
        rows = _read(strict=False)
    return [served(r) for r in rows]


def _read(*, strict: bool) -> list[dict[str, Any]]:
    try:
        raw = loads_user_json(_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError, RecursionError):
        if strict:
            raise
        logger.warning("%s unreadable; listing no projects", _FILE, exc_info=True)
        return []
    if not isinstance(raw, dict):
        if strict:
            raise ValueError(f"{_FILE} must contain an object")
        return []
    rows = raw.get("projects")
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in rows if isinstance(rows, list) else []:
        row = _row(item)
        if row is not None and row["id"] not in seen:
            seen.add(row["id"])
            out.append(row)
    return out[:MAX_WORKSPACES]


def get(project_id: str) -> dict[str, Any] | None:
    return next((w for w in load() if w["id"] == project_id), None)


def _save(rows: list[dict[str, Any]]) -> None:
    rewrite_in_place(
        _path(),
        json.dumps({"version": _VERSION, "projects": rows}, indent=2, sort_keys=True) + "\n",
        restrict_to_owner=True,
    )


@contextmanager
def _locked() -> Iterator[list[dict[str, Any]]]:
    """The stored list, held under the sidecar lock; saved when the block returns."""
    lock_path = _path().with_name(_FILE + ".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with _IO_LOCK, open_lock_file(lock_path) as fd, file_lock(fd):
        rows = _read(strict=True)
        before = json.dumps(rows, sort_keys=True)
        yield rows
        if json.dumps(rows, sort_keys=True) != before:
            _save(rows)


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def create(record: dict[str, Any]) -> dict[str, Any]:
    """Append *record* (already validated by the route). Blocking.

    Raises:
        ProjectFieldError: ``project_cap_reached`` when the home is full.
    """
    row = _row(record)
    if row is None:
        raise ProjectFieldError("project record is malformed", "project_invalid")
    now = time.time()
    row["created_at"] = row["updated_at"] = now
    with _locked() as rows:
        if len(rows) >= MAX_WORKSPACES:
            raise ProjectFieldError(f"at most {MAX_WORKSPACES} projects", "project_cap_reached")
        rows.append(row)
    return served(row)


def update(project_id: str, mutate: Callable[[dict[str, Any]], None]) -> dict[str, Any] | None:
    """Apply *mutate* to one stored project under the lock. Blocking.

    *mutate* edits the row in place and may raise :class:`ProjectFieldError`, in
    which case nothing is written. Returns the saved row, or ``None`` when no
    project has that id.
    """
    with _locked() as rows:
        index = next((i for i, w in enumerate(rows) if w["id"] == project_id), None)
        if index is None:
            return None
        draft = json.loads(json.dumps(rows[index]))
        mutate(draft)
        row = _row(draft)
        if row is None:
            raise ProjectFieldError("project record is malformed", "project_invalid")
        row["created_at"] = rows[index]["created_at"]
        row["updated_at"] = time.time()
        rows[index] = row
    return served(row)


def delete(project_id: str) -> dict[str, Any] | None:
    """Remove one project record; its folder and threads stay. Blocking."""
    with _locked() as rows:
        index = next((i for i, w in enumerate(rows) if w["id"] == project_id), None)
        if index is None:
            return None
        return rows.pop(index)
