"""The local-secret gate: only the desktop app, which holds this launch's secret, may talk to the harness."""
import os
import re
import sys

import pytest

fastapi = pytest.importorskip("fastapi")
pytest.importorskip("httpx")

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from fastapi import FastAPI, Request, WebSocket  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402

from security.local_secret import LocalSecretMiddleware, take_secret_from_environment  # noqa: E402

SECRET = "s3cret-" + "x" * 40


@pytest.fixture
def client():
    app = FastAPI()

    @app.get("/ping")
    def ping():
        return {"pong": True}

    @app.post("/echo")
    def echo(body: dict):
        return body

    @app.get("/auth-seen")
    def auth_seen(request: Request):
        return {"authorization": request.headers.get("authorization")}

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_text("hello")
        await websocket.close()

    app.add_middleware(LocalSecretMiddleware, secret=SECRET)
    with TestClient(app, base_url="http://127.0.0.1:8123") as c:        # `with`: the lifespan runs, and passes through
        yield c


AUTH = {"Authorization": f"Bearer {SECRET}"}


def test_a_request_with_the_secret_goes_through(client):
    assert client.get("/ping", headers=AUTH).json() == {"pong": True}
    assert client.post("/echo", json={"a": 1}, headers=AUTH).json() == {"a": 1}
    assert client.get("/ping", headers={"Authorization": f"bearer   {SECRET}  "}).status_code == 200       # case and spacing


def test_the_launch_secret_is_consumed_before_an_inner_authentication_layer_can_parse_it(client):
    assert client.get("/auth-seen", headers=AUTH).json() == {"authorization": None}


def test_no_secret_a_wrong_secret_and_a_different_scheme_are_all_refused_with_the_marker(client):
    for headers in ({}, {"Authorization": "Bearer nope"}, {"Authorization": f"Basic {SECRET}"}, {"Authorization": SECRET},
                    {"Authorization": "Bearer "}, {"X-API-Key": SECRET}):
        r = client.get("/ping", headers=headers)
        assert r.status_code == 401, headers
        assert r.headers["x-memex-harness"] == "1" and r.headers["www-authenticate"] == "Bearer"
        assert SECRET not in r.text and r.json() == {"detail": "missing or wrong local secret"}


def test_the_secret_in_a_query_string_does_not_work_for_http(client):
    assert client.get(f"/ping?memex_secret={SECRET}").status_code == 401


def test_a_page_in_the_users_browser_is_refused_on_every_count(client):
    """Cross-site requests carry an Origin but no secret; a preflight never carries credentials."""
    assert client.get("/ping", headers={"Origin": "https://evil.example"}).status_code == 401
    pre = client.options("/echo", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST",
                                           "Access-Control-Request-Headers": "authorization,content-type"})
    assert pre.status_code == 401 and "access-control-allow-origin" not in pre.headers


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8123", "127.0.0.1.evil.example", "192.168.0.9:8123", "", "localhost.evil.example"])
def test_dns_rebinding_a_foreign_host_name_is_refused_even_with_the_right_secret(client, host):
    r = client.get("/ping", headers={**AUTH, "Host": host})
    assert r.status_code == 403 and r.headers["x-memex-harness"] == "1"


@pytest.mark.parametrize("host", ["127.0.0.1:8123", "127.0.0.1", "localhost:9000", "LOCALHOST", "[::1]:8000"])
def test_loopback_names_are_accepted(client, host):
    assert client.get("/ping", headers={**AUTH, "Host": host}).status_code == 200


LOOPBACK = {"Host": "127.0.0.1:8123"}       # Starlette's test client sends "Host: testserver" for websockets, whatever the base URL


