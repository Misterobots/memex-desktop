# External MCP acceptance run — 0.1.144

Date: 2026-10-16  
Checkout: `C:\Users\panca\Documents\Github\memex-desktop`  
HEAD: `3693d43339fd9ac57aa0395164dd32d314af37fa` (working tree contains additional changes; no commit was made)

## Source checks

- `npm test`: passed, **924 tests across 103 files**.
- `npm run typecheck`: passed.
- `python -W error::ResourceWarning tests/mcp/test_external.py -v`: passed, **6 tests**.
- `python -m py_compile runtime/agents/mcp/external.py runtime/agents/main.py runtime/agents/dev_harness/replay_policy.py tests/mcp/test_external.py`: passed.
- `git diff --check`: passed; Git emitted existing CRLF normalization warnings for `MEMEX_CODE_QOL_PLAN.md`, `electron/decomp.ts`, and `src/lib/mcp-api.ts`.

MCP-specific coverage exercises credential encryption and renderer redaction, validation and profile persistence, avoiding plaintext fallback when secure storage is unavailable, stdio tool discovery/call, Streamable HTTP discovery/call/auth headers, disabled-server filtering, required/type/additional-properties validation, bounded timeouts, result redaction, and child environment isolation. Skills & Plugins component tests exercise add, disable, remove, status, and connection-error display.

One existing Studio test expected the Open Design mode control to have role `tab`, while the current UI exposes it as a button. The assertion was updated to match the implemented control. The full suite then passed.

## Package evidence

Windows x64 NSIS package created in the isolated output folder `release/mcp-acceptance-20261016`.

| Artifact | Version / size | SHA-256 |
|---|---:|---|
| `Memex Desktop Setup 0.1.144.exe` | 230,510,993 bytes | `429A3ADC8BFFD328BD45C07B277A0C1D3E1D7EDE69F0079B94100B926725D03F` |
| `win-unpacked/Memex Desktop.exe` | ProductVersion 0.1.144.0; 180,869,120 bytes | `CCC0751F914D78FA632406FB504379D6D38852E13681DE5A6DE84D03F41EE7A1` |
| `win-unpacked/resources/app.asar` | 15,722,271 bytes | `B54A453019C0740C2E2C6F6EA1F61400A7652FA5AD60AE0C8CA055FACC0C479E` |
| Packaged `harness/agents/mcp/external.py` | — | `DC4937FDA8054A96442AE6FCC7A765501E165D7EE9CE585BA07831FE6CBB9698` |

The installer was not installed. The unpacked executable was launched with `MEMEX_USER_DATA_DIR=C:\Users\panca\AppData\Local\Temp\Memex-MCP-acceptance-20261016`, so the user's regular Memex profile was not used. The first immediate capture was black, but after the window was focused the renderer displayed onboarding, step 1 of 7. It detected the machine's Ollama service as running with 13 models and offered the existing multi-model routing profile; confirming that option advanced to step 2, model-to-role assignment. When the user resumed after completing setup, relaunching the same isolated profile opened the main workspace. The Skills & Plugins screen loaded and listed installed skills. Its MCP panel explicitly said `Requires the managed local runtime (disabled)` and the `Add MCP server` control was disabled. This verifies packaged renderer startup, onboarding progression, local Ollama detection, and the external MCP UI's disabled-runtime state. It does not verify add/status/failure/disable/remove behavior because the required managed runtime is unavailable. The installer remains uninstalled, and the isolated profile is under `C:\Users\panca\AppData\Local\Temp\Memex-MCP-acceptance-20261016`.

## Runtime and live server boundary

The six Python tests connect the client to local fixture servers using both supported transports. They are source-level protocol checks, not proof of the packaged runtime API or REA interoperability.

An attempt to import the FastAPI runtime under the available host Python stopped at `ModuleNotFoundError: No module named 'prometheus_client'`. The bundled native Python payload is explicitly marked incomplete, so no managed runtime API check was run. No REA package was installed and no real external MCP server was connected.

## Remaining acceptance

1. Restore/provision the complete managed local runtime in this build, then repeat native Skills & Plugins flows (add, status, failure, disable, remove).
2. Use a complete managed Python environment to check `/api/v1/mcp/external/status` and an end-to-end tool call through DevHarness.
3. Configure a real MCP server such as REA and verify discovery and a representative call.
4. Decide whether ordinary Chat and Collective worker tool loops should also receive external MCP tools; this implementation wires only managed agentic Code/DevHarness.

### Runtime liveness recheck (2026-10-20, 12:32 CDT)

The repaired packaged build remains running in the disposable profile. Its managed Python child (PID 49500) listens on `127.0.0.1:58350`, and current harness logs show periodic `/memory/health` and `/api/v1/health/nodes` responses with HTTP 200. A direct unauthenticated request to `/api/v1/mcp/external/status` receives HTTP 401, confirming that the local-secret boundary remains enforced; this is not an authenticated API or MCP tool-call test. No external server was added and no chat request was submitted. Continue with native MCP UI/API acceptance in the disposable profile; leave installer installation and real-server interoperability as separate gates.

### Packaged wizard continuation (2026-10-20)

