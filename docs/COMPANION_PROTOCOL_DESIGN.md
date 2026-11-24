# Memex Companion: protocol, pairing and routing design

Status: **draft for review** (2026-11-19). Nothing here is implemented yet.

This is the design for a Memex Desktop companion app on Android: a voice
assistant that talks to the Memex harness on the user's desktop, in the spirit
of the Claude and ChatGPT mobile apps, with an on-device model when the desktop
is unreachable.

Memex's first principles apply to every section: **verification, security,
observability**. Where this document makes a claim about current behaviour, it
cites the code. Where something is a decision still to make, it says so.

---

## 1. Goals and non-goals

**Goals**

- The phone is a thin client. Deep thinking, the Memex harness and projects
  run on the desktop.
- Voice first: push-to-talk, on-device speech recognition, on-device voice
  (the Friday Piper voice), replies spoken as they stream.
- Works on the home network and, in v1, over Tailscale. A hosted relay can be
  added later **without changing the protocol** (section 4).
- Message content is end-to-end encrypted between phone and desktop, on every
  transport, including the LAN.
- Survives normal mobile network churn without losing or duplicating messages
  (section 7).
- When the desktop is unreachable, the phone falls back to an on-device model,
  and always says so (section 8).
- Everything that crosses the wire is attributable and inspectable from the
  desktop (section 9).

**Non-goals (v1)**

- iOS. The protocol is platform-neutral; the first client is Android.
- Multi-user desktops. One desktop user, several paired phones.
- State-of-the-art security guarantees. Security is **best effort, stated
  honestly** (section 10), using vetted primitives, open to review and PRs.
- Running Memex tools on the phone. Tools run on the desktop.

---

## 2. What exists today

The current PocketPal bridge (`electron/mobile-bridge.ts`) is the starting
point:

| Aspect | Current behaviour | Source |
|---|---|---|
| Transport | Plain HTTP on a LAN address, port 8765 | `createServer` from `http`; `MOBILE_BRIDGE_PORT = 8765` |
| Availability | Only while the app-managed harness is ready | `enableAndPair`, `start`, `syncWithHarness` |
| Auth | One 32-byte random bearer secret, compared in constant time | `randomBytes(32)`, `timingSafeEqual` |
| Secret at rest | Encrypted with Electron `safeStorage` (Windows DPAPI), file mode 0600 | `saveSecret` |
| Endpoints | `POST /v1/ask`, `POST /v1/approval` only | `handle` |
| Request limit | Body 16 KB; prompt 1-8,000 characters; 5-minute run timeout | `MAX_BODY_BYTES`, `handle` |
| Response shape | One JSON reply per request: final text, or an approval request | `returnNextSignal` |
| Streaming | The harness stream is consumed on the desktop; the phone gets only the final answer | `MobileRequestRun` |
| Sessions | Every request uses `session_id: "pocketpal-mobile"` | `handle` |
| Approvals | Forwarded to the harness `/api/v1/dev/approve|deny/{callId}` | `handleApproval` |
| Launch secret | The harness's own secret never reaches the phone | file header comment, `harnessTarget` |

What it gets right and this design keeps: a bridge-specific secret separate
from the harness secret, secrets encrypted at rest, constant-time comparison,
a narrow surface, and refusing to run without a ready harness.

What the companion needs that it lacks: encryption on the wire (today the
bearer secret and all content cross the LAN in clear text), streaming to the
phone, multiple sessions, per-device identity and revocation, reconnect and
replay, and an audit trail.

---

## 3. Architecture

```
 Phone (companion app)                      Desktop (Memex)
 ┌────────────────────────────┐            ┌───────────────────────────────┐
 │ UI · push-to-talk          │            │ Companion endpoint (Electron) │
 │ Speech recognition (local) │  encrypted │  - device registry            │
 │ Friday voice (local)       │◄──────────►│  - session/event log          │
 │ Router: local vs harness   │  channel   │  - audit log                  │
 │ On-device model (fallback) │            │        │                      │
 │ Outbox + event store       │            │        ▼                      │
 └────────────────────────────┘            │ Memex harness (loopback only) │
            ▲                              └───────────────────────────────┘
            │ transport: LAN / Tailscale (v1) · relay (later)
```

- The **companion endpoint** replaces the PocketPal bridge in Electron. It is
  the only thing the phone talks to. The harness stays on loopback and keeps
  its own credentials, as today.
- The **encrypted channel** sits above the transport. LAN, Tailscale and a
  future relay all carry the same opaque frames.
