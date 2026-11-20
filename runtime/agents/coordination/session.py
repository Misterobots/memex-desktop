"""CoordinatorSession and worker lifecycle tracking."""

import queue
import threading
import time
import uuid
import weakref
import json
import hashlib
from enum import Enum
from pathlib import Path
from typing import Optional

from coordination.pioneers import _pioneer_for_role, _pick_unique_pioneer
from role_model_resolver import (
    RoleModelBinding, RoleModelSnapshot, canonical_role, snapshot_role_models,
)
from memex_db.paths import data_dir

# Scratchpad contents are run data, not packaged application resources. The
# installed Windows harness lives below Program Files, so writing beside this
# module fails for non-admin users. Share the same per-user data root as the
# harness databases; standalone deployments retain memex_db.paths' user-home
# default.
SCRATCHPAD_ROOT = data_dir() / "scratchpad"

# Live registry of in-flight coordination sessions, keyed by coordination_id.
# WeakValueDictionary: an entry auto-drops as soon as the session object is
# garbage-collected (i.e. when the coordinate_task generator frame that holds it
# is exhausted/closed). This gives Agent View a "currently running" view with no
# hooks in the orchestrator's many early-return paths.
_ACTIVE_SESSIONS: "weakref.WeakValueDictionary[str, 'CoordinatorSession']" = (
    weakref.WeakValueDictionary()
)


class WorkerState(Enum):
    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"
    # Plan J4 (honest status): we can't tell what it is doing (no heartbeat), or it stopped part-way through.
    UNKNOWN = "unknown"
    PARTIAL = "partial"


# A running worker with no heartbeat (a recorded action) for this long is shown as unknown, never as idle.
HEARTBEAT_TIMEOUT_S = 180


class StateTransitionError(ValueError):
    """A worker or run state change without a reason (plan J4)."""


def worker_lifecycle_event(
    worker_id: str, role: str, pioneer_name: str, state: str, content: str,
    *, error: str | None = None,
) -> dict:
    """Build the typed lifecycle payload consumed by the desktop Pioneer roster."""
    if state not in {WorkerState.COMPLETED.value, WorkerState.FAILED.value, WorkerState.CANCELLED.value}:
        raise ValueError(f"Not a terminal worker state: {state}")
    payload = {
        "type": f"swarm_worker_{state}",
        "worker_id": worker_id,
        "role": role,
        "pioneer_name": pioneer_name,
        "state": state,
        "content": content,
    }
    if error:
        payload["error"] = error[:300]
    return payload


class WorkerInfo:
    """Tracks a single worker's lifecycle."""

    def __init__(self, worker_id: str, role: str, task: str, phase: str,
                 pioneer: dict | None = None, model_binding: RoleModelBinding | None = None):
        self.worker_id = worker_id
        self.role = role
        self.task = task
        self.phase = phase
        self.pioneer: dict = pioneer or _pioneer_for_role(role)
        self.model_binding = model_binding
        self.state = WorkerState.PENDING
        self.result: Optional[str] = None
        self.error: Optional[str] = None
        # Why it failed, not just that it did: "workspace_structure" means the
        # coordinator can re-run project prep and retry, "worker_error" means it cannot.
        self.failure_class: Optional[str] = None
        self.started_at: Optional[float] = None
        self.completed_at: Optional[float] = None
        # The work item this worker claims (plan C2); kept in the checkpoint so a resume re-claims it.
        self.work_item_id: Optional[str] = None
        self.last_heartbeat: float = time.time()
        self.cancel_flag = threading.Event()

    def cancel(self):
        self.cancel_flag.set()
        self.state = WorkerState.CANCELLED


