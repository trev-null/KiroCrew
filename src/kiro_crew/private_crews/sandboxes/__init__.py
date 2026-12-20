"""Private Shared Crews: the sandboxes part.

Registered runners run a Crew's sandbox (:mod:`.runners`, agent
:mod:`.runner_agent`): the server provisions no compute of its own. A runner
starts what the launch contract says (:mod:`.base`), a sandbox running
``kirocrew private-crews join`` (:mod:`.join`), and one reconciler drives the
Crews (:mod:`.orchestrator`). A profile on a removed backend
(:data:`~kiro_crew.private_crews.config.RETIRED_BACKENDS`) has no backend here. Contract: ``docs/system-specs/modules/private-crews.md``
section 4.
"""

from __future__ import annotations

from typing import Any

from aiohttp import web

from kiro_crew.private_crews.context import ServerContext
from kiro_crew.private_crews.pools import api as pools_api
from kiro_crew.private_crews.pools.leases import LeaseService
from kiro_crew.private_crews.pools.metrics import MetricsExport
from kiro_crew.private_crews.pools.runner_routes import PoolRunnerApi
from kiro_crew.private_crews.pools.session_channel import SessionChannel
from kiro_crew.private_crews.pools.snapshots import SnapshotRunnerApi
from kiro_crew.private_crews.pools.streams import LeaseStreams
from kiro_crew.private_crews.pools.transfers import TransferRunnerApi
from kiro_crew.private_crews.sandboxes.base import SandboxBackend
from kiro_crew.private_crews.sandboxes.orchestrator import SandboxOrchestrator
from kiro_crew.private_crews.sandboxes.runners import RunnerApi, RunnerBackend, RunnerQueue

ORCHESTRATOR_KEY: web.AppKey[SandboxOrchestrator] = web.AppKey("private_crews_orchestrator")
#: Where the lease service lives in ``ctx.extras``, for the pools API.
LEASES_KEY = pools_api.LEASES_KEY


def build_backends(ctx: ServerContext, queue: RunnerQueue) -> dict[str, SandboxBackend]:
    """The runner backend, when a usable profile names it."""
    kinds = {profile.backend for profile in ctx.config.profiles if not profile.retired}
    backends: dict[str, SandboxBackend] = {}
    if "runner" in kinds:
        backends["runner"] = RunnerBackend(ctx, queue)
    return backends


def install(app: web.Application, ctx: ServerContext) -> None:
    """Build the backends and the reconciler, register the runner API, run the loop."""
    queue = RunnerQueue()
    backends = build_backends(ctx, queue)
    # Leader-leased, so server processes sharing one database reconcile once.
    orchestrator = SandboxOrchestrator(ctx, backends, leader=True)
    # A context that already names an orchestrator (a test's fake) keeps it; the
    # runner API still serves, so runners can register against it.
    if ctx.orchestrator is None:
        ctx.orchestrator = orchestrator
    ctx.extras[__name__] = {"queue": queue, "backends": backends}
    app[ORCHESTRATOR_KEY] = orchestrator
    leases = LeaseService(ctx, queue)
    ctx.extras[LEASES_KEY] = leases
    # The live links into a workspace lease: one-shot command streams and the
    # session channel to the agents its runner hosts.
    leases.streams = LeaseStreams(ctx, leases)
    leases.sessions = SessionChannel(ctx, leases)
    leases.streams.install(app)
    leases.sessions.install(app)
    RunnerApi(ctx, queue, leases).install(app)
    PoolRunnerApi(ctx, leases.wake).install(app)
    SnapshotRunnerApi(ctx).install(app)
    TransferRunnerApi(ctx).install(app)
    MetricsExport(ctx).install(app)

    async def on_startup(_app: web.Application) -> None:
        if ctx.orchestrator is orchestrator:
            orchestrator.begin()
        leases.begin()

    async def on_cleanup(_app: web.Application) -> None:
        await leases.close()
        await orchestrator.close()
        for backend in backends.values():
            close: Any = getattr(backend, "close", None)
            if close is not None:
                await close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
