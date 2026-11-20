# Building and testing

## Prerequisites

- Windows 10/11 x64 (the sandbox and packaging are Windows-first).
- Node.js and npm.
- Python 3.11 with the runtime's dependencies, for the runtime and its tests (see `runtime/README.md` and `runtime/BUNDLING.md`).
- Git.

## Running from source

```
npm install
npm run dev        # Vite dev server for the renderer
npm start          # Electron, using the built files in dist-electron/
```

The Python runtime lives in `runtime/agents/` (`agents.main:app`, FastAPI). The desktop can launch and supervise it itself (`harness.managed: true` or `MEMEX_MANAGED_HARNESS=1`); see `runtime/README.md`.

## Tests

| What | Command |
|---|---|
| TypeScript types | `npm run typecheck` |
| Renderer, Electron and CLI tests (Vitest) | `npm test` |
| Runtime tests (pytest), from `runtime/` | `python -m pytest -q --continue-on-collection-errors` |
| Spec docs freshness | `npm run docs:check` |
| Built-in specs in sync with the runtime | `python -I runtime/tools/gen_builtin_specs.py --check` |

The runtime suite has a few known failures and two collection errors (the MemPalace service tests need the `app` package); a change should not add to them. `runtime/tests/test_harness_integration.py` needs the sandbox and the harness image and skips without them.

## Packaging the installer

```
npm run package:install:local -- -PackageOnly
```

This raises the version, type-checks, builds, runs electron-builder and verifies the NSIS installer, writing it to `release/local-install-<version>-<timestamp>/` with a `local-build.json` record. Without `-PackageOnly` it then asks before installing over your current Memex and checks the installed files match the package. `-ExistingInstallerPath <exe>` installs a package you already built.

`npm run package` builds without the local verification wrapper.

## Conventions

- Read `AGENTS.md` before working in the repo: it is the working agreement for agents and people.
- Commit messages say what changed for the user; tests travel with the change.
- When you change behaviour a spec doc describes, update the doc and its "Last validated against code" header.
- When you change something a user can see, update the page in `docs/wiki/`.
