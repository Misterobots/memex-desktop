# Ollama pull repair acceptance

Original objective: Settings > Models & Providers > Add or import a model must pull
against an answering local Ollama and show progress; failures must identify what failed.

## Acceptance ledger (2026-11-21)

| Check | Expected behavior / required evidence | Status |
| --- | --- | --- |
| Engine selection | Select an allowed reachable Ollama even when its model library is empty; preserve manual selection. Component regression tests. | passed: AddModel.test.tsx, including denied-host case |
| Pull progress | Registry pull delivers progress and success using the production helper against local Ollama. | pending |
| Failure | Refused connection names endpoint and cause; renderer displays errors, including rejected IPC calls. Regression tests. | passed: model-import.test.ts and AddModel.test.tsx |
| Validation | Typecheck and full Vitest suite pass for final working diff. | typecheck passed; full suite 1,255 files / 9,751 tests passed; subsequent test-only denied-host case: focused suite 54 passed |
| Packaging | Verified installer and bundle identity/hash for final source. | 0.1.217 compiled, NSIS spawn blocked; elevated retry denied; installer not qualified |
| Installed acceptance | Installed bundle identity and actual Settings pull/progress interaction. Never launch Memex from the agent. | 0.1.216 bundle verified against package; native interaction pending |

Dependencies: local Docker/Ollama must be available for real pulls. Native UI
acceptance requires the user to launch Memex; automated tests are not UI proof.

Initial path check found 0.1.215 at the former parent path. Reverification after
the user's correction followed the Windows registry: installed 0.1.216 is at
`C:\Program Files\Memex Desktop\Memex Desktop\Memex Desktop.exe`.
Installed and packaged 0.1.216 app.asar both hash to
`DE1DF1E9593F7152CAC645989F9D7FE0ABDB582D65EABA57D3DDE4D124C3190A`.
The existing 0.1.216 artifact predates this follow-up. Docker was initially down;
after starting Docker, the active local lane was discovered at port 60060.
The original change selected by nonempty library, which cannot detect an empty
but healthy Ollama. Unrelated website, graphify-out and runtime/MagicMock stay out
of this assignment.

## GPU placement follow-up

User reports downloads tied to a GPU prevent model assignments. Confirmed:
`managedGpuLaneIdentity` creates a different volume per UUID and Docker restricts
each container to one GPU. This setup cannot combine both cards' VRAM. Assignment
UI silently ignores selecting an engine whose catalogue is empty. Saved profile
already uses `runStyle: multi`, so enabling that mode is not the solution.

Expected behavior: reuse downloads when selecting compute placement, allow choosing
an engine independently of its current catalogue, preserve existing assignments
and model files. Approved placement policy: offer each GPU separately and both
GPUs together, sharing one downloaded model library. Required checks: exact
Docker device selection, shared catalogue without another registry pull,
different role models on the same GPU, and pull/error regression checks.
Rollback: retain legacy volumes and containers; shared-storage containers have
distinct names so legacy services can be restarted with their original data.
