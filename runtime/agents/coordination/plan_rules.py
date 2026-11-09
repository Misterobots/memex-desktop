"""
coordination/plan_rules.py — invariants a decomposition plan must satisfy no matter what
the model returned.

Deliberately free of ollama/phi imports so the rules can be unit-tested on a host that
has neither. `coordination/decomposer.py` imports `ollama` at module level and cannot be
imported there at all, which is why the contract lives here and the decomposer calls into
it rather than holding the logic inline.

The reason this module exists: the 2026-10-05 recording and the run after it both showed
Collective turning an analytical request into a software project — coder and devops
implementation steps for "analyze this data file for forecasting". Two causes were found
in the decomposer, both deterministic rather than model misbehaviour: an empty
implementation list was refilled with an invented architect task for *every* scope, and
the schema demanded "1-4 implementation tasks" unconditionally while defining
scope='external' as "no code changes". A mode that only holds when the model complies is
not a mode. These are the rules that hold when it does not.
"""
from __future__ import annotations
import re

CODEBASE = "codebase"
EXTERNAL = "external"
UNKNOWN = "unknown"

# Words that say "reason about this", not "build this". Matched as substrings because
# they appear inside longer phrasings ("re-forecast", "assessment").
ANALYSIS_MARKERS = (
    "analyz", "analys", "assess", "evaluat", "review", "forecast", "summar",
    "compare", "comparison", "explain", "interpret", "report on", "what does",
    "how does", "predict", "outlook", "implications",
)

# Words that say a software artifact is intended. Kept to verb+object pairs that would
# be odd in a pure analysis request.
BUILD_VERBS = (
    "build", "create", "make", "develop", "implement", "write", "code",
    "refactor", "debug", "deploy", "ship", "scaffold",
)
BUILD_ARTIFACTS = (
    "app", "application", "website", "web app", "web application", "script",
    "function", "class", "api", "bot", "tool", "game", "program", "widget",
    "component", "endpoint", "microservice", "plugin", "extension", "cli",
    "mobile app", "module", "library", "package", "codebase", "dashboard",
)

# Roles that only belong to a run that is actually producing software.
BUILD_ROLES = frozenset({"coder", "devops", "architect"})
ANALYSIS_ROLES = frozenset({"researcher", "analyst", "verifier"})


def reads_as_analysis(text: str) -> bool:
    lowered = (text or "").lower()
    return any(marker in lowered for marker in ANALYSIS_MARKERS)


def reads_as_build(text: str) -> bool:
    lowered = (text or "").lower()
    has_verb = any(verb in lowered for verb in BUILD_VERBS)
    has_artifact = any(artifact in lowered for artifact in BUILD_ARTIFACTS)
    return has_verb and has_artifact


def enforce_scope_contract(plan: dict, user_input: str, *, has_repo: bool = False) -> list[str]:
    """Correct a plan in place to satisfy the scope contract. Returns what it changed.

    The returned adjustments are meant to be surfaced, not swallowed: a silent
    correction is how the mode drifts back into a build project without anyone
    noticing, which is the failure this is here to prevent.
    """
    adjustments: list[str] = []
    scope = plan.get("scope") or UNKNOWN

    # A build scope with no repo attached and the shape of an analysis request is a
    # mis-scope: the model reached for the implementation schema it was offered rather
    # than reading the ask. A repo changes that — a checked-out project really is a
    # codebase whatever the phrasing.
    if scope == CODEBASE and not has_repo and reads_as_analysis(user_input) and not reads_as_build(user_input):
        scope = EXTERNAL
        plan["scope"] = EXTERNAL
        adjustments.append(
            "scope 'codebase' → 'external': the request reads as analysis and no project "
            "is attached"
        )
        if plan.get("project_type") in ("new", "existing"):
            plan["project_type"] = "unknown"

    impl = plan.get("implementation_tasks") or []
    if scope != CODEBASE:
        dropped = [t for t in impl if (t or {}).get("role") in BUILD_ROLES]
        if dropped or impl:
            plan["implementation_tasks"] = []
            adjustments.append(
                f"cleared {len(impl)} implementation task(s) "
                f"({', '.join(sorted({(t or {}).get('role', '?') for t in impl}))}) "
                f"because scope is '{scope}', not '{CODEBASE}'"
            )
    elif not impl:
        plan["implementation_tasks"] = [{"role": "architect", "task": user_input}]
        adjustments.append("supplied the architect step a codebase run is missing")

    if scope != CODEBASE and not (plan.get("research_tasks") or []):
        plan["research_tasks"] = [{"role": "researcher", "task": user_input}]
        adjustments.append("supplied a default research task")

    return adjustments


