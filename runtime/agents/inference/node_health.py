"""
node_health.py — Ollama Node Health Monitor

Maintains a cached view of which Ollama nodes are alive and which models
are loaded on each. Uses lazy checking with a 30-second TTL — health is
only checked when a routing decision needs it.

Usage:
    from inference.node_health import get_node_monitor
    monitor = get_node_monitor()
    if monitor.is_healthy("http://127.0.0.1:11434"):
        ...
"""

import os
import threading
import time
import shutil
import logging
import subprocess
import requests
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 30
CHECK_TIMEOUT_SECONDS = 3

# Node capacity comes from the deployment, not from a literal in this file. A
# runtime container normally has no GPU access at all, so it cannot measure the
# card it is reporting on; see _measure_visible_vram_mb for what it can do.
VRAM_ENV_BY_NAME = {"Lovelace": "LOVELACE_VRAM_MB", "Turing": "TURING_VRAM_MB"}

_VRAM_MEASURED: Optional[int] = None
_VRAM_MEASURED_ATTEMPTED = False


def _measure_visible_vram_mb() -> Optional[int]:
    """Total VRAM of the GPUs *this process* can see, or None if it sees none.

    Tries NVML first, then the nvidia-smi CLI. agent_runtime on Lovelace has
    neither the NVML shared library nor /dev/nvidia* nodes, so there this always
    returns None and only an explicit LOVELACE_VRAM_MB makes the number real.
    Cached because the answer cannot change within a process lifetime.
    """
    global _VRAM_MEASURED, _VRAM_MEASURED_ATTEMPTED
    if _VRAM_MEASURED_ATTEMPTED:
        return _VRAM_MEASURED
    _VRAM_MEASURED_ATTEMPTED = True

    try:
        import pynvml
        pynvml.nvmlInit()
        total_bytes = sum(
            pynvml.nvmlDeviceGetMemoryInfo(
                pynvml.nvmlDeviceGetHandleByIndex(i)
            ).total
            for i in range(pynvml.nvmlDeviceGetCount())
        )
        if total_bytes > 0:
            _VRAM_MEASURED = int(total_bytes // (1024 * 1024))
            logger.debug(f"[NodeHealth] NVML measured {_VRAM_MEASURED} MiB")
            return _VRAM_MEASURED
    except Exception:
        pass

    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            out = subprocess.run(
                [smi, "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=CHECK_TIMEOUT_SECONDS,
            ).stdout
            per_gpu = [int(line.strip()) for line in out.splitlines() if line.strip().isdigit()]
            if per_gpu:
                _VRAM_MEASURED = sum(per_gpu)
                logger.debug(f"[NodeHealth] nvidia-smi measured {_VRAM_MEASURED} MiB")
                return _VRAM_MEASURED
        except Exception:
            pass

    logger.debug("[NodeHealth] no GPU visible to this process; capacity must be configured")
    return None


def _host_is_local(host: str) -> bool:
    """True only for a loopback Ollama — the sole case where this process's own
    GPUs are the GPUs being reported on. A sibling container on the same machine
    (e.g. http://ollama:11434) is deliberately excluded: nothing here can prove
    it shares the card, so measuring for it would be a guess."""
    try:
        hostname = (urlparse(host).hostname or "").lower()
    except Exception:
        return False
    return hostname in ("localhost", "::1", "0.0.0.0") or hostname.startswith("127.")


def _resolve_node_vram(name: str, host: str) -> Tuple[Optional[int], str]:
    """(vram_mb, source) for a node: configured capacity wins, then a real
    measurement when the node is loopback-local, else unknown.

    Unknown is reported as None rather than a plausible default — a wrong integer
    here is indistinguishable from a right one downstream, which is how the old
    hardcoded single-card sizes came to be read as the box's real limit.
    """
    env_key = VRAM_ENV_BY_NAME.get(name)
    configured = ((os.getenv(env_key) or "").strip()) if env_key else ""
    if configured.isdigit() and int(configured) > 0:
        return int(configured), "configured"
    if _host_is_local(host):
        measured = _measure_visible_vram_mb()
        if measured:
            return measured, "measured"
    return None, "unknown"


@dataclass
class NodeStatus:
    host: str
    name: str
    vram_mb: Optional[int] = None
    vram_source: str = "unknown"  # configured | measured | unknown
    healthy: bool = False
    loaded_models: List[str] = field(default_factory=list)
    available_models: List[str] = field(default_factory=list)
    last_checked: float = 0.0


class NodeHealthMonitor:
    """
    Lazy-cached health monitor for Ollama inference nodes.
    Checks node health on demand, caches results for CACHE_TTL_SECONDS.
    """

    def __init__(self, nodes: Optional[Dict[str, NodeStatus]] = None):
        if nodes:
            self.nodes = nodes
        else:
            self.nodes = self._build_default_nodes()
        # Hosts that are only *reported* (the desktop's managed GPU lanes). They are
        # kept apart from `nodes` so they never become placement candidates for
        # get_hosts_with_model / gpu_queue.
        self.report_nodes: Dict[str, NodeStatus] = {}
        # Engines the desktop declares (saved and discovered Ollama engines, any port). They are placement
        # candidates like `nodes`: a model added to any of them is usable wherever a host is chosen.
        self.engine_nodes: Dict[str, NodeStatus] = {}
        self._inflight: set = set()
        self._lock = threading.Lock()

    def _build_default_nodes(self) -> Dict[str, NodeStatus]:
        ollama_host = os.getenv("OLLAMA_HOST", "http://localhost:11434")
        secondary_host = os.getenv("SECONDARY_OLLAMA_HOST") or ollama_host

        def build(host: str, name: str) -> NodeStatus:
            vram_mb, vram_source = _resolve_node_vram(name, host)
            return NodeStatus(host=host, name=name, vram_mb=vram_mb,
                              vram_source=vram_source)

        nodes = {ollama_host: build(ollama_host, "Lovelace")}
        if secondary_host and secondary_host != ollama_host:
            nodes[secondary_host] = build(secondary_host, "Turing")
        return nodes

    def check_node(self, host: str) -> NodeStatus:
        """Ping an Ollama node and update its cached status."""
        status = self.nodes.get(host)
        if not status:
            vram_mb, vram_source = _resolve_node_vram("unknown", host)
            status = NodeStatus(host=host, name="unknown", vram_mb=vram_mb,
                                vram_source=vram_source)
            self.nodes[host] = status

        now = time.time()
        if now - status.last_checked < CACHE_TTL_SECONDS:
            return status
        return self._probe(status, now)

    def _probe(self, status: NodeStatus, now: Optional[float] = None) -> NodeStatus:
        """Blocking probe of one node (tags + ps); updates `status` in place."""
        host = status.host
        now = time.time() if now is None else now

        # Check /api/tags (available models on disk)
        try:
            resp = requests.get(
                f"{host}/api/tags", timeout=CHECK_TIMEOUT_SECONDS
            )
            if resp.status_code == 200:
                models_data = resp.json().get("models", [])
                status.available_models = [
                    m.get("name", "") for m in models_data
                ]
                status.healthy = True
            else:
                status.healthy = False
        except Exception:
            status.healthy = False
            status.last_checked = now
            logger.warning(f"[NodeHealth] {status.name} ({host}) is DOWN")
            return status

        # Check /api/ps (models currently loaded in VRAM)
        try:
            resp = requests.get(
                f"{host}/api/ps", timeout=CHECK_TIMEOUT_SECONDS
            )
            if resp.status_code == 200:
                models_data = resp.json().get("models", [])
                status.loaded_models = [
                    m.get("name", "") for m in models_data
                ]
        except Exception:
            status.loaded_models = []

        status.last_checked = now
        logger.debug(
            f"[NodeHealth] {status.name}: healthy={status.healthy}, "
            f"loaded={len(status.loaded_models)}, "
            f"available={len(status.available_models)}"
        )
        return status

    def is_healthy(self, host: str) -> bool:
        """Returns cached health status, refreshing if stale."""
        status = self.check_node(host)
        return status.healthy

    def _placement(self) -> Dict[str, NodeStatus]:
        return {**self.nodes, **{h: s for h, s in self.engine_nodes.items() if h not in self.nodes}}

    def _refresh(self, status: NodeStatus) -> NodeStatus:
        if status.host in self.nodes:
            return self.check_node(status.host)
        if time.time() - status.last_checked >= CACHE_TTL_SECONDS:
            self._probe(status)
        return status

    def _matching(self, model_name: str, loaded: bool, exact: bool) -> List[str]:
        match = _model_exact if exact else _model_matches
        def scan(pool: Dict[str, NodeStatus]) -> List[str]:
            out = []
            for host, status in pool.items():
                self._refresh(status)
                if status.healthy and match(model_name, status.loaded_models if loaded else status.available_models):
                    out.append(host)
            return out
        # The desktop's GPU lanes stay report-only for placement, except as the last resort for a model that
        # no other engine serves: refusing a model the user can see is worse than using its only home.
        return scan(self._placement()) or scan(self.report_nodes)

    def get_hosts_with_model(self, model_name: str) -> List[str]:
        """Returns healthy hosts that have this model available on disk."""
        return self._matching(model_name, loaded=False, exact=False)

    def get_hosts_with_model_loaded(self, model_name: str) -> List[str]:
        """Returns healthy hosts that have this model currently in VRAM."""
        return self._matching(model_name, loaded=True, exact=False)

    def hosts_serving(self, model_name: str) -> List[str]:
        """Healthy hosts that serve exactly this tag (`name` and `name:latest` are the same tag)."""
        return self._matching(model_name, loaded=False, exact=True)

    def set_engine_hosts(self, hosts: List[str]) -> List[str]:
        """Replace the desktop-declared engines. Hosts Memex may not use (ollama_policy) are dropped."""
        from ollama_policy import permitted
        wanted: List[str] = []
        for raw in hosts or []:
            host = (raw or "").strip().rstrip("/")
            if host and host not in wanted and permitted(host):
                wanted.append(host)
        self.engine_nodes = {
            host: self.engine_nodes.get(host) or NodeStatus(host=host, name=f"engine {urlparse(host).netloc}")
            for host in wanted
        }
        return wanted

    @staticmethod
    def _as_dict(s: NodeStatus) -> dict:
        return {
            "name": s.name,
            "host": s.host,
            "healthy": s.healthy,
            "vram_mb": s.vram_mb,
            "vram_source": s.vram_source,
            "loaded_models": s.loaded_models,
            "available_models": s.available_models,
            "last_checked": s.last_checked,
            # True until the first probe lands, so a reader can tell "not probed
            # yet" from "probed and down".
            "pending": s.last_checked == 0.0,
        }

    def get_all_statuses(self) -> List[dict]:
        """Returns all node statuses as dicts, probing stale nodes inline (blocking)."""
        for host in self.nodes:
            self.check_node(host)
        return [self._as_dict(s) for s in self.nodes.values()]

    def _refresh_in_background(self, status: NodeStatus) -> None:
        if time.time() - status.last_checked < CACHE_TTL_SECONDS:
            return
        with self._lock:
            if status.host in self._inflight:
                return
            self._inflight.add(status.host)

        def run() -> None:
            try:
                self._probe(status)
            except Exception:
                logger.exception("[NodeHealth] background probe of %s failed", status.host)
            finally:
                with self._lock:
                    self._inflight.discard(status.host)

        threading.Thread(target=run, name=f"node-probe-{status.host}", daemon=True).start()

    def set_report_hosts(self, hosts: List[str]) -> None:
        """Replace the report-only hosts. Non-local hosts are refused (ollama_policy)."""
        from ollama_policy import is_local
        wanted: Dict[str, str] = {}
        for raw in hosts:
            host = (raw or "").strip().rstrip("/")
            if not host or host in self.nodes or not is_local(host):
                continue
            wanted[host] = f"GPU lane :{urlparse(host).port or ''}".rstrip(":")
        self.report_nodes = {
            host: self.report_nodes.get(host) or NodeStatus(host=host, name=name)
            for host, name in wanted.items()
        }

    def get_cached_statuses(self, extra_hosts: Optional[List[str]] = None) -> List[dict]:
        """Last known statuses, returned immediately. Stale nodes are re-probed on
        background threads, so a down host never holds the HTTP response open."""
        if extra_hosts is not None:
            self.set_report_hosts(extra_hosts)
        statuses = list(self.nodes.values()) + list(self.engine_nodes.values()) + list(self.report_nodes.values())
        snapshot = [self._as_dict(s) for s in statuses]  # before probes can land
        for status in statuses:
            self._refresh_in_background(status)
        return snapshot


def _model_exact(query: str, model_list: List[str]) -> bool:
    """Exact tag match; a name without a tag means `:latest`, as Ollama reads it."""
    def norm(name: str) -> str:
        name = (name or "").strip()
        return name if ":" in name.rsplit("/", 1)[-1] else f"{name}:latest"
    want = norm(query)
    return any(norm(m) == want for m in model_list)


def _model_matches(query: str, model_list: List[str]) -> bool:
    """Check if a model name matches any in a list (fuzzy prefix match)."""
    query_base = query.split(":")[0] if ":" in query else query
    for m in model_list:
        if query in m or query_base in m:
            return True
    return False


# ---------------------------------------------------------------------------
# Module-level singleton
# ---------------------------------------------------------------------------
_monitor: Optional[NodeHealthMonitor] = None


def get_node_monitor() -> NodeHealthMonitor:
    """Returns a shared NodeHealthMonitor instance (lazy init)."""
    global _monitor
    if _monitor is None:
        _monitor = NodeHealthMonitor()
    return _monitor


