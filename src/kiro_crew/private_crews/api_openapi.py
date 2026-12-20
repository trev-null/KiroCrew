"""The OpenAPI 3.1 document of ``/api/v1``, rendered from the route table.

Nothing here lists a route: :func:`document` walks the same
:class:`~kiro_crew.private_crews.api_common.Route` rows the router was built
from, and a request body's schema is the one :func:`api_common.validate` checks.
The component schemas below describe the answers.
"""

from __future__ import annotations

import copy
import re
from typing import Any, Iterable

from kiro_crew.private_crews.api_common import (
    ACCESS_ADMIN,
    ACCESS_PUBLIC,
    API_PREFIX,
    Route,
)
from kiro_crew.private_crews.config import ServerConfig
from kiro_crew.private_crews.store import CREW_STATES, MEMBER_STATUSES, ROLES
from kiro_crew.private_crews.web_auth import session_cookie_name

OPENAPI_VERSION = "3.1.0"


def ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


def _obj(properties: dict[str, Any], required: Iterable[str] = ()) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": list(required)}


_STR = {"type": "string"}
_NUM = {"type": "number"}
_INT = {"type": "integer"}
_BOOL = {"type": "boolean"}
_NULL_STR = {"type": ["string", "null"]}
_NULL_NUM = {"type": ["number", "null"]}

