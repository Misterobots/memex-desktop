# Native runtime release payload

This directory is deliberately a **manifest and dependency-input surface**, not an unverified Python distribution.
The desktop provisioner (`electron/runtime-provisioner.ts`) refuses to install it while `manifest.json` says
`"complete": false`.

For a Windows x64 release, release engineering must:

1. Acquire a reviewed relocatable CPython `install_only` archive that includes `pip`, save it as `python/python-runtime.tar.gz`, and
   record its SHA-256 in the manifest.
2. Resolve `requirements-win-amd64.in` on the target Python/Windows ABI into a fully transitive
   `requirements-win-amd64.lock`, with `--hash=sha256:...` for every allowed wheel.
3. Download exactly those wheels into `wheelhouse/`, with no source distributions. The runtime will call
   `pip install --no-index --require-hashes --find-links wheelhouse -r requirements-win-amd64.lock`.
4. Hash the lock file, update the manifest, set `complete` to true, then run the packaged first-run qualification.

`scripts/build-native-runtime.py --python-archive <reviewed-install_only.tar.gz> --clean` performs steps 2–4 on
Windows x64. It downloads wheels only, emits the transitive hash lock from their embedded metadata, and refuses a source
distribution. The supplied archive must use the official `python/python.exe` layout; this makes the install layout
explicit and independently testable.

`python/` and `wheelhouse/` are ignored release artifacts. The generated `.lock` file and manifest are tracked.
The builder writes the lock as UTF-8 bytes with LF line endings so its manifest hash remains valid after Git checkout
on Windows. Do not repair a mismatch by weakening the provisioner's integrity check: regenerate the lock from the
reviewed wheels and hash the exact bytes shipped.
Payload artifacts must be produced by the release pipeline and retained with that release's evidence—not silently
fetched by an installed copy of Memex.
