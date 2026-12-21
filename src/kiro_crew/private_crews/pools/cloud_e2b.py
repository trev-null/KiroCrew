"""The E2B sandbox API, as cloud sandbox pools use it (:mod:`.cloud_runners`).

Two surfaces, both over HTTPS with the pool's API key or the sandbox's own token:

* the platform API (``https://api.e2b.app`` or an E2B-compatible service's):
  ``POST /sandboxes`` starts one from a template with a timeout and metadata,
  ``GET /v2/sandboxes?metadata=...`` lists the pool's, ``POST
  /sandboxes/{id}/timeout`` extends one and ``DELETE /sandboxes/{id}`` kills it,
  each with ``X-API-Key``;
* the sandbox's own daemon (envd, ``https://49983-<id>.<domain>``), whose
  ``process.Process/Start`` runs a command: a Connect server stream, sent as one
  JSON envelope and read back until the command ends, with ``X-Access-Token``.

Errors are :class:`ProviderError`, whose message never holds the key or a token.
"""

from __future__ import annotations

import base64
import json
import logging
import struct
from datetime import datetime
from typing import Any, Mapping, Optional
from urllib.parse import quote, urlencode

import aiohttp

from kiro_crew.private_crews.pools.cloud_sandboxes import CloudSettings, Sandbox

logger = logging.getLogger(__name__)

ENVD_PORT = 49983
_TIMEOUT = aiohttp.ClientTimeout(total=30)
_START_TIMEOUT = aiohttp.ClientTimeout(total=60)
#: The most sandboxes one list reads, page by page.
MAX_LISTED = 2000
_PAGE = 100
#: The user commands run as: E2B's default unprivileged one.
SANDBOX_USER = "user"


