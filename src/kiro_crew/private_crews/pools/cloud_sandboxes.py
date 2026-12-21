"""Cloud sandbox pools: a provider starts a pool's runners on demand, one lease each.

A pool an admin points at a cloud sandbox provider (E2B, or a service that
speaks E2B's API) gets its runners from it: :mod:`.cloud_runners` reads the
pool's demand (:func:`~.model.demand`) every pass, starts a sandbox from the
admin's template for each runner it lacks, and runs ``kirocrew private-crews
runner --ephemeral`` in it with a one-use enrollment token. The sandbox is the
lease's isolation, and it serves exactly one lease.

Agent security is the point of the defaults here:

* **One lease, then gone.** Every sandbox runner is ephemeral. Once its lease
  ends (released, expired, or its hold ran out) the runner is idle and draining,
  and the next pass kills the sandbox: no workspace, token or process outlives
  the lease that made it.
* **A dead man's switch.** A sandbox is created with a short provider timeout
  (:data:`KEEPALIVE_SECONDS`) that each pass extends while it is wanted, so a
  server that stops leaves nothing running past that timeout.
* **A hard lifetime.** No sandbox lives past ``max_lifetime_minutes``, busy or
  not: the provider timeout is never extended beyond it.
* **One-use enrollment.** Each sandbox gets its own enrollment token, revoked
  as soon as it is used; a runner that enrolled with a sandbox's token under any
  name but that sandbox's, or whose sandbox is gone, is revoked with its token.
* **The provider key stays on the server**, sealed at rest
  (:mod:`.store_cloud`), write-only through the API, and never enters a sandbox.

This module is pure: the settings, the plan of one pass (:func:`plan`) and the
template file an admin builds. The provider's API is :mod:`.cloud_e2b`.
Contract: ``docs/system-specs/modules/private-crews.md`` section 4, "Cloud
sandbox pools".
"""

from __future__ import annotations

import re
import shlex
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional
from urllib.parse import urlsplit

PROVIDER_E2B = "e2b"
PROVIDERS = (PROVIDER_E2B,)
DEFAULT_E2B_API_URL = "https://api.e2b.app"
#: What an E2B template is built from: the Kiro Crew image, which has ``kirocrew`` on PATH.
TEMPLATE_BASE_IMAGE = "ghcr.io/kirodotdev/kirocrew:stable"

#: The provider timeout a sandbox is created with and extended to while wanted.
KEEPALIVE_SECONDS = 600
#: How long a new sandbox may take to enroll its runner before it is killed.
BOOT_GRACE_SECONDS = 300
#: Sandboxes one pass starts in one pool, so a burst of demand ramps.
MAX_STARTS_PER_PASS = 4
DEFAULT_LIFETIME_MINUTES = 60
MAX_LIFETIME_MINUTES = 24 * 60
MIN_LIFETIME_MINUTES = 5
MAX_CPU = 64
MAX_MEMORY_MB = 256 * 1024
#: The prefix of the enrollment token a sandbox gets; its name is this and the sandbox id.
TOKEN_NAME_PREFIX = "cloud:"
#: The enrollment token's life: enough to boot and enroll, never more.
TOKEN_TTL_SECONDS = 600.0

#: Why a sandbox was stopped, as the status and the audit log name it.
KILL_LIFETIME = "lifetime"
KILL_NEVER_ENROLLED = "never_enrolled"
KILL_REVOKED = "runner_revoked"
KILL_RUNNER_GONE = "runner_gone"
KILL_LEASE_ENDED = "lease_ended"
KILL_SCALE_IN = "scale_in"
KILL_REMOVED = "pool_removed"
KILL_OFF = "turned_off"

_TEMPLATE_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}")
_HOST_RE = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+")
_KEY_RE = re.compile(r"[\x21-\x7e]{8,512}")


class CloudError(ValueError):
    """A cloud setting this server refuses; ``field`` names it."""

    def __init__(self, field_name: str, message: str) -> None:
        super().__init__(f"{field_name}: {message}")
        self.field = field_name


