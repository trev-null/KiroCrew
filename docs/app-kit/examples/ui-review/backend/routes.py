"""UI Review's in-gateway routes: run a review of one project and keep its findings.

Routes under ``/api/apps/ui-review/``:

* ``GET /projects/{project}/reviews`` lists the project's reviews, newest first.
* ``POST /projects/{project}/reviews`` with ``{"repos": [<path>, ...], "focus": "..."}``
  starts a review and answers at once with the queued review; the reviewer agent
  runs in the background through ``ctx.turns``, so every tool it asks for passes the
  host's own gate under this app's identity.

The widget reads the project's repositories from ``useProjectSpace()`` and sends
them, so the app needs no access to the gateway's project list. Reviews are kept in
``ctx.storage``, one key per project. The app imports nothing from ``kiro_crew``.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable

from aiohttp import web

AGENT = "ui-reviewer"
MAX_REVIEWS = 20
MAX_REPOS = 12
MAX_PATH = 1024
MAX_FOCUS = 500
MAX_FINDINGS = 20
TURN_TIMEOUT_SECS = 900.0
# A review still "running" this long after it started was cut off by a restart.
STALE_AFTER_SECS = 2 * 3600
SEVERITIES = ("high", "medium", "low")
_PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    handler: Callable[..., Any]


# Per process: one writer at a time for a project's key, and a strong reference to
# every running review so the event loop does not drop it half way.
_LOCK = asyncio.Lock()
_RUNNING: set[asyncio.Task[None]] = set()


def _refuse(code: str, error: str, status: int = 400) -> web.Response:
    return web.json_response({"ok": False, "code": code, "error": error}, status=status)


def _project(request: web.Request) -> str | None:
    project = request.match_info.get("project", "")
    return project if _PROJECT_RE.fullmatch(project) else None


def _key(project: str) -> str:
    return f"reviews-{project}"


def _load(ctx: Any, project: str) -> list[dict[str, Any]]:
    value = ctx.storage.get(_key(project))
    reviews = value.get("reviews") if isinstance(value, dict) else None
    return [r for r in reviews if isinstance(r, dict)] if isinstance(reviews, list) else []


def _save(ctx: Any, project: str, reviews: list[dict[str, Any]]) -> None:
    ctx.storage.set(_key(project), {"reviews": reviews[:MAX_REVIEWS]})


def _clean_repos(value: object) -> list[str] | None:
    if not isinstance(value, list) or not value or len(value) > MAX_REPOS:
        return None
    repos: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip() or len(item) > MAX_PATH:
            return None
        if any(ch in item for ch in "\r\n\x00"):
            return None
        repos.append(item.strip())
    return repos


def prompt_for(repos: list[str], focus: str) -> str:
    """The reviewer's request. Paths are listed one per line, as data."""
    lines = ["Review the user interface of these repositories:", ""]
    lines += [f"- {path}" for path in repos]
    if focus:
        lines += ["", "Pay most attention to:", focus]
    lines += ["", "Answer as the ui-review skill says, ending with the JSON object."]
    return "\n".join(lines)


def parse_reply(reply: str) -> dict[str, Any]:
    """The summary and findings in the reviewer's reply; the whole reply when unparsable.

    The skill asks for one JSON object at the end, so the scan starts at the last
    ``{`` and walks back until an object with a ``findings`` list decodes.
    """
    decoder = json.JSONDecoder()
    starts = [i for i, ch in enumerate(reply) if ch == "{"][-200:]
    for start in reversed(starts):
        try:
            data, _end = decoder.raw_decode(reply, start)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("findings"), list):
            return {"summary": str(data.get("summary") or "")[:1000], "findings": _findings(data)}
    return {"summary": reply.strip()[:1000], "findings": []}


