"""Read a project's repositories with git: recent checkpoints, attribution and trails.

Every command is read-only (``log``, ``for-each-ref``, ``rev-list``, ``diff
--shortstat``) and bounded by a timeout. Output is read as bytes and decoded as
UTF-8, so a commit message in any language reads the same on every platform.

A repository's own config can name programs git runs (``core.fsmonitor``,
``core.pager``, ``diff.external``, a diff driver's ``textconv`` or ``command``), and
a project's repositories are folders the person named, not code this app trusts.
So every command runs with those switched off on the command line, which wins over
every config file, and with the environment's external-diff and pager names removed.

A commit counts as an agent's when its author, or a ``Co-authored-by`` trailer,
names a known coding agent. That is the same signal the agents write themselves,
so it needs no hook and works on history made before the app was installed; a
person who strips the trailer is counted as a person.
"""

from __future__ import annotations

import asyncio
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any

GIT_TIMEOUT_SECS = 15.0
MAX_CHECKPOINTS = 30
MAX_TRAILS = 8
ATTRIBUTION_DAYS = 30
_RS, _US, _GS = "\x1e", "\x1f", "\x1d"
_AGENTS = (
    ("anthropic", "Claude"),
    ("claude", "Claude"),
    ("kiro", "Kiro"),
    ("codex", "Codex"),
    ("openai", "Codex"),
    ("copilot", "Copilot"),
    ("gemini", "Gemini"),
    ("cursor", "Cursor"),
    ("devin", "Devin"),
    ("aider", "Aider"),
    ("jules", "Jules"),
    ("openhands", "OpenHands"),
)
_AGENT_RE = re.compile(r"(?<![a-z])(" + "|".join(k for k, _ in _AGENTS) + r")(?![a-z])", re.I)


#: Config that would make a read run a program, switched off for every command.
_SAFE_CONFIG = (
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.pager=cat",
    "-c",
    "diff.external=",
)
#: Environment names that choose a program git runs; dropped from the child's env.
_PROGRAM_ENV = ("GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER", "GIT_SSH", "GIT_SSH_COMMAND")
#: Commands that can run a diff driver, given flags that turn drivers off.
_DIFF_COMMANDS = frozenset({"log", "diff"})


class GitError(RuntimeError):
    """A git command failed or timed out."""


def agent_of(*texts: str) -> str:
    """The coding agent *texts* (an author, co-author trailers) name, or ``""``."""
    for text in texts:
        match = _AGENT_RE.search(text or "")
        if match:
            key = match.group(1).lower()
            return next(name for k, name in _AGENTS if k == key)
    return ""


async def git(repo: str, *args: str) -> str:
    """``git -C repo <args>``'s output; :class:`GitError` on failure or timeout.

    Runs nothing the repository's config names (module docstring).
    """
    command, rest = args[0], args[1:]
    if command in _DIFF_COMMANDS:
        rest = ("--no-ext-diff", "--no-textconv", *rest)
    env = {k: v for k, v in os.environ.items() if k not in _PROGRAM_ENV}
    proc = await asyncio.create_subprocess_exec(
        "git",
        "-C",
        repo,
        "--no-pager",
        *_SAFE_CONFIG,
        command,
        *rest,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env={**env, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"},
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), GIT_TIMEOUT_SECS)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise GitError(f"git {args[0]} timed out") from None
    if proc.returncode != 0:
        raise GitError(err.decode("utf-8", "replace").strip()[:300] or f"git {args[0]} failed")
    return out.decode("utf-8", "replace")


_LOG_FORMAT = (
    f"--pretty=format:{_RS}%H{_US}%an{_US}%ae{_US}%at{_US}%s{_US}"
    f"%(trailers:key=Co-authored-by,valueonly,separator=%x1d){_US}"
)


def parse_log(text: str, repo_name: str) -> list[dict[str, Any]]:
    """Commits from ``git log`` in :data:`_LOG_FORMAT` followed by ``--numstat``."""
    commits: list[dict[str, Any]] = []
    for record in text.split(_RS)[1:]:
        parts = record.split(_US)
        if len(parts) < 7:
            continue
        sha, name, email, ts, subject, trailers, rest = parts[:7]
        added = removed = files = 0
        for line in rest.splitlines():
            cols = line.split("\t")
            if len(cols) != 3:
                continue
            files += 1
            added += int(cols[0]) if cols[0].isdigit() else 0
            removed += int(cols[1]) if cols[1].isdigit() else 0
        coauthors = [c.strip() for c in trailers.split(_GS) if c.strip()]
        commits.append(
            {
                "sha": sha[:12],
                "repo": repo_name,
                "author": name,
                "time": int(ts) if ts.isdigit() else 0,
                "subject": subject[:200],
                "agent": agent_of(f"{name} {email}", *coauthors),
                "added": added,
                "removed": removed,
                "files": files,
            }
        )
    return commits


async def is_repo(path: str) -> bool:
    if not os.path.isabs(path) or not os.path.isdir(path):
        return False
    try:
        return (await git(path, "rev-parse", "--is-inside-work-tree")).strip() == "true"
    except GitError:
        return False


