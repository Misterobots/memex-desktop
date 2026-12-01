"""
role_model_resolver.py â Team Builder integration for church.py

Helper functions to resolve which model to use for a given role, considering:
1. User's team builder configuration (highest priority)
2. Environment variables (CODER_MODEL, DEVOPS_MODEL, etc.)
3. Default fallbacks (ARCHITECT_MODEL â PRIMARY_MODEL)

Usage in church.py:
    from role_model_resolver import get_model_for_role
    
    # Get model for a specific intent/role
    model = get_model_for_role(uid="user123", role="coder", default=ARCHITECT_MODEL)
"""

import os
import re
from dataclasses import dataclass
from types import MappingProxyType
from typing import Mapping, Optional
from urllib.parse import urlsplit, urlunsplit

from logger_setup import setup_logger
from config import (
    ARCHITECT_MODEL, CODER_MODEL, DEVOPS_MODEL, RESEARCHER_MODEL,
    ANALYST_MODEL, VERIFIER_MODEL, COORDINATOR_MODEL
)
from config import SWARM_ARCHITECT_MODEL

logger = setup_logger("role_model_resolver")

# Map role names to config variables (fallback when team builder has no config)
_ROLE_ENV_MAP = {
    "coordinator": COORDINATOR_MODEL,
    "architect": ARCHITECT_MODEL,
    "coder": CODER_MODEL,
    "devops": DEVOPS_MODEL,
    "researcher": RESEARCHER_MODEL,
    "analyst": ANALYST_MODEL,
    "verifier": VERIFIER_MODEL,
}

_SWARM_ROLE_ENV_MAP = {
    **_ROLE_ENV_MAP,
    # The swarm architect is a planning role.  Keep it separate from the
    # code-solver ARCHITECT_MODEL used by ordinary code requests.
    "architect": SWARM_ARCHITECT_MODEL,
}

_ROLE_ALIASES = {
    "technical": "researcher",
    "ethical": "researcher",
    "economic": "analyst",
    "scientific": "researcher",
    "regulatory": "researcher",
    "end_user": "analyst",
    "historical": "researcher",
    "policy": "researcher",
    "environmental": "researcher",
    "social": "researcher",
}


def canonical_role(role: str) -> str:
    role_lower = (role or "").lower()
    return _ROLE_ALIASES.get(role_lower, role_lower)


def _provider_for_model(model: str, uid: Optional[str]) -> str:
    """Resolve provider ownership from the same registry/selection used by chat."""
    try:
        from providers.model_client import provider_of
        return provider_of(model, str(uid or "")) or "ollama"
    except Exception as exc:
        logger.warning("Could not resolve provider for selected model %s: %s", model, exc)
        # Store/registry failure is not evidence that a selected API model is
        # local. Carry an unresolved provider to the adapter boundary, which
        # fails closed instead of sending the id to an Ollama host.
        return "unresolved"


# Roles a coordination run may bind a model to. Kept as a constant because the
# single-model path must bind *every* one of them: a role left out of the map
# falls through to _SWARM_ROLE_ENV_MAP in for_role() and reloads the fan-out
# under a model the user never selected.
_SWARM_ROLES = (
    "coordinator", "architect", "coder", "devops",
    "researcher", "analyst", "verifier",
)

# How a snapshot's role map was produced. SINGLE binds every role to the model
# the user picked; TEAM_BUILDER keeps the per-role assignments.
SNAPSHOT_SOURCE_SINGLE = "single"
SNAPSHOT_SOURCE_TEAM_BUILDER = "team_builder"
# The desktop harness resolved its own routing table and sent a concrete
# model per role. It outranks both sources above: it is the only one where the
# user assigned each role deliberately, in the app that owns routing.
SNAPSHOT_SOURCE_DESKTOP = "desktop"

_SNAPSHOT_SOURCES = (
    SNAPSHOT_SOURCE_SINGLE,
    SNAPSHOT_SOURCE_TEAM_BUILDER,
    SNAPSHOT_SOURCE_DESKTOP,
)


@dataclass(frozen=True)
class RoleModelBinding:
    """The model identity assigned to one role for one coordination run."""

    requested_model: str
    actual_model: str
    provider: str = "ollama"
    fallback: bool = False
    engine_id: Optional[str] = None
    engine_kind: Optional[str] = None
    base_url: Optional[str] = None
    gpu_uuid: Optional[str] = None

    def to_dict(self) -> dict[str, object]:
        value = {
            "requested_model": self.requested_model,
            "actual_model": self.actual_model,
            "provider": self.provider,
            "fallback": self.fallback,
        }
        if self.engine_id:
            value["engine_id"] = self.engine_id
        if self.engine_kind:
            value["engine_kind"] = self.engine_kind
        if self.base_url:
            value["base_url"] = self.base_url
        if self.gpu_uuid:
            value["gpu_uuid"] = self.gpu_uuid
        return value


