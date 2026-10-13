"""
coordination/capacity.py — the hardware budget a Collective run has to fit inside.

Owner requirement, 2026-10-06: "enable the app/coordinator to know what hard constraints
it's working in, then limit the number of agents or order of operations to not violate the
hardware resources."

Why this exists as a separate module: the fan-out sites in orchestrator.py picked a
concurrency number out of the air (`min(len(perspectives), 3)`) and never asked what the
inference engine could serve. The run that prompted the requirement had three perspective
lenses plus the coordinator's own matrix call against one Ollama, two of them died on
`Read timed out (read timeout=300.0)`, and nothing in the system had ever counted them.

Two rules this module encodes:

1. **Capacity is declared, not measured.** `agent_runtime` runs in a container with no GPU
   attached, so NVML sees nothing here and a probe returns None — which reads identically
   to "0 bytes free". `inference/node_health.py` already resolves this: `LOVELACE_VRAM_MB`
   / `TURING_VRAM_MB` from the environment win, measurement is only a fallback. Read it
   through the monitor, never re-implement it.

2. **Concurrency against one resident model is not parallelism.** Ollama serves one
   loaded model at a time per host unless it is configured otherwise; two workers asking
   for the same model queue behind each other while both hold a 300-second client
   timeout. So workers that share a (host, model) pair get a slot count of 1 — running
   them "in parallel" is what turned a slow run into a timed-out one.

Kept stdlib-only like plan_rules.py and failure_ladder.py, so it is testable on a host
without ollama: the node monitor is reached lazily inside `node_capacity()` and every
pure function takes its inputs as arguments.
"""
from __future__ import annotations
import os

# Headroom: weights are not the whole bill. KV cache, the compute context and whatever
# else is resident (voice lane, embeddings on Turing) all want a slice, and WDDM keeps a
# fraction for the desktop. 0.75 leaves ~8 GB unallocated on a 32 GB card.
VRAM_HEADROOM = 0.75

# Hard ceiling regardless of what the arithmetic allows. Two 32 GB cards could "fit" six
# 11b models and still be unusable, because the limit that bites first is queueing, not
# memory.
CEILING = int(os.getenv("MEMEX_MAX_CONCURRENT_WORKERS", "3"))

# Used when nothing is declared and nothing measured: one worker at a time. The safe
# direction is serial — a serial run is slow, an over-fanned run fails.
UNKNOWN_CAPACITY_SLOTS = 1


def _env_int(name: str) -> int | None:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return None
    try:
        value = int(float(raw))
    except ValueError:
        return None
    return value if value > 0 else None


def param_count_b(model_name: str) -> float | None:
    """Parameter count in billions from the tag: 'qwen3:14b' → 14.0, '…:32b-q4_K_M' → 32.

    Returns None when the name carries no size, which the caller must treat as
    unknown rather than as zero — a zero here would mean "infinite slots".
    """
    import re
    match = re.search(r"(\d+(?:\.\d+)?)\s*b\b", (model_name or "").lower())
    if not match:
        return None
    try:
        return float(match.group(1))
    except ValueError:
        return None


def estimate_model_vram_mb(model_name: str) -> int | None:
    """Rough resident cost of one copy of `model_name`, in MB.

    0.7 GB per billion parameters is q4_K_M, which is what these tags are; +2 GB for the
    KV cache and context. An estimate, so it is only ever used to answer "how many fit",
    never "is this one safe" — the caller says which it is.
    """
    params = param_count_b(model_name)
    if params is None:
        return None
    return int(params * 700 + 2048)