class CoordinatorSession:
    """Manages a single coordination session with scratchpad and worker registry."""

    def __init__(self, session_id: str, owner_id: str = None, coordination_id: str = None,
                 context_profile: str | None = None, selected_model: str | None = None,
                 team_builder_roles: bool = False, role_models: dict | None = None,
                 role_routes: dict | None = None):
        self.session_id = session_id
        self.owner_id = owner_id
        # Per-run model source, decided by the user at send time. False (the
        # default) binds every role to selected_model; True keeps the owner's
        # Team Builder assignments. Stored on the session so a resumed run reads
        # back the same choice it started with.
        self.selected_model = selected_model
        self.team_builder_roles = bool(team_builder_roles)
        # Explicit role→model map from the desktop's routing table. Wins over
        # both sources above when the request carries one.
        self.role_models = dict(role_models) if role_models else {}
        self.role_routes = dict(role_routes) if role_routes else {}
        # The one directory every worker is told is the project, established by
        # Phase 0 before any worker runs. Without it each worker invents its own
        # root, and the verifier then reads a tree nobody wrote to.
        self.project_root: Optional[str] = None
        # Which mode the client actually asked for — "collective", "code", "gauntlet",
        # "plan", "research", "chat" — resolved from the request flags before Phase 0.
        # The coordinator is the same role in every mode; this records what was asked,
        # so nothing downstream has to infer it from the wording of the prompt.
        self.run_mode: str = ""
        # What this run promised to produce, decided once before Phase 0 by
        # plan_rules.decide_deliverable: "answer" or "artifact". Every build-path
        # action (project root, scaffold, the write-files clause in worker prompts,
        # the closing counters) reads this instead of deciding for itself, because
        # a rule repeated per phase is a rule that gets forgotten at the next one.
        self.deliverable: str = "artifact"
        # Direct task creation (POST /v1/tasks) generates this up front so it
        # can return the id to the caller before the generator has run at all;
        # every other caller leaves it unset and gets the usual random id.
        self.coordination_id = coordination_id or f"coord-{uuid.uuid4().hex[:8]}"
        # Name of this run's per-session Docker container (session_sandbox.py),
        # once resolved — None means "use the shared default" (either the
        # session-sandbox mechanism is off, or this run has no linked repo yet).
        self.container_name: str | None = None
        self.workers: dict[str, WorkerInfo] = {}
        self.recovery_contract: dict = {}
        self.restored_worker_ids = set()
        self.claimed_worker_ids = set()
        self.replay_worker_ids = set()
        self.recovery_status = "running"
        self.recovery_actions = {}
        self.verification_history = []
        self._checkpoint_lock = threading.RLock()
        self.scratchpad_dir = SCRATCHPAD_ROOT / session_id / self.coordination_id
        self.scratchpad_dir.mkdir(parents=True, exist_ok=True)
        self.created_at = time.time()
        self.role_snapshot, self.context_profile = self._load_or_create_role_snapshot(context_profile)
        # Thread-safe queue for file_change events emitted by worker threads.
        # The SSE generator drains this between future-wait timeouts so chips
        # appear in the UI as files are written, not just at the end of a phase.
        self.file_change_queue: queue.Queue = queue.Queue()
        # Cooperative cancellation for task lifecycle STOP. Worker/model calls
        # cannot always be interrupted safely, so the orchestrator checks this
        # flag at phase boundaries and workers check it before committing output.
        self.cancel_flag = threading.Event()
        # Accumulated file_change payloads ({op, path, size, diff?}) across all
        # phases — joined into the run's aggregate diff for the mobile task board.
        self.file_changes: list[dict] = []
        # Publish to the live registry for Agent View. Best-effort — monitoring
        # must never break coordination.
        try:
            _ACTIVE_SESSIONS[self.coordination_id] = self
        except Exception:
            pass

    def restore_checkpoint(self, state, replay_worker_ids=()):
        self.recovery_contract = state["contract"]
        self.recovery_actions = {item["id"]: item for item in state.get("actions", [])}
        self.project_root = state.get("project_root")
        self.container_name = state.get("container_name")
        self.run_mode = state.get("run_mode", "")
        self.deliverable = state.get("deliverable", "artifact")
        self.role_snapshot = RoleModelSnapshot.from_dict(state["role_snapshot"])
        self.context_profile = self.role_snapshot.context_profile
        self.replay_worker_ids = set(replay_worker_ids)
        self.verification_history = list(state.get("verification_history", []))
        for item in state.get("workers", []):
            if item["phase"] == "verification":
                self.verification_history.append(item)
                continue
            worker = WorkerInfo(item["worker_id"], item["role"], item["task"], item["phase"],
                                pioneer=item.get("pioneer"), model_binding=self.role_snapshot.for_role(item["role"]))
            worker.state = WorkerState(item["state"])
            worker.result = item.get("result")
            worker.error = item.get("error")
            worker.prompt = item.get("prompt")
            worker.started_at = item.get("started_at")
            worker.completed_at = item.get("completed_at")
            worker.work_item_id = item.get("work_item_id")
            self.workers[worker.worker_id] = worker
            self.restored_worker_ids.add(worker.worker_id)

    # -- honest status (plan J4) ---------------------------------------------------------------------------------

    def _trace_transition(self, record: dict) -> None:
        log = self.__dict__.setdefault("state_log", [])
        log.append(record)
        trace = getattr(self, "trace", None)
        if trace is not None and getattr(trace, "enabled", True):
            try:
                trace.record(record)
            except Exception as exc:  # tracing must never break the run
                logger.debug(f"[Session] trace record failed: {exc}")

    def set_worker_state(self, worker_id: str, state: "WorkerState", reason: str) -> None:
        """Change a worker's state. Every change needs a reason; it is logged and sent to the TraceSink."""
        if not (reason or "").strip():
            raise StateTransitionError(f"worker {worker_id} -> {state.value} needs a reason")
        worker = self.workers[worker_id]
        before = worker.state
        worker.state = state
        self._trace_transition({"type": "worker_state", "worker_id": worker_id, "from": before.value,
                                "to": state.value, "reason": reason.strip(), "at": time.time()})

    def transition_run(self, status: str, reason: str) -> None:
        """Record a run-state change with its reason (the caller writes it to the run store)."""
        if not (reason or "").strip():
            raise StateTransitionError(f"run {self.coordination_id} -> {status} needs a reason")
        before = self.__dict__.get("run_state", "running")
        self.run_state = status
        self._trace_transition({"type": "run_state", "coordination_id": self.coordination_id, "from": before,
                                "to": status, "reason": reason.strip(), "at": time.time()})

    def heartbeat(self, worker_id: str, now: float | None = None) -> None:
        worker = self.workers.get(worker_id)
        if worker is None:
            return
        worker.last_heartbeat = now or time.time()
        if worker.state == WorkerState.UNKNOWN:
            self.set_worker_state(worker_id, WorkerState.RUNNING, "heartbeat resumed")

    def mark_unresponsive(self, now: float | None = None, timeout: float = HEARTBEAT_TIMEOUT_S) -> list[str]:
        """Running workers with no heartbeat for ``timeout`` become unknown. Returns their ids."""
        now = now or time.time()
        quiet = []
        for wid, w in list(self.workers.items()):
            last = getattr(w, "last_heartbeat", None) or w.started_at or now
            if w.state == WorkerState.RUNNING and now - last > timeout:
                self.set_worker_state(wid, WorkerState.UNKNOWN, f"no heartbeat for {int(now - last)}s")
                quiet.append(wid)
        return quiet

    def record_action(self, worker_id, call_id, name, arguments, status, output=None):
        self.heartbeat(worker_id)
        with self._checkpoint_lock:
            key = f"{worker_id}:{call_id}"
            self.recovery_actions[key] = {
                "id": key, "worker_id": worker_id, "tool_call_id": call_id,
                "tool_name": name, "arguments": arguments, "status": status,
                "output": output, "updated_at": time.time(),
            }
            self.checkpoint()

    def checkpoint(self):
        """Persist dispatch/result state; failure must stop further execution."""
        from coordination.checkpoint_store import CheckpointStore
        self.mark_unresponsive()  # plan J4: a silent worker is saved as unknown, not as still running
        with self._checkpoint_lock:
            state = {
                "session_id": self.session_id,
                "status": self.recovery_status,
                "actions": list(self.recovery_actions.values()),
                "verification_history": self.verification_history,
                "contract": self.recovery_contract,
                "project_root": self.project_root,
                "container_name": self.container_name,
                "run_mode": self.run_mode,
                "deliverable": self.deliverable,
                "role_snapshot": self.role_snapshot.to_dict(),
                "open_item_ids": self._open_item_ids(),
                "workers": [{
                    "worker_id": w.worker_id, "role": w.role, "task": w.task,
                    "phase": w.phase, "pioneer": w.pioneer, "state": w.state.value,
                    "result": w.result, "error": w.error,
                    "prompt": getattr(w, "prompt", None),
                    "started_at": w.started_at, "completed_at": w.completed_at,
                    "work_item_id": getattr(w, "work_item_id", None),
                    "model": w.model_binding.to_dict() if w.model_binding else None,
                } for w in list(self.workers.values())],
                "updated_at": time.time(),
            }
            CheckpointStore(data_dir() / "coordinator_checkpoints").save(
                str(self.owner_id or "anonymous"), self.coordination_id, state,
            )

    def _open_item_ids(self) -> list[str]:
        """Non-terminal work items of this run (WORK_ITEMS.md section 6), so a recovery view can list them."""
        ids = [w.work_item_id for w in list(self.workers.values()) if getattr(w, "work_item_id", None)]
        if not ids:
            return []
        try:
            from work_items import store
            from work_items.models import NON_TERMINAL
            owner = str(self.owner_id) if self.owner_id is not None else "anonymous"
            return [i["item_id"] for i in store.list_items(self.coordination_id, owner, states=sorted(NON_TERMINAL))]
        except Exception as exc:  # a checkpoint must still save when the item store is down
            import logging
            logging.getLogger("agents.coordination.session").warning("[Coordinator] open_item_ids unavailable: %s", exc)
            return []

    def _role_snapshot_path(self) -> Path:
        """Return an owner-keyed checkpoint path within this run's scratchpad."""
        owner_key = str(self.owner_id) if self.owner_id is not None else "anonymous"
        digest = hashlib.sha256(owner_key.encode("utf-8")).hexdigest()[:16]
        return self.scratchpad_dir / f"00_role_model_snapshot_{digest}.json"

    def _load_or_create_role_snapshot(
        self, requested_context_profile: str | None,
    ) -> tuple[RoleModelSnapshot, str | None]:
        """Restore a checkpointed role map, or capture it exactly once."""
        path = self._role_snapshot_path()
        try:
            if path.exists():
                payload = json.loads(path.read_text(encoding="utf-8"))
                restored = RoleModelSnapshot.from_dict(payload)
                # The coordination id is not an owner boundary.  A caller
                # supplying another owner's id must never inherit its map.
                if restored.owner_id == self.owner_id and restored.models:
                    self._validate_role_providers(restored)
                    return restored, restored.context_profile
        except Exception:
            # A corrupt optional checkpoint must not prevent a run from starting.
            pass
        snapshot = snapshot_role_models(
            self.owner_id, requested_context_profile,
            selected_model=self.selected_model, team_builder_roles=self.team_builder_roles,
            role_models=self.role_models,
            role_routes=self.role_routes,
        )
        self._validate_role_providers(snapshot)
        try:
            path.write_text(json.dumps(snapshot.to_dict(), indent=2), encoding="utf-8")
        except Exception:
            pass
        return snapshot, snapshot.context_profile

    def _validate_role_providers(self, snapshot: RoleModelSnapshot) -> None:
        from providers.coordination_client import supports_provider
        for role, binding in snapshot.models.items():
            if not supports_provider(binding.provider, self.owner_id):
                from providers.model_client import ProviderNotServed
                raise ProviderNotServed(
                    f"The selected {binding.provider} model for the {role} role has no "
                    "Collective coordinator adapter. Choose an Ollama, OpenRouter or OpenAI-compatible model; "
                    "Memex will not send it to Ollama."
                )

    def model_binding_for_role(self, role: str):
        return self.role_snapshot.for_role(role)

    def model_for_role(self, role: str, default: str | None = None) -> str:
        # This is the requested model used to start a stage.  Provider fallback
        # metadata is carried separately so a resumed run never turns a prior
        # fallback into its new preset.
        return self.role_snapshot.for_role(role, default=default).requested_model

    def host_for_role(self, role: str) -> str:
        """Return an Ollama host or a provider route for this role's model."""
        binding = self.role_snapshot.for_role(role)
        if binding.base_url:
            return binding.base_url
        if binding.provider != "ollama":
            from providers.coordination_client import route_for
            return route_for(binding.provider, self.owner_id)
        from utils.gpu_queue import get_swarm_worker_host
        return get_swarm_worker_host(binding.requested_model)

    def model_metadata_for_role(self, role: str) -> dict[str, object]:
        return self.role_snapshot.for_role(role).to_dict()

    def register_worker(self, role: str, task: str, phase: str) -> str:
        for wid in self.workers:
            if wid not in self.restored_worker_ids or wid in self.claimed_worker_ids:
                continue
            worker = self.workers[wid]
            if (worker.role, worker.task, worker.phase) == (role, task, phase) and phase != "verification":
                self.claimed_worker_ids.add(wid)
                return wid
        worker_id = f"w-{uuid.uuid4().hex[:6]}"
        used_names = {w.pioneer["name"] for w in self.workers.values()}
        pioneer = _pick_unique_pioneer(role, used_names)
        binding = self.model_binding_for_role(canonical_role(role))
        self.workers[worker_id] = WorkerInfo(
            worker_id, role, task, phase, pioneer=pioneer, model_binding=binding,
        )
        return worker_id

    def cancel(self) -> None:
        """Request cancellation for this coordination and all known workers."""
        self.cancel_flag.set()
        for worker in list(self.workers.values()):
            worker.cancel()

    def is_cancelled(self) -> bool:
        return self.cancel_flag.is_set()

    def write_to_scratchpad(self, filename: str, content: str):
        safe_name = "".join(c if c.isalnum() or c in "._-" else "_" for c in filename)
        (self.scratchpad_dir / safe_name).write_text(content, encoding="utf-8")

    def read_from_scratchpad(self, filename: str) -> Optional[str]:
        safe_name = "".join(c if c.isalnum() or c in "._-" else "_" for c in filename)
        path = self.scratchpad_dir / safe_name
        if path.exists():
            return path.read_text(encoding="utf-8")
        return None

    def list_scratchpad(self) -> list[str]:
        if not self.scratchpad_dir.exists():
            return []
        return [f.name for f in self.scratchpad_dir.iterdir() if f.is_file()]

    def verification_evidence(self, limit: int = 32000) -> str:
        """Runtime records, distinct from worker summaries and private reasoning."""
        with self._checkpoint_lock:
            records = {
                "coordination_id": self.coordination_id,
                "run_mode": self.run_mode,
                "container": self.container_name,
                "role_models": self.role_snapshot.to_dict(),
                "workers": [
                    {"worker_id": w.worker_id, "role": w.role, "state": w.state.value}
                    for w in self.workers.values()
                ],
                "tool_results": [
                    {key: action.get(key) for key in
                     ("worker_id", "tool_call_id", "tool_name", "arguments", "status", "output")}
                    for action in self.recovery_actions.values()
                    if action.get("tool_name") != "TodoWrite"
                ],
            }
        text = json.dumps(records, ensure_ascii=False, default=str)
        if len(text) > limit:
            text = text[:limit] + "\n[Execution evidence truncated; omitted checks are NOT verified.]"
        return text

    def get_all_scratchpad_content(self) -> str:
        if not self.scratchpad_dir.exists():
            return ""
        parts = []
        for f in sorted(self.scratchpad_dir.iterdir()):
            if f.is_file():
                parts.append(f"=== {f.name} ===\n{f.read_text(encoding='utf-8')}")
        return "\n\n".join(parts)