@dataclass(frozen=True)
class RoleModelSnapshot:
    """Immutable owner-scoped role map captured once at run start.

    ``source`` records *why* the map looks the way it does, and is part of the
    checkpoint contract: a restored map must have been built under the same
    source and selected model as the run asking for it, or the user's per-run
    choice is silently overridden by the previous run's file.
    """

    owner_id: Optional[str]
    models: Mapping[str, RoleModelBinding]
    context_profile: Optional[str] = None
    source: str = SNAPSHOT_SOURCE_TEAM_BUILDER
    selected_model: Optional[str] = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "models", MappingProxyType(dict(self.models)))

    def for_role(self, role: str, default: Optional[str] = None) -> RoleModelBinding:
        role_lower = canonical_role(role)
        binding = self.models.get(role_lower)
        if binding:
            return binding
        model = default or _SWARM_ROLE_ENV_MAP.get(role_lower) or ARCHITECT_MODEL
        return RoleModelBinding(model, model)

    def with_actual_model(
        self,
        role: str,
        actual_model: str,
        provider: str = "ollama",
        fallback: bool = False,
    ) -> "RoleModelSnapshot":
        """Return a new snapshot after a provider reports its actual model."""
        role_lower = canonical_role(role)
        current = self.for_role(role_lower)
        updated = dict(self.models)
        updated[role_lower] = RoleModelBinding(
            requested_model=current.requested_model,
            actual_model=actual_model,
            provider=provider,
            fallback=fallback,
            engine_id=current.engine_id,
            engine_kind=current.engine_kind,
            base_url=current.base_url,
            gpu_uuid=current.gpu_uuid,
        )
        return RoleModelSnapshot(
            self.owner_id, updated, self.context_profile,
            source=self.source, selected_model=self.selected_model,
        )

    def to_dict(self) -> dict[str, object]:
        return {
            "owner_id": self.owner_id,
            "models": {role: binding.to_dict() for role, binding in self.models.items()},
            "context_profile": self.context_profile,
            "source": self.source,
            "selected_model": self.selected_model,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, object]) -> "RoleModelSnapshot":
        models = {}
        for role, raw in (payload.get("models") or {}).items():
            if not isinstance(raw, dict) or not raw.get("requested_model"):
                continue
            requested = str(raw["requested_model"])
            provider = str(raw.get("provider") or "ollama")
            # Older coordination checkpoints wrote the default Ollama label even
            # for provider-owned ids. Re-resolve those bindings from the owner's
            # saved provider selection so a resumed run cannot replay the bad route.
            if provider == "ollama" and not raw.get("engine_kind"):
                provider = _provider_for_model(requested, payload.get("owner_id"))
            models[canonical_role(str(role))] = RoleModelBinding(
                requested_model=requested,
                actual_model=str(raw.get("actual_model") or requested),
                provider=provider,
                fallback=bool(raw.get("fallback", False)),
                engine_id=str(raw["engine_id"]) if raw.get("engine_id") else None,
                engine_kind=str(raw["engine_kind"]) if raw.get("engine_kind") else None,
                base_url=str(raw["base_url"]) if raw.get("base_url") else None,
                gpu_uuid=str(raw["gpu_uuid"]) if raw.get("gpu_uuid") else None,
            )
        source = str(payload.get("source") or SNAPSHOT_SOURCE_TEAM_BUILDER)
        selected = payload.get("selected_model")
        return cls(
            payload.get("owner_id"), models, payload.get("context_profile"),
            source=source if source in _SNAPSHOT_SOURCES else SNAPSHOT_SOURCE_TEAM_BUILDER,
            selected_model=str(selected) if selected else None,
        )


