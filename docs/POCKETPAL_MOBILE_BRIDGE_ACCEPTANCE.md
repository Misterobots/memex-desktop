# PocketPal voice assistant integration: Memex, homelab, and Home Assistant

## Objective

Let the user wake PocketPal on the Android phone, speak a request, and have the selected on-device model route the request to Home Assistant, the current Memex Desktop managed harness, or homelab services configured through Memex. Return a concise spoken response and require an explicit user decision before any operation whose effect is not read-only. Keep custom voice deferred until the functional path works. Never expose the harness launch secret.

## Connection layout

- PocketPal calls Home Assistant directly through its conversation API using the Home Assistant URL and long-lived access token saved in PocketPal's secure Android storage. Memex Desktop does not need a Home Assistant connection for this path.
- PocketPal calls the Memex Desktop mobile bridge for Memex knowledge and for homelab operations supplied by MCP servers configured in the current Memex profile.
- Adding Home Assistant as a Memex MCP server would be an optional, separate route. It is not a dependency for the requested PocketPal-to-Home-Assistant path.

## Acceptance ledger

| Item | Expected behavior | Required evidence | Status |
|---|---|---|---|
| Wake and voice session | The user can start PocketPal hands-free by voice and speak a request without first typing it; the assistant returns its response by voice. The required wake behavior must work in the intended phone state, including background/locked state if that is what “wake” means. | Android foreground/background/locked-state acceptance, microphone lifecycle evidence, and a recorded speech-in / speech-out interaction. | Foreground voice mode exists in source; background wake and on-device wake detection are not implemented or verified |
| Local model and routing | Qwen3.5 4B remains the local conversation model and can select the Home Assistant or Memex talent when appropriate, rather than answering an action request without calling the tool. | Installed PocketPal Pal configuration and transcript showing local model tool selection and returned tool result. | Model loaded on phone per user; configured Pal and tool-selection behavior not verified |
| Home Assistant operation | PocketPal sends home questions/actions to the configured Home Assistant conversation agent; credentials remain in Android secure storage; the spoken answer reflects Home Assistant's result. | Saved HA endpoint and agent settings, secure-token storage check, read-only query, and a specifically approved reversible action with HA state confirmation. | Source talent/settings present; endpoint/token/agent are not confirmed configured and no live request is verified |
| Memex operation | PocketPal reaches the current Memex Desktop managed harness only while it is running, uses its scoped mobile route, and returns the answer by voice. | Packaged app state, an authenticated knowledge query, and an end-to-end voice request visible in the current Memex session/audit. | Bridge and talent are present in source; package and live operation unverified |
| Homelab operation | PocketPal can ask Memex to use the configured homelab connector; available tools are limited to the user's chosen server and each non-read-only action requires explicit approval. | User-selected server configuration, sanitized MCP discovery/tool list, read-only live query, approved action and corresponding target-side result. | No external MCP server is configured in the current profile; server type/address and intended scope remain unknown |
| Spoken responses | Responses from PocketPal's local model, Home Assistant and Memex are spoken in the selected standard voice; a custom voice is added only after the communication path works. | One spoken response from each route with source and result confirmed in transcripts/logs. | Custom voice explicitly deferred; route-specific TTS behavior not verified |
| Phone-facing endpoint | Memex owns a LAN listener only while enabled and while the managed harness is ready; it stops with Memex and never changes the harness loopback bind. | Packaged app state, listener interface/port and lifecycle evidence. | Source implementation present; package and lifecycle unverified |
| Pairing/authentication | PocketPal pairs using a separate revocable secret; requests without it or with an invalid secret are rejected. The secret is stored encrypted and never returned after initial pairing. | Pairing flow inspection, unauthorized request rejection, encrypted-at-rest check. | Source implementation present; negative-path behavior unverified |
| Scoped operations | The bridge exposes Memex knowledge search and configured external MCP tools only; modifying calls require an explicit one-call approval in PocketPal and keep Memex's audit. | Tool inventory, capability checks, mobile approval acceptance, and audit records. | Restricted route and native approval prompt implemented; local in-process HTTP probe passed pairing rejection, mobile_mode relay, MCP approval relay, and resumed response. Actual desktop package and phone approval evidence pending |
| Network path | The phone can reach the Memex PC address across the current LAN routing without exposing the listener beyond the intended interface. | Android-to-PC reachability and firewall/interface evidence. | Not verified |
| Lifecycle | Disabling the bridge, stopping the managed harness, or quitting Memex closes the listener and invalidates its session. | Live listener/process inspection across each transition. | Source hooks present; runtime evidence pending |
| Homelab MCP configuration | The current managed Memex profile has the user's intended homelab server configured, with only required tools enabled. | Sanitized active-profile metadata, MCP discovery status, and tool list. | Current profile has no configured external MCP server; target not yet identified |