@dataclass(frozen=True)
class CloudSettings:
    provider: str = PROVIDER_E2B
    template: str = ""
    #: The provider's API, for an E2B-compatible service or a self-hosted E2B.
    api_url: str = DEFAULT_E2B_API_URL
    #: Where its sandboxes answer (``<port>-<id>.<domain>``); empty derives it from ``api_url``.
    sandbox_domain: str = ""
    #: 0 is the template's own size.
    cpu_count: int = 0
    memory_mb: int = 0
    max_lifetime_minutes: int = DEFAULT_LIFETIME_MINUTES

    @property
    def domain(self) -> str:
        if self.sandbox_domain:
            return self.sandbox_domain
        host = urlsplit(self.api_url).hostname or ""
        return host[4:] if host.startswith("api.") else host

    def to_public(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "template": self.template,
            "api_url": self.api_url,
            "sandbox_domain": self.sandbox_domain,
            "cpu_count": self.cpu_count,
            "memory_mb": self.memory_mb,
            "max_lifetime_minutes": self.max_lifetime_minutes,
        }


def _https_url(value: object, where: str) -> str:
    text = value.strip().rstrip("/") if isinstance(value, str) else ""
    parts = urlsplit(text)
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or not _HOST_RE.fullmatch(parts.hostname)
    ):
        raise CloudError(where, "must be an https:// address with no user, query or fragment")
    return text


def _whole(raw: Mapping[str, Any], key: str, default: int, low: int, high: int) -> int:
    value = raw.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise CloudError(key, f"must be a whole number from {low} to {high}")
    return value


def parse_settings(raw: Mapping[str, Any]) -> CloudSettings:
    """A cloud setting document, checked whole; :class:`CloudError` names the bad field."""
    provider = raw.get("provider", PROVIDER_E2B)
    if provider not in PROVIDERS:
        raise CloudError("provider", f"must be one of {', '.join(PROVIDERS)}")
    template = raw.get("template")
    if not isinstance(template, str) or not _TEMPLATE_RE.fullmatch(template.strip()):
        raise CloudError("template", "names the provider's template: letters, digits, '.:/_-'")
    api_url = _https_url(raw.get("api_url") or DEFAULT_E2B_API_URL, "api_url")
    domain = raw.get("sandbox_domain") or ""
    if domain:
        domain = domain.strip().lower() if isinstance(domain, str) else ""
        if not _HOST_RE.fullmatch(domain):
            raise CloudError("sandbox_domain", "must be a domain name, such as e2b.app")
    memory = _whole(raw, "memory_mb", 0, 0, MAX_MEMORY_MB)
    if memory and memory < 128:
        raise CloudError("memory_mb", "must be 0 (the template's) or at least 128")
    return CloudSettings(
        provider=provider,
        template=template.strip(),
        api_url=api_url,
        sandbox_domain=domain,
        cpu_count=_whole(raw, "cpu_count", 0, 0, MAX_CPU),
        memory_mb=memory,
        max_lifetime_minutes=_whole(
            raw,
            "max_lifetime_minutes",
            DEFAULT_LIFETIME_MINUTES,
            MIN_LIFETIME_MINUTES,
            MAX_LIFETIME_MINUTES,
        ),
    )


def check_key(value: object) -> str:
    """A provider API key as typed: printable, no spaces, 8 to 512 characters."""
    text = value.strip() if isinstance(value, str) else ""
    if not _KEY_RE.fullmatch(text):
        raise CloudError("api_key", "must be the provider's API key")
    return text


def key_context(pool_id: str) -> str:
    """The secret box context a pool's provider key is sealed under."""
    return "pool-cloud-key:" + pool_id


# -- one pass ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Sandbox:
    """A sandbox the provider lists for this pool."""

    id: str
    started_at: float
    #: When the provider stops it unless its timeout is extended.
    end_at: float


@dataclass(frozen=True)
class SandboxRunner:
    """The runner a sandbox enrolled, as the plan reads it."""

    active: bool
    online: bool
    busy: bool
    draining: bool


@dataclass(frozen=True)
class Plan:
    start: int
    #: ``(sandbox id, reason)``.
    kill: tuple[tuple[str, str], ...]
    #: ``(sandbox id, seconds)``: extend the provider timeout to now + seconds.
    extend: tuple[tuple[str, int], ...]
    #: Sandboxes kept, and of them the ones not enrolled yet.
    running: int
    booting: int


