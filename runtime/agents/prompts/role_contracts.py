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


def contract_text(role: str) -> str:
    """The contract block for a role; unknown roles get the coder contract."""
    c = CONTRACTS.get(role.lower(), CONTRACTS["coder"])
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
