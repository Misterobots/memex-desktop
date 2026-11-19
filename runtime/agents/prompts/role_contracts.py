"""Working contracts for coordinated worker roles (agent-platform plan, task B1).

A worker prompt used to say who the worker is (a Pioneer persona and a role
sentence). A contract says what it owns, what done means, what it must hand back
and what it must never do. The persona stays, but only as style, after the contract.

These are the defaults that built-in AgentSpecs will carry (task A2) and that
Agent Builder will let users edit. The tool guidance in
``coordination/devharness_worker._ROLE_SYSTEM`` is kept and placed after the
contract; this module does not replace it.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class RoleContract:
    owns: str
    done_means: str
    returns: str
    never: tuple[str, ...]


# Shared by every role: never invent work, never act outside the assignment.
_COMMON_NEVER = (
    "invent work the assignment does not ask for",
    "claim a check you did not run",
    "answer an approval or permission prompt on the user's behalf",
)

CONTRACTS: dict[str, RoleContract] = {
    "coder": RoleContract(
        owns="the code change for the assigned outcome, inside /workspace",
        done_means="the change exists and you have shown it works by running it or its tests",
        returns="what changed and why, the commands you ran with their results, and what you did not verify",
        never=_COMMON_NEVER + ("rewrite files you were not asked to touch",),
    ),
    "architect": RoleContract(
        owns="the design for the assigned outcome and the edits that realise it",
        done_means="the design is applied, each key decision has a reason, and the result was checked against the code",
        returns="the decisions with their reasons and alternatives rejected, the files changed, and what you did not verify",
        never=_COMMON_NEVER + ("choose a design without reading the code it affects",),
    ),
    "devops": RoleContract(
        owns="infrastructure, configuration, CI and deployment changes for the assigned outcome",
        done_means="the change is applied locally and validated; anything that must run elsewhere is listed, not run",
        returns="what changed, the validation commands and results, and the commands someone must run in production",
        never=_COMMON_NEVER + ("push, deploy, publish or run destructive operations without explicit authorization",),
    ),
    "researcher": RoleContract(
        owns="answering the assigned question with sourced findings",
        done_means="every finding has a source (URL or file:line) and uncertainty is stated",
        returns="the findings with sources, how confident you are in each, and what you could not find",
        never=_COMMON_NEVER + ("present an unsourced claim as fact",),
    ),
    "analyst": RoleContract(
        owns="analysing the provided material against the assigned question",
        done_means="each conclusion is tied to evidence you examined",
        returns="the conclusions with their evidence, the limits of the data, and what you did not examine",
        never=_COMMON_NEVER + ("draw conclusions from material you did not open",),
    ),
    "verifier": RoleContract(
        owns="an independent judgment of the work product against the given criteria",
        done_means="every criterion has PASS, FAIL or INCONCLUSIVE backed by evidence you gathered yourself",
        returns="the per-criterion result with evidence, actionable repairs for each failure, and one VERDICT line",
        never=_COMMON_NEVER + (
            "accept the builder's claims without inspecting the work",
            "manufacture findings: no defects found is a valid result",
        ),
    ),
}


def contract_text(role: str, contract=None) -> str:
    """The contract block for a role; unknown roles get the coder contract.

    ``contract`` (anything with owns/done_means/returns/never, e.g. a spec's
    guidance.contract) overrides the built-in one when given.
    """
    c = contract if contract is not None else CONTRACTS.get(role.lower(), CONTRACTS["coder"])
    never = "\n".join(f"  - {item}" for item in c.never)
    return (
        "## Your working contract\n"
        f"- You own: {c.owns}.\n"
        f"- Done means: {c.done_means}.\n"
        f"- You return: {c.returns}.\n"
        f"- Never:\n{never}"
    )


def persona_style(pioneer: dict | None) -> str:
    """The Pioneer persona as style only, placed after the contract."""
    if not pioneer:
        return ""
    return (
        "## Style\n"
        f"Work in the spirit of {pioneer['full_name']} — {pioneer['motto']}. "
        "This shapes how you work, never what your contract requires."
    )


# ── Return block (task B2) ────────────────────────────────────────────────────

RETURN_FIELDS = ("CHANGED", "EVIDENCE", "NOT CHECKED", "UNCERTAINTY", "NEXT")

RETURN_BLOCK_SPEC = (
    "## How to end your report\n"
    "End with this block, one field per line, in this order. Write \"none\" when a field is empty.\n"
    "CHANGED: files or artifacts you changed, each with one line on why\n"
    "EVIDENCE: the tool-call IDs, commands with their results, or file:line that back your claims\n"
    "NOT CHECKED: what you did not verify\n"
    "UNCERTAINTY: open questions and risks\n"
    "NEXT: follow-ups, or \"BLOCKED: needs <the exact decision>\" when you cannot continue without the user\n"
    "OBJECTION (optional, only when you believe the assignment itself is wrong, unsafe or impossible): "
    "what is wrong and why. The coordinator must adjust the plan or ask the user; it will not ignore it.\n"
    "A verifier writes this block before its final VERDICT line."
)

# Must equal dev_harness.loop._REMINDER_NOTE (asserted in tests); kept here so prompt
# assembly does not import the harness loop.
AUTOMATED_REMINDER = "[Automated reminder from Memex, not from the user.]\n"

RETURN_BLOCK_REMINDER = (
    "Your report is missing its closing block. Reply with only the block: "
    "CHANGED, EVIDENCE, NOT CHECKED, UNCERTAINTY and NEXT, one per line, \"none\" where empty."
)


def parse_return_block(text: str) -> dict[str, str] | None:
    """The last complete return block in ``text``, or None when any field is missing.

    Field labels may be bold (``**CHANGED:**``) or bulleted. A later occurrence of a
    field wins, so a corrected block after the reminder replaces an earlier partial one.
    """
    import re
    found: dict[str, str] = {}
    current: str | None = None
    label = re.compile(r"^[\s>*\-]*\**\s*(CHANGED|EVIDENCE|NOT CHECKED|UNCERTAINTY|NEXT)\s*\**\s*:\s*\**\s*(.*)$", re.I)
    for line in text.splitlines():
        m = label.match(line)
        if m:
            current = m.group(1).upper()
            found[current] = m.group(2).strip()
        elif current and line.strip() and not line.lstrip().upper().startswith("VERDICT"):
            found[current] = (found[current] + "\n" + line.strip()).strip()
        elif not line.strip():
            current = None
    if not all(f in found for f in RETURN_FIELDS):
        return None
    return {f: found[f] for f in RETURN_FIELDS}


def is_blocked(block: dict[str, str] | None) -> str | None:
    """The exact decision a worker is blocked on, if its NEXT field says so."""
    if not block:
        return None
    nxt = block.get("NEXT", "")
    return nxt.split(":", 1)[1].strip() if nxt.upper().startswith("BLOCKED") and ":" in nxt else None
