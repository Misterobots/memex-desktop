# Running the harness without Docker: what it takes (assessment, 2026-10-07; implementation update, 2026-10-08)

Everything below was measured on this Windows x64 machine unless it says otherwise. Nothing here is built yet: this
is the evidence for deciding how to build it.

## The short version

- **It works.** The harness starts from a plain Python 3.11 environment with no Docker, Postgres or Redis, and the
  memory service runs end to end inside it (a real write and search through the running server).
- **It is small.** The core harness needs 10 direct packages. Starting from an empty environment, the first
  `import main` succeeded after installing: `fastapi uvicorn pydantic requests httpx prometheus_client PyJWT nvidia-ml-py
  phidata ollama`. With the memory service added, the whole library folder is **258 MB on disk, 85 MB compressed**.
- **It is fast.** 2.2 s from launch to serving (core), 3.8 s with memory; **117 MB / 171 MB of RAM**; the first memory
  write takes 1.9 s (it loads the embedding model), later writes 0.09 s, a search 0.06 s.
- **The hard part is not the Python.** It is supervising a child process safely, and the security stance of a server
  that is no longer behind Docker and a home network. Both are below.

## Measurements

| What | Result |
|---|---|
| Core harness environment | 66 MB (about 45 MB without pip/setuptools), 43 packages |
| Harness boot, core only | 2.2 s to listening, 166 routes, 117 MB RAM |
| Harness boot with memory | 3.8 s, 181 routes (15 under `/memory`), 171 MB RAM |
| Memory end to end | first write 1.9 s (model load), then 0.09 s; search 0.06 s |
| Libraries with memory service | 458 MB as installed; **258 MB after dropping `kubernetes` and `__pycache__`**; **85 MB compressed** (7,267 files) |
| The one big avoidable package | `kubernetes`, 123 MB: pulled in by chromadb for its server mode. chromadb 1.5.9 imports and runs without it (tested). Pin the version and re-test when it changes |
| Harness source | 28 MB folder, 3.5 MB of it code and config |
| Embedding model | 174 MB, fetched on first use (already designed that way) |
| Python itself | the python-build-standalone release listing shows 39 MB (22 MB "stripped") compressed for CPython **3.10** on Windows x64; I did not find the 3.11 figure, expect a similar size |
| Longest path in the libraries | 125 characters; with a typical per-user install prefix about 215 of Windows' 260-character limit. Fits, with little spare. Installing the runtime to a short folder removes the risk |
| Optional features' packages | Pillow 7 MB, anthropic 1.9 MB, trimesh 0.7 MB, langfuse 0.7 MB, tree-sitter + bash 0.3 MB, docker client 0.1 MB, ddgs 0.05 MB. **OpenCV is 43 MB** (only the 3D "forge" pipeline). The training stack (torch, unsloth, transformers, peft, diffusers) is gigabytes and should stay out |

Estimated cost to ship: roughly **+125 MB to the installer** (85 MB libraries + Python) and about 350 to 400 MB on disk.
The 174 MB model is separate and downloaded once.