def slots_from_vram(node_vram_mb: int | None, model_vram_mb: int | None) -> int:
    """How many copies of one model fit on a node, given its declared capacity."""
    if not node_vram_mb or not model_vram_mb:
        return UNKNOWN_CAPACITY_SLOTS
    usable = int(node_vram_mb * VRAM_HEADROOM)
    return max(1, usable // model_vram_mb)


def node_capacity(model_name: str = "", host: str = "") -> dict:
    """Declared capacity for the node that would serve `model_name`.

    Goes through the node monitor so the configured-then-measured precedence in
    node_health stays in one place. Never raises: when the monitor is unavailable this
    reports `source="unavailable"` and one slot, because the run still has to be able to
    start.
    """
    out = {"host": host or "", "name": "", "vram_mb": None, "source": "unavailable",
           "model_vram_mb": estimate_model_vram_mb(model_name), "slots": UNKNOWN_CAPACITY_SLOTS}
    if not model_name and not host:
        return out
    try:
        from inference.node_health import get_node_monitor
        monitor = get_node_monitor()
        target = host or (
            monitor.get_hosts_with_model(model_name)[0]
            if model_name and monitor.get_hosts_with_model(model_name) else "")
        status = monitor.nodes.get(target) if target else None
        if status is None:
            return out
        out.update({"host": status.host, "name": status.name,
                    "vram_mb": status.vram_mb, "source": status.vram_source})
        out["slots"] = slots_from_vram(status.vram_mb, out["model_vram_mb"])
    except Exception as exc:  # monitor unreachable, requests missing, model unknown
        out["error"] = str(exc)[:160]
    return out


def plan_worker_concurrency(requests: list[tuple[str, str]], *,
                            ceiling: int = CEILING) -> tuple[int, dict]:
    """How many of these workers may run at once, and why.

    `requests` is a list of `(model_name, host)` — one per planned worker. Returns
    `(slots, reason)`.

    The grouping is the whole point: N workers on one (host, model) pair queue behind each
    other no matter what the pool size says, so the pool gets 1 and the caller is told the
    reason. Distinct pairs are genuinely separable work and get min(distinct, memory
    slots, ceiling).
    """
    if not requests:
        return ceiling, {"why": "no workers planned"}
    pairs: dict[tuple[str, str], int] = {}
    for model, host in requests:
        pairs[(model or "?", host or "?")] = pairs.get((model or "?", host or "?"), 0) + 1
    distinct = len(pairs)
    if distinct == 1:
        (model, host), count = next(iter(pairs.items()))
        cap = node_capacity(model, host)
        return 1, {
            "why": "same_model",
            "model": model, "host": host, "workers": count,
            "node_vram_mb": cap.get("vram_mb"), "vram_source": cap.get("source"),
            "note": (f"all {count} workers want {model} on {host}; one Ollama serves one "
                     f"resident model, so they queue — a wider pool only adds timeouts"),
        }
    per_node = min(node_capacity(m, h)["slots"] for (m, h) in pairs)
    slots = max(1, min(distinct, per_node, ceiling))
    return slots, {"why": "distinct_models", "distinct_pairs": distinct,
                   "per_node_slots": per_node, "ceiling": ceiling}


def capacity_brief(requests: list[tuple[str, str]]) -> str:
    """One paragraph for the coordinator's own prompt: the budget it must plan inside.

    Empty string when there is nothing to say, so a caller can append it unconditionally.
    The text is deliberately concrete — "you have 2 slots" changes what a plan looks
    like, "respect hardware limits" does not.
    """
    if not requests:
        return ""
    slots, reason = plan_worker_concurrency(requests)
    models = sorted({m for m, _ in requests if m})
    hosts = sorted({h for _, h in requests if h})
    lines = [
        f"[HARDWARE BUDGET — plan inside this, do not exceed it]",
        f"- Concurrent workers available: {slots}",
        f"- Model(s) in play: {', '.join(models) or 'unknown'} on {', '.join(hosts) or 'unknown'}",
    ]
    if reason.get("why") == "same_model":
        lines.append(
            f"- Every worker would load the same model on the same host, so they queue: "
            f"{reason.get('workers')} workers ≈ {reason.get('workers') or 1} sequential runs, "
            f"not a parallel batch. Prefer fewer, larger steps."
        )
    vram = reason.get("node_vram_mb")
    lines.append(
        f"- Node capacity: {vram / 1024:.0f} GB" if vram else
        "- Node capacity: not declared (LOVELACE_VRAM_MB unset in this container), so the "
        "runtime is assuming one worker at a time. Declare it to unlock more."
    )
    lines.append(
        "- Order of operations matters more than count: a step that waits on the GPU is a "
        "step that can time out, and a timeout costs the whole call's wall clock."
    )
    return "\n".join(lines) + "\n\n"
