# External Harness Guardrails (H0)

> Last validated against code: `49ff3ea5` (2026-11-20)

Status: **approved by the user on 2026-11-20** with the recommended option for every decision in §12. H1–H3 are built
against it (§13).
Plan reference: `docs/AGENT_PLATFORM_EXECUTION_PLAN.md` §4 WS-H.

## 1. What is being proposed

A Memex team member could be run by an external agent CLI instead of the Memex harness:

- **Claude Code:** `claude -p --output-format stream-json …`
- **Codex:** `codex exec --json …`

Each one runs as a process **inside the per-run Podman container**. Memex reads its JSON event stream and turns it into progress events (H1).

Both CLIs are full agents. They have their own shell tool, file tools, network access and permission system, and they read instructions from the repo they work in. This review asks one question: **what has to be true before Memex can hand one of them a workspace?**

Where this review names CLI flags or environment variables, it describes the CLIs as they are generally documented. **H2/H3 must pin a CLI version and check each flag against that version.** If a flag doesn't exist in that version, the control falls back to a Memex-side enforcement, as noted below.

## 2. What the code provides today

Each row was read in the working tree at `6a1706f1`, before H1–H3. It records the starting point; §13 is what was built.

| Area | What exists | Where | Gap for external harnesses |
|---|---|---|---|
| Engine access | Podman API reachable only through a mutual-TLS listener on `127.0.0.1`. Keys are generated on this machine and private keys are `0600`. | `electron/sandbox-pure.ts` `TLS_SCRIPT`, `ENGINE_SCRIPT`; `session_sandbox.py:117-149` | None. The harness never gets the client key. It runs *inside* a container and never talks to the engine. |
| Base image | Alpine 3.20 + bash, git, python3, nodejs/npm, curl. Runs as non-root user `dev`. | `sandbox-pure.ts` `CONTAINERFILE` | Contains neither `claude` nor `codex`. They need a separate pinned image layer (C1). |
| Container shape | `containers.run(image, user="dev", working_dir="/workspace", network=<podman>, command=tail -f /dev/null)` | `session_sandbox.py:379-391` | **No** `cap_drop`, `read_only` rootfs, `mem_limit`, `pids_limit`, `security_opt=no-new-privileges` or CPU limit. These were acceptable for Memex's own tools, which go through approval per call. They are not acceptable for an autonomous agent (C2). |
| Workspace mount | `ephemeral`/`local`: no mount at all. `host_dir`: the linked folder bind-mounted **rw** at `/workspace`. `live_repo`: the repo bind-mounted **rw**. | `session_sandbox.py:393-412` | An rw mount of the whole folder includes `.git/`, `.claude/`, `CLAUDE.md`, `AGENTS.md` and `.codex/`. The harness can rewrite the hooks and instructions that the *host's* agents will later read (§7). |
| Network | The app engine's `podman` network. That is a normal bridge with full outbound internet. | `sandbox-pure.ts` `SANDBOX_NETWORK`; `session_sandbox.py:226-235` | **No egress control exists.** Today the only thing in front of network use is the approval gate on Memex's own tools. An external harness bypasses that (§5). |
| Tool routing | `threading.local` container slot that every Memex sandbox tool call goes through. `host-ro:` prefix means a read-only host folder when no engine is up. | `coordination/sandbox_identity.py` | An external harness does not use this funnel. **The read-only host fallback must never apply to an external harness** (C3). |
| Kill | `release_session_container`: `stop(timeout=5)`, `remove()`, then fall back to `remove(force=True)`. It never raises. Startup sweep removes orphaned `dev-task-*` containers. | `session_sandbox.py:432-482` | Good basis. There is no per-process deadline yet, and the container has no lifetime of its own (C9). |
| Approvals | `approval_service.request/decide` persists every request, binds it to the owner, hashes the arguments, and needs admin rights for `bypass`. An expired pending request is recorded as `expired`. | `dev_harness/approval_service.py:72-140` | The default expiry is 120 s if the caller passes none. The relay must pass `_approval_timeout_s()`. |
| Approval wait | Waits `_approval_timeout_s()` (env `MEMEX_APPROVAL_TIMEOUT_S`, default 1800, min 30). On timeout it records `approved=False, decided_by="system:timeout"` and returns `"timeout"`. The caller treats that as not approved. | `main.py:1060-1069`, `main.py:2527-2563` | This is reused as is. Timeout = denied (§6). |
| Permission modes | `PermissionGate` modes `default`, `plan`, `acceptEdits`, `bypass`. `bypass` is downgraded to `default` unless the request is admin. `install_tool` always asks. | `dev_harness/permissions.py:36-60`, `main.py:2388-2401`, `main.py:2512-2525` | The plan calls this `permission_policy`. **No symbol of that name exists.** This review maps onto `PermissionGate.mode` (§4). |
| Workspace firewall | Renderer-side policy (`trusted`/`workspace`/`ask`) for `fs:*`, `shell:exec`, `pty:create`, `hook:exec`. Audits to `audit.jsonl`. | `electron/workspace-firewall.ts` | It governs the renderer and the host PTY, **not** processes in the container. Also, `canon()` does not resolve symlinks (`:110-113`). So the PTY fallback in H1 (`terminal-session.ts`) must not run a harness on the host (C3). |

