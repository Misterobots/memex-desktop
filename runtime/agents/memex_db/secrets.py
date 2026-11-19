"""The key that encrypts API keys and tokens stored in the harness database.

Order of preference:
  1. ``TOKEN_ENCRYPTION_KEY`` from the environment. The app generates one, keeps it in the operating system's
     keychain (Electron safeStorage) and passes it to the harness, so the database file alone is not enough to read
     a stored secret.
  2. Otherwise a random key, created once and kept in ``token.key`` beside the database (owner-only where the
     filesystem supports it). That protects against a copied database file, not against someone with the whole
     data folder, which is why (1) is preferred.

There is deliberately no built-in key. The previous fallback derived one from a string in the source code, which made
every stored secret readable by anyone with the file.
"""
from __future__ import annotations

import os
import stat

from . import paths


_adopted: bytes = b""


def adopt_environment_key() -> bool:
    """Take TOKEN_ENCRYPTION_KEY out of the environment and keep it here. Agents run commands that inherit the
    environment, so a key left there is readable by anything an agent runs. Call once at startup."""
    global _adopted
    value = os.environ.pop("TOKEN_ENCRYPTION_KEY", "").strip()
    if value:
        _adopted = value.encode()
    return bool(_adopted)


def token_key() -> bytes:
    if _adopted:
        return _adopted
    env = os.environ.get("TOKEN_ENCRYPTION_KEY", "").strip()
    if env:
        return env.encode()
    path = paths.data_dir() / "token.key"
    if path.exists():
        existing = path.read_bytes().strip()
        if existing:
            return existing
    from cryptography.fernet import Fernet
    key = Fernet.generate_key()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, stat.S_IRUSR | stat.S_IWUSR)
    try:
        os.write(fd, key)
    finally:
        os.close(fd)
    return key