PERSON = _obj({"id": _STR, "name": _STR, "email": _STR}, ("id", "name", "email"))
MEMBER = _obj(
    {
        "id": _STR,
        "email": _STR,
        "name": _STR,
        "role": {"type": "string", "enum": list(ROLES)},
        "status": {"type": "string", "enum": list(MEMBER_STATUSES)},
        "provider": _STR,
        "groups": {"type": "array", "items": _STR},
        "created_at": _NUM,
        "last_seen_at": _NUM,
    },
    ("id", "email", "name", "role", "status"),
)
CREW = _obj(
    {
        "id": _STR,
        "endpoint_id": _STR,
        "name": _STR,
        "owner_id": _STR,
        "owner": ref("Person"),
        "profile_id": _STR,
        "desired": {"type": "string", "enum": ["running", "stopped"]},
        "state": {"type": "string", "enum": list(CREW_STATES)},
        "state_detail": _STR,
        "run_as": {
            "type": "string",
            "description": (
                "person (each person's work on their own stored Kiro key), owner (the"
                " owner's own Kiro key or sign-in) or service:<id>."
            ),
        },
        "run_as_label": {
            "type": "string",
            "description": (
                "What it runs on, for a person: Each person, the owner's name or the account's."
            ),
        },
        "folder": {
            **_NULL_STR,
            "description": "A shared folder's name: the Crew works in that folder.",
        },
        "profile_retired": {
            **_BOOL,
            "description": (
                "Its profile is on removed hosting or gone: it starts again only once"
                " PATCH /api/v1/crews/{id} moves it to a runner profile."
            ),
        },
        "access": {"type": "string", "enum": ["owner", "admin", "teammate"]},
        "can_open": _BOOL,
        "shared_with_you": {
            **_BOOL,
            "description": "A share names the caller or their group (an admin's too); false for the owner.",
        },
        "connected": _BOOL,
        "restarting": {
            **_BOOL,
            "description": "A restart is under way: draining, or between the old sandbox and the new.",
        },
        "url": {"type": "string", "format": "uri"},
        "share_count": {**_INT, "description": "Present for the owner and admins only."},
        "look": {
            **_obj({"pose": _STR, "bg": _STR}, ("pose", "bg")),
            "description": "The ghost face the portal draws: a pose id and a #rrggbb tile.",
        },
        "created_at": _NUM,
        "updated_at": _NUM,
        "last_activity_at": _NUM,
    },
    ("id", "name", "state", "desired", "access", "can_open", "connected", "url", "owner"),
)
SHARE = _obj(
    {
        "id": _STR,
        "crew_id": _STR,
        "grantee_type": {"type": "string", "enum": ["member", "group", "email"]},
        "grantee": _STR,
        "label": _STR,
        "member": ref("Person"),
        "granted_by": _STR,
        "created_at": _NUM,
    },
    ("id", "grantee_type", "grantee", "label"),
)
TOKEN = _obj(
    {
        "id": _STR,
        "name": _STR,
        "created_at": _NUM,
        "expires_at": _NULL_NUM,
        "last_used_at": _NULL_NUM,
    },
    ("id", "name", "created_at"),
)
RUNNER = _obj(
    {
        "id": _STR,
        "name": _STR,
        "labels": {"type": "array", "items": _STR},
        "capacity": _INT,
        "status": _STR,
        "info": {"type": "object"},
        "load": _INT,
        "online": _BOOL,
        "created_at": _NUM,
        "last_seen_at": _NULL_NUM,
        "pool_id": _NULL_STR,
        "pool_name": {**_NULL_STR, "description": "The pool's name, on the admin runner list."},
        "facts": {"type": "object", "description": "What the runner reports it is: arch, os, cpu."},
        "draining": _BOOL,
        "ephemeral": _BOOL,
        "rotated_at": _NULL_NUM,
        "settings": {"type": "object", "description": "What an admin set on this runner."},
        "isolations": {
            "type": "object",
            "description": "What the runner supports (null when it never said), what it is"
            " offered for, whether an admin chose that, and how it nests an engine.",
            "properties": {
                "supported": {"type": ["array", "null"], "items": _STR},
                "offered": {"type": "array", "items": _STR},
                "chosen": _BOOL,
                "nested": _NULL_STR,
            },
        },
        "recommended_capacity": {
            "type": ["integer", "null"],
            "description": "Slots its CPU and memory suggest for what it is offered for.",
        },
        "leases": {
            "type": "array",
            "items": {"type": "object"},
            "description": "Leases it holds, on one runner's page.",
        },
    },
    ("id", "name", "labels", "load", "online"),
)
AUDIT_ENTRY = _obj(
    {
        "id": _INT,
        "at": _NUM,
        "actor": _STR,
        "actor_label": _STR,
        "action": _STR,
        "target": _STR,
        "detail": {"type": "object"},
    },
    ("id", "at", "actor", "action"),
)
PROFILE = _obj(
    {
        "id": _STR,
        "name": _STR,
        "backend": {"type": "string", "enum": ["runner"]},
        "cpu": _NULL_STR,
        "memory": _NULL_STR,
        "disk": _NULL_STR,
        "idle_stop_minutes": _INT,
        "default": _BOOL,
    },
    ("id", "name", "backend"),
)
LOCAL_ACCOUNT = _obj(
    {
        "member_id": _STR,
        "username": _STR,
        "email": _STR,
        "has_password": _BOOL,
        "created_at": _NUM,
        "password_set_at": _NULL_NUM,
        "member": ref("Member"),
    },
    ("member_id", "username", "has_password"),
)
SETTINGS_SECTION = _obj(
    {
        "section": _obj(
            {
                "id": _STR,
                "kind": {"type": "string", "enum": ["config", "records"]},
                "component": _NULL_STR,
                "secret_paths": {"type": "array", "items": _STR},
            },
            ("id", "kind"),
        ),
        "settings": {"type": ["object", "null"]},
        "source": {"type": "string", "enum": ["saved", "file", "default"]},
        "file_sets": _BOOL,
        "updated_at": _NULL_NUM,
        "updated_by": _NULL_STR,
        "secrets": {
            "type": "object",
            "description": "Stored secrets the section names: vault name to {name, hint}.",
        },
    },
    ("section", "settings", "source", "file_sets", "secrets"),
)
RUN_AS_CHOICE = _obj(
    {
        "value": _STR,
        "mode": {"type": "string", "enum": ["person", "owner", "service"]},
        "name": _STR,
        "description": _STR,
        "harnesses": {
            "type": "array",
            "items": _STR,
            "description": "The agent harnesses (config ids) a service account's env signs"
            " in; empty for owner.",
        },
    },
    ("value", "mode", "name"),
)
KIRO_KEY = _obj(
    {"set": _BOOL, "hint": _NULL_STR, "updated_at": _NULL_NUM},
    ("set",),
)
ERROR = _obj(
    {"error": _obj({"code": _STR, "message": _STR}, ("code", "message"))},
    ("error",),
)