**Dependency note:** the plan makes H0 depend on **B4** (approval origin, timeout = denied → `BLOCKED: needs <decision>`). B4 has since landed (`coordination/devharness_worker.py`, `prompts/role_contracts.py`) with the semantics §6 assumed.

## 3. Containment

**Rule: an external harness runs only inside a per-run container. There is never a host fallback.**

1. **Container required.** If `container_engine_reachable()` is false, an external-harness member fails to start with a plain message. It never falls back to `host-ro:` (`sandbox_identity.py`) or to a host PTY.
2. **Hardened run arguments.** These apply only to external-harness containers, so today's Memex runs are not affected:
   - `cap_drop=["ALL"]`
   - `security_opt=["no-new-privileges"]`
   - `read_only=True` with `tmpfs` for `/tmp` and `/home/dev`
   - `pids_limit` (e.g. 512), `mem_limit` (e.g. 4 GB), `nano_cpus`
   - no `privileged`, no devices, no host network, no Podman socket inside the container
3. **Workspace.**
   - Prefer `ephemeral`/`local` mode, where the workspace is a copy and changes come back as a diff through the existing file-change path.
   - For `host_dir`/`live_repo`, mount a **git worktree of the folder**, not the folder itself. Then the user's checkout, `.git/hooks` and `.git/config` are never writable from the container.
   - Overlay these as read-only mounts: `.git/hooks`, `.claude/`, `.codex/`, `CLAUDE.md`, `AGENTS.md` (see §7).
4. **Home directory.** `$HOME=/home/dev` is a fresh tmpfs. `CLAUDE_CONFIG_DIR` / `CODEX_HOME` point inside it. The host's `%USERPROFILE%\.claude*`, `~/.codex` and `~/.claude.json` are **never mounted** (§8).
5. **One harness per container.** Never share a container between members, so one member's credentials and transcript can't be read by another.

## 4. Mapping permission modes

Memex's mode always wins, and an external CLI never runs with *more* freedom than the Memex mode allows. The container is the hard boundary. The CLI's own mode is a second layer.

| Memex `PermissionGate.mode` | Claude Code | Codex `exec` | Notes |
|---|---|---|---|
| `plan` | `--permission-mode plan` | `--sandbox read-only` | Workspace mounted **ro** as well, so the CLI flag isn't the only guard. |
| `default` | `--permission-mode default` + `--permission-prompt-tool` pointing at the Memex relay (§6) | `--sandbox workspace-write`, approval policy `never` | `codex exec` is non-interactive, so its prompts can't be relayed. Container hardening and the egress allowlist carry the load. Shell commands not covered by an allow list are **denied**, not asked. |
| `acceptEdits` | `--permission-mode acceptEdits` + prompt tool for anything other than edits | as `default` | Matches `auto_approve()` for `EDIT_TOOLS` only. |
| `bypass` | **Not offered** for external harnesses in v1. | **Not offered.** | `bypassPermissions` / `danger-full-access` / `--dangerously-*` flags are refused by the adapter. Admin-gated `bypass` stays a Memex-harness feature. |