What the minimal environment does *not* have, and how the harness reacted: it logs a warning and carries on without
`spiffe` (workload identity), `langfuse` (tracing), and the `docker` package (the session sandbox says "Docker
unavailable, skipping"). It did not crash on any of them.

## Choices

**Where the Python comes from.** Windows' official "embeddable" Python is a deliberately minimal build: no pip, a
restrictive `._pth` file that controls `sys.path`, and no `venv`, so installing packages into it takes manual steps
([docs.python.org](https://docs.python.org/3.11/using/windows.html)). python-build-standalone is a full relocatable
distribution (pip and venv included) that tools such as `uv` use; its releases include Windows x86-64
([pydevtools](https://pydevtools.com/handbook/reference/python-build-standalone/),
[releases API](https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest)). I'd use the standalone
build.

**How the libraries get there.**

| | Ship it all in the installer | Download at first run | **Ship wheels, install on first run (recommended)** |
|---|---|---|---|
| Works offline | yes | no | yes |
| Installer size | +125 MB | small | +125 MB |
| Runtime lifecycle | tied to the app | independent | independent (lives outside the app folder, survives updates, reinstalled only when the lock file changes) |
| Path length risk | the app's long install path | short path | short path |
| Supply-chain exposure | none at install | PyPI at install time | none at install (hashes checked against the lock file) |
| Failure modes | none new | network, proxy, PyPI, antivirus | disk space, antivirus |

The app releases often (0.1.126 now), and the Python libraries almost never change, so they should not ride along with
every app update. Whether electron-updater's differential downloads would already avoid re-downloading unchanged blocks
of a 125 MB payload is something I have not verified; the separate-lifecycle option does not depend on it.

## Implementation status and acceptance ledger (2026-10-08)

The native-process direction is now implemented in source and deliberately **not enabled for the current live
profile**. A `0.1.127` installer has been built, but installed-app qualification has not passed yet. A first `0.1.128` artifact is ineligible because `electron-builder` packaged a stale `dist-electron` main bundle before the isolation override was compiled. The isolated-profile change is being qualified in a fresh `0.1.129` artifact; managed mode starts only when `harness.managed` is true in the
desktop configuration, or `MEMEX_MANAGED_HARNESS=1` is set. Until a runtime provisioner exists, development must point
that setting (or `MEMEX_PYTHON`) at a Python environment which already has the pinned harness packages.

| Criterion | Expected behaviour | Implementation | Verification | Remaining acceptance |
|---|---|---|---|---|
| N1, supervise native harness | Electron owns one loopback-only Uvicorn child, waits for it, retries a crash, and stops it on quit | `electron/harness-supervisor.ts`, `harness-supervisor-node.ts`, `harness-service.ts` | 20 supervisor unit checks; real process smoke passed | Packaged app launch/quit test |
| N2, no secret exposure | A fresh launch secret is sent only by Electron main to the exact loopback child; renderer never receives it except in the permitted pairing WebSocket URL | `runtime/agents/security/local_secret.py`; main-process API/health/WS bridge | 24 Python security checks; real smoke checks missing/wrong secret, foreign Host, secret rotation | Packaged WebSocket pairing test |
| N3, no accidental profile rewrite | The managed local address temporarily overlays the active profile only while the child is ready; saved profiles survive unchanged | `config-store.ts`, `managed-harness.ts` | 14 resolver/config/key checks | Settings UI and installed-app verification |
| N4, cleanup is ownership-safe | A prior PID is killed only when its command line proves it is this harness; a normal Windows hard app exit and an orphan recovery are both handled | supervisor + Node adapter | real smoke passed both cases | Packaged updater-quit test |
| N5, native security default | Direct Python entry binds loopback unless `MEMEX_BIND_HOST` explicitly says otherwise | `runtime/agents/main.py` | `py_compile` passed; reviewed source | Packaged manual-recovery documentation |
| N6, offline provisioning | The app installs only a release-vendored Python archive and hash-locked wheelhouse; incomplete or modified assets never run | `electron/runtime-provisioner*.ts`, `runtime/native/` | 4 provisioner checks, including modified payload refusal and completed-runtime reuse; Windows x64 payload staged from CPython 3.11.17 standalone + 95 wheels | Run an isolated real provision/install and packaged first-run test |
| N7, isolated qualification | A QA launch can use a designated empty `userData` directory without reading or altering the normal profile | `electron/user-data-override.ts`, `MEMEX_USER_DATA_DIR` | 2 focused unit checks; Electron typecheck passed; isolated 0.1.130 and 0.1.131 unpacked launches created a separate profile, provisioned the native runtime, and emitted separate harness logs | Packaged visual/UI acceptance and installed-app acceptance |
| N8, managed service topology | A managed local harness receives the launch secret on every main-process health/topology read; the outer local-secret gate consumes it before the inner JWT policy can parse it, so the node report and first-run connection screen do not show a false disconnected state | `runtime-nodes.ts`, `ipc-handlers.ts`, `security/local_secret.py` | `runtime-nodes`/supervisor: 40 tests passed; local-secret: 25 tests passed. Isolated 0.1.130 log recorded dynamic-loopback `/api/v1/health/nodes` = 200 and `/memory/health` = 200 after the repair. The new 0.1.131 isolated run records the same 200/200 result. | Direct visual confirmation after pressing the wizard's Test connection, plus installed-app acceptance |

Evidence environment: Windows x64; Python 3.11 native harness bundle; `runtime/tests/test_local_secret.py` (24 passed);
`electron/__tests__/managed-harness.test.ts` and `harness-supervisor.test.ts` (34 passed); `scripts/harness-smoke.ts`
(all real-process checks passed). The ordinary renderer typecheck retains one unrelated existing failure:
`src/lib/__tests__/archive-session.test.ts` has an unused `gate` local. Electron-specific typecheck passes.

**Package identity note (2026-10-08):** a 230 MB build initially reused version `0.1.126`, which already identifies a
different installer. It is retained only as an ignored local build artifact and is not eligible for installation or
qualification. Native-runtime installed acceptance must use the subsequent distinct versioned installer.

**Qualification artifact (2026-10-09):** `Memex Desktop Setup 0.1.129.exe`, 230,453,357 bytes,
SHA-256 `D1453E9A0FDF9B2A5FE75F7137C94A5752CE387F1F242C33CB83EE32695EF371`. The bundle was rebuilt before packaging
and contains the `MEMEX_USER_DATA_DIR` override. It is a packaging artifact only: two isolated unpacked launches did
not create any profile or runtime files on this host. GPU 0 was concurrently lost, but that relationship was not
established; the source has no single-instance lock and no installed Memex process was running when rechecked.
No installed acceptance has been achieved.

**Subsequent qualification artifacts (2026-10-10):** `Memex Desktop Setup 0.1.130.exe` was built after the local-secret
topology repair (SHA-256 `7D758079D191DDE24CF7B9210CD2EEA569312E23E526F7DFABC013877EF7C893`). Its isolated dynamic-loopback harness
returned 200 for both the node topology and MemPalace health checks. `Memex Desktop Setup 0.1.131.exe` packages the desktop
wizard geometry and bundled-embedder disclosure repair: 230,451,848 bytes, SHA-256
`8CB2649BB72F343A965371E7BFC3D054BF1B5552CD366E61C2BDFAB51B6379A8`; unpacked executable product version `0.1.131.0`.
The 0.1.131 isolated launch is healthy and repeats the 200/200 service checks. It is not installed acceptance, and native
visual inspection remains pending because the available desktop inspection bridge did not enumerate its otherwise responsive
window.

## What must still be built

1. **Qualify the staged release payload**: CPython 3.11.17+20261003 Windows x64 `install_only` and 95 Windows wheels
   have been staged locally. `requirements-win-amd64.lock` and `manifest.json` are inspectable source evidence; the
   Python archive and wheelhouse stay out of Git due to size. Note: the resolver includes Kubernetes because Chroma
   declares it, even though our embedded-memory test ran without it. Do not remove it merely by deleting a wheel: that
   requires a reviewed patched Chroma wheel and a fresh runtime qualification.
2. **A first-run screen** for the one-time setup and the model download, with honest progress and a retry.
3. **Installed and packaged qualification**: run N1–N6 from the built Electron application, including shutdown from an
   updater path and the pairing WebSocket. Source/runtime evidence above is not installer evidence.

## Security: the part that changes when Docker goes

The harness today assumes a trusted home network behind Docker. Three facts from reading it:

- Its request authentication defaults to **`parse` mode**, which logs a missing token ("Parse-only auth bypass") and
  lets the request through. In my boot test every request went through unauthenticated.
- Run as a script (`python main.py`) it binds **`0.0.0.0`**, every network interface. (My test used `--host 127.0.0.1`;
  the supervisor must never use the `__main__` path.)
- It has **no CORS configuration**, and it runs agents that can execute commands and write files.

On a loopback port with those settings, any program on the machine, and potentially a web page the user visits
(through DNS rebinding), could drive the agents. The fix is small because the app already sends every harness request
through the Electron main process (`apiFetch` → `bridge.api.request`): generate a random secret at each launch, pass it
to the harness (environment), have the main process attach it to every request to that origin, and have the harness
reject anything without it and any request whose `Host` header is not the loopback address. This needs a new
enforcement mode in the middleware and a test that proves unauthenticated requests are refused.

## Decisions for you

1. **Sandboxing.** Docker was also an isolation boundary: the dev sandbox and per-session containers kept agent-run
   commands away from your machine. Without Docker the harness's "Docker unavailable, skipping" path means commands
   run with your user's permissions, limited only by whatever the app's workspace firewall covers. Is that acceptable,
   should Docker stay an optional isolation layer when it is installed, or do you want a different sandbox?
2. **What goes in the bundle.** I'd include the core plus Pillow, anthropic, trimesh, tree-sitter (+bash), ddgs and the
   docker client (about 12 MB), and leave out OpenCV/rembg (the 3D forge pipeline, 43 MB+) and the whole training stack.
   Tell me if you use the forge pipeline or on-machine training.
3. **Platforms.** Everything above is Windows x64. The build config also has mac and linux targets; each would need its
   own runtime and wheels, and I have measured none of them.

## Smaller things noticed

- The harness has a package named `grpc` that shadows the real `grpcio`. It worked in this test, but the name is a trap
  for chromadb and anything else that needs grpcio; renaming it is cheap.
- `/api/v1/health/nodes` still reports a node called "Lovelace".
- `main.py`'s `__main__` block (host `0.0.0.0`, port 8000) should not be the way the app starts it.
- The app is not code-signed (no certificate settings in the build config). A bundled `python.exe` plus about 7,000
  library files will meet antivirus scanning on first run; expect a slower first start and possible SmartScreen
  friction. I did not measure this.

## How this was measured

A clean virtual environment on Python 3.11.9, installing only on `ModuleNotFoundError` until `import main` succeeded;
then `uvicorn main:app` on loopback with a temporary data folder, hitting `/openapi.json`, `/memory/health`, and a real
memory write and search with the real embedding model. Sizes are file sizes (compressed with deflate level 6).
Scripts: `find_minimum.py`, `boot_test.py`, `e2e_boot.py` in the session scratchpad (not in the repo).