The 0.1.144 unpacked build, using `release/runtime-integrity-20261020/profile`, was on onboarding step 1/7. The existing multi-model configuration (`qwen3:8b` via Ollama) was confirmed; role assignments were left at runtime-host defaults. The packaged Test connection UI reported `agent_runtime`, `MemPalace`, and `Ollama` connected. Workspace-root assignment was skipped. The user then completed onboarding; a later native capture showed the packaged app at the new-chat composer with the runtime marked Connected. No chat prompt was submitted.

### Native MCP settings acceptance attempt (2026-10-20)

In the packaged 0.1.144 Skills & Plugins view, the managed runtime was shown as ready. A disposable stdio fixture was added through the UI; the profile persisted it and the runtime restarted. The first inline argument attempt was rejected by input validation, after which a temporary script under `%TEMP%` was used. The fixture entry was disabled (the row changed to `Disabled`) and removed (the row disappeared); the temporary script was deleted. A second entry using a deliberately nonexistent executable was also added and then removed.

The UI's `Check connections` action reached `GET /api/v1/mcp/external/status` twice; the harness log recorded HTTP 200 for both requests. In both cases the server row remained `Connection not checked`, rather than showing connected or the expected launch error. Thus native add, disable, and remove are verified; status rendering and failure display are not. No real server was configured and no chat or tool call was submitted. This is an unresolved packaged acceptance finding; preserve it for diagnosis before claiming the MCP UI/API acceptance gate passes.

### MCP status defect diagnosis and repair target

Expected behavior: profile-scoped `externalMcpServers` must be included in the managed harness process environment at every startup/restart. Acceptance requires a regression test proving the serialized enabled server list is passed, followed by a rebuilt packaged UI check where the fixture shows `Connected` with one tool and the missing executable shows a visible launch error. The status endpoint must return the configured server row. This is a multi-layer contract between `electron/managed-harness.ts`, `electron/harness-env.ts`, runtime registry loading, the status endpoint, and the Skills & Plugins renderer.

Initial root-cause evidence: `environmentForHarness` accepts only `ollama` and `localServices` and constructs a new profile object containing only those fields before calling `buildHarnessEnv`. This drops the saved `externalMcpServers` list, so `MEMEX_EXTERNAL_MCP_SERVERS` is absent when the restarted Python process starts. The runtime then correctly returns an empty status list with HTTP 200, which the renderer cannot match to the saved server row. Patch the profile slice/forwarding and add a regression assertion before rebuilding.

### Second packaged finding: environment-enabled runtime restart

The first repaired package (`app.asar` SHA-256 `0FA517E44851A626F5E9A51D5EA2B2BDE5BE59795B3F937E6FBB2232D8ED1A05`) still returned no fixture row after adding it. Inspection found `restartForProfile` checks only the persisted `harness.managed` flag, while startup also accepts `MEMEX_MANAGED_HARNESS=1`. This acceptance profile uses the environment opt-in, so saving a server never restarted its runtime. Expected behavior: both supported opt-in paths restart with updated profile configuration; an external/unmanaged runtime must not be started. Add service-level regression coverage for environment, saved-setting, and disabled cases, then repeat native discovery/failure checks.

### Packaged MCP repair verification (2026-10-20)

- Implemented profile forwarding in `environmentForHarness` and environment-opt-in parity in `HarnessService.restartForProfile`. Focused regression tests: 18 passed across two files; TypeScript check passed.
- Rebuilt Windows x64 unpacked 0.1.144 at `release/mcp-env-repair-20261020-v2/win-unpacked`. Executable SHA-256 `CCC0751F914D78FA632406FB504379D6D38852E13681DE5A6DE84D03F41EE7A1`; app.asar SHA-256 `6BEBE18659622E2FF23376F0049181DD35CC67BBA483FAD4DA57FB152F6CDD16`. Tested working diff based on `3693d433`; no commit created.
- Native Skills & Plugins inspection showed `Connected · 1 tools` for the stdio fixture and `[WinError 2] The system cannot find the file specified` for the missing executable. The valid fixture had been added through the UI; the failure fixture was seeded into the disposable profile while the app was stopped. Evidence screenshots are in this Codex conversation; no screenshot file exported.
- Disabling the failure fixture through the UI restarted the environment-enabled runtime; after completion the panel reported ready, the failure fixture showed Disabled, and a fresh Check connections still discovered the valid fixture. This closes the specific packaged discovery/error/restart defect; it does not qualify a DevHarness tool call or real-server interoperability.
- Stopped only the identified disposable app/process descendants, removed both fixture definitions from its profile and deleted the temporary fixture script. The separate installed process remains untouched. No installer produced or installed in this repair. Installed acceptance and real MCP/DevHarness tool-call gates remain open.
- The previously noted presentation finding (runtime status could remain on `starting` until save/remount) is now addressed in source with bounded polling during startup and component coverage; packaged startup-state acceptance remains pending.

### Runtime startup status refresh acceptance contract (2026-10-21)

- Expected behavior: while the managed runtime reports `starting`, the Skills & Plugins MCP panel refreshes that state until it reaches a stable status, then stops polling. Leaving the panel cancels pending refreshes. The panel must not require a server save or remount to show that startup completed.
- Acceptance: component fixture transitions `starting` to `running` with a bounded timer and cleans up on unmount. Packaged runtime startup remains a separate check; this source contract does not prove native liveness or MCP tool execution.
