"""Private Shared Crews: the runners part.

Registered runners hold runner pool leases (:mod:`.runners`, agent
:mod:`.runner_agent`): the server provisions no compute of its own and runs no
Kiro. This installs the runner API and the pools' services (leases, snapshots,
transfers, metrics). Contract: ``docs/system-specs/modules/private-crews.md``
section 4.
"""

from __future__ import annotations

from aiohttp import web

from kiro_crew.private_crews import folders
from kiro_crew.private_crews.context import ServerContext
from kiro_crew.private_crews.pools import api as pools_api
from kiro_crew.private_crews.pools.leases import LeaseService
from kiro_crew.private_crews.pools.metrics import MetricsExport
from kiro_crew.private_crews.pools.runner_routes import PoolRunnerApi
from kiro_crew.private_crews.pools.session_channel import SessionChannel, owner_only
from kiro_crew.private_crews.pools.snapshots import SnapshotRunnerApi
from kiro_crew.private_crews.pools.streams import LeaseStreams
from kiro_crew.private_crews.pools.transfers import TransferRunnerApi
from kiro_crew.private_crews.sandboxes.runners import RunnerApi, RunnerQueue

#: Where the lease service lives in ``ctx.extras``, for the pools API.
LEASES_KEY = pools_api.LEASES_KEY


def install(app: web.Application, ctx: ServerContext) -> None:
    """Register the runner API and run the lease service."""
    queue = RunnerQueue()
    leases = LeaseService(ctx, queue)
    ctx.extras[LEASES_KEY] = leases
    # The live links into a workspace lease: one-shot command streams and the
    # session channel to the agents its runner hosts. A shared folder's lease
    # admits everyone the folder is shared with (``folders.admit_for``).
    leases.streams = LeaseStreams(ctx, leases)
    leases.sessions = SessionChannel(ctx, leases, admit=folders.admit_for(ctx, owner_only))
    leases.streams.install(app)
    leases.sessions.install(app)
    RunnerApi(ctx, queue, leases).install(app)
    PoolRunnerApi(ctx, leases.wake).install(app)
    SnapshotRunnerApi(ctx).install(app)
    TransferRunnerApi(ctx).install(app)
    MetricsExport(ctx).install(app)

    async def on_startup(_app: web.Application) -> None:
        leases.begin()

    async def on_cleanup(_app: web.Application) -> None:
        await leases.close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