# ── Agent View: live snapshot of active coordination sessions ───────────────

def _serialize_worker(w: "WorkerInfo", now: float) -> dict:
    started = w.started_at
    end = w.completed_at or now
    elapsed = round(end - started, 1) if started else None
    return {
        "worker_id": w.worker_id,
        "name": (w.pioneer or {}).get("name"),
        "role": w.role,
        "phase": w.phase,
        "state": w.state.value,
        "task": (w.task or "")[:160],
        "elapsed_s": elapsed,
        "error": w.error or None,
        "failure_class": w.failure_class,
        "model": w.model_binding.to_dict() if w.model_binding else None,
    }


def snapshot_active_sessions() -> list[dict]:
    """Serialize every in-flight coordination session for Agent View.

    Pure read of in-memory state; never raises (monitoring must not disturb
    coordination). Sessions are newest-first.
    """
    now = time.time()
    try:
        sessions = list(_ACTIVE_SESSIONS.values())
    except Exception:
        return []

    out = []
    for s in sessions:
        try:
            workers = [_serialize_worker(w, now) for w in list(s.workers.values())]
            states = [w["state"] for w in workers]
            out.append({
                "coordination_id": s.coordination_id,
                "session_id": s.session_id,
                "owner_id": s.owner_id,
                "created_at": s.created_at,
                "elapsed_s": round(now - s.created_at, 1),
                "worker_count": len(workers),
                "running_count": states.count("running"),
                "workers": workers,
            })
        except Exception:
            continue

    out.sort(key=lambda d: d["created_at"], reverse=True)
    return out


def get_active_session(coordination_id: str) -> CoordinatorSession | None:
    """Return the live session for cooperative task cancellation, if present."""
    if not coordination_id:
        return None
    try:
        return _ACTIVE_SESSIONS.get(coordination_id)
    except Exception:
        return None
