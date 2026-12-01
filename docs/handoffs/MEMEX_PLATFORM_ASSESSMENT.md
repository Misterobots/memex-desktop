# Desktop platform assessment — initial decision, 2026-11-09

Recommendation: retain Electron for the current recovery release. Consider a bounded Tauri prototype after matching native stream/resource measurements; do not begin a migration. No measured replacement-platform performance win has been established.

## Evidence and its limits

The old installed app sampled around 654MB resident across four Memex processes and ~0.62% of one CPU core over five seconds. This is an idle snapshot, not a before/after comparison or a memory-leak diagnosis. The serialization benchmark shows a specific avoidable workload (200 serializations of 1.63MB at 203–234ms versus one at 0.9–1.7ms), not overall startup/stream/CPU improvement. Recent live telemetry showed batches up to 588 events while store mutation stayed below 2.3ms, leaving delivery scheduling, React/layout and large command presentation to investigate. Fixing those costs does not require a platform replacement.

## Candidate comparison

| Candidate | Reuse | Work and risks for Memex | Decision |
|---|---|---|---|
| Electron | Existing React UI and Node/Electron filesystem, PTY, windows, browser, updater and packaging integrations | Bundled browser/runtime footprint; continue measuring renderer history, listeners, sync, polling and model/runtime allocation | Keep for current release and collect matched measurements |
| Tauri | React UI can be retained; Windows uses WebView2 rather than shipping Electron's Chromium | Native bridge/permission/updater/browser/PTY integration must be ported or hosted in a sidecar; existing Python harness and embedding/model costs remain | Best bounded prototype candidate, not an established migration win |
| Browser UI plus local service | Much of React UI and HTTP/SSE logic reusable | Local filesystem/PTY/native window/OS credential integration still needs a trusted native companion; changes the product's offline/desktop/update contract | Secondary option if user accepts a companion-service architecture |
| Windows-native shell | Can use Windows-specific UI/browser hosting | New UI and integration work, portability tradeoff, and no automatic removal of inference/runtime costs | Not justified without measured benefit and a Windows-only product decision |

Electron embeds Chromium and Node; its own guidance emphasizes measuring and avoiding blocking work before architectural changes. Sources: [Electron introduction](https://www.electronjs.org/docs/latest/), [performance guidance](https://www.electronjs.org/docs/latest/tutorial/performance).

Tauri uses platform WebViews (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux), requiring cross-platform behavior qualification. Sources: [Tauri process model](https://v2.tauri.app/concept/process-model/), [architecture](https://v2.tauri.app/concept/architecture/). WebView2 itself uses a browser-style multiprocess model, so fewer or smaller processes are not guaranteed solely by changing shells: [Microsoft process model](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model).

## Prototype gate

First qualify the improved Electron build with the same machine, model residency, history, window size/scaling, panel combination and workload. Measure startup, idle/stream CPU, renderer/main/GPU/harness memory, long tasks, first text and inter-paint latency, scroll latency, cancellation and retained memory after repeated runs. Separate app memory from Python/embedding/GPU inference cost.

A Tauri prototype should cover one real conversation replay, one PTY, one filesystem approval, one browser/preview surface, runtime launch/shutdown, credential transport, keyboard/accessibility and package/update identity. It must use the same data/model workload. Only compare measured results, including any sidecars. Specify rollback to Electron and costs before expanding the prototype. No implementation of that prototype is included in this assessment.
