# runtime/ — the agent harness

The Python agent harness that the desktop app talks to. It used to live in a separate
checkout, `Memex_Core`; it is being brought into this repo so the app and its harness are
one project (see `plan-09-24-2026.md`, "Absorption"). The product direction is a native
Python child supervised by Electron, not Docker.

## What is here

| Path | What |
| --- | --- |
| `agents/` | The harness code: `agents.main:app` (FastAPI), coordination/Collective, DevHarness, dispatch, MCP server, skills. Self-contained: its own `config.py`, no imports from outside the folder. |
| `execution_plane/Dockerfile`, `entrypoint.sh` | Legacy transition material for the existing container only. It is not the product runtime and is not used by the native supervisor. |
| `mempalace/` | The memory service the app talks to directly (port 8200): FastAPI + Postgres/pgvector, Alembic migrations, entity graph. Optional; the app reports memory features as unavailable until one is configured. Added 2026-10-07 after being missed in the first copy. |
| `agents/memex_memory/` | The memory service that replaces `mempalace/`: upstream MemPalace 3.10.0 in-process, EmbeddingGemma 2 on the CPU, a SQLite sidecar, the distillation queue and the knowledge graph. Mounted by `agents/main.py` under `/memory`. See below. |
| `tools/migrate_memories.py` | Builds the new memory store from a backup of the old service (dry run by default). |
| `tests/`, `pytest.ini` | The harness tests. Run from this folder: `python -m pytest tests/test_run_mode.py tests/test_task_path.py`. |

## What is not here (on purpose)

- **Secrets.** `network.env` and any `.env` stay out of the repo.
- **Runtime data.** The old container bind-mounts the whole `Memex_Core` folder as `/workspace`, so
  `user_projects/`, `delivered_artifacts/`, `workflow_state/`, `trigger_state/`, `cad_artifacts/` and
  graph caches are written into the source tree. State should not live next to code; moving it needs
  its own decision.
- **The rest of the old compose stack** (ComfyUI, the web UI, Authentik, training workers, the code
  gateway, voice services…). Each is a separate service; bring one over only when the app needs it.
- **Git history.** This is a snapshot of the working tree (including uncommitted changes) taken
  2026-10-07. History stays in `Memex_Core`.

## Important: which copy is live?

Until the native managed harness is provisioned and enabled, **the running legacy
`agent_runtime` may still mount `Memex_Core/agents`**. Edits here do not change that live
service, and edits there do not appear here. Do not switch a user profile merely because
the source work is present.

## Native supervisor (implemented in source; provisioning still open)

Electron can now launch this folder with a fresh local secret on a random `127.0.0.1` port,
temporarily route the desktop to it while it is healthy, restart it after a crash, and stop
only a process it can prove it owns. Every API request and health probe goes through Electron
main, which attaches the secret only to that exact local origin. The renderer never receives a
general-purpose credential; the only exception is the explicitly allowed local pairing WebSocket,
where the secret is scoped to one local URL.

This remains opt-in: `harness.managed: true` or `MEMEX_MANAGED_HARNESS=1`. It needs a Python
runtime with the harness dependencies today; the installer/runtime provisioner and first-run
experience are not built yet. See `BUNDLING.md` for the acceptance ledger and evidence.


## The memory service (`agents/memex_memory/`)

Replaces the separate MemPalace service (Postgres + pgvector + Ollama embeddings) with upstream MemPalace
running inside the harness. The reasoning, measurements and every decision are in `THIRD_PARTY_REVIEW.md`
sections 3a to 3f.

