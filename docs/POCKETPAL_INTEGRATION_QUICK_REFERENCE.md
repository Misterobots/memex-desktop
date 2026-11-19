# PocketPal + Memex + Home Assistant: quick reference

This is the operator map for the current setup. It separates the three connections so an address or key is not pasted into the wrong app.

## Connection map

```mermaid
flowchart LR
  P[PocketPal on Android]
  M[Memex Desktop bridge on PC]
  H[Memex managed harness<br/>loopback only, changing port]
  MCP[Configured MCP server<br/>Home Assistant or homelab]
  HA[Home Assistant]

  P -- "bridge URL + pairing key" --> M
  M --> H
  H -- "MCP tools" --> MCP
  MCP --> HA
  P -- "HA URL + HA token<br/>(direct talent, optional path)" --> HA
```

PocketPal can reach Home Assistant directly through its Home Assistant talent. PocketPal reaches Memex through the Memex bridge; Memex then offers its knowledge and configured MCP tools. Adding Home Assistant as an MCP server in Memex is a separate route that lets Memex tools reach HA.

## Settings and values

| Connection | Settings location | Value to use |
|---|---|---|
| PocketPal → Home Assistant directly | PocketPal Settings → Home Assistant | HA base URL (currently observed as `http://192.168.2.100:8123`) and an HA long-lived access token entered on the phone. Select the Home Assistant talent in the Qwen Pal. |
| PocketPal → Memex | Memex Settings → Tools & Integrations → PocketPal Bridge; then PocketPal Settings → Memex Desktop connection | Copy the bridge URL and one-time pairing key from Memex. Use only these values for PocketPal's Memex connection. The pairing key is distinct from the HA token and any MCP header. |
| Memex → MCP server | Memex Settings → Tools & Integrations → Homelab MCP servers | Choose **HTTP endpoint** for a remote Streamable HTTP server, or **Local process (stdio)** for a process launched on the Memex PC. An HTTP server's URL and optional headers belong here. |
| Home Assistant MCP URL | On Home Assistant 2026.10 and later: Settings → System → AI → Model Context Protocol → Main URL. On earlier versions: Settings → Devices & services → **Integrations** tab → **Model Context Protocol** (server) entry → Configure. | Copy the displayed Main URL into Memex's MCP HTTP endpoint if HA is being added as a Memex MCP server. The endpoint path is `/api/mcp`; do not substitute the PocketPal bridge URL. |

For an HTTP MCP server that uses a bearer token, Memex's current optional HTTP headers field accepts the entire JSON object, for example `{"Authorization":"Bearer TOKEN_VALUE"}`. The field masks the full value and Memex encrypts configured headers at rest. Never send either token or pairing key in chat.

## Address cheat sheet

- **`192.168.2.100:8123`** — Home Assistant web/API host. `/api/` returning 401 without credentials means the host responds and requires authentication.
- **`192.168.2.101:8765/v1`** — PocketPal-facing Memex bridge URL shown by Memex when the bridge is ready. This is the LAN route for the phone; it is not the harness port.
- **`127.0.0.1:<port>`** — Memex managed harness, private to the PC. Memex chooses a free port at launch and attempts to reuse the prior port. The recently observed port was `58096`; do not enter it in PocketPal or HA.
- **`192.168.1.228:8080/v1`** — PocketPal Local API server, when the phone's Local API is enabled. This is for clients calling PocketPal's model; it is not the Memex or HA endpoint.

## What status means

- **Memex harness “running locally”**: the desktop's private agent runtime is up. It does not prove HA or an external MCP server is connected.
- **PocketPal bridge “ready”**: Memex is listening on its displayed LAN URL and the managed harness is ready. A request without the pairing key is expected to receive 401.
- **MCP server “connected” in Memex**: Memex's active profile established an MCP session and discovered tools. This is the relevant status for Memex → HA/homelab.
- An unauthenticated `GET /api/mcp` is only a reachability probe, not a complete MCP handshake. A 404 from that probe conflicts with a “connected” status and must be resolved by comparing the exact endpoint and the active Memex profile/status; do not repeat setup based on that probe alone.
- The **System → AI** page and its MCP URL card were added in Home Assistant 2026.10. On older versions, do not look under **AI Tasks**; the server appears on **Settings → Devices & services → Integrations** as **Model Context Protocol**. The distinct **Model Context Protocol Client** entry points in the opposite direction (it makes HA an MCP client). Do not look for either one in the Services tab.

## Current setup snapshot (2026-11-13)

- Active Memex profile observed: **Local LLMs**.
- A server named **Home Assistant** is saved and enabled in that profile at `http://192.168.2.100:8123/api/mcp`; its header value is encrypted in Memex configuration. The secret is intentionally not recorded here.
- User reports the Memex desktop shows the server connected. A workstation unauthenticated `GET /api/mcp` returned 404, while `GET /api/` returned 401. No authenticated MCP handshake was performed from this diagnostic session, so the server's working state must be judged by the current Memex connection status/tool discovery, not that bare GET.
- The Memex local harness answered on `127.0.0.1:58096` with 401 to an unauthenticated request, confirming that the protected listener was present at probe time.
- User-reported **Check connections** result: “Could not reach the active runtime” while the runtime indicator says running. In the installed 0.1.203 UI, every non-OK response or rejected request from `/api/v1/mcp/external/status` is collapsed into that same message; it does not prove the runtime is stopped or that Home Assistant is disconnected.
- Source follow-through: changed the status check to query the live managed runtime from Electron's main process, retain the launch secret there, and report runtime state versus MCP HTTP/auth/response failures separately. Renderer and Electron source typecheck passed (370 files / 0 diagnostics). This source change is not in the installed 0.1.203 package; package and installed acceptance remain pending.
- The PocketPal-facing bridge and a live phone request were not verified in this check. Keep source changes, packages, installed versions, and end-to-end phone acceptance as separate evidence.

## Setup and troubleshooting order

1. Confirm the **Home Assistant Main URL** in HA's System → AI page and compare it with the server URL saved in the active Memex profile. Compare the URL; never reveal the token.
2. In Memex's MCP server list, use **Check connections** and confirm the Home Assistant row reports connected and a tool count. If connected, use that result as the MCP-session evidence even if an unauthenticated browser-style GET behaves differently.
3. Confirm the PocketPal Bridge panel says **ready** and use the URL shown there. Pairing is independent from the MCP server's HTTP headers.
4. In PocketPal, confirm the Pal has the Home Assistant and/or Memex talent selected for the desired route. Voice mode uses the selected Pal and model; custom voice is deferred.
5. Only after setup states are clear, test a read-only question first. Approve any tool call that can make a change.

## Current product limits

- The managed Memex harness stays on loopback; the mobile bridge is the separate LAN-facing route.
- The PocketPal bridge uses HTTP on the trusted LAN. Do not expose it to the public internet.
- Current PocketPal voice mode requires starting voice while the app is foregrounded; wake-word/background operation is not yet verified. Custom voice remains deferred.

## Related records

- Detailed behavior and acceptance gates: [POCKETPAL_MOBILE_BRIDGE_ACCEPTANCE.md](POCKETPAL_MOBILE_BRIDGE_ACCEPTANCE.md)
- Home Assistant's official MCP endpoint and setup reference: [Model Context Protocol integration](https://www.home-assistant.io/integrations/mcp_server/#prerequisites); [2026.10 release notes](https://www.home-assistant.io/blog/2026/10/07/release-202610) for the System → AI page change.
- PocketPal implementation and Android acceptance: `D:/codex-work/pocketpal-src/docs/pocketpal-memex-ha-integration.md`
