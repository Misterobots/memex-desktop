# Memex modular harness alignment

## Decision

Memex should follow the same architectural separation demonstrated by DeepSeek Harness: ship and own the agent harness runtime, while model providers, local inference engines, tools, memory backends, and optional capabilities attach through explicit contracts. This is an architecture target, not a claim that the current Memex implementation is already pluginized.

A bundled harness executable is not itself an inference engine. DeepSeek's Python `runtime-bin` packages the `dsh` CLI/runtime and its Node dependency tree; provider adapters separately connect that runtime to remote APIs or local inference endpoints. Memex already packages its Python agent runtime, but its current local inference lanes are separate Ollama processes managed in Docker. Docker is one engine deployment option, not a core harness requirement.

## Current source assessment

- **Harness runtime:** Python agents and the DevHarness are bundled under `runtime/agents`; Electron supervises this runtime and owns desktop lifecycle. This is an appropriate core responsibility.
- **Providers:** adapters exist under `runtime/agents/providers`. `dev_harness/base.py` already defines a `Provider` protocol and neutral `ProviderResult`; however, `main.py::_build_dev_providers` still selects providers with hardcoded branches. `providers/registry.py` indexes model IDs, but does not load adapter modules or factories as extensions.
- **Local engines:** Electron `engine-registry.ts`, `gpu-lanes.ts`, and Ollama loading IPC handle engine discovery and GPU-pinned process/container lifecycle. These are engine integrations and belong behind a local-engine manager contract, separate from the agent/provider contract.
- **Tools:** DevHarness's built-in definitions live in `dev_harness/tool_defs.py`; user-configured external MCP servers are already an extension point. Core owns tool authorization, approval, execution lifecycle, and event normalization; providers receive canonical tool schemas and translate wire formats.
- **Skills:** `skill_registry.py` / `skill_loader.py` load workflow instructions. Keep skills as data-driven guidance, not privileged runtime plugins.
- **Memory:** the bundled memory implementation and optional configured services are integrated through specific routes/configuration, not yet a backend plugin contract.
- **Optional features:** feature routes and service wiring are concentrated in `runtime/agents/main.py`, and desktop feature management is spread through Electron IPC/UI. There is no general runtime plugin manifest, dependency resolver, capability permission declaration, lifecycle manager, or versioned plugin API. Thus Memex has modular files and selected extension mechanisms, but not the same across-the-board plugin composition model.

## Core versus extension boundary

**Keep in core:** process/session lifecycle; protocol and schema validation; identity and secret handling; workspace/sandbox boundary; permissions and approval; normalized run/event contracts; cancellation/deadlines; extension discovery and lifecycle; compatibility negotiation; crash isolation; auditing and diagnostics.

**Make extensions:** model-provider adapters; local inference engines and their download/process/GPU management; MCP and native tool packs; memory/search backends; optional web/search, vision, image generation, speech, and domain integrations. Skills remain non-executable instructions unless explicitly paired with a separately permissioned tool extension.

## Provider interface

The harness selects a provider from an explicit `{provider_id, model_id, endpoint_id?}` route. A provider adapter declares stable identity/version, model discovery and metadata where available, supported modalities/tool calling/context limits, credential requirements, and a request method. Requests use a provider-neutral conversation/content/tool schema. Responses use normalized text, reasoning (if exposed), tool calls, usage, finish reason, and structured failures. Streaming yields normalized deltas and exactly one terminal result; cancellation propagates to the adapter. Provider errors retain stable categories (auth, quota/payment, rate limit, context, unsupported capability, transport, server) and safe diagnostics. Never infer provider from publisher prefixes, silently route to Ollama, or substitute a different endpoint/model after an explicit selection.

The provider contract does not start or install a local inference engine. A separate **engine manager** contract discovers, installs/downloads, starts, monitors, loads/unloads, and stops local engines; it reports engine capabilities and model residency. A provider adapter may target a managed engine instance or a user-supplied compatible endpoint. Engine-specific operations stay out of the agent loop.

## Plugin contract and lifecycle