- **Where it is:** `agent_runtime` serves it under `/memory` (`/memory/health`, `/memory/v1/memories/search`,
  `/memory/v1/extract`, `/memory/v1/entities`, `/memory/v1/palace/graph`, ...). Same paths and shapes as the old
  service, so a caller switches by changing its base URL (`MEMPALACE_API_URL`, and the app's memory URL) to
  `http://<harness>/memory`. `MEMEX_MEMORY_ENABLED=0` turns the mount off.
- **Where its data lives:** `MEMEX_MEMORY_DIR` (default `~/.memex/memory`): `palace/` (upstream's store),
  `config/`, `sidecar.sqlite` (records, audit, team scratchpad, extraction queue, entities and relations).
  The embedding model is fetched on first use into `MEMEX_MODELS_DIR` (default `~/.memex/models`), pinned to one revision.
- **One door to the palace.** Upstream MemPalace deadlocks when called from two threads, so every call goes
  through one lane (`lane.py`): searches first, bounded write backlog, a busy palace answers 503 + Retry-After.
  Embedding runs on its own single worker (`scheduler.py`). Agents never open the palace themselves.
- **Dependencies:** `agents/memex_memory/requirements.txt`, pinned to the versions it was tested against. It runs natively
  (everything here was built and tested on Windows with a plain Python 3.11 environment, no Docker). The destination is the
  harness shipped as a bundled Python program that the app supervises, with no Docker, Postgres or Redis; the Dockerfile in
  `execution_plane/` is only the interim way to run the existing container and deliberately does not install these.
- **Tests:** `python -m pytest tests/test_memex_memory_*.py`. Needs `mempalace==3.10.0`, `chromadb`,
  `fastapi`, `httpx`, `networkx` for the full set; without them most files skip and the pure ones (store, lane,
  scheduler, migrate, distill parsing, graph) still run.
- **Not built:** agent snapshots, the palace layout/room viewer routes, the similarity graph mode. The model that
  distils conversations and builds the graph is set by `MEMEX_EXTRACT_HOST` / `MEMEX_EXTRACT_MODEL`; it is not yet
  connected to the app's model routing.


## Configuration: one source, no assumed machines

The harness runs on one machine and, with nothing configured, talks only to that machine. Addresses reach it as
environment variables, which the app builds from its own settings (`electron/harness-env.ts`, the whole contract,
with a test that fails if the app promises a variable the harness does not read). `agents/config.py` is where the
harness reads them; nothing in `agents/` may contain a home-network address or a baked login
(`tests/test_no_house_addresses.py` enforces the first).

| Variable | Meaning | When unset |
|---|---|---|
| `OLLAMA_HOST` | the Ollama the harness uses | `http://127.0.0.1:11434` |
| `SECONDARY_OLLAMA_HOST` | a second Ollama machine | the primary (single-machine mode) |
| `MEMPALACE_API_URL` | memory service | the one built into this harness, `http://127.0.0.1:<port>/memory` |
| `MEMEX_HARNESS_PORT` | the port this harness listens on | `PORT`, else 8000 |
| `COMFYUI_HOST`, `OPEN_DESIGN_URL` | local companion services | their local defaults |
| `MEMEX_EXTRACT_HOST`, `MEMEX_EXTRACT_MODEL` | model that distils memories and builds the graph | the Ollama above, `llama3.2:3b` |
| `MEMEX_MEMORY_DIR`, `MEMEX_MODELS_DIR` | where memory data and the embedding model live | `~/.memex/memory`, `~/.memex/models` |
| `LOVELACE_IP`, `HOPPER_IP`, `TURING_IP`, `BMO_IP` | other machines, for the fleet views, SSH admin tools, remote execution, bridge | empty: those features are skipped and report "not configured" |
| `MEMEX_DATA_DIR` | folder for the harness's databases (SQLite) | `~/.memex/harness` |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `MAINTENANCE_QUEUE_REDIS_HOST` | a real Redis server for the locks and queues, if you want one | empty: a local SQLite file (`kv.sqlite` in the data folder) that every process on this machine shares |
| `TOKEN_ENCRYPTION_KEY` | key that encrypts stored API keys and tokens | a random key generated once and kept in `token.key` in the data folder (the app should supply one from the OS keychain) |
| `AGNO_DB_URL` | optional external Postgres + pgvector, for knowledge-base search only | empty: that search is off. No default, because a default would carry a password |
| `AUTHENTIK_URL`, `GRPC_SERVER_HOST` | identity provider, gRPC gateway | empty: authentication stays on and refuses every token; the gateway is off |
| `MEMEX_SSH_USER`, `MEMEX_SSH_BIN` | SSH admin tools | no user (the tools refuse); `ssh` from PATH |


## Storage: SQLite, no database server

The harness's stores (conversations, runs and workers, goals, preferences, dev projects and sessions, approvals,
checkpoints, workspace leases, GitHub and provider keys, expertise templates, training runs) used to need Postgres.
They now run on SQLite through `agents/memex_db/pg.py`, a layer that speaks the small part of psycopg2 they use
(`connect`, cursors with dict rows, `%s` parameters, `NOW()`, `ON CONFLICT`, `RETURNING`, a `swarm` schema, JSON,
timestamps, arrays, `STDDEV`, intervals), so each store changed by one import line. Files live in `MEMEX_DATA_DIR`:
`harness.sqlite`, `swarm.sqlite` (the `swarm` schema), `agent_sessions.sqlite` (agent conversation sessions, via
phidata's SQLite storage) and, separately, the memory service's data.

- **Checks that keep it honest:** `tests/test_memex_db.py` (every translation), `test_store_smoke.py` (every store creates
  every table it declares), `test_stores_on_sqlite.py` (round trips through the stores' own functions),
  `test_sql_compiles_on_sqlite.py` (every SQL statement in the code compiles against the real schema),
  `test_agent_storage.py` (real phidata).
- **No data migration.** A new install starts empty. Existing rows in the old Postgres (conversation history, goals, run
  history, saved keys) are not copied; that needs a one-off export from the machine that hosts that database.
- **Writers wait, they do not fail:** SQLite allows one writer at a time; connections wait up to 30 s for the lock.
- **Still Postgres, opt-in:** the knowledge-base search (`kb_search`, PgVector) needs `AGNO_DB_URL`; without it the
  search returns nothing and says so.
- **Not covered:** Redis (the GPU queue, task queue, maintenance queue) is a separate job.


## Locks and queues: no Redis server

Redis was used for three things, all on a handful of commands: locks and one-time tokens (`SET key value NX EX`,
`GET`, `DELETE`, one compare-and-delete script), work queues shared between separate processes (`RPUSH`, `BLPOP`, `LPOP`,
`LREM`, `LLEN`), and short-lived state (`SETEX`). `agents/memex_db/kv.py` offers exactly those with Redis's return values
on one SQLite file, so the harness, the repair daemon and `inject_task.py` still share them. The GPU mutex, the
one-task-at-a-time queue, the push-confirm tokens, the event dispatcher, the repair daemon's alert queue and the media
job cache all use it unchanged.

- **A host selects a real server.** Set `REDIS_HOST` (and the port and password) and the same calls go to a real Redis,
  for a setup that spans machines. With no host there is nothing to be unreachable.
- **Two old failure modes are gone.** The dispatcher used to fall back to an in-memory queue when Redis was down, which no
  other process could see (events from the CLI and the repair daemon were lost); and the task queue "failed open" with
  no lock at all. Both now have a store that is always there. (The fail-open code is still in place for a real server.)
- **`BLPOP` polls** the file (50 ms, backing off to 200 ms; idle consumers only read). Fine for work queues; it is not
  a pub/sub bus, and `PUBLISH`/`SUBSCRIBE` are not offered (nothing uses them).
- **`EVAL`** runs only the one script Memex uses; anything else raises `NotImplementedError`.
- **Tests:** `tests/test_memex_kv.py` (the commands, expiry, a 16-thread lock race, a queue fed from another process) and
  `tests/test_redis_callers_on_local_store.py` (the task queue, the GPU mutex, the dispatcher, the CLI injector, the
  repair queue). Note: `test_debate.py` and `test_frameworks.py` replace `utils.gpu_queue` with a mock in `sys.modules`
  and never restore it; tests that need the real one must load it themselves (see the `real_modules` fixture).