class ProviderError(Exception):
    """A provider call that failed; ``status`` is its HTTP status, 0 for none."""

    def __init__(self, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.status = status


def _when(value: object) -> float:
    if not isinstance(value, str) or not value:
        return 0.0
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _what(status: int) -> str:
    if status == 401:
        return "the provider refused the API key"
    if status == 403:
        return "the API key may not do this"
    if status == 404:
        return "the provider has no such template or sandbox"
    if status == 429:
        return "the provider is limiting requests or concurrent sandboxes"
    return f"the provider answered {status}"


async def _fail(resp: aiohttp.ClientResponse, doing: str) -> ProviderError:
    detail = ""
    try:
        body = await resp.json(content_type=None)
        if isinstance(body, dict) and isinstance(body.get("message"), str):
            detail = ": " + body["message"][:200]
    except (ValueError, aiohttp.ClientError):
        pass
    return ProviderError(f"{doing}: {_what(resp.status)}{detail}", resp.status)


def _envelope(message: Mapping[str, Any]) -> bytes:
    data = json.dumps(message).encode("utf-8")
    return struct.pack(">BI", 0, len(data)) + data


def _frames(buffer: bytes) -> tuple[list[tuple[int, Any]], bytes]:
    """The whole Connect envelopes at the head of ``buffer`` and what is left."""
    out: list[tuple[int, Any]] = []
    while len(buffer) >= 5:
        flags, size = struct.unpack(">BI", buffer[:5])
        if len(buffer) < 5 + size:
            break
        raw = buffer[5 : 5 + size]
        buffer = buffer[5 + size :]
        try:
            out.append((flags, json.loads(raw.decode("utf-8")) if raw else {}))
        except ValueError:
            out.append((flags, {}))
    return out, buffer


class E2BProvider:
    """One pool's view of E2B, with its key; ``http`` is the server's client session."""

    def __init__(self, http: aiohttp.ClientSession, settings: CloudSettings, api_key: str) -> None:
        self.http = http
        self.settings = settings
        self._headers = {"X-API-Key": api_key, "Content-Type": "application/json"}

    def __repr__(self) -> str:
        return f"<E2BProvider {self.settings.api_url}>"

    def envd_url(self, sandbox_id: str, domain: str) -> str:
        """Where the sandbox's own daemon answers."""
        return f"https://{ENVD_PORT}-{sandbox_id}.{domain}"

    def _url(self, path: str) -> str:
        return self.settings.api_url.rstrip("/") + path

    async def list(self, metadata: Mapping[str, str]) -> list[Sandbox]:
        """The running or paused sandboxes carrying all of ``metadata``."""
        query = {
            "metadata": urlencode({quote(k): quote(v) for k, v in metadata.items()}),
            "state": "running,paused",
            "limit": str(_PAGE),
        }
        out: list[Sandbox] = []
        while len(out) < MAX_LISTED:
            async with self.http.get(
                self._url("/v2/sandboxes"), params=query, headers=self._headers, timeout=_TIMEOUT
            ) as resp:
                if resp.status >= 400:
                    raise await _fail(resp, "listing sandboxes")
                body = await resp.json(content_type=None)
                next_token = resp.headers.get("x-next-token", "")
            for item in body if isinstance(body, list) else []:
                if not isinstance(item, dict) or not isinstance(item.get("sandboxID"), str):
                    continue
                out.append(
                    Sandbox(
                        id=item["sandboxID"],
                        started_at=_when(item.get("startedAt")),
                        end_at=_when(item.get("endAt")),
                    )
                )
            if not next_token:
                break
            query["nextToken"] = next_token
        return out

    async def create(
        self, metadata: Mapping[str, str], timeout_seconds: int, now: float
    ) -> tuple[Sandbox, str, str]:
        """Start a sandbox from the template; it, its domain and its daemon's access token."""
        body: dict[str, Any] = {
            "templateID": self.settings.template,
            "timeout": int(timeout_seconds),
            "autoPause": False,
            "allow_internet_access": True,
            "metadata": dict(metadata),
        }
        if self.settings.cpu_count:
            body["cpuCount"] = self.settings.cpu_count
        if self.settings.memory_mb:
            body["memoryMB"] = self.settings.memory_mb
        async with self.http.post(
            self._url("/sandboxes"), json=body, headers=self._headers, timeout=_START_TIMEOUT
        ) as resp:
            if resp.status >= 400:
                raise await _fail(resp, "starting a sandbox")
            answer = await resp.json(content_type=None)
        if not isinstance(answer, dict) or not isinstance(answer.get("sandboxID"), str):
            raise ProviderError("starting a sandbox: the provider's answer is malformed")
        box = Sandbox(id=answer["sandboxID"], started_at=now, end_at=now + timeout_seconds)
        domain = answer.get("domain") if isinstance(answer.get("domain"), str) else ""
        token = answer.get("envdAccessToken")
        return box, domain or self.settings.domain, token if isinstance(token, str) else ""

    async def extend(self, sandbox_id: str, seconds: int) -> None:
        async with self.http.post(
            self._url(f"/sandboxes/{quote(sandbox_id, safe='')}/timeout"),
            json={"timeout": int(seconds)},
            headers=self._headers,
            timeout=_TIMEOUT,
        ) as resp:
            if resp.status >= 400:
                raise await _fail(resp, "extending a sandbox")

    async def kill(self, sandbox_id: str) -> None:
        """Kill a sandbox; one already gone is not an error."""
        async with self.http.delete(
            self._url(f"/sandboxes/{quote(sandbox_id, safe='')}"),
            headers=self._headers,
            timeout=_TIMEOUT,
        ) as resp:
            if resp.status >= 400 and resp.status != 404:
                raise await _fail(resp, "stopping a sandbox")

    async def run(
        self,
        sandbox_id: str,
        domain: str,
        access_token: str,
        command: str,
        env: Mapping[str, str],
    ) -> int:
        """Run ``command`` under ``bash -lc`` in the sandbox; its exit code.

        ``env`` goes into the command's environment only, never its argument list.
        """
        url = self.envd_url(sandbox_id, domain) + "/process.Process/Start"
        headers = {
            "Content-Type": "application/connect+json",
            "Connect-Protocol-Version": "1",
            "Authorization": "Basic "
            + base64.b64encode(f"{SANDBOX_USER}:".encode("utf-8")).decode("ascii"),
        }
        if access_token:
            headers["X-Access-Token"] = access_token
        request = {
            "process": {"cmd": "/bin/bash", "args": ["-l", "-c", command], "envs": dict(env)},
            "stdin": False,
        }
        buffer = b""
        exit_code: Optional[int] = None
        async with self.http.post(
            url, data=_envelope(request), headers=headers, timeout=_START_TIMEOUT
        ) as resp:
            if resp.status >= 400:
                raise await _fail(resp, "starting the runner in the sandbox")
            async for chunk in resp.content.iter_any():
                buffer += chunk
                frames, buffer = _frames(buffer)
                for flags, message in frames:
                    if flags & 0x02:
                        error = message.get("error") if isinstance(message, dict) else None
                        if error:
                            text = str(error.get("message", ""))[:200]
                            raise ProviderError(f"starting the runner in the sandbox: {text}")
                        continue
                    event = message.get("event") if isinstance(message, dict) else None
                    end = event.get("end") if isinstance(event, dict) else None
                    if isinstance(end, dict):
                        code = end.get("exitCode", end.get("exit_code", 0))
                        exit_code = code if isinstance(code, int) else 0
        if exit_code is None:
            raise ProviderError("starting the runner in the sandbox: the command did not finish")
        return exit_code