Use a versioned manifest declaring plugin id/version/API compatibility, entry point, contributed interfaces, required capabilities/permissions, configuration schema, dependencies, and optional resource footprint. Discovery and validation must be deterministic. Disabled plugins perform no imports, subprocess starts, network calls, or background work. Loading is explicit/lazy; failures isolate to the extension and surface actionable diagnostics. Uninstall/disable must clean owned processes/resources without touching user data or unrelated services. Secrets are references resolved by core, never embedded in manifests or logs. Updates must be pinned/verified and reversible. Keep the first-party built-ins on the same interfaces as third-party extensions to prevent a privileged parallel path.

## Whole-architecture alignment: concurrent workstreams and acceptance ledger

These are coordinated foundations, not a provider-first queue in which the other areas wait. The provider and route work is the current trigger, while the architecture work below remains in the same active alignment scope. Split work by clear file/module ownership where parallel implementation is practical; integrate at shared contracts and do not call any track complete because another track shipped.

| Workstream | Boundary and current gap | Acceptance evidence |
|---|---|---|
| Provider contract and routing | Evolve `dev_harness/base.py` into the canonical request/stream/error/capability contract; replace hardcoded provider construction; carry explicit provider, model, and engine identity from picker through every chat mode. | Existing API providers use the same seam; local routes do not derive from profile-global `OLLAMA_HOST`; duplicate model IDs on different endpoints remain distinct; unsupported or unavailable explicit routes fail with actionable errors and never silently switch. |
| Local engine lifecycle | Put discovery, download, launch, health, load/unload, residency, GPU assignment, and owned-process cleanup behind engine adapters. Keep Docker-backed Ollama as an optional adapter and evaluate native bundled llama.cpp (or another engine) separately. | API-only install works with zero local engines; local engine installation is optional; chosen model reaches the selected engine/GPU; engine crash is isolated; Memex stops only resources it started; no Docker requirement for the native path. |
| Agent core and optional agent capabilities | Extract the stable run/session loop, lifecycle, permissions, approvals, events, cancellation, and recovery contracts from feature-specific orchestration in `main.py`. Preserve Code, Collective/Pioneers, MarsRL, verifier and recovery semantics as independently selectable capabilities. | Core supports one ordinary prompt without optional modules; each capability can register through a versioned interface; disable/failure does not silently change mode behavior; recovery and approval ownership stay core-owned and auditable. |
| Tools and actions | Consolidate built-in tools, external MCP and future tool packs behind one schema, registry, permission/approval and lifecycle contract. | All tool calls have identity, provenance, approval decision, start/result and terminal state; extension tools cannot bypass scope or approval; MCP remains optional. |
| Memory, storage and session state | Define store interfaces for conversations, run journals/checkpoints, preferences, knowledge/memory and artifacts. Keep schema migrations, ownership, backup/restore and data retention in core; make alternate memory/search backends adapters. | Backend changes preserve existing user data; migrations are versioned/reversible; session resume/recovery works across provider and extension failures; disabling a backend cannot delete data. |
| Security and extension trust | Establish manifest permissions, secret references, least-privilege process/network/filesystem capabilities, signature/hash verification, version compatibility, isolation and uninstall cleanup. | No extension starts work before explicit enablement; secrets never appear in manifests, events or logs; denied permissions are enforced at core boundaries; tampered/incompatible extension is rejected; removal leaves user data intact. |
| Event protocol, telemetry and diagnosis | Standardize a versioned event envelope across UI, runtime, providers, agents and plugins; maintain local traces by default and optional exporters such as Langfuse. | Correlation survives nested agents/providers/tools; each call has one terminal event; content redaction policy is tested; disabled exporter creates no network or optional-dependency work; errors remain visible to user and logs. |
| Desktop shell and UX | Make Electron a host for settings, extension lifecycle, workspace, consent, stream rendering and runtime supervision; move feature-specific wiring behind typed IPC contracts and keep UI state independent of extension internals. | A module can be enabled/disabled and diagnosed without hand-edited config; native packaged app preserves streaming, accessibility, sizing and agent-panel behavior; a missing optional module does not break basic chat. |
| Packaging, updates and resource budgets | Ship pinned core/runtime; install compatible optional modules on demand; include supported native local engines/model acquisition as explicit optional bundles. Track cold start, idle/active RAM, disk, GPU and update size. | Clean API-only install launches without Docker or model files; local inference setup is guided and reversible; signatures/hashes and rollback work; disabled modules have bounded idle cost; resource budgets are measured per feature. |