## Known constraints

- The managed harness binds to `127.0.0.1` and uses a random per-launch secret. Keep both properties.
- The PocketPal phone has been observed at `192.168.1.228`; Memex PC Ethernet at `192.168.2.101`. Routing between those networks must be verified before claiming phone reachability.
- The bridge currently uses HTTP on the trusted private LAN. Its pairing secret and request/answer bodies are not protected by transport encryption; use only on a trusted home network until a pinned TLS transport is implemented.
- The active Memex Desktop config currently has no external MCP servers in its profiles. A settings section now exposes the existing MCP configuration UI; the actual homelab endpoint/type is still unknown.
- Memex's connector supports either a local `stdio` executable launched on the Memex PC (with argument/environment fields) or a remote Streamable HTTP endpoint (with optional headers). A `stdio` entry does not run on a homelab host just because the command names a homelab service; for a remote homelab service it needs an HTTP MCP endpoint or a local client process that can reach that service. The current profile data contains no MCP server entries.
- Home Assistant setup is separate: PocketPal's Home Assistant card takes the HA URL, a long-lived access token, and an optional conversation-agent ID. The app stores the token in Android secure storage; it does not need to be copied into Memex.
- The relay calls a new `mobile_mode` DevHarness path. That path advertises Memex `kb_search` plus configured external MCP tools and refuses other tool execution; its separate `mobile_bridge` feature permission defaults to inherited access and can be disabled per user.
- A pending MCP approval is relayed to PocketPal as a confirmation prompt. PocketPal sends an approve-once or deny decision back through the authenticated bridge, which calls Memex's existing approval endpoint and resumes the same DevHarness request.
- MCP tools marked `annotations.readOnlyHint=true` by the configured server can run without the phone confirmation; all other MCP tool calls pass through the existing Memex approval gate. This annotation is a trust hint from the server, not a capability proof.
- Source changes, tests, package identity, installed acceptance, and live phone acceptance are separate evidence gates.
- The user requested configuration/setup first and interaction testing afterward. Do not report a communications test as accepted until the phone is configured and the relevant end-to-end route has been exercised.
- A PocketPal `prodDebug` APK is present at `D:/codex-work/pocketpal-src/android/app/build/outputs/apk/prod/debug/app-prod-debug.apk`, but its Gradle metadata and file timestamp are `2026-11-12T13:32:33Z`, earlier than the current Home Assistant and Memex talent source files (`2026-11-12T17:27Z`). Metadata reports application ID `com.pocketpalai`, version `1.23.0`, code `160`; the artifact SHA-256 is `4f0c26e55fa35a0ea2de371846e96c656294488500148afc5a13f62634b71841`. This APK is stale for these integrations and must not be installed as their build.
- The current source has no qualified PocketPal package, no Memex installer/unpacked package, and no installed acceptance evidence for this integration.
- The user's visible Android build failed because its selected JVM is Java 8. A full x64 JDK 19 is present at `C:/Program Files (x86)/NS-USBloader/jdk` (`JAVA_VERSION="19.0.2"`, `javac.exe` present); the PocketPal wrapper is Gradle 9.4.1 and has no project or user Gradle Java-home override. Retry the build with `JAVA_HOME` and `PATH` set to that JDK in the same visible PowerShell session.
- After switching to JDK 19, Gradle 9.4.1 launched correctly but failed because Android SDK discovery was not configured. The first attempted `sdk.dir` value pointed at `C:/Users/panca/AppData/Local/Android/Sdk`; although the file-inspection runtime reported SDK-looking contents there, its real path was inside the Codex app's `LocalCache`, and Gradle's Windows log confirmed the directory did not exist from the build process. That incorrect project-local `android/local.properties` was removed. PowerShell now confirms `ANDROID_HOME` and `ANDROID_SDK_ROOT` are empty, `adb` is not on `PATH`, and `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe` does not exist. Searches of common C:/ and D:/ install locations found no Android SDK. A custom SDK location outside those searched paths remains possible. The PocketPal Android build requires platform `android-37.0`, build tools `37.0.0`, and NDK `27.3.13750724`; obtain the real Windows SDK path before the next build attempt.
- User identified `D:/platform-tools`; inspection confirms it contains only Platform-Tools package revision `37.0.1` (`adb.exe` and related tools). Its parent has no `platforms`, `build-tools`, `ndk`, or `cmdline-tools`, so it is not a complete Android SDK root and cannot satisfy this build by itself.

