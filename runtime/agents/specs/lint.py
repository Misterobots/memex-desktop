"""Guidance lint (plan K3). Run by tests/test_guidance_lint.py, so `pytest` fails when guidance is incomplete.

Checks:
- every built-in role contract (prompts/role_contracts.py) has owns, done_means, returns and at least one never;
- every agent spec that carries a contract (module specs and, when given, user overlays) has all four filled in;
- the composed worker prompt for each built-in role includes the return-block spec with every field;
- every expert has a domain and a charter.
"""
from __future__ import annotations

FIELDS = ("owns", "done_means", "returns", "never")


def contract_issues(where: str, contract) -> list[str]:
    issues = []
    for f in FIELDS:
        value = getattr(contract, f, None)
        if f == "never":
            if not value or not all(str(v).strip() for v in value):
                issues.append(f"{where}: contract.never is empty or has a blank entry")
        elif not str(value or "").strip():
            issues.append(f"{where}: contract.{f} is empty")
    return issues


def lint(reg=None) -> list[str]:
    from coordination.devharness_worker import _ROLE_SYSTEM, compose_worker_system
    from prompts.role_contracts import CONTRACTS, RETURN_BLOCK_SPEC, RETURN_FIELDS
    issues: list[str] = []
    for role, c in CONTRACTS.items():
        issues += contract_issues(f"built-in role {role}", c)
    for role in _ROLE_SYSTEM:
        if role not in CONTRACTS:
            issues.append(f"built-in role {role} has no contract (it would silently get the coder's)")
        prompt = compose_worker_system(role, _ROLE_SYSTEM[role], None)
        if RETURN_BLOCK_SPEC not in prompt:
            issues.append(f"built-in role {role}: the worker prompt lacks the return-block spec")
        missing = [f for f in RETURN_FIELDS if f"{f}:" not in prompt]
        if missing:
            issues.append(f"built-in role {role}: the worker prompt doesn't name return fields {missing}")
    if reg is not None:
        for ref in reg.agent_refs():
            try:
                spec = reg.agent(ref)
            except Exception:
                continue  # load errors are the registry's job (validate_all); this lint checks guidance
            if spec.guidance.contract is not None:
                issues += contract_issues(ref, spec.guidance.contract)
            elif spec.kind in ("worker", "verifier", "critic") and not spec.extends:
                issues.append(f"{ref}: a {spec.kind} without a guidance contract")
            if spec.kind == "expert":
                e = spec.expert
                if e is None or not e.charter.strip():
                    issues.append(f"{ref}: an expert needs a charter")
                if e is None or not e.domain.strip():
                    issues.append(f"{ref}: an expert needs a domain")
    return issues