### Dependency and sequencing rules

1. Define shared identity, provider/engine, event, permission and lifecycle contracts together before parallel migrations. Provider routing cannot be correct if identity is dropped by the composer; plugins cannot be safe if permission checks live inside individual modules.
2. Run provider/route, agent-capability, tools, memory, security, telemetry and desktop-surface audits as coordinated tracks. Record findings and concrete file ownership; do not defer an entire domain behind the first adapter implementation.
3. Migrate first-party functionality incrementally behind compatibility adapters. Keep current Code/Pioneers/MarsRL/recovery behaviors operational while their internals move; do not replace them with a generic plugin shell that loses capability.
4. Build a thin vertical slice that exercises one cloud provider and one local provider/engine through the same session, event, permission, UI, cancellation and recovery contracts. Expand to other modules only after that seam is proven in the installed app.
5. Package/installed acceptance and resource measurements are release gates for the relevant tracks, not implied by unit checks or code structure.

### Status

Architecture review and target boundaries are documented. No alignment implementation milestone is complete yet. The current code changes are still at the design/contract checkpoint; specifically the broad areas above are open, active workstreams, not postponed backlog items. Existing dirty work is unrelated and must be preserved. Record implementation, automated verification, packaged artifact identity/hash, and installed/live acceptance independently for each workstream.

## Reference

DeepSeek Harness's Python SDK documentation says its platform wheel packages the `dsh` CLI and its Node dependency tree, while its provider guide configures remote/catalog/custom API providers. Ollama provides a separate integration for local inference. This supports the harness/provider/engine separation above; it does not imply that DeepSeek's harness binary contains a local model inference engine.

## Execution packages for Memex Code and a local MoE coordinator

This plan is intended to be delegated in Memex Code. Do not send the entire architecture as one coding task to one local model. The coordinator keeps the contract and integration ownership; Pioneers receive narrow inventory, implementation, or adversarial-review assignments with explicit file ownership. Keep at most one code-writing Pioneer active at a time until the coordinator demonstrates safe integration and adequate memory headroom on the chosen inference engine. Read-only Pioneer audits can be sequenced before implementation; parallelism is optional and must not be simulated in prose.

### Work package cards

**A. Baseline and boundary inventory (read-only, before edits).** Owners: coordinator plus two Pioneers, with non-overlapping questions. Pioneer 1 maps provider/engine selection from model picker through Electron IPC, request schema, runtime dispatch and inference; Pioneer 2 maps agent modes, tool/approval, memory/session, security, events/telemetry, desktop IPC and packaging. Deliver a path-and-symbol map, existing contracts, coupling risks, and exact unresolved questions. No code changes.

**B. Shared contracts and threat/resource review.** Coordinator owns `runtime/agents/dev_harness/base.py`, route/event schemas and this architecture document. Assign separate reviewers to provider/engine identity and permission/extension trust. Deliver versioned provider, engine, extension-manifest, tool, memory and event contracts; compatibility plan; threat model; resource budget assumptions; migration/rollback plan. Stop for architecture reconciliation before workers edit common contracts.

**C. Provider and route vertical slice.** Coordinator owns integration files in `runtime/agents/main.py`; one worker owns `runtime/agents/providers/` adapter/factory migration; one worker owns Electron model selection/request route transport under `electron/` and `src/`. Preserve current user routing while making `{provider_id, engine_id, endpoint_id, model_id}` explicit. Deliver a route trace from composer to one selected cloud adapter and one selected local engine adapter; no fallback to profile-global Ollama. Include supported capabilities, cancellation and terminal failure.

