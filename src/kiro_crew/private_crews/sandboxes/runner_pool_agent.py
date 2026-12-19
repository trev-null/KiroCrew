"""What a pool runner adds to the runner agent: its facts, its leases' folders, its protection.

* :func:`detect_facts` is what the runner tells the server it is (``os``, ``arch``,
  ``os_version``, ``cpu``, ``memory_gb``, ``gpu``, ``engine``), sent at enrollment
  and with every poll. The server folds and bounds them
  (:func:`kiro_crew.private_crews.pools.model.runner_facts`); a fact only narrows
  where a lease may go.
* :class:`LeaseWorkspaces` keeps one owner-only folder per lease under
  ``<state dir>/leases/<lease id>/work``: made at ``lease_start``, kept while the
  lease is held, removed at ``lease_end``. That folder is the disk a hold keeps.
* :class:`LeasesOnlyEngine` (``--engine none``) is the engine of a runner that
  holds leases and never a Crew: a pod or task with no container engine inside.
  The server places no Crew on a runner reporting it.
* A protection tells the platform not to remove this runner while it holds a
  lease: :class:`EcsProtection` sets ECS task scale-in protection through the
  task's agent endpoint, :class:`KubernetesProtection` raises the pod's
  ``controller.kubernetes.io/pod-deletion-cost``. Neither platform knows which
  task or pod holds a lease, so the runner says so itself.
"""

from __future__ import annotations

import asyncio
import os
import platform
import shutil
import ssl
import sys
from pathlib import Path
from typing import Any, Optional, Protocol

import aiohttp

from kiro_crew.owner_only_files import mkdirs_owner_only
from kiro_crew.private_crews import ids
from kiro_crew.private_crews.sandboxes.base import SandboxError

LEASES_DIR = "leases"
WORK_DIR = "work"
#: ECS caps one protection at 48 hours; the runner renews it while busy.
ECS_PROTECTION_MINUTES = 2880
#: The pod-deletion-cost a busy runner sets; an idle one sets 0.
BUSY_DELETION_COST = 1000
DELETION_COST_ANNOTATION = "controller.kubernetes.io/pod-deletion-cost"
_SA_DIR = Path("/var/run/secrets/kubernetes.io/serviceaccount")
_PROTECT_TIMEOUT = aiohttp.ClientTimeout(total=10)
PROTECTIONS = ("ecs", "kubernetes")


def _os_version() -> str:
    if sys.platform == "darwin":
        return platform.mac_ver()[0]
    if sys.platform == "win32":
        return platform.version()
    return platform.release().split("-")[0]


def detect_facts(engine: str, *, gpu: Optional[int] = None) -> dict[str, Any]:
    """This machine's facts. ``gpu`` is the operator's count; none is sent unless given."""
    from kiro_crew.platform_compat import host_total_mib

    facts: dict[str, Any] = {
        "os": sys.platform,
        "arch": platform.machine(),
        "cpu": os.cpu_count() or 0,
        "engine": engine,
    }
    version = _os_version()
    if version:
        facts["os_version"] = version
    try:
        mib = host_total_mib()
    except Exception:  # noqa: BLE001 - an unread size is a fact left out, not an error
        mib = 0
    if mib > 0:
        facts["memory_gb"] = round(mib / 1024, 1)
    if gpu is not None:
        facts["gpu"] = gpu
    return facts


class LeaseWorkspaces:
    """One folder per lease this runner holds; the disk a hold keeps."""

    def __init__(self, state_dir: Path) -> None:
        self.root = state_dir / LEASES_DIR

    def path(self, lease_id: str) -> Path:
        if not ids.LEASE_ID_RE.fullmatch(lease_id):
            raise SandboxError("the work names no lease")
        return self.root / lease_id / WORK_DIR

    def live(self) -> set[str]:
        try:
            return {p.name for p in self.root.iterdir() if ids.LEASE_ID_RE.fullmatch(p.name)}
        except OSError:
            return set()

    async def start(self, lease_id: str) -> str:
        work = self.path(lease_id)
        if work.is_dir():
            return "workspace kept"
        await asyncio.to_thread(mkdirs_owner_only, work)
        return "workspace ready"

    async def end(self, lease_id: str) -> str:
        home = self.path(lease_id).parent
        if not home.exists():
            return "workspace already gone"
        await asyncio.to_thread(shutil.rmtree, home, True)
        if home.exists():
            raise SandboxError("the workspace could not be removed")
        return "workspace removed"


