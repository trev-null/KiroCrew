"""``runner_targets`` and ``runner_run``: an agent borrows a pool runner for a step.

Thin calls to the gateway (``/api/connected-servers/runner-targets`` and
``/runner-run``, :mod:`kiro_crew.dashboard.handlers.connected_server_runners`),
for the strictly verified calling session. The gateway signs in to the server
as the person; this process never holds that sign-in.

``runner_run`` packs the files to send HERE, in the tool's own process, so the
session's sandbox and ``safe_read_file_bytes_nolink`` (:mod:`kiro_crew.hooks`) decide
what may be read: a file the agent could not read is skipped, never
sent. What comes back is unpacked here too, into ``workdir`` only
(:func:`tarfile.data_filter`). Stateless: a long wait answers a ``continue``
value the agent passes back.
"""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import tarfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from kiro_crew import mcp_core
from kiro_crew.mcp_tools.catalog.runner_pools import schemas  # noqa: F401

TARGETS_PATH = "/api/connected-servers/runner-targets"
RUN_PATH = "/api/connected-servers/runner-run"
#: The gateway's own wait for one call is at most 280 s, and a transfer may add some.
_RUN_TIMEOUT_S = 600.0
#: The largest archive sent: what the gateway forwards (``pool_client.MAX_ARCHIVE_BYTES``).
MAX_SEND_BYTES = 40 * (1 << 20)
MAX_SEND_FILES = 20000
MAX_OUTPUT_CHARS = 16000
_REFUSAL = (
    "Refused: this session's identity could not be verified strictly, so it cannot "
    "borrow a runner. Ask from the parent session instead."
)


def _error(answer: Any, fallback: str) -> str:
    if not isinstance(answer, dict):
        return f"Error: {fallback}"
    code = answer.get("code")
    return f"Error: {answer.get('error') or fallback}" + (f" ({code})" if code else "")


def runner_targets(name: str, args: dict[str, Any]) -> str:
    session, refusal = mcp_core.require_strict_session_key(_REFUSAL)
    if not session:
        return refusal
    body = {"server": args["server"]} if isinstance(args.get("server"), str) else {}
    answer = mcp_core._post(TARGETS_PATH, body, session_key=session, timeout=60.0)
    if not isinstance(answer, dict) or "pools" not in answer:
        return _error(answer, "the gateway did not answer")
    return json.dumps(answer, ensure_ascii=False)


def _tracked(workdir: Path) -> list[str]:
    """The folder's git-tracked files, or none when it is not a git checkout."""
    try:
        done = subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "-C", str(workdir), "ls-files", "-z"],
            capture_output=True,
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if done.returncode != 0:
        return []
    return [p for p in done.stdout.decode("utf-8", "replace").split("\0") if p]


def _expand(workdir: Path, paths: list[str]) -> list[str]:
    """Each path under ``workdir``, a folder as the files under it (no link followed)."""
    files: list[str] = []
    for rel in paths:
        start = workdir / rel
        if start.is_dir() and not start.is_symlink():
            for root, dirs, names in os.walk(start, followlinks=False):
                dirs[:] = [d for d in dirs if d != ".git"]
                for item in names:
                    files.append(str((Path(root) / item).relative_to(workdir)))
        else:
            files.append(rel)
    return files


