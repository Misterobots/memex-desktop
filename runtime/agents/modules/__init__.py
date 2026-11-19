"""Minimal module system (A0.5). See docs/specs/MODULES.md."""
from .manifest import ManifestError, ModuleManifest, Requirement, load_manifest, parse_manifest
from .registry import MissingRequirement, ModuleRegistry, ModuleStatus

__all__ = ["ManifestError", "ModuleManifest", "Requirement", "load_manifest", "parse_manifest",
           "MissingRequirement", "ModuleRegistry", "ModuleStatus"]