POOL = _obj(
    {
        "id": _STR,
        "name": _STR,
        "runners_online": _INT,
        "capacity": _INT,
        "in_use": _INT,
        "free": _INT,
        "waiting": _INT,
        "held": _INT,
        "typical_wait_seconds": _NULL_NUM,
        "targets": {
            "type": "array",
            "items": {"type": "object"},
            "description": "Online runners grouped by what they are (arm64 · macOS 15), with free slots.",
        },
        "hold": {"type": "object"},
        "requires": {"type": "object"},
        "aux": {"type": "object"},
        "settings": {"type": "object", "description": "Administrators only."},
        "members": {"type": "array", "items": {"type": "object"}},
        "runners": {"type": "array", "items": {"type": "object"}},
        "demand": {"type": ["object", "null"]},
    },
    ("id", "name", "free", "waiting"),
)
POOL_TOKEN = _obj(
    {
        "id": _STR,
        "pool_id": _STR,
        "kind": {"type": "string", "enum": ["enroll", "scale"]},
        "name": _STR,
        "labels": {"type": "array", "items": _STR},
        "created_at": _NUM,
        "expires_at": _NUM,
        "revoked_at": _NULL_NUM,
        "last_used_at": _NULL_NUM,
        "uses": _INT,
        "live": _BOOL,
    },
    ("id", "pool_id", "kind", "live"),
)
LEASE = _obj(
    {
        "id": _STR,
        "kind": {"type": "string", "enum": ["crew", "workspace", "aux"]},
        "owner_id": _STR,
        "pool_id": _NULL_STR,
        "pool_name": _NULL_STR,
        "pools": {"type": "array", "items": _STR},
        "requires": {"type": "object"},
        "runner_id": _NULL_STR,
        "runner_name": _NULL_STR,
        "runner_facts": {"type": ["object", "null"]},
        "state": {
            "type": "string",
            "enum": [
                "waiting",
                "starting",
                "active",
                "held",
                "saving",
                "parked",
                "ended",
                "failed",
            ],
        },
        "detail": _STR,
        "hold_minutes": _INT,
        "hold_until": _NULL_NUM,
        "requested_at": _NUM,
        "started_at": _NULL_NUM,
        "ended_at": _NULL_NUM,
        "end_reason": _NULL_STR,
        "has_snapshot": {"type": "boolean"},
        "parked_until": _NULL_NUM,
    },
    ("id", "kind", "state"),
)

LEASE_EXEC = _obj(
    {
        "id": _STR,
        "lease_id": _STR,
        "command": _STR,
        "timeout_seconds": _NUM,
        "state": {"type": "string", "enum": ["queued", "done", "failed"]},
        "exit_code": {"type": ["integer", "null"]},
        "output": {"type": "string", "description": "The last 64 KiB of its output."},
        "detail": _STR,
        "created_at": _NUM,
        "finished_at": _NULL_NUM,
        "upload_id": {"type": ["string", "null"], "description": "Unpacked before it ran."},
        "collect": {"type": "array", "items": _STR, "description": "Paths packed once it ends."},
        "collected_bytes": {
            "type": ["integer", "null"],
            "description": "Size of the archive of those paths, once the runner stored it.",
        },
    },
    ("id", "lease_id", "state"),
)

METRICS_TOKEN = _obj(
    {
        "id": _STR,
        "name": _STR,
        "created_by": _STR,
        "created_at": _NUM,
        "revoked_at": _NULL_NUM,
        "last_used_at": _NULL_NUM,
    },
    ("id", "name"),
)

COMPONENTS: dict[str, Any] = {
    "Person": PERSON,
    "Member": MEMBER,
    "Crew": CREW,
    "Share": SHARE,
    "Token": TOKEN,
    "Runner": RUNNER,
    "Pool": POOL,
    "PoolToken": POOL_TOKEN,
    "Lease": LEASE,
    "LeaseExec": LEASE_EXEC,
    "MetricsToken": METRICS_TOKEN,
    "AuditEntry": AUDIT_ENTRY,
    "Profile": PROFILE,
    "LocalAccount": LOCAL_ACCOUNT,
    "SettingsSection": SETTINGS_SECTION,
    "RunAsChoice": RUN_AS_CHOICE,
    "KiroKey": KIRO_KEY,
    "Error": ERROR,
}


