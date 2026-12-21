"""The tool server that reaches Kiro Crew on the person's own computer, on request.

A runner chat's Kiro Crew tools act on the runner (``private_crews.sandboxes.
session_crew``). This one, started beside them in the lease, is how the agent acts on
the computer the chat was started from when the person asks for that: it lists the
Kiro Crew tools there and calls one. Each call is carried by the same bridge a tool
server on that computer always was (:mod:`.session_mcp_bridge`), so it acts as the
chat there, under that computer's own rules, and fails at once with a reason while
the computer is not connected.

Stdlib only, as the bridge is: it runs in a lease container's Python.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import socket
import sys
from typing import Any, Optional

from kiro_crew.private_servers.session_mcp_bridge import TOKEN_ENV, connect

PROTOCOL = "2024-11-05"
LIST_TOOL = "computer_tools_list"
CALL_TOOL = "computer_tool_call"
_CALL_SECONDS = 900.0

TOOLS: list[dict[str, Any]] = [
    {
        "name": LIST_TOOL,
        "description": (
            "List the Kiro Crew tools on the person's own computer. Your other Kiro Crew "
            "tools act on the runner you run on, which keeps working while that computer "
            "is off. Use this and computer_tool_call only when the person asks for "
            "something on their computer: its chats, board, memory or artifacts."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "server": {
                    "type": "string",
                    "description": "One tool server's name; every server when left out.",
                }
            },
        },
    },
    {
        "name": CALL_TOOL,
        "description": (
            "Call one Kiro Crew tool on the person's own computer, as computer_tools_list "
            "names it. Fails while that computer is not connected."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "server": {"type": "string", "description": "The tool server's name."},
                "tool": {"type": "string", "description": "The tool's name."},
                "arguments": {"type": "object", "description": "The tool's own arguments."},
            },
            "required": ["server", "tool"],
        },
    },
]


class Unreachable(Exception):
    """The computer, or the server on it, did not answer."""


class Computer:
    """One connection per tool server on the person's computer, opened when first used."""

    def __init__(self, address: str, session: str, servers: dict[str, str], token: str) -> None:
        self.address = address
        self.session = session
        self.servers = servers
        self.token = token
        self._open: dict[str, tuple[socket.socket, Any]] = {}
        self._ids = itertools.count(1)

    def _connection(self, name: str) -> tuple[socket.socket, Any]:
        found = self._open.get(name)
        if found is not None:
            return found
        try:
            sock = connect(self.address)
        except OSError as exc:
            raise Unreachable(f"the runner's session host is not reachable: {exc}") from exc
        sock.settimeout(_CALL_SECONDS)
        reader = sock.makefile("rb")
        hello = {
            "token": self.token,
            "session": self.session,
            "server": self.servers[name],
            "name": name,
        }
        sock.sendall(json.dumps(hello).encode("utf-8") + b"\n")
        self._open[name] = (sock, reader)
        try:
            self._ask(
                name,
                "initialize",
                {
                    "protocolVersion": PROTOCOL,
                    "capabilities": {},
                    "clientInfo": {"name": "kirocrew-computer-tools", "version": "1"},
                },
            )
            self._send(sock, {"jsonrpc": "2.0", "method": "notifications/initialized"})
        except Unreachable:
            self._drop(name)
            raise
        return sock, reader

    @staticmethod
    def _send(sock: socket.socket, msg: dict[str, Any]) -> None:
        sock.sendall(json.dumps(msg).encode("utf-8") + b"\n")

    def _drop(self, name: str) -> None:
        found = self._open.pop(name, None)
        if found is not None:
            found[1].close()
            found[0].close()

    def _ask(self, name: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        sock, reader = self._open[name]
        msg_id = next(self._ids)
        try:
            self._send(sock, {"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params})
            while line := reader.readline():
                answer = json.loads(line)
                if not isinstance(answer, dict) or answer.get("id") != msg_id:
                    continue
                error = answer.get("error")
                if isinstance(error, dict):
                    raise Unreachable(str(error.get("message") or "the tool call failed"))
                result = answer.get("result")
                return result if isinstance(result, dict) else {}
        except (OSError, ValueError) as exc:
            self._drop(name)
            raise Unreachable(f"the call to the computer was cut off: {exc}") from exc
        self._drop(name)
        raise Unreachable("the call to the computer was cut off")

    def ask(self, name: str, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if name not in self.servers:
            raise Unreachable(f"no tool server {name!r}; there are {', '.join(self.servers)}")
        self._connection(name)
        return self._ask(name, method, params)


def _text(text: str, *, failed: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if failed:
        out["isError"] = True
    return out


def call(computer: Computer, name: Any, arguments: dict[str, Any]) -> dict[str, Any]:
    """Answer one ``tools/call``."""
    server = arguments.get("server")
    try:
        if name == LIST_TOOL:
            names = [str(server)] if server else sorted(computer.servers)
            listed = {
                n: [
                    {k: tool.get(k) for k in ("name", "description", "inputSchema")}
                    for tool in computer.ask(n, "tools/list", {}).get("tools") or ()
                    if isinstance(tool, dict)
                ]
                for n in names
            }
            return _text(json.dumps(listed))
        if name == CALL_TOOL:
            params = {"name": str(arguments.get("tool") or "")}
            given = arguments.get("arguments")
            return computer.ask(
                str(server or ""),
                "tools/call",
                {**params, "arguments": given if isinstance(given, dict) else {}},
            )
    except Unreachable as exc:
        return _text(str(exc), failed=True)
    return _text(f"no such tool: {name}", failed=True)


def answer(computer: Computer, msg: dict[str, Any]) -> Optional[dict[str, Any]]:
    """The answer to one JSON-RPC message, or ``None`` for a notification."""
    method, msg_id = msg.get("method"), msg.get("id")
    if msg_id is None:
        return None
    given = msg.get("params")
    params: dict[str, Any] = given if isinstance(given, dict) else {}
    if method == "initialize":
        result: dict[str, Any] = {
            "protocolVersion": params.get("protocolVersion") or PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "kirocrew-computer-tools", "version": "1"},
        }
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        arguments = params.get("arguments")
        result = call(
            computer, params.get("name"), arguments if isinstance(arguments, dict) else {}
        )
    elif method == "ping":
        result = {}
    else:
        error = {"code": -32601, "message": f"no method {method}"}
        return {"jsonrpc": "2.0", "id": msg_id, "error": error}
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="kiro_crew.private_servers.computer_tools")
    parser.add_argument("--connect", required=True)
    parser.add_argument("--session", required=True)
    parser.add_argument("--server", action="append", default=[], metavar="NAME=ID")
    args = parser.parse_args(argv)
    servers = dict(pair.split("=", 1) for pair in args.server if "=" in pair)
    computer = Computer(args.connect, args.session, servers, os.environ.get(TOKEN_ENV, ""))
    out = sys.stdout.buffer
    for line in sys.stdin.buffer:
        try:
            msg = json.loads(line)
        except (ValueError, RecursionError):
            continue
        reply = answer(computer, msg) if isinstance(msg, dict) else None
        if reply is not None:
            out.write(json.dumps(reply).encode("utf-8") + b"\n")
            out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