def _findings(data: dict[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for raw in data["findings"][:MAX_FINDINGS]:
        if not isinstance(raw, dict) or not raw.get("title"):
            continue
        severity = str(raw.get("severity") or "low").lower()
        out.append(
            {
                "severity": severity if severity in SEVERITIES else "low",
                "title": str(raw["title"])[:200],
                "detail": str(raw.get("detail") or "")[:2000],
                "file": str(raw.get("file") or "")[:MAX_PATH],
            }
        )
    return out


async def _update(ctx: Any, project: str, review_id: str, **fields: Any) -> None:
    async with _LOCK:
        reviews = _load(ctx, project)
        for review in reviews:
            if review.get("id") == review_id:
                review.update(fields)
        _save(ctx, project, reviews)


async def _run(ctx: Any, project: str, review: dict[str, Any]) -> None:
    key = f"{ctx.name}-{project}-{review['id']}"
    try:
        reply = await ctx.turns.run(
            key,
            prompt_for(review["repos"], review["focus"]),
            agent=AGENT,
            timeout_secs=TURN_TIMEOUT_SECS,
        )
    except asyncio.CancelledError:
        await _update(ctx, project, review["id"], status="failed", error="Cancelled")
        raise
    except Exception as exc:  # the review is the record of the failure
        ctx.logger.warning("ui-review: review %s failed: %s", review["id"], exc)
        error = "Timed out" if isinstance(exc, asyncio.TimeoutError) else str(exc)[:300]
        await _update(
            ctx, project, review["id"], status="failed", error=error, finished=time.time()
        )
        return
    await _update(
        ctx, project, review["id"], status="done", finished=time.time(), **parse_reply(reply)
    )


def _with_stale_marked(reviews: list[dict[str, Any]], now: float) -> list[dict[str, Any]]:
    for review in reviews:
        started = review.get("started")
        if review.get("status") == "running" and isinstance(started, (int, float)):
            if now - started > STALE_AFTER_SECS:
                review["status"] = "failed"
                review["error"] = "Interrupted"
    return reviews


async def list_reviews(request: web.Request, ctx: Any) -> web.Response:
    """``GET /projects/{project}/reviews``: the project's reviews, newest first."""
    project = _project(request)
    if project is None:
        return _refuse("bad_project", "Unknown project id")
    if ctx.storage is None:
        return _refuse("storage_off", "App storage is off", 503)
    reviews = _with_stale_marked(_load(ctx, project), time.time())
    return web.json_response({"ok": True, "reviews": reviews})


async def start_review(request: web.Request, ctx: Any) -> web.Response:
    """``POST /projects/{project}/reviews``: queue a review and run it in the background."""
    project = _project(request)
    if project is None:
        return _refuse("bad_project", "Unknown project id")
    if ctx.storage is None or getattr(ctx, "turns", None) is None:
        return _refuse("turns_off", "Agent turns or storage are off for this app", 503)
    try:
        body = await request.json()
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else {}
    repos = _clean_repos(body.get("repos"))
    if repos is None:
        return _refuse("bad_repos", f"repos must be 1 to {MAX_REPOS} directory paths")
    focus = body.get("focus") or ""
    if not isinstance(focus, str) or len(focus) > MAX_FOCUS:
        return _refuse("bad_focus", f"focus must be text of at most {MAX_FOCUS} characters")
    review = {
        "id": uuid.uuid4().hex[:12],
        "status": "running",
        "started": time.time(),
        "repos": repos,
        "focus": focus.strip(),
        "summary": "",
        "findings": [],
    }
    async with _LOCK:
        reviews = _load(ctx, project)
        if any(r.get("status") == "running" for r in _with_stale_marked(reviews, time.time())):
            return _refuse("review_running", "A review of this project is already running", 409)
        _save(ctx, project, [review, *reviews])
    task = asyncio.ensure_future(_run(ctx, project, dict(review)))
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    return web.json_response({"ok": True, "review": review})


def register_routes(ctx: Any) -> list[Route]:
    return [
        Route("GET", "/projects/{project}/reviews", list_reviews),
        Route("POST", "/projects/{project}/reviews", start_review),
    ]