## Android SDK setup progress (2026-11-12)

- The user confirmed Android Studio SDK Location as `C:/Users/panca/AppData/Local/Android/Sdk`.
- Filesystem inspection confirmed the SDK root contains `platforms/android-37.0`, `build-tools/37.0.0`, `ndk/27.3.13750724`, `platform-tools`, and `cmdline-tools/latest`.
- Added `D:/codex-work/pocketpal-src/android/local.properties` with `sdk.dir=C:/Users/panca/AppData/Local/Android/Sdk`.
- The APK has not been rebuilt since this configuration, and the build has not been rerun. The next build command is `./gradlew.bat assembleProdDebug` from the PocketPal `android` directory in the user-visible PowerShell session, with JDK 19 selected.
- JDK 19 at `C:/Program Files (x86)/NS-USBloader/jdk` has `java.exe` and `javac.exe`; it was the JVM used by the earlier Gradle 9.4.1 invocation.
- A read-only unauthenticated `GET http://192.168.2.100:8123/api/` from this runtime returned HTTP 401, confirming the host can reach Home Assistant but providing no phone-side or authenticated API evidence.
- Current Android manifest includes `INTERNET` and points to `@xml/network_security_config`; that config permits cleartext HTTP for LAN endpoints. `src/hooks/useVoiceMode.ts` exits voice mode on `AppState` background, confirming the current voice loop does not satisfy background wake.
- Integration source audit confirmed `registerDefaultTalents()` registers both PocketPal tools and the Pal editor exposes registry engines as selectable talents. `ChatSessionStore`/`useChatSession` derive model tool schemas and the dispatch allowlist from `pact.talents`.
- Added `HomeAssistantEngine.test.ts` and `MemexEngine.test.ts`; 7/7 engine checks pass in-band. The bounded integration/registration Jest selection passes 36/36, including `pact-cleanup.test.ts` after updating the default schema expectation to include both new tools. The TypeScript program checked 1,442 files with 0 diagnostics after fixing missing English settings strings and Keychain `false | UserCredentials` narrowing. A separate `TalentSection.test.tsx` attempt ran zero assertions because Jest could not load `@react-navigation/native` as ESM; the full talent-folder attempt hit 120 seconds and is not counted. These are source/unit checks only, not a packaged or device test.

## Current Memex Desktop source verification (2026-11-12)

- Full TypeScript project check covered 369 files. It first found the unused `activeCallId` field in `electron/mobile-bridge.ts`; that redundant state was removed because approval events already carry their call ID. The repeat check reports 0 diagnostics.
- The bridge is still not packaged or live-tested against the managed harness and phone; the source typecheck does not prove the LAN listener, authentication, approval resume, or lifecycle behavior at runtime.

## Live reachability probe (2026-11-12)

From the current Node runtime on the Memex workstation, read-only requests produced these results:

- GET http://192.168.2.100:8123/api/ returned HTTP 401. This proves only that this runtime can reach Home Assistant; it is not an authenticated HA call and does not prove phone-side reachability.
- A connection attempt to 192.168.2.101:8765 returned ECONNREFUSED. The PocketPal bridge listener was not accepting connections at probe time, so no authenticated bridge call or harness interaction was possible.
- GET http://192.168.1.228:8080/v1/models timed out from this runtime. This does not establish whether PocketPal was serving at that address at the time; the previously reported visible PowerShell API probe did pass model discovery and a function-call round-trip. Recheck from the PC and phone when continuing.

These are host-runtime reachability observations only. They do not qualify Android-to-PC routing, the current installed Memex version, authenticated Home Assistant, or any end-to-end assistant request.

## Bridge source-level verification (2026-11-12)

- Added an injectable bind address/port to MobileBridge for isolated in-process testing; production defaults remain the existing LAN binding and port 8765. The ready status reports the actual bound port.
- Added electron/__tests__/mobile-bridge.test.ts to cover rejected unauthenticated requests, request forwarding to the managed harness, and an MCP approval/resume flow. The test file typechecks but Vitest could not be started through the available Node REPL because it blocks importing node:process; the suite itself was not run.
- Independently transpiled and exercised the actual mobile-bridge.ts class in-process against a local mock harness over HTTP. Result: PASS for HTTP 401 on an unpaired request, mobile_mode=true and desktop identity/session headers on the paired request, approval details returned to the client, the one-time approval forwarded to the harness, and the paused response resumed with the final answer. This validates bridge logic against a mock harness only; it does not prove the packaged Memex runtime, actual DevHarness, MCP server, phone network, or Android client.
- A TypeScript program check now covers 370 project files and reports 0 diagnostics.

