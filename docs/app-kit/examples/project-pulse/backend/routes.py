"""Project Pulse's in-gateway routes: what changed in a project, who wrote it, and why.

Routes under ``/api/apps/project-pulse/``:

* ``POST /projects/{project}/pulse`` with ``{"repos": [<path>, ...]}`` reads the
  repositories with git (``git_pulse``) and answers the recent checkpoints, the
  agent-versus-person attribution of the last 30 days, and the branches in flight.
  Three widgets ask at once, so one read is shared for 30 seconds per repository set.
* ``GET /projects/{project}/questions`` lists the questions asked about the project's
  history, newest first.
* ``POST /projects/{project}/questions`` with ``{"question": "...", "repos": [...]}``
  asks the ``historian`` agent through ``ctx.turns``, so every tool it uses passes the
  host's tool gate under this app's identity; it answers at once with the queued
  question.

The widget reads the repositories from ``useProjectSpace()``, so the app needs no
access to the gateway's project list. The app imports nothing from ``kiro_crew``.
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

from . import git_pulse

AGENT = "historian"
CACHE_SECS = 30.0
MAX_REPOS = 12
MAX_PATH = 1024
MAX_QUESTION = 500
MAX_QUESTIONS = 30
TURN_TIMEOUT_SECS = 900.0
STALE_AFTER_SECS = 2 * 3600
_PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    handler: Callable[..., Any]


#: The clock every route reads, so a test can freeze it here.
_now = time.time
_LOCK = asyncio.Lock()
_RUNNING: set[asyncio.Task[None]] = set()
# repos tuple -> (read time, the read in flight or done). Shared by the widgets of
# one project, so opening its overview runs git once, not once per card.
_PULSES: dict[tuple[str, ...], tuple[float, asyncio.Future[dict[str, Any]]]] = {}


def _refuse(code: str, error: str, status: int = 400) -> web.Response:
    return web.json_response({"ok": False, "code": code, "error": error}, status=status)


def _project(request: web.Request) -> str | None:
    project = request.match_info.get("project", "")
    return project if _PROJECT_RE.fullmatch(project) else None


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


async def _body(request: web.Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except ValueError:
        body = None
    return body if isinstance(body, dict) else {}


async def _read(repos: list[str], now: float) -> dict[str, Any]:
    key = tuple(repos)
    cached = _PULSES.get(key)
    if cached is not None and now - cached[0] < CACHE_SECS:
        return await asyncio.shield(cached[1])
    future: asyncio.Future[dict[str, Any]] = asyncio.ensure_future(_fresh(repos, now))
    _PULSES[key] = (now, future)
    for stale in [k for k, (at, _f) in _PULSES.items() if now - at >= CACHE_SECS]:
        _PULSES.pop(stale, None)
    try:
        return await asyncio.shield(future)
    except Exception:
        _PULSES.pop(key, None)  # a failed read is not served to the next widget
        raise


async def _fresh(repos: list[str], now: float) -> dict[str, Any]:
    return (await git_pulse.read_pulse(repos, now)).to_dict()


async def pulse(request: web.Request, ctx: Any) -> web.Response:
    """``POST /projects/{project}/pulse``: checkpoints, attribution and trails."""
    if _project(request) is None:
        return _refuse("bad_project", "Unknown project id")
    repos = _clean_repos((await _body(request)).get("repos"))
    if repos is None:
        return _refuse("bad_repos", f"repos must be 1 to {MAX_REPOS} directory paths")
    try:
        data = await _read(repos, _now())
    except (OSError, git_pulse.GitError) as exc:  # git missing or unusable
        ctx.logger.warning("project-pulse: git read failed: %s", exc)
        return _refuse("git_unavailable", "Could not read the repositories with git", 503)
    return web.json_response({"ok": True, **data})


def _qkey(project: str) -> str:
    return f"questions-{project}"


def _load(ctx: Any, project: str) -> list[dict[str, Any]]:
    value = ctx.storage.get(_qkey(project))
    items = value.get("questions") if isinstance(value, dict) else None
    return [q for q in items if isinstance(q, dict)] if isinstance(items, list) else []


def _save(ctx: Any, project: str, questions: list[dict[str, Any]]) -> None:
    ctx.storage.set(_qkey(project), {"questions": questions[:MAX_QUESTIONS]})


def prompt_for(question: str, repos: list[str]) -> str:
    """The historian's request. The question and paths are quoted as data."""
    lines = ["Answer this question about the history of these repositories:", ""]
    lines += [f"> {line}" for line in question.splitlines() or [question]]
    lines += ["", "Repositories:", ""] + [f"- {path}" for path in repos]
    lines += ["", "Answer as the project-history skill says, ending with the JSON object."]
    return "\n".join(lines)