- The endpoint keeps a per-session **event log** (section 7) so a phone can
  reconnect and catch up, and an **audit log** (section 9).

---

## 4. Transport

The transport only moves opaque, already-encrypted frames. It is not trusted
for confidentiality.

- **v1:** WebSocket from phone to desktop, over the LAN or a Tailscale
  address. No TLS certificate management is needed, because confidentiality
  and integrity come from the channel in section 5, not from TLS.
- **Later (relay):** phone and desktop both open outbound WebSockets to a
  relay, which matches them by an opaque routing ID and forwards frames. The
  relay never holds keys. The frame format does not change, so the relay is
  "just another transport".
- **Why WebSocket:** one long-lived, bidirectional connection carries
  streaming tokens, control messages and server-initiated events
  (approvals, presence) without polling. Server-sent events would need a
  second channel for phone-to-desktop control.

Decision recorded: v1 ships LAN + Tailscale; the relay is deferred until there
are other users who need it.

---

## 5. Pairing and encryption

### 5.1 Primitives

Use a vetted handshake, never a hand-rolled one: the **Noise Protocol
Framework**, pattern **IK** for reconnects and **XX** for first pairing, with
X25519, ChaCha20-Poly1305 and BLAKE2s (`Noise_XX_25519_ChaChaPoly_BLAKE2s`).
Choosing the library is a work item (section 13). The requirement is a
maintained implementation, not a custom one, ideally the same one on both
ends.

### 5.2 Identities