def pack(workdir: Path, paths: list[str]) -> tuple[bytes, int, list[str]]:
    """A gzip tar of ``paths``; how many files went in and those skipped.

    Every file is read through ``safe_read_file_bytes_nolink``, which refuses a
    sensitive path. A path whose real location is outside ``workdir`` (a link out
    of it included) is skipped.
    """
    from kiro_crew.hooks import FileTooLargeError, safe_read_file_bytes_nolink

    root = workdir.resolve()
    raw = io.BytesIO()
    sent = 0
    skipped: list[str] = []
    with tarfile.open(fileobj=raw, mode="w:gz") as tar:
        for rel in dict.fromkeys(_expand(workdir, paths)):
            path = workdir / rel
            try:
                inside = path.resolve().is_relative_to(root)
            except OSError:
                inside = False
            data = None
            if inside and path.is_file() and sent < MAX_SEND_FILES:
                try:
                    data = safe_read_file_bytes_nolink(str(path))
                except FileTooLargeError:
                    data = None
            if data is None:
                skipped.append(rel)
                continue
            info = tarfile.TarInfo(Path(rel).as_posix())
            info.size = len(data)
            info.mode = 0o755 if os.access(path, os.X_OK) else 0o644
            tar.addfile(info, io.BytesIO(data))
            sent += 1
            if raw.tell() > MAX_SEND_BYTES:
                raise ValueError(
                    f"the files to send are over {MAX_SEND_BYTES >> 20} MiB compressed; "
                    "name fewer with send"
                )
    return raw.getvalue(), sent, skipped


def unpack(workdir: Path, archive: bytes) -> list[str]:
    """Extract what came back into ``workdir``; the files written."""
    written: list[str] = []
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        members = tar.getmembers()
        tar.extractall(workdir, members=members, filter="data")
        written = [m.name for m in members if m.isfile()]
    return written


def _workdir(args: dict[str, Any]) -> Path | str:
    raw = args.get("workdir")
    folder = Path(raw) if isinstance(raw, str) and raw else Path.cwd()
    if not folder.is_absolute() or not folder.is_dir():
        return f"Error: workdir must be an absolute folder that exists: {folder}"
    return folder


def _summary(answer: dict[str, Any], sent: int, skipped: list[str], back: list[str]) -> str:
    out = {k: v for k, v in answer.items() if k != "collected"}
    if isinstance(out.get("output"), str) and len(out["output"]) > MAX_OUTPUT_CHARS:
        out["output"] = "…" + out["output"][-MAX_OUTPUT_CHARS:]
    out["files_sent"] = sent
    if skipped:
        out["files_not_sent"] = skipped[:20] + (
            [f"+{len(skipped) - 20} more"] if len(skipped) > 20 else []
        )
    if back:
        out["files_brought_back"] = back[:50]
    return json.dumps(out, ensure_ascii=False)


def runner_run(name: str, args: dict[str, Any]) -> str:
    session, refusal = mcp_core.require_strict_session_key(_REFUSAL)
    if not session:
        return refusal
    folder = _workdir(args)
    if isinstance(folder, str):
        return folder
    body: dict[str, Any] = {
        k: args[k]
        for k in ("command", "requires", "pool", "timeout_seconds", "keep", "continue", "server")
        if k in args
    }
    sent, skipped = 0, list[str]()
    if not args.get("continue"):
        send = args.get("send")
        paths = _tracked(folder) if send is None else [p for p in send if isinstance(p, str)]
        if paths:
            try:
                archive, sent, skipped = pack(folder, paths)
            except ValueError as exc:
                return f"Error: {exc}"
            body["archive"] = base64.b64encode(archive).decode("ascii")
    bring_back = args.get("bring_back")
    if isinstance(bring_back, list):
        body["collect"] = [p for p in bring_back if isinstance(p, str)]
    answer = mcp_core._post(RUN_PATH, body, session_key=session, timeout=_RUN_TIMEOUT_S)
    if not isinstance(answer, dict) or "status" not in answer:
        return _error(answer, "the gateway did not answer; nothing is known about the command")
    back: list[str] = []
    collected = answer.get("collected")
    if isinstance(collected, str) and collected:
        try:
            back = unpack(folder, base64.b64decode(collected))
        except (tarfile.TarError, OSError, ValueError) as exc:
            answer["bring_back_error"] = f"the files could not be unpacked: {exc}"
    return _summary(answer, sent, skipped, back)


HANDLERS: dict[str, Callable[[str, dict[str, Any]], str]] = {
    "runner_targets": runner_targets,
    "runner_run": runner_run,
}
