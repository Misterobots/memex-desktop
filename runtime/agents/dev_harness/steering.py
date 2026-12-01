"""Steering: messages the user sends while a Code run is still working.

The composer posts them here instead of stopping the run. The loop takes them at
the next turn boundary (never mid tool call), adds them to the conversation as the
user's words, and carries on with the new direction.
"""
from __future__ import annotations

import threading

_inbox: dict[str, list[str]] = {}
_active: set[str] = set()
_lock = threading.Lock()


def key(owner: str, session_id: str) -> str:
    return f"{owner}:{session_id}"


def open_run(run_key: str) -> None:
    with _lock:
        _active.add(run_key)
        _inbox.pop(run_key, None)


def close_run(run_key: str) -> list[str]:
    """End the run; return any steering that arrived too late to use."""
    with _lock:
        _active.discard(run_key)
        return _inbox.pop(run_key, [])


def push(run_key: str, message: str) -> bool:
    """Queue a steering message. False when no run is active to receive it."""
    text = (message or "").strip()
    if not text:
        return False
    with _lock:
        if run_key not in _active:
            return False
        _inbox.setdefault(run_key, []).append(text)
        return True


def take(run_key: str) -> list[str]:
    with _lock:
        return _inbox.pop(run_key, [])


def as_user_turn(messages: list[str]) -> str:
    body = "\n\n".join(messages)
    return (
        "[Steering from the user while you were working. Take this into account from now on; "
        "it may change or narrow the task. Briefly acknowledge it, then continue.]\n\n" + body
    )