- The **desktop** has a long-term static X25519 key pair, generated once,
  private key encrypted at rest with `safeStorage` (same as today's secret).
- Each **phone** generates its own static key pair at install; the private key
  lives in Android Keystore-backed storage.
- The desktop keeps a **device registry**: device ID, device public key,
  display name, paired-at, last-seen, revoked flag.

### 5.3 First pairing (QR, in person)

1. User opens Settings → Companion on the desktop and chooses **Pair a phone**.
2. Desktop shows a QR code containing: protocol version, desktop public key,
   current reachable addresses (LAN, Tailscale), and a one-time pairing token
   (random 32 bytes, valid 5 minutes, single use).
3. Phone scans, connects, and runs a Noise **XX** handshake, sending the
   pairing token inside the encrypted handshake payload.
4. Desktop checks the token, then shows the phone's name and a short
   verification code derived from the handshake hash; the phone shows the same
   code. The user confirms on the desktop.
5. Desktop stores the phone's public key in the registry. The token is burned.

The QR code is the trust anchor: whoever scans it gets the desktop's real
public key, so a network attacker cannot impersonate the desktop.

### 5.4 Reconnect

Every later connection runs Noise **IK** (the phone already knows the desktop
key). The desktop accepts only registered, non-revoked device keys. Each
connection derives fresh session keys (forward secrecy for traffic).

### 5.5 Revocation and rotation

- Revoke a device from the desktop registry; its next handshake fails and any
  open connection is closed immediately.
- Rotating the desktop key re-pairs every phone; this is the recovery path if
  the desktop key is ever suspected compromised.

### 5.6 Migration from today's bearer secret

The current bridge sends a bearer secret in clear text over HTTP. The
companion endpoint does not accept bearer secrets. The existing PocketPal
bridge can stay as-is until the companion app replaces it, then be retired.

---

## 6. Messages

All messages are JSON, encrypted as one Noise transport message per frame.

### 6.1 Envelope

```json
{
  "v": 1,
  "id": "01JDA1Y8S2...",        // ULID, unique per message, set by the sender
  "type": "chat.send",
  "session": "s_7f3...",         // conversation the message belongs to
  "seq": 142,                    // desktop-assigned, per session; absent on phone→desktop
  "ts": "2026-11-19T15:04:05.123Z",
  "trace": "t_9c2...",           // ties every event of one user request together
  "body": { }
}
```

- `id` makes every message **idempotent**: the desktop ignores a duplicate
  `id` it has already processed.
- `seq` is assigned by the desktop to every event it appends to a session's
  log; it is what replay uses (section 7).
- `trace` is created by the phone for each user request and copied onto every
  event the request causes, including harness tool events and the audit log.

### 6.2 Types

Messages, the user's picture:

| Type | Direction | Body |
|---|---|---|
| `chat.send` | phone → desktop | text, optional media refs, `think` hint (section 8) |
| `chat.delta` | desktop → phone | text chunk (and optional reasoning chunk) |
| `chat.final` | desktop → phone | final text, token counts, timings |
| `media.put` / `media.ready` | both | chunked upload of an image or audio clip, content hash |

Control:

| Type | Direction | Body |
|---|---|---|
| `chat.cancel` | phone → desktop | stop the run for `trace` |
| `approval.request` | desktop → phone | call ID, tool name, arguments summary, expiry |
| `approval.decision` | phone → desktop | call ID, approved true/false |
| `tool.progress` | desktop → phone | short status ("Searching the web", "Running a command") |

State and presence:

| Type | Direction | Body |
|---|---|---|
| `hello` | phone → desktop | device ID, app version, per-session last seen `seq` |
| `welcome` | desktop → phone | harness state, protocol version, replay summary |
| `sessions.list` | both | session list (title, project, updated, last `seq`) |
| `presence` | desktop → phone | harness `ready` / `busy` / `offline` |
| `ack` | phone → desktop | highest contiguous `seq` received per session |
| `ping` / `pong` | both | heartbeat |

### 6.3 Limits

Carry over today's defensive limits and make them explicit per type: text
message size (today 8,000 characters), media size and chunk size, maximum
concurrent runs per device, and a run timeout (today 5 minutes). Oversized or
malformed frames are rejected with a typed `error` message and audited.

---

## 7. Delivery and resiliency

Mobile connections drop constantly. The design assumes it.

- **Desktop event log.** Every event the desktop sends in a session is
  appended with a `seq` and kept for a replay window (proposal: 24 hours or
  the last 1,000 events per session, whichever is larger). The log is the
  source of truth; the socket is just a pipe.
- **Runs outlive connections.** When the phone disconnects mid-reply, the
  harness run continues on the desktop and its events keep going into the log.
- **Reconnect and replay.** `hello` carries the phone's last `seq` per
  session; the desktop replays everything after it, then continues live.
  Replay is exact: no gaps, no duplicates.
- **Phone outbox.** Messages typed or spoken while offline wait in a local
  outbox and send on reconnect. Their `id` makes resending safe.
- **Heartbeats.** `ping`/`pong` every 15 seconds; a missed pair marks the link
  as reconnecting. Reconnect uses exponential backoff with jitter (1 s to 30 s).
- **Approvals while offline.** An approval request waits in the log until it
  is answered or expires; it is also offered as a notification (section 11).
- **Voice degrades gracefully.** If the stream stalls mid-reply, the phone
  finishes speaking the sentences it already has, then shows "reconnecting".
- **Visible state.** The UI always shows one of: Connected, Reconnecting,
  Desktop offline (on-device model).

---

## 8. Routing on the phone

The phone decides where each request runs. The rule set is small,
deterministic and shown to the user.

| Request | Runs on |
|---|---|
| Projects, Memex tools, memory, homelab | Desktop harness |
| Explicit deep thinking ("think on this", "take your time") | Desktop harness, reasoning on |
| Quick conversation, greetings, simple questions | Desktop when connected, else on-device |
| Anything while the desktop is unreachable | On-device model, labeled as such |

- **Deep-thinking phrases** are a fixed, tested phrase list (for example
  "think about / on / through", "think hard", "take your time", "reason
  through"), not a model guess. Matching sets the `think` hint on
  `chat.send`.
- **Visible and overridable.** Every reply shows where it ran (desktop or
  on-device). The user can force a request to the desktop or to the phone.
- **No silent escalation of data.** A request answered on-device stays on the
  phone. A request sent to the desktop is in the desktop's audit log.

---

## 9. Observability

- **Trace IDs end to end.** One `trace` per user request, on the phone, on
  every protocol message, in the companion endpoint logs and passed to the
  harness so tool events can be correlated.
- **Audit log on the desktop** (append-only, local): device paired / revoked,
  connection opened / closed, each request (trace, session, size, routing,
  duration, outcome), each approval decision. Content is not written to the
  audit log; it lives in the session store as it does today.
- **Desktop UI.** Settings → Companion shows paired devices, last seen,
  current connections, and the recent audit entries.
- **Phone diagnostics.** A debug screen with link state, last `seq` per
  session, outbox size, and recent errors with their trace IDs.
- **Relay (later).** Metadata-only logs: routing ID, connect time, byte
  counts. Never content, which it cannot read anyway.

---

## 10. Security model, stated honestly

**Protected**

- Message content and media in transit, on every transport, including the LAN
  and the future relay (end-to-end Noise channel).
- Desktop impersonation on first pairing (QR carries the desktop key) and on
  reconnect (IK with the known key).
- Use of a lost phone, once it is revoked on the desktop.
- The harness launch secret, which never leaves the desktop (as today).

**Not protected, or only partly**

- A compromised desktop or a compromised, unlocked phone: either end sees
  plaintext by design.
- Traffic metadata: an observer (or the future relay operator) can see that a
  phone and a desktop talk, when, and how much.
- Denial of service against the desktop endpoint or the relay.
- Harness-level policy: what a request is allowed to do is decided by the
  Memex harness and its approval flow, not by the transport.

This is best-effort security from a personal project: vetted primitives, a
small surface, honest documentation, and an open door for review and PRs.

---

## 11. Notifications

Approval requests and finished long runs reach the phone through **Firebase
Cloud Messaging** when the app is in the background (decided). FCM is a
wake-up only. The payload carries three fields and nothing else:

- a generic reason: "Approval needed", "Memex has a question", "A Pioneer has
  a question", "Task finished";
- the project name;
- an opaque ID the app uses to open the right session.

No message text, tool names, arguments or results go through Google. Tapping
the notification opens the app, which connects over the encrypted channel and
fetches the details itself. A foreground service holding the WebSocket was
considered and rejected: it costs battery and needs a permanent notification.

---

## 12. Monitoring and follow-up

Two features that make the companion more than a chat window. Both run on the
desktop, which is always on; the phone only receives and answers. Android
pauses background apps (Doze), so a phone that polled services itself would
miss outages or drain the battery.

### 12.1 Monitoring

When a monitored service goes down, Memex tells the user.

- **The watched list lives in Memex.** Each entry has a name, a check (HTTP
  health URL, TCP port, ping, or a Home Assistant entity), an interval, and a
  failure threshold (consecutive failed checks before it counts as down, so
  one dropped check never pages anyone). Recovery is reported the same way.
- **Starting point:** `runtime/agents/tools/monitor_tool.py` already checks a
  fixed set of control-plane services when an agent calls it. It does not
  run on a schedule, alert, or take user-defined services; the watcher
  replaces that with a scheduled loop over the user's list.
- **Incidents are events.** A service going down or recovering is appended
  to the event log (section 7) like any other event, so it replays and is
  audited.
- **The user can act.** The notification, or the spoken alert, leads into a
  conversation about the incident ("restart it", "ignore it for an hour",
  "what do the logs say"). Actions go through the harness's normal approval
  rules; a spoken yes in that conversation can serve as the approval.

### 12.2 Follow-up

A request handed to Memex, or any long-horizon task, is tracked until it is
done, and the user hears about it without asking.

- **Hand-off returns at once.** Today the bridge holds the request open and
  gives up after 5 minutes. Instead, a hand-off starts a harness run and
  returns its run ID immediately. The assistant says it has handed the task
  to Memex and will report back, and the conversation ends.
- **Memex reports state changes.** The run queue already records the states
  (running, needs input, done, failed); the companion endpoint turns
  each change into an event and a notification.
- **Status on demand.** At any time the user can ask about a task ("how's the
  recompile going?") and gets its phase and progress.
- **Short and long tasks.** A task is long-horizon when Memex estimates it
  will run longer than 15 minutes, or when it is still running after
  15 minutes. The cutoff is a starting value, to be tuned.

### 12.3 Update schedule

| Kind | When | Delivery |
|---|---|---|
| Daily system status | Once a day, at a time the user picks | One summary: machines, projects, open issues, monitored services. Spoken on request when the ringer is on. |
| Task done | When it happens | Alert (ringer rule, 12.4) |
| Task has an issue or failed | When it happens | Alert (ringer rule) |
| Task needs the user's input | When it happens | Alert (ringer rule); answerable by voice |
| Task updated or plan changed | When it happens | Alert with sound, not spoken |
| Service down or recovered | When it happens | Alert (ringer rule) |
| Progress, short-horizon task | About every 2 minutes | Silent update in place |
| Progress, long-horizon task | About every 5 minutes | Silent update in place |

These are starting values, to be tuned in use.

### 12.4 One notification per thread

- **Each task, service incident, or the daily status has exactly one
  notification,** keyed by its run ID, service ID or "daily". Every update
  for it replaces the previous one; the notification shade shows one current
  line per thread, never a history.
- **Replacing is not the same as alerting.** Android decides per update
  whether to alert. Progress updates replace silently; done, issue,
  needs-input and plan-change updates replace and alert.
- **A needs-input notification stays** until it is answered. The task is
  paused, so no progress update replaces it. Once the user answers, normal
  updates resume.
- **Ringer rule.** When an alert arrives, the app checks the phone's ringer
  mode. On silent or vibrate it posts the notification only. With the ringer
  on, it also speaks the alert in the assistant's voice and listens for an
  answer.
- **Android limit, to verify on the device.** A background app cannot start
  speaking and open the microphone on its own. The ringer-on path uses a
  full-screen alert, like an incoming call, that opens voice mode. It may
  take one tap or one lock-screen step before the assistant speaks; measure
  this on the target phone before promising hands-free.

### 12.5 Messages

| Type | Direction | Body |
|---|---|---|
| `task.start` | phone → desktop | request text; returns the run ID at once |
| `task.status` | both | phone asks with a run ID; desktop answers with phase, progress, workers done/failed, elapsed |
| `task.update` | desktop → phone | run ID, new state, one-line summary, `alert` true/false |
| `task.answer` | phone → desktop | run ID, the user's input for a needs-input task |
| `monitor.event` | desktop → phone | service ID, name, down/recovered, failing check |
| `status.daily` | desktop → phone | the daily summary |

FCM (section 11) stays a wake-up only: the reason ("Task finished", "Memex
needs your input", "Service down"), the project or service name, and the
opaque ID. The app fetches the rest over the encrypted channel.

---

## 13. Decisions and open items

**Decided**

- Notifications: FCM wake-up with a generic reason, project name and opaque
  ID only (section 11).
- Transport v1: LAN + Tailscale; relay later on the same frames (section 4).
- Monitoring and follow-up are first-wave features, with the update schedule
  and one notification per thread (section 12).

**To do (work items, not open questions)**

1. **Noise library choice.** Both ends are JavaScript, so both use the same
   maintained Noise library, in a shared protocol package. Selection rule:
   React Native has no Node `crypto` module, so the library must be pure
   JavaScript or built on libsodium (which has Node and React Native
   bindings).
2. **Event log storage.** Proposal: a SQLite table per desktop (session,
   `seq`, event JSON, timestamp), pruned to 24 hours or the last 1,000 events
   per session, whichever keeps more.
3. **Harness sessions and trace IDs.** The harness needs to accept a
   per-conversation `session_id` (today the bridge always sends
   `pocketpal-mobile`) and a `trace` value it copies onto its tool events.
4. **On-device fallback model.** Evaluate Google's **Gemma 4 E2B and E4B**,
   built for on-device use, with function calling and a switchable thinking
   mode. GGUF builds exist for llama.cpp, which llama.rn wraps. Measure on the
   phone against the current baseline, Qwen3.5 4B at about 7-8 s to first
   token warm on a Galaxy S24 Ultra GPU, and check that tool calling works in
   llama.rn before choosing.
5. **PocketPal code (decided).** The companion is its own app, not a
   PocketPal derivative. It takes what it needs from our PocketPal work (the
   Piper engine, the stress fixes, the model loading and pre-warm approach)
   as a starting point, and from then on owns that code outright. No shared
   packages with PocketPal; the two are expected to diverge.
6. **Monitored services (decided, first set).** The SaltMedia stack (the
   Saltbox build and its containers on the Turing machine) and the services
   on the Lovelace machine. Home Assistant is added after its integration is
   confirmed working. The individual checks are discovered from each machine
   (running containers, listening services) and confirmed by the user, not
   hard-coded.
7. **Daily status time.** The user picks when the daily summary arrives.

---

## 14. Proposed phases

1. **Companion endpoint v1:** shared protocol package (message types and the
   Noise channel, used by both Electron and the app), device registry, QR
   pairing, `chat.send` / `chat.delta` / `chat.final` against the harness,
   event log with replay, audit log, Settings → Companion. Exit: a paired
   phone exchanges encrypted messages with the verification code matching on
   both screens, and a reconnect test that drops the link mid-reply replays
   with no gaps or duplicates. Also on the desktop side: the service watcher,
   run-state events, `task.*` / `monitor.event` / `status.daily`, and FCM
   sending (section 12).
2. **App v1:** chat, push-to-talk, on-device speech recognition, Friday voice,
   approvals, connection status, plus the phone side of monitoring and
   follow-up: one notification per thread, silent progress updates, the
   ringer rule and the full-screen voice alert. Exit: a voice round trip
   measured end to end on the phone; a test task's done, needs-input and
   progress updates land as one replacing notification; and a service taken
   down on purpose alerts within its threshold.
3. **Fallback and routing:** on-device model, routing rules, deep-thinking
   phrases. Exit: desktop-off test answered on-device and labeled.
4. **Relay** when other users need it: stateless frame relay, metadata-only
   logs, abuse limits. Exit: the same reconnect test passing through the
   relay.
