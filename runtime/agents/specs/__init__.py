"""Agent and team specs (task A1). Format: docs/specs/AGENT_TEAM_SPEC.md."""
from .registry import ResolvedMember, ResolvedTeam, SpecError, SpecRegistry, ValidationContext, merge
from .schema import EXPERT_TOOLS, AgentSpec, TeamSpec

__all__ = ["AgentSpec", "TeamSpec", "EXPERT_TOOLS", "SpecRegistry", "SpecError", "ValidationContext",
           "ResolvedTeam", "ResolvedMember", "merge"]