# ---------------------------------------------------------------------------
# The deliverable contract — decided once, before Phase 0
# ---------------------------------------------------------------------------

ANSWER = "answer"
ARTIFACT = "artifact"

# The run's declared mode, resolved once from what the client actually asked for.
COLLECTIVE = "collective"
RESEARCH = "research"
PLAN = "plan"
CODE = "code"
GAUNTLET = "gauntlet"
CHAT = "chat"


def resolve_mode(*, swarm: bool = False, research: bool = False, dev: bool = False,
                 ultraplan: bool = False, gauntlet: bool = False, debate: bool = False,
                 design: bool = False, workshop: bool = False, think: bool = False) -> str:
    """Name the mode the client asked for, from the flags it sent.

    The desktop sends `model: "swarm"` plus a flag pair per mode (`types/memex.ts`
    MODE_FLAGS), and that table's own comment says the pair is the unit: "Either flag
    on its own yields a build loop or a single librarian pass, neither of which is a
    Collective." The runtime dissolved the pair back into independent booleans and never
    rebuilt the identity, so the orchestrator had to guess the mode from prompt wording.
    This resolves it instead.

    Order matters: a debate is a Collective continuation over findings that already
    exist, so it is Collective whatever flags rode along with it, and the swarm pair
    outranks everything. `dev` is last: it selects tools and the Code experience, not a
    mode, so any explicit mode flag beats it.
    """
    if debate:
        return COLLECTIVE
    if swarm and research:
        return COLLECTIVE
    if swarm and ultraplan:
        return PLAN
    if swarm and gauntlet:
        return GAUNTLET
    if gauntlet:
        return GAUNTLET
    if swarm:
        # Legacy single-flag swarm: orchestrating, with no research intent stated.
        return COLLECTIVE
    if research:
        return RESEARCH
    if ultraplan:
        return PLAN
    if design:
        return "design"
    if workshop:
        return "workshop"
    if think:
        return "think"
    # `dev` is not a mode: it is the Code experience (tools on, a project open). It names
    # the run only when nothing more specific was asked for, so a caller that always sets
    # it (the task path) cannot override an explicit mode.
    if dev:
        return CODE
    return CHAT


# Modes whose deliverable is settled by the mode itself, not by how the prompt is
# worded. Only modes with a ruling behind them appear here; anything else falls through
# to the text heuristics and is labelled a guess, rather than being assigned silently.
_MODE_DELIVERABLE = {
    COLLECTIVE: (ANSWER, "Collective is perspective research, not a software-project generator"),
    RESEARCH: (ANSWER, "research returns an analysis"),
    PLAN: (ANSWER, "a plan is an answer, not a build"),
    CODE: (ARTIFACT, "Code mode asks for an implementation"),
    GAUNTLET: (ARTIFACT, "Gauntlet holds an implementation to a quality bar"),
    CHAT: (ANSWER, "a plain conversation turn"),
}