## Android packaging gate (2026-11-12)

The project-local Android SDK path now points to the location shown in Android Studio, and the required platform, build tools, and NDK directories are present. The current app-prod-debug.apk remains the 13:32 artifact built before the HA/Memex integration sources. No new Gradle build was started: the user requires visible shells only; the computer-use policy blocked launching Windows PowerShell, and the currently open Android Studio Welcome window exposed no accessible project/build controls. The user must run assembleProdDebug in their visible PowerShell session or open the project in Android Studio and start the Gradle task visibly. Package, install, and device acceptance remain pending.

## Continuation checkpoint (2026-11-12)

- User-confirmed Android Studio SDK location: `C:/Users/panca/AppData/Local/Android/Sdk`; the PocketPal project-local `android/local.properties` points there.
- Fresh workstation probes: Home Assistant returned HTTP 401 without credentials; Memex bridge port 8765 refused the connection; PocketPal `/v1/models` timed out. No authenticated or phone-side communication is proven.
- PocketPal Home Assistant talent now asks before forwarding a natural-language request to HA, since HA conversation processing can execute device actions. The source and focused test file each passed isolated TypeScript checks (0 diagnostics). A direct in-process probe of the transpiled engine passed the approve/POST/speech and cancel/no-POST paths using a mocked HA response; Jest timed out through the available runner, so its test status remains pending, and the mock probe is not live HA acceptance.
- A direct in-process probe of the transpiled PocketPal Memex talent passed both MCP approval outcomes against a mock bridge: approve-once relayed the call ID and resumed answer; deny relayed `approved=false` and returned the denial response. It did not contact the live desktop bridge or MCP server.
- Fixed an app-start race in PocketPal: both HA and Memex talents now wait for saved AsyncStorage settings and secure Keychain credentials before reading their connection data. The six affected store/engine/test files pass a focused TypeScript check (0 diagnostics). Direct delayed-readiness probes passed with mocked HTTP responses; Jest and live service acceptance remain open.
- Remaining setup/acceptance is unchanged: build and install from visible user-controlled UI, start and pair the Memex bridge, configure an actual homelab MCP server in the active Memex profile, authenticate HA on the phone, validate LAN paths and tool approvals, and implement/test wake phrase behavior in the required phone states.
- Android's selected `VoiceInteractionService` / `VoiceInteractionSessionService` and Sherpa KWS packaging were investigated, but that implementation path was not requested or selected; it would require making PocketPal the system default digital assistant. No service or KWS dependency has been implemented. Wake behavior remains open, with no default-assistant change assumed.

## Verification refresh (2026-11-12 21:30 UTC)

- The current bridge class was exercised again in-process over local HTTP. The unauthenticated request returned 401; the authenticated request reached the mocked harness with `mobile_mode=true`; the MCP approval event returned its tool name and arguments; approve-once forwarded `{auto:"none", tool_name:"mcp_homelab_status"}` and resumed the original request with the final answer. This is bridge logic against a mock harness, not packaged/live acceptance.
- PocketPal's current `HomeAssistantEngine` and `MemexEngine` Jest suites ran in-band: 2 suites, 11 tests passed. A production-only TypeScript program check covered 982 source files with 0 diagnostics. These checks do not exercise the phone or network services.
- Artifact recheck: the PocketPal APK is still timestamped 2026-11-12 13:32 UTC; no `0.1.203` Memex installer exists in `release/`, whose installers stop at `0.1.176`. The installed Memex executable/version remains unverified.
- Direct workstation HTTP recheck is unchanged: Home Assistant responds 401 without a token, the bridge listener returns `ECONNREFUSED`, and the phone model API times out. The active Memex profile still has no external MCP server configured.

## Visible build handoff recheck (2026-11-12)

- The PocketPal APK timestamp and Memex release directory are unchanged; no new build output appeared.
- Android Studio currently exposes only its Welcome window to accessibility, with no project/build controls. An app-scoped capture unexpectedly showed content unrelated to Android Studio, so UI interaction stopped before any click or text entry. No terminal or shell was started.
- Continue the Gradle build from the user's visible PowerShell session. Do not retry screenshots or UI interaction unless a reliable Android Studio project window is available and the user is told first.