LEASES_ONLY_ENGINE = "none"


class LeasesOnlyEngine:
    """The engine of a runner that holds leases only."""

    name = LEASES_ONLY_ENGINE

    async def _refuse(self, *_args: Any) -> str:
        raise SandboxError("this runner holds leases only and runs no Crew")

    start = stop = delete = _refuse

    async def observe(self) -> dict[str, dict[str, str]]:
        return {}

    async def close(self) -> None:
        return None


class Protection(Protocol):
    name: str

    async def set(self, http: aiohttp.ClientSession, busy: bool) -> None: ...


class EcsProtection:
    """ECS task scale-in protection, through the task's own agent endpoint."""

    name = "ecs"

    def __init__(self, agent_uri: str) -> None:
        self.url = agent_uri.rstrip("/") + "/task-protection/v1/state"

    async def set(self, http: aiohttp.ClientSession, busy: bool) -> None:
        body: dict[str, Any] = {"ProtectionEnabled": busy}
        if busy:
            body["ExpiresInMinutes"] = ECS_PROTECTION_MINUTES
        async with http.put(self.url, json=body, timeout=_PROTECT_TIMEOUT) as resp:
            if resp.status >= 400:
                raise SandboxError(f"ECS task protection answered {resp.status}")


class KubernetesProtection:
    """The pod's deletion cost, so a scale-in removes an idle pod first."""

    name = "kubernetes"

    def __init__(self, namespace: str, pod: str, token_path: Path, ca_path: Path) -> None:
        self.url = f"https://kubernetes.default.svc/api/v1/namespaces/{namespace}/pods/{pod}"
        self.token_path = token_path
        self.ssl = ssl.create_default_context(cafile=str(ca_path))

    async def set(self, http: aiohttp.ClientSession, busy: bool) -> None:
        # The token file is re-read each time: the kubelet rotates it.
        token = self.token_path.read_text(encoding="utf-8").strip()
        cost = str(BUSY_DELETION_COST if busy else 0)
        async with http.patch(
            self.url,
            json={"metadata": {"annotations": {DELETION_COST_ANNOTATION: cost}}},
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/merge-patch+json",
            },
            ssl=self.ssl,
            timeout=_PROTECT_TIMEOUT,
        ) as resp:
            if resp.status >= 400:
                raise SandboxError(f"the pod deletion cost update answered {resp.status}")


def protection_for(kind: str, env: Optional[dict[str, str]] = None) -> Optional[Protection]:
    """The protection ``--protect kind`` asks for; :class:`SandboxError` when it cannot run here."""
    env = dict(os.environ) if env is None else env
    if not kind:
        return None
    if kind == "ecs":
        uri = env.get("ECS_AGENT_URI", "")
        if not uri:
            raise SandboxError("--protect ecs needs ECS_AGENT_URI: run it as an ECS task")
        return EcsProtection(uri)
    if kind == "kubernetes":
        pod = env.get("POD_NAME") or env.get("HOSTNAME", "")
        try:
            namespace = (_SA_DIR / "namespace").read_text(encoding="utf-8").strip()
        except OSError:
            namespace = ""
        if not pod or not namespace or not (_SA_DIR / "token").exists():
            raise SandboxError(
                "--protect kubernetes needs the pod's service account token and POD_NAME"
            )
        return KubernetesProtection(namespace, pod, _SA_DIR / "token", _SA_DIR / "ca.crt")
    raise SandboxError(f"--protect is one of {', '.join(PROTECTIONS)}")


__all__ = [
    "EcsProtection",
    "KubernetesProtection",
    "LEASES_ONLY_ENGINE",
    "LeasesOnlyEngine",
    "LeaseWorkspaces",
    "PROTECTIONS",
    "Protection",
    "detect_facts",
    "protection_for",
]