def test_websockets_need_the_secret_in_a_header_or_the_query(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws", headers=LOOPBACK):
            pass
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws?memex_secret=wrong", headers=LOOPBACK):
            pass
    with client.websocket_connect("/ws", headers={**LOOPBACK, **AUTH}) as ws:
        assert ws.receive_text() == "hello"
    with client.websocket_connect(f"/ws?memex_secret={SECRET}", headers=LOOPBACK) as ws:
        assert ws.receive_text() == "hello"


def test_a_websocket_from_a_foreign_host_is_refused_even_with_the_secret(client):
    # the same connection succeeds with a loopback Host (the test above), so the Host header is what refuses this one
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/ws?memex_secret={SECRET}", headers={"Host": "evil.example"}):
            pass
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/ws?memex_secret={SECRET}"):                  # "testserver" is not loopback either
            pass


def test_a_short_secret_is_refused_at_start_rather_than_accepted(client):
    with pytest.raises(ValueError, match="at least"):
        LocalSecretMiddleware(FastAPI(), secret="short")
    with pytest.raises(ValueError):
        LocalSecretMiddleware(FastAPI(), secret="")


def test_taking_the_secret_removes_it_from_the_environment(monkeypatch):
    monkeypatch.setenv("MEMEX_LOCAL_SECRET", f"  {SECRET}  ")
    assert take_secret_from_environment() == SECRET
    assert "MEMEX_LOCAL_SECRET" not in os.environ                      # so the commands agents run cannot read it
    assert take_secret_from_environment() == ""


def test_the_encryption_key_is_kept_out_of_the_environment_too(monkeypatch, tmp_path):
    from memex_db import secrets
    monkeypatch.setattr(secrets, "_adopted", b"")
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "key-from-the-app")
    assert secrets.adopt_environment_key() is True
    assert "TOKEN_ENCRYPTION_KEY" not in os.environ and secrets.token_key() == b"key-from-the-app"


def test_main_installs_the_gate_as_the_outermost_layer_and_strips_the_secrets():
    """Starlette runs the last-added middleware first, so the gate must be added after the others."""
    src = open(os.path.join(_AGENTS, "main.py"), encoding="utf-8-sig").read()
    adds = [m.start() for m in re.finditer(r"app\.add_middleware\(", src)]
    gate = src.index("app.add_middleware(LocalSecretMiddleware")
    assert gate == max(adds), "the local-secret gate must be the last middleware added (outermost)"
    assert src.index("take_secret_from_environment()") < gate and "adopt_environment_key()" in src


def test_generated_site_previews_are_readable_without_the_secret_but_nothing_else_is():
    app = FastAPI()

    @app.get("/projects/site/index.html")
    def site():
        return {"page": True}

    @app.post("/projects/site/index.html")
    def post_site():
        return {"changed": True}

    @app.get("/api/private")
    def private():
        return {"private": True}

    app.add_middleware(LocalSecretMiddleware, secret=SECRET, public_get_prefixes=("/projects/",))
    with TestClient(app, base_url="http://127.0.0.1:8123") as c:
        assert c.get("/projects/site/index.html").json() == {"page": True}                    # a browser can open the preview
        assert c.head("/projects/site/index.html").status_code in (200, 405)
        assert c.post("/projects/site/index.html").status_code == 401                         # but not change anything through it
        assert c.get("/api/private").status_code == 401 and c.get("/projects/../api/private").status_code in (401, 404)
        assert c.get("/projectsX/site").status_code == 401                                    # the prefix is exact, with its slash
        assert c.get("/projects/site/index.html", headers={"Host": "evil.example"}).status_code == 403   # DNS rebinding still refused


def test_the_harness_authenticates_its_own_calls_to_its_built_in_memory_and_to_nothing_else(monkeypatch):
    from security import local_secret
    monkeypatch.setenv("MEMEX_LOCAL_SECRET", SECRET)
    monkeypatch.setenv("MEMEX_HARNESS_PORT", "8123")
    take_secret_from_environment()
    ours = local_secret.internal_authorization("http://127.0.0.1:8123/memory")
    assert ours == {"Authorization": f"Bearer {SECRET}"}
    assert local_secret.internal_authorization("http://localhost:8123/memory") == ours
    assert local_secret.internal_authorization("http://127.0.0.1:9999/memory") == {}          # another port: not us
    assert local_secret.internal_authorization("https://api.example.test:8123/x") == {}       # another host: never send it
    assert local_secret.internal_authorization("not a url") == {}
    monkeypatch.setattr(local_secret, "_secret_for_own_calls", "")
    assert local_secret.internal_authorization("http://127.0.0.1:8123/memory") == {}


def test_main_marks_only_generated_site_previews_as_public():
    src = open(os.path.join(_AGENTS, "main.py"), encoding="utf-8-sig").read()
    assert 'public_get_prefixes=("/projects/",)' in src