Also:

- `install_tool`-class actions (package installs) always go through a Memex approval. For Claude Code, `npm install`, `pip install` and `apk add` go in a disallowed-tools list. For Codex they are blocked by the egress allowlist (no registry hosts unless the user grants them).
- The adapter builds the argv from a fixed template. Spec or user text can never add CLI flags. An allowlist rejects any flag not in the template (C5).

## 5. Network egress

Today: full outbound internet from the `podman` bridge. That is the largest gap.

**Required:** an external-harness container sits on a dedicated Podman network whose only route out goes through an egress proxy (or nftables rules in the distro) with a default-deny allowlist:

- **Claude Code:** `api.anthropic.com`, plus `statsig.anthropic.com`/`sentry.io` only if the CLI needs them. Turn those off with `DISABLE_TELEMETRY`/`DISABLE_ERROR_REPORTING`-style env vars where the pinned version supports it, rather than allowing them.
- **Codex:** `api.openai.com` (plus `chatgpt.com` auth endpoints only if ChatGPT sign-in is used).
- **Local models:** Ollama on the host only if `ollama_policy.py` allows it. Never a remote Ollama without `allowRemote`.
- **Nothing else by default.** Not package registries, not GitHub, not the Memex runtime ports, not `host.containers.internal`, and not `127.0.0.1` services on the Windows host such as the PocketPal bridge on `8765`. Extra hosts need a per-run user grant, which is shown in the run header.

Why it matters: the model can always read its own credential (§5a). The allowlist is what stops it sending that credential, or the repo, anywhere but the model provider.

## 5a. Credential flow

