"""Experiments' in-gateway routes: test one hypothesis about a project and keep the verdict.

Routes under ``/api/apps/experiments/``:

* ``GET /projects/{project}/experiments`` lists the project's experiments, newest first.
* ``POST /projects/{project}/experiments`` with
  ``{"hypothesis": "...", "repos": [<path>, ...]}`` queues an experiment and answers at
  once; the experimenter agent runs it in the background through ``ctx.turns``, so
  every tool it asks for passes the host's own gate under this app's identity.
* ``GET /projects/{project}/experiments/{experiment}/images/{name}`` answers one of
  the images the experiment saved (screenshots of the baseline and the variant, or a
  figure), only one the finished experiment recorded.

The report the agent returns (``report.py``) carries metrics, chart series, a step
timeline and the images it saved in the experiment's capture folder
(``captures.py``), so the widgets can show what the experiment looked like.

The widget reads the project's repositories from ``useProjectSpace()`` and sends
them, so the app needs no access to the gateway's project list. Experiments are kept
in ``ctx.storage``, one key per project. The app imports nothing from ``kiro_crew``.
"""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable

from aiohttp import web

from . import captures
from .report import VERDICTS, parse_reply

__all__ = ["VERDICTS", "parse_reply", "register_routes"]

AGENT = "experimenter"
MAX_EXPERIMENTS = 50
MAX_RUNNING = 2
MAX_REPOS = 12
MAX_PATH = 1024
MAX_HYPOTHESIS = 500
TURN_TIMEOUT_SECS = 1800.0
# An experiment still "running" this long after it started was cut off by a restart.
STALE_AFTER_SECS = 3 * 3600
_PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_ID_RE = re.compile(r"^[0-9a-f]{12}$")


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    handler: Callable[..., Any]


# Per process: one writer at a time, and a strong reference to every running
# experiment so the event loop does not drop it half way.
_LOCK = asyncio.Lock()
_RUNNING: set[asyncio.Task[None]] = set()


def _refuse(code: str, error: str, status: int = 400) -> web.Response:
    return web.json_response({"ok": False, "code": code, "error": error}, status=status)


def _project(request: web.Request) -> str | None:
    project = request.match_info.get("project", "")
    return project if _PROJECT_RE.fullmatch(project) else None


def _key(project: str) -> str:
    return f"experiments-{project}"


def _load(ctx: Any, project: str) -> list[dict[str, Any]]:
    value = ctx.storage.get(_key(project))
    items = value.get("experiments") if isinstance(value, dict) else None
    return [e for e in items if isinstance(e, dict)] if isinstance(items, list) else []


def _data_dir(ctx: Any) -> Any:
    return getattr(ctx, "data_dir", None)


def _save(ctx: Any, project: str, experiments: list[dict[str, Any]]) -> None:
    kept = experiments[:MAX_EXPERIMENTS]
    ctx.storage.set(_key(project), {"experiments": kept})
    if len(experiments) > len(kept):
        captures.remove_dropped(_data_dir(ctx), project, kept)


def _clean_text(value: object, limit: int) -> str | None:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        return None
    return value.strip()


def _clean_repos(value: object) -> list[str] | None:
    if not isinstance(value, list) or not value or len(value) > MAX_REPOS:
        return None
    repos = [_clean_text(item, MAX_PATH) for item in value]
    if any(r is None or any(ch in r for ch in "\r\n\x00") for r in repos):
        return None
    return [r for r in repos if r is not None]


def prompt_for(hypothesis: str, repos: list[str], capture_dir: str = "") -> str:
    """The experimenter's request. The hypothesis and paths are quoted as data."""
    lines = ["Test this hypothesis with one small, reversible experiment:", ""]
    lines += [f"> {line}" for line in hypothesis.splitlines() or [hypothesis]]
    lines += ["", "It is about these repositories:", ""]
    lines += [f"- {path}" for path in repos]
    if capture_dir:
        lines += [
            "",
            "Save any screenshot or figure that shows what the experiment looked like",
            f"(PNG, JPEG, WebP or GIF, at most 5 MB each) in this folder: {capture_dir}",
        ]
    lines += ["", "Answer as the run-experiment skill says, ending with the JSON object."]
    return "\n".join(lines)


async def _update(ctx: Any, project: str, experiment_id: str, **fields: Any) -> None:
    async with _LOCK:
        experiments = _load(ctx, project)
        for experiment in experiments:
            if experiment.get("id") == experiment_id:
                experiment.update(fields)
        _save(ctx, project, experiments)


