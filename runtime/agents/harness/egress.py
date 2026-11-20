"""Default-deny egress proxy for harness containers (C8, H0 section 5). Standard library only.

Runs in its own container, on the outside network and on the internal harness network (the harness containers'
only route out). It accepts HTTPS `CONNECT host:443` for allowlisted host names and refuses everything else:
other hosts, other ports, IP literals (so `127.0.0.1`, `host.containers.internal`'s address and the Memex ports
can't be reached by number), and plain-HTTP requests. Every decision is logged to stdout.

    python3 egress.py --port 3128 --allow api.anthropic.com,api.openai.com
"""
from __future__ import annotations

import argparse
import ipaddress
import select
import socket
import sys
import threading

ALLOWED_PORTS = (443,)


def decide(target: str, allow: set[str]) -> tuple[bool, str]:
    """(allowed, reason) for a CONNECT target like 'api.anthropic.com:443'."""
    host, _, port = target.rpartition(":")
    host = host.strip("[]").lower().rstrip(".")
    if not host or not port.isdigit():
        return False, "malformed target"
    if int(port) not in ALLOWED_PORTS:
        return False, f"port {port} is not allowed"
    try:
        ipaddress.ip_address(host)
        return False, "IP addresses are not allowed; only allowlisted host names"
    except ValueError:
        pass
    if host not in allow:
        return False, f"{host} is not on the allowlist"
    return True, "allowed"


def _pipe(a: socket.socket, b: socket.socket) -> None:
    socks = [a, b]
    try:
        while True:
            ready, _, err = select.select(socks, [], socks, 300)
            if err or not ready:
                return
            for s in ready:
                data = s.recv(65536)
                if not data:
                    return
                (b if s is a else a).sendall(data)
    finally:
        for s in socks:
            try:
                s.close()
            except OSError:
                pass


def handle(client: socket.socket, allow: set[str], log=print, connect=socket.create_connection) -> None:
    try:
        head = b""
        while b"\r\n\r\n" not in head and len(head) < 8192:
            chunk = client.recv(4096)
            if not chunk:
                return
            head += chunk
        line = head.split(b"\r\n", 1)[0].decode("latin-1")
        parts = line.split()
        if len(parts) < 2 or parts[0].upper() != "CONNECT":
            log(f"deny {line[:120]!r}: only CONNECT is allowed")
            client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            return
        ok, reason = decide(parts[1], allow)
        log(f"{'allow' if ok else 'deny'} {parts[1]}: {reason}")
        if not ok:
            client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            return
        host, _, port = parts[1].rpartition(":")
        upstream = connect((host.strip("[]"), int(port)), timeout=30)
        client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        _pipe(client, upstream)
    except Exception as exc:
        log(f"error: {exc}")
    finally:
        try:
            client.close()
        except OSError:
            pass


def serve(port: int, allow: set[str], bind: str = "0.0.0.0", ready=None) -> None:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((bind, port))
    srv.listen(64)
    if ready:
        ready(srv.getsockname()[1])
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle, args=(conn, allow), daemon=True).start()


def main(argv=None) -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=3128)
    p.add_argument("--allow", default="")
    a = p.parse_args(argv)
    allow = {h.strip().lower() for h in a.allow.split(",") if h.strip()}
    print(f"egress proxy on :{a.port}, allowing {sorted(allow)}", flush=True)
    sys.stdout.reconfigure(line_buffering=True)
    serve(a.port, allow)


if __name__ == "__main__":
    main()
