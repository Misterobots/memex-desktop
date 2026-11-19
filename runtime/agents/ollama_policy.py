"""Memex's Ollama is this machine's.

Another machine's Ollama is used only when the desktop app says someone explicitly
set an engine up for it (`allowRemote: true` in config.json, passed here as
MEMEX_ALLOWED_OLLAMA_HOSTS). Anything else that points at a remote Ollama (a stale
profile, an inherited environment variable, a hand-set OLLAMA_HOST) is refused, so
Memex never quietly sends its models to a LAN node.

The desktop applies the same rule (electron/ollama-host-policy.ts); this is the
runtime's own copy, so a path the desktop missed is still caught here.
"""
from __future__ import annotations

import os
import socket
from urllib.parse import urlsplit

_LOOPBACK = {"localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal", "host.containers.internal",
             "ollama"}  # the bundled compose service name: the Ollama next to this harness
LOCAL_FALLBACK = "http://127.0.0.1:11434"


class RemoteOllamaRefused(ValueError):
    """An Ollama address on another machine that nobody explicitly allowed."""


def _split(name: str) -> set[str]:
    return {item.strip().lower().rstrip("/") for item in (os.getenv(name) or "").split(",") if item.strip()}


def _own_addresses() -> set[str]:
    found = set(_split("MEMEX_LOCAL_HOSTS"))
    try:
        hostname = socket.gethostname()
        found.add(hostname.lower())
        found.update(addr.lower() for addr in socket.gethostbyname_ex(hostname)[2])
    except OSError:
        pass
    return found


def _origin(url: str) -> tuple[str, str]:
    parts = urlsplit((url or "").strip())
    host = (parts.hostname or "").lower()
    port = parts.port
    default = 443 if parts.scheme == "https" else 80
    origin = f"{parts.scheme}://{host if ':' not in host else f'[{host}]'}" + (f":{port}" if port and port != default else "")
    return host, origin


def is_local(url: str) -> bool:
    host, _ = _origin(url)
    return bool(host) and (host in _LOOPBACK or host.startswith("127.") or host in _own_addresses())


def permitted(url: str) -> bool:
    if not url:
        return False
    _, origin = _origin(url)
    return is_local(url) or origin in _split("MEMEX_ALLOWED_OLLAMA_HOSTS")


def require(url: str, what: str = "Ollama") -> str:
    """Return `url` if Memex may use it, else raise RemoteOllamaRefused naming the address."""
    if url and not permitted(url):
        raise RemoteOllamaRefused(
            f"{what} points at {url}, which is another machine. Memex only uses this machine's Ollama "
            f"unless an engine is explicitly set up as remote (allowRemote: true in Settings > GPU lanes / config.json)."
        )
    return url


def local_or_fallback(url: str, what: str) -> str:
    """For process-wide defaults: keep `url` if permitted, otherwise this machine's Ollama (and say so)."""
    if not url or permitted(url):
        return url
    import logging
    logging.getLogger("ollama_policy").error(
        "[ollama_policy] %s=%s is another machine and was not explicitly allowed; using %s instead", what, url, LOCAL_FALLBACK)
    return LOCAL_FALLBACK