def parse_explicit_perspectives(user_input: str) -> list[dict[str, str]]:
    """Read explicitly numbered/lettered perspective requests without inventing lenses.

    Accepts one lens per line in forms such as ``Perspective A: ownership clarity``.
    The parser intentionally ignores unstructured mentions of perspectives.
    """
    pattern = re.compile(
        r"^\s*perspective\s+([A-Z0-9]+)\s*[:—-]\s*(.+?)\s*$",
        re.IGNORECASE | re.MULTILINE,
    )
    perspectives = []
    seen = set()
    for match in pattern.finditer(user_input or ""):
        key = match.group(1).upper()
        description = match.group(2).strip().rstrip(".;")
        if not description or key in seen:
            continue
        seen.add(key)
        perspectives.append({
            "role": "researcher",
            "perspective_label": f"Perspective {key} — {description}",
            "task": user_input,
            "lens_description": description,
        })
    # Also accept a conventional numbered/bulleted list when the prompt explicitly
    # introduces it as the requested perspective/lens list. This avoids relying on
    # one exact punctuation style while avoiding accidental capture of ordinary steps.
    if not perspectives:
        lines = (user_input or "").splitlines()
        list_item = re.compile(r"^\s*(?:[-*•]|(?:\d+|[A-Z])[.)])\s+(.+?)\s*$")
        for index, line in enumerate(lines):
            if not re.search(r"\b(?:perspectives?|lenses|angles)\b", line, re.I):
                continue
            list_index = index + 1
            while list_index < len(lines) and not lines[list_index].strip():
                list_index += 1
            while list_index < len(lines):
                match = list_item.match(lines[list_index])
                if not match:
                    break
                description = match.group(1).strip().rstrip(".;")
                if description:
                    number = len(perspectives) + 1
                    perspectives.append({
                        "role": "researcher",
                        "perspective_label": f"Perspective {number} — {description}",
                        "task": user_input,
                        "lens_description": description,
                    })
                list_index += 1
            if perspectives:
                break
    # Also accept an explicitly introduced, inline enumerated list such as
    # "run exactly two perspectives: (1) Operations, focused on ownership; (2) QA,
    # focused on test evidence." This is a common composer form and must not fall
    # through to model-selected default lenses merely because the list shares a line.
    if not perspectives:
        inline_intro = re.search(
            r"\b(?:perspectives?|lenses|angles)\b[^:\n]*:\s*",
            user_input or "",
            re.IGNORECASE,
        )
        if inline_intro:
            tail = (user_input or "")[inline_intro.end():]
            tail = re.split(r"\b(?:question|prompt|task)\s*:", tail, maxsplit=1, flags=re.IGNORECASE)[0]
            item_pattern = re.compile(
                r"\(\s*(\d+|[A-Z])\s*\)\s*(.*?)(?=;\s*\(\s*(?:\d+|[A-Z])\s*\)|$)",
                re.IGNORECASE | re.DOTALL,
            )
            for index, match in enumerate(item_pattern.finditer(tail), start=1):
                item = re.sub(r"\s+", " ", match.group(2)).strip().rstrip(".;")
                if not item:
                    continue
                if "," in item:
                    label, description = item.split(",", 1)
                    label, description = label.strip(), description.strip()
                else:
                    label, description = item, item
                perspectives.append({
                    "role": "researcher",
                    "perspective_label": label or f"Perspective {index}",
                    "task": user_input,
                    "lens_description": description or label,
                })
    return perspectives


def decide_deliverable(user_input: str, *, scope: str = UNKNOWN, has_repo: bool = False,
                       research_mode: bool = False, plan_mode: bool = False,
                       debate_mode: bool = False, run_mode: str = "",
                       gauntlet_contract: bool = False) -> tuple[str, str]:
    """What this run promises to produce: an answer, or a software artifact.

    Returns `(deliverable, reason)`. The reason names **where the decision came from** —
    a declared mode, or an inference from the prompt's wording — because those are not
    equally trustworthy, and a ledger row that blurs them has already misled once.

    The declared mode wins. The text heuristics below exist only for the case where no
    mode was stated, and they say so when used.

    Why one decision rather than a guard at each phase: the 2026-10-05 mode fix corrected
    the *plan*, and the phases kept their build actions — declaring a project root,
    scaffolding on a missing-structure verdict, injecting "[PROJECT ROOT — NOT
    NEGOTIABLE]" into worker prompts, closing with a file count. Each is right for a build
    and wrong for a forecast, and a rule repeated at five call sites is a rule that gets
    forgotten at the sixth.
    """
    if run_mode == GAUNTLET and plan_mode and not gauntlet_contract:
        return ANSWER, "declared Gauntlet plan-only continuation: answer without creating an artifact"
    if run_mode in _MODE_DELIVERABLE:
        value, why = _MODE_DELIVERABLE[run_mode]
        return value, f"declared mode {run_mode!r}: {why}"

    # --- No declared mode: infer, and label it as inference. ---
    if debate_mode:
        return ANSWER, "inferred: a debate argues over findings that already exist"
    if research_mode or plan_mode:
        if reads_as_build(user_input):
            return ARTIFACT, "inferred: research/plan mode but the prompt asks for an artifact"
        return ANSWER, "inferred: research/plan mode with no build signal"
    if reads_as_build(user_input):
        return ARTIFACT, "inferred: the prompt asks for a software artifact"
    if has_repo and scope == CODEBASE and reads_as_analysis(user_input):
        return ANSWER, "inferred: a project is attached but the ask reads as analysis of it"
    if has_repo and scope == CODEBASE:
        return ARTIFACT, "inferred: a repository is attached and the ask is scoped to it"
    return ANSWER, "inferred: no declared mode and no build signal in the prompt"


def should_prompt_project_routing(*, scope: str, deliverable: str, dev_mode: bool,
                                  research_mode: bool, skip_project_gate: bool,
                                  plan_mode: bool, debate_mode: bool,
                                  selected_host_project: bool) -> bool:
    """Ask where to work only when no project folder is already selected."""
    should_gate = (
        scope == CODEBASE
        or (scope == UNKNOWN and not dev_mode and not research_mode)
    )
    return (
        should_gate
        and deliverable != ANSWER
        and not skip_project_gate
        and not plan_mode
        and not debate_mode
        and not selected_host_project
    )

