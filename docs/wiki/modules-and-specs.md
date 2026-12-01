# Modules and spec files

Every agent and team in Memex, the built-ins included, is a YAML file. Built-ins ship in **modules**; your edits are **overlays** stored in your Memex data folder.

## Modules

A module is a folder under `modules/` with a `module.yaml`:

```yaml
id: gauntlet
version: 1.0.0
name: Gauntlet
requires_modules: [core>=1]
provides:
  agent_specs: [specs/agents/*.yaml]
  team_specs:  [specs/teams/*.yaml]
```

Memex ships `core` (the Code and Plan teams and the core roles), `collective` and `gauntlet`. Module folders are read-only at runtime. Full rules: `docs/specs/MODULES.md`.

## Refs and overlays

A spec is named `<module>:<id>`, for example `core:coder` or `gauntlet:gauntlet`. When you edit a built-in, Memex saves `user:<id>` with `extends: <module>:<id>` and only the fields you changed. Project-level overlays (`project:<id>`) live in the project's `.memex/specs/` folder. Lists in an overlay replace the base list rather than appending to it.

## An agent

```yaml
spec: agent/1
id: coder
version: 1.0.0
name: Coder
kind: worker                  # worker | coordinator | critic | verifier | expert
role: coder
guidance:
  contract:
    owns: "the change and its tests"
    done_means: "the tests pass and the diff does only what was asked"
    returns: "the return block"
    never: ["push without approval"]
  notes: ""
model: {routing_slot: code}
tools: {allow: [read_file, edit_file, run_command]}
```

## A team

```yaml
spec: team/1
id: code
version: 1.0.0
name: Code
requires_modules: [core>=1]
members:
  - {id: lead, agent_ref: core:coordinator}
  - {id: coder, agent_ref: core:coder, count: auto}
edges:
  - {from: lead, to: coder, kind: delegates_to}
loop: {kind: single}
max_parallel: 3
judge: user
```

Members can also set `peer_policy`, `runtime` (`memex`, `claude-code`, `codex`) and `harness` caps; teams can carry a `workflow:` (see [Workflows](workflows.md)).

The complete format, with every field and validation rule, is `docs/specs/AGENT_TEAM_SPEC.md`.

## Checking a spec

- `memex specs validate <file>` checks one file.
- The runtime rejects unknown keys everywhere, so a typo is an error naming the field, never a silently ignored setting.
- Built-in specs are generated from the runtime's constants by `runtime/tools/gen_builtin_specs.py`; don't edit the YAML in `modules/` by hand. Regenerate with `python -I runtime/tools/gen_builtin_specs.py`, and `--check` fails when they drift.
- `npm run docs:check` warns when a spec doc is older than the code it describes.
