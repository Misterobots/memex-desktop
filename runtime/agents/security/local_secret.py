"""Local-secret gate: when the desktop app runs the harness, only the app may talk to it.

The app starts the harness on a loopback port and gives it a random secret for that launch (``MEMEX_LOCAL_SECRET``).
Every request must then carry ``Authorization: Bearer <secret>``, and its ``Host`` header must name the loopback
address. Without this, anything on the machine, and a web page in the user's browser (through DNS rebinding), could
reach agents that run commands and write files.

  * Pure ASGI, so it covers WebSockets as well as HTTP and runs before everything else (including the existing
    authorization middleware, which in its default mode lets requests without a token through).
  * A WebSocket cannot set headers from a browser, so it may present the secret as the ``memex_secret`` query
    parameter instead. (The app builds those URLs in its main process; the server must not log query strings.)
  * Comparison is constant-time. The secret is never logged or echoed.
  * Refusals carry ``X-Memex-Harness: 1`` so the app can tell "a Memex harness is on this port" from "something else
    is", for example when it finds a harness left running by a crashed app.

The secret must also not leak to the commands agents run, which inherit the process environment; call
``take_secret_from_environment()`` once at startup, which reads it and removes it from ``os.environ``.
"""
from __future__ import annotations

import hmac
import json
import os
from typing import Iterable, Optional
from urllib.parse import parse_qs

ENV_NAME = "MEMEX_LOCAL_SECRET"
MIN_LENGTH = 24
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]", "::1"})
MARKER_HEADER = (b"x-memex-harness", b"1")


_secret_for_own_calls = ""
_own_port = ""


def take_secret_from_environment(name: str = ENV_NAME) -> str:
    """Return the secret and remove it from the environment so child processes never inherit it ('' when unset).
    The harness keeps it (here, not in the environment) to authenticate its own calls to itself."""
    global _secret_for_own_calls, _own_port
    _secret_for_own_calls = os.environ.pop(name, "").strip()
    _own_port = os.environ.get("MEMEX_HARNESS_PORT", "").strip()
    return _secret_for_own_calls


def internal_authorization(url: str) -> dict:
    """The Authorization header for a request this harness makes to ITSELF (its built-in memory service), and nothing for
    any other address: the secret must never be sent to a different service."""
    if not _secret_for_own_calls or not _own_port:
        return {}
    from urllib.parse import urlparse
    try:
        u = urlparse(url)
        if u.hostname in ("127.0.0.1", "localhost", "::1") and str(u.port) == _own_port:
            return {"Authorization": f"Bearer {_secret_for_own_calls}"}
    except ValueError:
        pass
    return {}


def _host_name(raw: str) -> str:
    raw = raw.strip().lower()
    if raw.startswith("["):                       # [::1]:8000
        return raw.split("]")[0] + "]"
    return raw.rsplit(":", 1)[0] if raw.count(":") == 1 else raw


class LocalSecretMiddleware:
    def __init__(self, app, secret: str, allowed_hosts: Optional[Iterable[str]] = None,
                 public_get_prefixes: Iterable[str] = ()) -> None:
        secret = (secret or "").strip()
        if len(secret) < MIN_LENGTH:
            raise ValueError(f"the local secret must be at least {MIN_LENGTH} characters (got {len(secret)})")
        self.app = app
        self._secret = secret.encode("utf-8")
        self._hosts = frozenset(h.lower() for h in (allowed_hosts or LOOPBACK_HOSTS))
        # Read-only paths a browser must be able to open without the secret (previews of generated websites). GET and HEAD
        # only, still behind the Host check, and never anything under a path with "..".
        self._public = tuple(public_get_prefixes)

    # ── helpers
    def _presented(self, scope) -> bytes:
        headers = {k: v for k, v in scope.get("headers", [])}
        auth = headers.get(b"authorization", b"").decode("latin-1")
        if auth[:7].lower() == "bearer ":
            return auth[7:].strip().encode("utf-8")
        if scope["type"] == "websocket":
            values = parse_qs(scope.get("query_string", b"").decode("latin-1")).get("memex_secret", [])
            if values:
                return values[0].encode("utf-8")
        return b""

    def _is_public(self, scope) -> bool:
        path = scope.get("path", "")
        return (scope.get("method") in ("GET", "HEAD") and ".." not in path and any(path.startswith(p) for p in self._public))

    @staticmethod
    def _without_authorization(scope):
        """The launch secret authenticates the outer gate, not the inner JWT policy.

        Passing it onward as ``Authorization: Bearer`` makes AuthorizationMiddleware
        attempt to parse the opaque random launch secret as a JWT and reject an
        otherwise authenticated desktop request.  Copy the ASGI scope so this is
        local to the downstream call and the secret is never exposed to routes.
        """
        inner_scope = dict(scope)
        inner_scope["headers"] = [(key, value) for key, value in scope.get("headers", []) if key.lower() != b"authorization"]
        return inner_scope

    async def _refuse(self, scope, receive, send, status: int, detail: str) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        body = json.dumps({"detail": detail}).encode()
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                (b"www-authenticate", b"Bearer"), MARKER_HEADER]})
        await send({"type": "http.response.body", "body": body})

    # ── ASGI
    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] not in ("http", "websocket"):          # lifespan and anything else pass straight through
            await self.app(scope, receive, send)
            return
        host = {k: v for k, v in scope.get("headers", [])}.get(b"host", b"").decode("latin-1")
        if _host_name(host) not in self._hosts:                 # DNS rebinding: a loopback address with someone else's name
            await self._refuse(scope, receive, send, 403, "unexpected Host header")
            return
        if scope["type"] == "http" and self._is_public(scope):
            await self.app(scope, receive, send)
            return
        if not hmac.compare_digest(self._presented(scope), self._secret):
            await self._refuse(scope, receive, send, 401, "missing or wrong local secret")
            return
        await self.app(self._without_authorization(scope), receive, send)