**D. Engine lifecycle adapter.** Worker owns engine manager and engine-specific adapters in Electron/runtime, with coordinator integrating. Implement inspect/prepare/start/health/load/residency/stop and ownership semantics; keep Docker Ollama optional and evaluate a native bundled runtime as a distinct adapter. Do not start, stop, pull, or unload a user's engine during tests unless the test fixture owns an isolated disposable engine. Deliver API-only and local-engine installation paths, GPU allocation evidence, process cleanup and rollback behavior.

**E. Agent capabilities and tools.** Worker 1 maps/extracts optional agent capabilities from `main.py` behind lifecycle contracts; worker 2 maps built-in/MCP tools into a single permission-aware registry. Coordinator owns approval, recovery, Code/Pioneer/MarsRL compatibility. Deliver unchanged capability behavior through the new seam, and prove module failure does not bypass approvals or silently downgrade the requested mode.

**F. Memory and durable state.** Separate owner maps conversation store, run journal/checkpoint, preferences, memory/embedding, and artifact stores. Coordinator approves schema and migration changes. Deliver compatibility adapters, backup/restore and rollback; preserve EmbeddingGemma 2 vector identity and existing vectors. No automatic re-embedding or destructive migration.

**G. Security, extension lifecycle and observability.** One worker owns extension manifest/discovery/lifecycle and permission enforcement; another owns event envelope/correlation and optional trace exporters. Coordinator owns identity/secret boundaries and redaction policy. Deliver disabled-extension zero-work evidence, tamper/compatibility rejection, permission denial tests, local diagnostics with no exporter, and optional exporter failure isolation.

**H. Desktop integration, package and resource acceptance.** Worker owns module/extension settings and typed IPC surface; coordinator owns release evidence. Deliver packaged API-only clean install with no Docker/model dependency, opt-in local runtime path, update/rollback, settings/state preservation, packaged UI checks, and matched idle/active CPU/RAM/disk/GPU measurements. Installer and installed acceptance are separate gates.

**I. Independent challenge and integration closeout.** A Pioneer that did not implement the reviewed work receives the original acceptance criteria, diff, and evidence. It checks provider substitution, permission bypass, missing terminal events, model/engine identity loss, data migration, resource regression, and stale docs. Coordinator returns failures to their owning package and reruns only affected acceptance.

### Required Pioneer return format

For each task, the coordinator supplies: task ID; objective; in-scope and forbidden paths; dependencies; exact acceptance checks; expected artifacts; relevant context-document sections; resource/time bound; and explicit no-secret/no-user-data rule. Pioneer returns: summary; files changed; files inspected; decisions; commands/checks and results; evidence paths; open risks; and commit or working-tree state. Coordinator records actual Pioneer task/call IDs and lifecycle results when available. A failed, unavailable, or merely narrated task is not a successful delegation result. No child may edit coordinator-owned integration files or revert another owner's changes.

### Local MoE operating limits

Gemma 4 26B A4B's “4B active” describes per-token expert activation, not total model weight memory: Google's Gemma documentation estimates about 14.4 GB for 4-bit weights alone, before context/KV cache and runtime overhead. On a 16 GB GPU this leaves little headroom; two 16 GB GPUs do not become one 32 GB device unless the selected engine explicitly supports and is configured for sharding. Verify the exact quant, runtime, context, layer placement, and actual GPU memory before choosing worker concurrency. Keep coordinator context compact by loading the architecture contract plus only the assigned work-package card and relevant source map. Ask the model to summarize checkpoint decisions and file ownership between tasks. Do not have multiple local inference workers contend for the same lane by default; prefer sequential code tasks and bounded read-only Pioneer review.

## Paste-ready coordinator starter

`docs/architecture/MEMEX_MODULAR_HARNESS_COORDINATOR_STARTER.txt` is the operator handoff for starting this work in Memex Code with the local MoE model and Pioneers. It is a starter, not proof that the model can execute all packages in one run or that delegation is available in the installed build.
