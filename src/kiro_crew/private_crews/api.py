"""The ``/api/v1`` JSON API: the boundary the portal and any embedding console build on.

:data:`ROUTES` is the whole API, one :class:`~api_common.Route` row per
operation. :func:`install` registers exactly these rows and serves
``GET /api/v1/openapi.json`` rendered from them, so the document and the router
cannot disagree (``test_private_crews_api`` asserts both directions).

The handlers live by subject: :mod:`.api_account` (the caller, directory, API
tokens), :mod:`.api_admin` (members, runner registration, audit),
:mod:`.api_member_groups` (the groups admins keep by hand),
:mod:`.api_runners` (the runner list, one runner and its settings),
:mod:`.api_settings` (settings sections and local accounts, whose rows it keeps
itself), :mod:`.harness_profiles` (the harness sign-ins a member keeps for chats on
runner pools), :mod:`.pools.api` (runner pools, rows kept there), :mod:`.setup`
(first boot) and :mod:`.connect` (a client's connect code exchange). Authentication, CSRF and the
member's status are checked before a handler runs, by
:func:`~kiro_crew.private_crews.web_auth.auth_middleware`; each row's ``access``
is checked by the wrapper :func:`api_common.register` puts around it.
"""

from __future__ import annotations

from aiohttp import web

from kiro_crew.private_crews import (
    api_account,
    api_admin,
    api_folder_entries,
    api_folders,
    api_member_groups,
    api_runners,
    api_settings,
    connect,
    harness_profiles,
    setup,
)
from kiro_crew.private_crews.api_common import (
    ACCESS_ADMIN,
    ACCESS_PUBLIC,
    Route,
    api_errors,
    ctx_of,
    json_ok,
    register,
)
from kiro_crew.private_crews.api_openapi import document, list_of, ref, wrap
from kiro_crew.private_crews.context import ServerContext
from kiro_crew.private_crews.pools import api as pools_api
from kiro_crew.private_crews.pools import desktop_runners


async def openapi(request: web.Request) -> web.Response:
    return json_ok(document(ctx_of(request).config, ROUTES))