async def default_branch(repo: str) -> str:
    try:
        ref = (await git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")).strip()
        return ref.split("/", 1)[1] if "/" in ref else ref
    except GitError:
        pass
    heads = set(
        (await git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads")).split()
    )
    for name in ("main", "master", "trunk", "develop"):
        if name in heads:
            return name
    return (await git(repo, "rev-parse", "--abbrev-ref", "HEAD")).strip()


async def checkpoints(repo: str, name: str) -> list[dict[str, Any]]:
    out = await git(repo, "log", f"-n{MAX_CHECKPOINTS}", "--no-merges", _LOG_FORMAT, "--numstat")
    return parse_log(out, name)


async def attribution_commits(repo: str, name: str, now: float) -> list[dict[str, Any]]:
    since = int(now - ATTRIBUTION_DAYS * 86400)
    out = await git(
        repo, "log", f"--since={since}", "--no-merges", "-n2000", _LOG_FORMAT, "--numstat"
    )
    return parse_log(out, name)


def attribution(commits: list[dict[str, Any]]) -> dict[str, Any]:
    """Lines added by agents and by people, and which agents wrote them."""
    by_agent: dict[str, int] = {}
    human = 0
    for commit in commits:
        if commit["agent"]:
            by_agent[commit["agent"]] = by_agent.get(commit["agent"], 0) + commit["added"]
        else:
            human += commit["added"]
    agent = sum(by_agent.values())
    total = agent + human
    return {
        "days": ATTRIBUTION_DAYS,
        "agentLines": agent,
        "humanLines": human,
        "agentPercent": round(100 * agent / total) if total else 0,
        "commits": len(commits),
        "agentCommits": sum(1 for c in commits if c["agent"]),
        "agents": [
            {"name": k, "lines": v} for k, v in sorted(by_agent.items(), key=lambda kv: -kv[1])
        ],
    }


async def trails(repo: str, name: str) -> list[dict[str, Any]]:
    """Branches in flight: ahead/behind the default branch, their diff and agent."""
    base = await default_branch(repo)
    refs = await git(
        repo,
        "for-each-ref",
        "--sort=-committerdate",
        f"--count={MAX_TRAILS + 1}",
        f"--format=%(refname:short){_US}%(committerdate:unix){_US}%(subject)",
        "refs/heads",
    )
    out: list[dict[str, Any]] = []
    for line in refs.splitlines():
        branch, ts, subject = (line.split(_US) + ["", ""])[:3]
        if not branch or branch == base:
            continue
        try:
            counts = (
                await git(repo, "rev-list", "--left-right", "--count", f"{base}...{branch}")
            ).split()
            stat = await git(repo, "diff", "--shortstat", f"{base}...{branch}")
            log = await git(repo, "log", "-n20", f"{base}..{branch}", _LOG_FORMAT)
        except GitError:
            continue
        added = re.search(r"(\d+) insertion", stat)
        removed = re.search(r"(\d+) deletion", stat)
        agents = sorted({c["agent"] for c in parse_log(log, name) if c["agent"]})
        out.append(
            {
                "repo": name,
                "branch": branch,
                "base": base,
                "time": int(ts) if ts.isdigit() else 0,
                "subject": subject[:200],
                "behind": int(counts[0]) if len(counts) == 2 else 0,
                "ahead": int(counts[1]) if len(counts) == 2 else 0,
                "added": int(added.group(1)) if added else 0,
                "removed": int(removed.group(1)) if removed else 0,
                "agents": agents,
            }
        )
        if len(out) >= MAX_TRAILS:
            break
    return out


@dataclass
class Pulse:
    """One read of every repository of a project."""

    checkpoints: list[dict[str, Any]] = field(default_factory=list)
    trails: list[dict[str, Any]] = field(default_factory=list)
    attribution: dict[str, Any] = field(default_factory=dict)
    repos: list[dict[str, Any]] = field(default_factory=list)
    read_at: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "checkpoints": self.checkpoints,
            "trails": self.trails,
            "attribution": self.attribution,
            "repos": self.repos,
            "readAt": self.read_at,
        }


async def read_pulse(repos: list[str], now: float | None = None) -> Pulse:
    """Read every repository; one that is not a git work tree is reported, not raised."""
    now = time.time() if now is None else now
    pulse = Pulse(read_at=now)
    recent: list[dict[str, Any]] = []
    for path in repos:
        name = os.path.basename(path.rstrip("/\\")) or path
        if not await is_repo(path):
            pulse.repos.append(
                {"path": path, "name": name, "ok": False, "error": "Not a git repository"}
            )
            continue
        try:
            pulse.checkpoints += await checkpoints(path, name)
            recent += await attribution_commits(path, name, now)
            pulse.trails += await trails(path, name)
        except GitError as exc:
            pulse.repos.append({"path": path, "name": name, "ok": False, "error": str(exc)})
            continue
        pulse.repos.append({"path": path, "name": name, "ok": True})
    pulse.checkpoints = sorted(pulse.checkpoints, key=lambda c: -c["time"])[:MAX_CHECKPOINTS]
    pulse.trails = sorted(pulse.trails, key=lambda t: -t["time"])[:MAX_TRAILS]
    pulse.attribution = attribution(recent)
    return pulse
