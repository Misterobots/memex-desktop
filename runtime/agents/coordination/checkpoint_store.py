"""Owner-scoped, versioned coordinator recovery documents.

Loading a document never authorizes execution or replays an action.
"""
import hashlib
import json
import os
from pathlib import Path
import tempfile

SCHEMA_VERSION = 1


class CheckpointError(ValueError):
    pass


class CheckpointStore:
    def __init__(self, root: Path):
        self.root = Path(root)

    def _path(self, owner: str, coordination_id: str) -> Path:
        if not owner or not coordination_id:
            raise CheckpointError("Owner and coordination identity are required")
        key = hashlib.sha256(json.dumps([owner, coordination_id]).encode()).hexdigest()
        return self.root / (key + ".json")

    def save(self, owner: str, coordination_id: str, state: dict) -> None:
        path = self._path(owner, coordination_id)
        envelope = {"schema_version": SCHEMA_VERSION, "owner": owner,
                    "coordination_id": coordination_id, "state": state}
        # Serialize before opening a temporary file; invalid state cannot replace
        # the last usable checkpoint. Each writer uses a distinct temporary path.
        encoded = json.dumps(envelope, ensure_ascii=False, allow_nan=False)
        self.root.mkdir(parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(prefix="checkpoint-", suffix=".tmp", dir=self.root)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def load(self, owner: str, coordination_id: str) -> dict | None:
        path = self._path(owner, coordination_id)
        try:
            envelope = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (ValueError, UnicodeError) as error:
            raise CheckpointError("Coordinator checkpoint is unreadable") from error
        if not isinstance(envelope, dict) or envelope.get("schema_version") != SCHEMA_VERSION:
            raise CheckpointError("Unsupported coordinator checkpoint schema")
        if envelope.get("owner") != owner or envelope.get("coordination_id") != coordination_id:
            raise CheckpointError("Coordinator checkpoint identity mismatch")
        state = envelope.get("state")
        if not isinstance(state, dict):
            raise CheckpointError("Invalid coordinator checkpoint state")
        return state


def recovery_view(state: dict) -> dict:
    """Return a detached view: interrupted execution requires reconciliation."""
    restored = json.loads(json.dumps(state))
    for worker in restored.get("workers", []):
        if worker.get("state") == "running":
            worker["state"] = "interrupted"
            worker["requires_reconciliation"] = True
    for action in restored.get("pending_actions", []):
        action["requires_reconciliation"] = True
        action["approval_valid"] = False
    # The work items a resume would re-dispatch (WORK_ITEMS.md section 6). Older checkpoints have none.
    restored["open_item_ids"] = list(restored.get("open_item_ids") or [])
    return restored


def recoverable_container_names(root: Path) -> set[str]:
    names = set()
    for path in Path(root).glob("*.json"):
        envelope = json.loads(path.read_text(encoding="utf-8"))
        state = envelope.get("state", {})
        name = state.get("container_name")
        if name and state.get("status") != "completed":
            names.add(name)
    return names