def wrap(key: str, schema: dict[str, Any]) -> dict[str, Any]:
    """``{key: schema}`` as a response object schema."""
    return _obj({key: schema}, (key,))


def list_of(key: str, item: str) -> dict[str, Any]:
    return wrap(key, {"type": "array", "items": ref(item)})


def _public_schema(schema: Any) -> Any:
    """``schema`` without this server's own ``x-`` markers."""
    if isinstance(schema, dict):
        return {k: _public_schema(v) for k, v in schema.items() if not k.startswith("x-")}
    if isinstance(schema, list):
        return [_public_schema(v) for v in schema]
    return schema


def _error(description: str) -> dict[str, Any]:
    return {"description": description, "content": {"application/json": {"schema": ref("Error")}}}


def _operation(route: Route) -> dict[str, Any]:
    op: dict[str, Any] = {
        "operationId": route.operation_id,
        "summary": route.summary,
        "tags": [route.tag],
    }
    if route.description:
        op["description"] = route.description
    params = [
        {"name": name, "in": "path", "required": True, "schema": _STR}
        for name in re.findall(r"\{(\w+)\}", route.path)
    ]
    params += [
        {
            "name": name,
            "in": "query",
            "required": False,
            "schema": {"type": kind},
            "description": text,
        }
        for name, kind, text in route.query
    ]
    if params:
        op["parameters"] = params
    if route.body is not None:
        op["requestBody"] = {
            "required": bool(route.body.get("required")),
            "content": {"application/json": {"schema": _public_schema(route.body)}},
        }
    success: dict[str, Any] = {"description": "Success."}
    if route.response is not None:
        success["content"] = {"application/json": {"schema": copy.deepcopy(route.response)}}
    responses: dict[str, Any] = {str(route.status): success, "400": _error("Invalid request.")}
    if route.access == ACCESS_PUBLIC:
        op["security"] = []
    else:
        responses["401"] = _error("Not signed in, or the token is not valid.")
        responses["403"] = _error(
            "Not allowed: a member who may not do this, a disabled member, or a failed CSRF check."
        )
        if route.access == ACCESS_ADMIN:
            op["x-pcs-admin"] = True
        if route.session_only:
            op["security"] = [{"session": []}]
    if "{" in route.path:
        responses["404"] = _error("No such resource, or one the caller cannot see.")
    op["responses"] = responses
    op.update(route.extra)
    return op


def document(config: ServerConfig, routes: Iterable[Route]) -> dict[str, Any]:
    paths: dict[str, dict[str, Any]] = {}
    for route in routes:
        paths.setdefault(route.full_path, {})[route.method.lower()] = _operation(route)
    return {
        "openapi": OPENAPI_VERSION,
        "info": {
            "title": f"{config.branding.product_name} Private Shared Crews API",
            "version": "1",
            "description": (
                "Browser calls authenticate with the session cookie and send the X-PCS-CSRF "
                "header (the csrf value GET /api/v1/me returns) and a same-origin Origin on "
                "every write. Programs send Authorization: Bearer pcs_pat_... instead. "
                'Errors are {"error": {"code", "message"}}.'
            ),
        },
        "servers": [{"url": config.public_url + API_PREFIX}],
        "paths": {
            path[len(API_PREFIX) :]: ops for path, ops in sorted(paths.items(), key=lambda i: i[0])
        },
        "components": {
            "schemas": copy.deepcopy(COMPONENTS),
            "securitySchemes": {
                "session": {
                    "type": "apiKey",
                    "in": "cookie",
                    "name": session_cookie_name(config),
                    "description": "The browser session; writes also need X-PCS-CSRF.",
                },
                "token": {
                    "type": "http",
                    "scheme": "bearer",
                    "description": "A member API token, pcs_pat_...",
                },
            },
        },
        "security": [{"session": []}, {"token": []}],
    }