ROUTES: list[Route] = [
    # -- the server and the caller ------------------------------------------------------
    Route(
        "GET",
        "/info",
        api_account.info,
        "getInfo",
        "The server's name, look and sign-in providers",
        access=ACCESS_PUBLIC,
        tag="server",
    ),
    Route(
        "GET",
        "/openapi.json",
        openapi,
        "getOpenApi",
        "This document",
        access=ACCESS_PUBLIC,
        tag="server",
    ),
    Route(
        "GET",
        "/setup",
        setup.get_setup,
        "getSetup",
        "Whether the server still needs its first administrator, and whether a setup code is asked",
        access=ACCESS_PUBLIC,
        tag="server",
        response={
            "type": "object",
            "properties": {
                "required": {"type": "boolean"},
                "code_required": {"type": "boolean"},
                "password_min_length": {"type": "integer"},
            },
        },
    ),
    Route(
        "POST",
        "/setup",
        setup.complete_setup,
        "completeSetup",
        "Create the first administrator (a local account) and sign them in",
        description=(
            "Only while the server has no administrator. Needs the setup code serve "
            "printed, unless the request comes from loopback to a loopback server."
        ),
        access=ACCESS_PUBLIC,
        tag="server",
        body=setup.SETUP_BODY,
        response={
            "type": "object",
            "properties": {"member": ref("Member"), "csrf": {"type": "string"}},
        },
    ),
    Route(
        "GET",
        "/me",
        api_account.me,
        "getMe",
        "The signed-in member, how they signed in, and the CSRF value for writes",
        tag="account",
        response={
            "type": "object",
            "properties": {
                "member": ref("Member"),
                "auth": {"type": "string", "enum": ["session", "api_token"]},
                "csrf": {"type": ["string", "null"]},
            },
        },
    ),
    Route(
        "GET",
        "/directory",
        api_account.directory,
        "searchDirectory",
        "People and groups, by name, email or group",
        tag="account",
        query=(("q", "string", "Text in a name, email or group"), ("limit", "integer", "1-100")),
        response={
            "type": "object",
            "properties": {
                "members": {"type": "array", "items": ref("Person")},
                "groups": {"type": "array", "items": {"type": "string"}},
            },
        },
    ),
    # -- tokens --------------------------------------------------------------------------
    Route(
        "GET",
        "/tokens",
        api_account.list_tokens,
        "listTokens",
        "The caller's API tokens",
        tag="account",
        response=list_of("tokens", "Token"),
    ),
    Route(
        "POST",
        "/tokens",
        api_account.create_token,
        "createToken",
        "Make an API token; its secret is in this answer only",
        tag="account",
        body=api_account.CREATE_TOKEN_BODY,
        session_only=True,
        response={
            "type": "object",
            "properties": {"token": ref("Token"), "secret": {"type": "string"}},
        },
        status=201,
    ),
    Route(
        "DELETE",
        "/tokens/{token_id}",
        api_account.delete_token,
        "deleteToken",
        "Revoke one of the caller's API tokens",
        tag="account",
        status=204,
    ),
    # -- admin ---------------------------------------------------------------------------
    Route(
        "GET",
        "/admin/members",
        api_admin.list_members,
        "listMembers",
        "Every member",
        access=ACCESS_ADMIN,
        tag="admin",
        query=(("q", "string", "Text in a name or email"), ("limit", "integer", "1-1000")),
        response=list_of("members", "Member"),
    ),
    Route(
        "PATCH",
        "/admin/members/{member_id}",
        api_admin.update_member,
        "updateMember",
        "Change a member's role or status",
        access=ACCESS_ADMIN,
        session_only=True,
        tag="admin",
        body=api_admin.UPDATE_MEMBER_BODY,
        response=wrap("member", ref("Member")),
    ),
    Route(
        "GET",
        "/admin/runners",
        api_runners.list_runners,
        "listRunners",
        "Registered runners, their load and whether they are online",
        access=ACCESS_ADMIN,
        tag="admin",
        response=list_of("runners", "Runner"),
    ),
    Route(
        "GET",
        "/admin/runners/{runner_id}",
        api_runners.get_runner,
        "getRunner",
        "One runner: its settings, what it supports, its Crews and leases",
        access=ACCESS_ADMIN,
        tag="admin",
        response=wrap("runner", ref("Runner")),
    ),
    Route(
        "PATCH",
        "/admin/runners/{runner_id}",
        api_runners.update_runner,
        "updateRunner",
        "Rename a runner, set its capacity, labels or the isolations it is offered for",
        access=ACCESS_ADMIN,
        session_only=True,
        tag="admin",
        body=api_runners.UPDATE_RUNNER_BODY,
        response=wrap("runner", ref("Runner")),
    ),
    Route(
        "DELETE",
        "/admin/runners/{runner_id}",
        api_admin.delete_runner,
        "deleteRunner",
        "Remove a runner; its token stops working",
        access=ACCESS_ADMIN,
        session_only=True,
        tag="admin",
        status=204,
    ),
    Route(
        "GET",
        "/admin/deploy-templates",
        api_runners.list_deploy_templates,
        "listDeployTemplates",
        "The files and commands that add runners: Docker, Compose, CloudFormation,"
        " Terraform and Helm, filled in for this server and, with pool, that pool",
        access=ACCESS_ADMIN,
        tag="admin",
        query=(("pool", "string", "A pool id (p-...) to fill into the pool templates"),),
        response={
            "type": "object",
            "properties": {
                "targets": {"type": "array", "items": {"type": "object"}},
                "placeholders": {"type": "object"},
            },
        },
    ),
    Route(
        "POST",
        "/admin/runners/registration-tokens",
        api_admin.create_registration_token,
        "createRegistrationToken",
        "A one-time token that registers a runner, with the command that uses it",
        access=ACCESS_ADMIN,
        session_only=True,
        tag="admin",
        body=api_admin.REGISTRATION_TOKEN_BODY,
        response={
            "type": "object",
            "properties": {
                "token": {"type": "string"},
                "labels": {"type": "array", "items": {"type": "string"}},
                "expires_at": {"type": "number"},
                "command": {"type": "string"},
            },
        },
        status=201,
    ),
    Route(
        "GET",
        "/admin/audit",
        api_admin.audit_log,
        "listAudit",
        "The audit log, newest first",
        access=ACCESS_ADMIN,
        tag="admin",
        query=(
            ("before", "integer", "Entries older than this id (the previous page's next_before)"),
            ("limit", "integer", "1-500"),
            ("target", "string", "Only entries about this id"),
        ),
        response={
            "type": "object",
            "properties": {
                "entries": {"type": "array", "items": ref("AuditEntry")},
                "next_before": {"type": ["integer", "null"]},
            },
        },
    ),
]


ROUTES += api_settings.ROUTES
ROUTES += connect.ROUTES
ROUTES += pools_api.ROUTES
ROUTES += harness_profiles.ROUTES
ROUTES += api_member_groups.ROUTES
ROUTES += api_folders.ROUTES
ROUTES += api_folder_entries.ROUTES
ROUTES += desktop_runners.ROUTES


def install(app: web.Application, ctx: ServerContext) -> None:
    """Register every row of :data:`ROUTES`. ``ctx`` is read per request, not here."""
    del ctx
    register(app, ROUTES)


__all__ = ["ROUTES", "api_errors", "install"]