def get_model_for_role(
    uid: Optional[str],
    role: str,
    default: Optional[str] = None
) -> str:
    """
    Resolve which model to use for a given role and user.
    
    Resolution order:
    1. User's team builder configuration (if uid provided and config exists)
    2. Environment variable for that role (e.g., CODER_MODEL)
    3. Provided default parameter
    4. ARCHITECT_MODEL (ultimate fallback)
    
    Args:
        uid: User identifier (from X-authentik-uid header), None for anonymous
        role: Role name (coordinator, coder, devops, etc.)
        default: Fallback model if no configuration found
    
    Returns:
        Model name to use
    """
    role_lower = role.lower()
    
    # Step 1: Check team builder configuration
    if uid:
        try:
            from team_builder import get_model_for_role as get_team_model
            team_model = get_team_model(uid, role_lower, default=None)
            if team_model:
                logger.debug(f"[RoleResolver] User {uid} role={role_lower} â team config: {team_model}")
                return team_model
        except Exception as e:
            logger.debug(f"[RoleResolver] Failed to load team config for {uid}: {e}")
    
    # Step 2: Check environment variable for role
    env_model = _ROLE_ENV_MAP.get(role_lower)
    if env_model:
        logger.debug(f"[RoleResolver] role={role_lower} â env var: {env_model}")
        return env_model
    
    # Step 3: Use provided default
    if default:
        logger.debug(f"[RoleResolver] role={role_lower} â provided default: {default}")
        return default
    
    # Step 4: Ultimate fallback
    logger.debug(f"[RoleResolver] role={role_lower} â ultimate fallback: {ARCHITECT_MODEL}")
    return ARCHITECT_MODEL


def _normalise_desktop_role_models(
    role_models: Optional[Mapping[str, str]],
    uid: Optional[str] = None,
) -> dict[str, RoleModelBinding]:
    """Normalise a caller-supplied role->model map into bindings.

    Role names go through the same alias table the swarm uses, so a harness
    sending "technical" lands on "researcher". Anything that is not a swarm
    role, and any empty model id, is dropped rather than guessed at: an empty
    result means the map carried nothing usable, and the run keeps whatever
    the other sources resolved.
    """
    bound: dict[str, RoleModelBinding] = {}
    if not isinstance(role_models, dict):
        return bound
    for raw_role, raw_model in role_models.items():
        role = canonical_role(str(raw_role))
        model = str(raw_model or "").strip()
        if role not in _SWARM_ROLES or not model:
            continue
        bound[role] = RoleModelBinding(model, model, provider=_provider_for_model(model, uid))
    return bound


def _normalise_desktop_role_routes(
    role_routes: Optional[Mapping[str, object]],
) -> dict[str, RoleModelBinding]:
    """Validate explicit per-role Ollama lanes; never turn a bad assignment into fallback.

    Endpoints come from the desktop's saved engine table. The runtime accepts only
    HTTP(S) Ollama endpoints here; the current Collective provider cannot speak the
    llama.cpp/OpenAI-compatible protocol through this path.
    """
    bound: dict[str, RoleModelBinding] = {}
    if role_routes is None:
        return bound
    if not isinstance(role_routes, dict):
        raise ValueError("role_routes must be an object keyed by runtime role")
    for raw_role, raw_route in role_routes.items():
        role = canonical_role(str(raw_role))
        if role not in _SWARM_ROLES:
            raise ValueError(f"role_routes contains unsupported role {raw_role!r}")
        if not isinstance(raw_route, dict):
            raise ValueError(f"role_routes.{raw_role} must be an object")
        model = str(raw_route.get("model") or "").strip()
        engine_id = str(raw_route.get("engine_id") or "").strip()
        engine_kind = str(raw_route.get("engine_kind") or "").strip()
        base_url = str(raw_route.get("base_url") or "").strip().rstrip("/")
        runtime_url_declared = "runtime_base_url" in raw_route
        runtime_base_url = str(raw_route.get("runtime_base_url") or "").strip().rstrip("/")
        gpu_uuid_declared = "gpu_uuid" in raw_route
        gpu_uuid = str(raw_route.get("gpu_uuid") or "").strip()
        if not model:
            raise ValueError(f"role_routes.{raw_role}.model is empty")
        if not engine_id:
            raise ValueError(f"role_routes.{raw_role}.engine_id is empty")
        if gpu_uuid_declared and not gpu_uuid:
            raise ValueError(f"role_routes.{raw_role}.gpu_uuid is empty")
        if gpu_uuid and not re.fullmatch(r"GPU-[0-9a-f-]{20,}", gpu_uuid, flags=re.IGNORECASE):
            raise ValueError(f"role_routes.{raw_role}.gpu_uuid must be a stable NVIDIA GPU UUID")
        if gpu_uuid and not runtime_url_declared:
            raise ValueError(f"role_routes.{raw_role}.runtime_base_url is required for a GPU-pinned lane")
        if engine_kind != "ollama":
            raise ValueError(f"role_routes.{raw_role} uses unsupported engine kind {engine_kind!r}; Collective routes currently require Ollama")
        def normalize_origin(value: str, field: str):
            try:
                parsed_url = urlsplit(value)
                if (parsed_url.scheme not in ("http", "https") or not parsed_url.hostname
                        or parsed_url.username or parsed_url.password or parsed_url.query or parsed_url.fragment
                        or parsed_url.path not in ("", "/")):
                    raise ValueError
                _ = parsed_url.port  # Reject malformed ports before route selection.
                return parsed_url, urlunsplit((parsed_url.scheme, parsed_url.netloc, "", "", "")).rstrip("/")
            except ValueError:
                raise ValueError(f"role_routes.{raw_role}.{field} must be a plain HTTP(S) Ollama origin without credentials or path")

        desktop_parsed, desktop_url = normalize_origin(base_url, "base_url")
        if runtime_url_declared and not runtime_base_url:
            raise ValueError(f"role_routes.{raw_role}.runtime_base_url is empty")
        if runtime_url_declared:
            _runtime_parsed, normalized_url = normalize_origin(runtime_base_url, "runtime_base_url")
        else:
            loopback = desktop_parsed.hostname.lower() in {"localhost", "127.0.0.1", "::1"}
            if loopback and desktop_parsed.port != 11434:
                raise ValueError(
                    f"role_routes.{raw_role}.runtime_base_url is required for a non-default loopback engine; "
                    "the desktop loopback address is not reachable from the runtime container"
                )
            if loopback:
                # The default desktop Ollama is often exposed to Windows at ::1:11434,
                # while the harness runs in a container and reaches that same daemon
                # through its own configured service name (OLLAMA_HOST).
                from utils.gpu_queue import OLLAMA_HOST
                _runtime_parsed, normalized_url = normalize_origin(OLLAMA_HOST, "runtime OLLAMA_HOST")
            else:
                normalized_url = desktop_url
        from ollama_policy import require as _require_local_ollama
        # The machine is decided by the desktop's address for the engine. A declared runtime address is the
        # same engine seen from the harness (a container name for a Memex-managed lane), not another box.
        _require_local_ollama(desktop_url, f"role_routes.{raw_role} (engine {engine_id!r})")
        if not runtime_url_declared:
            _require_local_ollama(normalized_url, f"role_routes.{raw_role} (engine {engine_id!r})")
        bound[role] = RoleModelBinding(
            model, model, engine_id=engine_id, engine_kind=engine_kind,
            base_url=normalized_url, gpu_uuid=gpu_uuid or None,
        )
    return bound