async def _run(ctx: Any, project: str, experiment: dict[str, Any]) -> None:
    key = f"{ctx.name}-{project}-{experiment['id']}"
    folder = captures.folder(_data_dir(ctx), project, experiment["id"])
    try:
        await asyncio.to_thread(captures.prepare, folder)
        reply = await ctx.turns.run(
            key,
            prompt_for(experiment["hypothesis"], experiment["repos"], str(folder or "")),
            agent=AGENT,
            timeout_secs=TURN_TIMEOUT_SECS,
        )
    except asyncio.CancelledError:
        await _update(ctx, project, experiment["id"], status="failed", error="Cancelled")
        raise
    except Exception as exc:  # the experiment is the record of the failure
        ctx.logger.warning("experiments: experiment %s failed: %s", experiment["id"], exc)
        error = "Timed out" if isinstance(exc, asyncio.TimeoutError) else str(exc)[:300]
        await _update(
            ctx, project, experiment["id"], status="failed", error=error, finished=time.time()
        )
        return
    report = parse_reply(reply)
    report["images"] = await asyncio.to_thread(captures.collect, folder, report["images"])
    await _update(ctx, project, experiment["id"], status="done", finished=time.time(), **report)


def _with_stale_marked(experiments: list[dict[str, Any]], now: float) -> list[dict[str, Any]]:
    for experiment in experiments:
        started = experiment.get("started")
        if experiment.get("status") == "running" and isinstance(started, (int, float)):
            if now - started > STALE_AFTER_SECS:
                experiment["status"] = "failed"
                experiment["error"] = "Interrupted"
    return experiments


async def list_experiments(request: web.Request, ctx: Any) -> web.Response:
    """``GET /projects/{project}/experiments``: the project's experiments, newest first."""
    project = _project(request)
    if project is None:
        return _refuse("bad_project", "Unknown project id")
    if ctx.storage is None:
        return _refuse("storage_off", "App storage is off", 503)
    experiments = _with_stale_marked(_load(ctx, project), time.time())
    return web.json_response({"ok": True, "experiments": experiments})


async def start_experiment(request: web.Request, ctx: Any) -> web.Response:
    """``POST /projects/{project}/experiments``: queue an experiment and run it."""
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
    hypothesis = _clean_text(body.get("hypothesis"), MAX_HYPOTHESIS)
    if hypothesis is None:
        return _refuse("bad_hypothesis", f"hypothesis must be 1 to {MAX_HYPOTHESIS} characters")
    repos = _clean_repos(body.get("repos"))
    if repos is None:
        return _refuse("bad_repos", f"repos must be 1 to {MAX_REPOS} directory paths")
    experiment = {
        "id": uuid.uuid4().hex[:12],
        "status": "running",
        "started": time.time(),
        "hypothesis": hypothesis,
        "repos": repos,
        "verdict": "",
        "method": "",
        "result": "",
        "next": "",
        "images": [],
    }
    async with _LOCK:
        experiments = _with_stale_marked(_load(ctx, project), time.time())
        if sum(1 for e in experiments if e.get("status") == "running") >= MAX_RUNNING:
            return _refuse(
                "too_many_running", f"At most {MAX_RUNNING} experiments run at once", 409
            )
        _save(ctx, project, [experiment, *experiments])
    task = asyncio.ensure_future(_run(ctx, project, dict(experiment)))
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    return web.json_response({"ok": True, "experiment": experiment})


async def experiment_image(request: web.Request, ctx: Any) -> web.Response:
    """``GET /projects/{project}/experiments/{experiment}/images/{name}``: one saved image."""
    project = _project(request)
    experiment_id = request.match_info.get("experiment", "")
    name = request.match_info.get("name", "")
    if project is None or not _ID_RE.fullmatch(experiment_id):
        return _refuse("bad_project", "Unknown project or experiment id")
    if ctx.storage is None:
        return _refuse("storage_off", "App storage is off", 503)
    experiment = next((e for e in _load(ctx, project) if e.get("id") == experiment_id), None)
    images = experiment.get("images") if experiment else None
    if not isinstance(images, list) or not any(
        isinstance(i, dict) and i.get("file") == name for i in images
    ):
        return _refuse("no_image", "The experiment saved no such image", 404)
    folder = captures.folder(_data_dir(ctx), project, experiment_id)
    found = await asyncio.to_thread(captures.read, folder, name)
    if found is None:
        return _refuse("no_image", "The image is gone", 404)
    body, kind = found
    return web.Response(
        body=body,
        content_type=kind,
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


def register_routes(ctx: Any) -> list[Route]:
    return [
        Route("GET", "/projects/{project}/experiments", list_experiments),
        Route("POST", "/projects/{project}/experiments", start_experiment),
        Route(
            "GET", "/projects/{project}/experiments/{experiment}/images/{name}", experiment_image
        ),
    ]
