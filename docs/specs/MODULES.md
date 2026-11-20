# Memex modules (A0.5)

> Last validated against code: `49ff3ea5` (2026-11-20)

*Status: implemented (minimal). Code: `runtime/agents/modules/{manifest,registry}.py`. Tests: `runtime/tests/test_modules_*.py`. Plan: [AGENT_PLATFORM_EXECUTION_PLAN.md](../AGENT_PLATFORM_EXECUTION_PLAN.md) §4 A0.5, decision S1.*

Memex is a **core** install plus **modules**. A module is a folder that contributes agent specs, team specs, skills and experts. The core discovers modules; it never hard-codes what they contain. This is the smallest system that lets specs ship with the feature that owns them (see [AGENT_TEAM_SPEC.md](AGENT_TEAM_SPEC.md)). A future installer extends it; it should not need to replace it.

## Layout

```
modules/
  core/
    module.yaml
    specs/agents/*.yaml      # A2
    specs/teams/*.yaml       # A2
  collective/module.yaml
  gauntlet/module.yaml
```

The in-repo `modules/` folder is always a module root. Extra roots (for example where a future installer unpacks modules) are listed in `MEMEX_MODULE_PATH`, separated by the OS path separator (`;` on Windows). Roots are searched in order; if two roots hold the same module id, the first wins and the second is reported as an error.

## `module.yaml`

```yaml
id: gauntlet                 # required; lowercase, [a-z][a-z0-9_-]*, must equal the folder name
version: 1.0.0               # required; MAJOR.MINOR.PATCH
name: Gauntlet               # required; display name
description: ...             # optional
requires_core: ">=1"         # optional; also accepts "core>=1"
requires_modules: [core>=1]  # optional; "<id>" or "<id>>=<version>"
enabled_by_default: true     # optional, default true
provides:                    # optional; every list holds globs relative to the module root
  agent_specs: [specs/agents/*.yaml]
  team_specs:  [specs/teams/*.yaml]
  skills:      []
  experts:     []
```

Validation rules (enforced by `parse_manifest`):
- **Unknown keys are rejected**, at the top level and inside `provides`. A typo never silently drops a contribution.
- Every problem is reported in one pass, each with a path (`provides.skills[0]: must stay inside the module folder`). Nothing is repaired.
- `provides` paths must stay inside the module (no absolute paths, no `..`).
- A module cannot require itself.
- An invalid manifest is **rejected whole**: the module is absent from the registry, and the error is kept in `ModuleRegistry.errors` for the UI to show.

Only `>=` version constraints exist. That is deliberate: add `<` or ranges when a real module needs them.

## Enabled state

- Stored per user at `MEMEX_DATA_DIR/modules/state.json`: `{"format": "memex-modules-state/1", "enabled": {"gauntlet": false}}`. Written atomically.
- **Module folders are read-only.** Memex never writes into them, the same rule `memory_system.py` follows for the agents folder. Overlays, lessons and work items also live under `MEMEX_DATA_DIR`.
- A module with no entry uses its `enabled_by_default`.
- `core` is always enabled; disabling it raises.
- If the state file is unreadable, defaults are used and a warning is logged.
- `MEMEX_DATA_DIR` unset → the registry raises instead of guessing a location.

## Requirements

`ModuleRegistry.status(id)` returns `enabled`, `usable` and `missing`. A requirement is unmet when the module is **not installed**, **disabled**, or its **version is too old**. Each unmet requirement names the module, e.g. `deepseek requires module gauntlet>=2 (version 1.0.0 is too old)`.

A module with an unmet requirement contributes nothing (`provides()` skips it), but stays listed so the UI can explain why. Disabling a module that others need is allowed; the dependents then report it.

`ModuleRegistry.check(requirements, owner)` is the same check for any owner. The spec registry (A1) uses it for a TeamSpec's `requires_modules`, so a team that needs a disabled module says `team:gauntlet requires module gauntlet (disabled)`.

## API

```python
from modules import ModuleRegistry
reg = ModuleRegistry()                 # in-repo modules + MEMEX_MODULE_PATH, state in MEMEX_DATA_DIR
reg.statuses()                         # [ModuleStatus(manifest, enabled, missing)]
reg.disable("gauntlet"); reg.enable("gauntlet")
reg.provides("team_specs")             # {"core": [Path, ...], "collective": [...]}
reg.errors                             # [ManifestError(source, issues)]
```

## Adding a module (e.g. a DeepSeek harness)

1. Make a folder whose name is the module id: `deepseek-harness/`.
2. Add `module.yaml` with `requires_modules: [core>=1]` and the `provides` globs.
3. Put specs where the globs point. Agent refs from this module are `deepseek-harness:<spec_id>` (see AGENT_TEAM_SPEC.md §2).
4. Drop the folder into a module root: during development, the repo's `modules/`; later, the installer's folder listed in `MEMEX_MODULE_PATH`.
5. It appears on the next `refresh()`. The user turns it off and on; the choice lives in `MEMEX_DATA_DIR`, never in the folder.

A module contributes data only. A team member can run on Claude Code or Codex (`runtime:` in the TeamSpec), but that always goes through the hardened harness approved in [EXTERNAL_HARNESS_GUARDRAILS.md](EXTERNAL_HARNESS_GUARDRAILS.md); a module cannot add another harness or bypass it.

## Not in scope yet

- Download, signature checks, update or uninstall (the installer).
- Python code inside a module. Modules contribute data (YAML specs, skills) only. Code plug-ins would need the H0 guardrails.
- An IPC/UI surface for enable/disable. Nothing outside `runtime/agents/modules/` calls `enable()`/`disable()` yet; the UI only explains a missing or disabled module (for example the bundle import preview, `src/components/views/BundleImport.tsx`).

## Packaging

electron-builder copies `runtime/agents` to `resources/harness/agents` and `modules/` to `resources/modules` (`extraResources` in `package.json`). `default_module_roots()` takes the folder three levels above `modules/registry.py`, which is the repo root in development and `resources/` when installed, so both find `modules/`. Checked in the 0.1.214 package.