def snapshot_role_models(
    uid: Optional[str],
    context_profile: Optional[str] = None,
    selected_model: Optional[str] = None,
    team_builder_roles: bool = False,
    role_models: Optional[Mapping[str, str]] = None,
    role_routes: Optional[Mapping[str, object]] = None,
) -> RoleModelSnapshot:
    """Resolve all swarm roles once for a coordination run.

    Two sources decide the base map; a third overrides roles inside it:

    * **single** (the default) â every role binds to ``selected_model``, so the
      run loads one model. This is what keeps a Collective from fanning out into
      coordinator/researcher/analyst/verifier and evicting other users' resident
      models to do it.
    * **team_builder** â Team Builder values win over defaults. When no Team
      Builder value exists, the swarm architect keeps its dedicated
      SWARM_ARCHITECT_MODEL default while all other roles retain their existing
      config defaults.

    * **desktop** - the request carried an explicit role->model map, so every
      role it names binds to that model and the snapshot records this as its
      source. A role the map omits keeps whatever single or team_builder
      resolved for it, so a partial map is a targeted override, not a hole.

    With no ``selected_model`` there is nothing to bind, so the run falls back to
    team-builder resolution rather than inventing a model â ``church.py`` passes
    ``None`` for UI tier labels like ``Home-AI-Swarm`` that are not Ollama ids.
    """
    desktop = _normalise_desktop_role_models(role_models, uid)
    desktop.update(_normalise_desktop_role_routes(role_routes))
    if not team_builder_roles and selected_model:
        binding = RoleModelBinding(
            selected_model, selected_model,
            provider=_provider_for_model(selected_model, uid),
        )
        models = {role: binding for role in _SWARM_ROLES}
        models.update(desktop)
        return RoleModelSnapshot(
            uid, models, context_profile,
            source=SNAPSHOT_SOURCE_DESKTOP if desktop else SNAPSHOT_SOURCE_SINGLE,
            selected_model=selected_model,
        )

    models: dict[str, RoleModelBinding] = {}
    for role in _SWARM_ROLES:
        default = _SWARM_ROLE_ENV_MAP.get(role)
        requested = get_model_for_role(uid, role, default=default)
        models[role] = RoleModelBinding(
            requested, requested, provider=_provider_for_model(requested, uid),
        )
    models.update(desktop)
    return RoleModelSnapshot(
        uid, models, context_profile,
        source=SNAPSHOT_SOURCE_DESKTOP if desktop else SNAPSHOT_SOURCE_TEAM_BUILDER,
        selected_model=selected_model,
    )
