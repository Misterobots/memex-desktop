"""The harness must not carry the owner's home network in its code.

Addresses come from configuration (the app's config.json, passed to the harness as environment variables), and
with nothing configured the harness falls back to this machine, never to a machine on someone's LAN.
Tests are exempt: they may use made-up addresses to prove the mapping.
"""
import os
import re

import pytest

AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
LAN = re.compile(r"\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")
SKIP_DIRS = {"__pycache__", "tests", "node_modules", ".git"}


def source_files():
    for root, dirs, files in os.walk(AGENTS):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in files:
            if f.endswith((".py", ".example", ".ps1", ".sh")):
                yield os.path.join(root, f)


def test_no_home_network_address_in_the_harness_code():
    found = []
    for path in source_files():
        with open(path, encoding="utf-8", errors="replace") as fh:
            for n, line in enumerate(fh, 1):
                if LAN.search(line):
                    found.append(f"{os.path.relpath(path, AGENTS)}:{n}: {line.strip()[:110]}")
    assert not found, f"{len(found)} hard-coded LAN addresses:\n" + "\n".join(found)


def test_config_with_nothing_configured_points_nowhere_but_this_machine(monkeypatch):
    import importlib
    import sys
    for k in list(os.environ):
        if k.endswith("_IP") or k.endswith("_HOST") or k.endswith("_URL") or k.startswith("MEMEX_"):
            monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr("builtins.__import__", __import__)          # keep the real import
    if AGENTS not in sys.path:
        sys.path.append(AGENTS)
    sys.modules.pop("config", None)
    config = importlib.import_module("config")
    importlib.reload(config)
    for name in ("LOVELACE_IP", "HOPPER_IP", "TURING_IP", "BMO_IP", "IDRAC_IP", "HOME_ASSISTANT_IP"):
        assert getattr(config, name) == "", f"{name} should be empty until configured"
    for name in ("LANGFUSE_HOST", "GPU_LOCK_HOST", "HOME_ASSISTANT_URL", "AGNO_DB_URL", "TEMPLATE_DB_URL"):
        assert getattr(config, name) == "", f"{name} should be empty until configured"
    assert config.SECONDARY_OLLAMA_HOST == config.OLLAMA_HOST, "with no second machine the secondary IS the primary"
    assert config.OLLAMA_HOST.startswith("http://127.0.0.1") or config.OLLAMA_HOST.startswith("http://localhost")
    assert config.MEMPALACE_URL.startswith("http://127.0.0.1") and config.MEMPALACE_URL.endswith("/memory")
    assert "@" not in config.AGNO_DB_URL, "no credential may be baked into a default"


CREDENTIAL_IN_URL = re.compile(r"\b[a-z][a-z0-9+.-]*://[^/\s:@\"'{}$]+:[^/\s@\"'{}$]+@", re.I)


def test_no_login_is_baked_into_a_connection_url():
    """`postgresql://user:password@host/db` as a default hands the login to everyone who has the code."""
    found = []
    for path in source_files():
        with open(path, encoding="utf-8", errors="replace") as fh:
            for n, line in enumerate(fh, 1):
                if CREDENTIAL_IN_URL.search(line):
                    found.append(f"{os.path.relpath(path, AGENTS)}:{n}: {line.strip()[:110]}")
    assert not found, f"{len(found)} connection URLs carry a login:\n" + "\n".join(found)
