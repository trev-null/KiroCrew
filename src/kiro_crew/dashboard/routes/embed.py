"""Route registration for Embed (``kiro_crew.embed``), the half of Crew Anywhere
that lets other consoles frame dashboard components.

Registered after every existing slice, so no embedding path can shadow an
existing route. Handlers live in ``kiro_crew.embed.routes``; the paths are
literals here so the route-table pins can read them from source.
"""

from __future__ import annotations

from aiohttp import web

from kiro_crew.embed import routes as _embed


def register(app: web.Application) -> None:
    """Register the Embed routes on *app*."""
    app.router.add_get("/api/embed/catalog", _embed.api_embed_catalog)
    app.router.add_get("/api/embed/context", _embed.api_embed_context)
    app.router.add_post("/api/embed/tokens", _embed.api_embed_tokens)
    app.router.add_get("/api/embed/hosts", _embed.api_embed_hosts)
    app.router.add_post("/api/embed/hosts", _embed.api_embed_hosts)
    app.router.add_delete("/api/embed/hosts/{id}", _embed.api_embed_host_delete)
    app.router.add_get("/api/embed/config", _embed.api_embed)
    app.router.add_put("/api/embed/config", _embed.api_embed)