def plan(
    *,
    sandboxes: Iterable[Sandbox],
    runners: Mapping[str, SandboxRunner],
    desired: int,
    others_online: int,
    now: float,
    lifetime_seconds: float,
) -> Plan:
    """What one pass does to a pool's sandboxes: pure, so every rule is one test.

    ``runners`` maps a sandbox id to the runner it enrolled (a sandbox runner is
    named for its sandbox); ``desired`` is the pool's demand in runners, and
    ``others_online`` the pool's runners that are not sandboxes, which serve part
    of it. A sandbox is killed when it is past its lifetime, never enrolled within
    the boot grace, its runner was revoked or went away, or its one lease ended;
    then idle ones go while more run than the pool wants; then sandboxes start
    for the rest, at most :data:`MAX_STARTS_PER_PASS`.
    """
    kill: list[tuple[str, str]] = []
    kept: list[tuple[Sandbox, Optional[SandboxRunner]]] = []
    for box in sorted(sandboxes, key=lambda b: (b.started_at, b.id)):
        runner = runners.get(box.id)
        if now >= box.started_at + lifetime_seconds:
            kill.append((box.id, KILL_LIFETIME))
        elif runner is None:
            if now - box.started_at > BOOT_GRACE_SECONDS:
                kill.append((box.id, KILL_NEVER_ENROLLED))
            else:
                kept.append((box, None))
        elif not runner.active:
            kill.append((box.id, KILL_REVOKED))
        elif not runner.online:
            kill.append((box.id, KILL_RUNNER_GONE))
        elif runner.draining and not runner.busy:
            kill.append((box.id, KILL_LEASE_ENDED))
        else:
            kept.append((box, runner))
    target = max(0, desired - others_online)
    excess = len(kept) - target
    if excess > 0:
        # The longest-idle first: a newer sandbox is as good and lives longer.
        idle = [box.id for box, r in kept if r is not None and not r.busy]
        for box_id in idle[:excess]:
            kill.append((box_id, KILL_SCALE_IN))
        gone = set(idle[:excess])
        kept = [(box, r) for box, r in kept if box.id not in gone]
    start = max(0, min(MAX_STARTS_PER_PASS, target - len(kept)))
    extend: list[tuple[str, int]] = []
    for box, _runner in kept:
        until = min(now + KEEPALIVE_SECONDS, box.started_at + lifetime_seconds)
        if box.end_at - now < KEEPALIVE_SECONDS / 2 and until > box.end_at + 1:
            extend.append((box.id, max(1, int(until - now))))
    return Plan(
        start=start,
        kill=tuple(kill),
        extend=tuple(extend),
        running=len(kept),
        booting=sum(1 for _box, r in kept if r is None),
    )


# -- the runner in a sandbox ---------------------------------------------------------------


def runner_command(public_url: str, sandbox_id: str, labels: Iterable[str] = ()) -> str:
    """The shell line a sandbox runs: its runner, detached, named for the sandbox.

    The enrollment token arrives in the environment
    (``KIROCREW_PRIVATE_CREWS_ENROLLMENT_TOKEN``), never on the command line. The
    line fails with 127 when the template has no ``kirocrew``, which the status
    then names.
    """
    parts = [
        "kirocrew private-crews runner",
        f"--server {shlex.quote(public_url)}",
        "--ephemeral",
        "--engine none",
        f"--name {shlex.quote(sandbox_id)}",
    ]
    joined = ",".join(labels)
    if joined:
        parts.append(f"--labels {shlex.quote(joined)}")
    runner = " ".join(parts)
    return (
        "command -v kirocrew >/dev/null 2>&1 || exit 127; "
        f"nohup setsid {runner} >/tmp/kirocrew-runner.log 2>&1 </dev/null &"
    )


def template_dockerfile(image: str) -> str:
    """The Dockerfile an admin builds their E2B template from: Kiro Crew on PATH."""
    return f"FROM {image}\nUSER root\nRUN command -v kirocrew\n"


def template_command(name: str = "kirocrew-runner") -> str:
    """The E2B command line that builds that Dockerfile into a template."""
    return (
        f"e2b template create {shlex.quote(name)} --dockerfile e2b.Dockerfile"
        " --cpu-count 2 --memory-mb 4096"
    )