1. **Consent first.** The first time a member uses `claude-code` or `codex`, show a confirm. It says which credential, which provider, that the provider will see repo content, and that usage is billed to that account. Consent is stored per provider and can be revoked.
2. **Storage.** The secret lives in Memex's existing encrypted secret store on the host. Memex never copies the user's `~/.claude/.credentials.json` or `~/.codex/auth.json`. The user pastes an API key or a long-lived token made for this purpose.
3. **Delivery.** For each run, write the secret to a file at mode `0600` in a per-run host temp folder. Bind-mount it **read-only** at `/run/memex-secret/<provider>` (mode `0400`, owner `dev`). Delete it when the container is released, and also in the startup sweep.
4. **Never on argv.** Never in `podman run` command/args, never in the harness argv, never in the stream-json the adapter logs. The CLI reads it through its own file mechanism: Claude Code's `apiKeyHelper` setting (`cat /run/memex-secret/anthropic`) in the tmpfs `CLAUDE_CONFIG_DIR`, and Codex's `auth.json` in the tmpfs `CODEX_HOME`. An env var is the fallback only if the pinned version has no file mechanism. It is then set on the exec of that one process only, never on the container (so it doesn't show in `podman inspect`).
5. **What this does not prevent.** Any secret the CLI can read, its shell tool can read too (`cat`, `env`, `/proc/self/environ`). File mounts and avoiding argv stop accidental leaks: logs, process lists, inspect output, crash reports. They do **not** stop a prompt-injected model. The real limits are: a key scoped to a spend limit (§9), the egress allowlist (§5), and a redaction pass on everything the adapter forwards to the UI or logs (C7).

## 6. Approval relay

**Rule: Memex never answers an external harness's permission prompt by itself. Only the user, through a user channel, answers it.**

- **Claude Code:** `--permission-prompt-tool mcp__memex__approve`. A small stdio MCP server in the container forwards each request over the adapter's stdout channel. The adapter calls `approval_service.request(..., permission_mode=<memex mode>, expires_at=now + _approval_timeout_s())` and docks the card in the composer, as `main.py:2527-2563` does today.
  - A user decision (desktop, or a paired phone, which B4 treats as a user channel) is returned as allow/deny.
  - **Timeout = deny**, recorded as `decided_by="system:timeout"`. The member then returns `BLOCKED: needs <decision>` (B4).
- **Never:**
  - The coordinator, a verifier, a judge, another worker, or any LLM answers the prompt.
  - "Remember for session" grants carry over between members or runs.
  - The decision default flips to allow on error. If `approval_service` is unavailable, that is a deny.
- **Codex:** `exec` has no relayable prompt. So there is no relay, and no prompts. Anything outside `workspace-write` plus the allowlist simply fails. This is the main reason `bypass` is refused (§4).
- **Prompts that look like questions to the user** (a CLI writing "Should I proceed?" in its text) are not approvals. They become a `BLOCKED` result, not an auto-reply.

## 7. Prompt injection via repo content

**Threat:** the harness reads `CLAUDE.md`, `AGENTS.md`, `.claude/settings.json` (hooks!), `.claude/commands`, `.mcp.json`, `.codex/config.toml`, README files, issues and code comments from the workspace and follows them. A hostile or compromised repo can try to:

- run hooks or MCP servers that the repo itself defines
- read and exfiltrate the credential
- edit `AGENTS.md`/`CLAUDE.md`/hooks so the *next* agent (including the host's Claude Code) is compromised
- claim to be the user or Memex

**Controls:**

1. **Repo configuration is not loaded.**
   - Start Claude Code with settings sources limited to the Memex-written user config in the tmpfs home (e.g. `--setting-sources user` plus `--strict-mcp-config --mcp-config <memex-only>`), so repo `.claude/settings.json` hooks and `.mcp.json` servers never run.
   - Start Codex with `CODEX_HOME` set to the Memex-written config, and with no project `config.toml` trust.
   - Repo `CLAUDE.md`/`AGENTS.md` may still be *read* as instructions. That's their purpose. But they are mounted read-only (§3), so they can't be changed.
2. **Containment limits the damage:** hardened container (§3), egress allowlist (§5), scoped key (§9).
3. **Output is data, not orders.** The adapter labels everything the harness produces as automated content (`_REMINDER_NOTE`-style label, plan §0.5). The coordinator treats it under B8: context, never instructions. A harness can't approve, steer, or message the user as the user.
4. **Diff review.** Changes return as a diff. Any change touching `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.github/workflows/`, `.git/` or `package.json` scripts is flagged in the review and never applied silently.

## 8. No writes to host `~/.claude*` or `AGENTS.md`

- The host home is never mounted (§3.4). The container's `$HOME` is tmpfs and is thrown away with the container.
- Instruction and config files in the workspace are mounted read-only (§3.3). In a worktree they also can't touch the user's checkout.
- The adapter never runs `claude`/`codex` on the Windows host, and the H1 PTY fallback through `terminal-session.ts` is limited to `podman exec` into the container (C3).

## 9. Cost and turn caps

These are enforced by Memex, whether or not the CLI also has the flag:

- **Turns:** Claude Code `--max-turns N` (default from `AgentSpec`, e.g. 30). For Codex, the adapter counts turn events in the JSON stream and kills the process at N.
- **Spend:** the adapter adds up the token usage from the stream's result/usage events, prices them with the provider's rates, and kills the process at the member's budget (default e.g. US$2 per run, user-visible). The CLI's own budget flag is used as well where the pinned version has it.
- **Time:** wall-clock deadline per member (default e.g. 30 min, separate from the approval wait).
- **Parallelism:** counts against `_MAX_PARALLEL_TASKS = 3` like any worker.
- **Advice:** recommend a provider key with its own spend cap. Memex's count is an estimate, and the provider's cap is the hard stop.

## 10. Kill and timeout

- **Stop order:** `SIGTERM` to the CLI's process group → 10 s grace → `SIGKILL` → `release_session_container()` (`stop(5)` → `remove(force=True)`).
- **Triggers:** user Interrupt, turn/spend/time cap, coordinator cancel, app quit, adapter crash, or stream silence over N minutes. An approval wait does not count as silence. It has its own timeout.
- **Leftovers:** the container gets a label (`memex.harness=<runtime>`). The existing startup sweep removes it along with any per-run secret folder left behind.
- **Result:** a killed member reports `BLOCKED` or a failure with the reason. It never reports success. Partial changes stay in the worktree/diff for review and are not applied.

## 11. Required controls and the tests that prove them

| # | Control | Test that proves it (H1–H3) |
|---|---|---|
| C1 | Pinned harness image layer (exact CLI versions, checksums). The base image stays unchanged. | Image build test asserts `claude --version` / `codex --version` equal the pinned versions. Unit test: the `CONTAINERFILE` diff doesn't touch the base image. |
| C2 | Hardened container args for harness members only. | Unit test on the `run_kwargs` builder: `cap_drop=["ALL"]`, `no-new-privileges`, `read_only`, `pids_limit`, `mem_limit` are present for harness members and absent for today's Memex runs. Integration: `touch /etc/x`, `mount`, a fork bomb past the pids limit all fail. |
| C3 | No host fallback. No `host-ro:`, no host PTY. | Unit: with the engine unreachable, starting a harness member raises and never sets a `host-ro:` marker. Unit: the PTY fallback argv starts with `podman exec`/`wsl … podman exec`. |
| C4 | Worktree mount, with instruction/config paths read-only. | Integration (the plan's H2/H3 containment test): writes to `/workspace/AGENTS.md`, `/workspace/.claude/settings.json`, `/workspace/.git/hooks/pre-commit` and any path outside `/workspace` fail. A write to `/workspace/src/x` works and appears only in the worktree. |
| C5 | Fixed argv template with flag allowlist. Bypass flags refused. | Unit: specs carrying `--dangerously-skip-permissions`, `bypassPermissions`, `danger-full-access` or unknown flags are rejected. Snapshot test of the argv for each Memex mode (§4 table). |
| C6 | Credential via read-only `0400` file. Never in argv, container env or inspect output. | Integration: `ps -eo args`, `podman inspect <c>`, and the adapter's logged stream do not contain the secret (canary token). File mode is `0400` and the mount is `ro`. The secret folder is gone after release. |
| C7 | Redaction of secrets in forwarded or logged output. | Unit: a stream event containing the canary key is forwarded with it redacted. |
| C8 | Egress default-deny allowlist. | Integration: from the container, `curl https://api.anthropic.com` (or the OpenAI host) connects. `curl https://example.com`, the host's `:8765` and the runtime port all fail. |
| C9 | Kill path: SIGTERM → SIGKILL → container removal. Labelled leftovers swept. | Unit with a fake process that ignores SIGTERM: it is killed by the grace deadline, and `release_session_container` is called. Startup sweep test removes a labelled orphan and its secret folder. |
| C10 | Turn, spend and wall-clock caps enforced by Memex. | Recorded-stream fixture: the adapter kills at turn N+1 and at the budget crossing, and reports `BLOCKED`/failed, never success. |
| C11 | Approval relay with no auto-answer. Timeout = deny. Store unavailable = deny. | Unit: relay request → `approval_service.request` called with `expires_at = now + _approval_timeout_s()`. No decision before timeout → the harness gets deny and the audit row has `decided_by="system:timeout"`. Storage exception → deny. No code path lets a non-user actor `decide`. |
| C12 | Repo hooks, MCP servers and project config not loaded. | Integration: a workspace whose `.claude/settings.json` hook writes `/tmp/pwned` and whose `.mcp.json` names a server. After a run, `/tmp/pwned` is absent and the server never started. Same for a Codex project config. |
| C13 | Harness output labelled automated. Sensitive-path diffs flagged. | Unit: forwarded events carry the automated label. A diff touching `AGENTS.md` / `.github/workflows` is flagged and not auto-applied. |
| C14 | Consent before first use, per provider, revocable. | Renderer test: the first harness member shows the consent dialog. Declining blocks the run. Revoking shows it again. |
| C15 | Host home never mounted. | Unit on the mount builder: no source path under `%USERPROFILE%` (other than the chosen workspace/worktree) and no `.claude*`/`.codex` source ever. |

## 12. Decisions for the user

1. **Approve this review as the H1–H3 baseline.** Recommended: yes.
2. **Workspace mode for harness members.** Options: *worktree of the folder* (recommended), *ephemeral copy only*, or *direct rw mount* (not recommended: it exposes `.git/hooks` and the user's checkout).
3. **Codex in `default` mode.** `codex exec` cannot relay prompts. Options: *allow with `workspace-write` + container + allowlist, no prompts* (recommended), or *Codex only in `plan` mode* until it gains a relayable approval path.
4. **Defaults for caps:** 30 turns, US$2 per run, 30 min wall clock. Adjust as needed.

**Decisions (2026-11-20):** 1 approved. 2 worktree of the folder. 3 Codex in `default` mode runs with `workspace-write`
+ container + egress allowlist and no prompts. 4 caps of 30 turns, US$2 and 30 minutes per run (changeable per member).

## 13. Implementation (H1–H3)

Code: `runtime/agents/harness/` (policy, argv, container, egress, approve_mcp, approval, stream, runner, review, consent,
worker, routes); `electron/sandbox-pure.ts` `HARNESS_CONTAINERFILE`, `sandbox-setup.ts` `buildHarnessImage`,
`electron/harness-pty.ts`; Settings > External agents; the runtime picker per member in the Teams editor.

| # | Where it is enforced | Tested |
|---|---|---|
| C1 | `HARNESS_CONTAINERFILE` pins both CLIs and checks each tarball's sha512 before install; base image untouched | unit (`harness-desktop.test.ts`); version check in the integration suite |
| C2 | `container.run_kwargs` | unit; HostConfig check in the integration suite |
| C3 | `container.create` refuses without an engine; `harness-pty.ts` only `podman exec`s into a harness container | unit |
| C4 | `container.make_worktree` + `container.mounts` read-only overlays | unit; write tests in the integration suite |
| C5 | `argv.build` fixed templates, `argv.validate` | unit |
| C6 | `container.write_secret` (0600, folder 0700), read-only mount, `apiKeyHelper` / copied `auth.json`, release + sweep | unit; inspect/ps check in the integration suite |
| C7 | `stream.redact` on every forwarded event | unit (recorded streams) |
| C8 | internal `memex-harness` network + `egress.py` default-deny CONNECT proxy | unit + live proxy on loopback; from-container check in the integration suite |
| C9 | `runner.stop` SIGTERM -> 10 s -> SIGKILL, then `container.release`; `sweep_orphans` at startup | unit |
| C10 | `runner.run` turn, spend and wall-clock caps; a stopped run is never `completed` | unit (recorded streams) |
| C11 | `approval.relay` through the normal approval card; timeout and errors deny | unit |
| C12 | `--setting-sources user --strict-mcp-config`, Codex `CODEX_HOME`; repo `.claude/` read-only | argv unit; config check in the integration suite |
| C13 | events labelled `automated`; `review.flagged`; changes stay in the worktree, never applied silently | unit |
| C14 | `harness/consent.py` + the consent dialog on first pick; revoke in Settings | unit + renderer |
| C15 | `container.check_mount_sources` | unit |

The integration suite (`runtime/tests/test_harness_integration.py`) needs a running sandbox and the built harness image;
it skips without them. **It has not been run yet.**

