# AgentSpec and TeamSpec (A0)

> Last validated against code: `49ff3ea5` (2026-11-20)

*Status: implemented. Settled 2026-11-19 (milestone M0; open points resolved in §9); the schema is `runtime/agents/specs/schema.py` and cross-spec checks are in `runtime/agents/specs/registry.py`. Plan: [AGENT_PLATFORM_EXECUTION_PLAN.md](../AGENT_PLATFORM_EXECUTION_PLAN.md) §4 A0. Module system: [MODULES.md](MODULES.md) (A0.5, implemented). Consumers: A1 (schema/loader), A2 (built-in specs), A3 (runtime), A4 (Agent Builder).*

Every agent and every team in Memex becomes a YAML spec. Built-in modes (Code, Collective, Gauntlet, Plan) are specs too, shipped by modules, and must reproduce today's behavior exactly until someone edits them.

---

## 1. Inventory: what exists today

Every field below maps to a spec field in §3–§4. Nothing is dropped.

| Source | What it holds today | Spec field |
|---|---|---|
| `src/lib/deck-format.ts` `AgentBuild` (`agent-build/1`) | `id`, `name`, `intent`, `seat` (one of the roster seats once deployed, C2), `persona`, `model{engine,model}`, `gear` (slot → item id; `belt` is a list), `catalog{format,forkCommit,upstreamDataVersion}`, `acquired` (item → skill/model provenance), `createdAt`, `updatedAt`, and unknown extra keys preserved | AgentSpec `id`, `name`, `intent`, `persona`, `model.pinned`, `skills` (from skill gear), `builder{gear,catalog,acquired,seat}`, `created_at/updated_at`. See §7 on extra keys. |
| `runtime/agents/team_builder.py` `VALID_ROLES` | `coordinator, architect, coder, devops, researcher, analyst, verifier`; `team_config.json` maps role → model | AgentSpec `role` (open string, these are the built-in values); per-role model → AgentSpec `model` (A3 shim) |
| `coordination/devharness_worker.py` `_ROLE_SYSTEM` (line 88) | System prompt per worker role: coder, architect, devops, researcher, analyst, verifier. Unknown role falls back to `coder` (line 515) | AgentSpec `guidance.notes` (today's text verbatim in A2; B1 contracts fill `guidance.contract`) |
| `devharness_worker.py` `_ROLE_ALLOWED_TOOLS` (line 60) | Tool allowlist per role (e.g. researcher: read/list/glob/grep/web_search/web_fetch/TodoWrite; verifier: read/list/glob/grep) | AgentSpec `tools.allow` |
| `coordination/pioneers.py` `WORKER_PIONEERS` + `claim_pioneer()` | 3 personas per role key (worker roles and Collective lenses: technical, ethical, economic, scientific, regulatory, end_user, historical, policy, environmental, social). `claim_pioneer` hands concurrent same-role workers different personas in pool order and wraps | AgentSpec `persona.pool` (ordered) + `persona.assign: claim` |
| `dev_harness/loop.py` `_MAX_PARALLEL_TASKS = 3` | Concurrent `Task` calls per turn, in call order | TeamSpec `max_parallel` (default 3) |
| `coordination/plan_rules.py` `resolve_mode()` | Flags → `collective`, `plan`, `gauntlet`, `research`, `code`, `chat` (+ `design`, `workshop`, `think`). `_MODE_DELIVERABLE` gives answer vs artifact | Mode name → TeamSpec id (A3). Deliverable → TeamSpec `deliverable` |
| `electron/routing-config.ts` | Open-ended slot table: `default`, `code`, `collective.coordinator`, `collective.critic`, `embedding`, …; `resolveRoute()` falls back to `default` and says so | AgentSpec `model.routing_slot`; validated against slot names passed in by the caller |
| `providers/coordination_client.py` `supports_provider()` | Any provider whose adapter is `chat_completions`, plus ollama/openrouter | `model.pinned.provider` is validated **through this function**, never a fixed list |
| `runtime/agents/ollama_policy.py` (`permitted`, `require`) | Non-local Ollama refused unless the engine sets `allowRemote: true` | A pinned Ollama model on a remote engine without `allowRemote` is rejected by calling `ollama_policy.permitted` |
| `coordination/orchestrator.py` (Gauntlet) | Critic must end with `VERDICT: PASS/FAIL/INCONCLUSIVE` (`_gauntlet_passed`); repair workers fix the critic's named gap | TeamSpec `loop.kind: gauntlet` params |
| `coordination/failure_ladder.py` `next_action(max_attempts=3)` | Collective lens retry ladder | `loop.params.max_attempts` (default 3) |

---

## 2. Specs belong to modules

Specs have no single home. They ship inside the module that provides them, declared in its `module.yaml` `provides` (see MODULES.md). The core discovers them.

- **Core ships core specs only:** base agents (`core:coordinator`, `core:coder`, `core:architect`, `core:devops`, `core:researcher`, `core:analyst`, `core:verifier`) and the teams `core:code` and `core:plan`. `collective:*` and `gauntlet:*` ship with their modules.
  - Plan stays in core because it uses only core roles and is reachable from the Code experience. If that turns out wrong, moving it is a spec move, not a code change.
- **Refs are namespaced:** `<module_id>:<spec_id>`, e.g. `core:coder`, `gauntlet:critic`. A spec file declares only its bare `id`; the registry prefixes the module id. Two modules may both define `critic` without colliding. Inside a module a bare ref (`coder`) means the same module; refs to other modules must be qualified.
- **Discovery:** the A1 spec registry reads `ModuleRegistry.provides("agent_specs" | "team_specs" | "experts")`, which lists only usable (enabled, requirements met) modules. A disabled module's specs vanish from Agent Builder. A team referencing them is listed as unusable with the missing module named (`team core:x requires module gauntlet (disabled)`), via `ModuleRegistry.check`.
- **Dependencies:** a TeamSpec that uses another module's agents declares `requires_modules: [core>=1, gauntlet>=1]`. Using a ref to a module not listed there is a validation error (so the dependency is visible, not discovered at run time).
- **Overlays, never edits:** Agent Builder never writes into a module folder (they are read-only). An edit is saved as an overlay spec with `extends: <module_id>:<spec_id>` in:
  - user storage: `MEMEX_DATA_DIR/specs/{agents,teams}/*.yaml`, namespace `user:`
  - project storage: `<project>/.memex/specs/{agents,teams}/*.yaml`, namespace `project:`

  Resolution order: module base → user overlay → project overlay (most specific wins). An overlay may also be standalone (no `extends:`) to create a new spec.

  **Merge rule:** mappings merge key by key; lists and scalars replace. `null` deletes an optional key. An overlay records `base_version` (the base's `version` when it was made). When the module updates the base past a **major** version, or the overlay no longer validates against the merged result, the overlay is **flagged** (shown in Agent Builder, still not applied silently) rather than dropped.
- **Deck store (A4 decision):** the deck store writes overlays as YAML into user storage above; the runtime does not read the deck directory. `agent-build/1` JSON files are migrated once into overlays (§7).

---

## 3. AgentSpec

```yaml
spec: agent/1                 # required; format marker, see §6
id: coder                     # required; [a-z][a-z0-9_-]*, unique within the module
version: 1.0.0                # required; the spec's own version (semver)
name: Coder                   # required
kind: worker                  # required; worker | coordinator | critic | verifier | expert
role: coder                   # required; free string; built-ins are VALID_ROLES + critic
extends: core:coder           # overlays only
base_version: 1.0.0           # overlays only; set by Agent Builder
intent: ""                    # from AgentBuild.intent
persona:
  pool:                       # ordered; claim_pioneer semantics
    - {name: Knuth, full_name: Donald Knuth, motto: "..."}
  assign: claim               # claim (distinct per concurrent worker, wraps) | first | none
guidance:
  contract:                   # B1 role working contract
    owns: ""                  # what this member is responsible for (string, as role_contracts.RoleContract)
    done_means: ""            # what counts as done
    returns: ""               # what the member hands back; the B2 return block format is fixed, not per spec
    never: []                 # forbidden behaviors (list)
  notes: ""                   # free prompt text; today's _ROLE_SYSTEM goes here
skills: []                    # skill ids attached to this agent only (not installed globally)
model:                        # exactly one of routing_slot / pinned; omitted = inherit team/default
  routing_slot: code
  # pinned: {engine: ollama-local, provider: ollama, model: qwen3.8:27b}
  fallback: routing           # routing (use resolveRoute fallback, and say so) | fail
permission_policy: inherit    # inherit | ask | read_only | auto_edits  (team value applies when inherit)
tools:
  allow: [read_file, edit_file]   # empty = none; omitted = role default
  deny: []                        # always wins over allow
memory:
  namespace: core:coder       # mempalace/lesson namespace; default = the full ref
context:
  graphify_scope: project     # none | project | <path glob>
  refocus: true               # E2: refocus questions after compaction, a correction or a flat reward
  refocus_at_tokens: null     # E2: also refocus past this many tokens (>= 1000); null = harness default
expert: {}                    # kind: expert only (§5)
builder: {}                   # Agent Builder-only data (§7); runtime ignores it
created_at: 2026-11-19T00:00:00Z   # optional
updated_at: 2026-11-19T00:00:00Z   # optional
```

Validation (A1 implements; every rule has a fixture):
- Unknown keys are rejected at every level, including `builder` sub-keys except `builder.extra` (§6).
- `kind: expert` requires `expert:`; any other kind forbids it.
- `kind: expert` may only allow read tools: `read_file, list_directory, glob, grep, kb_search, web_search, web_fetch` (web allowed per S7, must cite). `write_file`, `edit_file`, `run_command`, `git`, `Task` are rejected.
- `model.routing_slot` must be one of the slot names the caller passes in (from `routing-config.ts`). `model.pinned.provider` must pass `supports_provider()`. A pinned Ollama engine must pass `ollama_policy.permitted()`.
- `tools.allow` names must exist in the runtime tool catalog (passed in).
- `persona.pool` entries need `name`; `full_name` defaults to `name`, `motto` to `""`.

## 4. TeamSpec

```yaml
spec: team/1
id: code
version: 1.0.0
name: Code
extends: core:code            # overlays only
base_version: 1.0.0           # overlays only
requires_modules: [core>=1]
deliverable: artifact         # artifact | answer   (today's _MODE_DELIVERABLE)
members:
  - id: lead                  # member id, unique within the team
    agent_ref: core:coordinator
    overrides: {}             # AgentSpec fields, same merge rule as overlays; cannot change kind
    count: 1                  # how many instances; "auto" = coordinator decides (bounded by max_parallel)
    peer_policy: full         # J3: no-intervention | advise | full (how far it may act on other members' items)
    runtime: memex            # H1: memex | claude-code | codex (external runtimes run in the hardened harness)
    harness:                  # H1: caps for an external runtime only; defaults shown
      model: null             # optional provider model id
      max_turns: 30           # 1-200
      budget_usd: 2.0         # >0, <=100
      wall_clock_min: 30      # 1-240
edges:
  - {from: lead, to: worker, kind: delegates_to}   # delegates_to | reviewed_by | consults | observes | escalates_to
loop:
  kind: single                # single | collective | gauntlet | workflow
  params: {}
max_parallel: 3               # today's _MAX_PARALLEL_TASKS; expert consults never take a slot (G2)
culture: ""                   # free text injected as a team guidance layer
permission_policy: ask        # ask | read_only | auto_edits
review_boundary: step         # step | wave
judge: user                   # user | judge_agent   (never auto; S3)
workflow: null                # J1: required when loop.kind is workflow (§4.1)
```

Validation: unknown keys rejected; member ids unique; every edge endpoint is a member id; every `agent_ref` resolves; refs to other modules appear in `requires_modules`; exactly one member has kind `coordinator` unless `loop.kind: single` with one member; `judge: auto` rejected; `max_parallel` 1–8.

Loop params by kind:

| `loop.kind` | params | default |
|---|---|---|
| `single` | `delegation: allowed \| when_assigned \| off` | `when_assigned` (hivecode delegation rule) |
| `collective` | `lenses: auto \| [lens ids]`, `max_attempts`, `synthesis_cap` | `auto`, 3, B2 value |
| `gauntlet` | `quality_bar: from_request \| <text>`, `verdict_marker: VERDICT`, `max_repair_rounds` | `from_request`, `VERDICT`, `1` (today: one repair pass, then a recheck; a failed recheck ends the run as `needs_input`, `orchestrator.py` ~2720–2800) |
| `workflow` | none: the steps live in the team's `workflow:` section (§4.1) | — |

### 4.1 Workflows (J1)

A team with `loop.kind: workflow` runs as a state machine over work items (`runtime/agents/coordination/workflow.py`), driven during a run by `runtime/agents/coordination/workflow_driver.py`.

```yaml
loop: {kind: workflow}
workflow:
  start: build
  steps:
    - id: build
      member: builder         # a member id of this team
      title: ""               # optional work-item title
      max_visits: null        # 1-20; one more visit goes to needs_user, so loops always end
      on: {pass: critic, fail: critic}
    - id: critic
      member: critic
      on:
        pass: done
        fail: [{if: artifact, to: repair}, {to: needs_user}]   # branches tried in order; last has no `if`
```

- Outcomes are `pass`, `fail`, `handoff` and `blocked`. A missing `blocked` goes to `needs_user`; any other missing outcome is a validation error.
- Terminals are `done`, `failed` and `needs_user`; the run ends `completed`, `failed` or `needs_input` respectively.
- Branch flags come from the run's context: `artifact` is false for an answer-only run.
- Each step visit is one work item (origin `workflow`), claimed by a fresh worker for the step's member. The worker ends its reply with `OUTCOME: <outcome>`; with no such line, a finished worker counts as `pass` and an unfinished one as `fail`. A run stops after 24 steps whatever `max_visits` say.
- The orchestrator runs a team as a workflow when the run's mode team (including a user or project edit of it) has `loop.kind: workflow`, or when such a team is passed to `POST /v1/tasks` as `team`. Every other team keeps the normal pipeline; the shipped Gauntlet team declares its workflow but keeps `loop.kind: gauntlet`.
- Validation rejects unknown members, unreachable steps, unknown targets and loops with no exit (`validate()` in `workflow.py`).

## 5. Expert kind

`expert:` holds `domain` (string), `charter` (what the expert answers and refuses), `knowledge_sources[]` (`{kind: kb | path | url | web, ref}`), `max_consults_per_run` (default 10, S7), `cite_sources: true` (fixed true). Experts do no work, never take a `max_parallel` slot, and are reached by a `consults` edge.

---

## 6. Unknown keys, versioning, migration

- **Unknown keys are rejected**, everywhere. OpenRig tolerates them in some places and not others; Memex picks one rule. A typo (`tools.alow`) is an error with a path, not a silently ignored field.
- **Exception:** `builder.extra` is a free mapping where Agent Builder keeps keys a newer or hand-edited `agent-build` file carried (deck-format's "keep fields this build has never heard of" rule). The runtime never reads it.
- **Two versions:**
  - `spec: agent/1 | team/1` is the **format**. A loader only accepts formats it knows. A format bump ships a migration function `agent/1 → agent/2` in `runtime/agents/specs/` (A1), applied on load. Module files are migrated in memory only (read-only folders); user and project overlays are rewritten after a backup copy `*.yaml.bak`.
  - `version: X.Y.Z` is the **content** version of one spec. Overlays pin `base_version`; a major bump flags them (§2).

## 7. Migrating `AgentBuild` (agent-build/1)

| AgentBuild | AgentSpec |
|---|---|
| `id` | `id` (same safe-id rule, lowercased if needed; original kept in `builder.extra.original_id` when changed) |
| `name`, `intent` | same |
| `persona` (string) | `persona.pool: [{name: <persona>}]`, `assign: first` |
| `model{engine,model}` | `model.pinned{engine, model}`; provider looked up from the engine registry |
| `seat` | `builder.seat`; also proposes a team member binding on deploy (A4/C2) |
| `gear` | `builder.gear` verbatim; skill items also listed in `skills` |
| `catalog`, `acquired` | `builder.catalog`, `builder.acquired` verbatim |
| `createdAt`, `updatedAt` | `created_at`, `updated_at` |
| any other key | `builder.extra.<key>` |
| (implied) | `kind: worker`, `role` from seat if it maps to a role, else `coder`; `extends:` the matching `core:<role>` |

No field is lost; a migrated build round-trips back to `agent-build/1` for the existing UI until A4 lands.

---

## 8. Built-in modes as TeamSpecs

### 8.1 Field-by-field mapping

| Field | Code | Collective | Gauntlet | Plan |
|---|---|---|---|---|
| Today's trigger (`resolve_mode`) | `dev` only | `debate`, `swarm+research`, bare `swarm` | `gauntlet` (with or without `swarm`) | `swarm+ultraplan`, `ultraplan` |
| Spec id | `core:code` | `collective:collective` | `gauntlet:gauntlet` | `core:plan` |
| `deliverable` | artifact | answer | artifact | answer |
| `members` | coordinator (main hivecode agent) + workers by role, `count: auto` | coordinator + lens members (`count: auto`, lenses from `WORKER_PIONEERS` perspective keys) + critic | coordinator + build workers + critic | coordinator + researcher/analyst/architect (analysis roles) |
| `edges` | lead `delegates_to` workers | lead `delegates_to` lenses; lenses `reviewed_by` critic | lead `delegates_to` builders; builders `reviewed_by` critic; critic `escalates_to` lead | lead `delegates_to` analysts |
| `loop.kind` | single | collective | gauntlet | single |
| `max_parallel` | 3 (`_MAX_PARALLEL_TASKS`) | 3 | 3 | 3 |
| model slots | lead: `code`; workers: `code` (team_config role model wins via A3 shim) | lead: `collective.coordinator`; critic: `collective.critic`; lenses: `default` | lead/builders: `code`; critic: `collective.critic` | lead: `default` |
| worker prompts | `_ROLE_SYSTEM[role]` → `guidance.notes` | lens prompt from orchestrator | `_ROLE_SYSTEM` + `_gauntlet_critic_instructions` | `_ROLE_SYSTEM` analysis roles |
| tools | `_ROLE_ALLOWED_TOOLS[role]` | lenses: researcher set | builders: role set; critic: verifier set | analysis role sets |
| personas | `claim` from role pools | `claim` from lens pools | `claim` | `claim` |
| `review_boundary` | step | wave | wave | step |
| `judge` | user | user | user | user |
| `requires_modules` | core>=1 | core>=1, collective>=1 | core>=1, gauntlet>=1 | core>=1 |

`research`, `chat`, `design`, `workshop`, `think` stay non-team modes for now (no members to specify). A3 maps them to "no TeamSpec".

### 8.2 Example YAML

`modules/core/specs/agents/coder.yaml`
```yaml
spec: agent/1
id: coder
version: 1.0.0
name: Coder
kind: worker
role: coder
persona:
  assign: claim
  pool:
    - {name: Knuth, full_name: Donald Knuth}
    - {name: Lovelace, full_name: Ada Lovelace}
    - {name: Ritchie, full_name: Dennis Ritchie}
guidance:
  notes: >-
    You are a coder in a multi-agent swarm working on a codebase task in /workspace.
    Use read_file/glob/grep to understand the code before changing it. ...
model: {routing_slot: code, fallback: routing}
tools:
  allow: [read_file, write_file, edit_file, list_directory, glob, grep, run_command, git, TodoWrite, web_search, web_fetch, kb_search]
```

`modules/core/specs/teams/code.yaml`
```yaml
spec: team/1
id: code
version: 1.0.0
name: Code
requires_modules: [core>=1]
deliverable: artifact
members:
  - {id: lead, agent_ref: coordinator}
  - {id: coder, agent_ref: coder, count: auto}
  - {id: architect, agent_ref: architect, count: auto}
  - {id: devops, agent_ref: devops, count: auto}
  - {id: researcher, agent_ref: researcher, count: auto}
  - {id: verifier, agent_ref: verifier, count: auto}
edges:
  - {from: lead, to: coder, kind: delegates_to}
  - {from: lead, to: architect, kind: delegates_to}
  - {from: lead, to: devops, kind: delegates_to}
  - {from: lead, to: researcher, kind: delegates_to}
  - {from: lead, to: verifier, kind: delegates_to}
loop: {kind: single, params: {delegation: when_assigned}}
max_parallel: 3
permission_policy: ask
review_boundary: step
judge: user
```

`modules/core/specs/teams/plan.yaml`
```yaml
spec: team/1
id: plan
version: 1.0.0
name: Plan
requires_modules: [core>=1]
deliverable: answer
members:
  - {id: lead, agent_ref: coordinator, overrides: {model: {routing_slot: default}}}
  - {id: researcher, agent_ref: researcher, count: auto}
  - {id: analyst, agent_ref: analyst, count: auto}
  - {id: architect, agent_ref: architect, count: auto, overrides: {tools: {allow: [read_file, list_directory, glob, grep, kb_search, TodoWrite]}}}
edges:
  - {from: lead, to: researcher, kind: delegates_to}
  - {from: lead, to: analyst, kind: delegates_to}
  - {from: lead, to: architect, kind: delegates_to}
loop: {kind: single, params: {delegation: allowed}}
max_parallel: 3
permission_policy: read_only
review_boundary: step
judge: user
```

`modules/collective/specs/teams/collective.yaml`
```yaml
spec: team/1
id: collective
version: 1.0.0
name: Collective
requires_modules: [core>=1, collective>=1]
deliverable: answer
members:
  - {id: lead, agent_ref: core:coordinator, overrides: {model: {routing_slot: collective.coordinator}}}
  - {id: lens, agent_ref: lens, count: auto}          # collective:lens, persona pools per perspective
  - {id: critic, agent_ref: critic}                    # collective:critic
edges:
  - {from: lead, to: lens, kind: delegates_to}
  - {from: lens, to: critic, kind: reviewed_by}
loop:
  kind: collective
  params: {lenses: auto, max_attempts: 3}
max_parallel: 3
culture: Disagree on evidence, not on tone. Name the uncertainty.
permission_policy: read_only
review_boundary: wave
judge: user
```

`modules/gauntlet/specs/agents/critic.yaml`
```yaml
spec: agent/1
id: critic
version: 1.0.0
name: Gauntlet Critic
kind: critic
role: critic
persona:
  assign: claim
  pool:
    - {name: Hoare, full_name: Tony Hoare}
    - {name: Turing, full_name: Alan Turing}
    - {name: Liskov, full_name: Barbara Liskov}
guidance:
  notes: >-
    Check the work against the quality bar with fresh eyes. For each criterion report
    PASS, FAIL or INCONCLUSIVE with file and test evidence. End with exactly one
    standalone VERDICT line.
model: {routing_slot: collective.critic}
tools: {allow: [read_file, list_directory, glob, grep]}
```

`modules/gauntlet/specs/teams/gauntlet.yaml`
```yaml
spec: team/1
id: gauntlet
version: 1.0.0
name: Gauntlet
requires_modules: [core>=1, gauntlet>=1]
deliverable: artifact
members:
  - {id: lead, agent_ref: core:coordinator}
  - {id: builder, agent_ref: core:coder, count: auto}
  - {id: critic, agent_ref: critic}
edges:
  - {from: lead, to: builder, kind: delegates_to}
  - {from: builder, to: critic, kind: reviewed_by}
  - {from: critic, to: lead, kind: escalates_to}
loop:
  kind: gauntlet
  params: {quality_bar: from_request, verdict_marker: VERDICT, max_repair_rounds: 1}
max_parallel: 3
permission_policy: ask
review_boundary: wave
judge: user        # a PASS verdict makes a candidate, never acceptance (S3)
```

User overlay `MEMEX_DATA_DIR/specs/agents/strict-critic.yaml`
```yaml
spec: agent/1
id: strict-critic
version: 1.0.0
name: Strict Critic
extends: gauntlet:critic
base_version: 1.0.0
model:
  pinned: {engine: ollama-local, provider: ollama, model: qwen3.8:27b}
```

Expert `modules/core/specs/agents/sqlite-expert.yaml` (example; not shipped)
```yaml
spec: agent/1
id: sqlite-expert
version: 1.0.0
name: SQLite Expert
kind: expert
role: expert
guidance:
  notes: Answer questions about the runtime's SQLite stores. Cite file:line.
model: {routing_slot: default}
tools:
  allow: [read_file, list_directory, glob, grep, kb_search, web_search, web_fetch]
memory: {namespace: experts:sqlite}
context: {graphify_scope: runtime/agents/memex_db/**}
expert:
  domain: SQLite storage in the Memex runtime
  charter: Explain schema, queries and migrations in memex_db. Refuse to write code or change files.
  knowledge_sources:
    - {kind: path, ref: runtime/agents/memex_db}
    - {kind: web, ref: https://sqlite.org/docs.html}
  max_consults_per_run: 10
  cite_sources: true
```
A team reaches it with `- {from: lead, to: sqlite, kind: consults}`.

---

## 9. Settled points

1. **Plan lives in `core`.** It uses only core roles; moving it later is a spec move, not code.
2. **Overlay lists replace, not append.** Appending makes it impossible to remove a tool or persona in an overlay.
3. **`count: auto` bounded by `max_parallel`** represents today's coordinator-chosen worker set.
4. **Gauntlet `max_repair_rounds` defaults to 1**, matching `orchestrator.py` today.
5. **`guidance.contract` matches B1:** strings for `owns` / `done_means` / `returns`, a list for `never` (`runtime/agents/prompts/role_contracts.py`).