def parse_reply(reply: str) -> dict[str, Any]:
    """The answer, the commits it cites and the steps taken; the whole reply when unparsable."""
    decoder = json.JSONDecoder()
    starts = [i for i, ch in enumerate(reply) if ch == "{"][-200:]
    for start in reversed(starts):
        try:
            data, _end = decoder.raw_decode(reply, start)
        except ValueError:
            continue
        if isinstance(data, dict) and "answer" in data:
            commits = data.get("commits") if isinstance(data.get("commits"), list) else []
            steps = data.get("steps") if isinstance(data.get("steps"), list) else []
            return {
                "answer": str(data.get("answer") or "")[:4000],
                "commits": [str(c)[:40] for c in commits[:10]],
                "steps": [str(s)[:200] for s in steps[:8]],
            }
    return {"answer": reply.strip()[:4000], "commits": [], "steps": []}


async def _update(ctx: Any, project: str, question_id: str, **fields: Any) -> None:
    async with _LOCK:
        questions = _load(ctx, project)
        for question in questions:
            if question.get("id") == question_id:
                question.update(fields)
        _save(ctx, project, questions)


async def _run(ctx: Any, project: str, question: dict[str, Any]) -> None:
    key = f"{ctx.name}-{project}-{question['id']}"
    try:
        reply = await ctx.turns.run(
            key,
            prompt_for(question["question"], question["repos"]),
            agent=AGENT,
            timeout_secs=TURN_TIMEOUT_SECS,
        )
    except asyncio.CancelledError:
        await _update(ctx, project, question["id"], status="failed", error="Cancelled")
        raise
    except Exception as exc:  # the question is the record of the failure
        ctx.logger.warning("project-pulse: question %s failed: %s", question["id"], exc)
        error = "Timed out" if isinstance(exc, asyncio.TimeoutError) else str(exc)[:300]
        await _update(ctx, project, question["id"], status="failed", error=error, finished=_now())
        return
    await _update(
        ctx, project, question["id"], status="done", finished=_now(), **parse_reply(reply)
    )


def _with_stale_marked(questions: list[dict[str, Any]], now: float) -> list[dict[str, Any]]:
    for question in questions:
        started = question.get("started")
        if question.get("status") == "running" and isinstance(started, (int, float)):
            if now - started > STALE_AFTER_SECS:
                question["status"] = "failed"
                question["error"] = "Interrupted"
    return questions


async def list_questions(request: web.Request, ctx: Any) -> web.Response:
    """``GET /projects/{project}/questions``: the project's questions, newest first."""
    project = _project(request)
    if project is None:
        return _refuse("bad_project", "Unknown project id")
    if ctx.storage is None:
        return _refuse("storage_off", "App storage is off", 503)
    return web.json_response(
        {"ok": True, "questions": _with_stale_marked(_load(ctx, project), _now())}
    )


async def ask(request: web.Request, ctx: Any) -> web.Response:
    """``POST /projects/{project}/questions``: queue a question and answer it."""
    project = _project(request)
    if project is None:
        return _refuse("bad_project", "Unknown project id")
    if ctx.storage is None or getattr(ctx, "turns", None) is None:
        return _refuse("turns_off", "Agent turns or storage are off for this app", 503)
    body = await _body(request)
    text = body.get("question")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_QUESTION:
        return _refuse("bad_question", f"question must be 1 to {MAX_QUESTION} characters")
    repos = _clean_repos(body.get("repos"))
    if repos is None:
        return _refuse("bad_repos", f"repos must be 1 to {MAX_REPOS} directory paths")
    question = {
        "id": uuid.uuid4().hex[:12],
        "status": "running",
        "started": _now(),
        "question": text.strip(),
        "repos": repos,
        "answer": "",
        "commits": [],
        "steps": [],
    }
    async with _LOCK:
        questions = _with_stale_marked(_load(ctx, project), _now())
        if any(q.get("status") == "running" for q in questions):
            return _refuse(
                "question_running", "A question about this project is still being answered", 409
            )
        _save(ctx, project, [question, *questions])
    task = asyncio.ensure_future(_run(ctx, project, dict(question)))
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    return web.json_response({"ok": True, "question": question})


def register_routes(ctx: Any) -> list[Route]:
    return [
        Route("POST", "/projects/{project}/pulse", pulse),
        Route("GET", "/projects/{project}/questions", list_questions),
        Route("POST", "/projects/{project}/questions", ask),
    ]
