# Optional Code telemetry modules

Code execution owns no Langfuse-specific logic. `dev_harness/tracing.py` defines a small `TraceSink` boundary (record, finish, flush, enabled) and selects an exporter. Local bounded journals/runtime logs remain independent.

- Default: `MEMEX_TRACE_EXPORTER=none` (also the default when absent). The no-op sink does not import the Langfuse exporter or SDK, initialize a client, create exporter workers, send network events, or flush an external queue. Existing credentials alone do not enable Code export.
- Optional: explicitly select `MEMEX_TRACE_EXPORTER=langfuse` in the app-managed runtime's launch environment, with the existing Langfuse host/project credentials supplied through their existing secure configuration. Never place API keys in prompts or evidence. The Langfuse module is loaded lazily; no automatic SDK installation or credential discovery is performed.
- `LANGFUSE_ENABLED=false` still disables the selected Langfuse integration. Missing credentials, incompatible SDKs and export errors are logged by type, without secrets, and must not interrupt execution.
- `dev_harness/telemetry/langfuse_exporter.py` implements metadata-only tool/result/verifier/reward export. It deliberately omits prompts, command bodies, model text and images. End-of-run flush is bounded to five seconds, never per token. SDK delivery/receipt and time/cost coverage still need qualification against the configured project.
- New exporters implement the same sink interface and are selected explicitly in the factory. Do not add SDK-specific branches to the agent loop or auto-load untrusted plugin entry points.

This modularizes the new Code path without changing the older MarsRL/other handlers' Langfuse settings. It adds no new dependency to the package manifest. The existing SDK may still be installed for older routes; a smaller optional-dependency distribution would require a separate packaging/parity decision rather than deleting a dependency used elsewhere.

Unit checks cover metadata redaction, SDK failure isolation, disabled mode importing no exporter even when credentials exist, and unsupported selection remaining local-only. These do not prove actual Langfuse receipt, native app resource savings or compatibility with every SDK version. Keep those acceptance levels distinct.
